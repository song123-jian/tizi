import { randomUUID } from 'crypto'
import { readFile, writeFile, rename, rm } from 'fs/promises'
import { createConnection, createServer, type Server } from 'net'
import path from 'path'
import type { ControllerEndpoint } from '../core/controller'

interface RateBarManifest {
  version: 1
  port: number
  token: string
}

export type RateBarCommand = { type: 'configure'; endpoint: ControllerEndpoint } | { type: 'stop' }
const manifestPath = (directory: string): string => path.join(directory, 'control.json')
const MAX_MESSAGE = 8192

function isEndpoint(value: unknown): value is ControllerEndpoint {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  if (v.type === 'tcp')
    return (
      v.host === '127.0.0.1' &&
      Number.isInteger(v.port) &&
      Number(v.port) > 0 &&
      Number(v.port) <= 65535 &&
      (v.secret === undefined || typeof v.secret === 'string')
    )
  if (v.type === 'pipe')
    return typeof v.pipePath === 'string' && v.pipePath.startsWith('\\\\.\\pipe\\')
  return v.type === 'unix' && typeof v.socketPath === 'string' && path.isAbsolute(v.socketPath)
}

function isCommand(value: unknown): value is RateBarCommand {
  if (!value || typeof value !== 'object') return false
  const v = value as Record<string, unknown>
  return v.type === 'stop' || (v.type === 'configure' && isEndpoint(v.endpoint))
}

/** The manifest contains only a random local-control token, never controller credentials. */
export async function requestRateBar(
  directory: string,
  command: RateBarCommand,
  timeoutMs = 2000
): Promise<boolean> {
  let manifest: RateBarManifest
  try {
    manifest = JSON.parse(await readFile(manifestPath(directory), 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw new Error('Cannot read rate display control state', { cause: error })
  }
  if (
    manifest.version !== 1 ||
    !Number.isInteger(manifest.port) ||
    manifest.port < 1 ||
    manifest.port > 65535 ||
    typeof manifest.token !== 'string' ||
    !/^[0-9a-f-]{36}$/.test(manifest.token)
  )
    throw new Error('Invalid rate display control state')

  return await new Promise<boolean>((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port: manifest.port })
    let buffer = ''
    let settled = false
    const finish = (value: boolean, error?: Error): void => {
      if (settled) return
      settled = true
      socket.destroy()
      if (error) reject(error)
      else resolve(value)
    }
    socket.setTimeout(timeoutMs, () => finish(false, new Error('Rate display control timed out')))
    socket.on('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ECONNREFUSED' || error.code === 'ENOENT') finish(false)
      else finish(false, error)
    })
    socket.on('close', () => finish(false))
    socket.on('connect', () =>
      socket.write(JSON.stringify({ token: manifest.token, command }) + '\n')
    )
    socket.on('data', (chunk) => {
      buffer += chunk.toString()
      if (Buffer.byteLength(buffer) > MAX_MESSAGE) {
        finish(false, new Error('Invalid rate display response'))
        return
      }
      if (!buffer.includes('\n')) return
      try {
        if (JSON.parse(buffer.split('\n')[0]).ok !== true)
          throw new Error('Rate display rejected control request')
        finish(true)
      } catch (error) {
        finish(false, error as Error)
      }
    })
  })
}

export async function serveRateBar(
  directory: string,
  onCommand: (command: RateBarCommand) => void
): Promise<() => Promise<void>> {
  const manifest: RateBarManifest = { version: 1, port: 0, token: randomUUID() }
  const sockets = new Set<import('net').Socket>()
  const server: Server = createServer((socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
    socket.on('error', () => {})
    socket.setTimeout(2000, () => socket.destroy())
    let buffer = ''
    let handled = false
    socket.on('data', (chunk) => {
      if (handled) return
      buffer += chunk.toString()
      if (Buffer.byteLength(buffer) > MAX_MESSAGE) {
        socket.destroy()
        return
      }
      if (!buffer.includes('\n')) return
      handled = true
      try {
        const request = JSON.parse(buffer.split('\n')[0])
        if (request.token !== manifest.token || !isCommand(request.command)) {
          socket.end('{"ok":false}\n')
          return
        }
        if (request.command.type === 'stop') {
          // Flush the acknowledgment before stop can close the worker process.
          socket.end('{"ok":true}\n', () => onCommand(request.command))
        } else {
          onCommand(request.command)
          socket.end('{"ok":true}\n')
        }
      } catch {
        socket.end('{"ok":false}\n')
      }
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject)
      resolve()
    })
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing rate display address')
  manifest.port = address.port
  const temporary = manifestPath(directory) + '.' + manifest.token + '.tmp'
  try {
    await writeFile(temporary, JSON.stringify(manifest), {
      encoding: 'utf8',
      mode: 0o600,
      flag: 'wx'
    })
    await rename(temporary, manifestPath(directory))
  } catch (error) {
    server.close()
    await rm(temporary, { force: true })
    throw error
  }
  return async () => {
    for (const socket of sockets) socket.destroy()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    try {
      const current = JSON.parse(await readFile(manifestPath(directory), 'utf8'))
      if (current.token === manifest.token) await rm(manifestPath(directory), { force: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }
}
