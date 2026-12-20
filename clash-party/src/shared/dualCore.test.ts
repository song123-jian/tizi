import { describe, expect, it } from 'vitest'
import { chooseFasterCore, isCoreSpeedtestProxy, median } from './dualCore'

describe('dual-core speed-test proxies', () => {
  it.each([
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
  ])('excludes the built-in or group type %s', (type) => {
    expect(isCoreSpeedtestProxy({ type, alive: true })).toBe(false)
  })

  it.each(['Http', 'Socks5', 'Shadowsocks', 'Vmess', 'Hysteria2', 'Tuic'])(
    'keeps a live %s proxy and excludes an unavailable one',
    (type) => {
      expect(isCoreSpeedtestProxy({ type, alive: true })).toBe(true)
      expect(isCoreSpeedtestProxy({ type, alive: false })).toBe(false)
    }
  )
})

describe('dual-core speed selection', () => {
  it('requires three consistent results and at least a 15 percent improvement', () => {
    expect(
      chooseFasterCore('mihomo', 'mihomo', 'mihomo-alpha', [
        { first: 100, second: 80 },
        { first: 110, second: 80 },
        { first: 120, second: 80 }
      ])
    ).toBe('mihomo-alpha')

    expect(
      chooseFasterCore('mihomo', 'mihomo', 'mihomo-alpha', [
        { first: 100, second: 80 },
        { first: 110, second: 80 },
        { first: 100, second: 90 }
      ])
    ).toBe('mihomo')
  })

  it('keeps the original core when samples are missing or invalid', () => {
    expect(chooseFasterCore('mihomo', 'mihomo', 'mihomo-alpha', [])).toBe('mihomo')
    expect(
      chooseFasterCore('mihomo', 'mihomo', 'mihomo-alpha', [
        { first: 100, second: 50 },
        { first: 100, second: 50 },
        { first: 100, second: Number.NaN }
      ])
    ).toBe('mihomo')
  })

  it('computes an even or odd sample median without changing the input', () => {
    const sample = [9, 1, 5, 3]
    expect(median(sample)).toBe(4)
    expect(median([7, 2, 5])).toBe(5)
    expect(sample).toEqual([9, 1, 5, 3])
  })
})
