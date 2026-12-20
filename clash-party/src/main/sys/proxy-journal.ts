import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import { safeStorage } from 'electron'
import type { getAutoProxy, getSystemProxy } from 'sysproxy-rs'
import { dataDir } from '../utils/dirs'

export type WindowsProxy = {
  manual: ReturnType<typeof getSystemProxy>
  auto: ReturnType<typeof getAutoProxy>
}
interface Journal {
  before?: WindowsProxy
  applied: WindowsProxy
}

function location(): string {
  return join(dataDir(), 'windows-proxy.v1.bin')
}

export function saveProxyJournal(record: Journal): void {
  const file = location()
  const bytes = safeStorage.encryptString(JSON.stringify(record))
  writeFileSync(file + '.new', bytes, { flush: true })
  renameSync(file + '.new', file)
}

export function readProxyJournal(): Journal | undefined {
  const file = location()
  if (!existsSync(file)) return
  const record = JSON.parse(safeStorage.decryptString(readFileSync(file))) as Journal
  if (
    !record.applied?.manual ||
    !record.applied?.auto ||
    (record.before && (!record.before.manual || !record.before.auto))
  )
    throw new Error('Invalid proxy snapshot')
  return record
}

export function clearProxyJournal(): void {
  if (existsSync(location())) unlinkSync(location())
}
