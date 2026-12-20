import { createServer, type Server } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  setDashboardConnection,
  prepareWindowsConnection,
  isTcpPortListening,
  resolveDashboardCoreState,
  resolveDashboardProxyPortState
} from './dashboard-connection'

vi.mock('./windows-tun', () => ({
  activeWindowsTun: () => false,
  stopWindowsTun: vi.fn(),
  startWindowsTun: vi.fn(),
  verifyWindowsTun: vi.fn()
}))
vi.mock('electron', () => ({ net: { isOnline: () => true } }))
vi.mock('../config', () => ({
  getAppConfig: vi.fn(),
  getControledMihomoConfig: vi.fn(),
  patchAppConfig: vi.fn(),
  patchControledMihomoConfig: vi.fn()
}))
vi.mock('../core/mihomoApi', () => ({ getLiveMihomoConfig: vi.fn() }))
vi.mock('../core/manager', () => ({ hasCoreProcess: vi.fn(() => false) }))
vi.mock('../core/permissions', () => ({ checkMihomoCorePermissions: vi.fn() }))
vi.mock('./sysproxy', () => ({
  recoverWindowsProxy: vi.fn(() => true),
  isWindowsSystemProxyApplied: vi.fn(() => false),
  triggerSysProxy: vi.fn()
}))
let server: Server | undefined

afterEach(async () => {
  if (!server) return
  await new Promise<void>((resolve) => server?.close(() => resolve()))
  server = undefined
})

describe('dashboard proxy readiness', () => {
  it('distinguishes a configured port conflict from a listening port', () => {
    expect(resolveDashboardProxyPortState(7890, 0, false)).toBe('conflict')
    expect(resolveDashboardProxyPortState(7890, 7890, true)).toBe('ready')
    expect(resolveDashboardProxyPortState(7890, 7890, false)).toBe('unavailable')
    expect(resolveDashboardProxyPortState(0, 0, false)).toBe('disabled')
  })

  it('maps core and proxy state to a user-visible startup state', () => {
    expect(resolveDashboardCoreState(false, 'unavailable', true)).toBe('starting')
    expect(resolveDashboardCoreState(true, 'conflict', false)).toBe('port-conflict')
    expect(resolveDashboardCoreState(true, 'unavailable', false)).toBe('port-unavailable')
    expect(resolveDashboardCoreState(true, 'ready', false)).toBe('ready')
  })

  it('probes the actual local proxy port', async () => {
    server = createServer()
    await new Promise<void>((resolve, reject) => {
      server?.once('error', reject)
      server?.listen(0, '127.0.0.1', () => resolve())
    })
    const address = server.address()
    if (!address || typeof address === 'string')
      throw new Error('Test server did not bind a TCP port')
    await expect(isTcpPortListening(address.port)).resolves.toBe(true)
    await expect(isTcpPortListening(address.port + 1)).resolves.toBe(false)
  })
})

describe('switching an existing connection', () => {
  async function fixture() {
    const config = await import('../config')
    const api = await import('../core/mihomoApi')
    const permissions = await import('../core/permissions')
    const proxy = await import('./sysproxy')
    const localServer = createServer((socket) => socket.end())
    server = localServer
    await new Promise<void>((resolve) => localServer.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test port')
    let system = false
    let app = { sysProxy: { enable: false } } as IAppConfig
    let runtime = { tun: { enable: true }, 'mixed-port': address.port } as IMihomoConfig
    const events: string[] = []
    vi.mocked(config.getAppConfig).mockImplementation(async () => app)
    vi.mocked(config.patchAppConfig).mockImplementation(async (patch) => {
      app = { ...app, ...patch }
    })
    vi.mocked(config.getControledMihomoConfig).mockImplementation(async () => runtime)
    vi.mocked(config.patchControledMihomoConfig).mockImplementation(async (patch) => {
      events.push('tun:' + patch.tun?.enable)
      runtime = { ...runtime, ...patch }
    })
    vi.mocked(permissions.checkMihomoCorePermissions).mockResolvedValue(true)
    vi.mocked(api.getLiveMihomoConfig).mockImplementation(async () => runtime)
    vi.mocked(proxy.isWindowsSystemProxyApplied).mockImplementation(() => system)
    vi.mocked(proxy.triggerSysProxy).mockImplementation(async (enabled) => {
      events.push('system:' + enabled)
      system = enabled
    })
    return { events, config, proxy }
  }
  it('prepares the next route before releasing the old one, across 100 changes', async () => {
    const { events } = await fixture()
    for (let n = 0; n < 100; n++) {
      const system = n % 2 === 0
      const result = await setDashboardConnection(system ? 'system' : 'tun', true)
      expect(result).toMatchObject({ system, tun: !system })
      expect(events.splice(0)).toEqual(
        system ? ['system:true', 'tun:false'] : ['tun:true', 'system:false']
      )
    }
  })
  it('migrates an elevated TUN session before starting a regular core', async () => {
    const { config } = await fixture()
    await prepareWindowsConnection(false)
    expect(await config.getAppConfig()).toMatchObject({
      serviceTun: true,
      lastConnectionMethod: 'tun',
      sysProxy: { enable: false }
    })
    expect((await config.getControledMihomoConfig()).tun?.enable).toBe(false)
  })
  it('respects an explicit disconnected startup despite a saved TUN session', async () => {
    const { config } = await fixture()
    await config.patchAppConfig({ autoConnect: false })
    await prepareWindowsConnection(false)
    expect((await config.getAppConfig()).serviceTun).toBeFalsy()
    expect((await config.getControledMihomoConfig()).tun?.enable).toBe(false)
  })
  it('keeps TUN when applying the Windows proxy fails', async () => {
    const { proxy, events } = await fixture()
    vi.mocked(proxy.triggerSysProxy).mockRejectedValueOnce(new Error('blocked'))
    await expect(setDashboardConnection('system', true)).rejects.toThrow('blocked')
    expect(events).toEqual([])
  })
  it('rolls back a failed TUN release and rejects concurrent writes', async () => {
    const { config, events } = await fixture()
    vi.mocked(config.patchControledMihomoConfig).mockRejectedValueOnce(new Error('denied'))
    const first = setDashboardConnection('system', true)
    await expect(setDashboardConnection('system', true)).rejects.toThrow('running')
    await expect(first).rejects.toThrow('denied')
    expect(events).toEqual(['system:true', 'tun:true', 'system:false'])
  })
})
