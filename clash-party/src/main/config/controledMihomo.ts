import { readFile } from 'fs/promises'
import { existsSync } from 'fs'
import { controledMihomoConfigPath } from '../utils/dirs'
import { parse, stringify } from '../utils/yaml'
import { scheduleProfileRegeneration } from '../core/factory'
import {
  getLiveMihomoConfig,
  mihomoHotReloadConfig,
  patchMihomoConfig,
  startMihomoLogs
} from '../core/mihomoApi'
import { defaultControledMihomoConfig } from '../utils/template'
import { deepMerge } from '../utils/merge'
import { createLogger } from '../utils/logger'
import { atomicWriteFile } from '../utils/safeFile'
import { DEFAULT_CONTROL_DNS, DEFAULT_CONTROL_SNIFF } from '../../shared/appConfig'
import { getAppConfig, patchAppConfig } from './app'
import { outsideSettingsWrite, runSettingsWrite } from './settingsWrite'

const controledMihomoLogger = createLogger('ControledMihomo')

let controledMihomoConfig: Partial<IMihomoConfig> // mihomo.yaml
let systemDnsSync: Promise<void> = Promise.resolve()
const HOT_PATCH_FIELDS = new Set([
  'mixed-port',
  'socks-port',
  'port',
  'redir-port',
  'tproxy-port',
  'tun',
  'allow-lan',
  'skip-auth-prefixes',
  'lan-allowed-ips',
  'lan-disallowed-ips',
  'bind-address',
  'mode',
  'log-level',
  'ipv6',
  'sniffing',
  'tcp-concurrent',
  'find-process-mode',
  'interface-name'
])

// macOS「自动设置系统 DNS」原本只在核心启停时设置/恢复。TUN 开关只热更新运行中的核心，系统 DNS 不跟随：
// 开 TUN 后系统仍用路由器 DNS（请求绕过 TUN，拿不到 Fake IP），关 TUN 后也不恢复。
// 单独排队执行，保证快速开关时设置与恢复的先后顺序，也不让授权弹窗卡住配置写入队列。
function syncSystemDnsWithTun(enabled: boolean): Promise<void> {
  systemDnsSync = systemDnsSync.then(async () => {
    try {
      const { setPublicDNS, recoverDNS } = await import('../core/dns')
      if (enabled) await setPublicDNS()
      else await recoverDNS()
    } catch (error) {
      controledMihomoLogger.error(
        `Failed to ${enabled ? 'set' : 'recover'} system DNS after the TUN switch`,
        error
      )
    }
  })
  return systemDnsSync
}

function cloneDefaultControledMihomoConfig(): Partial<IMihomoConfig> {
  return JSON.parse(JSON.stringify(defaultControledMihomoConfig)) as Partial<IMihomoConfig>
}

export async function getControledMihomoConfig(force = false): Promise<Partial<IMihomoConfig>> {
  if (force || !controledMihomoConfig) {
    await runSettingsWrite(async () => {
      if (existsSync(controledMihomoConfigPath())) {
        const data = await readFile(controledMihomoConfigPath(), 'utf-8')
        controledMihomoConfig = parse(data) || cloneDefaultControledMihomoConfig()
      } else {
        controledMihomoConfig = cloneDefaultControledMihomoConfig()
        try {
          await atomicWriteFile(controledMihomoConfigPath(), stringify(controledMihomoConfig), {
            encoding: 'utf8'
          })
        } catch (error) {
          controledMihomoLogger.error('Failed to create mihomo.yaml file', error)
        }
      }

      // 确保配置包含所有必要的默认字段，处理升级场景
      controledMihomoConfig = deepMerge(cloneDefaultControledMihomoConfig(), controledMihomoConfig)

      // 清理端口字段中的 NaN 值，恢复为默认值
      const portFields = ['mixed-port', 'socks-port', 'port', 'redir-port', 'tproxy-port'] as const
      for (const field of portFields) {
        if (
          typeof controledMihomoConfig[field] !== 'number' ||
          Number.isNaN(controledMihomoConfig[field])
        ) {
          controledMihomoConfig[field] = defaultControledMihomoConfig[field]
        }
      }
    })
  }
  if (typeof controledMihomoConfig !== 'object')
    controledMihomoConfig = cloneDefaultControledMihomoConfig()
  return controledMihomoConfig
}

export async function patchControledMihomoConfig(
  patch: Partial<IMihomoConfig>,
  options: { skipHotPatch?: boolean; deferEffects?: boolean } = {}
): Promise<void> {
  await runSettingsWrite(async () => {
    for (const field of [
      'mixed-port',
      'socks-port',
      'port',
      'redir-port',
      'tproxy-port'
    ] as const) {
      const value = patch[field]
      if (
        field in patch &&
        (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 65535)
      ) {
        throw new Error(`Invalid ${field}, expected an integer from 0 to 65535`)
      }
    }
    await getControledMihomoConfig()
    const appConfig = await getAppConfig()
    const {
      controlDns = DEFAULT_CONTROL_DNS,
      controlSniff = DEFAULT_CONTROL_SNIFF,
      controlDnsBeforePause,
      autoSetDNS = true
    } = appConfig
    const nextConfig = JSON.parse(
      JSON.stringify(controledMihomoConfig || cloneDefaultControledMihomoConfig())
    ) as Partial<IMihomoConfig>
    const previousConfig = JSON.parse(JSON.stringify(nextConfig)) as Partial<IMihomoConfig>
    const nextPatch = JSON.parse(JSON.stringify(patch)) as Partial<IMihomoConfig>
    // JSON 序列化会丢掉值为 undefined 的键，而这里 undefined 表示「删除该键」，需要补回
    for (const key of Object.keys(patch)) {
      if ((patch as Record<string, unknown>)[key] === undefined) {
        ;(nextPatch as Record<string, unknown>)[key] = undefined
      }
    }
    let restoreDnsState = false

    // 当模式从 direct 切换到 rule/global 时，恢复之前保存的 DNS 状态
    const currentMode = nextConfig.mode
    const newMode = nextPatch.mode
    const modeChanged = typeof newMode === 'string' && newMode !== currentMode
    if (
      currentMode === 'direct' &&
      newMode &&
      newMode !== 'direct' &&
      controlDnsBeforePause !== undefined
    ) {
      restoreDnsState = true
    }

    const wasTunEnabled = nextConfig.tun?.enable === true

    if (nextPatch.hosts) {
      nextConfig.hosts = nextPatch.hosts
    }
    const replaceNameserverPolicy = Object.prototype.hasOwnProperty.call(
      nextPatch.dns || {},
      'nameserver-policy'
    )
    deepMerge(nextConfig, nextPatch)
    if (replaceNameserverPolicy) {
      nextConfig.dns = nextConfig.dns || {}
      nextConfig.dns['nameserver-policy'] = nextPatch.dns?.['nameserver-policy'] ?? {}
    }

    // 从不接管状态恢复
    if (controlDns) {
      // 确保 DNS 配置包含所有必要的默认字段，特别是新增的 fallback 等
      nextConfig.dns = deepMerge(
        cloneDefaultControledMihomoConfig().dns || {},
        nextConfig.dns || {}
      )
    }
    if (controlSniff && !nextConfig.sniffer) {
      nextConfig.sniffer = cloneDefaultControledMihomoConfig().sniffer
    }

    await atomicWriteFile(controledMihomoConfigPath(), stringify(nextConfig), { encoding: 'utf8' })
    controledMihomoConfig = nextConfig
    if (options.deferEffects) return
    // 优先对运行中内核立刻进行热更新，再将完整运行配置重生成放到后台串行落盘，
    // 避免订阅解析与 JS 覆写阻塞开关响应；若 patch 触发了重启，prepareCore 已重新生成配置。
    let restarted = false
    const requiresReload =
      Object.keys(nextPatch).some(
        (key) => !HOT_PATCH_FIELDS.has(key) || nextPatch[key] === undefined
      ) || Object.keys(nextPatch.tun ?? {}).some((key) => key !== 'enable')
    let runtimeAttempted = false
    try {
      if (restoreDnsState) {
        await patchAppConfig({
          controlDns: controlDnsBeforePause,
          controlDnsBeforePause: undefined
        })
      }
      if (!options.skipHotPatch) {
        runtimeAttempted = true
        if (requiresReload) {
          await mihomoHotReloadConfig()
          restarted = true
        } else {
          restarted = (await patchMihomoConfig(nextPatch)) === true
        }
        if (modeChanged) {
          const liveConfig = await getLiveMihomoConfig()
          if (liveConfig.mode !== newMode) {
            throw new Error(
              `Mode switch was not applied: requested ${newMode}, live ${liveConfig.mode}`
            )
          }
        }
      }
    } catch (error) {
      const rollbackErrors: unknown[] = []
      let persistedConfigRestored = false
      try {
        await atomicWriteFile(controledMihomoConfigPath(), stringify(previousConfig), {
          encoding: 'utf8'
        })
        controledMihomoConfig = previousConfig
        persistedConfigRestored = true
      } catch (rollbackError) {
        rollbackErrors.push(rollbackError)
      }
      if (restoreDnsState) {
        try {
          await patchAppConfig({
            controlDns: appConfig.controlDns,
            controlDnsBeforePause: appConfig.controlDnsBeforePause
          })
        } catch (rollbackError) {
          rollbackErrors.push(rollbackError)
        }
      }
      if (persistedConfigRestored && runtimeAttempted) {
        try {
          if (requiresReload) {
            await mihomoHotReloadConfig()
          } else {
            const previousPatch = Object.fromEntries(
              Object.keys(nextPatch).map((key) => [key, previousConfig[key]])
            ) as Partial<IMihomoConfig>
            await patchMihomoConfig(previousPatch)
          }
          if (modeChanged) {
            const liveConfig = await getLiveMihomoConfig()
            if (liveConfig.mode !== previousConfig.mode) {
              throw new Error(
                `Mode rollback was not applied: expected ${previousConfig.mode}, live ${liveConfig.mode}`
              )
            }
          }
        } catch (rollbackError) {
          rollbackErrors.push(rollbackError)
        }
      }
      if (rollbackErrors.length > 0) {
        throw new AggregateError(
          [error, ...rollbackErrors],
          'Settings save failed and the previous settings could not be fully restored'
        )
      }
      throw error
    }
    if (!restarted) {
      outsideSettingsWrite(scheduleProfileRegeneration)
    }

    // 与核心启停一致：开启时按设置改为公共 DNS，关闭时总是恢复（没有改过时 recoverDNS 什么也不做）
    const tunEnabled = nextConfig.tun?.enable === true
    if (tunEnabled !== wasTunEnabled && (!tunEnabled || autoSetDNS)) {
      void outsideSettingsWrite(() => syncSystemDnsWithTun(tunEnabled))
    }

    // log-level 改变时重连日志 WebSocket，使新等级立刻生效
    if (nextPatch['log-level']) {
      try {
        await startMihomoLogs()
      } catch (error) {
        controledMihomoLogger.warn('Failed to restart log stream after log-level change', error)
      }
    }

    try {
      const { scheduleRuntimeConfigUpload } = await import('../resolve/gistApi')
      outsideSettingsWrite(scheduleRuntimeConfigUpload)
    } catch (error) {
      controledMihomoLogger.warn('Failed to schedule runtime config Gist sync', error)
    }
  })
}
