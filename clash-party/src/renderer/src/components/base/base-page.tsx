import { Button, Divider } from '@heroui/react'
import { useAppConfig } from '@renderer/hooks/use-app-config'
import { platform } from '@renderer/utils/init'
import { isAlwaysOnTop, setAlwaysOnTop } from '@renderer/utils/ipc'
import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { RiPushpin2Fill, RiPushpin2Line } from 'react-icons/ri'
import { FiArrowLeft, FiArrowRight } from 'react-icons/fi'
import { useDesktopNavigation } from '@renderer/hooks/use-desktop-navigation'
import { useTranslation } from 'react-i18next'

interface Props {
  title?: React.ReactNode
  header?: React.ReactNode
  children?: React.ReactNode
  contentClassName?: string
}
let saveOnTop = false

const BasePage = forwardRef<HTMLDivElement, Props>((props, ref) => {
  const { t, i18n } = useTranslation()
  const chinese = i18n.language.startsWith('zh')
  const scrollRef = useRef<HTMLDivElement>(null)
  const navigation = useDesktopNavigation(scrollRef)
  const { appConfig } = useAppConfig()
  const { useWindowFrame = false } = appConfig || {}
  const [overlayWidth, setOverlayWidth] = React.useState(0)
  const [onTop, setOnTop] = useState(saveOnTop)

  const updateAlwaysOnTop = async (): Promise<void> => {
    setOnTop(await isAlwaysOnTop())
    saveOnTop = await isAlwaysOnTop()
  }

  useEffect(() => {
    if (platform !== 'darwin' && !useWindowFrame) {
      try {
        // @ts-ignore windowControlsOverlay
        const windowControlsOverlay = window.navigator.windowControlsOverlay
        setOverlayWidth(window.innerWidth - windowControlsOverlay.getTitlebarAreaRect().width)
      } catch {
        // ignore
      }
    }
  }, [useWindowFrame])

  const contentRef = useRef<HTMLDivElement>(null)
  useImperativeHandle(ref, () => {
    return contentRef.current as HTMLDivElement
  })

  return (
    <div ref={contentRef} className="w-full h-full">
      <div className="sticky top-0 z-40 h-12.25 w-full bg-background">
        <div className="app-drag p-2 flex justify-between h-12">
          {navigation && (
            <div
              className="app-nodrag flex shrink-0 gap-0.5 me-1"
              role="group"
              aria-label={chinese ? '浏览历史' : 'History'}
            >
              {(
                [
                  [-1, chinese ? '后退' : 'Back', FiArrowLeft, 'Left'],
                  [1, chinese ? '前进' : 'Forward', FiArrowRight, 'Right']
                ] as const
              ).map(([delta, label, Icon, direction]) => (
                <Button
                  key={delta}
                  isIconOnly
                  size="sm"
                  variant="light"
                  isDisabled={delta < 0 ? !navigation.back : !navigation.forward}
                  aria-label={label}
                  aria-keyshortcuts={'Alt+Arrow' + direction}
                  title={label + ' (Alt+' + (delta < 0 ? '←' : '→') + ')'}
                  onPress={() => navigation.move(delta)}
                >
                  <Icon className="text-lg" aria-hidden />
                </Button>
              ))}
            </div>
          )}
          <div className="title flex-1 min-w-0 h-full truncate whitespace-nowrap text-lg leading-8">
            {props.title}
          </div>
          <div style={{ marginRight: overlayWidth }} className="header flex gap-1 h-full">
            {props.header}
            <Button
              size="sm"
              className="app-nodrag"
              isIconOnly
              title={t('common.pinWindow')}
              variant="light"
              color={onTop ? 'primary' : 'default'}
              onPress={async () => {
                await setAlwaysOnTop(!onTop)
                await updateAlwaysOnTop()
              }}
              startContent={
                onTop ? (
                  <RiPushpin2Fill className="text-lg" />
                ) : (
                  <RiPushpin2Line className="text-lg" />
                )
              }
            />
          </div>
        </div>

        <Divider />
      </div>
      <div
        ref={scrollRef}
        className="content h-[calc(100vh-49px)] overflow-y-auto custom-scrollbar"
      >
        {props.children}
      </div>
    </div>
  )
})

BasePage.displayName = 'BasePage'
export default BasePage
