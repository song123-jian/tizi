import { useMemo } from 'react'
import { formatAcceleratedRate } from '../../shared/acceleratedTraffic'
import MihomoIcon from './components/base/mihomo-icon'
import { useAcceleratedTraffic } from './hooks/use-accelerated-traffic'
import { showContextMenu, triggerMainWindow } from './utils/ipc'
import { useAppConfig } from './hooks/use-app-config'
import { useControledMihomoConfig } from './hooks/use-controled-mihomo-config'

const FloatingApp: React.FC = () => {
  const { appConfig } = useAppConfig()
  const { controledMihomoConfig } = useControledMihomoConfig()
  const { sysProxy, spinFloatingIcon = true } = appConfig || {}
  const { tun } = controledMihomoConfig || {}
  const sysProxyEnabled = sysProxy?.enable
  const tunEnabled = tun?.enable

  const rate = useAcceleratedTraffic()
  const { up: upload, down: download } = rate
  const available = rate.status !== 'unavailable'

  // 根据总速率计算旋转速度
  const spinSpeed = useMemo(() => {
    const total = upload + download
    if (total === 0) return 0
    if (total < 1024) return 2
    if (total < 1024 * 1024) return 3
    if (total < 1024 * 1024 * 1024) return 4
    return 5
  }, [upload, download])

  return (
    <div className="app-drag h-screen w-screen overflow-hidden" title="加速速率">
      <div className="floating-bg border border-divider flex bg-content1 h-full w-full">
        <div className="flex shrink-0 justify-center items-center h-full aspect-square">
          <button
            type="button"
            aria-label="打开好运加速器"
            onContextMenu={(e) => {
              e.preventDefault()
              showContextMenu()
            }}
            onClick={() => {
              triggerMainWindow()
            }}
            className={`app-nodrag cursor-pointer floating-thumb ${tunEnabled ? 'bg-secondary' : sysProxyEnabled ? 'bg-primary' : 'bg-default'} hover:opacity-hover h-[calc(100%-4px)] aspect-square`}
          >
            <span
              className={spinFloatingIcon && spinSpeed > 0 ? 'floating-spin' : ''}
              style={{ animationDuration: `${6 / (spinSpeed || 1)}s` }}
            >
              <MihomoIcon className="floating-icon text-primary-foreground h-full leading-full text-[22px] mx-auto" />
            </span>
          </button>
        </div>
        <div className="flex-1 min-w-0 overflow-hidden">
          <div className="flex flex-col justify-center h-full w-full">
            <h2 className="text-end floating-text whitespace-nowrap text-[12px] mr-2 font-bold">
              ↑ {formatAcceleratedRate(upload, available)}
            </h2>
            <h2 className="text-end floating-text whitespace-nowrap text-[12px] mr-2 font-bold">
              ↓ {formatAcceleratedRate(download, available)}
            </h2>
          </div>
        </div>
      </div>
    </div>
  )
}

export default FloatingApp
