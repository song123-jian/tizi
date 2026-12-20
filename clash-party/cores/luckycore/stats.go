package luckycore

import (
	"sync"
	"sync/atomic"
	"time"
)

const trafficWindowSeconds = 5

type trafficBucket struct {
	second   int64
	upload   uint64
	download uint64
}

// ProxyStats is intentionally transport-level telemetry. It reports bytes
// relayed by the local proxy frontends, not GPT tokens or provider-side bytes.
type ProxyStats struct {
	startedAt atomic.Int64
	accepted  atomic.Uint64
	active    atomic.Int64
	completed atomic.Uint64
	errors    atomic.Uint64
	upload    atomic.Uint64
	download  atomic.Uint64
	slots     chan struct{}
	bucketMu  sync.Mutex
	buckets   [trafficWindowSeconds]trafficBucket
}

func NewProxyStats(maxConnections ...int) *ProxyStats {
	limit := 128
	if len(maxConnections) > 0 && maxConnections[0] > 0 {
		limit = maxConnections[0]
	}
	stats := &ProxyStats{slots: make(chan struct{}, limit)}
	stats.startedAt.Store(time.Now().UnixNano())
	return stats
}

func (s *ProxyStats) begin() func() {
	if s == nil {
		return func() {}
	}
	s.accepted.Add(1)
	s.active.Add(1)
	return func() {
		s.active.Add(-1)
		s.completed.Add(1)
	}
}

func (s *ProxyStats) addUpload(n int64) {
	if s != nil && n > 0 {
		s.upload.Add(uint64(n))
		s.recordTraffic(uint64(n), 0)
	}
}

func (s *ProxyStats) addDownload(n int64) {
	if s != nil && n > 0 {
		s.download.Add(uint64(n))
		s.recordTraffic(0, uint64(n))
	}
}

func (s *ProxyStats) recordTraffic(upload, download uint64) {
	second := time.Now().Unix()
	index := second % trafficWindowSeconds
	s.bucketMu.Lock()
	bucket := &s.buckets[index]
	if bucket.second != second {
		*bucket = trafficBucket{second: second}
	}
	bucket.upload += upload
	bucket.download += download
	s.bucketMu.Unlock()
}

func (s *ProxyStats) markError() {
	if s != nil {
		s.errors.Add(1)
	}
}

type ProxyStatsSnapshot struct {
	UptimeSeconds           float64 `json:"uptimeSeconds"`
	SampleWindowSeconds     float64 `json:"sampleWindowSeconds"`
	Accepted                uint64  `json:"accepted"`
	Active                  int64   `json:"active"`
	Completed               uint64  `json:"completed"`
	Errors                  uint64  `json:"errors"`
	UploadBytes             uint64  `json:"uploadBytes"`
	DownloadBytes           uint64  `json:"downloadBytes"`
	UploadMBPerSec          float64 `json:"uploadMBPerSec"`
	DownloadMBPerSec        float64 `json:"downloadMBPerSec"`
	AverageUploadMBPerSec   float64 `json:"averageUploadMBPerSec"`
	AverageDownloadMBPerSec float64 `json:"averageDownloadMBPerSec"`
}

func (s *ProxyStats) Snapshot() ProxyStatsSnapshot {
	if s == nil {
		return ProxyStatsSnapshot{}
	}
	started := time.Unix(0, s.startedAt.Load())
	seconds := time.Since(started).Seconds()
	if seconds <= 0 {
		seconds = 0.001
	}
	upload := s.upload.Load()
	download := s.download.Load()
	windowSeconds := seconds
	if windowSeconds > trafficWindowSeconds {
		windowSeconds = trafficWindowSeconds
	}
	if windowSeconds < 0.001 {
		windowSeconds = 0.001
	}
	var windowUpload, windowDownload uint64
	currentSecond := time.Now().Unix()
	s.bucketMu.Lock()
	for _, bucket := range s.buckets {
		if bucket.second >= currentSecond-trafficWindowSeconds+1 && bucket.second <= currentSecond {
			windowUpload += bucket.upload
			windowDownload += bucket.download
		}
	}
	s.bucketMu.Unlock()
	return ProxyStatsSnapshot{
		UptimeSeconds:           seconds,
		SampleWindowSeconds:     windowSeconds,
		Accepted:                s.accepted.Load(),
		Active:                  s.active.Load(),
		Completed:               s.completed.Load(),
		Errors:                  s.errors.Load(),
		UploadBytes:             upload,
		DownloadBytes:           download,
		UploadMBPerSec:          float64(windowUpload) / windowSeconds / 1_000_000,
		DownloadMBPerSec:        float64(windowDownload) / windowSeconds / 1_000_000,
		AverageUploadMBPerSec:   float64(upload) / seconds / 1_000_000,
		AverageDownloadMBPerSec: float64(download) / seconds / 1_000_000,
	}
}
