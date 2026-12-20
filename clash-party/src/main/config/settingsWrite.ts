import { AsyncLocalStorage } from 'node:async_hooks'
import { WriteQueue } from '../utils/safeFile'

const queue = new WriteQueue()
const context = new AsyncLocalStorage<{ active: boolean }>()
let recoveryFailure: unknown

export function blockSettingsWrites(error: unknown): void {
  recoveryFailure = error
}

// Detached work must enter the queue independently, even when scheduled by a save.
export function outsideSettingsWrite<T>(operation: () => T): T {
  return context.exit(operation)
}

// App and controlled settings share an ordering boundary. Nested core recovery
// may save DNS preferences, so its awaited writes join the current operation.
export function runSettingsWrite<T>(operation: () => Promise<T>): Promise<T> {
  if (recoveryFailure) return Promise.reject(recoveryFailure)
  if (context.getStore()?.active) return operation()
  return queue.run(async () => {
    if (recoveryFailure) throw recoveryFailure
    const lease = { active: true }
    try {
      return await context.run(lease, operation)
    } finally {
      lease.active = false
    }
  })
}
