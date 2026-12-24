import { FOCUS_RING } from './header/focusRing'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChatCircle, FileText, Kanban, PuzzlePiece, TreeStructure, Cube } from '@phosphor-icons/react'
import { activeDockPanelId, collectPanelIds } from '../../shared/collectPanelIds'
import { examples, type StartingPoint } from '../../shared/startingPoints'
import { useT } from '../../renderer/i18n'
import { getCanvasSnapshotForPanel, resolvePanelLocation } from '../../renderer/lib/workspace/canvasAccess'
import { useAppStore } from '../../renderer/stores/appStore'
import type { ChatComposerProps } from '../../renderer/chat/ChatComposer'
import { useReplyCards, useReplyCardsStore } from './replyCardsStore'

const icons = {
  map: [TreeStructure, 'var(--panel-map)'],
  board: [Kanban, 'var(--panel-kanban)'],
  artifact: [Cube, 'var(--panel-artifact)'],
  extension: [PuzzlePiece, 'var(--panel-extension)'],
  document: [FileText, 'var(--panel-editor)'],
  chat: [ChatCircle, 'rgb(var(--agent-rgb))'],
} as const

// Only the screen knows its live canvas positions. Main resolves ids against
// the current workspace index, so stale panels cannot supply a name.
function nearby(workspaceId: string, panelId?: string): string[] {
  if (!panelId) return []
  const location = resolvePanelLocation(workspaceId, panelId)
  if (location?.kind !== 'canvas') return []
  const nodes = Object.values(getCanvasSnapshotForPanel(location.canvasPanelId)?.nodes ?? {})
  const self = nodes.find(n => collectPanelIds(n.dockLayout).includes(panelId))
  if (!self) return []
  const panels = useAppStore.getState().workspaces.find(w => w.id === workspaceId)?.panels
  const distance = (node: typeof self) => Math.hypot(
    node.origin.x - self.origin.x + (node.size.width - self.size.width) / 2,
    node.origin.y - self.origin.y + (node.size.height - self.size.height) / 2)
  return nodes.filter(n => n !== self).sort((a,b) => distance(a) - distance(b)).flatMap(n => {
    const panel = panels?.[activeDockPanelId(n.dockLayout) ?? '']
    return panel?.mapId ?? panel?.boardId ?? panel?.artifactId ?? panel?.extensionItemId ?? panel?.filePath ?? []
  })
}

function wording({ text, target, secondary }: StartingPoint) {
  if (!target) return text
  const index = text.indexOf(target)
  const rest = text.slice(index + target.length)
  return <>{text.slice(0, index)}<span className="text-primary">{target}</span>
    {secondary ? <>{rest.slice(0, -secondary.length)}<span className="text-primary">{secondary}</span></> : rest}</>
}

type Props = Pick<ChatComposerProps, 'draft' | 'onChange' | 'onPromptModeChange' | 'promptMode' | 'textareaRef'> & {
  workspaceId: string
  panelId?: string
  chatKey: string
}

export function StartingPoints({ workspaceId, panelId, chatKey, draft, onChange, promptMode, onPromptModeChange, textareaRef }: Props) {
  const t = useT()
  const [points, setPoints] = useState(examples)
  const [pick, setPick] = useState<{ point: StartingPoint; value: string; cardId?: string }>()
  const cards = useReplyCards(chatKey)
  const card = cards.find(c => c.id === pick?.cardId)
  const request = useRef(0)
  const started = useRef(false)
  const unchanged = pick && (pick.cardId ? card?.reply === pick.value && !draft : draft === pick.value)
  useLayoutEffect(() => {
    if (pick) started.current = true
    if (!pick || pick.cardId) return
    const box = textareaRef?.current
    box?.focus()
    box?.setSelectionRange(box.value.length, box.value.length)
  }, [pick, textareaRef])
  useEffect(() => {
    let active = true
    started.current = false
    const invalidate = () => { request.current++ }
    setPoints(examples())
    const current = chatKey.startsWith('cate-direct:') ? chatKey.slice('cate-direct:'.length) : undefined
    void window.electronAPI?.agentStartingPointsGet?.(workspaceId, panelId, nearby(workspaceId, panelId), current)
      .then(lines => { if (active && !started.current && lines.length) setPoints(lines.slice(0, 4)) })
      .catch(() => {})
    return () => { active = false; invalidate() }
  }, [workspaceId, panelId, chatKey])
  useEffect(() => { if (draft) started.current = true; request.current++ }, [draft, workspaceId, panelId, chatKey])

  async function choose(point: StartingPoint) {
    started.current = true
    const token = ++request.current
    const quote = point.quoteChatId
      ? await window.electronAPI.agentStartingPointQuote(workspaceId, point.quoteChatId).catch(() => undefined)
      : undefined
    if (request.current !== token) return
    const store = useReplyCardsStore.getState()
    const value = [!unchanged && card?.reply, !unchanged && draft, point.text].filter(Boolean).join('\n')
    if (pick?.cardId) store.remove(chatKey, pick.cardId)
    if (point.mode || (promptMode === 'extension' && pick?.point.mode)) void onPromptModeChange?.(point.mode ? 'extension' : null)
    const cardId = quote ? store.add(chatKey, { quote, sourceMessageId: null }) : undefined
    if (cardId) store.setReply(chatKey, cardId, value)
    onChange(cardId ? '' : value)
    setPick({ point, value, cardId })
  }

  return <div className="flex-1 min-h-0 flex flex-col overflow-y-auto px-3 pb-2">
    <div data-reading-column className="mt-auto w-full">
      <h2 className="ml-3 mb-3.5 text-[21px] font-semibold text-primary">{t('agent:emptyState.title')}</h2>
      <div className="mb-1.5 flex flex-col gap-0.5">
        {points.map((point, index) => {
          const [Icon, color] = icons[point.kind]
          const selected = !!unchanged && pick?.point === point
          return <button key={index} type="button" data-starter={point.mode ?? point.kind}
            aria-pressed={selected}
            className={`${FOCUS_RING} flex items-start text-left gap-3 px-3 py-2.5 rounded-lg text-[15px] leading-[1.45] text-secondary ${selected ? 'bg-surface-2' : 'hover:bg-hover'}`}
            style={selected ? { boxShadow: 'inset 0 0 0 1px var(--border-strong)' } : undefined}
            onMouseDown={event => event.preventDefault()} onClick={() => void choose(point)}>
            <Icon size={18} color={color} className="shrink-0 mt-0.5" aria-hidden />
            <span className="min-w-0 break-words">{wording(point)}</span>
          </button>
        })}
      </div>
    </div>
  </div>
}
