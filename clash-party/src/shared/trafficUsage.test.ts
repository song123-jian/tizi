import { describe, expect, it } from 'vitest'
import { TrafficUsageAccumulator } from './trafficUsage'

function connection(
  id: string,
  upload: number,
  download: number,
  chains: string[] = ['node-a']
): IMihomoConnectionDetail {
  return {
    id,
    isActive: true,
    metadata: {
      network: 'tcp',
      type: 'HTTP',
      sourceIP: '127.0.0.1',
      sourceGeoIP: [],
      sourceIPASN: '',
      destinationIP: '198.51.100.10',
      destinationGeoIP: [],
      destinationIPASN: '',
      sourcePort: '50000',
      destinationPort: '443',
      inboundIP: '127.0.0.1',
      inboundPort: '7890',
      inboundName: 'mixed',
      inboundUser: '',
      host: 'api.example.test',
      dnsMode: '',
      uid: 0,
      process: 'gpt-client',
      processPath: '',
      specialProxy: '',
      specialRules: '',
      remoteDestination: '',
      dscp: 0,
      sniffHost: ''
    },
    upload,
    download,
    start: '1970-01-01T00:00:00.000Z',
    chains,
    providerChains: [],
    rule: 'MATCH',
    rulePayload: ''
  }
}

function snapshot(
  uploadTotal: number,
  downloadTotal: number,
  connections: IMihomoConnectionDetail[] = []
): IMihomoConnectionsInfo {
  return { uploadTotal, downloadTotal, connections, memory: 0 }
}

describe('TrafficUsageAccumulator measurement attribution', () => {
  it('does not classify a missing proxy chain as direct traffic', () => {
    const accumulator = new TrafficUsageAccumulator()
    accumulator.setEnabled(true, 0)
    accumulator.addSnapshot(snapshot(100, 50, [connection('one', 100, 50, [])]), 1000)

    expect(accumulator.takePending()).toContainEqual(
      expect.objectContaining({
        host: 'api.example.test',
        process: 'gpt-client',
        outbound: 'Unknown',
        upload: 100,
        download: 50
      })
    )
    expect(accumulator.liveSample?.outbounds).toContainEqual(
      expect.objectContaining({ name: 'Unknown', upload: 100, download: 50 })
    )
  })

  it('records aggregate bytes not attributable after a connection disappears', () => {
    const accumulator = new TrafficUsageAccumulator()
    accumulator.setEnabled(true, 0)
    accumulator.addSnapshot(snapshot(0, 0), 1000)
    accumulator.addSnapshot(snapshot(100, 50, [connection('one', 100, 50)]), 2000)
    accumulator.takePending()

    accumulator.addSnapshot(snapshot(140, 70), 3000)

    expect(accumulator.takePending()).toContainEqual(
      expect.objectContaining({
        sourceIP: 'Unknown',
        host: 'Unknown',
        process: 'Unknown',
        outbound: 'Unknown',
        upload: 40,
        download: 20
      })
    )
    expect(accumulator.liveSample).toMatchObject({
      timestamp: 3000,
      intervalMs: 1000,
      upload: 40,
      download: 20,
      unattributedUpload: 40,
      unattributedDownload: 20,
      activeConnections: 0,
      countersReset: false
    })
  })

  it('keeps live process and outbound rates when history logging is disabled', () => {
    const accumulator = new TrafficUsageAccumulator()
    accumulator.setHistoryEnabled(false, 0)
    accumulator.addSnapshot(snapshot(0, 0, [connection('one', 0, 0)]), 1000)
    accumulator.addSnapshot(snapshot(400, 800, [connection('one', 400, 800)]), 2000)

    expect(accumulator.liveSample).toMatchObject({
      intervalMs: 1000,
      upload: 400,
      download: 800,
      processes: [expect.objectContaining({ name: 'gpt-client', upload: 400, download: 800 })],
      outbounds: [expect.objectContaining({ name: 'node-a', upload: 400, download: 800 })]
    })
    expect(accumulator.takePending()).toEqual([])

    accumulator.setHistoryEnabled(true, 2500)
    accumulator.addSnapshot(snapshot(500, 900, [connection('one', 500, 900)]), 3000)
    expect(accumulator.takePending()).toContainEqual(
      expect.objectContaining({ upload: 100, download: 100, process: 'gpt-client' })
    )
  })

  it('preserves already sampled traffic across a core counter reset', () => {
    const accumulator = new TrafficUsageAccumulator()
    accumulator.setEnabled(true, 0)
    accumulator.addSnapshot(snapshot(10, 5, [connection('one', 10, 5)]), 1000)
    accumulator.addSnapshot(snapshot(0, 0), 2000)

    expect(accumulator.takePending()).toContainEqual(
      expect.objectContaining({ upload: 10, download: 5, host: 'api.example.test' })
    )
    expect(accumulator.liveSample?.countersReset).toBe(true)
  })
})
