// The item an extension panel shows, kept current: read once, and again
// whenever the main process says it was renamed, archived, restored, moved or
// its upgrade failed or cleared. A deleted item reads as gone at once.
import { useCallback, useEffect, useRef, useState } from 'react'
import { PANEL_READY_TIMEOUT_MS, type ExtensionItemView } from '../../shared/extensionData'
import { shownText } from '../../shared/i18n/messageError'

/** How often an item that couldn't be read is asked for again, until PANEL_READY_TIMEOUT_MS has passed:
 *  a window restored at launch may ask before its workspace has its folder. */
const READ_AGAIN_MS = 500

export type ExtensionItemState =
  | { status: 'none' }
  | { status: 'loading' }
  | { status: 'ok'; item: ExtensionItemView }
  /** `deleted` is true when it was deleted while this panel showed it. */
  | { status: 'gone'; deleted: boolean }
  /** It may well be there, but it could not be read. */
  | { status: 'failed'; error: string }

export function useExtensionItem(workspaceId: string, itemId: string | undefined): ExtensionItemState & { reread(): void } {
  const [state, setState] = useState<ExtensionItemState>(itemId ? { status: 'loading' } : { status: 'none' })
  const readNow = useRef<() => void>()
  const reread = useCallback(() => readNow.current?.(), [])
  useEffect(() => {
    readNow.current = undefined
    if (!itemId) { setState({ status: 'none' }); return }
    let live = true
    // Answers can arrive out of order; only the newest read counts.
    let latest = 0
    let again: ReturnType<typeof setTimeout> | undefined
    let until = 0
    const read = () => {
      clearTimeout(again)
      const turn = ++latest
      window.electronAPI.extensionItem(workspaceId, itemId)
        .then(item => { if (live && turn === latest) setState(item ? { status: 'ok', item } : { status: 'gone', deleted: false }) })
        .catch((error: unknown) => {
          if (!live || turn !== latest) return
          if (Date.now() < until) { again = setTimeout(read, READ_AGAIN_MS); return }
          setState(current => current.status === 'loading' ? { status: 'failed', error: shownText(error instanceof Error ? error.message : String(error)) } : current)
        })
    }
    const start = () => { until = Date.now() + PANEL_READY_TIMEOUT_MS; read() }
    readNow.current = () => { setState(current => current.status === 'failed' ? { status: 'loading' } : current); start() }
    setState({ status: 'loading' })
    start()
    const off = window.electronAPI.onExtensionItemsChanged?.(change => {
      if (change.workspaceId !== workspaceId || change.itemId !== itemId) return
      if (change.kind === 'deleted') { latest++; clearTimeout(again); setState({ status: 'gone', deleted: true }) }
      else read()
    })
    return () => { live = false; clearTimeout(again); off?.() }
  }, [workspaceId, itemId])
  // Where a missing source may be found isn't watched: the user looks for it, moves it or deletes
  // it in another app, and it is looked for again when they come back to this window (REQ-006 c4).
  const missing = state.status === 'ok' && !!state.item.sourceRows?.some(row => row.state === 'missing')
  useEffect(() => {
    if (!missing) return
    window.addEventListener('focus', reread)
    return () => window.removeEventListener('focus', reread)
  }, [missing, reread])
  return { ...state, reread }
}
