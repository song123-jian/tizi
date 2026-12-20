export type HistoryWindow = { entries: string[]; index: number }

export function visitEntry(
  history: HistoryWindow,
  key: string,
  action: 'PUSH' | 'POP' | 'REPLACE'
): HistoryWindow {
  const { entries, index } = history
  if (entries[index] === key) return history
  if (action === 'PUSH') return { entries: [...entries.slice(0, index + 1), key], index: index + 1 }
  if (action === 'REPLACE') {
    const replaced = entries.slice()
    replaced[index] = key
    return { entries: replaced, index }
  }
  const target = entries.indexOf(key)
  // A fresh renderer cannot assume the previous document belonged to this app.
  return target < 0 ? { entries: [key], index: 0 } : { entries, index: target }
}

export function historyDelta(
  input:
    | Pick<KeyboardEvent, 'key' | 'altKey' | 'ctrlKey' | 'shiftKey' | 'metaKey' | 'isComposing'>
    | Pick<MouseEvent, 'button'>
): -1 | 0 | 1 {
  if ('button' in input) return input.button === 3 ? -1 : input.button === 4 ? 1 : 0
  if (!input.altKey || input.ctrlKey || input.shiftKey || input.metaKey || input.isComposing)
    return 0
  return input.key === 'ArrowLeft' ? -1 : input.key === 'ArrowRight' ? 1 : 0
}

export const draftPages = new Set([
  '/settings',
  '/dns',
  '/sysproxy',
  '/tun',
  '/sniffer',
  '/mihomo',
  '/profiles'
])

export const categories = [
  [
    'general',
    '常规设置',
    '启动 开机 默认 语言 自动连接 关闭窗口 最小化 托盘 静默 动画 硬件加速 GitHub'
  ],
  [
    'network',
    '连接与网络',
    '系统代理 TUN 虚拟网卡 安装 卸载 服务 WLAN SSID Wi-Fi 热重载 自动关闭连接'
  ],
  ['core', '双核心', 'Mihomo LuckyCore 内核 端口 自动选择 切换 故障回退 测速 排空'],
  ['dns', 'DNS 与分流', '域名 解析 服务器 路由 规则 覆写 资源 嗅探 fake-ip hosts'],
  ['adblock', '广告拦截', '过滤 阻止 放行 白名单 黑名单 adblock'],
  ['subscriptions', '订阅管理', '自动更新 导入 节点 配置 sub-store'],
  ['traffic', '流量与诊断', '流量统计 上传 下载 速率 实时连接 内核日志 网络信息'],
  ['appearance', '外观与主题', '背景 配色 深色 浅色 图标 悬浮窗 布局 侧边栏 托盘 字号 经典'],
  ['shortcuts', '快捷操作', '热键 快捷键 组合键 环境变量 复制 重启'],
  ['data', '数据管理', 'WebDAV 备份 还原 恢复 目录 文件夹'],
  ['advanced', '高级设置', 'MCP 扩展 调试 自动退出 应用日志 环境变量'],
  ['about', '关于软件', '版本 更新 重置 退出 引导 快照 许可']
] as const

export type Category = (typeof categories)[number][0]
type SettingLink = [path: string, label: string, keywords?: string]

export const settingLinks: Partial<Record<Category, SettingLink[]>> = {
  network: [
    ['/sysproxy', '系统代理'],
    ['/tun', 'TUN 配置', '虚拟网卡']
  ],
  core: [['/mihomo', 'Mihomo 内核参数', '端口']],
  dns: [
    ['/dns', 'DNS 设置', '域名 解析 服务器 hosts fake-ip'],
    ['/rules', '分流规则', '路由'],
    ['/resources', '外部资源'],
    ['/override', '配置覆写'],
    ['/sniffer', '流量嗅探']
  ],
  subscriptions: [
    ['/profiles', '订阅中心', '导入 更新'],
    ['/proxies', '节点管理'],
    ['/substore', 'Sub-Store']
  ],
  traffic: [
    ['/traffic', '流量统计', '上传 下载 速率'],
    ['/connections', '实时连接'],
    ['/logs', '内核日志'],
    ['/network', '网络信息']
  ]
}

export function settingsResults(query: string) {
  const terms = query.toLowerCase().trim().split(/\s+/)
  const matches = (text: string): boolean =>
    terms.every((word) => text.toLowerCase().includes(word))
  return categories.flatMap(([key, name, aliases]) => {
    const links = (settingLinks[key] ?? []).filter(([, label, words]) =>
      matches(label + ' ' + (words ?? ''))
    )
    return matches(name + ' ' + aliases) || links.length ? [{ key, name, links }] : []
  })
}

export function settingsAddress(category: Category, query: string): string {
  const params = new URLSearchParams({ category })
  if (query) params.set('q', query)
  return '/settings?' + params.toString()
}
