const countries: Array<[string, RegExp]> = [
  ['HK', /香港|hong[ -]?kong|(?:^|[^a-z0-9])hk(?=$|[^a-z])/i],
  ['TW', /台湾|台灣|臺灣|taiwan|taipei|台北|(?:^|[^a-z0-9])tw(?=$|[^a-z])/i],
  ['MO', /澳门|澳門|maca[ou]/i],
  ['JP', /日本|东京|東京|大阪|japan|tokyo|osaka|(?:^|[^a-z0-9])jp(?=$|[^a-z])/i],
  ['SG', /新加坡|狮城|獅城|singapore|(?:^|[^a-z0-9])sg(?=$|[^a-z])/i],
  ['KR', /韩国|韓國|首尔|首爾|korea|seoul|(?:^|[^a-z0-9])kr(?=$|[^a-z])/i],
  [
    'US',
    /美国|美國|united states|los angeles|seattle|san jose|(?:^|[^a-z0-9])us(?:a)?(?=$|[^a-z])/i
  ],
  ['GB', /英国|英國|london|united kingdom|(?:^|[^a-z0-9])(?:uk|gb)(?=$|[^a-z])/i],
  ['DE', /德国|德國|germany|frankfurt|法兰克福|(?:^|[^a-z0-9])de(?=$|[^a-z])/i],
  ['FR', /法国|法國|france|paris/i],
  ['NL', /荷兰|荷蘭|netherlands|amsterdam/i],
  ['CA', /加拿大|canada|toronto|vancouver/i],
  ['AU', /澳大利亚|澳大利亞|澳洲|australia|sydney/i],
  ['TH', /泰国|泰國|曼谷|thailand|bangkok/i],
  ['MY', /马来西亚|馬來西亞|malaysia/i],
  ['ID', /印度尼西亚|印尼|indonesia|jakarta/i],
  ['VN', /越南|vietnam/i],
  ['IN', /印度|india|mumbai/i]
]

export function nodeRegion(node: IMihomoProxy | IMihomoGroup): string {
  if (
    'all' in node ||
    ['Direct', 'Reject', 'RejectDrop', 'Pass', 'Compatible'].includes(node.type)
  ) {
    return 'policy'
  }
  const label = node.name.normalize('NFKC')
  if (
    /^[\s\p{S}\p{P}]*(?:剩余流量|剩餘流量|套餐流量|到期时间|到期時間|订阅到期|訂閱到期|公告)[\s：:：|｜]/u.test(
      label
    )
  ) {
    return 'notice'
  }
  const flag = label.match(/[\u{1F1E6}-\u{1F1FF}]{2}/u)?.[0]
  if (flag) {
    return Array.from(flag, (symbol) =>
      String.fromCharCode((symbol.codePointAt(0) ?? 0x1f1e6) - 0x1f1e6 + 65)
    ).join('')
  }
  return countries.find(([, pattern]) => pattern.test(label))?.[0] ?? 'other'
}

export function providerName(node: IMihomoProxy | IMihomoGroup): string | undefined {
  return 'provider-name' in node ? node['provider-name'] : undefined
}

export function dashboardNodeKey(node: IMihomoProxy | IMihomoGroup): string {
  return JSON.stringify([providerName(node) ?? '', node.name])
}
