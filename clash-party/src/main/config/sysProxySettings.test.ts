import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'

const h = vi.hoisted(() => ({ directory: '', trigger: vi.fn(), failWrite: false }))
vi.mock('../utils/dirs', () => ({ appConfigPath: () => join(h.directory, 'config.yaml') }))
vi.mock('../utils/logger', () => ({ setAppLogDisabled: vi.fn() }))
vi.mock('../sys/sysproxy', () => ({ triggerSysProxy: h.trigger }))
vi.mock('../utils/safeFile', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/safeFile')>()
  return {
    ...actual,
    atomicWriteFile: async (...args: Parameters<typeof actual.atomicWriteFile>) => {
      if (h.failWrite) throw new Error('file locked')
      return actual.atomicWriteFile(...args)
    }
  }
})
const persisted = async () => parse(await readFile(join(h.directory, 'config.yaml'), 'utf8'))

beforeEach(async () => {
  vi.resetModules()
  h.failWrite = false
  h.trigger.mockReset().mockResolvedValue(undefined)
  h.directory = await mkdtemp(join(tmpdir(), 'lucky-sysproxy-save-'))
  await writeFile(join(h.directory, 'config.yaml'), 'sysProxy:\n  enable: false\ncustom: 保留\n')
  await (await import('./app')).getAppConfig(true)
})
afterEach(async () => {
  h.failWrite = false
  await rm(h.directory, { recursive: true, force: true })
})

describe('system proxy settings transaction', () => {
  it('persists before applying and keeps unrelated settings', async () => {
    h.trigger.mockImplementation(async () => {
      expect((await persisted()).sysProxy).toMatchObject({ enable: true, host: 'localhost' })
    })
    await (
      await import('./sysProxySettings')
    ).saveSysProxySettings({ enable: true, host: 'localhost' })
    expect(h.trigger).toHaveBeenCalledExactlyOnceWith(true)
    expect((await persisted()).custom).toBe('保留')
  })

  it('does not change the system when persistence fails', async () => {
    h.failWrite = true
    await expect(
      (await import('./sysProxySettings')).saveSysProxySettings({ enable: true })
    ).rejects.toThrow('file locked')
    expect(h.trigger).not.toHaveBeenCalled()
    expect((await persisted()).sysProxy.enable).toBe(false)
  })

  it('restores values and removes fields introduced by a failed save', async () => {
    const before = (await persisted()).sysProxy
    h.trigger.mockRejectedValueOnce(new Error('system apply failed'))
    await expect(
      (await import('./sysProxySettings')).saveSysProxySettings({
        enable: true,
        host: 'localhost',
        bypass: ['local.test'],
        pacScript: 'new script'
      })
    ).rejects.toThrow('system apply failed')
    expect((await persisted()).sysProxy).toEqual(before)
    expect(h.trigger.mock.calls).toEqual([[true], [false]])
  })

  it('orders concurrent saves so compensation cannot overwrite a newer save', async () => {
    let rejectFirst!: (error: Error) => void
    let entered!: () => void
    const started = new Promise<void>((resolve) => {
      entered = resolve
    })
    h.trigger.mockImplementationOnce(() => {
      entered()
      return new Promise<void>((_resolve, reject) => {
        rejectFirst = reject
      })
    })
    const { saveSysProxySettings } = await import('./sysProxySettings')
    const first = saveSysProxySettings({ enable: true, host: 'first' }).catch((error) => error)
    await started
    const second = saveSysProxySettings({ enable: true, host: 'second' })
    expect((await persisted()).sysProxy.host).toBe('first')
    rejectFirst(new Error('first failed'))
    expect(await first).toBeInstanceOf(Error)
    await second
    expect((await persisted()).sysProxy.host).toBe('second')
    expect(h.trigger.mock.calls).toEqual([[true], [false], [true]])
  })

  it('reports a failed compensation', async () => {
    h.trigger.mockRejectedValue(new Error('system inaccessible'))
    await expect(
      (await import('./sysProxySettings')).saveSysProxySettings({ enable: true })
    ).rejects.toThrow('could not be fully restored')
  })

  it.each([{ enable: 'yes' }, { enable: true, bypass: [false] }, { enable: true, extra: true }])(
    'rejects invalid IPC input %j before application',
    async (input) => {
      await expect(
        (await import('./sysProxySettings')).saveSysProxySettings(
          input as unknown as ISysProxyConfig
        )
      ).rejects.toThrow('Invalid system proxy settings')
      expect(h.trigger).not.toHaveBeenCalled()
    }
  )
})
