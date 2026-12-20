package luckycore

import (
	"context"
	"encoding/json"
	"net"
	"testing"
)

func TestHysteria2RejectsUnknownOutboundInterface(t *testing.T) {
	var config Hysteria2Config
	if err := json.Unmarshal([]byte(`{"server":"127.0.0.1","port":443,"interfaceName":"luckycore-no-such-interface-4217"}`), &config); err != nil {
		t.Fatal(err)
	}
	core, err := NewHysteria2Core(context.Background(), config)
	if core != nil {
		_ = core.Close()
	}
	if err == nil {
		t.Fatal("an explicitly selected missing outbound interface must fail closed, not use the default VPN route")
	}
}

func TestPacketListenDefaultLeavesRoutingUnchanged(t *testing.T) {
	config, err := packetListenConfigForInterface("  ")
	if err != nil || config.Control != nil {
		t.Fatalf("default listen config = %v, control present=%v", err, config.Control != nil)
	}
}

func TestPacketListenSelectedInterfaceOpensUDPSocket(t *testing.T) {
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
		if config.Control == nil {
			t.Fatal("selected interface has no socket control")
		}
		packet, err := config.ListenPacket(context.Background(), "udp4", "0.0.0.0:0")
		if err != nil {
			t.Fatal(err)
		}
		if err := packet.Close(); err != nil {
			t.Fatal(err)
		}
		return
	}
	t.Skip("no active loopback interface")
}
