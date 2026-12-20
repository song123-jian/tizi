import { afterEach, expect, it, vi } from 'vitest'

const { expose, invoke } = vi.hoisted(() => ({ expose: vi.fn(), invoke: vi.fn() }))
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld: expose },
  ipcRenderer: { invoke },
  webUtils: {}
}))
const isolated = Object.getOwnPropertyDescriptor(process, 'contextIsolated')
afterEach(() => {
  if (isolated) Object.defineProperty(process, 'contextIsolated', isolated)
  else Object.defineProperty(process, 'contextIsolated', { configurable: true, value: undefined })
  vi.unstubAllGlobals()
})

it('allows the Linux application lookup through the renderer and preload bridge', async () => {
  Object.defineProperty(process, 'contextIsolated', { configurable: true, value: true })
  await import('./index')
  const api = expose.mock.calls.find(([name]) => name === 'electron')?.[1]
  vi.stubGlobal('window', { electron: api })
  const info = { name: 'Browser', icon: 'data:image/png;base64,aWNvbg==' }
  invoke.mockResolvedValue(info)
  const { getAppInfo } = await import('../renderer/src/utils/ipc')
  const metadata = { processPath: '/opt/browser' } as IMihomoConnectionDetail['metadata']
  await expect(getAppInfo(metadata)).resolves.toEqual(info)
  expect(invoke).toHaveBeenCalledWith('getAppInfo', metadata)

  invoke.mockResolvedValue({
    online: true,
    core: true,
    coreState: 'ready',
    proxyPort: 7890,
    proxyPortState: 'ready',
    system: false,
    tun: false
  })
  const { getDashboardConnection, setDashboardConnection } =
    await import('../renderer/src/utils/ipc')
  await expect(getDashboardConnection()).resolves.toMatchObject({ core: true })
  await expect(setDashboardConnection('system', true)).resolves.toMatchObject({ core: true })
  expect(invoke).toHaveBeenCalledWith('getDashboardConnection')
  expect(invoke).toHaveBeenCalledWith('setDashboardConnection', 'system', true)

  const { saveDnsSettings } = await import('../renderer/src/utils/ipc')
  const dnsSettings = {
    dns: { enable: true },
    hosts: {},
    nameserverPolicy: {},
    useNameserverPolicy: false
  }
  invoke.mockResolvedValue(undefined)
  await saveDnsSettings(dnsSettings)
  expect(invoke).toHaveBeenCalledWith('saveDnsSettings', dnsSettings)
  invoke.mockResolvedValue({ invokeError: 'DNS save failed' })
  await expect(saveDnsSettings(dnsSettings)).rejects.toBe('DNS save failed')
  const { saveSysProxySettings } = await import('../renderer/src/utils/ipc')
  const proxySettings = { enable: false, mode: 'manual' as const }
  invoke.mockResolvedValue(undefined)
  await saveSysProxySettings(proxySettings)
  expect(invoke).toHaveBeenCalledWith('saveSysProxySettings', proxySettings)
})
