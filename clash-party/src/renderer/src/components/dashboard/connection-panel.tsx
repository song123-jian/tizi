import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import useSWR from 'swr'
import { FiActivity, FiArrowDown, FiArrowUp, FiGlobe, FiPower, FiShield } from 'react-icons/fi'
import { Link } from 'react-router-dom'
import { platform } from '@renderer/utils/init'
import world from '@renderer/assets/world-land.png'
import { useAcceleratedTraffic } from '@renderer/hooks/use-accelerated-traffic'
import OutboundModeSwitcher from '@renderer/components/sider/outbound-mode-switcher'
import {
  getDashboardConnection,
  setDashboardConnection,
  manageWindowsNetworkService,
  windowsServiceReady,
  restartCore
} from '@renderer/utils/ipc'
import { formatAcceleratedRate } from '../../../../shared/acceleratedTraffic'
import type {
  TrafficUsageLiveDimension,
  TrafficUsageLiveSample
} from '../../../../shared/trafficUsage'

function formatProbeRate(bytes: number, intervalMs: number): string {
  return formatAcceleratedRate(intervalMs > 0 ? (bytes * 1000) / intervalMs : 0)
}

function ProbeDimensionList({
  title,
  items,
  intervalMs
}: {
  title: string
  items: TrafficUsageLiveDimension[]
  intervalMs: number
}): React.JSX.Element {
  const { t } = useTranslation()
  return (
    <div className="dashboard-probe-list">
      <h4>{title}</h4>
      {items.length === 0 ? (
        <p className="dashboard-probe-empty">
          {t('dashboard.probe.noTraffic', 'No attributed traffic')}
        </p>
      ) : (
        items.slice(0, 2).map((item) => (
          <div className="dashboard-probe-row" key={item.name}>
            <span title={item.name}>{item.name}</span>
            <small>
              <span>
                <FiArrowDown aria-hidden="true" /> {formatProbeRate(item.download, intervalMs)}
              </span>
              <span>
                <FiArrowUp aria-hidden="true" /> {formatProbeRate(item.upload, intervalMs)}
              </span>
            </small>
          </div>
        ))
      )}
    </div>
  )
}

function LiveTrafficProbe({ running }: { running: boolean }): React.JSX.Element | null {
  const { t } = useTranslation()
  const [sample, setSample] = useState<TrafficUsageLiveSample>()

  useEffect(() => {
    if (!running) {
      setSample(undefined)
      return
    }
    return window.electron.ipcRenderer.on('mihomoTrafficProbe', (_event, value) => {
      setSample(value as TrafficUsageLiveSample)
    })
  }, [running])

  if (!running) return null
  const ready = Boolean(sample && sample.intervalMs > 0)

  return (
    <section
      className="dashboard-probe"
      aria-label={t('dashboard.probe.title', 'Live traffic probe')}
    >
      <header className="dashboard-probe-header">
        <strong>
          <FiActivity aria-hidden="true" />
          {t('dashboard.probe.title', 'Live traffic probe')}
        </strong>
        {ready && sample && (
          <small>
            {(sample.intervalMs / 1000).toFixed(1)}s ·{' '}
            {t('dashboard.probe.activeConnections', '{{count}} active', {
              count: sample.activeConnections
            })}
          </small>
        )}
      </header>
      {!ready || !sample ? (
        <p className="dashboard-probe-empty">
          {t('dashboard.probe.waiting', 'Waiting for a connection sample')}
        </p>
      ) : (
        <>
          <div className="dashboard-probe-columns">
            <ProbeDimensionList
              title={t('dashboard.probe.process', 'Processes')}
              items={sample.processes}
              intervalMs={sample.intervalMs}
            />
            <ProbeDimensionList
              title={t('dashboard.probe.outbound', 'Outbounds')}
              items={sample.outbounds}
              intervalMs={sample.intervalMs}
            />
          </div>
          {sample.countersReset && (
            <small className="dashboard-probe-reset" role="status">
              {t('dashboard.probe.reset', 'Core counters reset; this sample starts at zero.')}
            </small>
          )}
        </>
      )}
      <p className="dashboard-probe-note">
        {t(
          'dashboard.probe.note',
          'Estimated from core connection-counter deltas; this is not GPT response or token-generation speed.'
        )}
      </p>
    </section>
  )
}

function TrafficRates({ running }: { running: boolean }): React.JSX.Element {
  const rate = useAcceleratedTraffic()
  const available = !running || rate.status !== 'unavailable'

  return (
    <dl className="dashboard-rates" aria-label="加速速率">
      <div>
        <dt>
          <FiArrowDown aria-hidden="true" />
          加速下载
        </dt>
        <dd>{formatAcceleratedRate(running ? rate.down : 0, available)}</dd>
      </div>
      <div>
        <dt>
          <FiArrowUp aria-hidden="true" />
          加速上传
        </dt>
        <dd>{formatAcceleratedRate(running ? rate.up : 0, available)}</dd>
      </div>
    </dl>
  )
}

export default function DashboardConnectionPanel({
  node,
  profile
}: {
  node?: string
  profile?: string
}): React.JSX.Element {
  const { t } = useTranslation()
  const { data, error, mutate } = useSWR('dashboard-connection', getDashboardConnection, {
    refreshInterval: 2000,
    refreshWhenOffline: true
  })
  useEffect(() => {
    const read = (): void => {
      void mutate()
    }
    window.addEventListener('online', read)
    window.addEventListener('offline', read)
    return () => {
      window.removeEventListener('online', read)
      window.removeEventListener('offline', read)
    }
  }, [mutate])
  useEffect(
    () =>
      window.electron.ipcRenderer.on('appConfigUpdated', () => {
        void mutate()
      }),
    [mutate]
  )
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState<
    'permission' | 'restore' | 'portConflict' | 'portUnavailable' | 'starting' | 'other'
  >()
  const inFlight = useRef(false)
  const selected = data?.tun ? 'tun' : data?.system ? 'system' : (data?.preferred ?? 'system')
  const { data: serviceReady } = useSWR(
    platform === 'win32' && data?.needsRepair && selected === 'tun' && !data.tun
      ? 'windows-network-service'
      : null,
    windowsServiceReady
  )
  const serviceMissing =
    serviceReady === false && data?.needsRepair && selected === 'tun' && !data.tun
  const active = Boolean(data?.[selected])
  const connected = data?.system || data?.tun
  const state = error
    ? 'statusError'
    : !data
      ? 'loading'
      : !data.online
        ? 'offline'
        : data.coreState === 'starting'
          ? 'starting'
          : data.coreState === 'port-conflict'
            ? 'portConflict'
            : data.coreState === 'port-unavailable'
              ? 'portUnavailable'
              : !data.core
                ? 'unavailable'
                : connected
                  ? 'connected'
                  : 'disconnected'
  const states = {
    loading: t('dashboard.loading', 'Checking status'),
    starting: t('dashboard.starting', 'Starting core'),
    offline: t('dashboard.offline', 'Device offline'),
    portConflict: t('dashboard.portConflict', 'Proxy port is in use'),
    portUnavailable: t('dashboard.portUnavailable', 'Proxy port is not listening'),
    unavailable: t('dashboard.unavailable', 'Core unavailable'),
    statusError: t('dashboard.statusError', 'Unable to read connection status'),
    connected: t('dashboard.connected', 'Connected'),
    disconnected: t('dashboard.disconnected', 'Disconnected')
  }

  async function apply(target: DashboardMethod, enable: boolean, install = false): Promise<void> {
    if (inFlight.current) return
    inFlight.current = true
    setPending(true)
    setFailure(undefined)
    try {
      if (install) await manageWindowsNetworkService('install')
      await mutate(setDashboardConnection(target, enable), { revalidate: false })
    } catch (error) {
      const message = String(error)
      setFailure(
        message.includes('TUN requires permission')
          ? 'permission'
          : message.includes('could not be fully restored')
            ? 'restore'
            : message.includes('already in use')
              ? 'portConflict'
              : message.includes('not listening')
                ? 'portUnavailable'
                : message.includes('still starting')
                  ? 'starting'
                  : 'other'
      )
      await mutate().catch(() => undefined)
    } finally {
      inFlight.current = false
      setPending(false)
    }
  }

  return (
    <section
      className="dashboard-panel dashboard-connection"
      aria-labelledby="dashboard-connection-title"
      aria-busy={pending}
    >
      <header className="dashboard-section-header">
        <h2 id="dashboard-connection-title">{t('dashboard.connection', 'Connection')}</h2>
        <Link to="/network" className="dashboard-text-button">
          {t('dashboard.networkSettings', 'Network settings')}
        </Link>
      </header>
      <div className="dashboard-map">
        <img src={world} alt="" draggable={false} />
        <div className="dashboard-map-caption">
          <p data-state={state} className="dashboard-status" role="status">
            <i aria-hidden="true" />
            {states[state]}
          </p>
          <p className="dashboard-ellipsis" title={node}>
            {node || t('dashboard.noSelection', 'No node selected')}
          </p>
          {(error ||
            state === 'starting' ||
            state === 'portConflict' ||
            state === 'portUnavailable') && (
            <button
              type="button"
              className="dashboard-text-button dashboard-status-retry"
              onClick={() => void mutate()}
              disabled={pending}
            >
              {t('dashboard.retryStatus', 'Retry')}
            </button>
          )}
        </div>
      </div>
      <div
        className="dashboard-methods"
        aria-label={t('dashboard.connectionMethod', 'Connection method')}
        role="group"
      >
        {(['system', 'tun'] as const).map((option) => (
          <button
            type="button"
            key={option}
            aria-pressed={selected === option}
            disabled={pending || !data || Boolean(error)}
            onClick={() => {
              if (!data?.[option] || (data?.tun && data?.system)) void apply(option, true)
            }}
          >
            {option === 'system' ? <FiGlobe aria-hidden="true" /> : <FiShield aria-hidden="true" />}
            {option === 'system'
              ? t('dashboard.systemProxy', 'System proxy')
              : t('dashboard.tunMode', 'TUN mode')}
          </button>
        ))}
      </div>
      <button
        type="button"
        className="dashboard-connect"
        data-active={active || undefined}
        disabled={
          pending ||
          (!active &&
            (!data?.core ||
              !data.online ||
              Boolean(error) ||
              (selected === 'system' && data.proxyPortState !== 'ready')))
        }
        onClick={() => void apply(selected, !connected)}
      >
        <FiPower aria-hidden="true" />
        {pending
          ? t('dashboard.applying', 'Applying…')
          : active
            ? t('dashboard.disconnect', 'Disconnect')
            : connected
              ? t('dashboard.switchMethod', 'Switch mode')
              : t('dashboard.connect', 'Connect')}
      </button>
      {(failure || serviceMissing) && (
        <p className="dashboard-error" role="alert">
          {failure === 'permission' || (!failure && serviceMissing) ? (
            <>
              <span>{t('dashboard.tunPermission', 'Grant TUN permission before connecting.')}</span>{' '}
              {platform === 'win32' && (
                <button
                  type="button"
                  className="dashboard-text-button"
                  disabled={pending}
                  onClick={() => void apply('tun', true, true)}
                >
                  安装服务并连接
                </button>
              )}
              <Link to="/tun" className="dashboard-text-button">
                {t('dashboard.tunSettings', 'TUN settings')}
              </Link>
            </>
          ) : failure === 'restore' ? (
            t(
              'dashboard.connectionRestoreFailed',
              'Check your network settings. The previous settings could not be fully restored.'
            )
          ) : failure === 'portConflict' ? (
            t(
              'dashboard.portConflictError',
              'The proxy port is already in use. Release it and retry.'
            )
          ) : failure === 'portUnavailable' ? (
            t(
              'dashboard.portUnavailableError',
              'The proxy port is not listening. Retry or check the core configuration.'
            )
          ) : failure === 'starting' ? (
            t('dashboard.coreStartingError', 'The core is still starting. Retry in a moment.')
          ) : (
            t(
              'dashboard.connectionFailed',
              'The connection change failed. Check the selected mode and try again.'
            )
          )}
        </p>
      )}
      {!failure && !serviceMissing && (data?.needsRepair || state === 'unavailable') && (
        <button
          type="button"
          className="dashboard-text-button"
          disabled={pending}
          onClick={async () => {
            if (inFlight.current) return
            if (data?.core) {
              await apply(data.preferred ?? selected, true)
              return
            }
            inFlight.current = true
            setPending(true)
            try {
              await restartCore()
              await mutate()
            } catch {
              setFailure('other')
            } finally {
              setPending(false)
              inFlight.current = false
            }
          }}
        >
          检查并恢复连接
        </button>
      )}
      <OutboundModeSwitcher />
      <TrafficRates key={String(Boolean(data?.core))} running={Boolean(data?.core)} />
      <LiveTrafficProbe running={Boolean(data?.core)} />
      {profile && (
        <div className="dashboard-profile">
          <span>{t('dashboard.activeProfile', 'Active profile')}</span>
          <Link className="dashboard-text-button dashboard-ellipsis" title={profile} to="/profiles">
            {profile}
          </Link>
        </div>
      )}
    </section>
  )
}
