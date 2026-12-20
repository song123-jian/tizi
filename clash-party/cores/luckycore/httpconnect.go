package luckycore

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
	"strconv"
	"strings"
	"time"
)

var errHTTPConnectLoopbackRequired = errors.New("LuckyCore HTTP CONNECT must bind to a loopback address")

const (
	httpConnectHandshakeTimeout = 10 * time.Second
	httpConnectMaxHeaderBytes   = 32 * 1024
)

var errHTTPConnectHeaderTooLarge = errors.New("HTTP CONNECT header exceeds 32 KiB")

// ServeHTTPConnect exposes an HTTP CONNECT proxy on a loopback listener.
// Only CONNECT is accepted; the upstream transport remains the configured
// Hysteria2 TCP stream engine.
func ServeHTTPConnect(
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
		return errHTTPConnectLoopbackRequired
	}
	return serveProxy(ctx, listener, dialer, maxConnections, stats, handleHTTPConnect)
}

func handleHTTPConnect(ctx context.Context, client net.Conn, dialer StreamDialer, stats *ProxyStats) {
	defer client.Close()
	fail := func() {
		if ctx.Err() == nil {
			stats.markError()
		}
	}
	handshakeCtx, cancelHandshake := context.WithTimeout(ctx, httpConnectHandshakeTimeout)
	defer cancelHandshake()
	deadline, _ := handshakeCtx.Deadline()
	_ = client.SetDeadline(deadline)
	reader := bufio.NewReaderSize(client, httpConnectMaxHeaderBytes)
	request, err := readHTTPConnectRequest(reader)
	if err != nil {
		status := http.StatusBadRequest
		if errors.Is(err, errHTTPConnectHeaderTooLarge) {
			status = http.StatusRequestHeaderFieldsTooLarge
		}
		writeHTTPError(client, status)
		fail()
		return
	}
	if request.Method != http.MethodConnect {
		writeHTTPError(client, http.StatusMethodNotAllowed)
		fail()
		return
	}
	// CONNECT has no request body. Do not drain an untrusted body: it can
	// block the handshake or consume bytes belonging to the tunnel.
	if request.ContentLength != 0 || len(request.TransferEncoding) != 0 {
		writeHTTPError(client, http.StatusBadRequest)
		fail()
		return
	}
	target, err := connectTarget(request)
	if err != nil {
		writeHTTPError(client, http.StatusBadRequest)
		fail()
		return
	}
	upstream, err := dialer.DialContext(handshakeCtx, target)
	if err != nil {
		writeHTTPError(client, http.StatusBadGateway)
		fail()
		return
	}
	if _, err := io.WriteString(client, "HTTP/1.1 200 Connection Established\r\n\r\n"); err != nil {
		_ = upstream.Close()
		fail()
		return
	}
	cancelHandshake()
	_ = client.SetDeadline(time.Time{})
	relayStreams(ctx, &bufferedConn{Conn: client, reader: reader}, upstream, stats)
}

// Bound only the header. A LimitReader around the complete connection would
// silently cap a valid tunnel, while draining a parsed body could swallow data.
func readHTTPConnectRequest(reader *bufio.Reader) (*http.Request, error) {
	var header []byte
	for {
		line, err := reader.ReadSlice('\n')
		if len(header)+len(line) > httpConnectMaxHeaderBytes || errors.Is(err, bufio.ErrBufferFull) {
			return nil, errHTTPConnectHeaderTooLarge
		}
		header = append(header, line...)
		if err != nil {
			return nil, err
		}
		if bytes.Equal(line, []byte("\r\n")) || bytes.Equal(line, []byte("\n")) {
			return http.ReadRequest(bufio.NewReader(bytes.NewReader(header)))
		}
	}
}

func connectTarget(request *http.Request) (string, error) {
	target := strings.TrimSpace(request.Host)
	if target == "" && request.URL != nil {
		target = strings.TrimSpace(request.URL.Host)
	}
	if target == "" {
		return "", errors.New("CONNECT target is empty")
	}
	host, portText, err := net.SplitHostPort(target)
	if err != nil {
		return "", fmt.Errorf("CONNECT target must be host:port: %w", err)
	}
	if host == "" {
		return "", errors.New("CONNECT host is empty")
	}
	port, err := strconv.ParseUint(portText, 10, 16)
	if err != nil || port == 0 {
		return "", errors.New("CONNECT port is invalid")
	}
	if parsed, err := netip.ParseAddr(host); err == nil {
		host = parsed.String()
	}
	return net.JoinHostPort(host, strconv.Itoa(int(port))), nil
}

func writeHTTPError(writer io.Writer, status int) {
	_, _ = fmt.Fprintf(writer, "HTTP/1.1 %d %s\r\nConnection: close\r\nContent-Length: 0\r\n\r\n", status, http.StatusText(status))
}
