import { describe, expect, it } from 'vitest'
import {
  categories,
  draftPages,
  historyDelta,
  settingsAddress,
  settingsResults,
  visitEntry
} from './desktop-navigation'

describe('desktop history', () => {
  const start = { index: 0, entries: ['start'] }
  it('does not create a back target for landing redirects or duplicate notifications', () => {
    const home = visitEntry(start, 'home', 'REPLACE')
    expect(home).toEqual({ index: 0, entries: ['home'] })
    expect(visitEntry(home, 'home', 'POP')).toBe(home)
  })
  it('tracks two visits separately and removes a discarded forward branch', () => {
    const second = visitEntry(start, 'settings-a', 'PUSH')
    const third = visitEntry(second, 'settings-b', 'PUSH')
    const previous = visitEntry(third, 'settings-a', 'POP')
    expect(previous.index).toBe(1)
    expect(visitEntry(previous, 'settings-b', 'POP')).toEqual(third)
    expect(visitEntry(previous, 'dns', 'PUSH')).toEqual({
      index: 2,
      entries: ['start', 'settings-a', 'dns']
    })
  })
  it('keeps the next entry when replacing a search and resets on unknown documents', () => {
    const last = visitEntry(start, 'last', 'PUSH')
    const first = visitEntry(last, 'start', 'POP')
    expect(visitEntry(first, 'search', 'REPLACE')).toEqual({
      index: 0,
      entries: ['search', 'last']
    })
    expect(visitEntry(last, 'external', 'POP')).toEqual({ index: 0, entries: ['external'] })
  })
  it('ignores modified shortcuts and IME input', () => {
    const left = {
      key: 'ArrowLeft',
      altKey: true,
      ctrlKey: false,
      shiftKey: false,
      metaKey: false,
      isComposing: false
    }
    expect(historyDelta(left)).toBe(-1)
    expect(historyDelta({ ...left, key: 'ArrowRight' })).toBe(1)
    for (const patch of [
      { altKey: false },
      { ctrlKey: true },
      { shiftKey: true },
      { metaKey: true },
      { isComposing: true },
      { key: 'ArrowUp' }
    ]) {
      expect(historyDelta({ ...left, ...patch })).toBe(0)
    }
  })
  it('uses only the two side buttons', () => {
    expect([0, 1, 2, 3, 4].map((button) => historyDelta({ button }))).toEqual([0, 0, 0, -1, 1])
  })
  it('retains forms without retaining stream and log pages', () => {
    for (const path of [
      '/dns',
      '/settings',
      '/sysproxy',
      '/sniffer',
      '/tun',
      '/mihomo',
      '/profiles'
    ])
      expect(draftPages.has(path)).toBe(true)
    for (const path of ['/logs', '/traffic', '/connections'])
      expect(draftPages.has(path)).toBe(false)
  })
})

describe('settings navigation', () => {
  it('returns all twelve distinct categories on a blank search', () => {
    expect(categories).toHaveLength(12)
    expect(new Set(settingsResults('  ').map((item) => item.key)).size).toBe(12)
  })
  it('preserves non-ASCII and reserved characters in URLs without leaking hash fragments', () => {
    const query = 'DNS 设置 # & + ?'
    const target = new URL(settingsAddress('dns', query), 'https://app.invalid')
    expect(target.searchParams.get('q')).toBe(query)
    expect(target.searchParams.get('category')).toBe('dns')
    expect(target.hash).toBe('')
    expect(settingsAddress('core', '')).toBe('/settings?category=core')
  })
  it.each([
    ['dns 设置', '/dns'],
    ['  TUN  ', '/tun'],
    ['分流', '/rules'],
    ['端口', '/mihomo'],
    ['日志 内核', '/logs'],
    ['系统代理', '/sysproxy']
  ])('links %s to %s', (query, path) => {
    expect(settingsResults(query)[0].links[0][0]).toBe(path)
  })
  it('recognizes inline panels and empty results', () => {
    expect(settingsResults('luckyCORE')[0].key).toBe('core')
    expect(settingsResults('广告')[0].key).toBe('adblock')
    expect(settingsResults('WebDAV')[0].key).toBe('data')
    expect(settingsResults('不存在的设置')).toEqual([])
  })
})
