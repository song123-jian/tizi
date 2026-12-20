// Own-loopback fixture for emulator acceptance. It refuses arbitrary proxy targets.
package main

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"flag"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/metacubex/quic-go/http3"
	"github.com/metacubex/sing-quic/hysteria2"
	"github.com/metacubex/sing/common/buf"
	"github.com/metacubex/sing/common/logger"
	M "github.com/metacubex/sing/common/metadata"
	N "github.com/metacubex/sing/common/network"
	"github.com/metacubex/tls"
)

var tcpCount, udpCount, rejected atomic.Int64
var delayActive, delayMaximum, delayRequests atomic.Int64

type handler struct{}

func (handler) NewConnection(ctx context.Context, conn net.Conn, metadata M.Metadata) error {
	defer conn.Close()
	if metadata.Destination.String() != "10.0.2.2:18080" {
		rejected.Add(1)
		return errors.New("fixture refuses destination")
	}
	upstream, err := (&net.Dialer{}).DialContext(ctx, "tcp", "127.0.0.1:18080")
	if err != nil {
		return err
	}
	defer upstream.Close()
	tcpCount.Add(1)
	go func() { _, _ = io.Copy(upstream, conn); _ = upstream.(*net.TCPConn).CloseWrite() }()
	_, err = io.Copy(conn, upstream)
	return err
}
func (handler) NewPacketConnection(_ context.Context, conn N.PacketConn, _ M.Metadata) error {
	defer conn.Close()
	for {
		buffer := buf.NewSize(4096)
		destination, err := conn.ReadPacket(buffer)
		if err != nil {
			buffer.Release()
			return err
		}
		if destination.String() != "10.0.2.2:18081" {
			buffer.Release()
			rejected.Add(1)
			return errors.New("fixture refuses UDP destination")
		}
		udpCount.Add(1)
		if err = conn.WritePacket(buffer, destination); err != nil {
			return err
		}
	}
}

func initCertificate(directory string) error {
	if err := os.MkdirAll(directory, 0700); err != nil {
		return err
	}
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return err
	}
	template := &x509.Certificate{
		SerialNumber: big.NewInt(time.Now().UnixNano()), Subject: pkix.Name{CommonName: "Lucky isolated acceptance"},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(30 * 24 * time.Hour),
		DNSNames: []string{"lucky-fixture.test", "localhost"}, IPAddresses: []net.IP{net.ParseIP("10.0.2.2"), net.ParseIP("127.0.0.1")},
		KeyUsage: x509.KeyUsageDigitalSignature | x509.KeyUsageCertSign, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		IsCA: true, BasicConstraintsValid: true,
	}
	der, err := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if err != nil {
		return err
	}
	keyDER, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		return err
	}
	for name, block := range map[string]*pem.Block{
		"fixture-ca.pem": {Type: "CERTIFICATE", Bytes: der}, "fixture-key.pem": {Type: "PRIVATE KEY", Bytes: keyDER},
	} {
		file, err := os.OpenFile(filepath.Join(directory, name), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		if err != nil {
			return err
		}
		err = pem.Encode(file, block)
		_ = file.Close()
		if err != nil {
			return err
		}
	}
	return nil
}

func main() {
	directory := flag.String("cert-dir", "evidence/fixture", "owned certificate directory")
	initialize := flag.Bool("init", false, "create isolated test certificate and exit")
	flag.Parse()
	if *initialize {
		if err := initCertificate(*directory); err != nil {
			panic(err)
		}
		return
	}
	certPath, keyPath := filepath.Join(*directory, "fixture-ca.pem"), filepath.Join(*directory, "fixture-key.pem")
	certificate, err := tls.LoadX509KeyPair(certPath, keyPath)
	if err != nil {
		panic(err)
	}
	sum := sha256.Sum256(certificate.Certificate[0])
	fingerprint := hex.EncodeToString(sum[:])
	config := fmt.Sprintf(`proxies:
  - {name: 本机加密验收, type: hysteria2, server: 10.0.2.2, port: 18444, password: lucky-local-fixture-only, sni: lucky-fixture.test, fingerprint: "%s"}
proxy-groups:
  - {name: 手动选择, type: select, proxies: [本机加密验收]}
hosts: {lucky-fixture.test: 10.0.2.2}
rules: ["MATCH,手动选择"]
`, fingerprint)
	mux := http.NewServeMux()
	mux.HandleFunc("/payload", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Length", "1048576")
		_, _ = io.WriteString(w, strings.Repeat("L", 1024*1024))
	})
	mux.HandleFunc("/generate_204", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) })
	mux.HandleFunc("/slow_204", func(w http.ResponseWriter, r *http.Request) {
		wait := 350 * time.Millisecond
		if r.URL.Query().Get("hold") == "1" {
			wait = 3 * time.Second
		}
		active := delayActive.Add(1)
		delayRequests.Add(1)
		defer delayActive.Add(-1)
		for old := delayMaximum.Load(); active > old; old = delayMaximum.Load() {
			if delayMaximum.CompareAndSwap(old, active) {
				break
			}
		}
		select {
		case <-r.Context().Done():
			return
		case <-time.After(wait):
		}
		w.WriteHeader(204)
	})
	mux.HandleFunc("/slow-config", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/yaml")
		_, _ = io.WriteString(w, "# controlled slow response\n")
		w.(http.Flusher).Flush()
		select {
		case <-r.Context().Done():
			return
		case <-time.After(8 * time.Second):
		}
		_, _ = io.WriteString(w, config)
	})
	mux.HandleFunc("/trickle", func(w http.ResponseWriter, r *http.Request) {
		for i := 0; i < 200; i++ {
			_, err := io.WriteString(w, "# controlled trickle\n")
			if err != nil {
				return
			}
			w.(http.Flusher).Flush()
			select {
			case <-r.Context().Done():
				return
			case <-time.After(200 * time.Millisecond):
			}
		}
	})
	mux.HandleFunc("/redirect-slow", func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-r.Context().Done():
			return
		case <-time.After(400 * time.Millisecond):
		}
		n, _ := strconv.Atoi(r.URL.Query().Get("n"))
		if n >= 3 {
			_, _ = io.WriteString(w, config)
			return
		}
		http.Redirect(w, r, fmt.Sprintf("/redirect-slow?n=%d", n+1), 302)
	})
	mux.HandleFunc("/config", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/yaml")
		w.Header().Set("subscription-userinfo", "upload=0; download=1048576; total=1073741824")
		_, _ = io.WriteString(w, config)
	})
	mux.HandleFunc("/invalid", func(w http.ResponseWriter, r *http.Request) { _, _ = io.WriteString(w, "[broken") })
	mux.HandleFunc("/fail", func(w http.ResponseWriter, r *http.Request) { http.Error(w, "controlled failure", 503) })
	mux.HandleFunc("/downgrade", func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, "http://10.0.2.2:18080/config", 302) })
	mux.HandleFunc("/metrics", func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]int64{"tcp": tcpCount.Load(), "udp": udpCount.Load(), "rejected": rejected.Load(), "delayActive": delayActive.Load(), "delayMaximum": delayMaximum.Load(), "delayRequests": delayRequests.Load()})
	})
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) { _, _ = io.WriteString(w, "lucky-fixture-ready") })
	go func() {
		if err := http.ListenAndServe("127.0.0.1:18080", mux); err != nil {
			panic(err)
		}
	}()
	go func() {
		if err := http.ListenAndServeTLS("127.0.0.1:18443", certPath, keyPath, mux); err != nil {
			panic(err)
		}
	}()
	udp, err := net.ListenPacket("udp4", "127.0.0.1:18081")
	if err != nil {
		panic(err)
	}
	defer udp.Close()
	go func() {
		buffer := make([]byte, 4096)
		for {
			n, peer, e := udp.ReadFrom(buffer)
			if e != nil {
				return
			}
			_, _ = udp.WriteTo(buffer[:n], peer)
		}
	}()
	service, err := hysteria2.NewService[string](hysteria2.ServiceOptions{
		Context: context.Background(), Logger: logger.NOP(), Handler: handler{}, UDPDisabled: false,
		UdpMTU: 1197, UDPTimeout: 30 * time.Second,
		TLSConfig: &tls.Config{Certificates: []tls.Certificate{certificate}, MinVersion: tls.VersionTLS13, NextProtos: []string{http3.NextProtoH3}},
	})
	if err != nil {
		panic(err)
	}
	service.UpdateUsers([]string{"local"}, []string{"lucky-local-fixture-only"})
	packet, err := net.ListenPacket("udp4", "127.0.0.1:18444")
	if err != nil {
		panic(err)
	}
	if err = service.Start(packet); err != nil {
		panic(err)
	}
	defer service.Close()
	fmt.Printf("READY loopback TCP18080 UDP18081 HTTPS18443 HY2-UDP18444 fingerprint=%s\n", fingerprint)
	select {}
}
