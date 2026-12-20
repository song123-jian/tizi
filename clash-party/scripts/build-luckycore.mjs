import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const { values } = parseArgs({
  options: {
    source: { type: 'string' },
    workspace: { type: 'string' },
    output: { type: 'string' },
    go: { type: 'string' }
  }
})
for (const name of ['source', 'workspace', 'output', 'go']) {
  if (!values[name]) throw new Error(`Missing --${name}`)
}

const repository = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const source = resolve(values.source)
const workspace = resolve(values.workspace)
const output = resolve(values.output)
const go = resolve(values.go)
const luckySource = join(repository, 'cores/luckycore')
const revision = 'af0c8cd6fe314e01cad8bb6bfbe3df717262a1a0'
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')
const run = (file, args, cwd = workspace) =>
  execFileSync(file, args, { cwd, stdio: 'inherit', windowsHide: true, env })
const env = {
  ...process.env,
  GOROOT: resolve(dirname(go), '..'),
  CGO_ENABLED: '0',
  GOPROXY: 'off'
}
const actualRevision = execFileSync('git', ['-C', source, 'rev-parse', 'HEAD'], {
  encoding: 'utf8',
  windowsHide: true
}).trim()
if (actualRevision !== revision) throw new Error('Mihomo source revision differs from the tested pin')

// Each build has its own complete source directory. Existing source and output
// directories are never overwritten by this build entry point.
mkdirSync(workspace)
const archive = join(workspace, 'upstream.tar')
run('git', ['-C', source, 'archive', '--format=tar', '--output', archive, revision])
run('tar', ['-xf', archive, '-C', workspace])

// Carry forward the already tested HTTP CONNECT reader change.
for (const relative of ['adapter/outbound/http.go', 'adapter/outbound/http_reader_test.go']) {
  copyFileSync(join(source, relative), join(workspace, relative))
}

const adapterPath = join(workspace, 'adapter/outbound/hysteria2.go')
let adapter = readFileSync(adapterPath, 'utf8').replaceAll('\r\n', '\n')
const pinnedAdapter = execFileSync('git', ['-C', source, 'show', `${revision}:adapter/outbound/hysteria2.go`], {
  encoding: 'utf8',
  windowsHide: true
}).replaceAll('\r\n', '\n')
if (adapter !== pinnedAdapter) throw new Error('Hysteria2 adapter differs from the pinned source')
const replaceOnce = (before, after) => {
  if (adapter.split(before).length !== 2) throw new Error(`Adapter pattern changed: ${before}`)
  adapter = adapter.replace(before, after)
}
replaceOnce('"github.com/metacubex/tls"', '"github.com/metacubex/tls"\n\t"github.com/mihomo-party-org/luckycore"')
replaceOnce('client *hysteria2.Client', 'client *luckycore.Hysteria2Core')
replaceOnce('return h.client.CloseWithError(errors.New("proxy removed"))', 'return h.client.Close()')
replaceOnce('hysteria2.NewClient(clientOptions)', 'luckycore.NewHysteria2CoreWithOptions(clientOptions.Context, clientOptions)')
writeFileSync(adapterPath, adapter)

run(go, ['mod', 'edit', '-require=github.com/mihomo-party-org/luckycore@v0.0.0'])
run(go, ['mod', 'edit', `-replace=github.com/mihomo-party-org/luckycore=${luckySource}`])
run(go, ['mod', 'edit', `-replace=github.com/metacubex/sing-quic=${join(luckySource, 'third_party/sing-quic')}`])
run(go, ['test', '-mod=mod', '-tags=with_gvisor', './adapter/outbound', '-run', 'TestHTTP', '-count=1'])
mkdirSync(dirname(output), { recursive: true })
const version = 'v1.19.35-luckycore.1'
const buildTime = new Date().toISOString()
run(go, [
  'build', '-mod=readonly', '-trimpath', '-tags=with_gvisor',
  '-ldflags', `-X github.com/metacubex/mihomo/constant.Version=${version} -X github.com/metacubex/mihomo/constant.BuildTime=${buildTime}`,
  '-o', output, '.'
])
run(output, ['-v'])
writeFileSync(`${output}.json`, JSON.stringify({
  schema: 1,
  version,
  buildTime,
  architecture: 'Mihomo compatibility host with LuckyCore Hysteria2 lifecycle and patched stream termination',
  sourceRevision: revision,
  sourceDirectory: workspace,
  output,
  sha256: sha256(output),
  inputs: ['core.go', 'go.mod', 'go.sum', 'third_party/sing-quic/hysteria2/client.go'].map((relative) => ({
    path: join(luckySource, relative),
    sha256: sha256(join(luckySource, relative))
  })),
  adapterSha256: sha256(adapterPath),
  moduleSha256: sha256(join(workspace, 'go.mod'))
}, null, 2) + '\n')
