package luckycore

import (
	"context"
	"encoding/binary"
	"errors"
	"io"
	"net"
	"sync"
	"testing"
	"time"
)

type echoDialer struct {
	targets chan string
}

func (d echoDialer) DialContext(_ context.Context, destination string) (net.Conn, error) {
	d.targets <- destination
	client, server := net.Pipe()
	go func() {
		defer server.Close()
		_, _ = io.Copy(server, server)
	}()
	return client, nil
}

func TestSOCKS5ConnectRoutesDomainAndRelaysTCP(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	serveDone := make(chan error, 1)
	dialer := echoDialer{targets: make(chan string, 1)}
	go func() { serveDone <- ServeSOCKS5(ctx, listener, dialer, 2) }()

	connection, err := net.DialTimeout("tcp", listener.Addr().String(), time.Second)
	if err != nil {
		cancel()
		t.Fatal(err)
	}
	defer connection.Close()
	_ = connection.SetDeadline(time.Now().Add(3 * time.Second))
	if _, err := connection.Write([]byte{5, 1, 0}); err != nil {
		t.Fatal(err)
	}
	var greeting [2]byte
	if _, err := io.ReadFull(connection, greeting[:]); err != nil || greeting != [2]byte{5, 0} {
		t.Fatalf("SOCKS5 greeting = %v, error %v", greeting, err)
	}

	host := "gpt.example.test"
	request := []byte{5, 1, 0, socksAddressDomain, byte(len(host))}
	request = append(request, host...)
	var port [2]byte
	binary.BigEndian.PutUint16(port[:], 443)
	request = append(request, port[:]...)
	if _, err := connection.Write(request); err != nil {
		t.Fatal(err)
	}
	var reply [10]byte
	if _, err := io.ReadFull(connection, reply[:]); err != nil || reply[1] != socksReplyOK {
		t.Fatalf("SOCKS5 connect reply = %v, error %v", reply, err)
	}
	if target := <-dialer.targets; target != "gpt.example.test:443" {
		t.Fatalf("dial target = %q", target)
	}

	payload := []byte("luckycore-local-socks-probe")
	if _, err := connection.Write(payload); err != nil {
		t.Fatal(err)
	}
	got := make([]byte, len(payload))
	if _, err := io.ReadFull(connection, got); err != nil || string(got) != string(payload) {
		t.Fatalf("relayed bytes = %q, error %v", got, err)
	}
	cancel()
	select {
	case err := <-serveDone:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("SOCKS5 server did not stop after context cancellation")
	}
}

func TestSOCKS5RejectsWildcardBind(t *testing.T) {
	listener, err := net.Listen("tcp", "0.0.0.0:0")
	if err != nil {
		t.Skipf("wildcard bind unavailable: %v", err)
	}
	defer listener.Close()
	err = ServeSOCKS5(context.Background(), listener, echoDialer{targets: make(chan string, 1)}, 1)
	if !errors.Is(err, errSOCKS5LoopbackRequired) {
		t.Fatalf("wildcard bind error = %v", err)
	}
}

type fixedAddressDialer struct {
	address string
}

func (d fixedAddressDialer) DialContext(ctx context.Context, _ string) (net.Conn, error) {
	return (&net.Dialer{}).DialContext(ctx, "tcp", d.address)
}

func TestSOCKS5RelayClosesWhenHalfCloseUnsupported(t *testing.T) {
	client, remoteClient := net.Pipe()
	upstream, remoteUpstream := net.Pipe()
	defer remoteUpstream.Close()
	done := make(chan struct{})
	go func() {
		relaySOCKS(context.Background(), client, upstream)
		close(done)
	}()
	_ = remoteClient.Close()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("relay did not close when half-close was unsupported")
	}
}

func TestSOCKS5PreservesTCPHalfClose(t *testing.T) {
	target, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer target.Close()
	received := make(chan string, 1)
	releaseResponse := make(chan struct{})
	var releaseOnce sync.Once
	releaseServerResponse := func() { releaseOnce.Do(func() { close(releaseResponse) }) }
	t.Cleanup(releaseServerResponse)
	go func() {
		connection, acceptErr := target.Accept()
		if acceptErr != nil {
			received <- "accept error: " + acceptErr.Error()
			return
		}
		defer connection.Close()
		request, readErr := io.ReadAll(connection)
		if readErr != nil {
			received <- "read error: " + readErr.Error()
			return
		}
		received <- string(request)
		<-releaseResponse
		_, _ = connection.Write([]byte("server-final-response"))
	}()

	proxy, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	serveDone := make(chan error, 1)
	go func() {
		serveDone <- ServeSOCKS5(ctx, proxy, fixedAddressDialer{address: target.Addr().String()}, 1)
	}()
	t.Cleanup(func() {
		cancel()
		select {
		case <-serveDone:
		case <-time.After(3 * time.Second):
			t.Error("SOCKS5 server did not stop")
		}
	})

	connection, err := net.DialTimeout("tcp", proxy.Addr().String(), time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer connection.Close()
	_ = connection.SetDeadline(time.Now().Add(3 * time.Second))
	if _, err := connection.Write([]byte{5, 1, 0}); err != nil {
		t.Fatal(err)
	}
	var greeting [2]byte
	if _, err := io.ReadFull(connection, greeting[:]); err != nil || greeting != [2]byte{5, 0} {
		t.Fatalf("SOCKS5 greeting = %v, error %v", greeting, err)
	}
	request := []byte{5, 1, 0, socksAddressIPv4, 127, 0, 0, 1, 0, 80}
	if _, err := connection.Write(request); err != nil {
		t.Fatal(err)
	}
	var reply [10]byte
	if _, err := io.ReadFull(connection, reply[:]); err != nil || reply[1] != socksReplyOK {
		t.Fatalf("SOCKS5 connect reply = %v, error %v", reply, err)
	}

	payload := "request-before-half-close"
	if _, err := connection.Write([]byte(payload)); err != nil {
		t.Fatal(err)
	}
	tcpConnection, ok := connection.(*net.TCPConn)
	if !ok {
		t.Fatal("SOCKS5 test connection is not TCP")
	}
	if err := tcpConnection.CloseWrite(); err != nil {
		t.Fatal(err)
	}
	select {
	case got := <-received:
		if got != payload {
			t.Fatalf("upstream request = %q", got)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("upstream did not receive client half-close")
	}

	_ = connection.SetReadDeadline(time.Now().Add(50 * time.Millisecond))
	var one [1]byte
	_, err = connection.Read(one[:])
	var netErr net.Error
	if !errors.As(err, &netErr) || !netErr.Timeout() {
		t.Fatalf("client connection closed before upstream response was released: %v", err)
	}
	_ = connection.SetReadDeadline(time.Time{})
	releaseServerResponse()
	response, err := io.ReadAll(connection)
	if err != nil || string(response) != "server-final-response" {
		t.Fatalf("final upstream response = %q, error %v", response, err)
	}
}
