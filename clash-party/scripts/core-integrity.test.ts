import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  inspectBinary,
  inspectManifest,
  validateManifest,
  type CoreManifestEntry
} from './core-integrity.cjs'

// These buffers only exercise PE identification. They are data fixtures, never executed.
function peFixture(machine = 0x8664): Buffer {
  const data = Buffer.alloc(256)
  data.writeUInt16LE(0x5a4d, 0)
  data.writeUInt32LE(128, 0x3c)
  data.writeUInt32LE(0x4550, 128)
  data.writeUInt16LE(machine, 132)
  return data
}

const digest = (data: Buffer): string => createHash('sha256').update(data).digest('hex').toUpperCase()
const entryFor = (data: Buffer, id = 'mihomo'): CoreManifestEntry => ({
  fileName: `${id}.exe`,
  role: 'test-fixture',
  required: id === 'mihomo',
  approval: 'approved',
  version: 'test.1',
  source: 'Local non-executable test fixture',
  sha256: digest(data),
  capabilities: []
})
const manifestFor = (entries: Record<string, CoreManifestEntry>) => ({
  schemaVersion: 1,
  serviceProtocol: 1,
  targets: { 'win32-x64': entries }
})

let directory: string
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'lucky-core-integrity-test-'))
})
afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

describe('core binary integrity', () => {
  it('accepts a matching approved fixture without executing it', async () => {
    const data = peFixture()
    const file = join(directory, 'mihomo.exe')
    await writeFile(file, data)
    await expect(inspectBinary(file, entryFor(data), 'x64')).resolves.toEqual({
      available: true,
      status: 'verified',
      architecture: 'x64',
      sha256: digest(data)
    })
  })

  it('accepts a lowercase digest and the unchanged legacy pin policy', async () => {
    const data = peFixture()
    const entry = { ...entryFor(data), approval: 'pinned-legacy', version: null, sha256: digest(data).toLowerCase() }
    const file = join(directory, 'mihomo.exe')
    await writeFile(file, data)
    await expect(inspectBinary(file, entry, 'x64')).resolves.toMatchObject({ available: true, status: 'verified' })
  })

  it('rejects missing files and directories', async () => {
    const data = peFixture()
    await expect(inspectBinary(join(directory, 'missing.exe'), entryFor(data), 'x64')).resolves.toMatchObject({ available: false, status: 'missing' })
    await expect(inspectBinary(directory, entryFor(data), 'x64')).resolves.toMatchObject({ available: false, status: 'not-regular-file' })
  })

  it.each([
    ['empty', Buffer.alloc(0)],
    ['truncated DOS header', Buffer.alloc(63)],
    ['non-PE content', Buffer.alloc(256)],
    ['out-of-bounds PE offset', (() => { const data = peFixture(); data.writeUInt32LE(254, 0x3c); return data })()],
    ['invalid PE signature', (() => { const data = peFixture(); data.writeUInt32LE(0, 128); return data })()]
  ])('rejects %s', async (_name, data) => {
    const file = join(directory, 'mihomo.exe')
    await writeFile(file, data)
    await expect(inspectBinary(file, entryFor(data), 'x64')).resolves.toMatchObject({ available: false, status: 'invalid-executable' })
  })

  it.each([['arm64', 0xaa64], ['ia32', 0x14c], ['unknown', 0xffff]])('rejects %s on an x64 target', async (_arch, machine) => {
    const data = peFixture(machine as number)
    const file = join(directory, 'mihomo.exe')
    await writeFile(file, data)
    await expect(inspectBinary(file, entryFor(data), 'x64')).resolves.toMatchObject({ available: false, status: 'architecture-mismatch' })
  })

  it('rejects changed content even when the architecture is unchanged', async () => {
    const original = peFixture()
    const changed = Buffer.from(original)
    changed[255] = 1
    const file = join(directory, 'mihomo.exe')
    await writeFile(file, changed)
    await expect(inspectBinary(file, entryFor(original), 'x64')).resolves.toMatchObject({ available: false, status: 'hash-mismatch', sha256: digest(changed) })
    expect(await readFile(file)).toEqual(changed)
  })

  it('does not approve a pending entry even if a digest is present', async () => {
    const data = peFixture()
    const file = join(directory, 'mihomo.exe')
    await writeFile(file, data)
    await expect(inspectBinary(file, { ...entryFor(data), approval: 'pending' }, 'x64')).resolves.toMatchObject({ available: false, status: 'unapproved' })
  })
})

describe('core release manifest', () => {
  it('allows missing optional cores but rejects a missing required core', async () => {
    const data = peFixture()
    const manifest = manifestFor({ mihomo: entryFor(data), 'mihomo-alpha': entryFor(data, 'mihomo-alpha') })
    await expect(inspectManifest(manifest, directory, 'win32-x64')).resolves.toMatchObject({ passed: false })
    await writeFile(join(directory, 'mihomo.exe'), data)
    const result = await inspectManifest(manifest, directory, 'win32-x64')
    expect(result.passed).toBe(true)
    expect(result.cores[1]).toMatchObject({ id: 'mihomo-alpha', status: 'missing', available: false })
  })

  it('blocks a present but unapproved optional core', async () => {
    const data = peFixture()
    const manifest = manifestFor({ mihomo: entryFor(data), 'mihomo-alpha': { ...entryFor(data, 'mihomo-alpha'), approval: 'pending', sha256: null } })
    await writeFile(join(directory, 'mihomo.exe'), data)
    await writeFile(join(directory, 'mihomo-alpha.exe'), data)
    const result = await inspectManifest(manifest, directory, 'win32-x64')
    expect(result.passed).toBe(false)
    expect(result.cores[1]).toMatchObject({ id: 'mihomo-alpha', status: 'unapproved' })
  })

  it('validates an override without overwriting the installed file', async () => {
    const data = peFixture()
    const manifest = manifestFor({ mihomo: entryFor(data) })
    const candidate = join(directory, 'candidate.exe')
    await writeFile(candidate, data)
    await expect(inspectManifest(manifest, directory, 'win32-x64', { mihomo: candidate })).resolves.toMatchObject({ passed: true })
    await expect(readFile(join(directory, 'mihomo.exe'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects a directory named as a required core', async () => {
    const data = peFixture()
    await mkdir(join(directory, 'mihomo.exe'))
    await expect(inspectManifest(manifestFor({ mihomo: entryFor(data) }), directory, 'win32-x64')).resolves.toMatchObject({ passed: false, cores: [expect.objectContaining({ status: 'not-regular-file' })] })
  })

  it.each([
    ['schema', (manifest: ReturnType<typeof manifestFor>) => { manifest.schemaVersion = 2 }],
    ['protocol', (manifest: ReturnType<typeof manifestFor>) => { manifest.serviceProtocol = 2 }],
    ['required default', (manifest: ReturnType<typeof manifestFor>) => { manifest.targets['win32-x64'].mihomo.required = false }],
    ['unsafe file name', (manifest: ReturnType<typeof manifestFor>) => { manifest.targets['win32-x64'].mihomo.fileName = '../mihomo.exe' }],
    ['missing approved digest', (manifest: ReturnType<typeof manifestFor>) => { manifest.targets['win32-x64'].mihomo.sha256 = null }],
    ['missing approved version', (manifest: ReturnType<typeof manifestFor>) => { manifest.targets['win32-x64'].mihomo.version = null }],
    ['invalid approval', (manifest: ReturnType<typeof manifestFor>) => { manifest.targets['win32-x64'].mihomo.approval = 'unchecked' }]
  ])('rejects invalid %s', (_name, change) => {
    const manifest = manifestFor({ mihomo: entryFor(peFixture()) })
    change(manifest)
    expect(() => validateManifest(manifest, 'win32-x64')).toThrow()
  })

  it('rejects unsupported targets rather than approving them', async () => {
    const manifest = manifestFor({ mihomo: entryFor(peFixture()) })
    await expect(inspectManifest(manifest, directory, 'win32-arm64')).rejects.toThrow()
    expect(() => validateManifest(null, 'win32-x64')).toThrow()
  })
})
