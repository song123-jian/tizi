package main

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"testing"
	"time"

	"github.com/mihomo-party-org/luckycore"
)

func TestServeMetricsHealthAndCounters(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	stats := luckycore.NewProxyStats(2)
	serveDone := make(chan error, 1)
	go func() { serveDone <- serveMetrics(ctx, listener, stats) }()
	t.Cleanup(func() {
		cancel()
		select {
		case err := <-serveDone:
			if err != nil {
				t.Errorf("metrics server shutdown: %v", err)
			}
		case <-time.After(3 * time.Second):
			t.Error("metrics server did not stop")
		}
	})

	client := &http.Client{Timeout: time.Second}
	baseURL := "http://" + listener.Addr().String()
	response, err := client.Get(baseURL + "/healthz")
	if err != nil {
		t.Fatal(err)
	}
	var health map[string]any
	if err := json.NewDecoder(response.Body).Decode(&health); err != nil {
		_ = response.Body.Close()
		t.Fatal(err)
	}
	_ = response.Body.Close()
	if response.StatusCode != http.StatusOK || health["status"] != "process-ready" || health["tun"] != false {
		t.Fatalf("health response = status %d, body %#v", response.StatusCode, health)
	}
	capabilities, ok := health["capabilities"].(map[string]any)
	if !ok || capabilities["status"] != "experimental" {
		t.Fatalf("health capabilities = %#v", health["capabilities"])
	}
	supports, ok := capabilities["supports"].(map[string]any)
	if !ok || supports["tun"] != false || supports["udpProxy"] != false || supports["tcpProxy"] != true {
		t.Fatalf("health support declaration = %#v", capabilities["supports"])
	}
	safety, ok := capabilities["safety"].(map[string]any)
	if !ok || safety["productionReady"] != false || safety["externalIntegration"] != false {
		t.Fatalf("health safety declaration = %#v", capabilities["safety"])
	}

	response, err = client.Get(baseURL + "/capabilities")
	if err != nil {
		t.Fatal(err)
	}
	var capabilityProbe luckycore.CapabilitySet
	if err := json.NewDecoder(response.Body).Decode(&capabilityProbe); err != nil {
		_ = response.Body.Close()
		t.Fatal(err)
	}
	_ = response.Body.Close()
	if response.StatusCode != http.StatusOK || capabilityProbe.SchemaVersion != 1 || capabilityProbe.Safety.ProductionReady {
		t.Fatalf("capability probe = status %d, body %+v", response.StatusCode, capabilityProbe)
	}

	response, err = client.Get(baseURL + "/metrics")
	if err != nil {
		t.Fatal(err)
	}
	var metrics luckycore.ProxyStatsSnapshot
	if err := json.NewDecoder(response.Body).Decode(&metrics); err != nil {
		_ = response.Body.Close()
		t.Fatal(err)
	}
	_ = response.Body.Close()
	if response.StatusCode != http.StatusOK || metrics.UploadBytes != 0 {
		t.Fatalf("metrics response = status %d, body %+v", response.StatusCode, metrics)
	}
}

func TestEnsureLoopback(t *testing.T) {
	for _, address := range []string{"127.0.0.1:10708", "[::1]:10708"} {
		if err := ensureLoopback(address); err != nil {
			t.Errorf("ensureLoopback(%q) = %v", address, err)
		}
	}
	for _, address := range []string{"0.0.0.0:10708", "localhost:10708", "10.0.0.1:10708", "bad"} {
		if err := ensureLoopback(address); err == nil {
			t.Errorf("ensureLoopback(%q) unexpectedly succeeded", address)
		}
	}
}
