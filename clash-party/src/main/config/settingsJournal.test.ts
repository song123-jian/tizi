import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

let directory = ''
vi.mock('../utils/dirs', () => ({
  dataDir: () => directory,
  appConfigPath: () => join(directory, 'config.yaml'),
  controledMihomoConfigPath: () => join(directory, 'mihomo.yaml')
}))
vi.mock('../utils/logger', () => ({ createLogger: () => ({ warn: vi.fn() }) }))

const originalApp = '# 用户配置\r\nname: 好运\r\nunknown: 保留\r\n'
const originalControlled = 'dns:\n  nameserver: [127.0.0.1]\nhosts: {}\n'
const journalPath = () => join(directory, 'settings-transaction.json')
const files = () =>
  Promise.all(['config.yaml', 'mihomo.yaml'].map((file) => readFile(join(directory, file), 'utf8')))
const prepare = async (state: string, version = 1) =>
  writeFile(
    journalPath(),
    JSON.stringify({
      version,
      state,
      app: originalApp,
      controlled: originalControlled
    })
  )

beforeEach(async () => {
  vi.resetModules()
  directory = await mkdtemp(join(tmpdir(), 'lucky-settings-journal-'))
  await writeFile(join(directory, 'config.yaml'), originalApp)
  await writeFile(join(directory, 'mihomo.yaml'), originalControlled)
})
afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

describe('durable settings recovery', () => {
  it('commits both files and removes the recovery record', async () => {
    const { durableSettingsWrite } = await import('./settingsJournal')
    const rollback = vi.fn()
    await durableSettingsWrite(async () => {
      expect(JSON.parse(await readFile(journalPath(), 'utf8')).state).toBe('prepared')
      await writeFile(join(directory, 'config.yaml'), 'new app')
      await writeFile(join(directory, 'mihomo.yaml'), 'new controlled')
    }, rollback)
    expect(await files()).toEqual(['new app', 'new controlled'])
    await expect(readFile(journalPath())).rejects.toMatchObject({ code: 'ENOENT' })
    expect(rollback).not.toHaveBeenCalled()
  })

  it('restores exact bytes before rolling back runtime after a half write', async () => {
    const { durableSettingsWrite } = await import('./settingsJournal')
    const rollback = vi.fn(async () => {
      expect(await files()).toEqual([originalApp, originalControlled])
    })
    await expect(
      durableSettingsWrite(async () => {
        await writeFile(join(directory, 'config.yaml'), 'half saved')
        throw new Error('second write rejected')
      }, rollback)
    ).rejects.toThrow('second write rejected')
    expect(await files()).toEqual([originalApp, originalControlled])
    expect(rollback).toHaveBeenCalledOnce()
    await expect(readFile(journalPath())).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('recovers a prepared record before startup and is idempotent', async () => {
    const { recoverSettingsJournal } = await import('./settingsJournal')
    await prepare('prepared')
    await writeFile(join(directory, 'config.yaml'), 'interrupted new app')
    await writeFile(join(directory, 'mihomo.yaml'), 'interrupted new controlled')
    await recoverSettingsJournal()
    await recoverSettingsJournal()
    expect(await files()).toEqual([originalApp, originalControlled])
  })

  it('keeps committed files after a crash before cleanup', async () => {
    const { recoverSettingsJournal } = await import('./settingsJournal')
    await prepare('committed')
    await writeFile(join(directory, 'config.yaml'), 'committed app')
    await recoverSettingsJournal()
    expect(await files()).toEqual(['committed app', originalControlled])
  })

  it.each(['unknown-version', 'invalid-state', 'malformed-json'])(
    'preserves files and the record for %s',
    async (kind) => {
      const { recoverSettingsJournal } = await import('./settingsJournal')
      if (kind === 'malformed-json') await writeFile(journalPath(), '{')
      else
        await prepare(
          kind === 'invalid-state' ? 'other' : 'prepared',
          kind === 'unknown-version' ? 2 : 1
        )
      const before = await readFile(journalPath(), 'utf8')
      await expect(recoverSettingsJournal()).rejects.toThrow()
      expect(await files()).toEqual([originalApp, originalControlled])
      expect(await readFile(journalPath(), 'utf8')).toBe(before)
    }
  )

  it('blocks subsequent writes after incomplete runtime recovery and keeps the journal', async () => {
    const { durableSettingsWrite } = await import('./settingsJournal')
    const { runSettingsWrite } = await import('./settingsWrite')
    await expect(
      durableSettingsWrite(
        async () => {
          throw new Error('apply failed')
        },
        async () => {
          throw new Error('core unavailable')
        }
      )
    ).rejects.toBeInstanceOf(AggregateError)
    expect(await files()).toEqual([originalApp, originalControlled])
    expect(JSON.parse(await readFile(journalPath(), 'utf8')).state).toBe('prepared')
    const write = vi.fn()
    await expect(runSettingsWrite(write)).rejects.toThrow('restart is required')
    expect(write).not.toHaveBeenCalled()
  })

  it('refuses a second transaction while startup recovery is pending', async () => {
    const { durableSettingsWrite } = await import('./settingsJournal')
    await prepare('prepared')
    const apply = vi.fn()
    await expect(durableSettingsWrite(apply, vi.fn())).rejects.toThrow('recovery is pending')
    expect(apply).not.toHaveBeenCalled()
  })
})

describe('settings write ordering', () => {
  it('queues detached effects independently of the active settings transaction', async () => {
    const { runSettingsWrite, outsideSettingsWrite } = await import('./settingsWrite')
    const order: string[] = []
    let detached: Promise<void> | undefined
    await runSettingsWrite(async () => {
      order.push('start')
      detached = outsideSettingsWrite(() =>
        runSettingsWrite(async () => {
          order.push('effect')
        })
      )
      await Promise.resolve()
      order.push('complete')
    })
    await detached
    expect(order).toEqual(['start', 'complete', 'effect'])
  })

  it('serializes independent writes and allows awaited nested DNS writes', async () => {
    const { runSettingsWrite } = await import('./settingsWrite')
    const order: string[] = []
    let release!: () => void
    const ready = new Promise<void>((resolve) => {
      release = resolve
    })
    const first = runSettingsWrite(async () => {
      order.push('first')
      await runSettingsWrite(async () => {
        order.push('nested')
      })
      await ready
      order.push('first complete')
    })
    const second = runSettingsWrite(async () => {
      order.push('second')
    })
    await vi.waitFor(() => expect(order).toEqual(['first', 'nested']))
    release()
    await Promise.all([first, second])
    expect(order).toEqual(['first', 'nested', 'first complete', 'second'])
  })

  it('a failed write does not poison later operations', async () => {
    const { runSettingsWrite } = await import('./settingsWrite')
    await expect(
      runSettingsWrite(async () => {
        throw new Error('disk locked')
      })
    ).rejects.toThrow('disk locked')
    await expect(runSettingsWrite(async () => 'retry')).resolves.toBe('retry')
  })
})
