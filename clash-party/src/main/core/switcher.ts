import { existsSync } from 'fs'
import { getAppConfig, patchAppConfig } from '../config'
import { mihomoCorePath } from '../utils/dirs'
import {
  chooseFasterCore,
  CORE_SPEEDTEST_ROUNDS,
  median,
  type CoreDelayPair,
  type CoreSpeedtestResult
} from '../../shared/dualCore'
import { restartCore } from './manager'
import { mihomoProxyDelayAt } from './mihomoApi'
import { ALLOWED_CORES, isValidCoreName } from './permissions'
import { assertCoreAvailable, inspectCore } from './integrity'

let switchTail: Promise<unknown> = Promise.resolve()

function enqueue<T>(operation: () => Promise<T>): Promise<T> {
  const result = switchTail.then(operation, operation)
  switchTail = result.catch(() => {})
  return result
}

// Keep the requested selection and the ready process in one transaction.
// A failed attempt restores the previous selection before restarting it.
export function switchCore(core: IAppConfig['core']): Promise<void> {
  return enqueue(() => switchCoreUnlocked(core))
}

async function switchCoreUnlocked(core: IAppConfig['core']): Promise<void> {
  if (!isValidCoreName(core)) throw new Error('Invalid core name')
  if (!existsSync(mihomoCorePath(core))) throw new Error('Selected core binary is unavailable')
  await assertCoreAvailable(core)
  const previous = (await getAppConfig()).core ?? 'mihomo'
  if (previous === core) return
  await patchAppConfig({ core })
  try {
    await restartCore()
  } catch (error) {
    if ((await getAppConfig()).core === core) {
      await patchAppConfig({ core: previous })
      try {
        await restartCore()
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], 'Core switch and recovery failed')
      }
    }
    throw error
  }
}

export async function getAvailableCores(): Promise<IAppConfig['core'][]> {
  const installed = ALLOWED_CORES.filter((core) => existsSync(mihomoCorePath(core)))
  const inspected = await Promise.all(
    installed.map(async (core) => ({ core, result: await inspectCore(core) }))
  )
  return inspected.filter(({ result }) => result.available).map(({ core }) => core)
}

export function testAndSwitchCore(
  first: IAppConfig['core'],
  second: IAppConfig['core'],
  proxy: string,
  provider?: string
): Promise<CoreSpeedtestResult> {
  return enqueue(async () => {
    if (!isValidCoreName(first) || !isValidCoreName(second)) {
      throw new Error('Invalid core name')
    }
    if (first === second) throw new Error('Choose two different cores')
    if (typeof proxy !== 'string' || !proxy.trim()) throw new Error('Choose a proxy to test')
    if (provider !== undefined && typeof provider !== 'string') {
      throw new Error('Invalid proxy provider')
    }
    const available = new Set(await getAvailableCores())
    if (!available.has(first) || !available.has(second)) {
      throw new Error('Both selected core binaries must be installed')
    }

    const initialConfig = await getAppConfig()
    const original = initialConfig.core ?? 'mihomo'
    const testUrl = initialConfig.delayTestUrl || 'https://www.gstatic.com/generate_204'
    const timeout = initialConfig.delayTestTimeout || 5000
    const samples: CoreDelayPair[] = []
    try {
      for (let round = 0; round < CORE_SPEEDTEST_ROUNDS; round++) {
        const order: [IAppConfig['core'], IAppConfig['core']] =
          round % 2 === 0 ? [first, second] : [second, first]
        let firstDelay = 0
        let secondDelay = 0
        for (const core of order) {
          await switchCoreUnlocked(core)
          const delay = (await mihomoProxyDelayAt(proxy, testUrl, timeout, provider)).delay
          if (typeof delay !== 'number' || !Number.isFinite(delay) || delay <= 0) {
            throw new Error(`${core} speed test failed in round ${round + 1}`)
          }
          if (core === first) firstDelay = delay
          else secondDelay = delay
        }
        samples.push({ first: firstDelay, second: secondDelay })
      }

      const selected = chooseFasterCore(original, first, second, samples)
      await switchCoreUnlocked(selected)
      return {
        first,
        second,
        selected,
        proxy,
        samples,
        firstMedian: median(samples.map(({ first: delay }) => delay)),
        secondMedian: median(samples.map(({ second: delay }) => delay)),
        switched: selected !== original
      }
    } catch (error) {
      try {
        await switchCoreUnlocked(original)
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], 'Core speed test and recovery failed')
      }
      throw error
    }
  })
}
