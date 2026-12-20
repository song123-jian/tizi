# LuckyCore (experimental)

LuckyCore is a separate, test-only Hysteria2 TCP stream engine with loopback SOCKS5 and optional HTTP CONNECT listeners. It is deliberately not connected to the desktop application's production core selector or release packaging. The CLI now exposes explicit local health and transport metrics so Mihomo/LuckyCore can be compared without treating transport bytes as GPT token speed.

## Controlled-comparison design

The prototype uses the same pinned `sing-quic/hysteria2` version as the local Mihomo source, with one controlled local compatibility patch described below. This holds the QUIC/Hysteria2 transport implementation constant while comparing the standalone core path with Mihomo's routing and application layers. It is not yet a different transport algorithm and cannot prove a speed advantage by itself.

Receive-window values default to zero so `sing-quic` selects its current defaults. Tuning them is deferred until same-host, same-Hysteria2-node and same-TUN measurements exist.

For controlled comparison, LuckyCore vendors the unchanged BBRv2 package from Mihomo `v1.19.35` and mirrors its default congestion window (32 packets) and BBR profile selection. `sendBps` and `receiveBps` are byte-per-second limits and must be copied from the same node configuration; zero keeps the protocol auto/default behavior. This is algorithm parity, not a speed optimization claim. See `internal/bbrv2/UPSTREAM_NOTICE.md`.

## Explicit outbound interface

`hysteria2.interfaceName` optionally binds only this process's outbound UDP
sockets to an active OS interface (for example `WLAN`). Empty preserves OS
routing. A missing/down interface or socket binding error is returned: there
is no silent fallback to another VPN. This does not alter system routes,
TUN, DNS, or the user's VPN. Hostname resolution still uses the system resolver;
use the same numeric node address for controlled route comparisons. Actual
reachability remains a separate check, not implied by a successful local bind.

## Current limits

- TCP CONNECT only; both SOCKS5 and optional HTTP CONNECT frontends are supported. There is still no UDP proxy, TUN/device, DNS policy, rule engine, node groups, subscription parser, controller API, updater, or automatic failover.
- The CLI accepts a local JSON config with Hysteria2 credentials. Protect that file; credentials are never printed by LuckyCore. `metricsListen` is loopback-only and serves `/healthz`, `/capabilities`, and `/metrics`; the health and capability responses explicitly advertise the experimental/non-production gate and unsupported TUN, UDP, DNS, rule, subscription, controller, and failover features. `/metrics` reports proxy bytes, connections, and rolling five-second and process-average MB/s.
- The SOCKS5 listener rejects non-loopback binds and has no username/password because it is intended only for local experiments.
- The pinned upstream `clientConn` lacks `CloseWrite`. A controlled local copy now exposes send-half-close, including lazy request-header emission for an empty application request, without cancelling the response reader. Both proxy frontends preserve delayed responses after write EOF in loopback regressions. Only a typed remote zero-code STOP_SENDING close status is normalized; application-write errors and local/nonzero close failures remain errors. See `third_party/sing-quic/UPSTREAM_NOTICE.md` and its per-file manifest. Other endpoints without half-close still trigger full relay shutdown to avoid a stuck copy; this is not a claim of full transparent-proxy equivalence.
- Both frontend handshake deadlines include upstream dialing. HTTP CONNECT rejects methods and declared bodies without draining untrusted data, caps headers at 32 KiB, and preserves prefetched tunnel bytes. The cap applies only to headers, not stream payload.
- Per-listener and shared connection limits are both enforced. Closing a listener cancels its pending dials before waiting for workers. `errors` counts rejected admissions/handshakes and at most one genuine relay I/O failure, not normal EOF, missing half-close capability or deliberate server cancellation. A zero active count is published after capacity has been released.
- `skipCertVerify` should remain false except for isolated self-signed tests.
- Not suitable for daily use or formal replacement. Do not compare it to Mihomo under different nodes, TUN states, workloads, or test windows.

## Local build and test

Use the pinned Go module toolchain and run `go test ./...`. Build with `go build -o dist/luckycore.exe ./cmd/luckycore` only when a separate experiment is authorized. No executable is bundled with the desktop application.

Example config shape (fill with a test subscription locally and do not commit it):

```json
{
  "listen": "127.0.0.1:10708",
  "httpListen": "127.0.0.1:10709",
  "metricsListen": "127.0.0.1:10710",
  "maxConnections": 128,
  "hysteria2": {
    "server": "test.example.invalid",
    "port": 443,
    "password": "REDACTED",
    "sni": "test.example.invalid",
    "skipCertVerify": false
  }
}
```

## Opt-in real-process integration

`go test ./...` runs local protocol and transport regressions. The real-process
suite is skipped unless both `LUCKYCORE_TEST_EXE` and `MIHOMO_TEST_EXE` point to
explicitly supplied experimental executables. `CORE_PROCESS_RESULT` may specify
a **new** JSON result path; it and adjacent process logs are created exclusively.
Run it with `go test -run '^TestCoreProcessesLocalHysteria2$' -count=1 -v .`.

The suite starts only its own child processes, a loopback Hysteria2 service and a
single allowlisted loopback origin. It verifies exact upload/download content,
ordered streaming frames, bounded concurrency, byte counters, and LuckyCore
write-EOF/delayed-response compatibility. Test certificates are self-signed;
verification bypass is confined to that isolated configuration. Cleanup forcibly
terminates only the test-owned children, so this does **not** test graceful OS
signal shutdown. No user credentials, TUN, DNS settings, WAN or GPT calls are used.

Recorded first-byte time starts before writing the framed application request;
frame gaps measure receipt of complete logical frames, not QUIC packets or GPT
tokens. Local timings are correctness diagnostics, not public-network speed or
performance-improvement evidence. Half-close-only LuckyCore cases are separate
from the shared A/B workloads. Protect real configuration files and do not use
this prototype as the daily-use core.
