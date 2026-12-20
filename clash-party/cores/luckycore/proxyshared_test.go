package luckycore

import (
	"bufio"
	"context"
	"encoding/binary"
	"fmt"
	"io"
	"net"
	"net/http"
	"strconv"
	"testing"
	"time"
)

// dialTestProxy uses the public wire protocols, not internal handlers.
func dialTestProxy(frontend, address, target string) (net.Conn, *bufio.Reader, error) {
	conn, err := net.DialTimeout("tcp", address, time.Second)
	if err != nil {
		return nil, nil, err
	}
	fail := func(err error) (net.Conn, *bufio.Reader, error) { conn.Close(); return nil, nil, err }
	_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
	reader := bufio.NewReader(conn)
	if frontend == "http" {
		if _, err = fmt.Fprintf(conn, "CONNECT %s HTTP/1.1\r\nHost: %s\r\n\r\n", target, target); err != nil {
			return fail(err)
		}
		response, readErr := http.ReadResponse(reader, &http.Request{Method: http.MethodConnect})
		if readErr != nil {
			return fail(readErr)
		}
		if response.StatusCode != 200 {
			return fail(fmt.Errorf("CONNECT status %d", response.StatusCode))
		}
	} else {
		if err = writeFull(conn, []byte{5, 1, 0}); err != nil {
			return fail(err)
		}
		var greeting [2]byte
		if _, err = io.ReadFull(reader, greeting[:]); err != nil {
			return fail(err)
		}
		if greeting != [2]byte{5, 0} {
			return fail(fmt.Errorf("invalid greeting %v", greeting))
		}
		host, portText, splitErr := net.SplitHostPort(target)
		if splitErr != nil {
			return fail(splitErr)
		}
		port, parseErr := strconv.ParseUint(portText, 10, 16)
		if parseErr != nil || len(host) > 255 {
			return fail(fmt.Errorf("invalid target %q", target))
		}
		request := append([]byte{5, 1, 0, socksAddressDomain, byte(len(host))}, host...)
		request = binary.BigEndian.AppendUint16(request, uint16(port))
		if err = writeFull(conn, request); err != nil {
			return fail(err)
		}
		var reply [4]byte
		if _, err = io.ReadFull(reader, reply[:]); err != nil {
			return fail(err)
		}
		if reply[0] != 5 || reply[1] != 0 {
			return fail(fmt.Errorf("SOCKS reply %v", reply))
		}
		if _, err = readSOCKSHost(reader, reply[3]); err != nil {
			return fail(err)
		}
		var boundPort [2]byte
		if _, err = io.ReadFull(reader, boundPort[:]); err != nil {
			return fail(err)
		}
	}
	return conn, reader, nil
}

func awaitStats(t *testing.T, stats *ProxyStats, predicate func(ProxyStatsSnapshot) bool) ProxyStatsSnapshot {
	t.Helper()
	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		snapshot := stats.Snapshot()
		if predicate(snapshot) {
			return snapshot
		}
		time.Sleep(time.Millisecond)
	}
	snapshot := stats.Snapshot()
	t.Fatalf("statistics did not settle: %+v", snapshot)
	return snapshot
}

func TestProxySharesLimitAcrossSOCKSAndHTTP(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	stats := NewProxyStats(1)
	dialer := echoDialer{targets: make(chan string, 2)}
	addresses := make(map[string]string)
	done := make(chan error, 2)
	for _, frontend := range []string{"socks", "http"} {
		listener, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		addresses[frontend] = listener.Addr().String()
		if frontend == "socks" {
			go func() { done <- ServeSOCKS5WithStats(ctx, listener, dialer, 2, stats) }()
		} else {
			go func() { done <- ServeHTTPConnect(ctx, listener, dialer, 2, stats) }()
		}
	}
	t.Cleanup(func() {
		cancel()
		for i := 0; i < 2; i++ {
			select {
			case err := <-done:
				if err != nil {
					t.Error(err)
				}
			case <-time.After(time.Second):
				t.Error("server did not stop")
			}
		}
		if got := stats.Snapshot(); got.Active != 0 {
			t.Errorf("active connections after cancellation: %+v", got)
		}
	})
	for index, frontend := range []string{"socks", "http"} {
		connection, reader, err := dialTestProxy(frontend, addresses[frontend], "echo.test:443")
		if err != nil {
			t.Fatal(err)
		}
		payload := []byte("shared-concurrency-check")
		if err := writeFull(connection, payload); err != nil {
			connection.Close()
			t.Fatal(err)
		}
		got := make([]byte, len(payload))
		if _, err := io.ReadFull(reader, got); err != nil || string(got) != string(payload) {
			connection.Close()
			t.Fatalf("echo %q, error %v", got, err)
		}
		other := "socks"
		if frontend == "socks" {
			other = "http"
		}
		rejected, err := net.DialTimeout("tcp", addresses[other], time.Second)
		if err != nil {
			connection.Close()
			t.Fatal(err)
		}
		_ = rejected.SetReadDeadline(time.Now().Add(time.Second))
		var b [1]byte
		_, readErr := rejected.Read(b[:])
		rejected.Close()
		if readErr == nil {
			connection.Close()
			t.Fatal("over-limit connection remained open")
		}
		if timeout, ok := readErr.(net.Error); ok && timeout.Timeout() {
			connection.Close()
			t.Fatal("over-limit connection was not rejected promptly")
		}
		connection.Close()
		awaitStats(t, stats, func(s ProxyStatsSnapshot) bool {
			return s.Active == 0 && s.Completed == uint64(index+1) && s.Errors == uint64(index+1)
		})
	}
	got := stats.Snapshot()
	if got.Accepted != 2 || got.UploadBytes != 2*uint64(len("shared-concurrency-check")) || got.DownloadBytes != got.UploadBytes {
		t.Fatalf("shared counters = %+v", got)
	}
}
