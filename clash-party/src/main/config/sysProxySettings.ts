import { triggerSysProxy } from '../sys/sysproxy'
import { getAppConfig, patchAppConfig } from './app'
import { runSettingsWrite } from './settingsWrite'

// Keep persistence, application and compensation in one shared ordering boundary.
export async function saveSysProxySettings(input: ISysProxyConfig): Promise<void> {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    typeof input.enable !== 'boolean' ||
    (input.mode !== undefined && !['manual', 'auto'].includes(input.mode)) ||
    (input.host !== undefined && typeof input.host !== 'string') ||
    (input.pacScript !== undefined && typeof input.pacScript !== 'string') ||
    (input.bypass !== undefined &&
      (!Array.isArray(input.bypass) || input.bypass.some((entry) => typeof entry !== 'string'))) ||
    Object.keys(input).some(
      (key) => !['enable', 'host', 'mode', 'bypass', 'pacScript'].includes(key)
    )
  ) {
    throw new Error('Invalid system proxy settings')
  }
  const patch = structuredClone(input)
  await runSettingsWrite(async () => {
    const previous = structuredClone((await getAppConfig()).sysProxy)
    await patchAppConfig({ sysProxy: patch })
    try {
      await triggerSysProxy(patch.enable)
    } catch (error) {
      // Explicit undefined values remove fields that did not exist before this save.
      const restore = Object.fromEntries(
        [...new Set([...Object.keys(previous), ...Object.keys(patch)])].map((key) => [
          key,
          previous[key]
        ])
      ) as ISysProxyConfig
      try {
        await patchAppConfig({ sysProxy: restore })
        await triggerSysProxy(previous.enable)
      } catch (restoreError) {
        throw new AggregateError(
          [error, restoreError],
          'System proxy save failed and the previous settings could not be fully restored'
        )
      }
      throw error
    }
  })
}
