import { mkdtemp, readFile, writeFile, rm } from 'fs/promises'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { requestRateBar, serveRateBar } from './rateBarControl'

let directory: string
let close: (() => Promise<void>) | undefined
beforeEach(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'lucky-rate-control-'))
})
afterEach(async () => {
  await close?.()
  close = undefined
  await rm(directory, { recursive: true, force: true })
})

describe('rate display loopback control', () => {
  it('updates endpoints, reattaches and stops without storing controller credentials', async () => {
    const received = vi.fn()
    close = await serveRateBar(directory, received)
    const endpoint = {
      type: 'tcp' as const,
      host: '127.0.0.1' as const,
      port: 1234,
      secret: 'controller-secret'
    }
    expect(await requestRateBar(directory, { type: 'configure', endpoint })).toBe(true)
    expect(received).toHaveBeenCalledWith({ type: 'configure', endpoint })
    expect(await readFile(path.join(directory, 'control.json'), 'utf8')).not.toContain(
      'controller-secret'
    )
    expect(await requestRateBar(directory, { type: 'stop' })).toBe(true)
    await vi.waitFor(() => expect(received).toHaveBeenCalledWith({ type: 'stop' }))
  })
  it('rejects a stale or incorrect token', async () => {
    const received = vi.fn()
    close = await serveRateBar(directory, received)
    const file = path.join(directory, 'control.json')
    const manifest = JSON.parse(await readFile(file, 'utf8'))
    manifest.token = '00000000-0000-0000-0000-000000000000'
    await writeFile(file, JSON.stringify(manifest))
    await expect(requestRateBar(directory, { type: 'stop' })).rejects.toThrow('rejected')
    expect(received).not.toHaveBeenCalled()
  })
  it('rejects non-loopback controller endpoints', async () => {
    const received = vi.fn()
    close = await serveRateBar(directory, received)
    await expect(
      requestRateBar(directory, {
        type: 'configure',
        endpoint: { type: 'tcp', host: '0.0.0.0', port: 1234 } as never
      })
    ).rejects.toThrow('rejected')
    expect(received).not.toHaveBeenCalled()
  })
  it('returns false for absent or shut-down workers', async () => {
    expect(await requestRateBar(directory, { type: 'stop' })).toBe(false)
    close = await serveRateBar(directory, () => {})
    const file = await readFile(path.join(directory, 'control.json'), 'utf8')
    await close()
    close = undefined
    await writeFile(path.join(directory, 'control.json'), file)
    expect(await requestRateBar(directory, { type: 'stop' })).toBe(false)
  })
})
