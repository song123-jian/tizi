"""Copy the existing compatibility module and patch only the isolated Android host."""
from pathlib import Path
import hashlib
import json
import shutil
import subprocess

root = Path(__file__).resolve().parents[1]
source = root.parent / 'clash-party/cores/luckycore'
target = root / 'core/vendor/luckycore'
if not target.exists():
    shutil.copytree(source, target, ignore=shutil.ignore_patterns('.git', 'dist', 'build'))
    manifest = {str(p.relative_to(target)).replace('\\', '/'): hashlib.sha256(p.read_bytes()).hexdigest()
                for p in target.rglob('*') if p.is_file()}
    (root / 'evidence/luckycore-source.json').write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')

adapter = root / 'core/vendor/mihomo/adapter/outbound/hysteria2.go'
text = adapter.read_text('utf-8')
changes = [
    ('client *hysteria2.Client', 'client luckyHysteria2Client'),
    ('hysteria2.NewClient(clientOptions)', 'newLuckyCompatibleClient(clientOptions)'),
]
for before, after in changes:
    if text.count(before) == 1:
        text = text.replace(before, after, 1)
    elif text.count(after) != 1:
        raise RuntimeError(f'Pinned adapter changed near {before}')
adapter.write_text(text, encoding='utf-8', newline='\n')

candidate = '''//go:build android

package outbound

import (
    "context"
    "net"
    "sync/atomic"

    "github.com/metacubex/sing-quic/hysteria2"
    M "github.com/metacubex/sing/common/metadata"
    "github.com/mihomo-party-org/luckycore"
)

// The same compatibility host owns TUN, DNS, rules and socket protection in both modes.
var LuckyCompatibility atomic.Bool
var LuckyClientsCreated atomic.Int64

type luckyHysteria2Client interface {
    DialConn(context.Context, M.Socksaddr) (net.Conn, error)
    ListenPacket(context.Context) (net.PacketConn, error)
    CloseWithError(error) error
}

type luckyLifecycleClient struct { *luckycore.Hysteria2Core }
func (c *luckyLifecycleClient) CloseWithError(_ error) error { return c.Close() }

func newLuckyCompatibleClient(options hysteria2.ClientOptions) (luckyHysteria2Client, error) {
    if !LuckyCompatibility.Load() { return hysteria2.NewClient(options) }
    client, err := luckycore.NewHysteria2CoreWithOptions(options.Context, options)
    if err != nil { return nil, err }
    LuckyClientsCreated.Add(1)
    return &luckyLifecycleClient{client}, nil
}
'''
factory = adapter.with_name('lucky_android.go')
if factory.exists() and factory.read_text('utf-8') != candidate:
    raise RuntimeError('Android factory has concurrent changes')
factory.write_text(candidate, encoding='utf-8', newline='\n')

go = root.parent / 'clash-party-validation/go/bin/go.exe'
for argument in [
    '-require=github.com/mihomo-party-org/luckycore@v0.0.0',
    '-replace=github.com/mihomo-party-org/luckycore=./vendor/luckycore',
    '-replace=github.com/metacubex/sing-quic=./vendor/luckycore/third_party/sing-quic',
]:
    subprocess.run([str(go), 'mod', 'edit', argument], cwd=root / 'core', check=True)
print('LuckyCore compatibility module and Android factory prepared')
