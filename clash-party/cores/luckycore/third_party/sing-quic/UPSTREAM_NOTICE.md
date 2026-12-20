# Controlled sing-quic compatibility patch

Source module: `github.com/metacubex/sing-quic`.
Pinned version: `v0.0.0-20260904234848-1c242664697a`.
License: GNU GPL version 3 or later, preserved in `LICENSE`.

The 32 original module files total 120,212 bytes. The module cache passed
`go mod verify` before copying. `UPSTREAM_MANIFEST.json` pins every original
file and the one intentional local patch. No global module-cache file is edited.

Only `hysteria2/client.go` is changed: `clientConn.CloseWrite` flushes the lazy
TCP request header (including an empty application request) and closes the QUIC
sending direction without cancelling the reader. It treats only a typed remote
zero-code STOP_SENDING as an already-closed sender; local, unknown and nonzero
close failures, plus request-header write errors, remain errors. Existing `Close`
is unchanged. This prevents normal peer read-close from inflating proxy errors
without suppressing genuine copy errors.
No congestion, TLS, authentication, receive-window, packet or bandwidth behavior
is changed. This is a compatibility adaptation, not a transport-speed claim.

The parent LuckyCore module uses a local `replace`. The original required module
version remains pinned. Upgrades must explicitly rebase this patch, compare the
manifest, rerun EOF/delayed-response/cancellation regressions and real CLI tests.
Do not recursively format or automatically update this controlled source copy.
