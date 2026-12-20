package luckycore

import (
	"testing"
	"time"
)

func TestProxyStatsReportsByteCountsAndRates(t *testing.T) {
	stats := NewProxyStats(3)
	stats.addUpload(2_000_000)
	stats.addDownload(4_000_000)

	snapshot := stats.Snapshot()
	if snapshot.UploadBytes != 2_000_000 || snapshot.DownloadBytes != 4_000_000 {
		t.Fatalf("byte counts = up %d/down %d", snapshot.UploadBytes, snapshot.DownloadBytes)
	}
	if snapshot.SampleWindowSeconds <= 0 || snapshot.SampleWindowSeconds > trafficWindowSeconds {
		t.Fatalf("sample window = %f", snapshot.SampleWindowSeconds)
	}
	if snapshot.UploadMBPerSec <= 0 || snapshot.DownloadMBPerSec <= 0 {
		t.Fatalf("rolling rates were not populated: %+v", snapshot)
	}
	if cap(stats.slots) != 3 {
		t.Fatalf("shared concurrency limit = %d, want 3", cap(stats.slots))
	}

	// Traffic must age out of the rolling window while lifetime bytes remain.
	stats.bucketMu.Lock()
	for index := range stats.buckets {
		if stats.buckets[index].second != 0 {
			stats.buckets[index].second -= trafficWindowSeconds + 1
		}
	}
	stats.bucketMu.Unlock()
	snapshot = stats.Snapshot()
	if snapshot.UploadBytes != 2_000_000 || snapshot.UploadMBPerSec != 0 {
		t.Fatalf("expired sample changed lifetime/rolling values: %+v", snapshot)
	}
	if snapshot.AverageUploadMBPerSec <= 0 {
		t.Fatalf("process average should remain available: %+v", snapshot)
	}
}

func TestProxyStatsActiveAndCompleted(t *testing.T) {
	stats := NewProxyStats()
	finish := stats.begin()
	if got := stats.Snapshot().Active; got != 1 {
		t.Fatalf("active = %d, want 1", got)
	}
	time.Sleep(time.Millisecond)
	finish()
	snapshot := stats.Snapshot()
	if snapshot.Active != 0 || snapshot.Accepted != 1 || snapshot.Completed != 1 {
		t.Fatalf("connection counters = %+v", snapshot)
	}
}
