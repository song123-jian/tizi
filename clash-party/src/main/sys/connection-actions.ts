import { ipcMain, Notification } from 'electron'
import { mainWindow } from '../window'
import { floatingWindow } from '../resolve/floatingWindow'
import { getDashboardConnection, setDashboardConnection } from './dashboard-connection'

export let connectionPhase: 'pending' | 'error' | 'idle' = 'idle'
let task: Promise<DashboardConnection> | undefined
let destination: string | undefined

async function refresh(): Promise<void> {
  for (const window of [mainWindow, floatingWindow]) {
    if (!window || window.isDestroyed()) continue
    window.webContents.send('appConfigUpdated')
    window.webContents.send('controledMihomoConfigUpdated')
  }
  ipcMain.emit('updateTrayMenu')
  await import('../resolve/tray')
    .then(({ updateTrayIcon }) => updateTrayIcon())
    .catch(() => undefined)
}

export function changeConnection(
  method: DashboardMethod,
  enable: boolean
): Promise<DashboardConnection> {
  const key = method + String(enable)
  if (task)
    return key === destination
      ? task
      : Promise.reject(new Error('Another connection action is running'))
  destination = key
  connectionPhase = 'pending'
  void import('../resolve/tray')
    .then(({ updateTrayIcon }) => updateTrayIcon())
    .catch(() => undefined)
  task = setDashboardConnection(method, enable)
    .then(
      (result) => {
        connectionPhase = 'idle'
        return result
      },
      (error) => {
        connectionPhase = 'error'
        throw error
      }
    )
    .finally(() => {
      task = undefined
      destination = undefined
      void refresh()
    })
  return task
}

export async function toggleFromMenu(method?: DashboardMethod, shortcut = false): Promise<void> {
  try {
    const state = await getDashboardConnection()
    const target = method ?? (state.tun ? 'tun' : (state.preferred ?? 'system'))
    const enabled = method ? !(shortcut && state[method]) : !(state.system || state.tun)
    await changeConnection(target, enabled)
  } catch (error) {
    new Notification({
      title: '好运加速器',
      body: String(error).includes('requires permission')
        ? '请在设置的连接与网络中安装网络服务。'
        : '切换失败，请在首页检查连接状态。'
    }).show()
  }
}
