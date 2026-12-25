import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  existsSync: vi.fn(),
  getAppConfig: vi.fn(),
  patchAppConfig: vi.fn(),
  restartCore: vi.fn(),
  assertCoreAvailable: vi.fn(),
  inspectCore: vi.fn(),
  mihomoProxyDelayAt: vi.fn()
}))

vi.mock('fs', () => ({ existsSync: h.existsSync }))
vi.mock('../config', () => ({
  getAppConfig: h.getAppConfig,
  patchAppConfig: h.patchAppConfig
}))
vi.mock('../utils/dirs', () => ({ mihomoCorePath: (core: string) => `C:\\cores\\${core}.exe` }))
vi.mock('./integrity', () => ({
  assertCoreAvailable: h.assertCoreAvailable,
  inspectCore: h.inspectCore
}))
vi.mock('./manager', () => ({ restartCore: h.restartCore }))
vi.mock('./mihomoApi', () => ({ mihomoProxyDelayAt: h.mihomoProxyDelayAt }))
vi.mock('./permissions', () => ({
  ALLOWED_CORES: ['mihomo', 'mihomo-lucky', 'mihomo-alpha', 'mihomo-smart', 'mihomo-specific'],
  isValidCoreName: (core: string) =>
    ['mihomo', 'mihomo-lucky', 'mihomo-alpha', 'mihomo-smart', 'mihomo-specific'].includes(core)
}))

let api: typeof import('./switcher')
let currentCore: IAppConfig['core']

beforeEach(async () => {
  vi.resetModules()
  vi.clearAllMocks()
  currentCore = 'mihomo'
  h.existsSync.mockReturnValue(true)
  h.getAppConfig.mockImplementation(async () => ({ core: currentCore }))
  h.patchAppConfig.mockImplementation(async ({ core }: Partial<IAppConfig>) => {
    if (core) currentCore = core
  })
  h.restartCore.mockReset().mockResolvedValue(undefined)
  h.assertCoreAvailable.mockReset().mockResolvedValue(undefined)
  h.inspectCore.mockReset().mockResolvedValue({ available: true, status: 'verified' })
  h.mihomoProxyDelayAt.mockReset().mockResolvedValue({ delay: 100 })
  api = await import('./switcher')
})

describe('core switching', () => {
  it('lists only core binaries that exist', async () => {
    h.existsSync.mockImplementation((file: string) => file.includes('mihomo.exe'))
    await expect(api.getAvailableCores()).resolves.toEqual(['mihomo'])
  })

  it('omits installed cores that fail validation', async () => {
    h.inspectCore.mockImplementation(async (core: string) =>
      core === 'mihomo'
        ? { available: true, status: 'verified' }
        : { available: false, status: 'unapproved' }
    )
    await expect(api.getAvailableCores()).resolves.toEqual(['mihomo'])
    expect(h.inspectCore).toHaveBeenCalledWith('mihomo-alpha')
  })

  it('rejects a failed validation without changing selection or restarting', async () => {
    h.assertCoreAvailable.mockRejectedValueOnce(new Error('Selected core is unavailable: hash-mismatch'))
    await expect(api.switchCore('mihomo-alpha')).rejects.toThrow('hash-mismatch')
    expect(h.assertCoreAvailable).toHaveBeenCalledWith('mihomo-alpha')
    expect(h.patchAppConfig).not.toHaveBeenCalled()
    expect(h.restartCore).not.toHaveBeenCalled()
    expect(currentCore).toBe('mihomo')
  })

  it('restores the previous core if restarting the selected core fails', async () => {
    h.restartCore.mockRejectedValueOnce(new Error('start failed'))
    await expect(api.switchCore('mihomo-alpha')).rejects.toThrow('start failed')
    expect(currentCore).toBe('mihomo')
    expect(h.restartCore).toHaveBeenCalledTimes(2)
  })

  it('tests the same proxy in alternating rounds and selects only a consistent winner', async () => {
    const measuredCores: IAppConfig['core'][] = []
    const delays = new Map<IAppConfig['core'], number[]>([
      ['mihomo', [100, 110, 120]],
      ['mihomo-alpha', [80, 85, 90]]
    ])
    h.mihomoProxyDelayAt.mockImplementation(async () => {
      measuredCores.push(currentCore)
      const delay = delays.get(currentCore)?.shift()
      if (delay === undefined) throw new Error(`No delay queued for ${currentCore}`)
      return { delay }
    })

    const result = await api.testAndSwitchCore('mihomo', 'mihomo-alpha', 'HK-1', 'feed-1')

    expect(result).toMatchObject({
      first: 'mihomo',
      second: 'mihomo-alpha',
      selected: 'mihomo-alpha',
      proxy: 'HK-1',
      firstMedian: 110,
      secondMedian: 85,
      switched: true
    })
    expect(h.mihomoProxyDelayAt).toHaveBeenCalledTimes(6)
    expect(measuredCores).toEqual([
      'mihomo',
      'mihomo-alpha',
      'mihomo-alpha',
      'mihomo',
      'mihomo',
      'mihomo-alpha'
    ])
    expect(h.mihomoProxyDelayAt).toHaveBeenCalledWith(
      'HK-1',
      'https://www.gstatic.com/generate_204',
      5000,
      'feed-1'
    )
    expect(currentCore).toBe('mihomo-alpha')
  })

  it('keeps the original core when speed differences are below the threshold', async () => {
    h.mihomoProxyDelayAt
      .mockResolvedValueOnce({ delay: 90 })
      .mockResolvedValueOnce({ delay: 100 })
      .mockResolvedValueOnce({ delay: 90 })
      .mockResolvedValueOnce({ delay: 100 })
      .mockResolvedValueOnce({ delay: 90 })
      .mockResolvedValueOnce({ delay: 100 })

    const result = await api.testAndSwitchCore('mihomo', 'mihomo-alpha', 'HK-1')

    expect(result.selected).toBe('mihomo')
    expect(result.switched).toBe(false)
    expect(currentCore).toBe('mihomo')
  })

  it('restores the original core when a speed test fails', async () => {
    h.mihomoProxyDelayAt.mockRejectedValueOnce(new Error('probe failed'))

    await expect(api.testAndSwitchCore('mihomo', 'mihomo-alpha', 'HK-1')).rejects.toThrow(
      'probe failed'
    )
    expect(currentCore).toBe('mihomo')
  })
})
