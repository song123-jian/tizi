import { ChildProcess, execFile, spawn } from 'child_process'
import path from 'path'
import { promisify } from 'util'
import { rm } from 'fs/promises'
import { app } from 'electron'
import { dataDir, resourcesFilesDir } from '../utils/dirs'
import { getAppConfig } from '../config'
import { showMainWindow } from '../window'
import { requestRateBar } from './rateBarControl'

const execFilePromise = promisify(execFile)
let child: ChildProcess | undefined
let monitorTask: Promise<void> = Promise.resolve()
let leaveRunning = false
let legacyScanComplete = false
const rateDirectory = (): string => path.join(dataDir(), 'rate-display')

function enqueue(job: () => Promise<void>): Promise<void> {
  const task = monitorTask.then(job)
  monitorTask = task.catch(() => {})
  return task
}

// The saved PID is optional. Match only the bundled executable and keep a
// Windows process handle open across the identity check and stop.
const retireBundledMonitorScript = [
  '$ErrorActionPreference = "Stop"',
  '$expected = $env:LUCKYBOOST_LEGACY_MONITOR',
  'foreach ($monitor in (Get-Process -Name TrafficMonitor -ErrorAction SilentlyContinue)) {',
  '  try {',
  '    try {',
  '      $null = $monitor.Handle',
  '      $image = $monitor.MainModule.FileName',
  '    } catch { continue }',
  '    if (-not [string]::Equals($image, $expected, [StringComparison]::OrdinalIgnoreCase)) { continue }',
  '    if (-not $monitor.HasExited) { $monitor.Kill() }',
  '    if (-not $monitor.WaitForExit(1500)) { throw "Bundled monitor did not exit" }',
  '  } finally { $monitor.Dispose() }',
  '}'
].join('\n')

async function retireLegacyMonitor(): Promise<void> {
  if (legacyScanComplete) return
  const expected = path.win32.resolve(resourcesFilesDir(), 'TrafficMonitor', 'TrafficMonitor.exe')
  try {
    await execFilePromise(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', retireBundledMonitorScript],
      {
        env: { ...process.env, LUCKYBOOST_LEGACY_MONITOR: expected },
        windowsHide: true,
        timeout: 4000
      }
    )
    await rm(path.join(dataDir(), 'monitor.pid'), { force: true })
    legacyScanComplete = true
  } catch {
    // Keep the rate display usable and retry migration on the next request.
  }
}

async function stopChild(): Promise<void> {
  const current = child
  child = undefined
  await requestRateBar(rateDirectory(), { type: 'stop' })
  if (!current || current.exitCode !== null || current.signalCode !== null) return
  await new Promise<void>((resolve) => {
    const finish = (): void => {
      clearTimeout(timer)
      current.removeListener('exit', finish)
      resolve()
    }
    const timer = setTimeout(() => {
      current.kill()
      finish()
    }, 3000)
    current.once('exit', finish)
  })
}

export function startMonitor(detached = false): Promise<void> {
  return enqueue(async () => {
    if (process.platform !== 'win32') return
    await retireLegacyMonitor()
    const { showTraffic = false } = await getAppConfig()
    leaveRunning = detached && showTraffic
    if (!showTraffic) {
      await stopChild()
      return
    }
    const { getMihomoControllerEndpoint } = await import('../core/manager')
    const command = { type: 'configure' as const, endpoint: getMihomoControllerEndpoint() }
    if (await requestRateBar(rateDirectory(), command)) {
      if (detached && child) {
        if (child.connected) child.disconnect()
        child.unref()
        child = undefined
      }
      return
    }
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    const args = [
      ...(app.isPackaged ? [] : [app.getAppPath()]),
      '--lucky-rate-bar',
      rateDirectory()
    ]
    const created = spawn(process.execPath, args, {
      env,
      detached: true,
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      windowsHide: true
    })
    child = created
    created.on('error', () => {
      if (child === created) child = undefined
    })
    created.once('exit', () => {
      if (child === created) child = undefined
    })
    try {
      await new Promise<void>((resolve, reject) => {
        const clean = (): void => {
          clearTimeout(timer)
          created.removeListener('error', failed)
          created.removeListener('exit', exited)
          created.removeListener('message', ready)
        }
        const failed = (error: Error): void => {
          clean()
          reject(error)
        }
        const exited = (): void => failed(new Error('Rate display exited before readiness'))
        const ready = (message: { type?: string }): void => {
          if (message.type !== 'ready' && message.type !== 'existing') return
          clean()
          resolve()
        }
        const timer = setTimeout(
          () => failed(new Error('Rate display did not become ready')),
          10000
        )
        created.once('error', failed)
        created.once('exit', exited)
        created.on('message', ready)
      })
      const deadline = Date.now() + 3000
      while (!(await requestRateBar(rateDirectory(), command))) {
        if (Date.now() >= deadline) throw new Error('Rate display control did not become ready')
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      created.on('message', (message: { type?: string }) => {
        if (message.type === 'open') showMainWindow()
      })
      if (detached) {
        if (created.connected) created.disconnect()
        created.unref()
        if (child === created) child = undefined
      }
    } catch (error) {
      if (created.exitCode === null && created.signalCode === null) created.kill()
      if (child === created) child = undefined
      throw error
    }
  })
}

export function stopMonitor(): Promise<void> {
  return enqueue(async () => {
    if (!leaveRunning) await stopChild()
  })
}
