package luckycore

import (
	"context"
	"errors"
	"io"
	"net"
	"testing"
	"time"
)

type streamDialFunc func(context.Context, string) (net.Conn, error)

func (f streamDialFunc) DialContext(ctx context.Context, target string) (net.Conn, error) {
	return f(ctx, target)
}

func TestProxyListenerCloseCancelsPendingDial(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	stats := NewProxyStats(1)
	entered := make(chan struct{})
	dialer := streamDialFunc(func(ctx context.Context, _ string) (net.Conn, error) {
		close(entered)
		<-ctx.Done()
		return nil, ctx.Err()
	})
	done := make(chan error, 1)
	go func() { done <- ServeHTTPConnect(ctx, listener, dialer, 1, stats) }()
	t.Cleanup(func() {
		cancel()
		_ = listener.Close()
		select {
		case <-done:
		case <-time.After(time.Second):
			t.Error("proxy worker did not stop")
		}
	})
	conn, err := net.DialTimeout("tcp", listener.Addr().String(), time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_, err = io.WriteString(conn, "CONNECT local.test:443 HTTP/1.1\r\nHost: local.test:443\r\n\r\n")
	if err != nil {
		t.Fatal(err)
	}
	select {
	case <-entered:
	case <-time.After(time.Second):
		t.Fatal("dial did not start")
	}
	_ = listener.Close()
	select {
	case err := <-done:
		done <- err
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(300 * time.Millisecond):
		t.Fatal("closing listener did not cancel pending dial")
	}
	if got := stats.Snapshot(); got.Active != 0 || got.Errors != 0 {
		t.Fatalf("cancelled server statistics = %+v", got)
	}
}

func TestProxyPreservesListenerLimitWithSharedStats(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	stats := NewProxyStats(2)
	entered := make(chan struct{}, 2)
	handler := func(ctx context.Context, conn net.Conn, _ StreamDialer, _ *ProxyStats) {
		defer conn.Close()
		entered <- struct{}{}
		<-ctx.Done()
	}
	done := make(chan error, 1)
	go func() { done <- serveProxy(ctx, listener, httpTestDialer{}, 1, stats, handler) }()
	t.Cleanup(func() {
		cancel()
		_ = listener.Close()
		select {
		case <-done:
		case <-time.After(time.Second):
			t.Error("server did not stop")
		}
	})
	first, err := net.DialTimeout("tcp", listener.Addr().String(), time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer first.Close()
	select {
	case <-entered:
	case <-time.After(time.Second):
		t.Fatal("first connection not accepted")
	}
	second, err := net.DialTimeout("tcp", listener.Addr().String(), time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer second.Close()
	_ = second.SetReadDeadline(time.Now().Add(300 * time.Millisecond))
	var b [1]byte
	_, err = second.Read(b[:])
	if err == nil {
		t.Fatal("over-limit connection was not closed")
	}
	var timeout net.Error
	if errors.As(err, &timeout) && timeout.Timeout() {
		t.Fatal("shared stats replaced the listener limit")
	}
	if got := stats.Snapshot(); got.Active != 1 || got.Errors != 1 {
		t.Fatalf("limit statistics = %+v", got)
	}
}

func TestSOCKS5DialHasHandshakeDeadline(t *testing.T) {
	client, server := net.Pipe()
	defer client.Close()
	defer server.Close()
	observed := make(chan bool, 1)
	stats := NewProxyStats(1)
	dialer := streamDialFunc(func(ctx context.Context, _ string) (net.Conn, error) {
		deadline, ok := ctx.Deadline()
		observed <- ok && time.Until(deadline) > 0 && time.Until(deadline) <= socksHandshakeTimeout
		return nil, errors.New("controlled SOCKS dial failure")
	})
	done := make(chan struct{})
	go func() { handleSOCKS5(context.Background(), server, dialer, stats); close(done) }()
	_ = client.SetDeadline(time.Now().Add(time.Second))
	if err := writeFull(client, []byte{5, 1, 0}); err != nil {
		t.Fatal(err)
	}
	var greeting [2]byte
	if _, err := io.ReadFull(client, greeting[:]); err != nil {
		t.Fatal(err)
	}
	if err := writeFull(client, []byte{5, 1, 0, 1, 127, 0, 0, 1, 0, 80}); err != nil {
		t.Fatal(err)
	}
	var reply [10]byte
	if _, err := io.ReadFull(client, reply[:]); err != nil || reply[1] != socksReplyFailure {
		t.Fatalf("dial failure reply=%v, error=%v", reply, err)
	}
	if ok := <-observed; !ok {
		t.Error("SOCKS dial does not inherit handshake deadline")
	}
	<-done
	if got := stats.Snapshot().Errors; got != 1 {
		t.Fatalf("dial errors=%d, want 1", got)
	}
}
