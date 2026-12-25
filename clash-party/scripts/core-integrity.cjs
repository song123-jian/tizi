const { createHash } = require('node:crypto')
const { lstat, open } = require('node:fs/promises')
const path = require('node:path')

const machineIds = { x64: 0x8664, arm64: 0xaa64, ia32: 0x14c }
const coreIds = ['mihomo', 'mihomo-lucky', 'mihomo-alpha', 'mihomo-smart', 'mihomo-specific']

function validateManifest(manifest, target) {
  if (manifest?.schemaVersion !== 1 || manifest.serviceProtocol !== 1)
    throw new Error('Unsupported core manifest schema or service protocol')
  const entries = manifest.targets?.[target]
  if (!entries || entries.mihomo?.required !== true)
    throw new Error(`Missing required default core for ${target}`)
  for (const [id, entry] of Object.entries(entries)) {
    if (
      !coreIds.includes(id) ||
      entry.fileName !== `${id}.exe` ||
      typeof entry.required !== 'boolean' ||
      !['pending', 'pinned-legacy', 'approved'].includes(entry.approval) ||
      typeof entry.source !== 'string' || !entry.source.trim() ||
      !Array.isArray(entry.capabilities) ||
      (entry.sha256 !== null && !/^[A-Fa-f0-9]{64}$/.test(entry.sha256)) ||
      (entry.approval !== 'pending' && !entry.sha256) ||
      (entry.approval === 'approved' && (typeof entry.version !== 'string' || !entry.version.trim()))
    ) throw new Error(`Invalid manifest entry: ${id}`)
  }
  return entries
}

async function inspectBinary(file, entry, arch) {
  const result = { status: 'unreadable', available: false, sha256: null, architecture: null }
  try {
    const info = await lstat(file)
    if (!info.isFile() || info.isSymbolicLink()) return { ...result, status: 'not-regular-file' }
    const handle = await open(file, 'r')
    try {
      const header = Buffer.alloc(64)
      if ((await handle.read(header, 0, 64, 0)).bytesRead !== 64 || header.readUInt16LE(0) !== 0x5a4d)
        return { ...result, status: 'invalid-executable' }
      const offset = header.readUInt32LE(0x3c)
      if (offset < 64 || offset + 6 > info.size) return { ...result, status: 'invalid-executable' }
      const pe = Buffer.alloc(6)
      await handle.read(pe, 0, 6, offset)
      if (pe.readUInt32LE(0) !== 0x4550) return { ...result, status: 'invalid-executable' }
      result.architecture = Object.keys(machineIds).find((name) => machineIds[name] === pe.readUInt16LE(4)) ?? null
      if (!machineIds[arch] || result.architecture !== arch)
        return { ...result, status: 'architecture-mismatch' }
      const hash = createHash('sha256')
      for await (const chunk of handle.createReadStream({ start: 0, autoClose: false })) hash.update(chunk)
      result.sha256 = hash.digest('hex').toUpperCase()
    } finally { await handle.close() }
    if (entry.approval === 'pending' || !entry.sha256)
      return { ...result, status: 'unapproved' }
    if (result.sha256 !== entry.sha256.toUpperCase())
      return { ...result, status: 'hash-mismatch' }
    return { ...result, status: 'verified', available: true }
  } catch (error) {
    return { ...result, status: error.code === 'ENOENT' ? 'missing' : 'unreadable' }
  }
}

async function inspectManifest(manifest, directory, target, overrides = {}) {
  const entries = validateManifest(manifest, target)
  const arch = target.slice('win32-'.length)
  if (!target.startsWith('win32-') || !machineIds[arch]) throw new Error(`Unsupported target: ${target}`)
  const cores = await Promise.all(Object.entries(entries).map(async ([id, entry]) => ({
    id, version: entry.version, source: entry.source, required: entry.required,
    approval: entry.approval, expectedSha256: entry.sha256,
    ...(await inspectBinary(overrides[id] || path.join(directory, entry.fileName), entry, arch))
  })))
  // Missing optional cores are allowed. Present but unapproved/corrupt cores are not publishable.
  const passed = cores.every((core) => core.available || (!core.required && core.status === 'missing'))
  return { schemaVersion: 1, target, passed, cores }
}

module.exports = { validateManifest, inspectBinary, inspectManifest }
