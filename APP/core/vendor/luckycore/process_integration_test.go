package luckycore

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/metacubex/quic-go/http3"
	"github.com/metacubex/sing-quic/hysteria2"
	"github.com/metacubex/sing/common/logger"
	M "github.com/metacubex/sing/common/metadata"
	N "github.com/metacubex/sing/common/network"
	"github.com/metacubex/tls"
)

type processSample struct {
	Core          string    `json:"core"`
	Frontend      string    `json:"frontend"`
	Workload      string    `json:"workload"`
	Round         int       `json:"round"`
	Concurrency   int       `json:"concurrency"`
	UploadBytes   int       `json:"uploadBytes"`
	DownloadBytes int       `json:"downloadBytes"`
	ConnectMs     float64   `json:"connectMs"`
	FirstByteMs   float64   `json:"firstByteMsAfterRequestStart"`
	TotalMs       float64   `json:"totalMs"`
	FrameGapsMs   []float64 `json:"frameGapsMs,omitempty"`
}
type ownedProcessRecord struct {
	Core          string `json:"core"`
	Executable    string `json:"executable"`
	SHA256        string `json:"sha256"`
	PID           int    `json:"pid"`
	ExitConfirmed bool   `json:"exitConfirmed"`
}
type coreProcessReport struct {
	Status               string                `json:"status"`
	Scope                string                `json:"scope"`
	Seed                 int64                 `json:"orderSeed"`
	Samples              []processSample       `json:"samples"`
	Processes            []*ownedProcessRecord `json:"processes"`
	LuckyStats           ProxyStatsSnapshot    `json:"luckyStats"`
	OriginConnections    int64                 `json:"originConnections"`
	HysteriaConnections  int64                 `json:"hysteriaConnections"`
	RejectedDestinations int64                 `json:"rejectedDestinations"`
	CompatibleLucky      bool                  `json:"compatibleLucky"`
	StartedAt            time.Time             `json:"startedAt"`
	CompletedAt          time.Time             `json:"completedAt"`
	ObservedSeconds      float64               `json:"observedSeconds"`
}

type restrictedHysteriaHandler struct {
	target   string
	accepted atomic.Int64
	rejected atomic.Int64
}

func (h *restrictedHysteriaHandler) NewConnection(ctx context.Context, conn net.Conn, metadata M.Metadata) error {
	defer conn.Close()
	if metadata.Destination.String() != h.target {
		h.rejected.Add(1)
		return errors.New("test server refuses non-origin destination")
	}
	h.accepted.Add(1)
	upstream, err := (&net.Dialer{}).DialContext(ctx, "tcp", h.target)
	if err != nil {
		return err
	}
	relayStreams(ctx, conn, upstream, nil)
	return nil
}
func (h *restrictedHysteriaHandler) NewPacketConnection(_ context.Context, conn N.PacketConn, _ M.Metadata) error {
	h.rejected.Add(1)
	return conn.Close()
}

func deterministicPayload(size int) []byte {
	p := make([]byte, size)
	for i := range p {
		p[i] = byte((i*31 + 17) % 251)
	}
	return p
}
func deterministicFrame(sequence int) []byte {
	p := bytes.Repeat([]byte{byte(sequence + 23)}, 1024)
	binary.BigEndian.PutUint32(p, uint32(sequence))
	return p
}

func processTestHysteriaConfig(t *testing.T, port int) Hysteria2Config {
	t.Helper()
	config := Hysteria2Config{Server: "127.0.0.1", Port: uint16(port), Password: "loopback-only-password", SNI: "luckycore.test", SkipCertVerify: true, CWND: 32}
	if runtime.GOOS == "windows" {
		interfaces, err := net.Interfaces()
		if err != nil {
			t.Fatal(err)
		}
		for _, iface := range interfaces {
			if iface.Flags&net.FlagUp != 0 && iface.Flags&net.FlagLoopback != 0 {
				config.InterfaceName = iface.Name
				return config
			}
		}
		t.Fatal("no active Windows loopback interface")
	}
	return config
}

// This test is opt-in: it only starts explicitly supplied experimental executables
// and confines all data to a loopback Hysteria2 server plus one permitted origin.
func TestCoreProcessesLocalHysteria2(t *testing.T) {
	luckyExe, mihomoExe := os.Getenv("LUCKYCORE_TEST_EXE"), os.Getenv("MIHOMO_TEST_EXE")
	if luckyExe == "" || mihomoExe == "" {
		t.Skip("set LUCKYCORE_TEST_EXE and MIHOMO_TEST_EXE for isolated CLI integration")
	}
	reportPath := os.Getenv("CORE_PROCESS_RESULT")
	report := coreProcessReport{Scope: "loopback-only; TCP; no TUN, UDP application forwarding, DNS changes, WAN, GPT or user configuration; controlled self-signed TLS; forced cleanup of owned test children", Seed: 4217}
	report.CompatibleLucky = os.Getenv("LUCKYCORE_TEST_MIHOMO_COMPAT") == "1"
	var soakDuration time.Duration
	if value := os.Getenv("CORE_PROCESS_SOAK_DURATION"); value != "" {
		var err error
		soakDuration, err = time.ParseDuration(value)
		if err != nil || soakDuration < 0 || soakDuration > 24*time.Hour {
			t.Fatal("CORE_PROCESS_SOAK_DURATION must be between zero and 24h")
		}
	}
	var progress *os.File
	if progressPath := os.Getenv("CORE_PROCESS_PROGRESS"); progressPath != "" {
		var err error
		progress, err = os.OpenFile(progressPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		if err != nil {
			t.Fatal(err)
		}
		defer progress.Close()
	}
	writeProgress := func(event string) {
		if progress == nil {
			return
		}
		entry := map[string]any{"event": event, "at": time.Now(), "startedAt": report.StartedAt, "elapsedSeconds": time.Since(report.StartedAt).Seconds(), "requests": len(report.Samples), "processes": report.Processes}
		if err := json.NewEncoder(progress).Encode(entry); err != nil {
			t.Fatal(err)
		}
		if err := progress.Sync(); err != nil {
			t.Fatal(err)
		}
	}
	t.Cleanup(func() {
		report.Status = "passed"
		if t.Failed() {
			report.Status = "failed"
		}
		if reportPath != "" {
			data, err := json.MarshalIndent(report, "", "  ")
			if err != nil {
				t.Error(err)
				return
			}
			file, err := os.OpenFile(reportPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
			if err != nil {
				t.Error(err)
				return
			}
			if _, err = file.Write(append(data, '\n')); err != nil {
				t.Error(err)
			}
			if err = file.Close(); err != nil {
				t.Error(err)
			}
		}
	})
	scratch := t.TempDir()
	origin, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	var originWorkers sync.WaitGroup
	var originCount atomic.Int64
	originErrors := make(chan error, 64)
	originDone := make(chan struct{})
	var active sync.Map
	go func() {
		defer close(originDone)
		for {
			conn, err := origin.Accept()
			if err != nil {
				return
			}
			active.Store(conn, struct{}{})
			originWorkers.Add(1)
			go func(conn net.Conn) {
				defer originWorkers.Done()
				defer active.Delete(conn)
				defer conn.Close()
				_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
				handle := func() error {
					var header [9]byte
					if _, err := io.ReadFull(conn, header[:]); err != nil {
						return err
					}
					if string(header[:4]) != "LC01" {
						return errors.New("invalid origin marker")
					}
					length := int(binary.BigEndian.Uint32(header[4:8]))
					if length < 0 || length > 512*1024 || header[8] > 2 || (length == 0 && header[8] != 2) {
						return errors.New("invalid origin request")
					}
					p := make([]byte, length)
					if _, err := io.ReadFull(conn, p); err != nil {
						return err
					}
					if !bytes.Equal(p, deterministicPayload(length)) {
						return errors.New("origin upload content mismatch")
					}
					originCount.Add(1)
					if header[8] == 0 {
						return writeFull(conn, p)
					}
					if header[8] == 2 {
						var extra [1]byte
						if n, err := conn.Read(extra[:]); n != 0 || err != io.EOF {
							return fmt.Errorf("origin did not observe exact request EOF: n=%d, error=%v", n, err)
						}
						time.Sleep(15 * time.Millisecond)
						return writeFull(conn, []byte("cli-response-after-eof"))
					}
					time.Sleep(15 * time.Millisecond)
					for i := 0; i < 12; i++ {
						if i > 0 {
							time.Sleep(5 * time.Millisecond)
						}
						if err := writeFull(conn, deterministicFrame(i)); err != nil {
							return err
						}
					}
					return nil
				}
				if err := handle(); err != nil {
					originErrors <- err
				}
			}(conn)
		}
	}()
	t.Cleanup(func() {
		origin.Close()
		<-originDone
		active.Range(func(key, _ any) bool { key.(net.Conn).Close(); return true })
		originWorkers.Wait()
		report.OriginConnections = originCount.Load()
		close(originErrors)
		for err := range originErrors {
			t.Error("origin:", err)
		}
	})
	hysHandler := &restrictedHysteriaHandler{target: origin.Addr().String()}
	certificate := localCertificate(t)
	service, err := hysteria2.NewService[string](hysteria2.ServiceOptions{
		Context: context.Background(), Logger: logger.NOP(),
		TLSConfig:   &tls.Config{Certificates: []tls.Certificate{certificate}, MinVersion: tls.VersionTLS13, NextProtos: []string{http3.NextProtoH3}},
		UDPDisabled: true, Handler: hysHandler,
	})
	if err != nil {
		t.Fatal(err)
	}
	service.UpdateUsers([]string{"process-test"}, []string{"loopback-only-password"})
	packet, err := net.ListenPacket("udp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	if err = service.Start(packet); err != nil {
		packet.Close()
		t.Fatal(err)
	}
	t.Cleanup(func() {
		service.Close()
		report.HysteriaConnections = hysHandler.accepted.Load()
		report.RejectedDestinations = hysHandler.rejected.Load()
	})
	hysPort := packet.LocalAddr().(*net.UDPAddr).Port
	transport := &http.Transport{Proxy: nil}
	client := &http.Client{Transport: transport, Timeout: time.Second}
	t.Cleanup(transport.CloseIdleConnections)
	type endpoint struct{ core, socks, http, control, secret string }
	endpoints := make(map[string]endpoint)
	for _, core := range []string{"mihomo", "luckycore"} {
		// Reserve all ports together, then release immediately before the owned child starts.
		var reservations []net.Listener
		addresses := make([]string, 3)
		for i := range addresses {
			l, err := net.Listen("tcp", "127.0.0.1:0")
			if err != nil {
				for _, r := range reservations {
					r.Close()
				}
				t.Fatal(err)
			}
			reservations = append(reservations, l)
			addresses[i] = l.Addr().String()
		}
		ep := endpoint{core: core, socks: addresses[0], http: addresses[1], control: addresses[2], secret: "loopback-test-controller"}
		var config any
		var exe string
		var args []string
		configPath := filepath.Join(scratch, core+".json")
		portOf := func(address string) int {
			_, port, _ := net.SplitHostPort(address)
			n, _ := strconv.Atoi(port)
			return n
		}
		if core == "luckycore" && !report.CompatibleLucky {
			exe = luckyExe
			config = map[string]any{"listen": ep.socks, "httpListen": ep.http, "metricsListen": ep.control, "maxConnections": 8,
				"hysteria2": processTestHysteriaConfig(t, hysPort)}
			args = []string{"-config", configPath}
		} else {
			exe = mihomoExe
			if core == "luckycore" {
				exe = luckyExe
			}
			config = map[string]any{"socks-port": portOf(ep.socks), "port": portOf(ep.http), "external-controller": ep.control, "secret": ep.secret,
				"allow-lan": false, "bind-address": "127.0.0.1", "mode": "rule", "log-level": "warning", "find-process-mode": "off", "ipv6": false, "geo-auto-update": false,
				"dns": map[string]any{"enable": false}, "tun": map[string]any{"enable": false}, "profile": map[string]any{"store-selected": false},
				"proxies":      []any{map[string]any{"name": "LocalH2", "type": "hysteria2", "server": "127.0.0.1", "port": hysPort, "password": "loopback-only-password", "sni": "luckycore.test", "skip-cert-verify": true, "cwnd": 32}},
				"proxy-groups": []any{map[string]any{"name": "Route", "type": "select", "proxies": []string{"LocalH2"}}}, "rules": []string{"MATCH,Route"}}
			dataDir := filepath.Join(scratch, core+"-data")
			if err = os.Mkdir(dataDir, 0700); err != nil {
				t.Fatal(err)
			}
			args = []string{"-d", dataDir, "-f", configPath}
		}
		data, err := json.MarshalIndent(config, "", "  ")
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(configPath, data, 0600); err != nil {
			t.Fatal(err)
		}
		for _, l := range reservations {
			l.Close()
		}
		exeData, err := os.ReadFile(exe)
		if err != nil {
			t.Fatal(err)
		}
		sum := sha256.Sum256(exeData)
		record := &ownedProcessRecord{Core: core, Executable: exe, SHA256: hex.EncodeToString(sum[:])}
		report.Processes = append(report.Processes, record)
		logPath := filepath.Join(scratch, core+".log")
		if reportPath != "" {
			logPath = strings.TrimSuffix(reportPath, filepath.Ext(reportPath)) + "-" + core + ".log"
		}
		logFile, err := os.OpenFile(logPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
		if err != nil {
			t.Fatal(err)
		}
		cmd := exec.Command(exe, args...)
		cmd.Stdout = logFile
		cmd.Stderr = logFile
		if err = cmd.Start(); err != nil {
			logFile.Close()
			t.Fatal(err)
		}
		record.PID = cmd.Process.Pid
		done := make(chan struct{})
		go func() { _ = cmd.Wait(); close(done) }()
		t.Cleanup(func() {
			select {
			case <-done:
			default:
				_ = cmd.Process.Kill()
			}
			select {
			case <-done:
				record.ExitConfirmed = true
			case <-time.After(3 * time.Second):
				t.Error("owned child did not exit:", record.PID)
			}
			logFile.Close()
		})
		readyPath := "/version"
		if core == "luckycore" && !report.CompatibleLucky {
			readyPath = "/healthz"
		}
		deadline := time.Now().Add(8 * time.Second)
		for {
			req, _ := http.NewRequest(http.MethodGet, "http://"+ep.control+readyPath, nil)
			req.Header.Set("Authorization", "Bearer "+ep.secret)
			response, readyErr := client.Do(req)
			ready := false
			if readyErr == nil {
				_, _ = io.Copy(io.Discard, response.Body)
				response.Body.Close()
				ready = response.StatusCode == 200
			}
			if ready {
				break
			}
			select {
			case <-done:
				logFile.Close()
				data, _ := os.ReadFile(logPath)
				t.Fatalf("%s exited before readiness: %s", core, data)
			default:
			}
			if time.Now().After(deadline) {
				t.Fatalf("%s readiness timed out: %v", core, readyErr)
			}
			time.Sleep(20 * time.Millisecond)
		}
		endpoints[core] = ep
	}
	report.StartedAt = time.Now()
	writeProgress("started")
	run := func(ep endpoint, frontend, workload string, round, concurrency int) (processSample, error) {
		sample := processSample{Core: ep.core, Frontend: frontend, Workload: workload, Round: round, Concurrency: concurrency}
		address := ep.socks
		if frontend == "http" {
			address = ep.http
		}
		start := time.Now()
		conn, reader, err := dialTestProxy(frontend, address, origin.Addr().String())
		if err != nil {
			return sample, err
		}
		defer conn.Close()
		sample.ConnectMs = float64(time.Since(start)) / float64(time.Millisecond)
		halfClose := strings.HasPrefix(workload, "halfclose")
		length := 512 * 1024
		if workload == "halfclose-empty-payload" {
			length = 0
		} else if halfClose {
			length = 1024
		} else if workload == "stream" {
			length = 1024
		} else if workload == "parallel" {
			length = 128 * 1024
		}
		payload := deterministicPayload(length)
		header := []byte{'L', 'C', '0', '1', 0, 0, 0, 0, 0}
		binary.BigEndian.PutUint32(header[4:8], uint32(length))
		if workload == "stream" {
			header[8] = 1
		} else if halfClose {
			header[8] = 2
		}
		requested := time.Now()
		if err = writeFull(conn, header); err != nil {
			return sample, err
		}
		if err = writeFull(conn, payload); err != nil {
			return sample, err
		}
		sample.UploadBytes = len(header) + len(payload)
		if halfClose {
			if err = conn.(*net.TCPConn).CloseWrite(); err != nil {
				return sample, err
			}
		}
		readFirst := func(size int) ([]byte, error) {
			p := make([]byte, size)
			if _, err := io.ReadFull(reader, p[:1]); err != nil {
				return nil, err
			}
			sample.FirstByteMs = float64(time.Since(requested)) / float64(time.Millisecond)
			_, err := io.ReadFull(reader, p[1:])
			return p, err
		}
		if workload == "stream" {
			var prior time.Time
			for i := 0; i < 12; i++ {
				var frame []byte
				if i == 0 {
					frame, err = readFirst(1024)
				} else {
					frame = make([]byte, 1024)
					_, err = io.ReadFull(reader, frame)
				}
				if err != nil {
					return sample, err
				}
				if !bytes.Equal(frame, deterministicFrame(i)) {
					return sample, fmt.Errorf("frame %d content/sequence mismatch", i)
				}
				now := time.Now()
				if i > 0 {
					sample.FrameGapsMs = append(sample.FrameGapsMs, float64(now.Sub(prior))/float64(time.Millisecond))
				}
				prior = now
				sample.DownloadBytes += len(frame)
			}
		} else if halfClose {
			response := []byte("cli-response-after-eof")
			p, readErr := readFirst(len(response))
			if readErr != nil {
				return sample, readErr
			}
			if !bytes.Equal(p, response) {
				return sample, errors.New("CLI half-close delayed response mismatch")
			}
			sample.DownloadBytes = len(p)
		} else {
			p, readErr := readFirst(length)
			if readErr != nil {
				return sample, readErr
			}
			if !bytes.Equal(p, payload) {
				return sample, errors.New("download content mismatch")
			}
			sample.DownloadBytes = len(p)
		}
		sample.TotalMs = float64(time.Since(start)) / float64(time.Millisecond)
		return sample, nil
	}
	rng := rand.New(rand.NewSource(report.Seed))
	for round := 1; round <= 3; round++ {
		order := []string{"mihomo", "luckycore"}
		rng.Shuffle(len(order), func(i, j int) { order[i], order[j] = order[j], order[i] })
		for _, core := range order {
			for _, frontend := range []string{"socks", "http"} {
				for _, workload := range []string{"bulk", "stream"} {
					sample, err := run(endpoints[core], frontend, workload, round, 1)
					if err != nil {
						t.Fatalf("%s/%s/%s round %d: %v", core, frontend, workload, round, err)
					}
					report.Samples = append(report.Samples, sample)
				}
			}
		}
	}
	for _, core := range []string{"luckycore", "mihomo"} {
		for _, frontend := range []string{"socks", "http"} {
			type outcome struct {
				sample processSample
				err    error
			}
			outcomes := make(chan outcome, 3)
			for i := 0; i < 3; i++ {
				go func() {
					sample, err := run(endpoints[core], frontend, "parallel", 4, 3)
					outcomes <- outcome{sample, err}
				}()
			}
			for i := 0; i < 3; i++ {
				outcome := <-outcomes
				if outcome.err != nil {
					t.Errorf("parallel %s/%s: %v", core, frontend, outcome.err)
				} else {
					report.Samples = append(report.Samples, outcome.sample)
				}
			}
		}
	}
	if t.Failed() {
		return
	}
	// Compatibility-only cases are LuckyCore-specific, not A/B timing samples.
	for _, frontend := range []string{"socks", "http"} {
		for _, workload := range []string{"halfclose", "halfclose-empty-payload"} {
			sample, err := run(endpoints["luckycore"], frontend, workload, 5, 1)
			if err != nil {
				t.Fatalf("CLI %s/%s: %v", frontend, workload, err)
			}
			report.Samples = append(report.Samples, sample)
		}
	}
	for round := 6; time.Since(report.StartedAt) < soakDuration; round++ {
		for _, core := range []string{"mihomo", "luckycore"} {
			for _, frontend := range []string{"socks", "http"} {
				for _, workload := range []string{"bulk", "stream"} {
					sample, err := run(endpoints[core], frontend, workload, round, 1)
					if err != nil {
						t.Fatalf("soak %s/%s/%s: %v", core, frontend, workload, err)
					}
					report.Samples = append(report.Samples, sample)
				}
			}
		}
		writeProgress("sample")
		remaining := soakDuration - time.Since(report.StartedAt)
		if remaining > time.Minute {
			remaining = time.Minute
		}
		if remaining > 0 {
			time.Sleep(remaining)
		}
	}
	report.CompletedAt = time.Now()
	report.ObservedSeconds = report.CompletedAt.Sub(report.StartedAt).Seconds()
	var expectedUpload, expectedDownload, expectedLucky uint64
	for _, sample := range report.Samples {
		if sample.Core == "luckycore" {
			expectedLucky++
			expectedUpload += uint64(sample.UploadBytes)
			expectedDownload += uint64(sample.DownloadBytes)
		}
	}
	deadline := time.Now().Add(2 * time.Second)
	for !report.CompatibleLucky {
		response, err := client.Get("http://" + endpoints["luckycore"].control + "/metrics")
		if err != nil {
			t.Fatal(err)
		}
		err = json.NewDecoder(response.Body).Decode(&report.LuckyStats)
		response.Body.Close()
		if err != nil {
			t.Fatal(err)
		}
		s := report.LuckyStats
		if s.Active == 0 && s.Completed == expectedLucky && s.UploadBytes == expectedUpload && s.DownloadBytes == expectedDownload {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("CLI metrics did not settle: %+v; expected bytes %d/%d", s, expectedUpload, expectedDownload)
		}
		time.Sleep(5 * time.Millisecond)
	}
	if !report.CompatibleLucky && (report.LuckyStats.Errors != 0 || report.LuckyStats.Accepted != expectedLucky) {
		t.Fatalf("unexpected CLI errors/accepts: %+v", report.LuckyStats)
	}
	if report.CompatibleLucky {
		for _, core := range []string{"mihomo", "luckycore"} {
			ep := endpoints[core]
			for {
				req, _ := http.NewRequest(http.MethodGet, "http://"+ep.control+"/connections", nil)
				req.Header.Set("Authorization", "Bearer "+ep.secret)
				response, err := client.Do(req)
				if err != nil {
					t.Fatal(err)
				}
				var body struct {
					Connections []json.RawMessage `json:"connections"`
				}
				err = json.NewDecoder(response.Body).Decode(&body)
				response.Body.Close()
				if err != nil || response.StatusCode != http.StatusOK {
					t.Fatalf("%s controller readback: status=%d, error=%v", core, response.StatusCode, err)
				}
				if len(body.Connections) == 0 {
					break
				}
				if time.Now().After(deadline) {
					t.Fatalf("%s retained %d active connections", core, len(body.Connections))
				}
				time.Sleep(10 * time.Millisecond)
			}
		}
	}
	if got := originCount.Load(); got != int64(len(report.Samples)) {
		t.Fatalf("origin requests=%d, want %d", got, len(report.Samples))
	}
	if got := hysHandler.accepted.Load(); got != int64(len(report.Samples)) {
		t.Fatalf("Hysteria2 streams=%d, want %d", got, len(report.Samples))
	}
	if got := hysHandler.rejected.Load(); got != 0 {
		t.Fatalf("unexpected outbound destinations=%d", got)
	}
	writeProgress("completed")
	t.Logf("verified %d requests across two real core processes, two frontends, interleaved rounds and bounded concurrency 3; compatibility=%t; continuous observation=%.3fs", len(report.Samples), report.CompatibleLucky, report.ObservedSeconds)
}
