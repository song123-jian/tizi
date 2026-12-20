import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { appConfigPath, controledMihomoConfigPath, dataDir } from '../utils/dirs'
import { atomicWriteFile } from '../utils/safeFile'
import { createLogger } from '../utils/logger'
import { blockSettingsWrites, runSettingsWrite } from './settingsWrite'

interface SettingsJournal {
  version: 1
  state: 'prepared' | 'committed'
  app: string
  controlled: string
}

const logger = createLogger('SettingsJournal')
const journalPath = (): string => join(dataDir(), 'settings-transaction.json')

async function readJournal(): Promise<SettingsJournal | undefined> {
  let contents: string
  try {
    contents = await readFile(journalPath(), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  const value = JSON.parse(contents) as Partial<SettingsJournal> | null
  if (
    !value ||
    value.version !== 1 ||
    !['prepared', 'committed'].includes(value.state ?? '') ||
    typeof value.app !== 'string' ||
    typeof value.controlled !== 'string'
  )
    throw new Error('Settings recovery record is invalid, original files were preserved')
  return value as SettingsJournal
}

async function restoreFiles(journal: SettingsJournal): Promise<void> {
  const errors: unknown[] = []
  for (const [path, contents] of [
    [appConfigPath(), journal.app],
    [controledMihomoConfigPath(), journal.controlled]
  ]) {
    try {
      await atomicWriteFile(path, contents, { mode: 0o600 })
    } catch (error) {
      errors.push(error)
    }
  }
  if (errors.length) throw new AggregateError(errors, 'Settings files could not be restored')
}

// Called before defaults, migrations, configuration reads or core startup.
export async function recoverSettingsJournal(): Promise<void> {
  const journal = await readJournal()
  if (!journal) return
  if (journal.state === 'prepared') await restoreFiles(journal)
  await rm(journalPath(), { force: true })
}

export async function durableSettingsWrite(
  apply: () => Promise<void>,
  rollbackRuntime: () => Promise<void>
): Promise<void> {
  await runSettingsWrite(async () => {
    // A previous incomplete operation requires startup recovery before new writes.
    if (await readJournal())
      throw new Error('Settings recovery is pending, restart the application')
    const journal: SettingsJournal = {
      version: 1,
      state: 'prepared',
      app: await readFile(appConfigPath(), 'utf8'),
      controlled: await readFile(controledMihomoConfigPath(), 'utf8')
    }
    await atomicWriteFile(journalPath(), JSON.stringify(journal), { mode: 0o600 })
    try {
      await apply()
      await atomicWriteFile(journalPath(), JSON.stringify({ ...journal, state: 'committed' }), {
        mode: 0o600
      })
    } catch (error) {
      const errors: unknown[] = [error]
      try {
        await restoreFiles(journal)
      } catch (rollbackError) {
        errors.push(rollbackError)
      }
      try {
        await rollbackRuntime()
      } catch (rollbackError) {
        errors.push(rollbackError)
      }
      if (errors.length > 1) {
        const failure = new AggregateError(
          errors,
          'Settings save failed, restart is required for recovery'
        )
        blockSettingsWrites(failure)
        throw failure
      }
      try {
        await rm(journalPath(), { force: true })
      } catch (cleanupError) {
        const failure = new AggregateError(
          [error, cleanupError],
          'Settings recovery cleanup failed, restart is required'
        )
        blockSettingsWrites(failure)
        throw failure
      }
      throw error
    }
    // The committed marker makes cleanup safe to retry on the next startup.
    await rm(journalPath(), { force: true }).catch((error) =>
      logger.warn('Committed settings recovery record cleanup is pending', error)
    )
  })
}
