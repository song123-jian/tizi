import { EventEmitter } from 'events'
import { PassThrough } from 'stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ spawn: vi.fn(), warn: vi.fn() }))

vi.mock('child_process', () => ({ spawn: h.spawn }))
vi.mock('../utils/logger', () => ({ createLogger: () => ({ warn: h.warn }) }))

const originalPlatform = process.platform

function fakeChild(): EventEmitter & {
  stdin: PassThrough
  stdout: PassThrough
  stderr: PassThrough
  kill: ReturnType<typeof vi.fn>
} {
  const child = new EventEmitter() as EventEmitter & {
    stdin: PassThrough
    stdout: PassThrough
    stderr: PassThrough
    kill: ReturnType<typeof vi.fn>
  }
  child.stdin = new PassThrough()
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  child.kill = vi.fn()
  return child
}

beforeEach(() => {
  vi.useFakeTimers()
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  h.spawn.mockReset()
  h.warn.mockReset()
})

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
  vi.useRealTimers()
})

describe('Windows network event watcher', () => {
  it('starts a hidden helper, forwards complete event lines, and closes it on stop', async () => {
    const child = fakeChild()
    h.spawn.mockReturnValue(child)
    const { startWindowsNetworkEvents } = await import('./windowsNetworkEvents')
    const onChange = vi.fn()
    const stop = startWindowsNetworkEvents(onChange)

    expect(h.spawn).toHaveBeenCalledTimes(1)
    const [file, args, options] = h.spawn.mock.calls[0] as [
      string,
      string[],
      { windowsHide: boolean }
    ]
    expect(file).toBe('powershell.exe')
    expect(options.windowsHide).toBe(true)
    const source = Buffer.from(args.at(-1) as string, 'base64').toString('utf16le')
    expect(source).toContain('WlanRegisterNotification')
    expect(source).toContain('NetworkChange.NetworkAddressChanged')
    expect(source).not.toMatch(/SSID\s*[:=]/i)

    child.stdout.write('RE')
    child.stdout.write('ADY\nWLAN\nADD')
    child.stdout.write('RESS\nAVAILABILITY\n')
    expect(onChange).toHaveBeenCalledTimes(3)
    expect(onChange.mock.calls).toEqual([['wlan'], ['address'], ['availability']])

    stop()
    expect(child.stdin.writableEnded).toBe(true)
    child.emit('exit', 0)
    await vi.advanceTimersByTimeAsync(10000)
    expect(h.spawn).toHaveBeenCalledTimes(1)
  })

  it('keeps the application running when Windows network monitoring is unavailable', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
    const { startWindowsNetworkEvents } = await import('./windowsNetworkEvents')
    const stop = startWindowsNetworkEvents(vi.fn())
    stop()

    expect(h.spawn).not.toHaveBeenCalled()
  })
})
