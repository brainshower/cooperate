import { useEffect, useRef, useState } from 'react'
import { useT } from '../../i18n'
import { btn } from '../../ui/Modal'

type Notice = { summary: string; change?: string }
export function UndoNotice({workspaceId, panelId, itemId, outsideChange, onShown}: {
  workspaceId: string; panelId: string; itemId: string; outsideChange: boolean
  /** Whether it is on screen, for a notice that waits for this place (LookAlikeNotice). */
  onShown?: (shown: boolean) => void
}) {
  const t = useT()
  const [notice,setNotice] = useState<Notice>()
  const [busy,setBusy] = useState(false)
  const element = useRef<HTMLDivElement>(null)
  useEffect(() => {
    setNotice(undefined)
    if (outsideChange) return
    return window.electronAPI?.onSourceUndoNotice?.(event => {
      if (event.workspaceId === workspaceId && event.itemId === itemId && event.panelId === panelId) {
        setBusy(false)
        setNotice({summary:event.summary,change:event.change})
      }
    })
  },[workspaceId,itemId,panelId,outsideChange])
  useEffect(() => {
    if (!notice || busy) return
    const timer = setTimeout(() => setNotice(undefined),8000)
    const panel = element.current?.closest('[data-extension-frame]')
    const dismiss = (event: Event) => {
      if (!(event.target instanceof Node) || !element.current?.contains(event.target)) setNotice(undefined)
    }
    for (const type of ['pointerdown','keydown','source-panel-interaction']) panel?.addEventListener(type,dismiss,true)
    return () => {
      clearTimeout(timer)
      for (const type of ['pointerdown','keydown','source-panel-interaction']) panel?.removeEventListener(type,dismiss,true)
    }
  },[notice,busy])
  const shown = !!notice && !outsideChange
  useEffect(() => { onShown?.(shown) }, [onShown, shown])
  if (!shown) return null
  const undo = async () => {
    if (!notice.change || busy) return
    setBusy(true)
    try {
      const result = await window.electronAPI.extensionItemAction({action:'undoSourceChange',workspaceId,itemId,change:notice.change}) as {ok:boolean;message:string}
      setNotice(current => current !== notice ? current : result.ok && !result.message ? undefined : {summary:result.message})
    } catch (error) {
      setNotice(current => current === notice ? {summary:error instanceof Error ? error.message : String(error)} : current)
    } finally { setBusy(false) }
  }
  return <div ref={element} role="status" data-source-undo-notice
    className="absolute bottom-3 left-1/2 z-10 flex w-max max-w-[min(345px,calc(100%-24px))] -translate-x-1/2 items-center gap-2 rounded-[10px] border border-strong bg-surface-1 p-[14px] text-[12.5px] shadow-[0_16px_40px_var(--shadow-node)]">
    <span className={notice.change ? 'text-primary' : 'text-secondary'}>{notice.summary}</span>
    {notice.change && <button type="button" className={btn.ghost} disabled={busy} onClick={() => void undo()} data-testid="extension-source-undo">{t('common:actions.undo')}</button>}
  </div>
}
