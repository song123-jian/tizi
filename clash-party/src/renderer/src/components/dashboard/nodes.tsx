import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { FiChevronRight, FiSearch, FiStar, FiZap } from 'react-icons/fi'
import { Link } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import { Virtuoso } from 'react-virtuoso'
import { mihomoChangeProxy, mihomoProxyDelay } from '@renderer/utils/ipc'
import { useAppConfig } from '@renderer/hooks/use-app-config'
import { DEFAULT_DELAY_TEST_CONCURRENCY } from '../../../../shared/appConfig'
import { dashboardNodeKey, nodeRegion, providerName } from './node-region'

type Node = IMihomoProxy | IMihomoGroup
type Row =
  { kind: 'region'; code: string; count: number; open: boolean } | { kind: 'node'; node: Node }

interface Props {
  group?: IMihomoMixedGroup
  groups?: IMihomoMixedGroup[]
  selectGroup: (name: string) => void
  refresh: () => Promise<unknown>
  storageKey: string
}

const emptyNodes: Node[] = []

export default function DashboardNodes({
  group,
  groups,
  selectGroup,
  refresh,
  storageKey
}: Props): React.JSX.Element {
  const { t, i18n } = useTranslation()
  const { appConfig, patchAppConfig } = useAppConfig()
  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [favoritesOnly, setFavoritesOnly] = useState(false)
  const [sortLatency, setSortLatency] = useState(false)
  const [favorites, setFavorites] = useState<Set<string>>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? '[]')
      return new Set(
        Array.isArray(saved) ? saved.filter((key): key is string => typeof key === 'string') : []
      )
    } catch {
      return new Set()
    }
  })
  const [delays, setDelays] = useState<Record<string, number>>({})
  const [testing, setTesting] = useState<Set<string>>(new Set())
  const [selecting, setSelecting] = useState<string>()
  const [failed, setFailed] = useState(false)
  const testingKeys = useRef(new Set<string>())
  const startedSelection = useRef(false)
  const search = useDeferredValue(query.trim().toLowerCase())
  const nodes = group?.all ?? emptyNodes
  const selectors = group?.type === 'Selector'
  const names = useMemo(
    () => new Intl.DisplayNames([i18n.resolvedLanguage ?? 'en-US'], { type: 'region' }),
    [i18n.resolvedLanguage]
  )
  const regionName = useCallback(
    (code: string): string => {
      if (code === 'policy') return t('dashboard.policy', 'Policy choices')
      if (code === 'other') return t('dashboard.other', 'Other regions')
      if (code === 'notice') return t('dashboard.notice', 'Subscription notices')
      return names.of(code) ?? code
    },
    [names, t]
  )
  const nodeDelay = useCallback(
    (node: Node): number | undefined =>
      delays[dashboardNodeKey(node)] ?? node.history.at(-1)?.delay,
    [delays]
  )

  const rows = useMemo(() => {
    const byRegion = new Map<string, Node[]>()
    for (const node of nodes) {
      const code = nodeRegion(node)
      const key = dashboardNodeKey(node)
      const label = regionName(code).toLowerCase()
      if (favoritesOnly && !favorites.has(key)) continue
      if (search && !node.name.toLowerCase().includes(search) && !label.includes(search)) continue
      const list = byRegion.get(code) ?? []
      list.push(node)
      byRegion.set(code, list)
    }
    return Array.from(byRegion.entries()).flatMap(([code, list], index): Row[] => {
      const open =
        Boolean(search) || favoritesOnly || (expanded[code] ?? (index === 0 && code !== 'notice'))
      const score = (node: Node): number => {
        const delay = nodeDelay(node)
        return delay && delay > 0 ? delay : Infinity
      }
      if (sortLatency) list.sort((first, second) => score(first) - score(second))
      return [
        { kind: 'region', code, count: list.length, open },
        ...(open ? list.map((node): Row => ({ kind: 'node', node })) : [])
      ]
    })
  }, [nodes, expanded, favoritesOnly, favorites, search, sortLatency, nodeDelay, regionName])

  useEffect(() => {
    try {
      const values = [...favorites]
      localStorage.setItem(storageKey, JSON.stringify(values))
      const profileId = storageKey.slice('dashboard-favorites:'.length)
      if (
        appConfig &&
        JSON.stringify(appConfig.trayNodes?.[profileId]?.favorites ?? []) !== JSON.stringify(values)
      ) {
        void patchAppConfig({ trayNodes: { [profileId]: { favorites: values } } })
      }
    } catch {
      // The current selection remains usable when the browser store is unavailable.
    }
  }, [favorites, storageKey, appConfig, patchAppConfig])

  function toggleRegion(code: string, isOpen: boolean): void {
    setExpanded((current) => ({ ...current, [code]: !isOpen }))
  }

  async function testNodes(targets: Node[]): Promise<void> {
    if (testingKeys.current.size > 0 || targets.length === 0) return
    const batch = targets.filter((node) => nodeRegion(node) !== 'notice')
    for (const node of batch) testingKeys.current.add(dashboardNodeKey(node))
    setTesting(new Set(testingKeys.current))
    const concurrency = Math.max(
      1,
      Math.floor(appConfig?.delayTestConcurrency || DEFAULT_DELAY_TEST_CONCURRENCY)
    )
    let cursor = 0
    await Promise.all(
      Array.from({ length: Math.min(batch.length, concurrency) }, async () => {
        while (cursor < batch.length) {
          const node = batch[cursor++]
          const key = dashboardNodeKey(node)
          let delay = 0
          try {
            delay =
              (await mihomoProxyDelay(node.name, group?.testUrl, providerName(node))).delay ?? 0
          } catch {
            // The UI distinguishes a failed test from a node waiting to be tested.
          }
          setDelays((previous) => ({ ...previous, [key]: delay }))
          testingKeys.current.delete(key)
          setTesting(new Set(testingKeys.current))
        }
      })
    )
  }

  async function choose(node: Node): Promise<void> {
    if (!group || !selectors || node.name === group.now || startedSelection.current) return
    startedSelection.current = true
    setSelecting(node.name)
    setFailed(false)
    try {
      await mihomoChangeProxy(group.name, node.name)
    } catch {
      setFailed(true)
    } finally {
      try {
        await refresh()
      } catch {
        setFailed(true)
      } finally {
        startedSelection.current = false
        setSelecting(undefined)
      }
    }
  }

  return (
    <section className="dashboard-panel dashboard-nodes" aria-labelledby="dashboard-nodes-title">
      <header className="dashboard-section-header">
        <div>
          <h2 id="dashboard-nodes-title">{t('dashboard.nodes', 'Nodes')}</h2>
          <p className="dashboard-muted dashboard-ellipsis">
            {group?.name || t('dashboard.chooseGroup', 'Choose a policy group')}
          </p>
        </div>
        <Link className="dashboard-text-button" to="/proxies">
          {t('dashboard.policies', 'Policies')}
        </Link>
      </header>
      <div className="dashboard-toolbar">
        <label className="dashboard-search">
          <FiSearch aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('dashboard.search', 'Search regions or nodes')}
            aria-label={t('dashboard.search', 'Search regions or nodes')}
          />
        </label>
        <button
          type="button"
          className="dashboard-icon-button"
          aria-pressed={favoritesOnly}
          title={t('dashboard.favorites', 'Favorites')}
          aria-label={t('dashboard.favorites', 'Favorites')}
          onClick={() => setFavoritesOnly((previous) => !previous)}
        >
          <FiStar aria-hidden="true" />
        </button>
        <button
          type="button"
          className="dashboard-icon-button"
          title={t('dashboard.testAll', 'Test group latency')}
          aria-label={t('dashboard.testAll', 'Test group latency')}
          disabled={!nodes.length || testing.size > 0}
          onClick={() => void testNodes(nodes)}
        >
          <FiZap aria-hidden="true" />
        </button>
      </div>
      <div className="dashboard-group-controls">
        <select
          aria-label={t('dashboard.chooseGroup', 'Choose a policy group')}
          value={group?.name ?? ''}
          disabled={!groups?.length || Boolean(selecting)}
          onChange={(event) => selectGroup(event.target.value)}
        >
          {groups?.map((item) => (
            <option key={item.name} value={item.name}>
              {item.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="dashboard-text-button"
          aria-pressed={sortLatency}
          onClick={() => setSortLatency((previous) => !previous)}
        >
          {t('dashboard.byLatency', 'Latency order')}
        </button>
      </div>
      {failed && (
        <p className="dashboard-error" role="alert">
          {t(
            'dashboard.switchFailed',
            'Could not switch nodes. Check the current selection and try again.'
          )}
        </p>
      )}
      {!selectors && group && (
        <p className="dashboard-list-note">
          {t('dashboard.autoPolicy', 'The core chooses the node for this policy.')}
        </p>
      )}
      {rows.length === 0 ? (
        <div className="dashboard-empty">
          <FiSearch aria-hidden="true" />
          {nodes.length ? (
            <p>{t('dashboard.noResults', 'No matching nodes')}</p>
          ) : (
            <>
              <p>{t('dashboard.noNodes', 'No nodes in this policy')}</p>
              <Link className="dashboard-text-button" to="/profiles">
                {t('dashboard.addSubscription', 'Add subscription')}
              </Link>
            </>
          )}
        </div>
      ) : (
        <Virtuoso
          className="dashboard-node-list"
          data={rows}
          computeItemKey={(_, row) =>
            row.kind === 'region' ? row.code : dashboardNodeKey(row.node)
          }
          itemContent={(_, row) => {
            if (row.kind === 'region') {
              return (
                <button
                  type="button"
                  className="dashboard-region"
                  aria-expanded={row.open}
                  disabled={Boolean(search) || favoritesOnly}
                  onClick={() => toggleRegion(row.code, row.open)}
                >
                  <FiChevronRight aria-hidden="true" />
                  <span>{regionName(row.code)}</span>
                  <small>{row.count}</small>
                </button>
              )
            }
            const { node } = row
            const key = dashboardNodeKey(node)
            const delay = nodeDelay(node)
            const waiting = testing.has(key)
            const isFavorite = favorites.has(key)
            const selected = group?.now === node.name
            return (
              <div className="dashboard-node" data-selected={selected || undefined}>
                <button
                  className="dashboard-node-name"
                  type="button"
                  title={node.name}
                  disabled={!selectors || Boolean(selecting)}
                  aria-pressed={selected}
                  onClick={() => void choose(node)}
                >
                  {node.name}
                </button>
                <button
                  type="button"
                  className="dashboard-delay"
                  data-delay={
                    delay === 0
                      ? 'failed'
                      : delay && delay > 250
                        ? 'slow'
                        : delay
                          ? 'valid'
                          : undefined
                  }
                  title={t('dashboard.testNode', 'Test node latency')}
                  aria-label={`${t('dashboard.testNode', 'Test node latency')} ${node.name}`}
                  disabled={testing.size > 0 || nodeRegion(node) === 'notice'}
                  onClick={() => void testNodes([node])}
                >
                  {waiting
                    ? t('dashboard.testing', 'Testing')
                    : delay === 0
                      ? t('dashboard.timeout', 'Timeout')
                      : delay && delay > 0
                        ? `${delay} ms`
                        : t('dashboard.untested', 'Untested')}
                </button>
                <button
                  type="button"
                  className="dashboard-icon-button dashboard-star"
                  aria-pressed={isFavorite}
                  title={t('dashboard.favorites', 'Favorites')}
                  aria-label={`${t('dashboard.favorites', 'Favorites')} ${node.name}`}
                  onClick={() =>
                    setFavorites((old) => {
                      const next = new Set(old)
                      if (next.has(key)) next.delete(key)
                      else next.add(key)
                      return next
                    })
                  }
                >
                  <FiStar aria-hidden="true" />
                </button>
              </div>
            )
          }}
        />
      )}
    </section>
  )
}
