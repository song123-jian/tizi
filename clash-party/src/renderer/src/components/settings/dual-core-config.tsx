import { Button, Select, SelectItem } from '@heroui/react'
import SettingCard from '@renderer/components/base/base-setting-card'
import SettingItem from '@renderer/components/base/base-setting-item'
import { toast } from '@renderer/components/base/toast'
import { useAppConfig } from '@renderer/hooks/use-app-config'
import {
  getAvailableCores,
  mihomoProxies,
  switchCore,
  testAndSwitchCore
} from '@renderer/utils/ipc'
import { useEffect, useMemo, useState } from 'react'
import { isCoreSpeedtestProxy } from '../../../../shared/dualCore'

const coreNames: Record<IAppConfig['core'], string> = {
  mihomo: 'Mihomo 稳定版',
  'mihomo-lucky': 'LuckyCore 兼容版',
  'mihomo-alpha': 'Mihomo 预览版',
  'mihomo-smart': 'Mihomo Smart',
  'mihomo-specific': '指定版本'
}

const DualCoreConfig: React.FC = () => {
  const { appConfig, mutateAppConfig } = useAppConfig()
  const [cores, setCores] = useState<IAppConfig['core'][]>([])
  const [proxies, setProxies] = useState<IMihomoProxy[]>([])
  const [first, setFirst] = useState<IAppConfig['core']>()
  const [second, setSecond] = useState<IAppConfig['core']>()
  const [proxy, setProxy] = useState('')
  const [busy, setBusy] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [proxyUnavailable, setProxyUnavailable] = useState(false)
  const [probeError, setProbeError] = useState(false)

  useEffect(() => {
    let active = true
    void Promise.allSettled([getAvailableCores(), mihomoProxies()]).then(
      ([coreResult, proxyResult]) => {
        if (!active) return
        setLoadError(coreResult.status === 'rejected')
        setProxyUnavailable(proxyResult.status === 'rejected')
        if (coreResult.status === 'fulfilled') {
          const available = coreResult.value
          setCores(available)
          const preferred =
            appConfig?.core && available.includes(appConfig.core) ? appConfig.core : available[0]
          const alternate = available.find((core) => core !== preferred)
          setFirst(preferred)
          setSecond(alternate)
        }
        if (proxyResult.status === 'fulfilled') {
          const selectable = Object.values(proxyResult.value.proxies).filter(
            (value): value is IMihomoProxy => isCoreSpeedtestProxy(value)
          )
          setProxies(selectable)
          setProxy(selectable[0]?.name ?? '')
        }
      }
    )
    return () => {
      active = false
    }
  }, [appConfig?.core])

  const canCompare =
    cores.length > 1 && first !== undefined && second !== undefined && first !== second
  const selectedProxy = useMemo(() => proxies.find((item) => item.name === proxy), [proxies, proxy])

  async function chooseCore(value: string): Promise<void> {
    if (!cores.includes(value as IAppConfig['core'])) return
    setBusy(true)
    try {
      await switchCore(value as IAppConfig['core'])
      await mutateAppConfig()
      toast.success(`已切换到${coreNames[value as IAppConfig['core']]}`)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  async function runSpeedtest(): Promise<void> {
    if (!canCompare || !first || !second || !selectedProxy || busy) return
    setBusy(true)
    setProbeError(false)
    try {
      const result = await testAndSwitchCore(
        first,
        second,
        selectedProxy.name,
        selectedProxy['provider-name']
      )
      await mutateAppConfig()
      if (result.switched) {
        toast.success(`已自动切换到${coreNames[result.selected]}`)
      } else {
        toast.info('三轮延迟测速未发现稳定的 15% 优势，已保留原内核')
      }
    } catch (error) {
      setProbeError(true)
      toast.error(error instanceof Error ? error.message : String(error))
      await mutateAppConfig()
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingCard title="双核心切换">
      <SettingItem title="当前内核" divider>
        <Select
          size="sm"
          className="w-48"
          aria-label="手动选择内核"
          selectedKeys={appConfig?.core ? [appConfig.core] : []}
          isDisabled={busy || cores.length === 0}
          onSelectionChange={(keys) => {
            const value = keys.currentKey
            if (value && value !== appConfig?.core) void chooseCore(value)
          }}
        >
          {cores.map((core) => (
            <SelectItem key={core}>{coreNames[core]}</SelectItem>
          ))}
        </Select>
      </SettingItem>
      <SettingItem title="测速内核一" divider>
        <Select
          size="sm"
          className="w-48"
          aria-label="测速内核一"
          selectedKeys={first ? [first] : []}
          isDisabled={busy || cores.length < 2}
          onSelectionChange={(keys) => {
            const value = keys.currentKey as IAppConfig['core'] | undefined
            if (!value) return
            setFirst(value)
            if (value === second) setSecond(cores.find((core) => core !== value))
          }}
        >
          {cores.map((core) => (
            <SelectItem key={core}>{coreNames[core]}</SelectItem>
          ))}
        </Select>
      </SettingItem>
      <SettingItem title="测速内核二" divider>
        <Select
          size="sm"
          className="w-48"
          aria-label="测速内核二"
          selectedKeys={second ? [second] : []}
          isDisabled={busy || cores.length < 2}
          onSelectionChange={(keys) => {
            const value = keys.currentKey as IAppConfig['core'] | undefined
            if (!value) return
            setSecond(value)
            if (value === first) setFirst(cores.find((core) => core !== value))
          }}
        >
          {cores.map((core) => (
            <SelectItem key={core}>{coreNames[core]}</SelectItem>
          ))}
        </Select>
      </SettingItem>
      <SettingItem title="测速节点" divider>
        <Select
          size="sm"
          className="w-48"
          aria-label="选择同一节点测速"
          selectedKeys={proxy ? [proxy] : []}
          isDisabled={busy || proxies.length === 0}
          onSelectionChange={(keys) => {
            if (keys.currentKey) setProxy(keys.currentKey)
          }}
        >
          {proxies.map((item) => {
            const label = item['provider-name']
              ? `${item.name} · ${item['provider-name']}`
              : item.name
            return (
              <SelectItem key={item.name} textValue={label}>
                {label}
              </SelectItem>
            )
          })}
        </Select>
      </SettingItem>
      <div className="flex flex-col gap-2 px-2 pt-2">
        <p className="text-sm text-foreground-500">
          手动切换会重启内核并中断现有连接。自动比较使用同一节点交错测试三轮 HTTP
          延迟，只有同一内核三轮延迟都降低至少 15% 时才切换，否则恢复原内核。
        </p>
        <p className="text-sm text-foreground-500">
          带宽测速使用
          speedtest.im，结果取决于浏览器当前的网络路径。比较核心吞吐时，请保持同一代理节点、连接方式和测速服务器。网页结果不会触发自动切换。
        </p>
        <Button
          as="a"
          href="https://speedtest.im/"
          target="_blank"
          rel="noopener noreferrer"
          size="sm"
          variant="flat"
          className="self-start"
          isDisabled={busy}
        >
          打开 speedtest.im 带宽测速
        </Button>
        {loadError && <p role="alert">读取可用内核失败，请重试。</p>}
        {cores.length < 2 && !loadError && (
          <p role="status">
            {cores.length === 0 ? '未检测到可用内核。' : '当前只检测到一个可用内核。'}
            安装并验证第二个兼容内核后可启用自动测速。
          </p>
        )}
        {proxies.length === 0 && !proxyUnavailable && !loadError && (
          <p role="status">当前没有可测速代理节点。DIRECT 和拒绝类出口不参与核心比较。</p>
        )}
        {proxyUnavailable && (
          <p role="status">当前核心未运行或无法读取代理节点，测速切换暂不可用。</p>
        )}
        {probeError && <p role="alert">测速失败，系统会尝试恢复测试前的内核。</p>}
        <Button
          size="sm"
          color="primary"
          className="self-start"
          isLoading={busy}
          isDisabled={!canCompare || !selectedProxy}
          onPress={() => void runSpeedtest()}
        >
          延迟测速并自动切换
        </Button>
      </div>
    </SettingCard>
  )
}

export default DualCoreConfig
