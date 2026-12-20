//go:build windows

package luckycore

import (
	"context"
	"net"
	"syscall"
	"testing"

	"github.com/metacubex/sing/common/control"
)

func TestPacketListenWindowsInterfaceOption(t *testing.T) {
	interfaces, err := net.Interfaces()
	if err != nil {
		t.Fatal(err)
	}
	for _, iface := range interfaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback == 0 {
			continue
		}
		config, err := packetListenConfigForInterface(iface.Name)
		if err != nil {
			t.Fatal(err)
		}
		packet, err := config.ListenPacket(context.Background(), "udp4", "0.0.0.0:0")
		if err != nil {
			t.Fatal(err)
		}
		defer packet.Close()
		raw, err := packet.(*net.UDPConn).SyscallConn()
		if err != nil {
			t.Fatal(err)
		}
		var index int
		var optionErr error
		if err := raw.Control(func(fd uintptr) {
			index, optionErr = syscall.GetsockoptInt(syscall.Handle(fd), syscall.IPPROTO_IP, control.IP_UNICAST_IF)
		}); err != nil {
			t.Fatal(err)
		}
		if optionErr != nil {
			t.Fatal(optionErr)
		}
		// Winsock returns IP_UNICAST_IF in host order (setsockopt uses network order).
		if got := index; got != iface.Index {
			t.Fatalf("kernel interface option = %d, want %d", got, iface.Index)
		}
		return
	}
	t.Skip("no active loopback interface")
}
