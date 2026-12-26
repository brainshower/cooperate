import { useShallow } from 'zustand/shallow'
import { activityResult } from '../../shared/agentActivity'
import { codingAgentRunStatus } from '../../renderer/lib/agent/codingAgentDriver'
import { useStatusStore } from '../../renderer/stores/statusStore'
import { useAppStore } from '../../renderer/stores/appStore'
import { QuickOutcomeLines, quickOutcomes, useQuickPreview } from './QuickOutcomeLines'
import { useChatsStore } from '../../renderer/stores/chatsStore'
import { groupLegacySnapshots, LegacySnapshotGroup } from './cards/LegacySnapshotGroup'
import { isWorkerResultDelivery } from '../../shared/workerResultMarker'
import { isReleaseBrief } from '../../shared/releaseBriefMarker'
// =============================================================================
// ChatThread — scrolling message list for the agent panel.
//
// Renders user / assistant / tool / system messages plus any pending tool-call
// approval cards. Individual message rendering lives in ChatMessageRow (and the
// per-kind cards it dispatches to: ChatToolCard / ChatSubagentCard /
// ChatPlanCard); this file owns the list, scroll-position memory, and the
// loading / retry indicators.
// =============================================================================

import { actOnSelection } from './quickChat/selectionAction'
import { WorkMark, type Stretch } from './WorkMark'
import { stepText, stepWording } from './stepWording'
import { useInterruptStore } from '../../renderer/interrupts/interruptStore'
import { PauseDivider } from './PauseDivider'
import { TimelineShading, TimelineContext } from './timeline/TimelineShading'
import { Component, useContext, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react'
import { useRenderCount } from '../../renderer/lib/perf/perfClient'
import {
  ArrowClockwise,
  ArrowDown,
  WarningCircle,
} from '@phosphor-icons/react'
import type { CodingMessage, RetryState } from './codingStore'
import { MessageRow, ThreadPanelContext } from './ChatMessageRow'
import { answerLinks } from './AnswerLinks'
import { useChatReads } from './SourcesFold'
import { highlightChatRow, JUMP_HIGHLIGHT_MS } from './chatJump'
import { flashWords, ReplySelectionToolbar, useReplyMarks } from './ReplyThreadMarks'
import { CHAT_JUMP_WAIT_MS, findChatRow, pendingChatJump, settleChatJump, subscribeChatJumps } from './chatJumpRequests'
import { LoadingIndicator } from './ChatMarkdown'
import { Tooltip } from '../../renderer/ui/Tooltip'
import { groupCanvasActivities, groupFileActivities, groupWorkRuns, RUN_BREAKING_TOOLS, type ActivityEntry } from './activityGrouping'
import { installCardResult, useInstallCardLists } from './ExtensionInstallCard'
import { opensIntoReadyCard } from './ExtensionItemLinkCard'
import { buildCanvasIndex } from './canvasActivity'
import { CanvasGroup, CanvasIndexContext, CanvasToolCard } from './ChatCanvasCard'
import { WorkRun } from './WorkRun'
import { AgentReadsContext } from './SearchParts'
import { agentReads } from './searchActivity'
import { ThinkingBlock } from './ChatMessageRow'
import { ORCHESTRATION_TOOL_NAMES } from './ChatOrchestrationToolCard'
import { FileActivityGroup } from './FileActivityGroup'
import { ActivityNavigationProvider } from './activityNavigation'
import type { ToolMessage } from './codingStore'
import { useT } from '../../renderer/i18n'
import { ConfirmDialog } from '../../renderer/ui/ConfirmDialog'
import ContextMenu from '../../renderer/shared/ContextMenu'
import { DotsThree } from '@phosphor-icons/react'
import { agentErrorCode, showsFailureCard } from '../../shared/agentErrorMessage'

// Per-conversation scroll memory — survives the dock-tab unmount/remount cycle.
// Transient UI state, intentionally module-level (not persisted to disk/store).
const scrollMemory = new Map<string, { top: number; atBottom: boolean }>()

export interface ChatThreadPaging {
  /** Returns false when the transcript cannot currently be paged. */
  page: (direction: 'up' | 'down') => boolean
}

interface ChatThreadProps {
  details?: 'hidden' | 'shown'
  pagingRef?: Ref<ChatThreadPaging>
  /** Smart Agent Replies: the chat whose reply cards this thread feeds. Unset = no Reply toolbar or marks. */
  sendReply?: (card: import('./replyCards').ReplyCard) => void
  replyChatKey?: string
  /** The chat this thread shows, so a search result can open it at a message. */
  jumpChatId?: string
  workspaceId?: string
  rootPath?: string
  sourcePanelId?: string
  messages: CodingMessage[]
  /** Agent is busy. Used to show a "thinking" indicator in the gap between the
   *  user's send and the first assistant token. */
  running: boolean
  historyAnchors?: Record<string, string>
  onRemoveAfter?: (entryId: string) => void
  /** Prefill the composer with a user message's text (no history mutation). */
  onEditResend?: (text: string) => void
  /** Plan Ready card actions — see cate-plan-mode extension. */
  onImplementPlan?: () => void
  onRefinePlan?: (text: string) => void
  onClearAndImplement?: () => void
  /** Connection retry state — rendered inline at the tail of the chat. */
  retry?: RetryState
  onAbortRetry?: () => void
  /** Stable per-conversation key — used to remember/restore scroll position
   *  across the dock-tab unmount/remount cycle. */
  scrollKey: string
  /** Canvas/dock host activation; sidebar transcripts are always active. */
  isActive?: boolean
  /** Extra classes for the inner scroll area — e.g. a host whose composer floats
   *  over the transcript passes bottom padding so the last message clears the pill
   *  (padding lives INSIDE this scroll area, so it adds no second scrollbar). */
  contentClassName?: string
}

/** The single loading-state policy used by every Pi transcript surface.
 *  A turn with no visible output gets one loader; otherwise the last visible
 *  message (or trailing parallel tool group) owns the shimmer until Pi stops. */
export function getChatActivityState(messages: CodingMessage[], running: boolean) {
  const last = messages[messages.length - 1]
  const streamingVisibleText =
    last?.type === 'assistant' && last.streaming && !!last.text

  let hasVisibleContent = false
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message.type === 'user') break
    if (
      message.type === 'tool' ||
      (message.type === 'assistant' && (message.text || message.thinking))
    ) {
      hasVisibleContent = true
      break
    }
  }

  const showLoading = running && !hasVisibleContent
  const shimmerLast = running && !streamingVisibleText && !showLoading

  let lastVisibleIdx = messages.length - 1
  while (lastVisibleIdx >= 0) {
    const message = messages[lastVisibleIdx]
    if (message.type === 'assistant' && !message.text && !message.thinking) {
      lastVisibleIdx -= 1
    } else {
      break
    }
  }

  let shimmerGroupStart = lastVisibleIdx
  if (lastVisibleIdx >= 0 && messages[lastVisibleIdx].type === 'tool') {
    while (shimmerGroupStart > 0 && messages[shimmerGroupStart - 1].type === 'tool') {
      shimmerGroupStart -= 1
    }
  }

  return {
    showLoading,
    shimmerLast,
    lastVisibleIdx,
    shimmerGroupStart,
  }
}

const LIVE_TARGET = Symbol('live')

/** Rows that render nothing. They are dropped before grouping so they never
 *  split a work run. */
function isHiddenMessage(m: CodingMessage): boolean {
  // Team results and release briefs are for the agent; the user sees its reply.
  if (m.type === 'user' && (isWorkerResultDelivery(m.text) || isReleaseBrief(m.text))) return true
  if (m.type === 'tool' && m.name === 'set_goal' && m.status === 'success') {
    try { if (JSON.parse(m.result ?? '{}').ok === true) return true } catch { /* Refused/plain text calls remain visible. */ }
  }
  if (m.type === 'event' && (m.event.kind === 'spawn' || m.event.kind === 'voice-context' || m.event.kind === 'failure')) return true
  // The open that made an extension ready shows on its install card, not as a row.
  if (opensIntoReadyCard(m)) return true
  // Don't render empty assistant stubs (no text, no thinking) — they add
  // blank space. Content appears the moment the first token lands.
  return m.type === 'assistant' && !m.text && !m.thinking
}

/** Cards that stand on their own: questions, plans, workers. */
function breaksWorkRun(m: CodingMessage): boolean {
  return m.type === 'tool' && (RUN_BREAKING_TOOLS.has(m.name) || ORCHESTRATION_TOOL_NAMES.has(m.name))
}

// Capture the first surviving row while React still has the old layout.
interface ReadingAnchorProps {
  details: ChatThreadProps['details']
  children: React.ReactNode
  content: React.RefObject<HTMLDivElement>
}
class ReadingAnchor extends Component<ReadingAnchorProps> {
  getSnapshotBeforeUpdate(previous: ReadingAnchorProps) {
    const content = this.props.content.current
    if (!content || previous.details === this.props.details) return null
    const top = content.parentElement!.getBoundingClientRect().top
    const row = [...content.querySelectorAll<HTMLElement>('[data-message-id]')].find(el =>
      !el.hidden && ['user','assistant'].includes(el.dataset.messageRole ?? '') && el.getBoundingClientRect().bottom > top)
    return row ? { id: row.dataset.messageId, top: row.getBoundingClientRect().top } : null
  }
  componentDidUpdate(_: ReadingAnchorProps, __: unknown, anchor: {id?:string; top:number} | null) {
    const content = this.props.content.current
    const scroller = content?.parentElement
    if (!content || !scroller || !anchor) return
    const row = [...content.querySelectorAll<HTMLElement>('[data-message-id]')].find(el => el.dataset.messageId === anchor.id)
    if (!row) return
    const scale = scroller.getBoundingClientRect().width / scroller.offsetWidth
    scroller.dispatchEvent(new Event('cate-chat-jump'))
    scroller.scrollTop += (row.getBoundingClientRect().top - anchor.top) / (Number.isFinite(scale) && scale ? scale : 1)
  }
  render() { return this.props.children }
}

export function ChatThread({ details, jumpChatId, messages, running, historyAnchors, onRemoveAfter, onEditResend, onImplementPlan, onRefinePlan, onClearAndImplement, retry, onAbortRetry, scrollKey, contentClassName, isActive = true, workspaceId = '', rootPath = '', sourcePanelId, pagingRef, sendReply, replyChatKey }: ChatThreadProps) {
  useRenderCount('ChatThread')
  const t = useT()
  // Only the current turn owns the exhausted-retry line. An older card must
  // not suppress a later unclassified failure, and active retries stay visible.
  const lastUserIndex = messages.map(message => message.type).lastIndexOf('user')
  const currentTurnHasFailureCard = messages.slice(lastUserIndex + 1).some(message =>
    message.type === 'system' && message.kind === 'error' &&
    showsFailureCard(message.failureCode ?? agentErrorCode(message.text), !!message.failingModel),
  )
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  // Button visibility — init true so it never flashes before the first measure.
  const [atBottom, setAtBottom] = useState(true)
  const [messageMenu, setMessageMenu] = useState<{
    x: number; y: number; anchorRight?: number
    horizontalBounds: { left: number; right: number }
    remove: () => void
  }>()
  const [confirmRemoval, setConfirmRemoval] = useState<{ remove: () => void }>()


  const closeMessageMenu = useCallback(() => setMessageMenu(undefined), [])
  const menuOpen = messageMenu !== undefined
  useEffect(() => {
    const transcript = scrollRef.current
    if (!menuOpen || !transcript) return
    const { width, height } = transcript.getBoundingClientRect()
    const observer = new ResizeObserver(() => {
      const current = transcript.getBoundingClientRect()
      if (current.width !== width || current.height !== height) closeMessageMenu()
    })
    observer.observe(transcript)
    const host = transcript.ownerDocument.defaultView
    host?.addEventListener('resize', closeMessageMenu)
    return () => {
      observer.disconnect()
      host?.removeEventListener('resize', closeMessageMenu)
    }
  }, [menuOpen, closeMessageMenu])

  const positionRef = useRef({ key: '', top: 0, atBottom: true })
  const runningRef = useRef(running)
  const scrollFrame = useRef<number | null>(null)
  const activeRef = useRef(isActive)
  const visibleRef = useRef(true)
  const navigatingRef = useRef(false)
  const heldScrollbarRef = useRef(false)
  const navigationTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const stopNavigation = useCallback(() => {
    navigatingRef.current = false
    heldScrollbarRef.current = false
    if (navigationTimer.current !== null) clearTimeout(navigationTimer.current)
    navigationTimer.current = null
  }, [])

  const finishNavigation = useCallback(() => {
    if (heldScrollbarRef.current) return
    const el = scrollRef.current
    // Chromium can deliver scrollend before the final React scroll callback.
    // Capture the native endpoint before ending navigation, otherwise that
    // callback restores the penultimate reading position.
    if (navigatingRef.current && activeRef.current && visibleRef.current && el && el.clientHeight > 0) {
      const bottom = el.scrollHeight - el.clientHeight - el.scrollTop < 120
      positionRef.current = { key: scrollKey, top: el.scrollTop, atBottom: bottom }
      scrollMemory.set(scrollKey, { top: el.scrollTop, atBottom: bottom })
      setAtBottom(bottom)
    }
    stopNavigation()
  }, [scrollKey, stopNavigation])

  // Intent is authoritative: a browser/layout scroll must never turn a follower
  // into a reader or replace a remembered reading offset.
  const restoreScroll = useCallback(() => {
    const el = scrollRef.current
    const position = positionRef.current
    if (!el || el.clientHeight === 0 || !visibleRef.current || position.key !== scrollKey) return
    if (navigatingRef.current && !position.atBottom) return
    el.scrollTop = position.atBottom ? Math.max(0, el.scrollHeight - el.clientHeight) : position.top
    setAtBottom(position.atBottom)
  }, [scrollKey])

  const cancelScrollFrame = useCallback(() => {
    if (scrollFrame.current !== null) cancelAnimationFrame(scrollFrame.current)
    scrollFrame.current = null
  }, [])

  const scheduleRestore = useCallback(() => {
    if (runningRef.current && positionRef.current.atBottom && !navigatingRef.current) {
      if (scrollFrame.current === null) scrollFrame.current = requestAnimationFrame(() => {
        scrollFrame.current = null
        restoreScroll()
      })
    } else {
      cancelScrollFrame()
      restoreScroll()
    }
  }, [restoreScroll, cancelScrollFrame])

  useLayoutEffect(() => {
    runningRef.current = running
    const changedChat = positionRef.current.key !== scrollKey
    if (changedChat) {
      positionRef.current = { key: scrollKey, ...(scrollMemory.get(scrollKey) ?? { top: 0, atBottom: true }) }
    }
    const changedActive = activeRef.current !== isActive
    if (changedChat || changedActive) stopNavigation()
    activeRef.current = isActive
    // Measure after rendering, but decide from the position BEFORE content grew.
    // Activation also repairs inactive browser resets before the next paint.
    if (changedChat || changedActive || !running) {
      cancelScrollFrame()
      if (isActive || changedChat) restoreScroll()
    } else if (isActive) scheduleRestore()
  }, [scrollKey, isActive, messages, running, retry, restoreScroll, scheduleRestore, cancelScrollFrame, stopNavigation])

  // Cover delayed Markdown/image layout, container sizing, and visibility changes
  // without interpreting those changes as user navigation.
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const io = new IntersectionObserver((entries) => {
      const visible = entries[0]?.isIntersecting ?? false
      visibleRef.current = visible
      if (!visible) stopNavigation()
      else { cancelScrollFrame(); restoreScroll() }
    }, { threshold: 0 })
    const ro = new ResizeObserver(scheduleRestore)
    io.observe(el)
    ro.observe(el)
    if (contentRef.current) ro.observe(contentRef.current)
    const releaseScrollbar = () => {
      if (!heldScrollbarRef.current) return
      heldScrollbarRef.current = false
      if (navigationTimer.current !== null) clearTimeout(navigationTimer.current)
      navigationTimer.current = setTimeout(finishNavigation, 250)
    }
    el.addEventListener('scrollend', finishNavigation)
    window.addEventListener('pointerup', releaseScrollbar)
    window.addEventListener('pointercancel', releaseScrollbar)
    return () => {
      cancelScrollFrame()
      io.disconnect()
      ro.disconnect()
      el.removeEventListener('scrollend', finishNavigation)
      window.removeEventListener('pointerup', releaseScrollbar)
      window.removeEventListener('pointercancel', releaseScrollbar)
      stopNavigation()
    }
  }, [restoreScroll, scheduleRestore, cancelScrollFrame, stopNavigation, finishNavigation])

  const beginNavigation = () => {
    if (!isActive || !visibleRef.current) return
    cancelScrollFrame()
    navigatingRef.current = true
    if (navigationTimer.current !== null) clearTimeout(navigationTimer.current)
    // Fallback for hosts without scrollend; scroll events extend this through
    // native wheel inertia or a held scrollbar drag.
    navigationTimer.current = setTimeout(finishNavigation, 250)
  }

  // A search result opened this chat at a message: once the row is rendered,
  // bring it into view and flash the words; give up after a while.
  const recentJump = useRef<{ request: NonNullable<ReturnType<typeof pendingChatJump>>; row: HTMLElement; until: number } | null>(null)
  const [jumpRequests, setJumpRequests] = useState(0)
  useEffect(() => jumpChatId ? subscribeChatJumps(() => setJumpRequests(count => count + 1)) : undefined, [jumpChatId])
  useEffect(() => {
    if (!jumpChatId) return
    const request = pendingChatJump(jumpChatId)
    if (!request) {
      // Reopening a quick chat can replace live rows with persisted ones.
      const last = recentJump.current
      if (last && last.request.target.chatId === jumpChatId && !last.row.isConnected && Date.now() < last.until && scrollRef.current) {
        const row = findChatRow(scrollRef.current, last.request.target)
        if (row) { highlightChatRow(row); last.row = row }
      }
      return
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const attempt = (): void => {
      const transcript = scrollRef.current
      const row = transcript ? findChatRow(transcript, request.target) : null
      // The folded activity listener schedules a React render. Wait for the
      // visible row, which can arrive later than the next animation frame.
      if (row?.closest('[data-work-mark]') || row?.hasAttribute('data-jump-fallback')) {
        highlightChatRow(row)
        settleChatJump(jumpChatId, true)
        return
      }
      if (row?.closest('[hidden]')) row.dispatchEvent(new CustomEvent('cate-activity-reveal', { bubbles: true }))
      if (row && !row.closest('[hidden]')) {
        recentJump.current = { request, row, until: Date.now() + JUMP_HIGHLIGHT_MS }
        highlightChatRow(row)
        flashWords(row, request.target.terms ?? [])
        settleChatJump(jumpChatId, true)
      } else if (Date.now() - request.since >= CHAT_JUMP_WAIT_MS) {
        if (transcript) transcript.scrollTop = Math.max(0, transcript.scrollHeight - transcript.clientHeight)
        settleChatJump(jumpChatId, false)
      } else timer = setTimeout(attempt, 200)
    }
    attempt()
    return () => { if (timer) clearTimeout(timer) }
  }, [jumpChatId, jumpRequests, messages])

  useEffect(() => {
    const el = scrollRef.current
    const jump = () => {
      cancelScrollFrame()
      navigatingRef.current = true
      if (navigationTimer.current !== null) clearTimeout(navigationTimer.current)
      navigationTimer.current = setTimeout(finishNavigation, 250)
    }
    el?.addEventListener('cate-chat-jump', jump)
    return () => el?.removeEventListener('cate-chat-jump', jump)
  }, [finishNavigation, cancelScrollFrame])

  const handleScroll = () => {
    const el = scrollRef.current
    if (!el || !isActive || !visibleRef.current) return
    if (!navigatingRef.current) { scheduleRestore(); return }
    if (el.clientHeight === 0) return
    beginNavigation()
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight
    const bottom = distance < 120
    positionRef.current = { key: scrollKey, top: el.scrollTop, atBottom: bottom }
    setAtBottom(bottom)
    scrollMemory.set(scrollKey, { top: el.scrollTop, atBottom: bottom })
  }

  const page = (direction: 'up' | 'down'): boolean => {
    const el = scrollRef.current
    if (!el || !isActive || !visibleRef.current || el.clientHeight === 0) return false
    stopNavigation()
    const end = Math.max(0, el.scrollHeight - el.clientHeight)
    const top = Math.max(0, Math.min(end, el.scrollTop + el.clientHeight * 0.9 * (direction === 'up' ? -1 : 1)))
    const bottom = end - top < 120
    // Commit intent before scrolling: a subsequent browser scroll event must
    // restore the new position rather than undo the key press.
    positionRef.current = { key: scrollKey, top, atBottom: bottom }
    scrollMemory.set(scrollKey, { top, atBottom: bottom })
    setAtBottom(bottom)
    el.scrollTop = top
    return true
  }
  useImperativeHandle(pagingRef, () => ({ page }))

  const {
    showLoading,
    shimmerLast,
    lastVisibleIdx,
    shimmerGroupStart,
  } = getChatActivityState(messages, running)

  useReplyMarks(contentRef, replyChatKey, messages)
  const legacySnapshots = useMemo(() => groupLegacySnapshots(messages), [messages])
  const hidden = details === 'hidden'
  const pending = useInterruptStore(state => state.pending)
  const { approvals } = useInstallCardLists(workspaceId)
  // A launch result can still say "working" long after the terminal has finished.
  // Follow the live run and its worktree choice, including updates from a server.
  const codingPanels = useMemo(() => {
    const panels = new Map<string, string>()
    if (hidden) for (const m of messages) {
      if (m.type !== 'tool' || m.name !== 'create_coding_agent') continue
      const { panelId } = activityResult(m.result)
      if (typeof panelId === 'string') panels.set(m.id, panelId)
    }
    return panels
  }, [hidden, messages])
  const undecided = useAppStore(useShallow(state => {
    if (!codingPanels.size) return []
    const panels = state.workspaces.find(w => w.id === workspaceId)?.panels
    return [...codingPanels.values()].flatMap(id => {
      const run = panels?.[id]?.codingAgentRun
      return run?.worktreeId && !run.keptAt && !run.appliedToBranch ? [run] : []
    })
  }))
  const readyPanels = useStatusStore(useShallow(state => undecided.flatMap(run =>
    codingAgentRunStatus(workspaceId, run.panelId, run, state) === 'ready' ? [run.panelId] : [])))
  const {visible, stretches, fallbacks} = useMemo(() => {
    const visible = new Set<string>()
    const stretches = new Map<string, Stretch[]>()
    const fallbacks = new Map<string | typeof LIVE_TARGET, CodingMessage[]>()
    if (!hidden) return {visible, stretches, fallbacks}
    // Rows with no step still need a jump target in the same turn.
    let unmarked: CodingMessage[] = []
    function placeTargets(id?: string | typeof LIVE_TARGET) {
      if (id && unmarked.length) fallbacks.set(id, unmarked)
      unmarked = []
    }
    let tools: ToolMessage[] = []
    let previous: string | undefined
    function attach(id: string, trailing: boolean, endedAt?: number) {
      if (!tools.length) return
      stretches.set(id,[...(stretches.get(id) ?? []),{tools,trailing,endedAt}])
      tools=[]
    }
    for (const [i,m] of messages.entries()) {
      if (m.type === 'event' || (m.type === 'system' && m.kind !== 'error')) unmarked.push(m)
      if (isHiddenMessage(m)) continue
      if (m.type === 'user') {
        placeTargets(previous)
        if (previous) attach(previous,true)
        previous=m.id
        tools=[]
      } else if (m.type === 'assistant') {
        if (!m.text && m.stopReason !== 'error') continue
        attach(m.id,false,m.createdAt)
        previous=m.id
      } else if (m.type === 'tool') {
        const approval = pending.some(r => r.state === 'pending' && 'toolApproval' in r.payload && r.payload.toolApproval.callId === m.toolCallId)
        const install = m.name === 'extension_add' && installCardResult(m)
        const waitingInstall = install && install.status === 'pending' &&
          approvals.some(request => request.requestId === install.requestId && request.state === 'pending')
        const waitingRun = m.name === 'create_coding_agent' && readyPanels.includes(codingPanels.get(m.id) ?? '')
        if (!approval && !waitingInstall && !waitingRun && !['ask_user','media_frame','pptx_render'].includes(m.name) &&
          !(m.name==='external_tools_propose' && running && ['pending','running'].includes(m.status)) &&
          !(m.name==='plan_complete' && i===lastVisibleIdx)) {
          tools.push(m)
          continue
        }
      } else if (m.type!=='system' || m.kind!=='error') continue
      visible.add(m.id)
    }
    if (!running && previous) attach(previous,true)
    if (running) unmarked.push(...tools)
    placeTargets(running ? LIVE_TARGET : previous)
    return {visible,stretches,fallbacks}
  },[hidden,messages,pending,approvals,codingPanels,readyPanels,running,lastVisibleIdx])
  const jumpTargets = (id: string | typeof LIVE_TARGET) => fallbacks.get(id)?.map(row =>
    <span key={'jump-' + row.id} hidden data-jump-fallback data-message-id={row.id}
      data-entry-id={'entryId' in row ? row.entryId : undefined}
      data-tool-call-id={row.type === 'tool' ? row.toolCallId : undefined} />)
  const renderEntry = (entry: ActivityEntry, hideThinking?: boolean) => {
    const m = entry.messages[0], idx = entry.start
    if (legacySnapshots.folded.has(m.id)) return null
    const legacyGroup = legacySnapshots.groups.get(m.id)
    if (legacyGroup) return <LegacySnapshotGroup key={m.id} messages={legacyGroup} />
    if (entry.file) return <FileActivityGroup key={m.id} messages={entry.messages as ToolMessage[]} rootPath={rootPath}
      shimmer={shimmerLast && idx + entry.messages.length - 1 >= shimmerGroupStart && idx <= lastVisibleIdx} />
    if (entry.canvas) return <CanvasGroup key={m.id} resource={entry.canvas} messages={entry.messages as ToolMessage[]} live={false}
      renderMessage={tool => <div key={tool.id} data-message-id={tool.id} data-message-role="tool" data-entry-id={tool.entryId} data-tool-call-id={tool.toolCallId}
        data-testid={tool.toolCallId == null ? undefined : `tool-call-id-${tool.toolCallId}`}>
        <CanvasToolCard msg={tool} shimmer={shimmerLast && messages.indexOf(tool) >= shimmerGroupStart && messages.indexOf(tool) <= lastVisibleIdx} />
      </div>} />

    let showModelTag = false
    let isCurrentTurn = false
    if (m.type === 'assistant') {
      showModelTag = true
      isCurrentTurn = true
      for (let j = idx + 1; j < messages.length; j++) {
        if (messages[j].type === 'user') { isCurrentTurn = false; break }
        if (messages[j].type === 'assistant') { showModelTag = false; break }
      }
    }
    const isLast = idx === lastVisibleIdx
    const inShimmerGroup = shimmerLast && idx >= shimmerGroupStart && idx <= lastVisibleIdx
    const anchor = !running && idx < lastVisibleIdx ? historyAnchors?.[m.id] : undefined
    const openMenu = anchor && onRemoveAfter
      ? (x: number, y: number, anchorRight?: number) => {
          const rect = scrollRef.current?.getBoundingClientRect()
          if (!rect || rect.width <= 16) return
          setMessageMenu({ x, y, anchorRight, horizontalBounds: { left: rect.left + 8, right: rect.right - 8 }, remove: () => onRemoveAfter(anchor) })
        }
      : undefined
    return (
      // Context Service REQ-018 AC1: every row exposes its message id (and
      // role) so a text selection in the thread resolves to its message.
      // Build Spec C-25: rows are jump targets by tool call and by error.
      <div key={m.id} data-message-id={m.id} data-message-role={m.type}
        className={openMenu ? 'group/message relative' : undefined}
        onContextMenu={openMenu ? event => {
          if ((event.target as Element).closest('a, button, input') || window.getSelection()?.toString()) return
          event.preventDefault()
          event.stopPropagation()
          openMenu(event.clientX, event.clientY)
        } : undefined}
        data-entry-id={m.type === 'user' || m.type === 'assistant' || m.type === 'tool' ? m.entryId : undefined}
        data-tool-call-id={m.type === 'tool' ? m.toolCallId : undefined}
        data-message-error={(m.type === 'system' && m.kind === 'error') || (m.type === 'assistant' && m.stopReason === 'error') ? 'true' : undefined}
        data-testid={m.type === 'assistant' ? 'message-role-assistant'
          : m.type === 'user' ? 'message-role-user'
          : m.type === 'tool' && m.toolCallId != null ? `tool-call-id-${m.toolCallId}`
          : m.type === 'event' || (m.type === 'system' && m.kind === 'error') ? `message-id-${m.id}`
          : undefined}>
      <MessageRow
        msg={m.type === 'assistant' && links.cleaned.has(m.id) ? { ...m, text: links.cleaned.get(m.id)! } : m}
        shimmer={inShimmerGroup}
        onEditResend={onEditResend}
        onImplementPlan={onImplementPlan}
        onRefinePlan={onRefinePlan}
        onClearAndImplement={onClearAndImplement}
        isLast={isLast}
        showModelTag={!hidden && showModelTag}
        isCurrentTurn={isCurrentTurn}
        agentRunning={running}
        hideThinking={hidden || hideThinking}
      />
      {jumpTargets(m.id)}
      {stretches.get(m.id)?.map(stretch => <WorkMark key={stretch.tools[0].id} stretch={stretch} index={canvasIndex} />)}
      {openMenu && <button type="button" aria-label={t('agent:chat.history.actions')} aria-haspopup="menu"
        className="absolute right-0 -top-2 z-10 grid size-6 place-items-center rounded border border-subtle bg-surface-2 text-secondary opacity-0 hover:bg-hover-strong focus-visible:opacity-100 group-hover/message:opacity-100"
        onClick={event => {
          const rect = event.currentTarget.getBoundingClientRect()
          openMenu(rect.left, rect.bottom, rect.right)
        }}>
        <DotsThree size={16} weight="bold" aria-hidden="true" />
      </button>}
      </div>
    )
  }
  const pauses = useMemo(() => {
    const gaps = new Map<string, number>()
    let lastReply: number | undefined
    for (const row of messages) {
      if (row.type === 'assistant' && row.text) lastReply = row.createdAt
      if (row.type === 'user' && !isHiddenMessage(row)) {
        if (lastReply != null && row.createdAt != null) gaps.set(row.id, row.createdAt - lastReply)
        lastReply = undefined
      }
    }
    return gaps
  }, [messages])
  const reads = useMemo(() => agentReads(messages), [messages])
  const canvasIndex = useMemo(() => buildCanvasIndex(messages), [messages])
  const hasReads = messages.some(m => m.type === 'tool' && ['read', 'workspace_read', 'workspace_outline', 'pptx_outline',
    'media_transcript', 'browser_read', 'browser_search'].includes(m.name))
  const records = useChatReads(rootPath, jumpChatId, running, hasReads)
  const links = useMemo(() => answerLinks(messages, records, rootPath, canvasIndex), [messages, records, rootPath, canvasIndex])
  const current = hidden && running ? messages.slice(lastUserIndex + 1).findLast(m => m.type==='tool' && (m.status==='running'||m.status==='pending')) : undefined
  const live = current?.type==='tool' ? stepWording(current,canvasIndex,true) : undefined
  const timeline = useContext(TimelineContext)
  let turn = 0
  const turns = timeline.data ? messages.map(m => m.type === 'user' && m.text.trim() ? ++turn : turn) : []
  const threadItems: import('./activityGrouping').ThreadItem[] = hidden
    ? messages.flatMap((m,start) => visible.has(m.id) ? [{kind:'entry' as const,entry:{messages:[m],start}}] : [])
    : groupWorkRuns(groupCanvasActivities(groupFileActivities(messages).filter(entry => entry.file || !isHiddenMessage(entry.messages[0])), canvasIndex), breaksWorkRun)

  const relatedChats = useChatsStore(state=>state.chatsByRoot[rootPath])
  const rows: React.ReactNode[] = []
  const rowTurns: number[] = []
  let footer = 0
  function insertFooters(until:number) {
    while (footer < links.footers.length && links.footers[footer].before <= until) {
      const {node,before}=links.footers[footer++]
      rows.push(node)
      rowTurns.push(turns[Math.max(0,before-1)])
    }
  }
  const renderItem = (item: typeof threadItems[number], itemIndex:number) => {
    if (item.kind === 'entry') {
      return renderEntry(item.entry, item.hideThinking)
    }
    const next = threadItems[itemIndex + 1]
    const nextMessage = next?.kind === 'entry' ? next.entry.messages[0] : next?.steps[0].entry.messages[0]
    return <WorkRun key={item.id} steps={item.steps} live={running && !next}
      endedAt={nextMessage && 'createdAt' in nextMessage ? nextMessage.createdAt : undefined}
      renderStep={step => step.thinkingOnly && step.entry.messages[0].type === 'assistant'
        ? <div className="text-[13.5px]"><ThinkingBlock text={step.entry.messages[0].thinking ?? ''} streaming={false} /></div>
        : renderEntry(step.entry)} />
  }
  threadItems.forEach((item,i)=>{
    const index = item.kind === 'entry' ? item.entry.start : item.steps[0].entry.start
    insertFooters(index)
    const gap = details && pauses.get(messages[index].id)
    if (gap && gap >= 3600000) {
      rows.push(<PauseDivider key={'pause-' + messages[index].id} elapsed={gap} />)
      rowTurns.push(-1)
    }
    rows.push(renderItem(item,i))
    rowTurns.push(turns[index])
    if (jumpChatId && relatedChats && item.kind==='entry') {
      const ids = item.entry.messages.flatMap(m => m.type==='assistant' ? [m.id,m.entryId ?? m.id] : [])
      const matches = ids.length ? quickOutcomes(relatedChats,jumpChatId,ids) : []
      if(matches.length){
        rows.push(<QuickOutcomeLines key={'quick-'+matches[0].id} chats={matches}
          onShow={id=>{
            const panelId=sourcePanelId ?? jumpChatId
            const panel=useAppStore.getState().workspaces.find(w=>w.id===workspaceId)?.panels[panelId]
            const after=panel?.quickChats?.flatMap(c=>c.chatId?[c.chatId]:[]) ?? []
            useQuickPreview.setState({[panelId]:{id,after}})
          }}/>)
        rowTurns.push(turns[index])
      }
    }
  })
  insertFooters(messages.length)

  return (
    <ActivityNavigationProvider workspaceId={workspaceId} rootPath={rootPath} sourcePanelId={sourcePanelId}>
    <AgentReadsContext.Provider value={reads}>
    <CanvasIndexContext.Provider value={canvasIndex}>
    <ThreadPanelContext.Provider value={sourcePanelId}>
    <div className="relative flex-1 min-h-0 flex flex-col">
    <div
      ref={scrollRef}
      onScroll={() => { closeMessageMenu(); handleScroll() }}
      onWheel={beginNavigation}
      onTouchMove={beginNavigation}
      onPointerDown={(event) => {
        const el = event.currentTarget
        const rect = el.getBoundingClientRect()
        const scale = rect.width / el.offsetWidth || 1
        // Only a press in the scrollbar lane begins pointer navigation. Clicking
        // transcript text to activate a panel must not authorize a scroll reset.
        if (event.button === 0 && event.target === el && (event.clientX - rect.left) / scale >= el.clientWidth - 16) {
          beginNavigation()
          heldScrollbarRef.current = navigatingRef.current
        }
      }}
      onKeyDown={(event) => {
        if (event.defaultPrevented) return
        const target = event.target as HTMLElement
        if (target.closest('input, textarea, select, [contenteditable="true"]')) return
        if (event.key === 'PageUp' || event.key === 'PageDown') {
          if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
          if (page(event.key === 'PageUp' ? 'up' : 'down')) {
            event.preventDefault()
            event.stopPropagation()
          }
        } else if (['ArrowUp', 'ArrowDown', 'Home', 'End', ' '].includes(event.key)) beginNavigation()
      }}
      tabIndex={0}
      data-pi-transcript
      className={`flex-1 overflow-y-auto px-4 py-4 min-h-0${contentClassName ? ` ${contentClassName}` : ''}`} data-testid="pi-transcript"
    >
      <div ref={contentRef} data-reading-column data-testid="agent-reading-column" className="space-y-3">
      <ReadingAnchor details={details} content={contentRef}>
      <TimelineShading {...timeline} turns={rowTurns}>{rows}</TimelineShading>
      </ReadingAnchor>
      {hidden && running ? <div data-live-line role="status" aria-live="polite" className="flex items-center gap-[10px] mt-1 mb-[18px] text-muted text-[14px]">
        <span aria-hidden className="size-2 shrink-0 rounded-full" style={{background:'var(--status-working)',boxShadow:'0 0 0 4px rgb(var(--agent-rgb) / .15)'}} />
        {jumpTargets(LIVE_TARGET)}
        <span className="truncate">{t('agent:work.live',{step:live ? stepText(live) : t('agent:work.working')})}</span>
      </div> : showLoading && <LoadingIndicator />}
      {retry && (retry.active || (retry.finalError && !currentTurnHasFailureCard)) && (
        <RetryIndicator state={retry} onAbort={onAbortRetry} />
      )}
      </div>
    </div>
    {messageMenu && <ContextMenu x={messageMenu.x} y={messageMenu.y} anchorRight={messageMenu.anchorRight}
      horizontalBounds={messageMenu.horizontalBounds} wrapItems label={t('agent:chat.history.actions')} onClose={closeMessageMenu}>
      <button type="button" role="menuitem" autoFocus onClick={() => {
        setConfirmRemoval({ remove: messageMenu.remove })
        setMessageMenu(undefined)
      }}>{t('agent:chat.history.removeAfter')}</button>
    </ContextMenu>}
    {confirmRemoval && <ConfirmDialog title={t('agent:chat.history.title')} confirmLabel={t('agent:chat.history.remove')}
      onCancel={() => setConfirmRemoval(undefined)} onConfirm={() => {
        setConfirmRemoval(undefined)
        confirmRemoval.remove()
      }}>
      <p>{t('agent:chat.history.confirm')}</p>
    </ConfirmDialog>}
    {(replyChatKey || details) && <ReplySelectionToolbar
      onAct={replyChatKey && jumpChatId && sourcePanelId ? (entryId,quote,instruction) =>
        void actOnSelection(workspaceId,rootPath,sourcePanelId,{chatId:jumpChatId,entryId,quote,instruction},messages) : undefined}
      sendReply={sendReply} scrollRef={scrollRef} chatKey={replyChatKey} />}
    {!atBottom && (
      <Tooltip label={t('chat:thread.scrollToBottom')} placement="top">
        <button
          onClick={() => {
            stopNavigation()
            positionRef.current = { key: scrollKey, top: 0, atBottom: true }
            scrollMemory.set(scrollKey, { top: 0, atBottom: true })
            restoreScroll()
          }}
          aria-label={t('chat:thread.scrollToBottom')}
          className="absolute bottom-3 right-3 z-10 p-2 rounded-full bg-surface-2 border border-strong text-muted hover:text-primary shadow-lg cate-fade-in"
        >
          <ArrowDown size={14} weight="bold" />
        </button>
      </Tooltip>
    )}
    </div>
    </ThreadPanelContext.Provider>
    </CanvasIndexContext.Provider>
    </AgentReadsContext.Provider>
    </ActivityNavigationProvider>
  )
}

export function RetryIndicator({ state, onAbort }: { state: RetryState; onAbort?: () => void }) {
  const t = useT()
  if (state.active) {
    const attempts = { attempt: state.attempt ?? '?', maxAttempts: state.maxAttempts ?? '?' }
    return (
      <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-warning-tint border border-warning text-[12px]">
        <ArrowClockwise size={13} className="text-warning animate-spin shrink-0" />
        <div className="flex-1 min-w-0">
          <span className="text-warning">
            {state.delayMs != null
              ? t('chat:thread.retry.inSeconds', { ...attempts, seconds: Math.round(state.delayMs / 1000) })
              : t('chat:thread.retry.inUnknown', attempts)}
          </span>
          {state.errorMessage && (
            <div className="text-[11px] text-warning opacity-70 mt-0.5 truncate">{state.errorMessage}</div>
          )}
        </div>
        {onAbort && (
          <button
            onClick={onAbort}
            className="px-2 py-0.5 rounded-md bg-hover hover:bg-hover-strong text-warning text-[11px] shrink-0"
          >
            {t('chat:thread.retry.abort')}
          </button>
        )}
      </div>
    )
  }
  return (
    <div className="flex items-start gap-2 px-3 py-2 rounded-lg bg-danger-tint border border-danger text-[12px]">
      <WarningCircle size={13} weight="fill" className="text-danger shrink-0" />
      <div className="min-w-0 text-danger">
        <span>{t('chat:thread.retry.exhausted')}</span>
        {state.finalError && <details className="mt-1">
          <summary className="cursor-pointer">{t('agent:failureNotice.technicalDetails')}</summary>
          <pre className="whitespace-pre-wrap break-words select-text max-h-[280px] overflow-auto">{state.finalError}</pre>
        </details>}
      </div>
    </div>
  )
}
