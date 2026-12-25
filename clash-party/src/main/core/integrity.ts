import manifest from '../../../resources/core-manifest.json'
import { inspectBinary, validateManifest } from '../../../scripts/core-integrity.cjs'
import { mihomoCorePath } from '../utils/dirs'

// Keep non-Windows behavior unchanged until that platform has reviewed release pins.
// A missing approval is never inferred from the currently installed binary.
export async function inspectCore(core: IAppConfig['core']) {
  if (process.platform !== 'win32') return { available: true, status: 'platform-policy-unchanged' }
  const entries = validateManifest(manifest, `win32-${process.arch}`)
  const entry = entries[core]
  if (!entry) return { available: false, status: 'unsupported-core' }
  return inspectBinary(mihomoCorePath(core), entry, process.arch)
}

export async function assertCoreAvailable(core: IAppConfig['core']): Promise<void> {
  const result = await inspectCore(core)
  if (!result.available) throw new Error(`Selected core ${core} is unavailable: ${result.status}`)
}
