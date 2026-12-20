package luckycore

import (
	"context"
	"io"
	"net"
	"sync"
	"testing"
	"time"

	"github.com/metacubex/quic-go/http3"
	"github.com/metacubex/sing-quic/hysteria2"
	"github.com/metacubex/sing/common/logger"
	M "github.com/metacubex/sing/common/metadata"
	N "github.com/metacubex/sing/common/network"
	"github.com/metacubex/tls"
)

type halfCloseRequest struct {
	payload string
	err     error
}
type delayedResponseHandler struct {
	received chan halfCloseRequest
	release  <-chan struct{}
}

func (h delayedResponseHandler) NewConnection(_ context.Context, conn net.Conn, _ M.Metadata) error {
	defer conn.Close()
	_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	payload, err := io.ReadAll(io.LimitReader(conn, 1024))
	h.received <- halfCloseRequest{string(payload), err}
	if err != nil {
		return err
	}
	<-h.release
	_, err = io.WriteString(conn, "delayed-response-after-eof")
	return err
}
func (h delayedResponseHandler) NewPacketConnection(_ context.Context, conn N.PacketConn, _ M.Metadata) error {
	return conn.Close()
}

func TestHysteria2HalfCloseDelayedResponse(t *testing.T) {
	for _, frontend := range []string{"socks", "http"} {
		for _, payload := range []string{"request-before-eof", ""} {
			name := frontend + "/nonempty"
			if payload == "" {
				name = frontend + "/empty"
			}
			t.Run(name, func(t *testing.T) {
				received := make(chan halfCloseRequest, 1)
				release := make(chan struct{})
				var once sync.Once
				releaseResponse := func() { once.Do(func() { close(release) }) }
				defer releaseResponse()
				certificate := localCertificate(t)
				service, err := hysteria2.NewService[string](hysteria2.ServiceOptions{
					Context: context.Background(), Logger: logger.NOP(),
					TLSConfig:   &tls.Config{Certificates: []tls.Certificate{certificate}, MinVersion: tls.VersionTLS13, NextProtos: []string{http3.NextProtoH3}},
					UDPDisabled: true, Handler: delayedResponseHandler{received, release},
				})
				if err != nil {
					t.Fatal(err)
				}
				service.UpdateUsers([]string{"halfclose"}, []string{"loopback-halfclose"})
				packet, err := net.ListenPacket("udp4", "127.0.0.1:0")
				if err != nil {
					t.Fatal(err)
				}
				if err = service.Start(packet); err != nil {
					packet.Close()
					t.Fatal(err)
				}
				defer service.Close()
				core, err := NewHysteria2Core(context.Background(), Hysteria2Config{Server: "127.0.0.1", Port: uint16(packet.LocalAddr().(*net.UDPAddr).Port), Password: "loopback-halfclose", SNI: "luckycore.test", SkipCertVerify: true})
				if err != nil {
					t.Fatal(err)
				}
				defer core.Close()
				listener, err := net.Listen("tcp", "127.0.0.1:0")
				if err != nil {
					t.Fatal(err)
				}
				ctx, cancel := context.WithCancel(context.Background())
				defer cancel()
				stats := NewProxyStats(1)
				done := make(chan error, 1)
				go func() {
					if frontend == "http" {
						done <- ServeHTTPConnect(ctx, listener, core, 1, stats)
					} else {
						done <- ServeSOCKS5WithStats(ctx, listener, core, 1, stats)
					}
				}()
				t.Cleanup(func() {
					cancel()
					select {
					case err := <-done:
						if err != nil {
							t.Error(err)
						}
					case <-time.After(time.Second):
						t.Error("half-close proxy did not stop")
					}
				})
				conn, reader, err := dialTestProxy(frontend, listener.Addr().String(), "halfclose.test:443")
				if err != nil {
					t.Fatal(err)
				}
				defer conn.Close()
				if err = writeFull(conn, []byte(payload)); err != nil {
					t.Fatal(err)
				}
				if err = conn.(*net.TCPConn).CloseWrite(); err != nil {
					t.Fatal(err)
				}
				select {
				case request := <-received:
					if request.err != nil || request.payload != payload {
						t.Fatalf("upstream request=%q, error %v", request.payload, request.err)
					}
				case <-time.After(time.Second):
					t.Fatal("Hysteria2 server did not receive request and EOF")
				}
				_ = conn.SetReadDeadline(time.Now().Add(30 * time.Millisecond))
				var b [1]byte
				_, err = reader.Read(b[:])
				if timeout, ok := err.(net.Error); !ok || !timeout.Timeout() {
					t.Fatalf("reverse stream closed before delayed response: %v", err)
				}
				_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
				releaseResponse()
				response, err := io.ReadAll(reader)
				if err != nil || string(response) != "delayed-response-after-eof" {
					t.Fatalf("delayed response=%q, error %v", response, err)
				}
				final := awaitStats(t, stats, func(s ProxyStatsSnapshot) bool { return s.Active == 0 && s.Completed == 1 })
				if final.Errors != 0 || final.UploadBytes != uint64(len(payload)) || final.DownloadBytes != uint64(len(response)) {
					t.Fatalf("half-close stats=%+v", final)
				}
			})
		}
	}
}
