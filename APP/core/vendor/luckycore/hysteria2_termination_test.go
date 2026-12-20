package luckycore

import (
	"context"
	"fmt"
	"io"
	"net"
	"testing"
	"time"

	"github.com/metacubex/quic-go"
	"github.com/metacubex/quic-go/http3"
	"github.com/metacubex/sing-quic/hysteria2"
	"github.com/metacubex/sing/common/logger"
	M "github.com/metacubex/sing/common/metadata"
	N "github.com/metacubex/sing/common/network"
	"github.com/metacubex/tls"
)

type finiteResponseHandler struct{ stopCode quic.StreamErrorCode }

func (h finiteResponseHandler) NewConnection(_ context.Context, conn net.Conn, _ M.Metadata) error {
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(time.Second))
	var request [4]byte
	if _, err := io.ReadFull(conn, request[:]); err != nil {
		return err
	}
	conn.(interface{ CancelRead(quic.StreamErrorCode) }).CancelRead(h.stopCode)
	return writeFull(conn, request[:])
}
func (finiteResponseHandler) NewPacketConnection(_ context.Context, conn N.PacketConn, _ M.Metadata) error {
	return conn.Close()
}

type observedTransportConn struct {
	net.Conn
	observations chan string
}

func (c observedTransportConn) Read(p []byte) (int, error) {
	n, err := c.Conn.Read(p)
	if err != nil {
		c.observations <- fmt.Sprintf("Read: %T: %v", err, err)
	}
	return n, err
}
func (c observedTransportConn) CloseWrite() error {
	err := c.Conn.(interface{ CloseWrite() error }).CloseWrite()
	if err != nil {
		c.observations <- fmt.Sprintf("CloseWrite: %T: %v", err, err)
	}
	return err
}

func TestHysteria2NormalResponseTerminationAccounting(t *testing.T) {
	certificate := localCertificate(t)
	service, err := hysteria2.NewService[string](hysteria2.ServiceOptions{
		Context: context.Background(), Logger: logger.NOP(), TLSConfig: &tls.Config{Certificates: []tls.Certificate{certificate}, MinVersion: tls.VersionTLS13, NextProtos: []string{http3.NextProtoH3}},
		UDPDisabled: true, Handler: finiteResponseHandler{},
	})
	if err != nil {
		t.Fatal(err)
	}
	service.UpdateUsers([]string{"finite"}, []string{"finite-loopback"})
	packet, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	if err = service.Start(packet); err != nil {
		packet.Close()
		t.Fatal(err)
	}
	defer service.Close()
	core, err := NewHysteria2Core(context.Background(), Hysteria2Config{Server: "127.0.0.1", Port: uint16(packet.LocalAddr().(*net.UDPAddr).Port), Password: "finite-loopback", SNI: "luckycore.test", SkipCertVerify: true})
	if err != nil {
		t.Fatal(err)
	}
	defer core.Close()
	observations := make(chan string, 8)
	dialer := streamDialFunc(func(ctx context.Context, target string) (net.Conn, error) {
		conn, err := core.DialContext(ctx, target)
		if err != nil {
			return nil, err
		}
		return observedTransportConn{conn, observations}, nil
	})
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	stats := NewProxyStats(1)
	done := make(chan error, 1)
	go func() { done <- ServeSOCKS5WithStats(ctx, listener, dialer, 1, stats) }()
	t.Cleanup(func() {
		cancel()
		select {
		case <-done:
		case <-time.After(time.Second):
			t.Error("proxy did not stop")
		}
	})
	conn, reader, err := dialTestProxy("socks", listener.Addr().String(), "finite.test:443")
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if err = writeFull(conn, []byte("echo")); err != nil {
		t.Fatal(err)
	}
	var response [4]byte
	if _, err = io.ReadFull(reader, response[:]); err != nil || string(response[:]) != "echo" {
		t.Fatalf("response %q, error %v", response, err)
	}
	_ = conn.Close()
	final := awaitStats(t, stats, func(s ProxyStatsSnapshot) bool { return s.Active == 0 && s.Completed == 1 })
	close(observations)
	for observation := range observations {
		t.Log(observation)
	}
	if final.Errors != 0 {
		t.Fatalf("normal response termination counted %d errors", final.Errors)
	}
}

func TestHysteria2CloseWritePreservesRemoteErrorSemantics(t *testing.T) {
	for _, code := range []quic.StreamErrorCode{0, 42} {
		t.Run(fmt.Sprint(code), func(t *testing.T) {
			certificate := localCertificate(t)
			service, err := hysteria2.NewService[string](hysteria2.ServiceOptions{
				Context: context.Background(), Logger: logger.NOP(), TLSConfig: &tls.Config{Certificates: []tls.Certificate{certificate}, MinVersion: tls.VersionTLS13, NextProtos: []string{http3.NextProtoH3}},
				UDPDisabled: true, Handler: finiteResponseHandler{stopCode: code},
			})
			if err != nil {
				t.Fatal(err)
			}
			service.UpdateUsers([]string{"closewrite"}, []string{"closewrite-local"})
			packet, err := net.ListenPacket("udp4", "127.0.0.1:0")
			if err != nil {
				t.Fatal(err)
			}
			if err = service.Start(packet); err != nil {
				packet.Close()
				t.Fatal(err)
			}
			defer service.Close()
			core, err := NewHysteria2Core(context.Background(), Hysteria2Config{Server: "127.0.0.1", Port: uint16(packet.LocalAddr().(*net.UDPAddr).Port), Password: "closewrite-local", SNI: "luckycore.test", SkipCertVerify: true})
			if err != nil {
				t.Fatal(err)
			}
			defer core.Close()
			conn, err := core.DialContext(context.Background(), "closewrite.test:443")
			if err != nil {
				t.Fatal(err)
			}
			defer conn.Close()
			_ = conn.SetDeadline(time.Now().Add(time.Second))
			if err = writeFull(conn, []byte("echo")); err != nil {
				t.Fatal(err)
			}
			var response [4]byte
			if _, err = io.ReadFull(conn, response[:]); err != nil {
				t.Fatal(err)
			}
			sendCtx := conn.(interface{ Context() context.Context }).Context()
			select {
			case <-sendCtx.Done():
			case <-time.After(time.Second):
				t.Fatal("peer STOP_SENDING was not observed")
			}
			cause := context.Cause(sendCtx)
			streamErr, ok := cause.(*quic.StreamError)
			if !ok || !streamErr.Remote || streamErr.ErrorCode != code {
				t.Fatalf("send-close cause=%T: %v", cause, cause)
			}
			// Normalizing only CloseWrite must not hide discarded application data.
			if _, writeErr := conn.Write([]byte("x")); writeErr == nil {
				t.Fatal("application write after peer STOP_SENDING succeeded")
			}
			err = conn.(interface{ CloseWrite() error }).CloseWrite()
			if code == 0 && err != nil {
				t.Fatalf("normal peer read-close treated as error: %v", err)
			}
			if code != 0 && err == nil {
				t.Fatal("nonzero remote stream error was suppressed")
			}
		})
	}
}
