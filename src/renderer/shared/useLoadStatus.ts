import { useEffect, useState } from 'react'
import { PANEL_READY_TIMEOUT_MS } from '../../shared/extensionData'
import type { ExtensionLoadProgress } from '../../shared/extensionLoadProgress'

/** A window that is up sooner shows no status: it would only flash. */
export const STATUS_AFTER_MS = 1_000
/** Past this it says that it takes long, and offers Reload. */
export const SLOW_AFTER_MS = PANEL_READY_TIMEOUT_MS
const TICK_MS = 500

/** How long it has been loading since `since`, and what `ask` says has arrived, while `active`. */
export function useLoadStatus(active: boolean, since: number, ask?: () => Promise<ExtensionLoadProgress | null>) {
  const [elapsed, setElapsed] = useState(0)
  const [progress, setProgress] = useState<ExtensionLoadProgress | null>(null)
  useEffect(() => {
    setProgress(null)
    setElapsed(active ? Date.now() - since : 0)
    if (!active) return
    let live = true
    const tick = (): void => {
      setElapsed(Date.now() - since)
      ask?.().then(next => { if (live) setProgress(next) }).catch(() => { /* the next tick asks again */ })
    }
    tick()
    const timer = setInterval(tick, TICK_MS)
    return () => { live = false; clearInterval(timer) }
  }, [active, since, ask])
  return { elapsed, progress }
}
