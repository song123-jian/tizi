const { execFileSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const { readFileSync, copyFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { inspectManifest } = require('./core-integrity.cjs')

// The service and the portable client must use the same tested engine.
module.exports = async function afterPack({ electronPlatformName, appOutDir, packager }) {
  if (electronPlatformName !== 'win32' || packager.appInfo.productName !== '好运加速器') return
  const serviceSource = join(__dirname, '../services/windows/LuckyNetwork.cs')
  const pin = readFileSync(serviceSource, 'utf8').match(/const string Pin = "([A-F0-9]{64})"/u)?.[1]
  const sidecar = join(appOutDir, 'resources', 'sidecar')
  const runtimeCore = join(sidecar, 'mihomo.exe')
  const core = process.env.LUCKYBOOST_CORE || runtimeCore
  const manifest = JSON.parse(readFileSync(join(__dirname, '../resources/core-manifest.json'), 'utf8'))
  if (!pin || manifest.targets?.['win32-x64']?.mihomo?.sha256 !== pin)
    throw new Error('Core manifest and Windows service pin differ')
  // The service compiler and job-object layout currently support x64 only.
  const arch = { 1: 'x64', 3: 'arm64', 0: 'ia32' }[packager.arch]
  if (arch !== 'x64') throw new Error('Windows network service currently requires x64')
  const report = await inspectManifest(manifest, sidecar, 'win32-x64', { mihomo: core })
  const reportText = JSON.stringify(report, null, 2) + '\n'
  writeFileSync(join(appOutDir, 'core-integrity-report.json'), reportText)
  if (!report.passed) {
    const failures = report.cores.filter((item) => !item.available && (item.required || item.status !== 'missing'))
    throw new Error(`Core release validation failed: ${failures.map((item) => `${item.id}: ${item.status}`).join(', ')}`)
  }
  if (!pin || createHash('sha256').update(readFileSync(core)).digest('hex').toUpperCase() !== pin)
    throw new Error('Set LUCKYBOOST_CORE to the tested optimized Mihomo binary')
  if (core !== runtimeCore) copyFileSync(core, runtimeCore)
  const compiler = join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe')
  const service = join(sidecar, 'LuckyNetwork.exe')
  execFileSync(
    compiler,
    [
      '/nologo',
      '/optimize+',
      '/platform:x64',
      '/codepage:65001',
      '/r:System.ServiceProcess.dll',
      '/out:' + service,
      serviceSource
    ],
    { windowsHide: true }
  )
  execFileSync(service, ['verify'], { windowsHide: true })
}
