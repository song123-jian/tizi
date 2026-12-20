import { execFile } from 'node:child_process'
import { createConnection, type Socket } from 'node:net'
import { createInterface } from 'node:readline'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { networkInterfaces } from 'node:os'
import { mihomoCoreDir } from '../utils/dirs'
import { getLiveMihomoConfig, patchMihomoConfig } from '../core/mihomoApi'

const pipe = String.raw`\\.\pipe\LuckyBoost.Network.v1`
const exec = promisify(execFile)
let preparing = false
let lease:
  | {
      socket: Socket
      original: string
      bound: string
      port: number
      request: (message: string) => Promise<string>
    }
  | undefined

function openChannel() {
  const socket = createConnection(pipe)
  const lines = createInterface({ input: socket, crlfDelay: Infinity })
  lines.on('error', () => socket.destroy())
  socket.on('error', () => socket.destroy())
  let queue = Promise.resolve()
  function send(message: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(fail, message.startsWith('START') ? 9000 : 5000)
      function clear(): void {
        clearTimeout(timer)
        lines.off('line', finish)
        socket.off('close', fail)
      }
      function finish(line: string): void {
        clear()
        resolve(line)
      }
      function fail(): void {
        clear()
        socket.destroy()
        reject(new Error('Network service unavailable'))
      }
      if (socket.destroyed) return fail()
      lines.once('line', finish)
      socket.once('close', fail)
      socket.write(message + '\n')
    })
  }
  function request(message: string): Promise<string> {
    const response = queue.then(() => send(message))
    queue = response.then(
      () => undefined,
      () => undefined
    )
    return response
  }
  return { socket, request }
}

export function activeWindowsTun(): boolean {
  return Boolean(lease && !lease.socket.destroyed && networkInterfaces().LuckyBoost?.length)
}

export async function windowsServiceReady(): Promise<boolean> {
  if (process.platform !== 'win32') return false
  if (lease || preparing) return true
  const channel = openChannel()
  try {
    return (await channel.request('STATUS')) === 'READY'
  } catch {
    return false
  } finally {
    channel.socket.destroy()
  }
}

export async function manageWindowsNetworkService(
  action: 'install' | 'uninstall'
): Promise<boolean> {
  if (process.platform !== 'win32' || !['install', 'uninstall'].includes(action))
    throw new Error('Invalid service action')
  if (preparing || lease) throw new Error('请先断开 TUN')
  preparing = true
  try {
    await exec(join(mihomoCoreDir(), 'LuckyNetwork.exe'), [action], { windowsHide: true })
  } catch (error) {
    if ((error as { code?: number }).code === 1223) throw new Error('已取消授权，保留原连接')
    throw new Error('网络服务操作失败，请检查管理员权限和内核版本')
  } finally {
    preparing = false
  }
  for (let n = 0; n < 12; n++) {
    await new Promise((resolve) => setTimeout(resolve, 150))
    const ready = await windowsServiceReady()
    if (ready === (action === 'install')) return ready
  }
  throw new Error('网络服务状态未就绪，请在连接与网络中修复')
}

async function restoreBinding(bound: string, original: string): Promise<void> {
  const live = await getLiveMihomoConfig()
  if (live['interface-name'] === bound) await patchMihomoConfig({ 'interface-name': original })
}

export async function startWindowsTun(port: number, tun: IMihomoTunConfig = {}): Promise<void> {
  if (lease?.port === port && activeWindowsTun()) return
  if (lease || preparing) throw new Error('Network service is busy')
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw new Error('Proxy port is not listening')
  const stack = tun.stack ?? 'mixed'
  const mtu = tun.mtu ?? 1500
  if (
    !['system', 'mixed', 'gvisor'].includes(stack) ||
    !Number.isInteger(mtu) ||
    mtu < 1280 ||
    mtu > 9000
  )
    throw new Error('Unsupported TUN settings')
  preparing = true
  const channel = openChannel()
  let bound = ''
  let original = ''
  try {
    const reply = await channel.request('OPEN').catch(() => {
      throw new Error('TUN requires permission')
    })
    if (!reply.startsWith('BIND ')) throw new Error('Network service unavailable')
    const physical = Buffer.from(reply.slice(5), 'base64').toString('utf8')
    if (!Object.hasOwn(networkInterfaces(), physical) || physical === 'LuckyBoost')
      throw new Error('Invalid outbound interface')
    const live = await getLiveMihomoConfig()
    original = live['interface-name'] ?? ''
    bound = original || physical
    if (!Object.hasOwn(networkInterfaces(), bound) || bound === 'LuckyBoost')
      throw new Error('Invalid outbound interface')
    if (!original) {
      await patchMihomoConfig({ 'interface-name': bound })
      if ((await getLiveMihomoConfig())['interface-name'] !== bound)
        throw new Error('Outbound interface not applied')
    }
    const result = await channel.request(
      ['START', port, stack, mtu, tun['strict-route'] ? 1 : 0].join(' ')
    )
    if (result !== 'ACTIVE' || !networkInterfaces().LuckyBoost?.length)
      throw new Error('TUN route unavailable')
    lease = { ...channel, bound, original, port }
    channel.socket.once('close', () => {
      if (lease?.socket !== channel.socket) return
      lease = undefined
      void restoreBinding(bound, original).catch(() => undefined)
    })
  } catch (error) {
    channel.socket.destroy()
    if (bound && bound !== original) await restoreBinding(bound, original)
    throw error
  } finally {
    preparing = false
  }
}

export async function stopWindowsTun(restoreInterface = true): Promise<void> {
  const previous = lease
  if (!previous) return
  lease = undefined
  try {
    if ((await previous.request('STOP')) !== 'STOPPED') throw new Error('TUN release failed')
  } finally {
    previous.socket.destroy()
    if (restoreInterface && previous.original !== previous.bound)
      await restoreBinding(previous.bound, previous.original)
  }
}

export async function verifyWindowsTun(): Promise<boolean> {
  if (!lease) return false
  const current = lease
  if (
    !networkInterfaces()[current.bound] ||
    !(await current.request('CHECK').then(
      (line) => line === 'ACTIVE',
      () => false
    ))
  )
    return false
  const live = await getLiveMihomoConfig()
  if (live['mixed-port'] !== current.port) return false
  if (live['interface-name'] !== current.bound) {
    await patchMihomoConfig({ 'interface-name': current.bound })
    if ((await getLiveMihomoConfig())['interface-name'] !== current.bound) return false
  }
  return lease === current && activeWindowsTun()
}
