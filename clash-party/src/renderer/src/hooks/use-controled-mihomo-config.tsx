import React, { createContext, useContext, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { showError } from '@renderer/utils/error-display'
import useSWR from 'swr'
import { getControledMihomoConfig, patchControledMihomoConfig as patch } from '@renderer/utils/ipc'
import { saveAndRefreshConfig } from '@renderer/utils/save-config'

interface ControledMihomoConfigContextType {
  controledMihomoConfig: Partial<IMihomoConfig> | undefined
  mutateControledMihomoConfig: () => void
  patchControledMihomoConfig: (value: Partial<IMihomoConfig>) => Promise<boolean>
}

const ControledMihomoConfigContext = createContext<ControledMihomoConfigContextType | undefined>(
  undefined
)

export const ControledMihomoConfigProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const { t } = useTranslation()
  const { data: controledMihomoConfig, mutate: mutateControledMihomoConfig } = useSWR(
    'getControledMihomoConfig',
    () => getControledMihomoConfig()
  )

  const patchControledMihomoConfig = React.useCallback(
    (value: Partial<IMihomoConfig>): Promise<boolean> =>
      saveAndRefreshConfig(
        () => patch(value),
        () => mutateControledMihomoConfig(),
        (error) => showError(error, t('common.error.updateCoreConfigFailed'))
      ),
    [mutateControledMihomoConfig, t]
  )

  React.useEffect(() => {
    const handler = (): void => {
      mutateControledMihomoConfig()
    }
    return window.electron.ipcRenderer.on('controledMihomoConfigUpdated', handler)
  }, [mutateControledMihomoConfig])

  React.useEffect(() => {
    return window.electron.ipcRenderer.on('outboundModeSwitchFailed', (_event, message) => {
      void showError(message, t('common.error.updateCoreConfigFailed'))
    })
  }, [t])

  return (
    <ControledMihomoConfigContext.Provider
      value={{ controledMihomoConfig, mutateControledMihomoConfig, patchControledMihomoConfig }}
    >
      {children}
    </ControledMihomoConfigContext.Provider>
  )
}

export const useControledMihomoConfig = (): ControledMihomoConfigContextType => {
  const context = useContext(ControledMihomoConfigContext)
  if (context === undefined) {
    throw new Error('useControledMihomoConfig must be used within a ControledMihomoConfigProvider')
  }
  return context
}
