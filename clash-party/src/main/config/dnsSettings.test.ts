import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import type { DnsSettingsInput } from '../../shared/dnsSettings'

const h = vi.hoisted(() => ({
  directory: '',
  reload: vi.fn(),
  patchCore: vi.fn(),
  regenerate: vi.fn(),
  failControlledWrite: false
}))
vi.mock('../utils/dirs', () => ({
  dataDir: () => h.directory,
  appConfigPath: () => join(h.directory, 'config.yaml'),
  controledMihomoConfigPath: () => join(h.directory, 'mihomo.yaml')
}))
vi.mock('../utils/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
  setAppLogDisabled: vi.fn()
}))
vi.mock('../utils/safeFile', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/safeFile')>()
  return {
    ...actual,
    atomicWriteFile: async (...args: Parameters<typeof actual.atomicWriteFile>) => {
      if (h.failControlledWrite && args[0] === join(h.directory, 'mihomo.yaml')) {
        h.failControlledWrite = false
        throw new Error('controlled file locked')
      }
      return actual.atomicWriteFile(...args)
    }
  }
})
vi.mock('../core/mihomoApi', () => ({
  mihomoHotReloadConfig: h.reload,
  patchMihomoConfig: h.patchCore,
  getLiveMihomoConfig: vi.fn(),
  startMihomoLogs: vi.fn()
}))
vi.mock('../core/factory', () => ({ scheduleProfileRegeneration: h.regenerate }))
vi.mock('../resolve/gistApi', () => ({ scheduleRuntimeConfigUpload: vi.fn() }))

const input: DnsSettingsInput = {
  dns: { enable: true, nameserver: ['127.0.0.2'] },
  hosts: { '新站.test': ['127.0.0.3'] },
  nameserverPolicy: { '+.new.test': '127.0.0.4' },
  useNameserverPolicy: true
}
const readBoth = () =>
  Promise.all(
    ['config.yaml', 'mihomo.yaml'].map((name) => readFile(join(h.directory, name), 'utf8'))
  )

beforeEach(async () => {
  vi.resetModules()
  vi.clearAllMocks()
  h.failControlledWrite = false
  h.reload.mockReset().mockResolvedValue(undefined)
  h.directory = await mkdtemp(join(tmpdir(), 'lucky-dns-save-'))
  await writeFile(
    join(h.directory, 'config.yaml'),
    [
      'controlDns: true',
      'mcpToken: test-only',
      'customUserField: 保留扩展',
      'useNameserverPolicy: true',
      'nameserverPolicy:',
      '  +.old.test: 127.0.0.5'
    ].join('\n')
  )
  await writeFile(
    join(h.directory, 'mihomo.yaml'),
    ['dns:', '  enable: true', '  nameserver: [127.0.0.1]', 'hosts:', '  old.test: 127.0.0.6'].join(
      '\n'
    )
  )
  await (await import('./app')).getAppConfig(true)
  await (await import('./controledMihomo')).getControledMihomoConfig(true)
})
afterEach(async () => {
  await rm(h.directory, { recursive: true, force: true })
})

describe('single DNS settings save', () => {
  it.each([
    { dns: [] },
    { hosts: ['invalid'] },
    { nameserverPolicy: { bad: 7 } },
    { useNameserverPolicy: 'true' }
  ])('rejects malformed IPC data before writing %j', async (patch) => {
    const before = await readBoth()
    await expect(
      (await import('./dnsSettings')).saveDnsSettings({ ...input, ...patch } as DnsSettingsInput)
    ).rejects.toThrow('Invalid DNS settings')
    expect(await readBoth()).toEqual(before)
    expect(h.reload).not.toHaveBeenCalled()
  })

  it('persists both files, reloads once and reopens the new settings with unknown fields preserved', async () => {
    const { saveDnsSettings } = await import('./dnsSettings')
    h.reload.mockImplementationOnce(async () => {
      const [app, controlled] = (await readBoth()).map((value) => parse(value))
      expect(app.nameserverPolicy).toEqual(input.nameserverPolicy)
      expect(controlled.dns.nameserver).toEqual(input.dns?.nameserver)
    })
    await saveDnsSettings(input)
    expect(h.reload).toHaveBeenCalledOnce()
    expect(h.patchCore).not.toHaveBeenCalled()
    expect(h.regenerate).not.toHaveBeenCalled()
    vi.resetModules()
    const app = await (await import('./app')).getAppConfig(true)
    const controlled = await (await import('./controledMihomo')).getControledMihomoConfig(true)
    expect(app.nameserverPolicy).toEqual(input.nameserverPolicy)
    expect(app['customUserField']).toBe('保留扩展')
    expect(controlled.hosts).toEqual(input.hosts)
    expect(controlled.dns?.['nameserver-policy']).toEqual(input.nameserverPolicy)
    await expect(readFile(join(h.directory, 'settings-transaction.json'))).rejects.toMatchObject({
      code: 'ENOENT'
    })
  })

  it('restores both files and caches when the second write fails, without applying runtime', async () => {
    const { saveDnsSettings } = await import('./dnsSettings')
    const before = await readBoth()
    h.failControlledWrite = true
    await expect(saveDnsSettings(input)).rejects.toThrow('controlled file locked')
    expect(await readBoth()).toEqual(before)
    expect(h.reload).not.toHaveBeenCalled()
    expect((await (await import('./app')).getAppConfig()).nameserverPolicy).toEqual({
      '+.old.test': '127.0.0.5'
    })
  })

  it('restores exact files and the previous runtime on full reload rejection, then allows retry', async () => {
    const { saveDnsSettings } = await import('./dnsSettings')
    const before = await readBoth()
    h.reload.mockRejectedValueOnce(new Error('DNS rejected'))
    h.reload.mockImplementationOnce(async () => {
      expect(await readBoth()).toEqual(before)
    })
    await expect(saveDnsSettings(input)).rejects.toThrow('DNS rejected')
    expect(await readBoth()).toEqual(before)
    expect(h.reload).toHaveBeenCalledTimes(2)
    await expect(saveDnsSettings(input)).resolves.toBeUndefined()
  })

  it('only stores a draft when DNS takeover is disabled', async () => {
    await (await import('./app')).patchAppConfig({ controlDns: false })
    await (await import('./dnsSettings')).saveDnsSettings(input)
    expect(h.reload).not.toHaveBeenCalled()
    expect(parse((await readBoth())[1]).dns.nameserver).toEqual(input.dns?.nameserver)
  })

  it('serializes overlapping saves without mixing policy and DNS contents', async () => {
    const { saveDnsSettings } = await import('./dnsSettings')
    const seen: string[] = []
    h.reload.mockImplementation(async () => {
      const [app, controlled] = (await readBoth()).map((value) => parse(value))
      seen.push(controlled.dns.nameserver[0])
      expect(controlled.dns['nameserver-policy']).toEqual(app.nameserverPolicy)
    })
    await Promise.all([
      saveDnsSettings(input),
      saveDnsSettings({
        ...input,
        dns: { enable: true, nameserver: ['127.0.0.7'] },
        nameserverPolicy: { other: '127.0.0.8' }
      })
    ])
    expect(seen).toEqual(['127.0.0.2', '127.0.0.7'])
  })
})
