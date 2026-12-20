import { spawn } from 'child_process'
import { mkdirSync } from 'fs'
import { createConnection } from 'net'
import path from 'path'
import { app, BrowserWindow, screen } from 'electron'
import WebSocket from 'ws'
import type { ControllerEndpoint } from '../core/controller'
import {
  emptyAcceleratedTraffic,
  formatAcceleratedRate,
  normalizeAcceleratedTraffic
} from '../../shared/acceleratedTraffic'
import { serveRateBar } from './rateBarControl'

const directory = process.argv[process.argv.indexOf('--lucky-rate-bar') + 1]
if (!directory || !path.isAbsolute(directory))
  throw new Error('Missing isolated rate display directory')
mkdirSync(directory, { recursive: true })
app.setPath('userData', directory)
app.setPath('sessionData', directory)
app.setName('LuckyBoostRateDisplay')
const ownsLock = app.requestSingleInstanceLock()

let window: BrowserWindow | null = null
let socket: WebSocket | null = null
let retry: NodeJS.Timeout | undefined
let stale: NodeJS.Timeout | undefined
let endpoint: ControllerEndpoint | undefined
let quitting = false
let lastText = ''
let closeControl: (() => Promise<void>) | undefined

function render(rate = emptyAcceleratedTraffic()): void {
  const available = rate.status !== 'unavailable'
  const value = `加速 ↑ ${formatAcceleratedRate(rate.up, available)}  ↓ ${formatAcceleratedRate(rate.down, available)}`
  if (value === lastText || !window || window.isDestroyed()) return
  lastText = value
  void window.webContents
    .executeJavaScript(`document.getElementById('rate').textContent=${JSON.stringify(value)}`)
    .catch(() => {})
}

function clearSocket(): void {
  if (retry) clearTimeout(retry)
  if (stale) clearTimeout(stale)
  retry = undefined
  stale = undefined
  const old = socket
  socket = null
  old?.removeAllListeners()
  // A connecting WebSocket emits an error when terminated.
  old?.on('error', () => {})
  old?.terminate()
}

function connect(): void {
  clearSocket()
  if (!endpoint || quitting) return
  const current = endpoint
  const ws =
    current.type === 'tcp'
      ? new WebSocket(`ws://${current.host}:${current.port}/traffic`, {
          headers: current.secret ? { Authorization: `Bearer ${current.secret}` } : undefined
        })
      : new WebSocket('ws://localhost/traffic', {
          createConnection: (() =>
            createConnection({
              path: current.type === 'pipe' ? current.pipePath : current.socketPath
            })) as typeof createConnection
        })
  socket = ws
  const unavailable = (): void => {
    if (socket !== ws) return
    render()
  }
  ws.on('message', (data) => {
    if (socket !== ws) return
    try {
      render(normalizeAcceleratedTraffic(JSON.parse(data.toString())))
    } catch {
      render()
    }
    if (stale) clearTimeout(stale)
    stale = setTimeout(unavailable, 5000)
  })
  ws.on('error', unavailable)
  ws.on('close', () => {
    if (socket !== ws || quitting) return
    render()
    retry = setTimeout(connect, 1500)
  })
  stale = setTimeout(unavailable, 5000)
}

async function initialize(): Promise<void> {
  if (!ownsLock) {
    process.send?.({ type: 'existing' }, () => app.quit())
    if (!process.connected) app.quit()
    return
  }
  await app.whenReady()
  const area = screen.getPrimaryDisplay().workArea
  window = new BrowserWindow({
    width: 310,
    height: 36,
    x: Math.max(area.x, area.x + area.width - 322),
    y: Math.max(area.y, area.y + area.height - 48),
    show: false,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event, url) => {
    event.preventDefault()
    if (url === 'lucky-rate://close') app.quit()
    if (url === 'lucky-rate://open') {
      if (process.connected) process.send?.({ type: 'open' })
      else {
        const env = { ...process.env }
        delete env.ELECTRON_RUN_AS_NODE
        const child = spawn(process.execPath, app.isPackaged ? [] : [app.getAppPath()], {
          detached: true,
          stdio: 'ignore',
          env,
          windowsHide: true
        })
        child.on('error', () => {})
        child.unref()
      }
    }
  })
  const html =
    '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'"><title>好运加速速率</title><style>body{margin:0;background:#172235;color:#fff;font:12px system-ui;display:flex;align-items:center;height:36px;-webkit-app-region:drag}a{color:inherit;text-decoration:none;-webkit-app-region:no-drag;padding:8px}#rate{flex:1;text-align:center;white-space:nowrap;font-variant-numeric:tabular-nums}</style><a href="lucky-rate://open" aria-label="打开好运加速器">↗</a><span id="rate">加速 ↑ --  ↓ --</span><a href="lucky-rate://close" aria-label="关闭本次速率显示">×</a></html>'
  await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
  closeControl = await serveRateBar(directory, (command) => {
    if (command.type === 'stop') app.quit()
    else {
      endpoint = command.endpoint
      connect()
    }
  })
  window.showInactive()
  process.send?.({ type: 'ready' })
  if (endpoint) connect()
}

process.on('message', (message: { type?: string }) => {
  if (message.type === 'stop') app.quit()
})
app.on('before-quit', (event) => {
  if (quitting) return
  event.preventDefault()
  quitting = true
  clearSocket()
  void Promise.resolve(closeControl?.()).finally(() => app.quit())
})
app.on('window-all-closed', () => app.quit())
void initialize().catch(() => app.exit(1))
