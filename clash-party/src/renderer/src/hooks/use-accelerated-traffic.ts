import { useEffect, useState } from 'react'
import { emptyAcceleratedTraffic } from '../../../shared/acceleratedTraffic'

export function useAcceleratedTraffic(): IMihomoTrafficInfo {
  const [rate, setRate] = useState<IMihomoTrafficInfo>(() => emptyAcceleratedTraffic())
  useEffect(
    () =>
      window.electron.ipcRenderer.on('mihomoTraffic', (_event, value) => {
        const next = value as IMihomoTrafficInfo
        setRate((previous) =>
          previous.up === next.up &&
          previous.down === next.down &&
          previous.status === next.status &&
          previous.upTotal === next.upTotal &&
          previous.downTotal === next.downTotal
            ? previous
            : next
        )
      }),
    []
  )
  return rate
}
