import { EventEmitter } from 'events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  spawn: vi.fn(),
  execFile: vi.fn(),
  rm: vi.fn(),
  getAppConfig: vi.fn(),
  request: vi.fn(),
  showMainWindow: vi.fn()
}))
vi.mock('electron', () => ({ app: { isPackaged: false, getAppPath: () => 'C:\\app' } }))
vi.mock('child_process', () => ({ spawn: h.spawn, execFile: h.execFile }))
vi.mock('fs/promises', () => ({ rm: h.rm }))
vi.mock('../utils/dirs', () => ({
  dataDir: () => 'C:\\data',
  resourcesFilesDir: () => 'C:\\resources\\files'
}))
vi.mock('../config', () => ({ getAppConfig: h.getAppConfig }))
vi.mock('../core/manager', () => ({
  getMihomoControllerEndpoint: () => ({
    type: 'tcp',
    host: '127.0.0.1',
    port: 1234,
    secret: 'private'
  })
}))
vi.mock('../window', () => ({ showMainWindow: h.showMainWindow }))
vi.mock('./rateBarControl', () => ({ requestRateBar: h.request }))

class FakeChild extends EventEmitter {
  exitCode: number | null = null
  signalCode = null
  connected = true
  unref = vi.fn()
  disconnect = vi.fn(() => {
    this.connected = false
  })
  kill = vi.fn(() => {
    this.exitCode = 0
    this.emit('exit', 0)
    return true
  })
}
const platform = Object.getOwnPropertyDescriptor(process, 'platform')
let worker: FakeChild
let running = false
let api: typeof import('./trafficMonitor')
let killSpy: ReturnType<typeof vi.spyOn>
beforeEach(async () => {
  vi.resetModules()
  vi.clearAllMocks()
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  h.getAppConfig.mockResolvedValue({ showTraffic: true })
  running = false
  h.request.mockImplementation(async (_directory, command) => {
    if (command.type === 'stop') {
      running = false
      queueMicrotask(() => worker?.kill())
      return true
    }
    return running
  })
  h.spawn.mockImplementation(() => {
    worker = new FakeChild()
    queueMicrotask(() => {
      running = true
      worker.emit('message', { type: 'ready' })
    })
    return worker
  })
  h.execFile.mockImplementation((_file, _args, _options, callback) => {
    callback(null, { stdout: '', stderr: '' })
  })
  h.rm.mockResolvedValue(undefined)
  killSpy = vi.spyOn(process, 'kill').mockReturnValue(true)
  api = await import('./trafficMonitor')
})
afterEach(() => {
  vi.useRealTimers()
  killSpy.mockRestore()
  if (platform) Object.defineProperty(process, 'platform', platform)
})
describe('owned rate display lifecycle', () => {
  it('starts the isolated worker without command-line credentials', async () => {
    await api.startMonitor()
    const [exe, args, options] = h.spawn.mock.calls[0]
    expect(exe).toBe(process.execPath)
    expect(args).toEqual(['C:\\app', '--lucky-rate-bar', 'C:\\data\\rate-display'])
    expect(JSON.stringify(args)).not.toContain('private')
    expect(options.env.ELECTRON_RUN_AS_NODE).toBeUndefined()
    expect(h.request).toHaveBeenLastCalledWith(
      'C:\\data\\rate-display',
      expect.objectContaining({ type: 'configure' })
    )
  })
  it('reuses a worker across concurrent starts', async () => {
    await Promise.all([api.startMonitor(), api.startMonitor(), api.startMonitor()])
    expect(h.spawn).toHaveBeenCalledTimes(1)
  })
  it('reattaches an orphan without spawning or killing by PID', async () => {
    running = true
    await api.startMonitor()
    expect(h.spawn).not.toHaveBeenCalled()
    expect(killSpy).not.toHaveBeenCalled()
  })
  it('detaches after acknowledgment and reconnects on the next launch', async () => {
    await api.startMonitor(true)
    expect(worker.disconnect).toHaveBeenCalledOnce()
    expect(worker.unref).toHaveBeenCalledOnce()
    await api.stopMonitor()
    expect(worker.kill).not.toHaveBeenCalled()
    await api.startMonitor()
    expect(h.spawn).toHaveBeenCalledTimes(1)
    await api.stopMonitor()
    expect(worker.kill).toHaveBeenCalledOnce()
  })
  it('turning display off stops a detached worker', async () => {
    running = true
    h.getAppConfig.mockResolvedValue({ showTraffic: false })
    await api.startMonitor()
    expect(h.request).toHaveBeenCalledWith('C:\\data\\rate-display', { type: 'stop' })
    expect(h.spawn).not.toHaveBeenCalled()
  })
  it('opens the main window through IPC', async () => {
    await api.startMonitor()
    worker.emit('message', { type: 'open' })
    expect(h.showMainWindow).toHaveBeenCalledOnce()
  })
  it('cleans up its own child when initialization fails', async () => {
    h.request.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('control failure'))
    await expect(api.startMonitor()).rejects.toThrow('control failure')
    expect(worker.kill).toHaveBeenCalledOnce()
    expect(worker.listenerCount('message')).toBe(0)
    expect(killSpy).not.toHaveBeenCalled()
  })
  it('ends a readiness timeout and removes temporary listeners', async () => {
    vi.useFakeTimers()
    h.spawn.mockImplementation(() => (worker = new FakeChild()))
    const rejection = expect(api.startMonitor()).rejects.toThrow('did not become ready')
    await vi.advanceTimersByTimeAsync(10000)
    await rejection
    expect(worker.kill).toHaveBeenCalledOnce()
    expect(worker.listenerCount('message')).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  })
  it('checks for an orphan without a PID file and scopes the scan to the bundled image', async () => {
    await api.startMonitor()
    await api.startMonitor()
    expect(h.execFile).toHaveBeenCalledOnce()
    const [command, args, options] = h.execFile.mock.calls[0]
    expect(command).toBe('powershell')
    expect(args[3]).toContain('Get-Process -Name TrafficMonitor')
    expect(args[3]).toContain('$monitor.MainModule.FileName')
    expect(args[3]).toContain('[StringComparison]::OrdinalIgnoreCase')
    expect(options.env.LUCKYBOOST_LEGACY_MONITOR).toBe(
      'C:\\resources\\files\\TrafficMonitor\\TrafficMonitor.exe'
    )
    expect(h.rm).toHaveBeenCalledWith('C:\\data\\monitor.pid', { force: true })
    expect(killSpy).not.toHaveBeenCalled()
  })
  it('starts the rate display and retries if the legacy scan fails', async () => {
    h.execFile.mockImplementationOnce((_file, _args, _options, callback) => {
      callback(new Error('process scan unavailable'))
    })
    await api.startMonitor()
    expect(h.spawn).toHaveBeenCalledOnce()
    expect(h.rm).not.toHaveBeenCalled()
    await api.startMonitor()
    expect(h.execFile).toHaveBeenCalledTimes(2)
    expect(h.rm).toHaveBeenCalledOnce()
    expect(h.spawn).toHaveBeenCalledOnce()
  })
})
