import { Button } from '@heroui/react'
import { useState } from 'react'
import useSWR from 'swr'
import { FiShield } from 'react-icons/fi'
import { windowsServiceReady, manageWindowsNetworkService } from '@renderer/utils/ipc'
import BaseConfirmModal from '../base/base-confirm-modal'

export default function WindowsNetworkService(): React.JSX.Element {
  const {
    data: ready,
    isLoading,
    mutate
  } = useSWR('windows-network-service', windowsServiceReady, { revalidateOnFocus: true })
  const [pending, setPending] = useState(false)
  const [confirmation, setConfirmation] = useState(false)
  const [message, setMessage] = useState('')
  async function run(action: 'install' | 'uninstall'): Promise<void> {
    if (pending) return
    setPending(true)
    setConfirmation(false)
    setMessage('')
    try {
      const installed = await manageWindowsNetworkService(action)
      await mutate(installed, { revalidate: false })
      setMessage(installed ? '网络服务已就绪，可直接切换 TUN。' : '网络服务已卸载。')
    } catch (error) {
      setMessage(String(error).replace(/^.*Error: /, ''))
      await mutate()
    } finally {
      setPending(false)
    }
  }
  return (
    <section className="lucky-service">
      <div className="lucky-service-head">
        <FiShield />
        <strong>TUN 网络服务</strong>
        <span>{isLoading ? '检查中' : ready ? '已就绪' : '未就绪'}</span>
      </div>
      <p>首次安装需在 Windows 中确认。安装后可用普通权限开启 TUN。</p>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          color={ready ? 'default' : 'primary'}
          isDisabled={pending || isLoading}
          isLoading={pending}
          onPress={() => void run('install')}
        >
          {ready ? '修复服务' : '安装或修复服务'}
        </Button>
        <Button
          size="sm"
          variant="light"
          isDisabled={pending}
          onPress={() => setConfirmation(true)}
        >
          卸载服务
        </Button>
      </div>
      {message && <p role="status">{message}</p>}
      {confirmation && (
        <BaseConfirmModal
          isOpen
          title="卸载网络服务"
          content="卸载后，普通权限下使用 TUN 需要重新安装服务。"
          onConfirm={() => void run('uninstall')}
          onCancel={() => setConfirmation(false)}
        />
      )}
    </section>
  )
}
