package luckycore

import (
	"bufio"
	"context"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"
)

type httpTestDialer struct {
	address string
}

func (d httpTestDialer) DialContext(ctx context.Context, _ string) (net.Conn, error) {
	return (&net.Dialer{}).DialContext(ctx, "tcp", d.address)
}

func TestHTTPConnectRelaysAndCountsBytes(t *testing.T) {
	target, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer target.Close()
	go func() {
		connection, acceptErr := target.Accept()
		if acceptErr != nil {
			return
		}
		defer connection.Close()
		payload := make([]byte, len("http-connect-payload"))
		if _, readErr := io.ReadFull(connection, payload); readErr == nil {
			_, _ = connection.Write(payload)
		}
	}()

	proxy, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	stats := NewProxyStats()
	serveDone := make(chan error, 1)
	go func() {
		serveDone <- ServeHTTPConnect(ctx, proxy, httpTestDialer{address: target.Addr().String()}, 2, stats)
	}()
	t.Cleanup(func() {
		cancel()
		select {
		case <-serveDone:
		case <-time.After(3 * time.Second):
			t.Error("HTTP CONNECT server did not stop")
		}
	})

	connection, err := net.DialTimeout("tcp", proxy.Addr().String(), time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer connection.Close()
	payload := []byte("http-connect-payload")
	request := append([]byte("CONNECT echo.test:443 HTTP/1.1\r\nHost: echo.test:443\r\n\r\n"), payload...)
	if _, err := connection.Write(request); err != nil {
		t.Fatal(err)
	}
	clientReader := bufio.NewReader(connection)
	response, err := http.ReadResponse(clientReader, &http.Request{Method: http.MethodConnect})
	if err != nil {
		t.Fatal(err)
	}
	if response.StatusCode != http.StatusOK {
		t.Fatalf("CONNECT status = %d", response.StatusCode)
	}
	_ = response.Body.Close()

	got := make([]byte, len(payload))
	if _, err := io.ReadFull(clientReader, got); err != nil {
		t.Fatal(err)
	}
	if string(got) != string(payload) {
		t.Fatalf("echo = %q, want %q", got, payload)
	}

	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		snapshot := stats.Snapshot()
		if snapshot.UploadBytes >= uint64(len(payload)) && snapshot.DownloadBytes >= uint64(len(payload)) {
			if snapshot.Accepted != 1 {
				t.Fatalf("accepted = %d, want 1", snapshot.Accepted)
			}
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("stats did not count relay bytes: %+v", stats.Snapshot())
}

func TestHTTPConnectRejectsNonConnect(t *testing.T) {
	proxy, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	stats := NewProxyStats(1)
	serveDone := make(chan error, 1)
	go func() {
		serveDone <- ServeHTTPConnect(ctx, proxy, httpTestDialer{address: "127.0.0.1:1"}, 1, stats)
	}()
	t.Cleanup(func() {
		cancel()
		select {
		case <-serveDone:
		case <-time.After(3 * time.Second):
			t.Error("HTTP CONNECT server did not stop")
		}
	})

	connection, err := net.DialTimeout("tcp", proxy.Addr().String(), time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer connection.Close()
	if _, err := io.WriteString(connection, "GET http://example.test/ HTTP/1.1\r\nHost: example.test\r\n\r\n"); err != nil {
		t.Fatal(err)
	}
	line, err := bufio.NewReader(connection).ReadString('\n')
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(line, "HTTP/1.1 405") {
		t.Fatalf("status line = %q", line)
	}
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) && stats.Snapshot().Errors == 0 {
		time.Sleep(time.Millisecond)
	}
	if got := stats.Snapshot().Errors; got != 1 {
		t.Fatalf("rejected-request errors = %d, want 1", got)
	}
}

func TestHTTPConnectRejectsWildcardListener(t *testing.T) {
	listener, err := net.Listen("tcp", "0.0.0.0:0")
	if err != nil {
		t.Skipf("wildcard bind unavailable: %v", err)
	}
	defer listener.Close()
	if err := ServeHTTPConnect(context.Background(), listener, httpTestDialer{}, 1, nil); err != errHTTPConnectLoopbackRequired {
		t.Fatalf("wildcard listener error = %v", err)
	}
}
