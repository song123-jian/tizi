import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

let testDir = ''

const mocks = vi.hoisted(() => ({
  appConfig: {} as Record<string, unknown>,
  setPublicDNS: vi.fn(),
  recoverDNS: vi.fn(),
  patchMihomoConfig: vi.fn(),
  getLiveMihomoConfig: vi.fn(),
  mihomoHotReloadConfig: vi.fn(),
  patchAppConfig: vi.fn(),
  scheduleProfileRegeneration: vi.fn()
}))

vi.mock('../utils/dirs', () => ({
  controledMihomoConfigPath: () => join(testDir, 'mihomo.yaml')
}))
vi.mock('../utils/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() })
}))
vi.mock('../core/factory', () => ({
  scheduleProfileRegeneration: mocks.scheduleProfileRegeneration
}))
vi.mock('../core/mihomoApi', () => ({
  patchMihomoConfig: mocks.patchMihomoConfig,
  getLiveMihomoConfig: mocks.getLiveMihomoConfig,
  mihomoHotReloadConfig: mocks.mihomoHotReloadConfig,
  startMihomoLogs: vi.fn()
}))
vi.mock('../core/dns', () => ({
  setPublicDNS: mocks.setPublicDNS,
  recoverDNS: mocks.recoverDNS
}))
vi.mock('../resolve/gistApi', () => ({ scheduleRuntimeConfigUpload: vi.fn() }))
vi.mock('./app', () => ({
  getAppConfig: () => Promise.resolve(mocks.appConfig),
  patchAppConfig: mocks.patchAppConfig
}))

async function loadConfig(tunEnabled: boolean) {
  writeFileSync(
    join(testDir, 'mihomo.yaml'),
    `tun:\n  enable: ${tunEnabled}\ndns:\n  enable: true\n`
  )
  const mod = await import('./controledMihomo')
  await mod.getControledMihomoConfig(true)
  return mod
}

beforeEach(() => {
  testDir = mkdtempSync(join(tmpdir(), 'mihomo-party-controled-test-'))
  vi.clearAllMocks()
  mocks.appConfig = {}
  mocks.setPublicDNS.mockResolvedValue(undefined)
  mocks.recoverDNS.mockResolvedValue(undefined)
  mocks.patchMihomoConfig.mockResolvedValue(false)
  mocks.getLiveMihomoConfig.mockResolvedValue({ mode: 'rule' })
  mocks.mihomoHotReloadConfig.mockResolvedValue(undefined)
  mocks.patchAppConfig.mockResolvedValue(undefined)
})

afterEach(() => {
  rmSync(testDir, { recursive: true, force: true })
})

describe('system DNS follows the TUN switch (#2249)', () => {
  it('restores DNS preferences when runtime application is intentionally deferred', async () => {
    const { getControledMihomoConfig, patchControledMihomoConfig } = await loadConfig(false)
    mocks.appConfig = { controlDns: false, controlDnsBeforePause: true }
    writeFileSync(join(testDir, 'mihomo.yaml'), 'mode: direct\ntun:\n  enable: false\n')
    await getControledMihomoConfig(true)
    await patchControledMihomoConfig({ mode: 'rule' }, { skipHotPatch: true })
    expect(mocks.patchAppConfig).toHaveBeenCalledWith({
      controlDns: true,
      controlDnsBeforePause: undefined
    })
    expect(mocks.patchMihomoConfig).not.toHaveBeenCalled()
    expect(mocks.getLiveMihomoConfig).not.toHaveBeenCalled()
  })

  it.each([NaN, Infinity, -1, 65536, 3.5])(
    'rejects invalid ports before writing %s',
    async (port) => {
      const { patchControledMihomoConfig } = await loadConfig(false)
      const before = readFileSync(join(testDir, 'mihomo.yaml'), 'utf8')
      await expect(patchControledMihomoConfig({ 'mixed-port': port })).rejects.toThrow(
        'Invalid mixed-port'
      )
      expect(readFileSync(join(testDir, 'mihomo.yaml'), 'utf8')).toBe(before)
      expect(mocks.patchMihomoConfig).not.toHaveBeenCalled()
    }
  )

  it('rolls back a non-mode patch and propagates its failure', async () => {
    const { getControledMihomoConfig, patchControledMihomoConfig } = await loadConfig(false)
    const before = (await getControledMihomoConfig())['mixed-port']
    mocks.patchMihomoConfig.mockRejectedValueOnce(new Error('bind failed'))
    await expect(patchControledMihomoConfig({ 'mixed-port': 19999 })).rejects.toThrow('bind failed')
    expect((await getControledMihomoConfig())['mixed-port']).toBe(before)
    expect(mocks.patchMihomoConfig).toHaveBeenLastCalledWith({ 'mixed-port': before })
    expect(mocks.scheduleProfileRegeneration).not.toHaveBeenCalled()
  })

  it('applies DNS and hosts through full reload instead of the unsupported PATCH schema', async () => {
    const { patchControledMihomoConfig } = await loadConfig(false)
    await patchControledMihomoConfig({
      dns: { nameserver: ['127.0.0.1'] },
      hosts: { 'local.test': '127.0.0.2' }
    })
    expect(mocks.mihomoHotReloadConfig).toHaveBeenCalledOnce()
    expect(mocks.patchMihomoConfig).not.toHaveBeenCalled()
    expect(mocks.scheduleProfileRegeneration).not.toHaveBeenCalled()
  })

  it('restores DNS files and runtime after a failed full reload', async () => {
    const { getControledMihomoConfig, patchControledMihomoConfig } = await loadConfig(false)
    const before = structuredClone((await getControledMihomoConfig()).dns)
    mocks.mihomoHotReloadConfig.mockRejectedValueOnce(new Error('invalid DNS'))
    await expect(patchControledMihomoConfig({ dns: { nameserver: ['invalid'] } })).rejects.toThrow(
      'invalid DNS'
    )
    expect((await getControledMihomoConfig()).dns).toEqual(before)
    expect(mocks.mihomoHotReloadConfig).toHaveBeenCalledTimes(2)
  })

  it('sets the public DNS when TUN is switched on and restores it when switched off', async () => {
    const { patchControledMihomoConfig } = await loadConfig(false)

    await patchControledMihomoConfig({ tun: { enable: true }, dns: { enable: true } })
    await vi.waitFor(() => expect(mocks.setPublicDNS).toHaveBeenCalledOnce())
    expect(mocks.recoverDNS).not.toHaveBeenCalled()

    await patchControledMihomoConfig({ tun: { enable: false } })
    await vi.waitFor(() => expect(mocks.recoverDNS).toHaveBeenCalledOnce())
    expect(mocks.setPublicDNS).toHaveBeenCalledOnce()
  })

  it('leaves the system DNS alone when the TUN state does not change', async () => {
    const { patchControledMihomoConfig } = await loadConfig(true)

    await patchControledMihomoConfig({ tun: { enable: true }, dns: { enable: true } })
    await patchControledMihomoConfig({ 'log-level': 'debug' })
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(mocks.setPublicDNS).not.toHaveBeenCalled()
    expect(mocks.recoverDNS).not.toHaveBeenCalled()
  })

  it('does not set the public DNS when "auto set system DNS" is off, but still restores it', async () => {
    mocks.appConfig = { autoSetDNS: false }
    const { patchControledMihomoConfig } = await loadConfig(false)

    await patchControledMihomoConfig({ tun: { enable: true } })
    await patchControledMihomoConfig({ tun: { enable: false } })
    await vi.waitFor(() => expect(mocks.recoverDNS).toHaveBeenCalledOnce())
    expect(mocks.setPublicDNS).not.toHaveBeenCalled()
  })

  it('a failed DNS change does not fail the switch and later changes still run in order', async () => {
    const { patchControledMihomoConfig } = await loadConfig(false)
    const order: string[] = []
    mocks.setPublicDNS.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
      order.push('set')
      throw new Error('helper unavailable')
    })
    mocks.recoverDNS.mockImplementationOnce(async () => {
      order.push('recover')
    })

    await expect(patchControledMihomoConfig({ tun: { enable: true } })).resolves.toBeUndefined()
    await patchControledMihomoConfig({ tun: { enable: false } })
    await vi.waitFor(() => expect(order).toEqual(['set', 'recover']))
  })

  it('rolls back a mode change when the live core rejects the runtime patch', async () => {
    const { getControledMihomoConfig, patchControledMihomoConfig } = await loadConfig(false)
    mocks.patchMihomoConfig.mockRejectedValueOnce(new Error('controller unavailable'))

    await expect(patchControledMihomoConfig({ mode: 'global' })).rejects.toThrow(
      'controller unavailable'
    )
    expect((await getControledMihomoConfig()).mode).toBe('rule')
    expect(readFileSync(join(testDir, 'mihomo.yaml'), 'utf-8')).toContain('mode: rule')
    expect(mocks.scheduleProfileRegeneration).not.toHaveBeenCalled()
  })

  it('rejects and restores the previous mode when live runtime readback disagrees', async () => {
    const { getControledMihomoConfig, patchControledMihomoConfig } = await loadConfig(false)
    mocks.getLiveMihomoConfig.mockResolvedValueOnce({ mode: 'rule' })

    await expect(patchControledMihomoConfig({ mode: 'global' })).rejects.toThrow(
      'requested global, live rule'
    )
    expect(mocks.patchMihomoConfig).toHaveBeenNthCalledWith(1, { mode: 'global' })
    expect(mocks.patchMihomoConfig).toHaveBeenNthCalledWith(2, { mode: 'rule' })
    expect((await getControledMihomoConfig()).mode).toBe('rule')
    expect(readFileSync(join(testDir, 'mihomo.yaml'), 'utf-8')).toContain('mode: rule')
    expect(mocks.scheduleProfileRegeneration).not.toHaveBeenCalled()
  })

  it('restores paused-DNS preferences when leaving direct mode fails', async () => {
    const { getControledMihomoConfig, patchControledMihomoConfig } = await loadConfig(false)
    mocks.appConfig = { controlDns: false, controlDnsBeforePause: true }
    writeFileSync(
      join(testDir, 'mihomo.yaml'),
      'mode: direct\ntun:\n  enable: false\ndns:\n  enable: true\n'
    )
    await getControledMihomoConfig(true)
    mocks.patchMihomoConfig.mockRejectedValueOnce(new Error('controller unavailable'))
    mocks.getLiveMihomoConfig.mockResolvedValue({ mode: 'direct' })

    await expect(patchControledMihomoConfig({ mode: 'global' })).rejects.toThrow(
      'controller unavailable'
    )

    expect(mocks.patchAppConfig).toHaveBeenNthCalledWith(1, {
      controlDns: true,
      controlDnsBeforePause: undefined
    })
    expect(mocks.patchAppConfig).toHaveBeenNthCalledWith(2, {
      controlDns: false,
      controlDnsBeforePause: true
    })
    expect((await getControledMihomoConfig()).mode).toBe('direct')
    expect(readFileSync(join(testDir, 'mihomo.yaml'), 'utf-8')).toContain('mode: direct')
  })

  it('still rolls back the runtime mode when restoring DNS preferences also fails', async () => {
    const { patchControledMihomoConfig } = await loadConfig(false)
    mocks.appConfig = { controlDns: false, controlDnsBeforePause: true }
    writeFileSync(
      join(testDir, 'mihomo.yaml'),
      'mode: direct\ntun:\n  enable: false\ndns:\n  enable: true\n'
    )
    await (await import('./controledMihomo')).getControledMihomoConfig(true)
    mocks.patchAppConfig
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('DNS preference rollback failed'))
    mocks.patchMihomoConfig.mockRejectedValueOnce(new Error('controller unavailable'))
    mocks.getLiveMihomoConfig.mockResolvedValue({ mode: 'direct' })

    await expect(patchControledMihomoConfig({ mode: 'global' })).rejects.toBeInstanceOf(
      AggregateError
    )
    expect(mocks.patchMihomoConfig).toHaveBeenNthCalledWith(2, { mode: 'direct' })
    expect(readFileSync(join(testDir, 'mihomo.yaml'), 'utf-8')).toContain('mode: direct')
  })

  it('keeps a mode change only after the running core confirms it', async () => {
    const { getControledMihomoConfig, patchControledMihomoConfig } = await loadConfig(false)
    mocks.getLiveMihomoConfig.mockResolvedValueOnce({ mode: 'global' })

    await patchControledMihomoConfig({ mode: 'global' })

    expect((await getControledMihomoConfig()).mode).toBe('global')
    expect(readFileSync(join(testDir, 'mihomo.yaml'), 'utf-8')).toContain('mode: global')
    expect(mocks.scheduleProfileRegeneration).toHaveBeenCalledOnce()
  })

  it('hot-patches core before scheduling background profile regeneration, and skips redundant regeneration when core restarted', async () => {
    const { getControledMihomoConfig, patchControledMihomoConfig } = await loadConfig(false)

    mocks.patchMihomoConfig.mockImplementationOnce(async () => {
      // In-memory controlled config is already updated when patchMihomoConfig runs (so restartCore sees latest TUN state)
      expect((await getControledMihomoConfig()).tun?.enable).toBe(true)
      expect(mocks.scheduleProfileRegeneration).not.toHaveBeenCalled()
      return false
    })
    await patchControledMihomoConfig({ tun: { enable: true } })
    expect(mocks.patchMihomoConfig).toHaveBeenCalledTimes(1)
    expect(mocks.scheduleProfileRegeneration).toHaveBeenCalledTimes(1)

    mocks.scheduleProfileRegeneration.mockClear()
    mocks.patchMihomoConfig.mockResolvedValueOnce(true)
    await patchControledMihomoConfig({ tun: { enable: false } })
    expect(mocks.scheduleProfileRegeneration).not.toHaveBeenCalled()
  })
})
