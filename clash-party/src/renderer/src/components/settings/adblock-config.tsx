import { Switch } from '@heroui/react'
import SettingCard from '@renderer/components/base/base-setting-card'
import SettingItem from '@renderer/components/base/base-setting-item'
import { toast } from '@renderer/components/base/toast'
import { getAdblockState, setAdblockEnabled, type AdblockState } from '@renderer/utils/adblock'
import { useEffect, useState } from 'react'

const AdblockConfig: React.FC = () => {
  const [state, setState] = useState<AdblockState>({ enabled: false, conflict: false })
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let active = true
    void getAdblockState()
      .then((result) => {
        if (active) setState(result)
      })
      .catch((error: unknown) => {
        if (!active) return
        setState({ enabled: false, conflict: true })
        toast.error(error instanceof Error ? error.message : String(error))
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [])

  async function setEnabled(enabled: boolean): Promise<void> {
    if (busy || state.conflict) return
    setBusy(true)
    try {
      setState(await setAdblockEnabled(enabled))
      toast.success(enabled ? '广告拦截已启用' : '广告拦截已关闭')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
      const latest = await getAdblockState().catch(() => ({ enabled: false, conflict: true }))
      setState({ ...latest, conflict: latest.conflict || error instanceof AggregateError })
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingCard title="广告拦截">
      <SettingItem title="域名广告拦截" divider>
        <Switch
          size="sm"
          aria-label="启用域名广告拦截"
          isSelected={state.enabled}
          isDisabled={loading || busy || state.conflict}
          onValueChange={(enabled) => void setEnabled(enabled)}
        />
      </SettingItem>
      <div className="px-2 pt-2 text-sm text-foreground-500">
        <p>使用应用随附的 GeoSite 广告域名分类，将匹配域名导向 REJECT。</p>
        <p>此规则只在规则模式下生效，无法过滤与正常内容共用域名的广告或应用内原生广告。</p>
        {state.conflict && (
          <p role="alert" className="text-danger">
            广告拦截管理配置与文件不一致。切换已暂停，请检查全局覆写配置。
          </p>
        )}
      </div>
    </SettingCard>
  )
}

export default AdblockConfig
