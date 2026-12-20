package outbound

import (
	"context"
	"io"
	"net"
	"strings"
	"testing"

	C "github.com/metacubex/mihomo/constant"
)

type connectResponseConn struct {
	net.Conn
	response *strings.Reader
}

func (c *connectResponseConn) Read(data []byte) (int, error) {
	return c.response.Read(data)
}

func (c *connectResponseConn) Write(data []byte) (int, error) {
	return len(data), nil
}

func TestHTTPConnectResponseBuffer(t *testing.T) {
	const success = "HTTP/1.1 200 Connection Established\r\n\r\n"
	const firstBytes = "target sent these bytes with the response"
	proxy := &Http{option: &HttpOption{}}
	metadata := &C.Metadata{Host: "example.test", DstPort: 443}
	open := func(response string) (net.Conn, *connectResponseConn, error) {
		transport := &connectResponseConn{response: strings.NewReader(response)}
		conn, err := proxy.StreamConnContext(context.Background(), transport, metadata)
		return conn, transport, err
	}

	buffered, firstTransport, err := open(success + firstBytes)
	if err != nil || buffered == firstTransport {
		t.Fatalf("CONNECT with target bytes returned %T, error %v", buffered, err)
	}

	if conn, _, err := open("HTTP/1.1 405 Method Not Allowed\r\n\r\n"); conn != nil || err == nil {
		t.Fatalf("CONNECT rejection returned %T, error %v", conn, err)
	}
	if conn, _, err := open("invalid reply\r\n"); conn != nil || err == nil {
		t.Fatalf("malformed CONNECT response returned %T, error %v", conn, err)
	}
	if conn, transport, err := open(success); err != nil || conn != transport {
		t.Fatalf("header-only CONNECT returned %T, error %v", conn, err)
	}

	got, err := io.ReadAll(buffered)
	if err != nil || string(got) != firstBytes {
		t.Fatalf("target bytes = %q, error %v", got, err)
	}
}
