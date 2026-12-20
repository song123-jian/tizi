//go:build android

package outbound

import (
    "context"
    "net"
    "sync/atomic"

    "github.com/metacubex/sing-quic/hysteria2"
    M "github.com/metacubex/sing/common/metadata"
    "github.com/mihomo-party-org/luckycore"
)

// The same compatibility host owns TUN, DNS, rules and socket protection in both modes.
var LuckyCompatibility atomic.Bool
var LuckyClientsCreated atomic.Int64

type luckyHysteria2Client interface {
    DialConn(context.Context, M.Socksaddr) (net.Conn, error)
    ListenPacket(context.Context) (net.PacketConn, error)
    CloseWithError(error) error
}

type luckyLifecycleClient struct { *luckycore.Hysteria2Core }
func (c *luckyLifecycleClient) CloseWithError(_ error) error { return c.Close() }

func newLuckyCompatibleClient(options hysteria2.ClientOptions) (luckyHysteria2Client, error) {
    if !LuckyCompatibility.Load() { return hysteria2.NewClient(options) }
    client, err := luckycore.NewHysteria2CoreWithOptions(options.Context, options)
    if err != nil { return nil, err }
    LuckyClientsCreated.Add(1)
    return &luckyLifecycleClient{client}, nil
}
