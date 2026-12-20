import { useTheme } from 'next-themes'
import { Suspense, lazy, useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { NavLink, NavigateFunction, useLocation, useNavigate } from 'react-router-dom'
import OutboundModeSwitcher from '@renderer/components/sider/outbound-mode-switcher'
import { Button, Divider } from '@heroui/react'
import { IoSettings } from 'react-icons/io5'
import { FiActivity, FiFolder, FiHome, FiSettings } from 'react-icons/fi'
import './assets/dashboard.css'
import routes, { useDeferredRoutePreload } from '@renderer/routes'
import { DesktopNavigation, DesktopPages } from '@renderer/hooks/use-desktop-navigation'
import { useProfileConfig } from '@renderer/hooks/use-profile-config'
import { useAppConfig } from '@renderer/hooks/use-app-config'
import { applyTheme, setNativeTheme, setTitleBarOverlay } from '@renderer/utils/ipc'
import { platform } from '@renderer/utils/init'
import { TitleBarOverlayOptions } from 'electron'
import { useTrafficLogger } from '@renderer/hooks/use-traffic-logger'
import { useDnsOverrideAutoDisabledNotice } from '@renderer/hooks/use-dns-override-notice'
import { createTourDriver, getDriver, startTourIfNeeded } from '@renderer/utils/tour'
import { hasPendingPluginFile, subscribePluginFile } from '@renderer/utils/plugin-file-open'
import 'driver.js/dist/driver.css'
import { useTranslation } from 'react-i18next'
import { DEFAULT_ENABLE_TRAFFIC_LOGGER } from '../../shared/appConfig'
import SiderItem from './components/sider/sider-item'
import MihomoIcon from './components/base/mihomo-icon'
import SudoPasswordModal from './components/base/sudo-password-modal'
import { getSiderCardByPath } from './utils/sider'
import { markInitialContentPartReady } from './utils/startup'

export { getDriver }

const siderHoverOpenDelay = 1000
const siderHoverCloseDelay = 400

const SiderCards = lazy(() => import('@renderer/components/sider/sider-cards'))

const FirstContentReady: React.FC = () => {
  const { appConfig } = useAppConfig()
  const location = useLocation()
  const sent = useRef(false)

  useEffect(() => {
    const ready = Boolean(appConfig) && location.pathname !== '/'
    if (!ready || sent.current) return
    sent.current = true
    markInitialContentPartReady('route')
  }, [appConfig, location.pathname])

  return null
}

const App: React.FC = () => {
  const { t, ready } = useTranslation()
  const { appConfig, patchAppConfig } = useAppConfig()
  const hasAppConfig = Boolean(appConfig)
  const {
    enableTrafficLogger = DEFAULT_ENABLE_TRAFFIC_LOGGER,
    appTheme = 'system',
    customTheme,
    useWindowFrame = false,
    classicSidebar = false,
    siderWidth = 250,
    disableAnimations = false,
    lastSelectedSiderCard = 'proxy',
    rememberSelectedSiderCard = false
  } = appConfig || {}
  useTrafficLogger(enableTrafficLogger)
  useDnsOverrideAutoDisabledNotice()
  const narrowWidth = platform === 'darwin' ? 70 : 60
  const [siderWidthValue, setSiderWidthValue] = useState(siderWidth)
  const siderWidthValueRef = useRef(siderWidthValue)
  const [resizing, setResizing] = useState(false)
  const resizingRef = useRef(resizing)
  const [siderHovered, setSiderHovered] = useState(false)
  const siderHoverTimerRef = useRef<number | undefined>(undefined)
  const siderPointerInsideRef = useRef(false)
  const siderCollapsed = siderWidthValue === narrowWidth
  const siderExpandedOnHover = siderCollapsed && siderHovered && !resizing
  const displayedSiderWidth = siderExpandedOnHover ? narrowWidth + 120 : siderWidthValue

  const scheduleSiderHover = (expanded: boolean): void => {
    window.clearTimeout(siderHoverTimerRef.current)
    siderHoverTimerRef.current = window.setTimeout(
      () => setSiderHovered(expanded),
      expanded ? siderHoverOpenDelay : siderHoverCloseDelay
    )
  }

  const resetSiderHoverTimer = (): void => {
    if (!siderCollapsed || resizing) return
    if (siderPointerInsideRef.current === siderExpandedOnHover) {
      window.clearTimeout(siderHoverTimerRef.current)
    } else {
      scheduleSiderHover(siderPointerInsideRef.current)
    }
  }
  useDeferredRoutePreload()
  const { setTheme, systemTheme } = useTheme()
  const navigate: NavigateFunction = useNavigate()
  const location = useLocation()
  const { profileConfig } = useProfileConfig()
  const page = <DesktopPages key={profileConfig?.current} routes={routes} />

  useEffect(() => {
    const openPluginImport = (): void => {
      navigate('/profiles')
    }
    const unsubscribe = subscribePluginFile(openPluginImport)
    if (hasPendingPluginFile()) openPluginImport()
    return unsubscribe
  }, [navigate])

  const setTitlebar = useCallback((): void => {
    if (!useWindowFrame && platform !== 'darwin') {
      const options = { height: 47 } as TitleBarOverlayOptions
      try {
        options.color = window.getComputedStyle(document.documentElement).backgroundColor
        options.symbolColor = window.getComputedStyle(document.documentElement).color
        setTitleBarOverlay(options)
      } catch {
        // ignore
      }
    }
  }, [useWindowFrame])

  useEffect(() => {
    setSiderWidthValue(siderWidth)
  }, [siderWidth])

  useEffect(() => {
    if (!hasAppConfig) return
    if (!rememberSelectedSiderCard) return
    const currentSiderCard = getSiderCardByPath(location.pathname)
    if (!currentSiderCard || currentSiderCard === lastSelectedSiderCard) return
    patchAppConfig({ lastSelectedSiderCard: currentSiderCard })
  }, [
    hasAppConfig,
    rememberSelectedSiderCard,
    lastSelectedSiderCard,
    location.pathname,
    patchAppConfig
  ])

  useEffect(() => {
    siderWidthValueRef.current = siderWidthValue
    resizingRef.current = resizing
  }, [siderWidthValue, resizing])

  useEffect(() => {
    window.clearTimeout(siderHoverTimerRef.current)
    setSiderHovered(false)
    return (): void => window.clearTimeout(siderHoverTimerRef.current)
  }, [siderCollapsed, resizing])

  const onResizeEnd = useCallback((): void => {
    if (resizingRef.current) {
      setResizing(false)
      patchAppConfig({ siderWidth: siderWidthValueRef.current })
    }
  }, [patchAppConfig])

  useEffect(() => {
    if (!ready || !hasAppConfig || !classicSidebar) return
    createTourDriver(t, navigate)
    startTourIfNeeded()
  }, [t, ready, navigate, hasAppConfig, classicSidebar])

  useEffect(() => {
    if (hasAppConfig && !classicSidebar) markInitialContentPartReady('sider')
  }, [hasAppConfig, classicSidebar])

  useEffect(() => {
    setNativeTheme(appTheme)
    setTheme(appTheme)
    setTitlebar()
  }, [appTheme, systemTheme, setTheme, setTitlebar])

  useEffect(() => {
    applyTheme(customTheme || 'default.css').then(() => {
      setTitlebar()
    })
  }, [customTheme, setTitlebar])

  useEffect(() => {
    window.addEventListener('mouseup', onResizeEnd)
    return (): void => window.removeEventListener('mouseup', onResizeEnd)
  }, [onResizeEnd])

  if (!classicSidebar) {
    const entries = [
      ['/home', t('dashboard.home', 'Home'), FiHome],
      ['/profiles', t('dashboard.subscriptions', 'Subscriptions'), FiFolder],
      ['/traffic', t('dashboard.traffic', 'Traffic'), FiActivity],
      ['/settings', t('settings.title'), FiSettings]
    ] as const
    return (
      <div className="dashboard-shell" data-motion={disableAnimations ? 'off' : undefined}>
        <nav className="dashboard-rail" aria-label={t('dashboard.navigation', 'Main navigation')}>
          <NavLink
            to="/home"
            className="dashboard-brand"
            aria-label="好运加速器"
            title="好运加速器"
          >
            <MihomoIcon aria-hidden="true" />
          </NavLink>
          <div className="dashboard-nav-items">
            {entries.map(([url, label, Icon]) => (
              <NavLink key={url} to={url} className="dashboard-nav-link" title={label}>
                <Icon aria-hidden="true" />
                <span>{label}</span>
              </NavLink>
            ))}
          </div>
        </nav>
        <main className="main dashboard-content">
          <Suspense fallback={<div className="h-full w-full bg-content1" />}>
            {page}
            <FirstContentReady />
          </Suspense>
        </main>
        {platform === 'linux' && <SudoPasswordModal />}
      </div>
    )
  }

  return (
    <div
      onMouseMove={(e) => {
        if (!resizing) return
        if (e.clientX <= 150) {
          setSiderWidthValue(narrowWidth)
        } else if (e.clientX <= 250) {
          setSiderWidthValue(250)
        } else if (e.clientX >= 400) {
          setSiderWidthValue(400)
        } else {
          setSiderWidthValue(e.clientX)
        }
      }}
      className={`w-full h-screen flex ${resizing ? 'cursor-ew-resize' : ''}`}
    >
      <div
        style={{ width: siderWidthValue }}
        className="relative z-20 h-full shrink-0"
        onPointerEnter={(event) => {
          if (event.pointerType === 'touch' || !siderCollapsed || resizing) return
          siderPointerInsideRef.current = true
          resetSiderHoverTimer()
        }}
        onPointerLeave={() => {
          siderPointerInsideRef.current = false
          resetSiderHoverTimer()
        }}
        onPointerDownCapture={() => {
          if (siderCollapsed && !resizing) {
            window.clearTimeout(siderHoverTimerRef.current)
          }
        }}
        onPointerCancelCapture={resetSiderHoverTimer}
        onClickCapture={resetSiderHoverTimer}
      >
        {siderCollapsed ? (
          <div
            style={
              {
                width: displayedSiderWidth,
                '--sider-icon-width': `${narrowWidth - 16}px`
              } as CSSProperties
            }
            data-expanded={siderExpandedOnHover}
            data-animated={!disableAnimations && !resizing}
            className="sider-rail absolute inset-y-0 left-0 h-full flex flex-col"
          >
            <div className="side sider-rail-background" aria-hidden="true" />
            <div className="app-drag flex shrink-0 items-center z-40 bg-transparent h-11.25">
              <div style={{ width: narrowWidth }} className="flex shrink-0 justify-center">
                {platform !== 'darwin' && <MihomoIcon className="h-8 leading-8 text-lg mx-px" />}
              </div>
              <span
                className="sider-item-label text-lg font-bold"
                aria-hidden={!siderExpandedOnHover}
              >
                好运加速器
              </span>
            </div>
            <Suspense fallback={<div className="min-h-0 flex-1" />}>
              <SiderCards iconOnly expanded={siderExpandedOnHover} />
            </Suspense>
            <div className="pt-2 pb-4 flex shrink-0 flex-col space-y-2">
              <div className="px-2 flex justify-center">
                <OutboundModeSwitcher iconOnly expanded={siderExpandedOnHover} />
              </div>
              <SiderItem
                title={t('common.settings')}
                route="/settings"
                icon={<IoSettings className="text-[20px]" />}
                expanded={siderExpandedOnHover}
                className="app-nodrag"
              />
            </div>
          </div>
        ) : (
          <div
            style={{ width: `${siderWidthValue}px` }}
            className="side h-full overflow-y-auto no-scrollbar"
          >
            <div className="app-drag sticky top-0 z-40 backdrop-blur bg-transparent h-12.25">
              <div
                className={`flex justify-between p-2 ${!useWindowFrame && platform === 'darwin' ? 'ml-15' : ''}`}
              >
                <div className="flex ml-1">
                  <MihomoIcon className="h-8 leading-8 text-lg mx-px" />
                  <h3 className="text-lg font-bold leading-8">好运加速器</h3>
                </div>
                <Button
                  size="sm"
                  className="app-nodrag"
                  isIconOnly
                  color={location.pathname.includes('/settings') ? 'primary' : 'default'}
                  variant={location.pathname.includes('/settings') ? 'solid' : 'light'}
                  onPress={() => {
                    navigate('/settings')
                  }}
                >
                  <IoSettings className="text-[20px]" />
                </Button>
              </div>
            </div>
            <div className="mt-2 mx-2">
              <OutboundModeSwitcher />
            </div>
            <Suspense fallback={null}>
              <SiderCards />
            </Suspense>
          </div>
        )}
      </div>

      <div
        onMouseDown={() => {
          setResizing(true)
        }}
        style={{
          position: 'fixed',
          zIndex: 50,
          left: `${displayedSiderWidth - 2}px`,
          width: '5px',
          height: '100vh',
          cursor: 'ew-resize'
        }}
        data-animated={siderCollapsed && !disableAnimations && !resizing}
        className={`sider-resize-handle ${resizing ? 'bg-primary' : ''}`}
      />
      <Divider orientation="vertical" />
      <div
        style={{ width: `calc(100% - ${siderWidthValue + 1}px)` }}
        className="main relative z-0 grow h-full overflow-y-auto"
      >
        <Suspense fallback={<div className="h-full w-full bg-content1" />}>
          {page}
          <FirstContentReady />
        </Suspense>
      </div>
      {platform === 'linux' && <SudoPasswordModal />}
    </div>
  )
}

export default function DesktopApp(): React.JSX.Element {
  return (
    <DesktopNavigation>
      <App />
    </DesktopNavigation>
  )
}
