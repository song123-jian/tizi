package statistic

import (
	"errors"
	"io"
	"net"
	"net/netip"
	"sync"
	"testing"

	"github.com/metacubex/mihomo/common/buf"
	C "github.com/metacubex/mihomo/constant"
)

func TestClassifyTraffic(t *testing.T) {
	tests := []struct {
		name string
		kind C.AdapterType
		meta *C.Metadata
		want TrafficClass
	}{
		{"unknown metadata", C.Hysteria2, nil, TrafficUnknown},
		{"proxy", C.Hysteria2, &C.Metadata{Host: "example.com"}, TrafficAccelerated},
		{"direct", C.Direct, &C.Metadata{Host: "example.com"}, TrafficDirect},
		{"compatible direct", C.Compatible, &C.Metadata{Host: "example.com"}, TrafficDirect},
		{"group unresolved", C.Selector, &C.Metadata{Host: "example.com"}, TrafficUnknown},
		{"reject", C.Reject, &C.Metadata{Host: "example.com"}, TrafficExcluded},
		{"internal", C.Hysteria2, &C.Metadata{Host: "example.com", Type: C.INNER}, TrafficExcluded},
		{"relay", C.Socks5, &C.Metadata{Host: "example.com", InName: "luckyboost-internal-relay"}, TrafficExcluded},
		{"benchmark", C.Hysteria2, &C.Metadata{Host: "example.com", InUser: "luckyboost-benchmark-ab"}, TrafficExcluded},
		{"localhost", C.Hysteria2, &C.Metadata{Host: "LOCALHOST."}, TrafficExcluded},
		{"mdns", C.Hysteria2, &C.Metadata{Host: "device.Local"}, TrafficExcluded},
		{"lan", C.Hysteria2, &C.Metadata{Host: "router.lan"}, TrafficExcluded},
		{"private v4", C.Hysteria2, &C.Metadata{DstIP: netip.MustParseAddr("192.168.1.1")}, TrafficExcluded},
		{"private v6", C.Hysteria2, &C.Metadata{DstIP: netip.MustParseAddr("fd00::1")}, TrafficExcluded},
		{"mapped private", C.Hysteria2, &C.Metadata{DstIP: netip.MustParseAddr("::ffff:10.0.0.1")}, TrafficExcluded},
		{"cgnat", C.Hysteria2, &C.Metadata{DstIP: netip.MustParseAddr("100.64.1.1")}, TrafficExcluded},
		{"loopback host", C.Hysteria2, &C.Metadata{Host: "127.0.0.1"}, TrafficExcluded},
		{"multicast", C.Hysteria2, &C.Metadata{DstIP: netip.MustParseAddr("ff02::1")}, TrafficExcluded},
		{"public", C.Hysteria2, &C.Metadata{DstIP: netip.MustParseAddr("1.1.1.1")}, TrafficAccelerated},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := ClassifyTraffic(tt.kind, tt.meta); got != tt.want {
				t.Fatalf("got %d, want %d", got, tt.want)
			}
		})
	}
}

func TestClassifiedConservationAndReset(t *testing.T) {
	m := &Manager{}
	for class := TrafficUnknown; class < trafficClassCount; class++ {
		m.PushUploadedClass(13, class)
		m.PushDownloadedClass(17, class)
		m.classified[class].tick()
		if got := m.Classified(class); got != (ClassifiedTraffic{13, 17, 13, 17}) {
			t.Fatalf("class %d: %+v", class, got)
		}
	}
	up, down := m.Total()
	if up != 52 || down != 68 {
		t.Fatalf("aggregate mismatch %d %d", up, down)
	}
	m.PushUploadedClass(-5, TrafficAccelerated)
	m.PushDownloadedClass(-7, TrafficAccelerated)
	if up, down = m.Total(); up != 52 || down != 68 {
		t.Fatal("non-positive counts changed totals")
	}
	m.ResetStatistic()
	for class := TrafficUnknown; class < trafficClassCount; class++ {
		m.classified[class].tick()
		if got := m.Classified(class); got != (ClassifiedTraffic{}) {
			t.Fatalf("class %d not reset: %+v", class, got)
		}
	}
	if up, down = m.Total(); up != 0 || down != 0 {
		t.Fatal("aggregate not reset")
	}
	m.PushUploadedClass(9, TrafficClass(255))
	if m.Classified(TrafficUnknown).UpTotal != 9 {
		t.Fatal("invalid class was lost")
	}
}

func TestClassifiedConcurrentPush(t *testing.T) {
	m := &Manager{}
	var wg sync.WaitGroup
	for worker := 0; worker < 8; worker++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < 1000; i++ {
				m.PushUploadedClass(3, TrafficAccelerated)
				m.PushDownloadedClass(7, TrafficDirect)
			}
		}()
	}
	wg.Wait()
	if up, down := m.Total(); up != 24000 || down != 56000 {
		t.Fatalf("lost concurrent bytes %d %d", up, down)
	}
	if m.Classified(TrafficAccelerated).UpTotal != 24000 || m.Classified(TrafficDirect).DownTotal != 56000 {
		t.Fatal("classified and aggregate totals differ")
	}
}

type classifiedTestConn struct {
	C.Conn
	fail bool
}

func (c *classifiedTestConn) OutboundType() C.AdapterType { return C.Hysteria2 }
func (c *classifiedTestConn) Chains() C.Chain             { return C.Chain{"DIRECT"} }
func (c *classifiedTestConn) ProviderChains() C.Chain     { return nil }
func (c *classifiedTestConn) RemoteDestination() string   { return "1.1.1.1" }
func (c *classifiedTestConn) Close() error                { return nil }
func (c *classifiedTestConn) Read(b []byte) (int, error)  { return copy(b, "hello"), io.EOF }
func (c *classifiedTestConn) Write(b []byte) (int, error) { return len(b) - 1, io.ErrShortWrite }
func (c *classifiedTestConn) ReadBuffer(b *buf.Buffer) error {
	_, err := b.Write([]byte("hello"))
	return err
}
func (c *classifiedTestConn) WriteBuffer(b *buf.Buffer) error {
	b.Release()
	if c.fail {
		return errors.New("write failed")
	}
	return nil
}

func TestTCPTrackerAllAccountingPaths(t *testing.T) {
	m := &Manager{}
	c := &classifiedTestConn{}
	tracker := NewTCPTracker(c, m, &C.Metadata{Host: "example.com"}, nil, 2, 3, true)
	defer tracker.Close()
	// A misleading node name must never change the actual transport class.
	_, _ = tracker.Read(make([]byte, 16))
	_, _ = tracker.Write([]byte("hello"))
	rb := buf.New()
	defer rb.Release()
	_ = tracker.ReadBuffer(rb)
	_ = tracker.WriteBuffer(buf.As([]byte("hello")))
	_, reads := tracker.UnwrapReader()
	_, writes := tracker.UnwrapWriter()
	reads[0](7)
	writes[0](11)
	c.fail = true
	_ = tracker.WriteBuffer(buf.As([]byte("failed")))
	want := ClassifiedTraffic{UpTotal: 22, DownTotal: 20}
	if got := m.Classified(TrafficAccelerated); got != want {
		t.Fatalf("got %+v, want %+v", got, want)
	}
	if tracker.UploadTotal.Load() != 22 || tracker.DownloadTotal.Load() != 20 {
		t.Fatal("tracker totals differ")
	}
	if up, down := m.Total(); up != 22 || down != 20 {
		t.Fatal("aggregate duplicated bytes")
	}
}

func TestTrackerWithoutManagerAccounting(t *testing.T) {
	m := &Manager{}
	tracker := NewTCPTracker(&classifiedTestConn{}, m, &C.Metadata{Host: "example.com"}, nil, 2, 3, false)
	defer tracker.Close()
	_, _ = tracker.Write([]byte("hello"))
	_, _ = tracker.Read(make([]byte, 16))
	if up, down := m.Total(); up != 0 || down != 0 {
		t.Fatal("internal tracker polluted manager")
	}
	if tracker.UploadTotal.Load() != 6 || tracker.DownloadTotal.Load() != 8 {
		t.Fatal("per-connection counters missing")
	}
}

type classifiedTestPacket struct{ C.PacketConn }

func (c *classifiedTestPacket) OutboundType() C.AdapterType { return C.Socks5 }
func (c *classifiedTestPacket) Chains() C.Chain             { return nil }
func (c *classifiedTestPacket) ProviderChains() C.Chain     { return nil }
func (c *classifiedTestPacket) RemoteDestination() string   { return "1.1.1.1" }
func (c *classifiedTestPacket) Close() error                { return nil }
func (c *classifiedTestPacket) ReadFrom(b []byte) (int, net.Addr, error) {
	return copy(b, "hello"), &net.UDPAddr{}, nil
}
func (c *classifiedTestPacket) WriteTo(b []byte, _ net.Addr) (int, error) {
	return len(b) - 1, io.ErrShortWrite
}
func (c *classifiedTestPacket) WaitReadFrom() ([]byte, func(), net.Addr, error) {
	return []byte("hello"), func() {}, &net.UDPAddr{}, nil
}

func TestUDPTrackerAllAccountingPaths(t *testing.T) {
	m := &Manager{}
	tracker := NewUDPTracker(&classifiedTestPacket{}, m, &C.Metadata{Host: "example.com"}, nil, 2, 3, true)
	defer tracker.Close()
	_, _, _ = tracker.ReadFrom(make([]byte, 16))
	_, _ = tracker.WriteTo([]byte("hello"), &net.UDPAddr{})
	_, put, _, _ := tracker.WaitReadFrom()
	put()
	if got := m.Classified(TrafficAccelerated); got.UpTotal != 6 || got.DownTotal != 13 {
		t.Fatalf("UDP byte mismatch %+v", got)
	}
}

func BenchmarkClassifiedAccounting(b *testing.B) {
	m := &Manager{}
	b.ReportAllocs()
	for i := 0; i < b.N; i++ {
		m.PushUploadedClass(16384, TrafficAccelerated)
	}
}
