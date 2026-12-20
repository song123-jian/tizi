import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyAcceleratedTraffic } from '../../shared/acceleratedTraffic'

interface FakeSocket {
  url: string
  readyState: number
  onopen: (() => void) | null
  onmessage: ((event: { data: string }) => void) | null
  onclose: (() => void) | null
  onerror: ((event: unknown) => void) | null
  close: ReturnType<typeof vi.fn>
  terminate: ReturnType<typeof vi.fn>
  removeAllListeners: ReturnType<typeof vi.fn>
}

const h = vi.hoisted(() => ({
  sockets: [] as FakeSocket[],
  send: vi.fn(),
  isVisible: vi.fn(),
  hasCoreProcess: vi.fn(),
  getControledMihomoConfig: vi.fn(),
  recordTrafficUsage: vi.fn(),
  logError: vi.fn()
}))

vi.mock('ws', () => {
  class FakeWebSocket implements FakeSocket {
    static CONNECTING = 0
    static OPEN = 1
    static CLOSING = 2
    static CLOSED = 3

    url: string
    readyState = 0
    onopen: (() => void) | null = null
    onmessage: ((event: { data: string }) => void) | null = null
    onclose: (() => void) | null = null
    onerror: ((event: unknown) => void) | null = null
    close = vi.fn(() => {
      this.readyState = 3
    })
    terminate = vi.fn(() => {
      this.readyState = 3
    })
    removeAllListeners = vi.fn()

    constructor(url: string, _options?: unknown) {
      this.url = url
      h.sockets.push(this)
    }
  }
  return { default: FakeWebSocket }
})

vi.mock('electron', () => ({ app: { isReady: () => false } }))
vi.mock('../config', () => ({
  getAppConfig: vi.fn(),
  getControledMihomoConfig: h.getControledMihomoConfig,
  manageSmartOverride: vi.fn()
}))
vi.mock('../window', () => ({
  mainWindow: {
    isVisible: h.isVisible,
    webContents: { send: h.send }
  }
}))
vi.mock('../resolve/tray', () => ({ tray: { setToolTip: vi.fn() } }))
vi.mock('../utils/calc', () => ({ calcTraffic: () => '0B' }))
vi.mock('../resolve/floatingWindow', () => ({
  floatingWindow: { webContents: { send: h.send } }
}))
vi.mock('../traffic/recorder', () => ({ recordTrafficUsage: h.recordTrafficUsage }))
vi.mock('../utils/logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: h.logError,
    debug: vi.fn()
  })
}))
vi.mock('../utils/dirs', () => ({ mihomoWorkConfigPath: vi.fn() }))
vi.mock('../utils/logFile', () => ({ createCoreLogWritableStream: () => ({ write: vi.fn() }) }))
vi.mock('./factory', () => ({ generateProfile: vi.fn(), getRuntimeConfig: vi.fn() }))
vi.mock('./dnsOverrideGuard', () => ({ syncControlDnsAfterApply: vi.fn() }))
vi.mock('./manager', () => ({
  getMihomoControllerEndpoint: () => ({ type: 'unix', socketPath: '/test/mihomo.sock' }),
  hasCoreProcess: h.hasCoreProcess,
  restartCore: vi.fn()
}))
vi.mock('./providerWatcher', () => ({ startProxyProviderWatcher: vi.fn() }))

function latestSocket(): FakeSocket {
  const socket = h.sockets.at(-1)
  expect(socket).toBeDefined()
  if (!socket) throw new Error('expected a WebSocket to have been created')
  return socket
}

function openSocket(socket: FakeSocket): void {
  socket.readyState = 1
  socket.onopen?.()
}

function closeSocket(socket: FakeSocket): void {
  socket.readyState = 3
  socket.onclose?.()
}

async function loadApi(): Promise<typeof import('./mihomoApi')> {
  return await import('./mihomoApi')
}

beforeEach(() => {
  vi.stubGlobal('__LEGACY_BUILD__', false)
  vi.useFakeTimers()
  vi.setSystemTime(1_000_000)
  vi.resetModules()
  h.sockets.length = 0
  h.send.mockReset()
  h.isVisible.mockReset().mockReturnValue(true)
  h.hasCoreProcess.mockReset().mockReturnValue(true)
  h.getControledMihomoConfig.mockReset().mockResolvedValue({ 'log-level': 'info' })
  h.recordTrafficUsage.mockReset()
  h.logError.mockReset()
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('mihomo WebSocket streams', () => {
  it('forwards per-process and per-outbound probe samples from connection snapshots', async () => {
    const liveSample = {
      timestamp: 1000,
      intervalMs: 1000,
      upload: 1200,
      download: 3400,
      unattributedUpload: 0,
      unattributedDownload: 0,
      activeConnections: 1,
      countersReset: false,
      outbounds: [{ name: 'node-a', upload: 1200, download: 3400, connections: 1 }],
      processes: [{ name: 'gpt-client', upload: 1200, download: 3400, connections: 1 }]
    }
    h.recordTrafficUsage.mockReturnValue(liveSample)
    const { startMihomoConnections, stopMihomoConnections } = await loadApi()

    await startMihomoConnections()
    const socket = latestSocket()
    openSocket(socket)
    socket.onmessage?.({
      data: JSON.stringify({
        uploadTotal: 1200,
        downloadTotal: 3400,
        memory: 0,
        connections: []
      })
    })

    expect(h.recordTrafficUsage).toHaveBeenCalledTimes(1)
    expect(h.send).toHaveBeenCalledWith('mihomoTrafficProbe', liveSample)
    expect(h.send).toHaveBeenCalledWith(
      'mihomoConnections',
      expect.objectContaining({ uploadTotal: 1200, downloadTotal: 3400 })
    )
    stopMihomoConnections()
  })

  it('does not send connection or probe samples to a hidden window', async () => {
    h.isVisible.mockReturnValue(false)
    h.recordTrafficUsage.mockReturnValue({ timestamp: 1000 })
    const { startMihomoConnections, stopMihomoConnections } = await loadApi()

    await startMihomoConnections()
    const socket = latestSocket()
    openSocket(socket)
    socket.onmessage?.({
      data: JSON.stringify({ uploadTotal: 1, downloadTotal: 2, connections: [] })
    })

    expect(h.recordTrafficUsage).toHaveBeenCalledTimes(1)
    expect(h.send).not.toHaveBeenCalled()
    stopMihomoConnections()
  })

  it('reconnects after more than 10 disconnects with bounded exponential backoff', async () => {
    const { startMihomoTraffic, stopMihomoTraffic } = await loadApi()
    await startMihomoTraffic()
    expect(h.sockets).toHaveLength(1)
    expect(h.sockets[0].url).toBe('ws://localhost/traffic')

    const expectedDelays = [
      1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000, 30000, 30000, 30000, 30000
    ]
    for (const delay of expectedDelays) {
      const socket = latestSocket()
      openSocket(socket)
      closeSocket(socket)
      const countBeforeReconnect = h.sockets.length
      await vi.advanceTimersByTimeAsync(delay - 1)
      expect(h.sockets).toHaveLength(countBeforeReconnect)
      await vi.advanceTimersByTimeAsync(1)
      expect(h.sockets).toHaveLength(countBeforeReconnect + 1)
    }

    const socket = latestSocket()
    openSocket(socket)
    socket.onmessage?.({ data: JSON.stringify({ up: 1, down: 2 }) })
    closeSocket(socket)
    const countAfterMessage = h.sockets.length
    await vi.advanceTimersByTimeAsync(999)
    expect(h.sockets).toHaveLength(countAfterMessage)
    await vi.advanceTimersByTimeAsync(1)
    expect(h.sockets).toHaveLength(countAfterMessage + 1)
    stopMihomoTraffic()
  })

  it('keeps backoff for short disconnects and resets it after a stable connection', async () => {
    const { startMihomoTraffic } = await loadApi()
    await startMihomoTraffic()

    const first = latestSocket()
    openSocket(first)
    closeSocket(first)
    await vi.advanceTimersByTimeAsync(1000)
    expect(h.sockets).toHaveLength(2)

    const second = latestSocket()
    openSocket(second)
    closeSocket(second)
    await vi.advanceTimersByTimeAsync(1999)
    expect(h.sockets).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(h.sockets).toHaveLength(3)

    const third = latestSocket()
    openSocket(third)
    await vi.advanceTimersByTimeAsync(6000)
    closeSocket(third)
    await vi.advanceTimersByTimeAsync(999)
    expect(h.sockets).toHaveLength(3)
    await vi.advanceTimersByTimeAsync(1)
    expect(h.sockets).toHaveLength(4)
  })

  it('stops reconnecting after stopMihomoTraffic', async () => {
    const { startMihomoTraffic, stopMihomoTraffic } = await loadApi()
    await startMihomoTraffic()

    const socket = latestSocket()
    openSocket(socket)
    closeSocket(socket)
    stopMihomoTraffic()

    await vi.advanceTimersByTimeAsync(60000)
    expect(h.sockets).toHaveLength(1)
  })

  it('does not reconnect once the core process is gone', async () => {
    const { startMihomoTraffic } = await loadApi()
    await startMihomoTraffic()

    const socket = latestSocket()
    openSocket(socket)
    h.hasCoreProcess.mockReturnValue(false)
    closeSocket(socket)

    await vi.advanceTimersByTimeAsync(60000)
    expect(h.sockets).toHaveLength(1)
  })

  it('does not create a leaked WebSocket when logs are stopped while loading config', async () => {
    let resolveConfig: (value: Record<string, unknown>) => void = () => {}
    h.getControledMihomoConfig.mockReturnValue(
      new Promise<Record<string, unknown>>((resolve) => {
        resolveConfig = resolve
      })
    )
    const { startMihomoLogs, stopMihomoLogs } = await loadApi()

    const starting = startMihomoLogs()
    expect(h.getControledMihomoConfig).toHaveBeenCalledTimes(1)
    stopMihomoLogs()
    resolveConfig({ 'log-level': 'debug' })
    await starting
    await Promise.resolve()

    expect(h.sockets).toHaveLength(0)
  })

  it('retries logs after a transient config failure and still consumes logs', async () => {
    h.getControledMihomoConfig
      .mockResolvedValueOnce({ 'log-level': 'info' })
      .mockRejectedValueOnce(new Error('config unavailable'))
      .mockResolvedValueOnce({ 'log-level': 'debug' })
    const { startMihomoLogs, stopMihomoLogs } = await loadApi()

    await startMihomoLogs()
    expect(h.sockets).toHaveLength(1)
    expect(h.sockets[0].url).toBe('ws://localhost/logs?level=info')

    const first = latestSocket()
    openSocket(first)
    closeSocket(first)
    await vi.advanceTimersByTimeAsync(1000)
    expect(h.sockets).toHaveLength(1)
    expect(h.logError).toHaveBeenCalledWith(
      'Failed to connect WebSocket stream',
      expect.objectContaining({ message: 'config unavailable' })
    )

    await vi.advanceTimersByTimeAsync(1999)
    expect(h.sockets).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(h.sockets).toHaveLength(2)
    expect(h.sockets[1].url).toBe('ws://localhost/logs?level=debug')

    const second = latestSocket()
    openSocket(second)
    second.onmessage?.({ data: JSON.stringify({ type: 'info', payload: 'hello' }) })
    expect(h.send).toHaveBeenCalledWith('mihomoLogs', { type: 'info', payload: 'hello' })
    stopMihomoLogs()
  })

  it('clears malformed JSON frames and still handles later valid frames', async () => {
    const { startMihomoTraffic, stopMihomoTraffic } = await loadApi()
    await startMihomoTraffic()

    const socket = latestSocket()
    openSocket(socket)
    h.send.mockClear()
    expect(() => socket.onmessage?.({ data: 'not-json{' })).not.toThrow()
    expect(h.send).toHaveBeenLastCalledWith('mihomoTraffic', emptyAcceleratedTraffic())

    socket.onmessage?.({ data: JSON.stringify({ up: 1, down: 2 }) })
    expect(h.send).toHaveBeenCalledWith('mihomoTraffic', emptyAcceleratedTraffic())
    stopMihomoTraffic()
  })

  it('expires stale traffic and clears its watchdog on stop', async () => {
    const { startMihomoTraffic, stopMihomoTraffic } = await loadApi()
    await startMihomoTraffic()
    const socket = latestSocket()
    openSocket(socket)
    socket.onmessage?.({
      data: JSON.stringify({
        accountingVersion: 1,
        accelerated: { up: 2, down: 3, upTotal: 2, downTotal: 3 }
      })
    })
    await vi.advanceTimersByTimeAsync(4999)
    expect(h.send).toHaveBeenLastCalledWith(
      'mihomoTraffic',
      expect.objectContaining({ status: 'available' })
    )
    await vi.advanceTimersByTimeAsync(1)
    expect(h.send).toHaveBeenLastCalledWith('mihomoTraffic', emptyAcceleratedTraffic())
    expect(socket.close).toHaveBeenCalledOnce()
    stopMihomoTraffic()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('forwards only accelerated counters and clears them on disconnect and stop', async () => {
    const { startMihomoTraffic, stopMihomoTraffic } = await loadApi()
    await startMihomoTraffic()
    const socket = latestSocket()
    openSocket(socket)
    const accelerated = { up: 2, down: 3, upTotal: 5, downTotal: 7 }
    socket.onmessage?.({
      data: JSON.stringify({ up: 100, down: 200, accountingVersion: 1, accelerated })
    })
    expect(h.send).toHaveBeenLastCalledWith('mihomoTraffic', {
      ...accelerated,
      status: 'available',
      source: 'policy-core-v1'
    })
    closeSocket(socket)
    expect(h.send).toHaveBeenLastCalledWith('mihomoTraffic', emptyAcceleratedTraffic())
    stopMihomoTraffic()
    expect(h.send).toHaveBeenLastCalledWith(
      'mihomoTraffic',
      emptyAcceleratedTraffic('disconnected')
    )
    socket.onmessage?.({ data: JSON.stringify({ accountingVersion: 1, accelerated }) })
    expect(h.send).toHaveBeenLastCalledWith(
      'mihomoTraffic',
      emptyAcceleratedTraffic('disconnected')
    )
  })

  it('invalidates the last rate immediately when a socket fails', async () => {
    const { startMihomoTraffic, stopMihomoTraffic } = await loadApi()
    await startMihomoTraffic()
    const socket = latestSocket()
    openSocket(socket)
    socket.onerror?.(new Error('disconnected'))
    expect(h.send).toHaveBeenLastCalledWith('mihomoTraffic', emptyAcceleratedTraffic())
    stopMihomoTraffic()
  })
})
