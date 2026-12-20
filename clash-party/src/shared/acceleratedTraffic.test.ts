import { describe, expect, it } from 'vitest'
import {
  emptyAcceleratedTraffic,
  formatAcceleratedRate,
  normalizeAcceleratedTraffic
} from './acceleratedTraffic'

describe('accelerated traffic contract', () => {
  it('never substitutes aggregate traffic for accelerated bytes', () => {
    expect(normalizeAcceleratedTraffic({ up: 123, down: 456 })).toEqual(emptyAcceleratedTraffic())
    expect(formatAcceleratedRate(456, false)).toBe('--')
  })

  it('reads only the authoritative accelerated counter', () => {
    const accelerated = { up: 3, down: 7, upTotal: 11, downTotal: 17 }
    expect(
      normalizeAcceleratedTraffic({ up: 100, down: 100, accountingVersion: 1, accelerated })
    ).toEqual({
      ...accelerated,
      status: 'available',
      source: 'policy-core-v1'
    })
  })

  it('rejects malformed, future and negative accounting values', () => {
    for (const frame of [
      null,
      [],
      {},
      { accountingVersion: 2 },
      { accountingVersion: 1, accelerated: { up: -1 } },
      { accountingVersion: 1, accelerated: { up: 0, down: 0, upTotal: Infinity, downTotal: 0 } }
    ]) {
      expect(normalizeAcceleratedTraffic(frame).status).toBe('unavailable')
    }
  })

  it('keeps restart totals independent and disconnection explicit', () => {
    const frame = (upTotal: number) => ({
      accountingVersion: 1,
      accelerated: { up: 0, down: 0, upTotal, downTotal: 0 }
    })
    expect(normalizeAcceleratedTraffic(frame(100)).upTotal).toBe(100)
    expect(normalizeAcceleratedTraffic(frame(1)).upTotal).toBe(1)
    expect(emptyAcceleratedTraffic('disconnected')).toMatchObject({
      up: 0,
      down: 0,
      status: 'disconnected'
    })
  })

  it('labels binary rates consistently', () => {
    expect(formatAcceleratedRate(1024)).toBe('1.00 KiB/s')
    expect(formatAcceleratedRate(1048576)).toBe('1.00 MiB/s')
    expect(formatAcceleratedRate(0)).toBe('0 B/s')
  })
})
