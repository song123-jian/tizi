import {
  Activity,
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import {
  useLocation,
  useNavigate,
  useNavigationType,
  useRoutes,
  type Location,
  type RouteObject
} from 'react-router-dom'
import { draftPages, historyDelta, visitEntry } from './desktop-navigation'

type NavigationState = {
  back: boolean
  forward: boolean
  move: (delta: -1 | 1) => void
  scroll: Map<string, number[]>
}

const NavigationContext = createContext<NavigationState | undefined>(undefined)

export function DesktopNavigation({ children }: { children: React.ReactNode }) {
  const { key } = useLocation()
  const navigate = useNavigate()
  const action = useNavigationType()
  const [scroll] = useState(() => new Map<string, number[]>())
  const [history, setHistory] = useState({ entries: [key], index: 0 })
  const pending = useRef(false)
  const current = visitEntry(history, key, action)
  if (current !== history) setHistory(current)
  const back = current.index > 0
  const forward = current.index + 1 < current.entries.length
  useLayoutEffect(() => {
    pending.current = false
    const retained = new Set(current.entries)
    for (const entry of scroll.keys()) if (!retained.has(entry)) scroll.delete(entry)
  }, [current, scroll])
  const move = useCallback(
    (delta: -1 | 1) => {
      if (pending.current || !(delta === -1 ? back : forward)) return
      pending.current = true
      void navigate(delta)
    },
    [back, forward, navigate]
  )

  useLayoutEffect(() => {
    const previous = window.history.scrollRestoration
    window.history.scrollRestoration = 'manual'
    return () => {
      window.history.scrollRestoration = previous
    }
  }, [])

  useLayoutEffect(() => {
    const handle = (event: KeyboardEvent | MouseEvent): void => {
      if (event.defaultPrevented) return
      const delta = historyDelta(event)
      if (!delta) return
      event.preventDefault()
      if (
        event.type !== 'mousedown' &&
        !document.querySelector('[role="dialog"][aria-modal="true"],dialog[open]')
      )
        move(delta)
    }
    window.addEventListener('keydown', handle)
    window.addEventListener('mousedown', handle)
    window.addEventListener('mouseup', handle)
    return () => {
      window.removeEventListener('keydown', handle)
      window.removeEventListener('mousedown', handle)
      window.removeEventListener('mouseup', handle)
    }
  }, [move])

  const value = useMemo(() => ({ back, forward, move, scroll }), [back, forward, move, scroll])
  return <NavigationContext.Provider value={value}>{children}</NavigationContext.Provider>
}

export function useDesktopNavigation(content: React.RefObject<HTMLDivElement | null>) {
  const context = useContext(NavigationContext)
  const scroll = context?.scroll
  const { key } = useLocation()

  useLayoutEffect(() => {
    const root = content.current
    if (!root || !scroll) return
    const positions = scroll.get(key) ?? []
    const targets = (): HTMLElement[] => [
      root,
      ...Array.from(root.querySelectorAll<HTMLElement>('[data-virtuoso-scroller]'))
    ]
    // Save while scrolling. A hidden React Activity can report zero dimensions during cleanup.
    const save = (event: Event): void => {
      const index = targets().indexOf(event.target as HTMLElement)
      if (index < 0 || !root.clientHeight) return
      positions[index] = (event.target as HTMLElement).scrollTop
      scroll.set(key, positions)
    }
    const restore = (): void => {
      targets().forEach((element, i) => {
        element.scrollTop = positions[i] ?? 0
      })
    }
    restore()
    const frame = requestAnimationFrame(restore)
    root.addEventListener('scroll', save, true)
    return () => {
      cancelAnimationFrame(frame)
      root.removeEventListener('scroll', save, true)
    }
  }, [key, content, scroll])

  return context
}

function RouteEntry({ routes, at }: { routes: RouteObject[]; at: Location }) {
  return useRoutes(routes, at)
}

// Keep one instance per visited settings form. Hidden pages suspend effects and listeners.
export function DesktopPages({ routes }: { routes: RouteObject[] }) {
  const location = useLocation()
  const [forms, setForms] = useState<Map<string, Location>>(() => new Map())
  const { pathname } = location
  if (draftPages.has(pathname) && forms.get(pathname)?.key !== location.key) {
    setForms(new Map(forms).set(pathname, location))
  }
  return (
    <>
      {Array.from(forms, ([path, at]) => (
        <Activity key={path} mode={path === pathname ? 'visible' : 'hidden'}>
          <RouteEntry routes={routes} at={at} />
        </Activity>
      ))}
      {!draftPages.has(pathname) && <RouteEntry routes={routes} at={location} />}
    </>
  )
}
