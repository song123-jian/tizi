package luckycore

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"net/netip"
	"strconv"
	"sync"
	"time"
)

var errSOCKS5LoopbackRequired = errors.New("LuckyCore SOCKS5 must bind to a loopback address")

const (
	socksVersion                 = 5
	socksNoAuth                  = 0
	socksCommandConnect          = 1
	socksAddressIPv4             = 1
	socksAddressDomain           = 3
	socksAddressIPv6             = 4
	socksReplyOK                 = 0
	socksReplyFailure            = 1
	socksReplyCommandUnsupported = 7
	socksReplyAddressUnsupported = 8
	socksHandshakeTimeout        = 10 * time.Second
)

type StreamDialer interface {
	DialContext(context.Context, string) (net.Conn, error)
}

// ServeSOCKS5 exposes TCP CONNECT only and refuses listeners that are not loopback.
func ServeSOCKS5(ctx context.Context, listener net.Listener, dialer StreamDialer, maxConnections int) error {
	return ServeSOCKS5WithStats(ctx, listener, dialer, maxConnections, nil)
}

// ServeSOCKS5WithStats is the instrumented form used by the experimental CLI.
func ServeSOCKS5WithStats(
	ctx context.Context,
	listener net.Listener,
	dialer StreamDialer,
	maxConnections int,
	stats *ProxyStats,
) error {
	if ctx == nil || listener == nil || dialer == nil {
		return errors.New("context, listener, and dialer are required")
	}
	if !isLoopbackListener(listener.Addr()) {
		return errSOCKS5LoopbackRequired
	}
	return serveProxy(ctx, listener, dialer, maxConnections, stats, handleSOCKS5)
}

type proxyHandler func(context.Context, net.Conn, StreamDialer, *ProxyStats)

func serveProxy(
	ctx context.Context,
	listener net.Listener,
	dialer StreamDialer,
	maxConnections int,
	stats *ProxyStats,
	handler proxyHandler,
) error {
	if maxConnections <= 0 {
		maxConnections = 128
	}

	serverCtx, cancel := context.WithCancel(ctx)
	slots := make(chan struct{}, maxConnections)
	var sharedSlots chan struct{}
	if stats != nil {
		sharedSlots = stats.slots
	}
	var active sync.Map
	var workers sync.WaitGroup
	stopWatcher := make(chan struct{})
	closeActive := func() {
		active.Range(func(key, _ any) bool {
			_ = key.(net.Conn).Close()
			return true
		})
	}
	defer func() {
		cancel()
		close(stopWatcher)
		_ = listener.Close()
		closeActive()
		workers.Wait()
	}()
	go func() {
		select {
		case <-serverCtx.Done():
			_ = listener.Close()
			closeActive()
		case <-stopWatcher:
		}
	}()

	for {
		connection, err := listener.Accept()
		if err != nil {
			if serverCtx.Err() != nil || errors.Is(err, net.ErrClosed) {
				return nil
			}
			if stats != nil {
				stats.markError()
			}
			return fmt.Errorf("accept proxy connection: %w", err)
		}
		select {
		case slots <- struct{}{}:
		default:
			if stats != nil {
				stats.markError()
			}
			_ = connection.Close()
			continue
		}
		if sharedSlots != nil {
			select {
			case sharedSlots <- struct{}{}:
			default:
				<-slots
				stats.markError()
				_ = connection.Close()
				continue
			}
		}
		conn := connection
		active.Store(conn, struct{}{})
		finish := stats.begin()
		workers.Add(1)
		go func() {
			defer workers.Done()
			defer func() {
				active.Delete(conn)
				<-slots
				if sharedSlots != nil {
					<-sharedSlots
				}
				// An inactive/completed snapshot must also mean capacity is free.
				finish()
			}()
			handler(serverCtx, conn, dialer, stats)
		}()
	}
}

func isLoopbackListener(address net.Addr) bool {
	host, _, err := net.SplitHostPort(address.String())
	if err != nil {
		return false
	}
	ip, err := netip.ParseAddr(host)
	return err == nil && ip.IsLoopback()
}

func handleSOCKS5(ctx context.Context, client net.Conn, dialer StreamDialer, stats *ProxyStats) {
	defer client.Close()
	fail := func() {
		if ctx.Err() == nil {
			stats.markError()
		}
	}
	handshakeCtx, cancelHandshake := context.WithTimeout(ctx, socksHandshakeTimeout)
	defer cancelHandshake()
	deadline, _ := handshakeCtx.Deadline()
	_ = client.SetDeadline(deadline)

	var greeting [2]byte
	if _, err := io.ReadFull(client, greeting[:]); err != nil || greeting[0] != socksVersion || greeting[1] == 0 {
		fail()
		return
	}
	methods := make([]byte, int(greeting[1]))
	if _, err := io.ReadFull(client, methods); err != nil {
		fail()
		return
	}
	noAuth := false
	for _, method := range methods {
		if method == socksNoAuth {
			noAuth = true
			break
		}
	}
	if !noAuth {
		_ = writeFull(client, []byte{socksVersion, 0xff})
		fail()
		return
	}
	if err := writeFull(client, []byte{socksVersion, socksNoAuth}); err != nil {
		fail()
		return
	}

	var request [4]byte
	if _, err := io.ReadFull(client, request[:]); err != nil {
		fail()
		return
	}
	if request[0] != socksVersion || request[2] != 0 {
		_ = writeSOCKSReply(client, socksReplyFailure)
		fail()
		return
	}
	if request[1] != socksCommandConnect {
		_ = writeSOCKSReply(client, socksReplyCommandUnsupported)
		fail()
		return
	}
	host, err := readSOCKSHost(client, request[3])
	if err != nil {
		_ = writeSOCKSReply(client, socksReplyAddressUnsupported)
		fail()
		return
	}
	var portBytes [2]byte
	if _, err := io.ReadFull(client, portBytes[:]); err != nil {
		fail()
		return
	}
	port := binary.BigEndian.Uint16(portBytes[:])
	if port == 0 {
		_ = writeSOCKSReply(client, socksReplyFailure)
		fail()
		return
	}
	upstream, err := dialer.DialContext(handshakeCtx, net.JoinHostPort(host, strconv.Itoa(int(port))))
	if err != nil {
		_ = writeSOCKSReply(client, socksReplyFailure)
		fail()
		return
	}
	if err := writeSOCKSReply(client, socksReplyOK); err != nil {
		_ = upstream.Close()
		fail()
		return
	}
	cancelHandshake()
	_ = client.SetDeadline(time.Time{})
	relayStreams(ctx, client, upstream, stats)
}

func readSOCKSHost(reader io.Reader, addressType byte) (string, error) {
	switch addressType {
	case socksAddressIPv4:
		address := make([]byte, 4)
		if _, err := io.ReadFull(reader, address); err != nil {
			return "", err
		}
		return net.IP(address).String(), nil
	case socksAddressDomain:
		var length [1]byte
		if _, err := io.ReadFull(reader, length[:]); err != nil || length[0] == 0 {
			return "", errors.New("SOCKS5 domain is empty or truncated")
		}
		address := make([]byte, int(length[0]))
		if _, err := io.ReadFull(reader, address); err != nil {
			return "", err
		}
		return string(address), nil
	case socksAddressIPv6:
		address := make([]byte, 16)
		if _, err := io.ReadFull(reader, address); err != nil {
			return "", err
		}
		return net.IP(address).String(), nil
	default:
		return "", errors.New("unsupported SOCKS5 address type")
	}
}

func writeSOCKSReply(writer io.Writer, result byte) error {
	return writeFull(writer, []byte{socksVersion, result, 0, socksAddressIPv4, 0, 0, 0, 0, 0, 0})
}

func writeFull(writer io.Writer, data []byte) error {
	for len(data) > 0 {
		written, err := writer.Write(data)
		if err != nil {
			return err
		}
		if written == 0 {
			return io.ErrShortWrite
		}
		data = data[written:]
	}
	return nil
}
