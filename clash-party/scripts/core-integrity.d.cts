export interface CoreManifestEntry {
  fileName: string
  role: string
  required: boolean
  approval: string
  version: string | null
  source: string
  sha256: string | null
  capabilities: string[]
}
export interface CoreInspection {
  status: string
  available: boolean
  sha256: string | null
  architecture: string | null
}
export function validateManifest(manifest: unknown, target: string): Record<string, CoreManifestEntry>
export function inspectBinary(file: string, entry: CoreManifestEntry, arch: string): Promise<CoreInspection>
export function inspectManifest(
  manifest: unknown,
  directory: string,
  target: string,
  overrides?: Record<string, string>
): Promise<{
  schemaVersion: number
  target: string
  passed: boolean
  cores: (CoreInspection & {
    id: string
    version: string | null
    source: string
    required: boolean
    approval: string
    expectedSha256: string | null
  })[]
}>
