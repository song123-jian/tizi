import { createConnection } from 'node:net'
import { net } from 'electron'
import {
  getAppConfig,
  getControledMihomoConfig,
  patchAppConfig,
  patchControledMihomoConfig
} from '../config'
import { getLiveMihomoConfig } from '../core/mihomoApi'
import { hasCoreProcess } from '../core/manager'
import { checkMihomoCorePermissions } from '../core/permissions'
import { DEFAULT_MIHOMO_PORTS } from '../../shared/appConfig'
import { isWindowsSystemProxyApplied, triggerSysProxy, recoverWindowsProxy } from './sysproxy'
import { activeWindowsTun, startWindowsTun, stopWindowsTun, verifyWindowsTun } from './windows-tun'

const PROXY_PORT_PROBE_TIMEOUT_MS = 750

let changing = false

function normalizePort(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 65535
    ? value
    : 0
}

function resolveProxyHost(bindAddress: string | undefined): string {
  const host = bindAddress?.trim()
  if (!host || host === '*' || host === '0.0.0.0') return '127.0.0.1'
  if (host === '::' || host === '::0') return '::1'
  return host
}

export function isTcpPortListening(port: number, host = '127.0.0.1'): Promise<boolean> {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return Promise.resolve(false)
  return new Promise((resolve) => {
    const socket = createConnection({ host, port })
    let settled = false
    const finish = (listening: boolean): void => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(listening)
    }
    socket.setTimeout(PROXY_PORT_PROBE_TIMEOUT_MS)
    socket.once('connect', () => finish(true))
    socket.once('timeout', () => finish(false))
    socket.once('error', () => finish(false))
  })
}

export function resolveDashboardProxyPortState(
  configuredPort: number,
  runtimePort: number,
  listening: boolean
): DashboardProxyPortState {
  if (configuredPort <= 0) return 'disabled'
  if (runtimePort !== configuredPort) return 'conflict'
  return listening ? 'ready' : 'unavailable'
}

export function resolveDashboardCoreState(
  coreAvailable: boolean,
  proxyPortState: DashboardProxyPortState,
  starting: boolean
): DashboardCoreState {
  if (!coreAvailable) return starting ? 'starting' : 'unavailable'
  if (proxyPortState === 'conflict') return 'port-conflict'
  if (proxyPortState !== 'ready') return 'port-unavailable'
  return 'ready'
}

async function inspectConnection(
  app: IAppConfig,
  config: Partial<IMihomoConfig>
): Promise<DashboardConnection> {
  const live = await getLiveMihomoConfig().catch(() => undefined)
  const configuredPort = normalizePort(config['mixed-port'] ?? DEFAULT_MIHOMO_PORTS.mixed)
  const runtimePort = normalizePort(live?.['mixed-port'])
  const proxyPortState = live
    ? resolveDashboardProxyPortState(
        configuredPort,
        runtimePort,
        runtimePort === configuredPort &&
          (await isTcpPortListening(runtimePort, resolveProxyHost(config['bind-address'])))
      )
    : 'unavailable'
  const core = Boolean(live)
  const tun = live?.tun?.enable === true || activeWindowsTun()
  const coreState =
    core && tun ? 'ready' : resolveDashboardCoreState(core, proxyPortState, hasCoreProcess())
  const systemConfigured =
    app.sysProxy.enable === true &&
    (process.platform !== 'win32' ||
      isWindowsSystemProxyApplied(app.sysProxy, configuredPort || DEFAULT_MIHOMO_PORTS.mixed))
  const system = systemConfigured && proxyPortState === 'ready'
  return {
    online: net.isOnline(),
    core,
    coreState,
    proxyPort: configuredPort,
    proxyPortState,
    system,
    preferred: app.lastConnectionMethod,
    needsRepair: !!(
      (app.serviceTun && !tun) ||
      (app.sysProxy.enable && !system) ||
      (config.tun?.enable && !tun)
    ),
    tun
  }
}

export async function getDashboardConnection(): Promise<DashboardConnection> {
  const [app, config] = await Promise.all([getAppConfig(), getControledMihomoConfig()])
  return inspectConnection(app, config)
}

export async function setDashboardConnection(
  method: DashboardMethod,
  enable: boolean
): Promise<DashboardConnection> {
  if ((method !== 'system' && method !== 'tun') || typeof enable !== 'boolean') {
    throw new Error('Invalid connection action')
  }
  if (changing) throw new Error('Another connection action is running')
  changing = true
  try {
    const [app, config] = await Promise.all([getAppConfig(), getControledMihomoConfig()])
    const before = await inspectConnection(app, config)
    const system = enable && method === 'system'
    const tun = enable && method === 'tun'
    const wasService = activeWindowsTun()
    const wasNative = config.tun?.enable === true || (before.tun && !wasService)
    const viaService =
      tun && (wasService || (process.platform === 'win32' && !(await checkMihomoCorePermissions())))
    if (enable && !before.online) throw new Error('The device is offline')
    if (enable && !before.core)
      throw new Error(
        before.coreState === 'starting' ? 'The core is still starting' : 'The core is unavailable'
      )
    if (system || viaService) {
      if (before.proxyPortState === 'disabled')
        throw new Error('System proxy requires a mixed port')
      if (before.proxyPortState === 'conflict')
        throw new Error('Mihomo proxy port is already in use')
      if (before.proxyPortState !== 'ready') throw new Error('Mihomo proxy port is not listening')
    }
    if (tun && process.platform !== 'win32' && !(await checkMihomoCorePermissions()))
      throw new Error('TUN requires permission')
    const undo: Array<() => Promise<void>> = []
    const applySystem = async (value: boolean): Promise<void> => {
      if (value === before.system && (value || !app.sysProxy.enable)) return
      await triggerSysProxy(value, { force: true })
      undo.push(() => triggerSysProxy(before.system, { force: true }))
      if (
        value &&
        process.platform === 'win32' &&
        !isWindowsSystemProxyApplied(app.sysProxy, before.proxyPort)
      )
        throw new Error('Proxy apply failed')
    }
    const applyTun = async (): Promise<void> => {
      if (!tun && (wasService || app.serviceTun)) {
        if (wasService) undo.push(() => startWindowsTun(before.proxyPort, config.tun))
        await stopWindowsTun()
      }
      const native = tun && !viaService
      if (native !== wasNative || (native && !before.tun)) {
        undo.push(() =>
          patchControledMihomoConfig(
            { tun: { ...config.tun, enable: wasNative }, dns: config.dns },
            { skipHotPatch: !before.core }
          )
        )
        await patchControledMihomoConfig(
          native
            ? { tun: { ...config.tun, enable: true }, dns: { enable: true } }
            : { tun: { enable: false } },
          { skipHotPatch: !before.core }
        )
        if (before.core && ((await getLiveMihomoConfig()).tun?.enable === true) !== native)
          throw new Error('The core did not apply TUN')
      }
      if (viaService) {
        if (!wasService) {
          await startWindowsTun(before.proxyPort, config.tun)
          undo.push(stopWindowsTun)
        }
        if (!(await verifyWindowsTun())) throw new Error('TUN route unavailable')
      }
    }
    try {
      // Keep the previous route alive until its replacement has been checked.
      if (system) await applySystem(true)
      await applyTun()
      if (!system) await applySystem(false)
      await patchAppConfig({
        sysProxy: { ...app.sysProxy, enable: system },
        serviceTun: viaService,
        lastConnectionMethod: enable ? method : (app.lastConnectionMethod ?? method)
      })
      undo.push(() =>
        patchAppConfig({
          sysProxy: app.sysProxy,
          serviceTun: app.serviceTun ?? false,
          lastConnectionMethod: app.lastConnectionMethod
        })
      )
      const after = await getDashboardConnection()
      if (after.system !== system || after.tun !== tun || (enable && !after.core))
        throw new Error('Connection verification failed')
      return after
    } catch (error) {
      let restored = true
      for (const revert of undo.reverse()) {
        try {
          await revert()
        } catch {
          restored = false
        }
      }
      const actual = await getDashboardConnection().catch(() => undefined)
      if (!restored || actual?.system !== before.system || actual.tun !== before.tun)
        throw new Error('Connection failed and network settings could not be fully restored', {
          cause: error
        })
      throw error
    }
  } finally {
    changing = false
  }
}

// Migrate elevated portable sessions before the first unprivileged core starts.
export async function prepareWindowsConnection(isAdmin: boolean): Promise<void> {
  const [app, config] = await Promise.all([getAppConfig(), getControledMihomoConfig()])
  const native = !!config.tun?.enable
  const last = app.lastConnectionMethod ?? (native || app.serviceTun ? 'tun' : 'system')
  const selection = app.startupMethod && app.startupMethod !== 'last' ? app.startupMethod : last
  const connect = app.autoConnect ?? (native || !!app.serviceTun || app.sysProxy.enable)
  let system = connect && selection === 'system'
  try {
    // Clear a stale owned proxy first. Apply it again only once the new port is ready.
    if (!recoverWindowsProxy(false)) system = false
  } catch {
    system = false
  }
  const tun = connect && selection === 'tun'
  const service = tun && !isAdmin
  if (
    system !== app.sysProxy.enable ||
    service !== !!app.serviceTun ||
    (native && !app.lastConnectionMethod)
  ) {
    await patchAppConfig({
      sysProxy: { ...app.sysProxy, enable: system },
      serviceTun: service,
      lastConnectionMethod: selection
    })
  }
  if (native !== (tun && isAdmin)) {
    await patchControledMihomoConfig({ tun: { enable: tun && isAdmin } }, { skipHotPatch: true })
  }
}

export async function restoreWindowsConnection(): Promise<void> {
  if (process.platform !== 'win32' || changing) return
  const app = await getAppConfig()
  if (!app.sysProxy.enable) return reconcileServiceTun()
  const state = await getDashboardConnection()
  if (!state.core || state.proxyPortState !== 'ready' || changing) return
  if (!changing && (await getAppConfig()).sysProxy.enable)
    await triggerSysProxy(true, { automatic: true })
}

export async function reconcileServiceTun(): Promise<void> {
  if (process.platform !== 'win32' || changing) return
  const app = await getAppConfig()
  if (!app.serviceTun || app.sysProxy.enable) return
  if (activeWindowsTun() && (await verifyWindowsTun())) return
  await stopWindowsTun()
  if (!changing && (await getAppConfig()).serviceTun) await setDashboardConnection('tun', true)
}
