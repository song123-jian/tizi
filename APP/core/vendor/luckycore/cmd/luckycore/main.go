package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/netip"
	"os"
	"os/signal"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/mihomo-party-org/luckycore"
)

type fileConfig struct {
	Listen         string                    `json:"listen"`
	HTTPListen     string                    `json:"httpListen,omitempty"`
	MetricsListen  string                    `json:"metricsListen,omitempty"`
	MaxConnections int                       `json:"maxConnections,omitempty"`
	Hysteria2      luckycore.Hysteria2Config `json:"hysteria2"`
}

func main() {
	if err := run(); err != nil {
		log.Print(err)
		os.Exit(1)
	}
}

func run() error {
	configPath := flag.String("config", "luckycore.json", "path to a local LuckyCore JSON config")
	flag.Parse()

	file, err := os.Open(*configPath)
	if err != nil {
		return fmt.Errorf("open config: %w", err)
	}
	defer file.Close()
	decoder := json.NewDecoder(io.LimitReader(file, 64*1024))
	decoder.DisallowUnknownFields()
	var config fileConfig
	if err := decoder.Decode(&config); err != nil {
		return fmt.Errorf("decode config: %w", err)
	}
	if err := ensureLoopback(config.Listen); err != nil {
		return err
	}
	if config.HTTPListen != "" {
		if err := ensureLoopback(config.HTTPListen); err != nil {
			return fmt.Errorf("httpListen: %w", err)
		}
	}
	if config.MetricsListen != "" {
		if err := ensureLoopback(config.MetricsListen); err != nil {
			return fmt.Errorf("metricsListen: %w", err)
		}
	}

	listeners := make([]net.Listener, 0, 3)
	closeListeners := func() {
		for _, listener := range listeners {
			_ = listener.Close()
		}
	}
	defer closeListeners()
	listener, err := net.Listen("tcp", config.Listen)
	if err != nil {
		return fmt.Errorf("listen on loopback SOCKS5: %w", err)
	}
	listeners = append(listeners, listener)
	var httpListener net.Listener
	if config.HTTPListen != "" {
		httpListener, err = net.Listen("tcp", config.HTTPListen)
		if err != nil {
			return fmt.Errorf("listen on loopback HTTP CONNECT: %w", err)
		}
		listeners = append(listeners, httpListener)
	}
	var metricsListener net.Listener
	if config.MetricsListen != "" {
		metricsListener, err = net.Listen("tcp", config.MetricsListen)
		if err != nil {
			return fmt.Errorf("listen on loopback metrics: %w", err)
		}
		listeners = append(listeners, metricsListener)
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	core, err := luckycore.NewHysteria2Core(ctx, config.Hysteria2)
	if err != nil {
		return fmt.Errorf("initialize LuckyCore: %w", err)
	}
	defer core.Close()

	maxConnections := config.MaxConnections
	if maxConnections <= 0 {
		maxConnections = 128
	}
	stats := luckycore.NewProxyStats(maxConnections)
	log.Printf("LuckyCore experimental TCP-only SOCKS5 listening at %s", listener.Addr())
	if httpListener != nil {
		log.Printf("LuckyCore HTTP CONNECT listening at %s", httpListener.Addr())
	}
	if metricsListener != nil {
		log.Printf("LuckyCore local metrics listening at %s", metricsListener.Addr())
	}

	errCh := make(chan error, 3)
	var workers sync.WaitGroup
	start := func(run func() error) {
		workers.Add(1)
		go func() {
			defer workers.Done()
			errCh <- run()
		}()
	}
	start(func() error {
		return luckycore.ServeSOCKS5WithStats(ctx, listener, core, maxConnections, stats)
	})
	if httpListener != nil {
		start(func() error {
			return luckycore.ServeHTTPConnect(ctx, httpListener, core, maxConnections, stats)
		})
	}
	if metricsListener != nil {
		start(func() error {
			return serveMetrics(ctx, metricsListener, stats)
		})
	}

	var firstErr error
	select {
	case firstErr = <-errCh:
		stop()
	case <-ctx.Done():
	}
	closeListeners()
	stop()
	workers.Wait()
	if firstErr != nil && !errors.Is(firstErr, net.ErrClosed) {
		return firstErr
	}
	return nil
}

func serveMetrics(ctx context.Context, listener net.Listener, stats *luckycore.ProxyStats) error {
	mux := http.NewServeMux()
	capabilities := luckycore.Capabilities()
	writeCapabilities := func(writer http.ResponseWriter) {
		writer.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(writer).Encode(capabilities)
	}
	mux.HandleFunc("/healthz", func(writer http.ResponseWriter, _ *http.Request) {
		writer.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(writer).Encode(map[string]any{
			"ok":           true,
			"status":       "process-ready",
			"core":         "luckycore",
			"transport":    "hysteria2-tcp",
			"udp":          false,
			"tun":          false,
			"capabilities": capabilities,
		})
	})
	mux.HandleFunc("/capabilities", func(writer http.ResponseWriter, _ *http.Request) {
		writeCapabilities(writer)
	})
	mux.HandleFunc("/metrics", func(writer http.ResponseWriter, _ *http.Request) {
		writer.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(writer).Encode(stats.Snapshot())
	})
	server := &http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	shutdownDone := make(chan struct{})
	go func() {
		select {
		case <-ctx.Done():
			shutdownContext, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			_ = server.Shutdown(shutdownContext)
			cancel()
		case <-shutdownDone:
		}
	}()
	err := server.Serve(listener)
	close(shutdownDone)
	if errors.Is(err, http.ErrServerClosed) || ctx.Err() != nil {
		return nil
	}
	return err
}

func ensureLoopback(address string) error {
	host, _, err := net.SplitHostPort(strings.TrimSpace(address))
	if err != nil {
		return fmt.Errorf("listen must be a loopback IP and port: %w", err)
	}
	ip, err := netip.ParseAddr(host)
	if err != nil || !ip.IsLoopback() {
		return errors.New("listen address must be a loopback IP (127.0.0.1 or ::1)")
	}
	return nil
}
