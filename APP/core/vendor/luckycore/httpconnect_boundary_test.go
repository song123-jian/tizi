package luckycore

import (
	"bufio"
	"context"
	"errors"
	"io"
	"net"
	"strings"
	"testing"
	"time"
)

func TestHTTPConnectRejectsBodyWithoutReadingIt(t *testing.T) {
	for _, scenario := range []struct{ name, request, status string }{
		{"get", "GET http://local.test/ HTTP/1.1\r\nHost: local.test\r\nContent-Length: 100\r\n\r\n", "405"},
		{"connect-content-length", "CONNECT local.test:443 HTTP/1.1\r\nHost: local.test:443\r\nContent-Length: 100\r\n\r\n", "400"},
		{"connect-chunked", "CONNECT local.test:443 HTTP/1.1\r\nHost: local.test:443\r\nTransfer-Encoding: chunked\r\n\r\n", "400"},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			client, server := net.Pipe()
			defer client.Close()
			defer server.Close()
			done := make(chan struct{})
			stats := NewProxyStats()
			dialer := streamDialFunc(func(context.Context, string) (net.Conn, error) { return nil, errors.New("unexpected upstream dial") })
			go func() { handleHTTPConnect(context.Background(), server, dialer, stats); close(done) }()
			_ = client.SetDeadline(time.Now().Add(300 * time.Millisecond))
			if _, err := io.WriteString(client, scenario.request); err != nil {
				t.Fatal(err)
			}
			line, err := bufio.NewReader(client).ReadString('\n')
			if err != nil {
				t.Fatalf("body rejection blocked: %v", err)
			}
			if !strings.HasPrefix(line, "HTTP/1.1 "+scenario.status) {
				t.Fatalf("status = %q, want %s", line, scenario.status)
			}
			_ = client.Close()
			select {
			case <-done:
			case <-time.After(time.Second):
				t.Fatal("handler did not stop")
			}
			if got := stats.Snapshot().Errors; got != 1 {
				t.Fatalf("errors = %d, want 1", got)
			}
		})
	}
}

func TestHTTPConnectDialHasHandshakeDeadline(t *testing.T) {
	client, server := net.Pipe()
	defer client.Close()
	defer server.Close()
	observed := make(chan bool, 1)
	dialer := streamDialFunc(func(ctx context.Context, _ string) (net.Conn, error) {
		deadline, ok := ctx.Deadline()
		observed <- ok && time.Until(deadline) > 0 && time.Until(deadline) <= httpConnectHandshakeTimeout
		return nil, errors.New("controlled dial failure")
	})
	done := make(chan struct{})
	go func() { handleHTTPConnect(context.Background(), server, dialer, nil); close(done) }()
	_ = client.SetDeadline(time.Now().Add(time.Second))
	_, err := io.WriteString(client, "CONNECT local.test:443 HTTP/1.1\r\nHost: local.test:443\r\n\r\n")
	if err != nil {
		t.Fatal(err)
	}
	if ok := <-observed; !ok {
		t.Error("upstream dial does not inherit a bounded handshake deadline")
	}
	_, _ = io.Copy(io.Discard, client)
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("handler did not stop")
	}
}

func TestHTTPConnectBoundsRequestHeader(t *testing.T) {
	client, server := net.Pipe()
	defer client.Close()
	defer server.Close()
	stats := NewProxyStats()
	dialer := streamDialFunc(func(context.Context, string) (net.Conn, error) { return nil, errors.New("unexpected upstream dial") })
	done := make(chan struct{})
	go func() { handleHTTPConnect(context.Background(), server, dialer, stats); close(done) }()
	_ = client.SetDeadline(time.Now().Add(time.Second))
	written := make(chan struct{})
	go func() {
		_, _ = io.WriteString(client, "CONNECT local.test:443 HTTP/1.1\r\nHost: local.test:443\r\nX-Padding: "+strings.Repeat("x", 40*1024)+"\r\n\r\n")
		close(written)
	}()
	response, err := io.ReadAll(client)
	if err != nil {
		t.Fatal(err)
	}
	<-written
	<-done
	if !strings.HasPrefix(string(response), "HTTP/1.1 431") {
		t.Fatalf("oversize header response=%q", response)
	}
	if got := stats.Snapshot().Errors; got != 1 {
		t.Fatalf("errors=%d, want 1", got)
	}
}
