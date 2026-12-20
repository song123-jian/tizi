export type TrafficUsageDimension = 'sourceIP' | 'host' | 'outbound' | 'process'

export interface TrafficUsageRecord {
  resolution: number
  bucket: number
  sourceIP: string
  host: string
  outbound: string
  process: string
  upload: number
  download: number
  count: number
}

export type TrafficUsageSample = Omit<TrafficUsageRecord, 'resolution'>

export interface TrafficUsageWriteBatch {
  id: string
  samples: TrafficUsageSample[]
}

export interface TrafficUsageImportBatch {
  id: string
  records: TrafficUsageRecord[]
}

export interface TrafficUsageAggregate {
  label: string
  upload: number
  download: number
  total: number
  count: number
}

export interface TrafficUsageTrendPoint {
  timestamp: number
  upload: number
  download: number
}

export interface TrafficUsageLiveDimension {
  name: string
  upload: number
  download: number
  connections: number
}

export interface TrafficUsageLiveSample {
  timestamp: number
  intervalMs: number
  upload: number
  download: number
  unattributedUpload: number
  unattributedDownload: number
  activeConnections: number
  countersReset: boolean
  outbounds: TrafficUsageLiveDimension[]
  processes: TrafficUsageLiveDimension[]
}

export interface TrafficUsageOverview {
  rankings: TrafficUsageAggregate[]
  trend: TrafficUsageTrendPoint[]
  totals: Omit<TrafficUsageAggregate, 'label'>
}

export interface TrafficUsageBreakdownQuery {
  groupBy: TrafficUsageDimension
  filters: Partial<Record<TrafficUsageDimension, string>>
  startTime: number
  endTime: number
}

export const TRAFFIC_USAGE_RESOLUTIONS = [
  5 * 60 * 1000,
  60 * 60 * 1000,
  24 * 60 * 60 * 1000
] as const

export const TRAFFIC_USAGE_RETENTION: Readonly<Record<number, number>> = {
  [TRAFFIC_USAGE_RESOLUTIONS[0]]: 25 * 60 * 60 * 1000,
  [TRAFFIC_USAGE_RESOLUTIONS[1]]: 8 * 24 * 60 * 60 * 1000,
  [TRAFFIC_USAGE_RESOLUTIONS[2]]: 31 * 24 * 60 * 60 * 1000
}

export const TRAFFIC_USAGE_RESULT_LIMIT = 500
export const TRAFFIC_USAGE_AGGREGATION_LIMIT = 10_000
export const TRAFFIC_USAGE_MIGRATION_CHUNK_SIZE = 500
export const TRAFFIC_USAGE_FLUSH_THRESHOLD = Math.ceil(5_000 / TRAFFIC_USAGE_RESOLUTIONS.length)
export const TRAFFIC_USAGE_PENDING_LIMIT = Math.ceil(20_000 / TRAFFIC_USAGE_RESOLUTIONS.length)
const TRAFFIC_USAGE_LIVE_DIMENSION_LIMIT = 20

interface TrafficSnapshot {
  upload: number
  download: number
  generation: number
}

function addLiveDimension(
  dimensions: Map<string, TrafficUsageLiveDimension>,
  name: string,
  upload: number,
  download: number
): void {
  const current = dimensions.get(name)
  if (current) {
    current.upload += upload
    current.download += download
    current.connections++
    return
  }
  dimensions.set(name, { name, upload, download, connections: 1 })
}

function limitLiveDimensions(
  dimensions: Map<string, TrafficUsageLiveDimension>
): TrafficUsageLiveDimension[] {
  const ordered = [...dimensions.values()].sort(
    (left, right) =>
      right.upload + right.download - (left.upload + left.download) ||
      left.name.localeCompare(right.name)
  )
  if (ordered.length <= TRAFFIC_USAGE_LIVE_DIMENSION_LIMIT) return ordered

  const retained = ordered.slice(0, TRAFFIC_USAGE_LIVE_DIMENSION_LIMIT)
  const overflow = ordered.slice(TRAFFIC_USAGE_LIVE_DIMENSION_LIMIT)
  retained.push({
    name: 'Other',
    upload: overflow.reduce((total, item) => total + item.upload, 0),
    download: overflow.reduce((total, item) => total + item.download, 0),
    connections: overflow.reduce((total, item) => total + item.connections, 0)
  })
  return retained
}

const TRAFFIC_USAGE_KEY_SEPARATOR = '\u001f'

export function trafficUsageRecordKey(record: TrafficUsageRecord): string {
  return `${record.resolution}${TRAFFIC_USAGE_KEY_SEPARATOR}${record.bucket}${TRAFFIC_USAGE_KEY_SEPARATOR}${record.sourceIP}${TRAFFIC_USAGE_KEY_SEPARATOR}${record.host}${TRAFFIC_USAGE_KEY_SEPARATOR}${record.outbound}${TRAFFIC_USAGE_KEY_SEPARATOR}${record.process}`
}

function trafficUsageSampleKey(sample: TrafficUsageSample): string {
  return `${sample.bucket}${TRAFFIC_USAGE_KEY_SEPARATOR}${sample.sourceIP}${TRAFFIC_USAGE_KEY_SEPARATOR}${sample.host}${TRAFFIC_USAGE_KEY_SEPARATOR}${sample.outbound}${TRAFFIC_USAGE_KEY_SEPARATOR}${sample.process}`
}

export function trafficUsageResolution(startTime: number, endTime: number): number {
  const range = endTime - startTime
  if (range <= TRAFFIC_USAGE_RETENTION[TRAFFIC_USAGE_RESOLUTIONS[0]]) {
    return TRAFFIC_USAGE_RESOLUTIONS[0]
  }
  if (range <= TRAFFIC_USAGE_RETENTION[TRAFFIC_USAGE_RESOLUTIONS[1]]) {
    return TRAFFIC_USAGE_RESOLUTIONS[1]
  }
  return TRAFFIC_USAGE_RESOLUTIONS[2]
}

export class TrafficUsageAccumulator {
  private readonly lastConnections = new Map<string, TrafficSnapshot>()
  private pending = new Map<string, TrafficUsageSample>()
  private lastUploadTotal = 0
  private lastDownloadTotal = 0
  private hasTotalsBaseline = false
  private generation = 0
  private enabledAt = 0
  private lastSnapshotAt = 0
  private hasSnapshotTime = false
  private latestLiveSample?: TrafficUsageLiveSample
  private enabled = false
  private historyEnabled = false
  private droppedRecords = 0

  setEnabled(enabled: boolean, now = Date.now()): void {
    if (this.enabled === enabled && this.historyEnabled === enabled) return
    this.enabled = enabled
    this.historyEnabled = enabled
    this.reset()
    if (enabled) this.enabledAt = now
  }

  setHistoryEnabled(enabled: boolean, now = Date.now()): void {
    if (!this.enabled) {
      this.enabled = true
      this.historyEnabled = enabled
      this.reset()
      if (enabled) this.enabledAt = now
      return
    }
    if (this.historyEnabled === enabled) return
    this.historyEnabled = enabled
    this.pending.clear()
    this.droppedRecords = 0
    this.enabledAt = enabled ? now : 0
  }

  addSnapshot(info: IMihomoConnectionsInfo, now = Date.now()): boolean {
    if (!this.enabled) return false

    const uploadTotal = Number.isFinite(info.uploadTotal) ? Math.max(0, info.uploadTotal) : 0
    const downloadTotal = Number.isFinite(info.downloadTotal) ? Math.max(0, info.downloadTotal) : 0
    const countersReset =
      this.hasTotalsBaseline &&
      (uploadTotal < this.lastUploadTotal || downloadTotal < this.lastDownloadTotal)
    const totalUploadDelta =
      this.hasTotalsBaseline && !countersReset ? uploadTotal - this.lastUploadTotal : 0
    const totalDownloadDelta =
      this.hasTotalsBaseline && !countersReset ? downloadTotal - this.lastDownloadTotal : 0
    if (countersReset) this.lastConnections.clear()
    this.lastUploadTotal = uploadTotal
    this.lastDownloadTotal = downloadTotal
    this.hasTotalsBaseline = true

    const connections = info.connections ?? []
    const generation = ++this.generation
    const intervalMs = this.hasSnapshotTime ? Math.max(0, now - this.lastSnapshotAt) : 0
    this.hasSnapshotTime = true
    this.lastSnapshotAt = now
    let observedUpload = 0
    let observedDownload = 0
    const outboundDimensions = new Map<string, TrafficUsageLiveDimension>()
    const processDimensions = new Map<string, TrafficUsageLiveDimension>()
    for (const connection of connections) {
      const currentUpload = connection.upload || 0
      const currentDownload = connection.download || 0
      const previous = this.lastConnections.get(connection.id)
      let upload: number
      let download: number
      if (previous) {
        upload = Math.max(0, currentUpload - previous.upload)
        download = Math.max(0, currentDownload - previous.download)
        previous.upload = currentUpload
        previous.download = currentDownload
        previous.generation = generation
      } else {
        const startedAt = Date.parse(connection.start)
        const includeInitial = Number.isFinite(startedAt) && startedAt >= this.enabledAt
        upload = includeInitial ? currentUpload : 0
        download = includeInitial ? currentDownload : 0
        this.lastConnections.set(connection.id, {
          upload: currentUpload,
          download: currentDownload,
          generation
        })
      }
      observedUpload += upload
      observedDownload += download
      const outbound = connection.chains?.[0] || 'Unknown'
      const process = connection.metadata.process || 'Unknown'
      addLiveDimension(outboundDimensions, outbound, upload, download)
      addLiveDimension(processDimensions, process, upload, download)
      if (!this.historyEnabled || (upload === 0 && download === 0)) continue

      const sourceIP = connection.metadata.sourceIP || 'Inner'
      const host = connection.metadata.host || connection.metadata.destinationIP || 'Unknown'
      this.addSample({
        bucket: Math.floor(now / TRAFFIC_USAGE_RESOLUTIONS[0]) * TRAFFIC_USAGE_RESOLUTIONS[0],
        sourceIP,
        host,
        outbound,
        process,
        upload,
        download,
        count: 1
      })
    }

    for (const [id, snapshot] of this.lastConnections) {
      if (snapshot.generation !== generation) this.lastConnections.delete(id)
    }

    const unattributedUpload = Math.max(0, totalUploadDelta - observedUpload)
    const unattributedDownload = Math.max(0, totalDownloadDelta - observedDownload)
    if (unattributedUpload > 0 || unattributedDownload > 0) {
      addLiveDimension(outboundDimensions, 'Unknown', unattributedUpload, unattributedDownload)
      addLiveDimension(processDimensions, 'Unknown', unattributedUpload, unattributedDownload)
      if (this.historyEnabled) {
        this.addSample({
          bucket: Math.floor(now / TRAFFIC_USAGE_RESOLUTIONS[0]) * TRAFFIC_USAGE_RESOLUTIONS[0],
          sourceIP: 'Unknown',
          host: 'Unknown',
          outbound: 'Unknown',
          process: 'Unknown',
          upload: unattributedUpload,
          download: unattributedDownload,
          count: 1
        })
      }
    }
    this.latestLiveSample = {
      timestamp: now,
      intervalMs,
      upload: Math.max(totalUploadDelta, observedUpload),
      download: Math.max(totalDownloadDelta, observedDownload),
      unattributedUpload,
      unattributedDownload,
      activeConnections: connections.length,
      countersReset,
      outbounds: limitLiveDimensions(outboundDimensions),
      processes: limitLiveDimensions(processDimensions)
    }
    return this.pending.size >= TRAFFIC_USAGE_FLUSH_THRESHOLD
  }

  get liveSample(): TrafficUsageLiveSample | undefined {
    return this.latestLiveSample
  }

  takePending(): TrafficUsageSample[] {
    if (this.pending.size === 0) return []
    const records = Array.from(this.pending.values())
    this.pending = new Map()
    return records
  }

  merge(samples: TrafficUsageSample[]): void {
    for (const sample of samples) this.addSample(sample)
  }

  reset(): void {
    this.lastConnections.clear()
    this.pending.clear()
    this.lastUploadTotal = 0
    this.lastDownloadTotal = 0
    this.hasTotalsBaseline = false
    this.generation = 0
    this.enabledAt = 0
    this.lastSnapshotAt = 0
    this.hasSnapshotTime = false
    this.latestLiveSample = undefined
  }

  get pendingSize(): number {
    return this.pending.size
  }

  get activeConnectionCount(): number {
    return this.lastConnections.size
  }

  get droppedCount(): number {
    return this.droppedRecords
  }

  private addSample(sample: TrafficUsageSample): void {
    const key = trafficUsageSampleKey(sample)
    const current = this.pending.get(key)
    if (current) {
      current.upload += sample.upload
      current.download += sample.download
      current.count += sample.count
      return
    }
    if (this.pending.size >= TRAFFIC_USAGE_PENDING_LIMIT) {
      this.droppedRecords += 1
      return
    }
    this.pending.set(key, { ...sample })
  }
}
