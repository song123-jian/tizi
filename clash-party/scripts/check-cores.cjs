const { readFileSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { inspectManifest } = require('./core-integrity.cjs')

async function main() {
  const root = join(__dirname, '..')
  const manifest = JSON.parse(readFileSync(join(root, 'resources/core-manifest.json'), 'utf8'))
  const directory = resolve(process.argv[2] || join(root, 'extra/sidecar'))
  const target = `win32-${process.arch}`
  const report = await inspectManifest(manifest, directory, target,
    process.env.LUCKYBOOST_CORE ? { mihomo: process.env.LUCKYBOOST_CORE } : {})
  const output = process.argv[3]
  const text = JSON.stringify(report, null, 2) + '\n'
  if (output) writeFileSync(resolve(output), text)
  console.log(text)
  if (!report.passed) process.exitCode = 1
}
main().catch((error) => { console.error(error.message); process.exitCode = 1 })
