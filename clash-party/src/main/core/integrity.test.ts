import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ inspectBinary: vi.fn(), validateManifest: vi.fn(), mihomoCorePath: vi.fn() }))
vi.mock('../../../scripts/core-integrity.cjs', () => ({ inspectBinary: h.inspectBinary, validateManifest: h.validateManifest }))
vi.mock('../utils/dirs', () => ({ mihomoCorePath: h.mihomoCorePath }))

const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')
const archDescriptor = Object.getOwnPropertyDescriptor(process, 'arch')
if (!platformDescriptor || !archDescriptor) throw new Error('Missing process platform descriptors')

beforeEach(() => {
  vi.resetModules()
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  Object.defineProperty(process, 'arch', { value: 'x64', configurable: true })
  h.validateManifest.mockReset().mockReturnValue({ mihomo: { fileName: 'mihomo.exe' } })
  h.inspectBinary.mockReset().mockResolvedValue({ available: true, status: 'verified' })
  h.mihomoCorePath.mockReset().mockReturnValue('C:\\cores\\mihomo.exe')
})
afterEach(() => {
  Object.defineProperty(process, 'platform', platformDescriptor)
  Object.defineProperty(process, 'arch', archDescriptor)
})

describe('runtime core policy', () => {
  it('uses the manifest and current architecture before activation', async () => {
    const { inspectCore } = await import('./integrity')
    await expect(inspectCore('mihomo')).resolves.toMatchObject({ available: true, status: 'verified' })
    expect(h.validateManifest).toHaveBeenCalledWith(expect.objectContaining({ schemaVersion: 1 }), 'win32-x64')
    expect(h.inspectBinary).toHaveBeenCalledWith('C:\\cores\\mihomo.exe', { fileName: 'mihomo.exe' }, 'x64')
  })

  it.each(['missing', 'hash-mismatch', 'unapproved', 'architecture-mismatch'])('rejects %s with a diagnostic reason', async (status) => {
    h.inspectBinary.mockResolvedValue({ available: false, status })
    const { assertCoreAvailable } = await import('./integrity')
    await expect(assertCoreAvailable('mihomo')).rejects.toThrow(`mihomo is unavailable: ${status}`)
  })

  it('refuses a core absent from the manifest', async () => {
    const { inspectCore } = await import('./integrity')
    await expect(inspectCore('mihomo-alpha')).resolves.toMatchObject({ available: false, status: 'unsupported-core' })
    expect(h.inspectBinary).not.toHaveBeenCalled()
  })

  it.each(['linux', 'darwin'])('keeps the existing %s platform policy unchanged', async (platform) => {
    Object.defineProperty(process, 'platform', { value: platform, configurable: true })
    const { inspectCore } = await import('./integrity')
    await expect(inspectCore('mihomo')).resolves.toMatchObject({ available: true, status: 'platform-policy-unchanged' })
    expect(h.validateManifest).not.toHaveBeenCalled()
    expect(h.inspectBinary).not.toHaveBeenCalled()
  })
})
