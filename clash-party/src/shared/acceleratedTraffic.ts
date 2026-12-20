export interface TrafficCount {
  up: number
  down: number
  upTotal: number
  downTotal: number
}

export interface AcceleratedTraffic extends TrafficCount {
  status: 'available' | 'unavailable' | 'disconnected'
  source: 'policy-core-v1' | 'none'
}

const zero = { up: 0, down: 0, upTotal: 0, downTotal: 0 }

export function emptyAcceleratedTraffic(
  status: 'unavailable' | 'disconnected' = 'unavailable'
): AcceleratedTraffic {
  return { ...zero, status, source: 'none' }
}

// Aggregate /traffic fields from an older core must never be labelled accelerated.
export function normalizeAcceleratedTraffic(frame: unknown): AcceleratedTraffic {
  if (!frame || typeof frame !== 'object') return emptyAcceleratedTraffic()
  const value = frame as Record<string, unknown>
  if (
    value.accountingVersion !== 1 ||
    !value.accelerated ||
    typeof value.accelerated !== 'object'
  ) {
    return emptyAcceleratedTraffic()
  }
  const count = value.accelerated as Record<string, unknown>
  if (
    Object.keys(zero).some(
      (key) =>
        typeof count[key] !== 'number' || !Number.isFinite(count[key]) || (count[key] as number) < 0
    )
  ) {
    return emptyAcceleratedTraffic()
  }
  return {
    up: count.up as number,
    down: count.down as number,
    upTotal: count.upTotal as number,
    downTotal: count.downTotal as number,
    status: 'available',
    source: 'policy-core-v1'
  }
}

export function formatAcceleratedRate(bytes: number, available = true): string {
  if (!available) return '--'
  const safe = Number.isFinite(bytes) && bytes >= 0 ? bytes : 0
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  let value = safe
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit++
  }
  return `${value.toFixed(unit === 0 ? 0 : 2)} ${units[unit]}/s`
}
