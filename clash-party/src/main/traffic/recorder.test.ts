import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TrafficUsageWriteBatch } from '../../shared/trafficUsage'

const writeTrafficUsage = vi.fn<(batch: TrafficUsageWriteBatch) => Promise<void>>()

vi.mock('../utils/logger', () => ({
  createLogger: () => ({ warn: vi.fn() })
}))
vi.mock('./database', () => ({
  closeTrafficUsageDatabase: vi.fn().mockResolvedValue(undefined),
  writeTrafficUsage
}))

function connection(upload: number, download: number): IMihomoConnectionDetail {
  return {
    id: 'connection-1',
    upload,
    download,
    start: '1970-01-01T00:00:00.000Z',
    chains: ['node-a'],
    metadata: {
      process: 'chat-client',
      sourceIP: '127.0.0.1',
      host: 'chat.example.test'
    }
  } as IMihomoConnectionDetail
}

function snapshot(uploadTotal: number, downloadTotal: number, item: IMihomoConnectionDetail) {
  return { uploadTotal, downloadTotal, connections: [item], memory: 0 }
}

describe('traffic probe without history logging', () => {
  beforeEach(() => {
    vi.stubGlobal('__LEGACY_BUILD__', false)
    vi.resetModules()
    writeTrafficUsage.mockReset()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('returns process and outbound rates without enabling database writes', async () => {
    const { recordTrafficUsage, setTrafficUsageEnabled } = await import('./recorder')
    setTrafficUsageEnabled(false)

    recordTrafficUsage(snapshot(0, 0, connection(0, 0)))
    const sample = recordTrafficUsage(snapshot(500, 1500, connection(500, 1500)))

    expect(sample).toMatchObject({
      upload: 500,
      download: 1500,
      processes: [expect.objectContaining({ name: 'chat-client', upload: 500, download: 1500 })],
      outbounds: [expect.objectContaining({ name: 'node-a', upload: 500, download: 1500 })]
    })
    expect(writeTrafficUsage).not.toHaveBeenCalled()
  })
})
