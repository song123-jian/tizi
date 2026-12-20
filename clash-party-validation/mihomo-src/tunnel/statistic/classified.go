package statistic

import (
	"net/netip"
	"strings"

	"github.com/metacubex/mihomo/common/atomic"
	C "github.com/metacubex/mihomo/constant"
)

// TrafficClass describes payload bytes at the policy-owning core. Relay cores and
// transport wire overhead are intentionally outside this accounting boundary.
type TrafficClass uint8

const (
	TrafficUnknown TrafficClass = iota
	TrafficAccelerated
	TrafficDirect
	TrafficExcluded
	trafficClassCount
)

type trafficCounter struct{ up, down, upTemp, downTemp, upNow, downNow atomic.Int64 }

var carrierGradeNAT = netip.MustParsePrefix("100.64.0.0/10")

func (c *trafficCounter) reset() {
	c.up.Store(0)
	c.down.Store(0)
	c.upTemp.Store(0)
	c.downTemp.Store(0)
	c.upNow.Store(0)
	c.downNow.Store(0)
}
func (c *trafficCounter) tick() { c.upNow.Store(c.upTemp.Swap(0)); c.downNow.Store(c.downTemp.Swap(0)) }

type ClassifiedTraffic struct {
	Up        int64 `json:"up"`
	Down      int64 `json:"down"`
	UpTotal   int64 `json:"upTotal"`
	DownTotal int64 `json:"downTotal"`
}

func ClassifyTraffic(adapter C.AdapterType, m *C.Metadata) TrafficClass {
	if m == nil {
		return TrafficUnknown
	}
	host := strings.ToLower(strings.TrimSuffix(m.Host, "."))
	if m.Type == C.INNER || strings.HasPrefix(m.InName, "luckyboost-internal-") || strings.HasPrefix(m.InUser, "luckyboost-benchmark-") ||
		host == "localhost" || strings.HasSuffix(host, ".localhost") || strings.HasSuffix(host, ".local") || strings.HasSuffix(host, ".lan") {
		return TrafficExcluded
	}
	ip := m.DstIP.Unmap()
	if !ip.IsValid() {
		ip, _ = netip.ParseAddr(host)
	}
	if ip.IsValid() && (ip.IsPrivate() || ip.IsLoopback() || ip.IsLinkLocalUnicast() || ip.IsMulticast() || ip.IsUnspecified() || carrierGradeNAT.Contains(ip)) {
		return TrafficExcluded
	}
	switch adapter {
	case C.Direct, C.Compatible:
		return TrafficDirect
	case C.Reject, C.RejectDrop, C.Dns, C.Pass, C.PassRule, C.Rematch:
		return TrafficExcluded
	default:
		if adapter >= C.Shadowsocks && adapter <= C.GostRelay {
			return TrafficAccelerated
		}
		return TrafficUnknown
	}
}

func (m *Manager) PushUploadedClass(n int64, class TrafficClass) {
	if n <= 0 {
		return
	}
	m.PushUploaded(n)
	if class >= trafficClassCount {
		class = TrafficUnknown
	}
	c := &m.classified[class]
	c.up.Add(n)
	c.upTemp.Add(n)
}
func (m *Manager) PushDownloadedClass(n int64, class TrafficClass) {
	if n <= 0 {
		return
	}
	m.PushDownloaded(n)
	if class >= trafficClassCount {
		class = TrafficUnknown
	}
	c := &m.classified[class]
	c.down.Add(n)
	c.downTemp.Add(n)
}
func (m *Manager) Classified(class TrafficClass) ClassifiedTraffic {
	if class >= trafficClassCount {
		class = TrafficUnknown
	}
	c := &m.classified[class]
	return ClassifiedTraffic{Up: c.upNow.Load(), Down: c.downNow.Load(), UpTotal: c.up.Load(), DownTotal: c.down.Load()}
}
