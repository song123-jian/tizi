import type { ReactNode } from 'react'
import { FiCalendar, FiCheck, FiClock, FiGlobe, FiLayers } from 'react-icons/fi'
import { calcTraffic } from '@renderer/utils/calc'
import dayjs from '@renderer/utils/dayjs'

interface Props {
  info: Pick<IProfileItem, 'name' | 'type' | 'updated' | 'extra' | 'nodeCount'>
  isCurrent?: boolean
  actions: ReactNode
}

export default function ProfileCardContent({ info, isCurrent, actions }: Props): React.JSX.Element {
  const { extra } = info
  const used = Math.max(0, extra?.upload ?? 0) + Math.max(0, extra?.download ?? 0)
  const total = extra?.total ?? 0
  const remaining = Math.max(0, total - used)
  const percent = total > 0 ? Math.min(100, (used / total) * 100) : 0
  const expires = extra?.expire ? dayjs.unix(extra.expire) : undefined
  const days = expires?.startOf('day').diff(dayjs().startOf('day'), 'day')
  const name = /https?:\/\//i.test(info.name) ? '远程订阅' : info.name.replace(/\.ya?ml$/i, '')
  const quota = total > 0 && Number.isFinite(total)
  return (
    <article
      className="lucky-quota"
      data-level={percent > 95 ? 'danger' : percent > 80 ? 'low' : 'ok'}
    >
      <header>
        <span className="lucky-sub-symbol">
          {info.type === 'remote' ? <FiGlobe /> : <FiLayers />}
        </span>
        <h3 title={name}>{name}</h3>
        {isCurrent && (
          <span className="lucky-current">
            <FiCheck />
            使用中
          </span>
        )}
        <div className="lucky-sub-actions">{actions}</div>
      </header>
      {quota ? (
        <>
          <div className="lucky-quota-title">剩余流量</div>
          <div className="lucky-quota-value">
            <strong>{calcTraffic(remaining)}</strong>
            <span>总计 {calcTraffic(total)}</span>
          </div>
          <div
            className="lucky-meter"
            role="progressbar"
            aria-label="已用流量"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(percent)}
          >
            <i style={{ width: percent + '%' }} />
          </div>
          <div className="lucky-usage">
            <span>已用 {calcTraffic(used)}</span>
            <span>{Number(percent.toFixed(2))}%</span>
          </div>
        </>
      ) : (
        <p className="lucky-quota-missing">{info.type === 'local' ? '本地配置' : '暂无额度信息'}</p>
      )}
      <footer>
        {info.nodeCount !== undefined && (
          <span>
            <FiLayers /> {info.nodeCount} 个节点
          </span>
        )}
        {extra && (
          <span>
            <FiCalendar />
            {expires && days !== undefined
              ? expires.format('YYYY-MM-DD') +
                ' · ' +
                (days < 0 ? '已到期' : days === 0 ? '今天到期' : '剩 ' + days + ' 天')
              : '未提供到期日期'}
          </span>
        )}
        {info.updated && (
          <span title={dayjs(info.updated).format('YYYY-MM-DD HH:mm')}>
            <FiClock />
            更新于 {dayjs(info.updated).fromNow()}
          </span>
        )}
      </footer>
    </article>
  )
}
