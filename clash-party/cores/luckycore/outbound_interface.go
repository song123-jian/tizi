package luckycore

import (
	"fmt"
	"net"
	"strings"

	"github.com/metacubex/sing/common/control"
)

// packetListenConfigForInterface is fail-closed when a caller explicitly selects
// an interface. It neither changes system routes nor falls back to another VPN.
// Hostname resolution still uses the system resolver; use an IP node address in
// controlled route comparisons.
func packetListenConfigForInterface(name string) (net.ListenConfig, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return net.ListenConfig{}, nil
	}
	iface, err := net.InterfaceByName(name)
	if err != nil {
		return net.ListenConfig{}, fmt.Errorf("resolve outbound interface: %w", err)
	}
	if iface.Flags&net.FlagUp == 0 {
		return net.ListenConfig{}, fmt.Errorf("outbound interface %q is down", name)
	}
	return net.ListenConfig{Control: control.BindToInterface(nil, iface.Name, iface.Index)}, nil
}
