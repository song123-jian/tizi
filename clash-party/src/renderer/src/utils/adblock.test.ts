import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AD_BLOCK_OVERRIDE_ID, getAdblockState, setAdblockEnabled } from './adblock'

const h = vi.hoisted(() => ({
  items: [] as IOverrideItem[],
  content: '',
  addOverrideItem: vi.fn(),
  getOverride: vi.fn(),
  getOverrideConfig: vi.fn(),
  mihomoHotReloadConfig: vi.fn(),
  removeOverrideItem: vi.fn(),
  updateOverrideItem: vi.fn()
}))

vi.mock('./ipc', () => ({
  addOverrideItem: h.addOverrideItem,
  getOverride: h.getOverride,
  getOverrideConfig: h.getOverrideConfig,
  mihomoHotReloadConfig: h.mihomoHotReloadConfig,
  removeOverrideItem: h.removeOverrideItem,
  updateOverrideItem: h.updateOverrideItem
}))

const expectedContent = '+rules:\n  - GEOSITE,category-ads-all,REJECT\n'

function requireMockField<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Missing override test field')
  return value
}

beforeEach(() => {
  vi.clearAllMocks()
  h.items = []
  h.content = ''
  h.getOverrideConfig.mockImplementation(async () => ({ items: [...h.items] }))
  h.getOverride.mockImplementation(async () => h.content)
  h.addOverrideItem.mockImplementation(async (item: Partial<IOverrideItem>) => {
    h.items.push({
      id: requireMockField(item.id),
      name: requireMockField(item.name),
      type: requireMockField(item.type),
      ext: requireMockField(item.ext),
      global: item.global,
      updated: 1
    })
    h.content = expectedContent
  })
  h.updateOverrideItem.mockImplementation(async (item: IOverrideItem) => {
    h.items = h.items.map((entry) => (entry.id === item.id ? item : entry))
  })
  h.removeOverrideItem.mockImplementation(async (id: string) => {
    h.items = h.items.filter((entry) => entry.id !== id)
  })
  h.mihomoHotReloadConfig.mockResolvedValue(undefined)
})

describe('managed ad blocking override', () => {
  it('adds one global domain rule and applies it through core reload', async () => {
    const state = await setAdblockEnabled(true)

    expect(h.addOverrideItem).toHaveBeenCalledWith({
      id: AD_BLOCK_OVERRIDE_ID,
      name: 'LuckyBoost 域名广告拦截',
      type: 'local',
      ext: 'yaml',
      global: true,
      file: expectedContent
    })
    expect(state.enabled).toBe(true)
    expect(h.mihomoHotReloadConfig).toHaveBeenCalledOnce()
  })

  it('preserves a disabled managed rule for later reactivation', async () => {
    h.items = [
      {
        id: AD_BLOCK_OVERRIDE_ID,
        name: 'LuckyBoost 域名广告拦截',
        type: 'local',
        ext: 'yaml',
        global: true,
        updated: 1
      }
    ]
    h.content = expectedContent

    const state = await setAdblockEnabled(false)

    expect(state.enabled).toBe(false)
    expect(h.items).toHaveLength(1)
    expect(h.items[0].global).toBe(false)
    expect(h.removeOverrideItem).not.toHaveBeenCalled()
  })

  it('restores the previous setting when hot reload fails', async () => {
    const existing: IOverrideItem = {
      id: AD_BLOCK_OVERRIDE_ID,
      name: 'LuckyBoost 域名广告拦截',
      type: 'local',
      ext: 'yaml',
      global: false,
      updated: 1
    }
    h.items = [existing]
    h.content = expectedContent
    h.mihomoHotReloadConfig.mockRejectedValueOnce(new Error('invalid config'))

    await expect(setAdblockEnabled(true)).rejects.toThrow('invalid config')
    expect(h.items).toEqual([existing])
    expect(h.mihomoHotReloadConfig).toHaveBeenCalledTimes(2)
  })

  it('does not overwrite a conflicting override with the reserved ID', async () => {
    h.items = [
      {
        id: AD_BLOCK_OVERRIDE_ID,
        name: 'User override',
        type: 'local',
        ext: 'yaml',
        global: false,
        updated: 1
      }
    ]
    h.content = 'rules:\n  - MATCH,DIRECT\n'

    await expect(getAdblockState()).resolves.toMatchObject({ enabled: false, conflict: true })
    await expect(setAdblockEnabled(true)).rejects.toThrow('覆写与现有文件不一致')
    expect(h.updateOverrideItem).not.toHaveBeenCalled()
    expect(h.addOverrideItem).not.toHaveBeenCalled()
  })

  it('does not overwrite an orphaned reserved-ID file', async () => {
    h.content = 'rules:\n  - MATCH,DIRECT\n'

    await expect(getAdblockState()).resolves.toMatchObject({ enabled: false, conflict: true })
    await expect(setAdblockEnabled(true)).rejects.toThrow('覆写与现有文件不一致')
    expect(h.addOverrideItem).not.toHaveBeenCalled()
  })
})
