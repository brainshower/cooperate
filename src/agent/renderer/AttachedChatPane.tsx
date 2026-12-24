import { FOCUS_RING } from './header/focusRing'
import { QuickChatPicker, paneEdge, type Entry } from './quickChat/QuickChatPicker'
import { useLayoutEffect, useRef, useState } from 'react'
import { X } from '@phosphor-icons/react'
import { useT } from '../../renderer/i18n'
import { Tooltip } from '../../renderer/ui/Tooltip'
import DockResizeHandle from '../../renderer/docking/DockResizeHandle'
import { useAppStore } from '../../renderer/stores/appStore'
import {useQuickHistory} from './quickChat/PreviousQuickChats'
import {QuickChatBody} from './quickChat/QuickChatBody'
import { attachedChatSize } from './attachedChatSize'

export function AttachedChatPane({ workspaceId, rootPath, chatId, sourcePanelId, entries, onPick, focusRequest, closing, onClose }: {
  workspaceId: string
  rootPath?: string
  chatId: string | null
  sourcePanelId: string
  entries: Entry[]
  onPick: (id:string)=>void
  focusRequest: number
  closing: boolean
  onClose: () => void
}) {
  const t = useT()
  const history = useQuickHistory(workspaceId, rootPath, chatId, true)
  const pane = useRef<HTMLElement>(null)
  const [availableWidth, setAvailableWidth] = useState(0)
  const dragStart = useRef({ width: 0, scale: 1 })
  const ratio = useAppStore(state => state.workspaces.find(workspace => workspace.id === workspaceId)?.panels[sourcePanelId]?.attachedChatRatio)
  const size = attachedChatSize(availableWidth, ratio)

  useLayoutEffect(() => {
    const element = pane.current
    const container = element?.parentElement
    const divider = element?.previousElementSibling
    if (!container || !(divider instanceof HTMLElement)) return
    const measure = () => setAvailableWidth(Math.max(0, container.clientWidth - divider.offsetWidth))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    return () => observer.disconnect()
  }, [])

  const resize = (requested: number) => {
    if (size.min === size.max) return
    const width = Math.max(size.min, Math.min(size.max, requested))
    const app = useAppStore.getState()
    const currentRatio = app.workspaces.find(workspace => workspace.id === workspaceId)?.panels[sourcePanelId]?.attachedChatRatio
    if (Math.abs(width - attachedChatSize(availableWidth, currentRatio).width) < 0.01) return
    app.setPanelAttachedChatRatio(workspaceId, sourcePanelId, width / availableWidth)
  }
  const percent = (width: number) => availableWidth ? Math.round(100 * width / availableWidth) : 0
  useLayoutEffect(() => {
    const element = pane.current
    if (!element || !focusRequest) return
    const focusComposer = () => {
      const input = Array.from(element.querySelectorAll<HTMLTextAreaElement>('textarea:not(:disabled)')).find(el=>!el.closest('.hidden'))
      if (!input) return false
      input.focus()
      return true
    }
    if (focusComposer()) return
    element.focus()
    const observer = new MutationObserver(() => {
      if (document.activeElement !== element || focusComposer()) observer.disconnect()
    })
    observer.observe(element, { subtree: true, childList: true, attributes: true, attributeFilter: ['disabled'] })
    return () => observer.disconnect()
  }, [focusRequest])
  const closeText = t('canvas:attachedChat.close')
  const status = entries.find(entry=>entry.id===chatId)?.status
  const working = status === 'working'

  return (
    <>
      <DockResizeHandle direction="horizontal" variant="pane"
        onResizeStart={() => {
          const container = pane.current?.parentElement
          const scale = container?.clientWidth ? container.getBoundingClientRect().width / container.clientWidth : 1
          dragStart.current = { width: size.width, scale: scale || 1 }
        }}
        onResize={(_delta, totalDelta) => resize(dragStart.current.width - totalDelta / dragStart.current.scale)}
        onDoubleClick={() => useAppStore.getState().setPanelAttachedChatRatio(workspaceId, sourcePanelId, undefined)}
        keyboard={{
          label: t('canvas:attachedChat.resize'),
          min: percent(size.min),
          max: percent(size.max),
          value: percent(size.width),
          onStep: direction => resize(size.width - direction * 16),
        }}
      />
      <section data-testid="quick-chat-pane" ref={pane} tabIndex={-1} data-attached-chat aria-label={t('canvas:attachedChat.title')}
        style={{ width: size.width, boxShadow:paneEdge(status) }}
        className="relative flex h-full min-h-0 min-w-0 shrink-0 flex-col overflow-hidden border-l border-subtle bg-surface-1 outline-none">
        <header className="flex h-[46px] shrink-0 items-center gap-2 border-b border-subtle pl-3 pr-1.5">
          {chatId && <QuickChatPicker entries={entries} selected={chatId} onPick={onPick}/>}
          {history.button}
          <Tooltip label={working ? t('canvas:attachedChat.closeBusy') : closeText} align="end" wrap>
            <button data-testid="quick-chat-pane-close" type="button" data-window-button aria-label={closeText} disabled={closing} aria-disabled={working || undefined}
              onClick={working ? undefined : onClose}
              className={`${FOCUS_RING} grid size-8 shrink-0 place-items-center rounded-lg text-muted hover:bg-hover hover:text-primary disabled:opacity-50 aria-disabled:opacity-50`}>
              <X aria-hidden size={15} />
            </button>
          </Tooltip>
        </header>
        {history.body}
        {rootPath && chatId
          ? entries.map(({id,readOnly})=><div key={id} className={!history.open && id===chatId?"flex min-h-0 flex-1 flex-col":"hidden"}><QuickChatBody workspaceId={workspaceId} rootPath={rootPath} chatId={id} onClose={onClose} readOnly={!!readOnly}/></div>)
          : <div className="m-auto p-2 text-xs text-muted">{t('agent:panel.noFolder')}</div>}
      </section>
    </>
  )
}
