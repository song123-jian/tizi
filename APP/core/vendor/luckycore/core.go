package luckycore

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/metacubex/quic-go"
	quicCongestion "github.com/metacubex/quic-go/congestion"
	"github.com/metacubex/quic-go/http3"
	qtls "github.com/metacubex/sing-quic"
	"github.com/metacubex/sing-quic/hysteria2"
	"github.com/metacubex/sing/common/logger"
	M "github.com/metacubex/sing/common/metadata"
	"github.com/metacubex/tls"
	mihomoBBR "github.com/mihomo-party-org/luckycore/internal/bbrv2"
)

var ErrClosed = errors.New("LuckyCore is closed")

// Hysteria2Config contains only the TCP transport settings supported by this prototype.
// A zero receive-window value keeps sing-quic's version-matched defaults.
type Hysteria2Config struct {
	Server         string `json:"server"`
	Port           uint16 `json:"port"`
	Password       string `json:"password"`
	SNI            string `json:"sni,omitempty"`
	SkipCertVerify bool   `json:"skipCertVerify,omitempty"`
	// InterfaceName binds outbound UDP sockets only; empty preserves OS routing.
	InterfaceName string `json:"interfaceName,omitempty"`
	// SendBPS and ReceiveBPS are byte-per-second limits from the Hysteria2 client config.
	SendBPS                        uint64 `json:"sendBps,omitempty"`
	ReceiveBPS                     uint64 `json:"receiveBps,omitempty"`
	InitialStreamReceiveWindow     uint64 `json:"initialStreamReceiveWindow,omitempty"`
	MaxStreamReceiveWindow         uint64 `json:"maxStreamReceiveWindow,omitempty"`
	InitialConnectionReceiveWindow uint64 `json:"initialConnectionReceiveWindow,omitempty"`
	MaxConnectionReceiveWindow     uint64 `json:"maxConnectionReceiveWindow,omitempty"`
	HandshakeTimeoutMs             uint32 `json:"handshakeTimeoutMs,omitempty"`
	// CWND is in packets; zero mirrors Mihomo's 32-packet default.
	CWND int `json:"cwnd,omitempty"`
	// BBRProfile accepts Mihomo BBRv2 profile names; empty selects its default profile.
	BBRProfile string `json:"bbrProfile,omitempty"`
}

// Hysteria2Core owns a Hysteria2 client and its cancellation lifecycle.
// The standalone JSON configuration enables TCP only. Compatibility hosts can
// supply their existing TLS, routing and UDP settings through ClientOptions.
type Hysteria2Core struct {
	client    *hysteria2.Client
	cancel    context.CancelFunc
	closed    atomic.Bool
	closeOnce sync.Once
	closeErr  error
}

func NewHysteria2Core(ctx context.Context, config Hysteria2Config) (*Hysteria2Core, error) {
	config.Server = strings.TrimSpace(config.Server)
	if config.Server == "" || strings.ContainsAny(config.Server, "/\\") {
		return nil, errors.New("server must be a hostname or IP address without a scheme or path")
	}
	if config.Port == 0 {
		return nil, errors.New("port must be between 1 and 65535")
	}
	if ctx == nil {
		return nil, errors.New("a parent context is required")
	}
	if config.CWND < 0 {
		return nil, errors.New("cwnd must be non-negative")
	}
	if config.HandshakeTimeoutMs == 0 {
		config.HandshakeTimeoutMs = 10000
	}
	if config.SNI == "" {
		config.SNI = strings.Trim(config.Server, "[]")
	}

	listenConfig, err := packetListenConfigForInterface(config.InterfaceName)
	if err != nil {
		return nil, err
	}

	tlsConfig := &tls.Config{
		ServerName:         config.SNI,
		InsecureSkipVerify: config.SkipCertVerify,
		MinVersion:         tls.VersionTLS13,
		NextProtos:         []string{http3.NextProtoH3},
	}
	quicConfig := &quic.Config{
		InitialStreamReceiveWindow:     config.InitialStreamReceiveWindow,
		MaxStreamReceiveWindow:         config.MaxStreamReceiveWindow,
		InitialConnectionReceiveWindow: config.InitialConnectionReceiveWindow,
		MaxConnectionReceiveWindow:     config.MaxConnectionReceiveWindow,
	}
	packetDialer := qtls.PacketDialerFunc(func(
		ctx context.Context,
		_ string,
		_ string,
		remote netip.AddrPort,
	) (net.PacketConn, error) {
		if !remote.IsValid() {
			return nil, errors.New("resolved UDP server address is invalid")
		}
		if remote.Addr().Is4() {
			return listenConfig.ListenPacket(ctx, "udp4", "0.0.0.0:0")
		}
		return listenConfig.ListenPacket(ctx, "udp6", "[::]:0")
	})
	quicDialer := qtls.QuicDialerFunc(dialQUIC)
	cwnd := config.CWND
	if cwnd == 0 {
		cwnd = 32
	}
	return NewHysteria2CoreWithOptions(ctx, hysteria2.ClientOptions{
		Logger:         logger.NOP(),
		PacketListener: packetDialer,
		QuicDialer:     quicDialer,
		ServerAddress:  M.ParseSocksaddr(net.JoinHostPort(config.Server, strconv.Itoa(int(config.Port)))),
		SendBPS:        config.SendBPS,
		ReceiveBPS:     config.ReceiveBPS,
		Password:       config.Password,
		TLSConfig:      tlsConfig,
		QUICConfig:     quicConfig,
		SetBBRCongestion: func(connection *quic.Conn) {
			connection.SetCongestionControl(mihomoBBR.NewBbrSender(
				mihomoBBR.GetInitialPacketSize(connection),
				quicCongestion.ByteCount(cwnd),
				mihomoBBR.Profile(config.BBRProfile),
			))
		},
		UDPDisabled:      true,
		HandshakeTimeout: time.Duration(config.HandshakeTimeoutMs) * time.Millisecond,
	})
}

// NewHysteria2CoreWithOptions retains the host's complete protocol options,
// including certificate verification, interface binding, UDP and port hopping.
// It adds a shared cancellation lifecycle for all streams and packet sessions.
func NewHysteria2CoreWithOptions(ctx context.Context, options hysteria2.ClientOptions) (*Hysteria2Core, error) {
	if ctx == nil {
		return nil, errors.New("a parent context is required")
	}
	if options.TLSConfig == nil || options.Logger == nil || options.PacketListener == nil || options.QuicDialer == nil {
		return nil, errors.New("TLS, logger, packet listener and QUIC dialer are required")
	}
	clientContext, cancel := context.WithCancel(ctx)
	options.Context = clientContext
	client, err := hysteria2.NewClient(options)
	if err != nil {
		cancel()
		return nil, err
	}
	return &Hysteria2Core{client: client, cancel: cancel}, nil
}

func dialQUIC(
	ctx context.Context,
	address string,
	packetDialer qtls.PacketDialer,
	tlsConfig *tls.Config,
	quicConfig *quic.Config,
	early bool,
) (net.PacketConn, *quic.Conn, error) {
	host, portText, err := net.SplitHostPort(address)
	if err != nil {
		return nil, nil, fmt.Errorf("parse Hysteria2 server address: %w", err)
	}
	port, err := strconv.ParseUint(portText, 10, 16)
	if err != nil || port == 0 {
		return nil, nil, errors.New("Hysteria2 server port is invalid")
	}
	ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	if err != nil {
		return nil, nil, fmt.Errorf("resolve Hysteria2 server: %w", err)
	}
	var serverIP netip.Addr
	for _, ip := range ips {
		if ip.IsValid() {
			serverIP = ip
			break
		}
	}
	if !serverIP.IsValid() {
		return nil, nil, errors.New("Hysteria2 server resolved to no IP addresses")
	}
	if serverIP.Is4In6() {
		serverIP = serverIP.Unmap()
	}
	remote := netip.AddrPortFrom(serverIP, uint16(port))
	localNetwork, localAddress := "udp4", "0.0.0.0:0"
	if !serverIP.Is4() {
		localNetwork, localAddress = "udp6", "[::]:0"
	}
	udpAddress := &net.UDPAddr{
		IP:   net.IP(serverIP.AsSlice()),
		Port: int(port),
		Zone: serverIP.Zone(),
	}
	packet, err := packetDialer.ListenPacket(ctx, localNetwork, localAddress, remote)
	if err != nil {
		return nil, nil, fmt.Errorf("open Hysteria2 UDP socket: %w", err)
	}

	var connection *quic.Conn
	if early {
		connection, err = quic.DialEarly(ctx, packet, udpAddress, tlsConfig, quicConfig)
	} else {
		connection, err = quic.Dial(ctx, packet, udpAddress, tlsConfig, quicConfig)
	}
	if err != nil {
		_ = packet.Close()
		return nil, nil, fmt.Errorf("establish Hysteria2 QUIC connection: %w", err)
	}
	return packet, connection, nil
}

func (c *Hysteria2Core) DialContext(ctx context.Context, destination string) (net.Conn, error) {
	if c == nil || c.closed.Load() {
		return nil, ErrClosed
	}
	if ctx == nil {
		return nil, errors.New("a dial context is required")
	}
	address := M.ParseSocksaddr(destination)
	if !address.IsValid() {
		return nil, errors.New("destination must be a host:port pair")
	}
	return c.DialConn(ctx, address)
}

// DialConn preserves the address representation used by compatibility hosts.
func (c *Hysteria2Core) DialConn(ctx context.Context, address M.Socksaddr) (net.Conn, error) {
	if c == nil || c.closed.Load() {
		return nil, ErrClosed
	}
	if ctx == nil || !address.IsValid() {
		return nil, errors.New("a dial context and valid destination are required")
	}
	return c.client.DialConn(ctx, address)
}

// ListenPacket exposes UDP only when it is enabled in the host's ClientOptions.
func (c *Hysteria2Core) ListenPacket(ctx context.Context) (net.PacketConn, error) {
	if c == nil || c.closed.Load() {
		return nil, ErrClosed
	}
	if ctx == nil {
		return nil, errors.New("a packet context is required")
	}
	return c.client.ListenPacket(ctx)
}

func (c *Hysteria2Core) Close() error {
	if c == nil {
		return nil
	}
	c.closeOnce.Do(func() {
		c.closed.Store(true)
		c.cancel()
		c.closeErr = c.client.CloseWithError(ErrClosed)
	})
	return c.closeErr
}
