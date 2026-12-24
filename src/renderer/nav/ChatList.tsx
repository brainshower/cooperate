// The sidebar's chat list: voice conversations and typed chats together, as
// Pinned then Recents, or grouped by kind (Voice, then Chats). A row shows the
// chat's state (a dot, and a "needs you" chip), its title, and, on hover, when
// its last message was. Clicking a typed chat opens it (Option-click as a tab);
// clicking a voice conversation opens it in the Voice view, where it stays: it
// has no window. Right-click (or Shift-F10) opens the row menu. Typed rows drag
// onto a canvas, the tab bar or an Agent window, and pinned rows drag to reorder.
// A voice row carries a microphone at its right edge: a faint mark at rest,
// the continue control on hover or focus (always, on the current conversation,
// the one the voice key continues). The control is the continue key by mouse;
// while its recording runs it is that recording's Send, and every other
// microphone control hides until the recording is sent or cancelled. Only the
// watched conversation's row is drawn as current while the Voice view is visible.
import { actorMenuColor } from '../sidebar/workspaceColors'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUp, CaretRight, LockSimple, Microphone, PushPin, X } from '@phosphor-icons/react'
import type { Chat } from '../../shared/types'
import type { AgentOverview } from '../../shared/agentOverview'
import { nativeActorId } from '../../shared/nativeActorId'
import { chatLastMessageAt } from '../../shared/chatListOrder'
import { rollUpChatTone, type ChatRowTone } from '../../shared/chatRowStatus'
import { useAppStore } from '../stores/appStore'
import { useSidebarLayout, useUIStore } from '../stores/uiStore'
import { isPanelChat, useChatsStore } from '../stores/chatsStore'
import { useAgentOverviews } from '../stores/agentOverviewStore'
import { usePause } from '../stores/pauseStore'
import { dismissNeedsYou } from '../interrupts/interruptStore'
import { subAgentPauseControl } from '../../agent/renderer/sections/AgentDetailsRow'
import type { PauseState } from '../../shared/teams'
import { openChat } from '../lib/agent/openChat'
import { getPreferredWorkspaceCanvasPanelId } from '../lib/workspace/canvasAccess'
import { beginChatDrag, endChatDrag, useChatDragState } from '../drag/chatDragState'
import { useCateAgentWs } from '../../agent/renderer/agentChatStore'
import { conversationTitle } from '../../agent/renderer/voice/conversationTitle'
import { runVoiceAction, voiceController } from '../voice/voiceRuntime'
import { Tooltip } from '../ui/Tooltip'
import { chatGroupingForRoot } from '../../shared/navSidebar'
import { useNavStore } from './navStore'
import { openConversation } from '../../agent/renderer/voice/stackActions'
import { recordingClock, useNavVoiceRecording, VOICE_SEND_CLASS } from './voiceRecording'
import { SpawnWorkersDialog } from '../dialogs/SpawnWorkersDialog'
import { formatTime } from '../../agent/renderer/chatShared'
import { useT } from '../i18n'
import { StatusDot } from '../../agent/renderer/status/StatusDot'
import { chatRows, type ChatRow } from './chatRows'
import { ArchivedChatsList } from './ArchivedChatsList'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { type ChatQuestion, chatMenuItems, renameChat, runChatMenuAction, setChatPin } from './chatMenu'
import { moveRowFocus } from './rowFocus'
import { useRovingRows } from './useRovingRows'
import { showHostContextMenu, useHostWindow } from '../lib/hostWindow'

const NO_CHATS: Chat[] = []
/** What a pinned voice row drags as: read by nothing but the pin reorder. */
const PIN_DRAG_MIME = 'application/cate-chat-pin'


function ToneDot({ tone }: { tone: ChatRowTone | null }) {
  const t = useT()
  if (!tone) return <span className="w-[7px] flex-none" aria-hidden />
  const label = tone === 'working' ? t('workspace:sidebar.nav.status.working') : tone === 'failed' ? t('workspace:sidebar.nav.status.failed') : t('workspace:sidebar.nav.status.needsYou')
  return <span data-chat-tone={tone} role="img" aria-label={label} className="inline-flex flex-none" data-testid={tone == null ? undefined : 'chat-tone'}><StatusDot status={tone === 'needs-you' ? 'needs-input' : tone} /></span>
}

function RenameInput({ title, onDone }: { title: string; onDone: (title: string | null) => void }) {
  const t = useT()
  const [value, setValue] = useState(title)
  const ref = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  const finish = (next: string | null) => { if (done.current) return; done.current = true; onDone(next) }
  useEffect(() => { ref.current?.focus(); ref.current?.select() }, [])
  return (
    <input
      ref={ref}
      data-chat-rename
      aria-label={t('workspace:sidebar.nav.chatMenu.renameLabel')}
      value={value}
      maxLength={200}
      onChange={(event) => setValue(event.currentTarget.value)}
      onClick={(event) => event.stopPropagation()}
      onBlur={() => finish(value)}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === 'Enter') { event.preventDefault(); finish(value) }
        if (event.key === 'Escape') { event.preventDefault(); finish(null) }
      }}
      className="min-w-0 flex-1 rounded-[5px] border border-strong bg-surface-0 px-[6px] py-px text-[13px] text-primary outline-none" data-testid="chat-rename"
    />
  )
}

interface RowProps {
  chat: Chat
  tone: ChatRowTone | null
  nested?: boolean
  /** A voice conversation: it has the right-edge slot. */
  voice?: boolean
  /** The conversation visible in the Voice view. */
  current?: boolean
  activeAgent?: boolean
  /** The faint microphone that marks a voice row (mixed list and search). */
  marker?: boolean
  /** Grouped by kind: a pinned row says so with a pin. */
  pinGlyph?: boolean
  /** Seconds of the recording that continues this conversation, while it runs. */
  sending?: number
  /** A recording that is not this row's runs: no continue control. */
  controlHidden?: boolean
  onContinue?: (chat: Chat, current: boolean) => void
  workers?: number
  expanded?: boolean
  renaming: boolean
  dropEdge: 'before' | 'after' | null
  paused?: boolean
  onDismiss?: () => void
  onOpen: (chat: Chat, asTab: boolean) => void
  onMenu: (chat: Chat, isWorker: boolean, hasWorkers: boolean) => void
  onRenamed: (chat: Chat, title: string | null) => void
  onToggleWorkers?: (open?: boolean) => void
  onDragStart: (chat: Chat, event: React.DragEvent) => void
  onDragOverRow?: (chat: Chat, event: React.DragEvent) => void
  onDropRow?: (chat: Chat, event: React.DragEvent) => void
}

function ChatRowButton({ chat, tone, nested, voice, current, activeAgent, marker, pinGlyph, sending, controlHidden, onContinue, workers, expanded, renaming, dropEdge, paused, onDismiss, onOpen, onMenu, onRenamed, onToggleWorkers, onDragStart, onDragOverRow, onDropRow }: RowProps) {
  const t = useT()
  // When another recording starts, this row's control is taken away. If it
  // held keyboard focus, the row takes it, so focus is not dropped on the page.
  const rowRef = useRef<HTMLDivElement>(null)
  const controlFocused = useRef(false)
  const hiddenByRule = useRef(false)
  hiddenByRule.current = !!controlHidden
  // Gone for another reason (the row is being renamed): the focus it held is not handed on later.
  // A stable callback: an inline one would be called with null on every render and forget the focus.
  const controlRef = useCallback((element: HTMLButtonElement | null) => { if (!element && !hiddenByRule.current) controlFocused.current = false }, [])
  useEffect(() => {
    if (controlHidden && controlFocused.current) rowRef.current?.focus()
    if (controlHidden) controlFocused.current = false
  }, [controlHidden])
  return (
    <div
      ref={rowRef}
      role="button"
      data-chat-row={chat.id}
      data-chat-kind={voice ? 'voice' : 'typed'}
      data-chat-current={current ? 'true' : undefined}
      data-chat-recording={sending !== undefined ? 'true' : undefined}
      data-nav-row
      aria-expanded={workers ? !!expanded : undefined}
      aria-current={activeAgent || current ? 'true' : undefined}
      // A voice conversation has no window to drop into; a pinned one still drags to reorder the pins.
      draggable={!renaming && (!voice || !!chat.pinned)}
      className={`group/chat relative flex min-h-[30px] w-full min-w-0 cursor-pointer items-center gap-[10px] rounded-[7px] py-[6px] pr-[10px] text-left text-[13px] leading-[1.3] focus:outline-none nav-row-focus ${activeAgent || current ? 'bg-surface-selected nav-row-selected' : 'hover:bg-hover focus-visible:bg-hover'} ${current ? 'shadow-[inset_3px_0_0_var(--voice-continue)]' : ''} ${nested ? 'pl-[30px] text-secondary' : 'pl-[10px] text-primary'}`}
      onClick={(event) => { if (!renaming) onOpen(chat, event.altKey) }}
      onContextMenu={(event) => { event.preventDefault(); event.stopPropagation(); onMenu(chat, !!nested, !!workers) }}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return
        if (event.key === 'Enter') { event.preventDefault(); onOpen(chat, event.altKey); return }
        if ((event.key === 'F10' && event.shiftKey) || event.key === 'ContextMenu') { event.preventDefault(); onMenu(chat, !!nested, !!workers); return }
        if (event.key === 'ArrowRight' && workers && !expanded) { event.preventDefault(); onToggleWorkers?.(true); return }
        if (event.key === 'ArrowLeft' && workers && expanded) { event.preventDefault(); onToggleWorkers?.(false); return }
        moveRowFocus(event)
      }}
      onDragStart={(event) => onDragStart(chat, event)}
      onDragEnd={() => endChatDrag()}
      onDragOver={onDragOverRow ? (event) => onDragOverRow(chat, event) : undefined}
      onDrop={onDropRow ? (event) => onDropRow(chat, event) : undefined} data-testid={chat.id == null ? undefined : 'chat-row-' + String(chat.id)}
    >
      {dropEdge && <span data-pin-drop={dropEdge} className={`pointer-events-none absolute left-[8px] right-[8px] h-[2px] rounded bg-[var(--accent)] ${dropEdge === 'before' ? 'top-0' : 'bottom-0'}`} />}
      <ToneDot tone={tone} />
      {renaming ? <RenameInput title={chat.title} onDone={(title) => onRenamed(chat, title)} /> : <span data-chat-title className="min-w-[50px] flex-1 truncate">{chat.title}</span>}
      {chat.private && <LockSimple size={12} data-chat-private className="flex-none text-muted" aria-label={t('workspace:sidebar.nav.private')} />}
      {tone === 'needs-you' && (
        <span data-needs-you className="flex flex-none items-center gap-[4px] rounded-full py-px pl-[6px] pr-[6px] text-[10.5px] group-hover/chat:pr-[3px] group-focus-within/chat:pr-[3px]" style={{ background: 'color-mix(in srgb, var(--status-needs-input) 16%, transparent)', color: 'var(--status-needs-input)' }} data-testid="needs-you">
          {t('workspace:sidebar.nav.needsYou')}
          {onDismiss && (
            <Tooltip label={t('workspace:sidebar.nav.dismiss')}>
              <button
                type="button"
                data-needs-you-dismiss
                aria-label={t('workspace:sidebar.nav.dismiss')}
                className="hidden h-[14px] w-[14px] place-items-center rounded-full group-hover/chat:grid group-focus-within/chat:grid focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--status-needs-input)]"
                style={{ background: 'color-mix(in srgb, var(--status-needs-input) 28%, transparent)' }}
                onClick={(event) => { event.stopPropagation(); onDismiss() }}
                onKeyDown={(event) => event.stopPropagation()}
              >
                <X size={8} weight="bold" />
              </button>
            </Tooltip>
          )}
        </span>
      )}
      {paused && (
        <span data-chat-paused className="flex-none rounded-full border border-subtle px-[6px] py-px text-[10.5px] text-secondary">{t('workspace:sidebar.nav.paused')}</span>
      )}
      {!!workers && (
        <Tooltip label={t('workspace:sidebar.nav.workers', { count: workers })}>
          <button
            type="button"
            tabIndex={-1}
            data-chat-workers={workers}
            aria-expanded={!!expanded}
            aria-label={expanded ? t('workspace:sidebar.nav.hideWorkers') : t('workspace:sidebar.nav.showWorkers')}
            className="flex flex-none items-center gap-[2px] rounded-full border border-subtle px-[6px] text-[10.5px] text-muted hover:text-primary"
            onClick={(event) => { event.stopPropagation(); onToggleWorkers?.() }}
          >
            <CaretRight size={8} className={`transition-transform ${expanded ? 'rotate-90' : ''}`} />
            {workers}
          </button>
        </Tooltip>
      )}
      {/* The chip and its × take the space on a "needs you" row, so the name keeps room. */}
      {!renaming && tone !== 'needs-you' && (
        <span data-chat-time className="hidden flex-none text-[11px] text-muted group-hover/chat:inline group-focus-visible/chat:inline">
          {formatTime(chatLastMessageAt(chat))}
        </span>
      )}
      {pinGlyph && !renaming && <PushPin size={11} weight="fill" data-chat-pin className="flex-none text-muted" aria-label={t('workspace:sidebar.nav.pinned')} />}
      {/* The right-edge slot: always reserved on a voice row, so nothing shifts when its control shows. */}
      {voice && !renaming && (
        // The 22px control is taller than a row's line: the negative margin keeps every row 30px (one row skeleton).
        <span data-chat-voice-slot className={`-my-[4px] flex flex-none items-center justify-center ${sending !== undefined ? '' : 'w-[22px]'}`}>
          {onContinue && !controlHidden && (
            <Tooltip action="voiceContinue" label={sending !== undefined ? t('workspace:sidebar.nav.sendRecording') : t('common:actions.voiceContinue')}>
              <button
                type="button"
                data-chat-continue
                ref={controlRef}
                data-voice-send={sending !== undefined ? 'continue' : undefined}
                aria-label={sending !== undefined ? t('workspace:sidebar.nav.sendRecording') : t('workspace:sidebar.nav.continueByVoice')}
                style={sending !== undefined ? { '--voice-mode': 'var(--voice-continue)' } as React.CSSProperties : undefined}
                className={`h-[22px] items-center justify-center rounded-[5px] focus:outline-none focus-visible:ring-1 focus-visible:ring-[var(--voice-continue)] ${sending !== undefined
                  ? `flex gap-[4px] px-[5px] text-[11.5px] ${VOICE_SEND_CLASS}`
                  : `w-[22px] border border-[color-mix(in_srgb,var(--voice-continue)_45%,transparent)] text-[var(--voice-continue)] hover:bg-[color-mix(in_srgb,var(--voice-continue)_10%,transparent)] ${current ? 'flex' : 'hidden group-hover/chat:flex group-focus-within/chat:flex'}`}`}
                // The capture is taken from what was selected: the press must not move focus.
                onMouseDown={(event) => event.preventDefault()}
                onFocus={() => { controlFocused.current = true }}
                onBlur={() => { controlFocused.current = false }}
                onClick={(event) => { event.stopPropagation(); onContinue(chat, !!current) }}
                onKeyDown={(event) => event.stopPropagation()}
              >
                {sending !== undefined
                  ? <><ArrowUp size={11} className="flex-none text-[var(--voice-mode)]" />{recordingClock(sending)}</>
                  : <Microphone size={11} />}
              </button>
            </Tooltip>
          )}
          {/* The mark gives way to the control where the control shows. */}
          {marker && !current && sending === undefined && (
            <Microphone size={11} data-chat-voice-marker role="img" aria-label={t('workspace:sidebar.nav.voiceConversation')}
              className={`text-muted opacity-[.55] ${controlHidden ? '' : 'group-hover/chat:hidden group-focus-within/chat:hidden'}`} />
          )}
        </span>
      )}
    </div>
  )
}

function toneOf(overviews: Map<string, AgentOverview>, workspaceId: string, chats: Chat[]): ChatRowTone | null {
  return rollUpChatTone(chats.map(chat => overviews.get(nativeActorId(workspaceId, chat))?.status))
}

const NEEDS_YOU = new Set(['needs-input', 'waiting-on-user'])

/** The actors above a worker, nearest first, for its pause control. */
function ancestorsOf(chat: Chat, byActor: Map<string, Chat>): { id: string; name: string }[] {
  const out: { id: string; name: string }[] = []
  let parentId = chat.workerIdentity?.parentActorId
  while (parentId && !out.some(a => a.id === parentId)) {
    const parent = byActor.get(parentId)
    out.push({ id: parentId, name: parent?.title ?? parentId })
    parentId = parent?.workerIdentity?.parentActorId
  }
  return out
}

function workerPause(chat: Chat, pause: PauseState, ancestors: { id: string; name: string }[], workspaceId: string) {
  const control = subAgentPauseControl({ actor: { id: nativeActorId(workspaceId, chat) } }, pause, ancestors)
  return { action: control.action, enabled: control.enabled }
}

/** The chats under the titles the list shows: the agent's live goal, else the
 *  kept one, else the stored title. A voice conversation is titled only by a
 *  goal; until it has one it is "New conversation". Search matches these. */
export function shownChats(chats: readonly Chat[], overviews: ReadonlyMap<string, Pick<AgentOverview, 'goal'>>, workspaceId: string, newConversation: string): Chat[] {
  return chats.map((chat) => {
    const goal = overviews.get(nativeActorId(workspaceId, chat))?.goal || chat.goal
    return { ...chat, title: chat.voice ? conversationTitle(chat, { goal: goal ?? null }) ?? newConversation : goal || chat.title }
  })
}

/** `searchMode`: inside Search's results, matches show under one "Chats"
 *  label, and an empty result shows nothing (Search shows "No matches"). */
export function ChatList({ workspaceId, rootPath, query, searchMode = false, activeAgentPanelId }: {
  workspaceId: string
  rootPath: string
  query: string
  searchMode?: boolean
  activeAgentPanelId?: string
}) {
  const t = useT()
  const { win: hostWin, doc: hostDoc } = useHostWindow()
  const chats = useChatsStore(state => state.chatsByRoot[rootPath] ?? NO_CHATS)
  // A workspace with no folder yet has no chats to load.
  const loaded = useChatsStore(state => !rootPath || !!state.loadedRoots[rootPath])
  const overviewList = useAgentOverviews(workspaceId)
  const overviews = useMemo(() => new Map(overviewList.map(overview => [overview.actor.id, overview])), [overviewList])
  const pause = usePause(workspaceId)
  const grouping = useNavStore(state => chatGroupingForRoot(state.nav, rootPath))
  const watchedId = useCateAgentWs(workspaceId).activeChatId || null
  const activeAgentChatId = activeAgentPanelId ? chats.find(chat => isPanelChat(chat, activeAgentPanelId))?.id : undefined
  const layout = useSidebarLayout()
  const voiceOnLeft = layout.left.includes('cateAgent')
  const voiceVisible = useUIStore(s => voiceOnLeft
    ? !s.leftSidebarHidden && s.activeLeftSidebarView === 'cateAgent'
    : layout.right.includes('cateAgent') && !s.rightSidebarHidden && s.activeRightSidebarView === 'cateAgent')
  const currentId = voiceVisible ? watchedId : null
  const recording = useNavVoiceRecording()
  const displayChats = useMemo(() => shownChats(chats, overviews, workspaceId, t('voice:conversation.defaultTitle')), [chats, overviews, workspaceId, t])
  const archived = useMemo(() => displayChats.filter(c => c.archivedAt && !c.quick && !c.workerIdentity?.parentActorId)
    .sort((a, b) => b.archivedAt! - a.archivedAt!), [displayChats])
  const rows = useMemo(() => chatRows(displayChats, workspaceId, query, { grouping, currentId }), [displayChats, workspaceId, query, grouping, currentId])
  const byActor = useMemo(() => new Map(chats.map(chat => [nativeActorId(workspaceId, chat), chat])), [chats, workspaceId])
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [renaming, setRenaming] = useState<string | null>(null)
  const [question, setQuestion] = useState<(ChatQuestion & { answer: (yes: boolean) => void }) | null>(null)
  const confirm = (details: ChatQuestion) => new Promise<boolean>(resolve => {
    setQuestion({ ...details, answer: yes => { setQuestion(null); resolve(yes) } })
  })
  const dialog = question && <ConfirmDialog title={question.title} confirmLabel={question.confirmLabel}
    onConfirm={() => question.answer(true)} onCancel={() => question.answer(false)}>
    <p>{question.body}</p>
    {question.kept && <p className="mt-2.5">{question.kept}</p>}
  </ConfirmDialog>
  const [spawnFor, setSpawnFor] = useState<Chat | null>(null)
  const [pinDrop, setPinDrop] = useState<{ id: string; edge: 'before' | 'after' } | null>(null)
  const dragging = useChatDragState(state => state.active)
  const listRef = useRef<HTMLDivElement>(null)
  // A slow load (a remote workspace) says so after 300 ms; a fast one shows nothing.
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    setSlow(false)
    if (loaded) return
    const timer = setTimeout(() => setSlow(true), 300)
    return () => clearTimeout(timer)
  }, [loaded, rootPath])
  useRovingRows(listRef)
  const searching = query.trim().length > 0

  const open = (chat: Chat, asTab: boolean) => {
    // A voice conversation opens in the Voice view, whole thread, and becomes the current one (openChat routes it there).
    void openChat(workspaceId, rootPath, chat.id, { asTab }).catch(error => console.error('Could not open the chat', error))
  }
  const showMenu = async (chat: Chat, isWorker: boolean, hasWorkers: boolean) => {
    if (!window.electronAPI) return
    const color = await actorMenuColor(workspaceId,nativeActorId(workspaceId,chat))
    const items = chatMenuItems(chat, {
      actorColor:color,
      isWorker, hasWorkers,
      ...(isWorker ? { workerPause: workerPause(chat, pause, ancestorsOf(chat, byActor), workspaceId) } : {}),
      hasCanvas: !!getPreferredWorkspaceCanvasPanelId(workspaceId),
      teamPaused: pause.teams.includes(nativeActorId(workspaceId, chat)),
    })
    const action = await showHostContextMenu(hostWin, items)
    await runAction(action, chat)
  }
  const runAction = async (action: string | null, chat: Chat) => {
    await runChatMenuAction(action, {
      workspaceId, rootPath, chat,
      beginRename: () => setRenaming(chat.id),
      openSpawn: () => setSpawnFor(chat),
      // Ask in the window the menu was used in (the Navigator's, when popped out).
      confirm,
    }).catch(error => console.error('Chat menu action failed', error))
  }
  const renamed = (chat: Chat, title: string | null) => {
    setRenaming(null)
    const actorId = nativeActorId(workspaceId, chat)
    if (title !== null) void renameChat(rootPath, chat.id, title, { workspaceId, actorId })
    requestAnimationFrame(() => hostDoc.querySelector<HTMLElement>(`[data-chat-row="${chat.id}"]`)?.focus())
  }
  const dragStart = (chat: Chat, event: React.DragEvent) => {
    if (chat.voice) {
      // Only to reorder the pins: no chat payload, so no canvas, tab bar or window takes the drop.
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData(PIN_DRAG_MIME, chat.id)
      useChatDragState.setState({ active: { chat, rootPath, sourceHostPanelId: null }, destinationHostPanelId: undefined })
      return
    }
    event.dataTransfer.effectAllowed = 'copyMove'
    beginChatDrag(event.dataTransfer, { chat, rootPath, sourceHostPanelId: chat.hostPanelId ?? null })
  }
  // Dismiss every question the row's "needs you" stands for.
  const dismiss = (list: Chat[]) => {
    for (const chat of list) {
      const actorId = nativeActorId(workspaceId, chat)
      if (NEEDS_YOU.has(overviews.get(actorId)?.status ?? '')) void dismissNeedsYou({ actorId, workspaceId })
    }
  }
  // Reordering pins: only a pinned chat dropped on another pinned row.
  const allRows = rows.mode === 'kind' ? [...rows.voice, ...rows.typed] : [...rows.pinned, ...rows.recents]
  const pinnedIds = chats.filter(chat => chat.pinned).sort((a, b) => (a.pinOrder ?? Infinity) - (b.pinOrder ?? Infinity)).map(chat => chat.id).filter(id => allRows.some(row => row.chat.id === id))
  // The continue key, for this row: an older conversation is made the current one first.
  const continueByVoice = (chat: Chat) => {
    // Not while something is being recorded (a dictation too): then the key's action sends or does nothing, and the watched conversation is left alone.
    // A recording already sent and being transcribed is no bar: the next one goes to the row that was clicked.
    if (chat.id !== watchedId && voiceController.getSnapshot().kind !== 'recording') openConversation(workspaceId, rootPath, chat.id, 'nav')
    void runVoiceAction('voiceContinue')
  }
  const pinTarget = (chat: Chat, event: React.DragEvent) => {
    if (!dragging?.chat.pinned || dragging.rootPath !== rootPath || !pinnedIds.includes(chat.id)) return null
    const rect = event.currentTarget.getBoundingClientRect()
    return event.clientY > rect.top + rect.height / 2 ? 'after' as const : 'before' as const
  }
  const dragOverPinned = (chat: Chat, event: React.DragEvent) => {
    const edge = pinTarget(chat, event)
    if (!edge) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    if (pinDrop?.id !== chat.id || pinDrop.edge !== edge) setPinDrop({ id: chat.id, edge })
  }
  const dropPinned = (chat: Chat, event: React.DragEvent) => {
    const edge = pinTarget(chat, event)
    const moving = dragging?.chat.id
    setPinDrop(null)
    endChatDrag()
    if (!edge || !moving) return
    event.preventDefault()
    const others = pinnedIds.filter(id => id !== moving)
    const slot = others.indexOf(chat.id) + (edge === 'after' ? 1 : 0)
    if (chat.id === moving) return
    setChatPin(rootPath, moving, { moveTo: slot })
  }
  useEffect(() => { if (!dragging) setPinDrop(null) }, [dragging])

  const renderRows = (list: ChatRow[], pinnedGroup: boolean) => list.map(({ chat, workers, kind, current }) => {
    const voice = kind === 'voice'
    const byKind = rows.mode === 'kind'
    // While searching, matching workers show without a click.
    // A worker with its window open keeps its parent's group open (the way back
    // to the parent), unless the person collapsed it.
    const groupOpen = expanded[chat.id] ?? workers.some(worker => !!worker.hostPanelId)
    const showWorkers = workers.length > 0 && (searching || groupOpen)
    const shared = {
      renaming: false, dropEdge: null, onOpen: open, onMenu: showMenu, onRenamed: renamed, onDragStart: dragStart,
    }
    return (
      <React.Fragment key={chat.id}>
        <ChatRowButton
          {...shared}
          chat={chat}
          tone={toneOf(overviews, workspaceId, [chat, ...workers])}
          workers={workers.length}
          expanded={showWorkers}
          renaming={renaming === chat.id}
          dropEdge={pinDrop?.id === chat.id ? pinDrop.edge : null}
          voice={voice}
          current={current}
          activeAgent={chat.id === activeAgentChatId}
          marker={voice && !byKind}
          pinGlyph={byKind && !!chat.pinned}
          sending={recording?.mode === 'continue' && recording.chatId === chat.id ? recording.seconds : undefined}
          controlHidden={!!recording && !(recording.mode === 'continue' && recording.chatId === chat.id)}
          onContinue={continueByVoice}
          onDismiss={() => dismiss([chat, ...workers])}
          onToggleWorkers={(next) => setExpanded(state => ({ ...state, [chat.id]: next ?? !groupOpen }))}
          onDragOverRow={pinnedGroup || (byKind && chat.pinned) ? dragOverPinned : undefined}
          onDropRow={pinnedGroup || (byKind && chat.pinned) ? dropPinned : undefined}
        />
        {showWorkers && workers.map(worker => (
          <ChatRowButton key={worker.id} {...shared} chat={worker} tone={toneOf(overviews, workspaceId, [worker])} nested renaming={renaming === worker.id}
            activeAgent={worker.id === activeAgentChatId}
            paused={pause.actors.includes(nativeActorId(workspaceId, worker))} onDismiss={() => dismiss([worker])} />
        ))}
      </React.Fragment>
    )
  })

  const label = (text: string) => (
    <div className="px-[10px] pb-[8px] pt-[18px] text-[10.5px] font-semibold uppercase tracking-[.08em] text-muted first:pt-[8px]">{text}</div>
  )
  const empty = allRows.length === 0

  if (searchMode) {
    if (empty) return null
    return (
      <div data-nav-chats data-nav-search-group="chats" className="flex flex-col px-[8px]">
        {label(t('workspace:sidebar.nav.chats'))}
        {renderRows(allRows, false)}
        {dialog}
        {spawnFor && <SpawnWorkersDialog workspaceId={workspaceId} panelId={spawnFor.hostPanelId} onClose={() => setSpawnFor(null)} />}
      </div>
    )
  }

  return (
    <div ref={listRef} data-nav-chats data-nav-rows className="flex flex-col px-[8px] pb-[10px]" aria-busy={!loaded}>
      {!loaded && slow && <div data-nav-chats-loading className="px-[10px] py-[10px] text-[13px] text-muted">{t('workspace:sidebar.nav.loadingChats')}</div>}
      {!rootPath && !searching && (
        // Shown until the workspace has a folder (the picker was cancelled or the folder wasn't trusted).
        <div data-nav-chats-no-folder className="px-[10px] py-[10px] text-[13px] text-muted">
          {t('workspace:sidebar.nav.noFolder')}{' '}
          <button
            type="button"
            className="text-link hover:underline"
            onClick={() => {
              void window.electronAPI.openFolderDialog().then(path => {
                if (path) void useAppStore.getState().setWorkspaceRootPath(workspaceId, path)
              })
            }}
          >
            {t('workspace:sidebar.nav.chooseFolder')}
          </button>
        </div>
      )}
      {empty && loaded && !!rootPath && (
        <div data-nav-chats-empty className="px-[10px] py-[10px] text-[13px] text-muted">
          {searching ? t('workspace:sidebar.nav.noMatches') : t('workspace:sidebar.nav.noChats')}
        </div>
      )}
      {rows.mode === 'mixed' && rows.pinned.length > 0 && <div data-nav-chat-group="pinned">{label(t('workspace:sidebar.nav.pinned'))}{renderRows(rows.pinned, true)}</div>}
      {rows.mode === 'mixed' && rows.recents.length > 0 && <div data-nav-chat-group="recents">{label(t('workspace:sidebar.nav.recents'))}{renderRows(rows.recents, false)}</div>}
      {/* Grouped by kind: a group with no rows has no heading. */}
      {rows.mode === 'kind' && rows.voice.length > 0 && <div data-nav-chat-group="voice">{label(t('workspace:sidebar.nav.groupVoice'))}{renderRows(rows.voice, false)}</div>}
      {rows.mode === 'kind' && rows.typed.length > 0 && <div data-nav-chat-group="typed">{label(t('workspace:sidebar.nav.groupChats'))}{renderRows(rows.typed, false)}</div>}
      {!searching && archived.length > 0 && <ArchivedChatsList chats={archived} workspaceId={workspaceId} rootPath={rootPath}
        confirming={!!question} onDelete={chat => { void runAction('delete', chat) }} />}
      {dialog}
      {spawnFor && <SpawnWorkersDialog workspaceId={workspaceId} panelId={spawnFor.hostPanelId} onClose={() => setSpawnFor(null)} />}
    </div>
  )
}
