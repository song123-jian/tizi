export interface CoreDelayPair {
  first: number
  second: number
}

export interface CoreSpeedtestResult {
  first: IAppConfig['core']
  second: IAppConfig['core']
  selected: IAppConfig['core']
  proxy: string
  samples: CoreDelayPair[]
  firstMedian: number
  secondMedian: number
  switched: boolean
}

export const CORE_SPEEDTEST_ROUNDS = 3
export const CORE_SPEEDTEST_MIN_IMPROVEMENT = 0.15

const nonProbeTypes = new Set([
  'Compatible',
  'Direct',
  'Reject',
  'RejectDrop',
  'Pass',
  'PassRule',
  'Dns',
  'Selector',
  'URLTest',
  'Fallback',
  'LoadBalance',
  'Relay'
])

export function isCoreSpeedtestProxy(proxy: { type: string; alive: boolean }): boolean {
  return proxy.alive && !nonProbeTypes.has(proxy.type)
}

export function median(values: number[]): number {
  if (!values.length) return Number.NaN
  const sorted = [...values].sort((first, second) => first - second)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

export function chooseFasterCore(
  original: IAppConfig['core'],
  first: IAppConfig['core'],
  second: IAppConfig['core'],
  samples: CoreDelayPair[]
): IAppConfig['core'] {
  if (
    samples.length !== CORE_SPEEDTEST_ROUNDS ||
    samples.some(
      ({ first: firstDelay, second: secondDelay }) =>
        !Number.isFinite(firstDelay) ||
        firstDelay <= 0 ||
        !Number.isFinite(secondDelay) ||
        secondDelay <= 0
    )
  ) {
    return original
  }

  const firstWins = samples.every(
    ({ first: firstDelay, second: secondDelay }) =>
      firstDelay <= secondDelay * (1 - CORE_SPEEDTEST_MIN_IMPROVEMENT)
  )
  const secondWins = samples.every(
    ({ first: firstDelay, second: secondDelay }) =>
      secondDelay <= firstDelay * (1 - CORE_SPEEDTEST_MIN_IMPROVEMENT)
  )

  if (firstWins === secondWins) return original
  return firstWins ? first : second
}
