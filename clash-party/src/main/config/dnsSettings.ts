import type { DnsSettingsInput } from '../../shared/dnsSettings'
import { DEFAULT_CONTROL_DNS } from '../../shared/appConfig'
import { mihomoHotReloadConfig } from '../core/mihomoApi'
import { getAppConfig, patchAppConfig } from './app'
import { getControledMihomoConfig, patchControledMihomoConfig } from './controledMihomo'
import { durableSettingsWrite } from './settingsJournal'
import { runSettingsWrite } from './settingsWrite'

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isStringMap(value: unknown): boolean {
  return (
    value === undefined ||
    (isRecord(value) &&
      Object.entries(value).every(
        ([key, item]) =>
          key.trim().length > 0 &&
          !['__proto__', 'constructor', 'prototype'].includes(key) &&
          (typeof item === 'string' ||
            (Array.isArray(item) && item.every((entry) => typeof entry === 'string')))
      ))
  )
}

export async function saveDnsSettings(input: DnsSettingsInput): Promise<void> {
  if (
    !input ||
    !isRecord(input.dns) ||
    typeof input.useNameserverPolicy !== 'boolean' ||
    !isStringMap(input.hosts) ||
    !isStringMap(input.nameserverPolicy)
  ) {
    throw new Error('Invalid DNS settings')
  }
  await runSettingsWrite(async () => {
    const app = await getAppConfig()
    await getControledMihomoConfig()
    const applyRuntime = app.controlDns ?? DEFAULT_CONTROL_DNS
    let runtimeAttempted = false
    await durableSettingsWrite(
      async () => {
        await patchAppConfig({
          nameserverPolicy: input.nameserverPolicy,
          useNameserverPolicy: input.useNameserverPolicy
        })
        await patchControledMihomoConfig(
          {
            dns: { ...input.dns, 'nameserver-policy': input.nameserverPolicy ?? {} },
            hosts: input.hosts ?? {}
          },
          { skipHotPatch: true, deferEffects: true }
        )
        if (applyRuntime) {
          runtimeAttempted = true
          await mihomoHotReloadConfig()
        }
      },
      async () => {
        // Both exact file snapshots are restored before caches and runtime.
        await getAppConfig(true)
        await getControledMihomoConfig(true)
        if (runtimeAttempted) await mihomoHotReloadConfig()
      }
    )
  })
}
