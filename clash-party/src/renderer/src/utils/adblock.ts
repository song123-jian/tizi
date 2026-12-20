import {
  addOverrideItem,
  getOverride,
  getOverrideConfig,
  mihomoHotReloadConfig,
  removeOverrideItem,
  updateOverrideItem
} from './ipc'

export const AD_BLOCK_OVERRIDE_ID = 'luckyboost-adblock-geosite'
const AD_BLOCK_OVERRIDE_NAME = 'LuckyBoost 域名广告拦截'
const AD_BLOCK_OVERRIDE_CONTENT = '+rules:\n  - GEOSITE,category-ads-all,REJECT\n'

export interface AdblockState {
  item?: IOverrideItem
  enabled: boolean
  conflict: boolean
}

export async function getAdblockState(): Promise<AdblockState> {
  const { items } = await getOverrideConfig(true)
  const item = items.find((entry) => entry.id === AD_BLOCK_OVERRIDE_ID)
  if (!item) {
    const orphanedContent = await getOverride(AD_BLOCK_OVERRIDE_ID, 'yaml')
    return { enabled: false, conflict: orphanedContent.trim().length > 0 }
  }

  const content = await getOverride(item.id, item.ext)
  const compatible =
    item.type === 'local' &&
    item.ext === 'yaml' &&
    content.trim() === AD_BLOCK_OVERRIDE_CONTENT.trim()
  return { item, enabled: compatible && item.global === true, conflict: !compatible }
}

export async function setAdblockEnabled(enabled: boolean): Promise<AdblockState> {
  const previousState = await getAdblockState()
  if (previousState.conflict) throw new Error('管理的广告拦截覆写与现有文件不一致')
  if (previousState.enabled === enabled) return previousState

  const previous = previousState.item
  let changed = false
  let created = false
  try {
    if (previous) {
      await updateOverrideItem({ ...previous, global: enabled, updated: Date.now() })
      changed = true
    } else if (enabled) {
      await addOverrideItem({
        id: AD_BLOCK_OVERRIDE_ID,
        name: AD_BLOCK_OVERRIDE_NAME,
        type: 'local',
        ext: 'yaml',
        global: true,
        file: AD_BLOCK_OVERRIDE_CONTENT
      })
      changed = true
      created = true
    }

    const savedState = await getAdblockState()
    if (savedState.conflict || savedState.enabled !== enabled) {
      throw new Error('广告拦截设置未能写入配置')
    }
    await mihomoHotReloadConfig()
    return savedState
  } catch (error) {
    if (changed) {
      try {
        if (created) {
          await removeOverrideItem(AD_BLOCK_OVERRIDE_ID)
        } else if (previous) {
          await updateOverrideItem(previous)
        }
        await mihomoHotReloadConfig()
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], '广告拦截保存失败，恢复旧设置也失败')
      }
    }
    throw error
  }
}
