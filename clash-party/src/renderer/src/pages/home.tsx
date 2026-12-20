import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import BasePage from '@renderer/components/base/base-page'
import DashboardConnectionPanel from '@renderer/components/dashboard/connection-panel'
import DashboardNodes from '@renderer/components/dashboard/nodes'
import { useActiveProfile } from '@renderer/hooks/use-active-profile'
import { useGroups } from '@renderer/hooks/use-groups'
import { useControledMihomoConfig } from '@renderer/hooks/use-controled-mihomo-config'

export default function Home(): React.JSX.Element {
  const { t } = useTranslation()
  const { groups, mutate } = useGroups()
  const { currentProfileItem } = useActiveProfile()
  const profileId = currentProfileItem?.id ?? 'default'
  const { controledMihomoConfig } = useControledMihomoConfig()
  const mode = controledMihomoConfig?.mode
  const availableGroups =
    mode === 'global'
      ? groups?.filter(({ name }) => name === 'GLOBAL')
      : mode === 'direct'
        ? []
        : groups
  const [selection, setSelection] = useState<{ profile: string; group: string }>()
  const group =
    (selection?.profile === profileId &&
      availableGroups?.find((item) => item.name === selection.group)) ||
    availableGroups?.find((item) => item.type === 'Selector' && item.name !== 'GLOBAL') ||
    availableGroups?.[0]

  return (
    <BasePage title={t('dashboard.home', 'Home')}>
      <div className="dashboard-home">
        <DashboardNodes
          key={JSON.stringify([profileId, group?.name])}
          group={group}
          groups={availableGroups}
          selectGroup={(name) => setSelection({ profile: profileId, group: name })}
          refresh={mutate}
          storageKey={`dashboard-favorites:${profileId}`}
        />
        <DashboardConnectionPanel node={group?.now} profile={currentProfileItem?.name} />
      </div>
    </BasePage>
  )
}
