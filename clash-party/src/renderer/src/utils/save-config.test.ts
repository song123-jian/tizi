import { describe, expect, it, vi } from 'vitest'
import { saveAndRefreshConfig } from './save-config'

describe('settings save result', () => {
  it('waits for persistence and refresh before dependent actions', async () => {
    const order: string[] = []
    const saved = await saveAndRefreshConfig(
      async () => {
        order.push('save')
      },
      async () => {
        order.push('refresh')
      },
      vi.fn()
    )
    if (saved) order.push('restart')
    expect(order).toEqual(['save', 'refresh', 'restart'])
  })

  it('reports persistence failure and refreshes without permitting dependent actions', async () => {
    const error = new Error('file locked')
    const refresh = vi.fn().mockResolvedValue(undefined)
    const report = vi.fn().mockResolvedValue(undefined)
    expect(
      await saveAndRefreshConfig(
        async () => {
          throw error
        },
        refresh,
        report
      )
    ).toBe(false)
    expect(report).toHaveBeenCalledWith(error)
    expect(refresh).toHaveBeenCalledOnce()
  })

  it('reports refresh errors without an unhandled rejection or a false success', async () => {
    const report = vi.fn().mockResolvedValue(undefined)
    expect(
      await saveAndRefreshConfig(
        vi.fn().mockResolvedValue(undefined),
        vi.fn().mockRejectedValue(new Error('IPC closed')),
        report
      )
    ).toBe(false)
    expect(report).toHaveBeenCalledOnce()
  })
})
