package luckycore

import (
	"context"
	"io"
	"net"
	"testing"
	"time"
)

type failingReadConn struct{ net.Conn }

func (c failingReadConn) Read([]byte) (int, error) { return 0, io.ErrUnexpectedEOF }

func TestRelayErrorAccounting(t *testing.T) {
	for _, scenario := range []struct {
		name     string
		cancel   bool
		fail     bool
		buffered bool
		want     uint64
	}{
		{name: "normal-eof-without-half-close"},
		{name: "buffered-without-half-close", buffered: true},
		{name: "active-cancellation", cancel: true},
		{name: "one-io-failure", fail: true, want: 1},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			client, remoteClient := net.Pipe()
			upstream, remoteUpstream := net.Pipe()
			defer remoteClient.Close()
			defer remoteUpstream.Close()
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			stats := NewProxyStats()
			var source net.Conn = client
			if scenario.buffered {
				source = &bufferedConn{Conn: client, reader: client}
			}
			if scenario.fail {
				source = failingReadConn{client}
			}
			done := make(chan struct{})
			go func() { relayStreams(ctx, source, upstream, stats); close(done) }()
			if scenario.cancel {
				cancel()
			} else if !scenario.fail {
				_ = remoteClient.Close()
			}
			select {
			case <-done:
			case <-time.After(time.Second):
				t.Fatal("relay did not terminate")
			}
			if got := stats.Snapshot().Errors; got != scenario.want {
				t.Fatalf("relay errors = %d, want %d", got, scenario.want)
			}
		})
	}
}
