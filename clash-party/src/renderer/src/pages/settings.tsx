import { Button, Switch } from '@heroui/react'
import { useControledMihomoConfig } from '@renderer/hooks/use-controled-mihomo-config'
import BasePage from '@renderer/components/base/base-page'
import WebdavConfig from '@renderer/components/settings/webdav-config'
import GeneralConfig from '@renderer/components/settings/general-config'
import AdvancedSettings from '@renderer/components/settings/advanced-settings'
import MihomoConfig from '@renderer/components/settings/mihomo-config'
import Actions from '@renderer/components/settings/actions'
import ShortcutConfig from '@renderer/components/settings/shortcut-config'
import SiderConfig from '@renderer/components/settings/sider-config'
import SubStoreConfig from '@renderer/components/settings/substore-config'
import LocalBackupConfig from '@renderer/components/settings/local-backup-config'
import McpConfig from '@renderer/components/settings/mcp-config'
import { useTranslation } from 'react-i18next'
import { Activity, startTransition, useOptimistic, useState } from 'react'
import AdblockConfig from '@renderer/components/settings/adblock-config'
import DualCoreConfig from '@renderer/components/settings/dual-core-config'
import {
  categories,
  settingLinks,
  settingsAddress,
  settingsResults,
  type Category
} from '@renderer/hooks/desktop-navigation'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useAppConfig } from '@renderer/hooks/use-app-config'
import {
  FiSearch,
  FiActivity,
  FiCpu,
  FiGlobe,
  FiShield,
  FiSliders,
  FiWifi,
  FiSun,
  FiLayers,
  FiCommand,
  FiHardDrive,
  FiTool,
  FiInfo,
  FiChevronRight,
  FiFolder,
  FiCopy,
  FiRefreshCw
} from 'react-icons/fi'
import { patchAppConfig, openDataDirectory, copyEnv, relaunchApp } from '@renderer/utils/ipc'
import { platform, version } from '@renderer/utils/init'
import { toast } from '@renderer/components/base/toast'
import WindowsNetworkService from '@renderer/components/settings/windows-network-service'
import MihomoIcon from '@renderer/components/base/mihomo-icon'

const icons = {
  general: FiSliders,
  network: FiWifi,
  core: FiCpu,
  dns: FiGlobe,
  adblock: FiShield,
  subscriptions: FiLayers,
  traffic: FiActivity,
  appearance: FiSun,
  shortcuts: FiCommand,
  data: FiHardDrive,
  advanced: FiTool,
  about: FiInfo
} satisfies Record<Category, typeof FiSearch>

function ConnectionPreferences(): React.JSX.Element {
  const { appConfig, patchAppConfig: patch } = useAppConfig()
  const { controledMihomoConfig } = useControledMihomoConfig()
  const auto =
    appConfig?.autoConnect ??
    !!(appConfig?.sysProxy.enable || appConfig?.serviceTun || controledMihomoConfig?.tun?.enable)
  return (
    <div className="lucky-preferences">
      <label>
        启动连接方式
        <select
          value={appConfig?.startupMethod ?? 'last'}
          onChange={(e) =>
            void patch({ startupMethod: e.target.value as IAppConfig['startupMethod'] })
          }
        >
          <option value="last">上次使用</option>
          <option value="system">系统代理</option>
          <option value="tun">TUN 模式</option>
        </select>
      </label>
      <div>
        启动时自动连接
        <Switch
          size="sm"
          aria-label="启动时自动连接"
          isSelected={auto}
          onValueChange={(v) => void patch({ autoConnect: v })}
        />
      </div>
      <div>
        关闭窗口时最小化到托盘
        <Switch
          size="sm"
          aria-label="关闭窗口时最小化到托盘"
          isSelected={appConfig?.closeToTray ?? true}
          onValueChange={(v) => void patch({ closeToTray: v })}
        />
      </div>
    </div>
  )
}

function Links({
  items
}: {
  items: NonNullable<(typeof settingLinks)[Category]>
}): React.JSX.Element {
  return (
    <div className="lucky-setting-links">
      {items.map(([url, label]) => (
        <Link key={url} to={url}>
          {label}
          <FiChevronRight aria-hidden />
        </Link>
      ))}
    </div>
  )
}

const Settings: React.FC = () => {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { appConfig, mutateAppConfig } = useAppConfig()
  const [working, setWorking] = useState(false)
  const [failed, setFailed] = useState(false)

  async function changeLayout(): Promise<void> {
    setWorking(true)
    setFailed(false)
    try {
      await patchAppConfig({ classicSidebar: !appConfig?.classicSidebar })
      mutateAppConfig()
      navigate(appConfig?.classicSidebar ? '/home' : '/proxies')
    } catch {
      setFailed(true)
    } finally {
      setWorking(false)
    }
  }

  const [params] = useSearchParams()
  const selected = categories.find(([key]) => key === params.get('category'))?.[0] ?? 'general'
  const [query, showQuery] = useOptimistic(params.get('q') ?? '')
  const matched = settingsResults(query)
  const active = matched.find(({ key }) => key === selected) ?? matched[0]
  const [visited, setVisited] = useState<Set<Category>>(() => new Set())
  if (active && !visited.has(active.key)) setVisited(new Set(visited).add(active.key))

  function setQuery(value: string): void {
    startTransition(() => {
      showQuery(value)
      navigate(settingsAddress(selected, value), { replace: true })
    })
  }

  const handleError = (error: unknown): void => {
    toast.error(String(error))
  }
  return (
    <BasePage title="设置中心">
      <div className="lucky-settings">
        <aside>
          <label className="lucky-search">
            <FiSearch aria-hidden />
            <input
              type="search"
              placeholder="搜索设置"
              aria-label="搜索设置"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return
                if (e.key === 'Escape') {
                  e.preventDefault()
                  e.stopPropagation()
                  setQuery('')
                }
                if (e.key === 'Enter' && active && query.trim()) {
                  e.preventDefault()
                  navigate(active.links[0]?.[0] ?? settingsAddress(active.key, ''))
                }
              }}
            />
          </label>
          <nav aria-label="设置分类" className="custom-scrollbar">
            {matched.map(({ key, name }) => {
              const Icon = icons[key]
              return (
                <Link
                  key={key}
                  to={settingsAddress(key, query)}
                  aria-current={active?.key === key ? 'page' : undefined}
                >
                  <Icon aria-hidden />
                  {name}
                </Link>
              )
            })}
          </nav>
        </aside>
        <section className="lucky-settings-content" aria-label={active?.name ?? '搜索结果'}>
          {query.trim() && (
            <div role="status" className="lucky-settings-results">
              <span>{matched.length ? `找到 ${matched.length} 个分类` : '没有匹配的设置'}</span>
              <Button size="sm" variant="light" onPress={() => setQuery('')}>
                清空搜索
              </Button>
            </div>
          )}
          {active && <h2>{active.name}</h2>}
          {categories.map(([current]) => {
            if (!visited.has(current)) return null
            const links = settingLinks[current]
            const matchingLinks = active?.key === current && query.trim() ? active.links : []
            return (
              <Activity key={current} mode={active?.key === current ? 'visible' : 'hidden'}>
                {links && (
                  <Links
                    items={
                      matchingLinks.length
                        ? [
                            ...matchingLinks,
                            ...links.filter((link) => !matchingLinks.includes(link))
                          ]
                        : links
                    }
                  />
                )}
                {current === 'general' && (
                  <>
                    {platform === 'win32' && <ConnectionPreferences />}
                    <GeneralConfig section="general" />
                  </>
                )}
                {current === 'network' && (
                  <>
                    {platform === 'win32' && <WindowsNetworkService />}
                    <MihomoConfig />
                  </>
                )}
                {current === 'adblock' && <AdblockConfig />}
                {current === 'core' && <DualCoreConfig />}
                {current === 'appearance' && (
                  <>
                    <Button
                      size="sm"
                      variant="flat"
                      className="mx-2 mb-2"
                      isLoading={working}
                      onPress={changeLayout}
                    >
                      {appConfig?.classicSidebar
                        ? t('dashboard.useDashboard')
                        : t('dashboard.useClassic')}
                    </Button>
                    {failed && (
                      <p role="alert" className="dashboard-error">
                        {t('dashboard.layoutFailed')}
                      </p>
                    )}
                    <GeneralConfig section="appearance" />
                    <SiderConfig />
                  </>
                )}
                {current === 'subscriptions' && <SubStoreConfig />}
                {current === 'shortcuts' && (
                  <>
                    <div className="lucky-tools">
                      <Button
                        size="sm"
                        variant="flat"
                        onPress={() =>
                          void copyEnv('powershell')
                            .then(() => toast.success('已复制 PowerShell 环境变量'))
                            .catch(handleError)
                        }
                      >
                        <FiCopy />
                        复制环境变量
                      </Button>
                      <Button
                        size="sm"
                        variant="flat"
                        onPress={() => void relaunchApp().catch(handleError)}
                      >
                        <FiRefreshCw />
                        重启应用
                      </Button>
                    </div>
                    <ShortcutConfig />
                  </>
                )}
                {current === 'data' && (
                  <>
                    <div className="lucky-tools">
                      <Button
                        size="sm"
                        variant="flat"
                        onPress={() => void openDataDirectory().catch(handleError)}
                      >
                        <FiFolder />
                        打开数据目录
                      </Button>
                    </div>
                    <LocalBackupConfig />
                    <WebdavConfig />
                  </>
                )}
                {current === 'advanced' && (
                  <>
                    <AdvancedSettings />
                    <McpConfig />
                  </>
                )}
                {current === 'about' && (
                  <>
                    <div className="lucky-about">
                      <MihomoIcon />
                      <div>
                        <strong>好运加速器</strong>
                        <p>LuckyBoost · v{version}</p>
                      </div>
                    </div>
                    <div className="lucky-version-note">
                      {platform === 'win32' && (
                        <p>客户端与优化内核随专用版本更新。订阅和规则可独立更新。</p>
                      )}
                      <p>基于 Clash Party 与 Mihomo 开源项目开发</p>
                    </div>
                    <Actions />
                  </>
                )}
              </Activity>
            )
          })}
        </section>
      </div>
    </BasePage>
  )
}
export default Settings
