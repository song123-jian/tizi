package luckycore

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"io"
	"math/big"
	"net"
	"testing"
	"time"

	"github.com/metacubex/quic-go/http3"
	"github.com/metacubex/sing-quic/hysteria2"
	"github.com/metacubex/sing/common/logger"
	M "github.com/metacubex/sing/common/metadata"
	N "github.com/metacubex/sing/common/network"
	"github.com/metacubex/tls"
)

type echoHandler struct{}

func (echoHandler) NewConnection(_ context.Context, connection net.Conn, _ M.Metadata) error {
	defer connection.Close()
	_, err := io.Copy(connection, connection)
	return err
}

func (echoHandler) NewPacketConnection(_ context.Context, _ N.PacketConn, _ M.Metadata) error {
	return nil
}

func TestHysteria2CoreRejectsNegativeCWND(t *testing.T) {
	_, err := NewHysteria2Core(context.Background(), Hysteria2Config{
		Server: "127.0.0.1",
		Port:   443,
		CWND:   -1,
	})
	if err == nil || err.Error() != "cwnd must be non-negative" {
		t.Fatalf("negative CWND error = %v", err)
	}
}

func TestHysteria2CoreLocalEcho(t *testing.T) {
	certificate := localCertificate(t)
	service, err := hysteria2.NewService[string](hysteria2.ServiceOptions{
		Context: context.Background(),
		Logger:  logger.NOP(),
		TLSConfig: &tls.Config{
			Certificates: []tls.Certificate{certificate},
			MinVersion:   tls.VersionTLS13,
			NextProtos:   []string{http3.NextProtoH3},
		},
		UDPDisabled: true,
		Handler:     echoHandler{},
	})
	if err != nil {
		t.Fatal(err)
	}
	service.UpdateUsers([]string{"local-user"}, []string{"local-password"})
	serverPacket, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	if err := service.Start(serverPacket); err != nil {
		_ = serverPacket.Close()
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = service.Close() })
	port := serverPacket.LocalAddr().(*net.UDPAddr).Port

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	core, err := NewHysteria2Core(ctx, Hysteria2Config{
		Server:         "127.0.0.1",
		Port:           uint16(port),
		Password:       "local-password",
		SNI:            "luckycore.test",
		SkipCertVerify: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer core.Close()

	stream, err := core.DialContext(ctx, "echo.test:443")
	if err != nil {
		t.Fatalf("dial local Hysteria2 server: %v", err)
	}
	defer stream.Close()
	payload := []byte("same-version local Hysteria2 transport check")
	if _, err := stream.Write(payload); err != nil {
		t.Fatal(err)
	}
	got := make([]byte, len(payload))
	if _, err := io.ReadFull(stream, got); err != nil {
		t.Fatal(err)
	}
	if string(got) != string(payload) {
		t.Fatalf("echo mismatch: got %q want %q", got, payload)
	}
}

func localCertificate(t *testing.T) tls.Certificate {
	t.Helper()
	privateKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	template := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "luckycore.test"},
		DNSNames:     []string{"luckycore.test"},
		NotBefore:    time.Now().Add(-time.Minute),
		NotAfter:     time.Now().Add(time.Hour),
		KeyUsage:     x509.KeyUsageDigitalSignature,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, template, template, &privateKey.PublicKey, privateKey)
	if err != nil {
		t.Fatal(err)
	}
	keyDER, err := x509.MarshalPKCS8PrivateKey(privateKey)
	if err != nil {
		t.Fatal(err)
	}
	certificate, err := tls.X509KeyPair(
		pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}),
		pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: keyDER}),
	)
	if err != nil {
		t.Fatal(err)
	}
	return certificate
}
