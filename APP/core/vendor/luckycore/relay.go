package luckycore

import (
	"context"
	"errors"
	"io"
	"net"
)

// relaySOCKS is retained for focused package tests and compatibility with the
// original internal helper; production servers use relayStreams directly.
func relaySOCKS(ctx context.Context, client, upstream net.Conn) {
	relayStreams(ctx, client, upstream, nil)
}

// relayStreams copies both directions until both streams have reached a
// terminal state. It preserves TCP half-close when both endpoints support it;
// otherwise it closes both endpoints so a relay cannot remain stuck forever.
func relayStreams(ctx context.Context, client, upstream net.Conn, stats *ProxyStats) {
	type copyResult struct {
		err                error
		halfCloseSupported bool
	}
	closeConnections := func() {
		_ = client.Close()
		_ = upstream.Close()
	}
	defer closeConnections()

	results := make(chan copyResult, 2)
	copyDirection := func(destination, source net.Conn, upload bool) {
		var writer io.Writer = destination
		if stats != nil {
			writer = countingWriter{Writer: destination, add: func(n int64) {
				if upload {
					stats.addUpload(n)
				} else {
					stats.addDownload(n)
				}
			}}
		}
		_, copyErr := io.Copy(writer, source)
		halfCloseSupported := false
		if closeWriter, ok := destination.(interface{ CloseWrite() error }); ok {
			closeErr := closeWriter.CloseWrite()
			halfCloseSupported = closeErr == nil
			if copyErr == nil && !errors.Is(closeErr, errHalfCloseUnsupported) {
				copyErr = closeErr
			}
		}
		results <- copyResult{err: copyErr, halfCloseSupported: halfCloseSupported}
	}
	go copyDirection(upstream, client, true)
	go copyDirection(client, upstream, false)

	closing := false
	ctxDone := ctx.Done()
	for remaining := 2; remaining > 0; {
		select {
		case <-ctxDone:
			closing = true
			closeConnections()
			ctxDone = nil
		case result := <-results:
			remaining--
			if result.err != nil || !result.halfCloseSupported {
				// Count at most one genuine I/O error per relay. Cancellation,
				// missing half-close support and induced close errors are not failures.
				if !closing && ctx.Err() == nil && result.err != nil {
					stats.markError()
				}
				closing = true
				// Without a send-half-close operation, the peer cannot observe EOF;
				// close both sides instead of leaving the other copy blocked forever.
				closeConnections()
				ctxDone = nil
			}
		}
	}
}

type countingWriter struct {
	io.Writer
	add func(int64)
}

func (w countingWriter) Write(p []byte) (int, error) {
	n, err := w.Writer.Write(p)
	if n > 0 && w.add != nil {
		w.add(int64(n))
	}
	return n, err
}

// bufferedConn lets HTTP CONNECT hand any bytes buffered while parsing the
// request to the relay without losing them.
type bufferedConn struct {
	net.Conn
	reader io.Reader
}

func (c *bufferedConn) Read(p []byte) (int, error) {
	return c.reader.Read(p)
}

var errHalfCloseUnsupported = errors.New("underlying connection does not support half-close")

func (c *bufferedConn) CloseWrite() error {
	closeWriter, ok := c.Conn.(interface{ CloseWrite() error })
	if !ok {
		return errHalfCloseUnsupported
	}
	return closeWriter.CloseWrite()
}

var _ net.Conn = (*bufferedConn)(nil)
