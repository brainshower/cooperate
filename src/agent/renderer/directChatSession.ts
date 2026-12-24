import type {
  CateAgentModelRef,
  Chat,
  CodingImageAttachment,
  CodingThinkingLevel,
} from '../../shared/types'
import { useChatsStore } from '../../renderer/stores/chatsStore'
import { forgetOwnSend, useCodingStore, type CodingMessage, type PanelCateAgentState } from './codingStore'
import { applyChatHistory } from './chatHistory'
import { codingClient } from './codingClient'
import { resolveSessionModel } from './codingModelPrefs'
import log from '../../renderer/lib/logger'
import { readChatTranscript, takeChatReadAhead } from '../../renderer/lib/loading/readAheadStore'
import { trackLoad } from '../../renderer/lib/loading/loadQueue'
import type { ComposerPromptMode } from '../../renderer/chat/ChatComposer'
import { agentErrorMessage, agentErrorCode, failureOf } from '../../shared/agentErrorMessage'
import { encodePromptedText, type ContextEnvelope } from '../../shared/contextCapture'
import { messageText, t } from '../../shared/i18n'
import { shownText } from '../../shared/i18n/messageError'

export interface DirectChatTurnOptions {
  images?: CodingImageAttachment[]
  files?: string[]
  /** Context Service (REQ-036): captures pasted into the draft, in chip
   *  order. Each becomes a context block after the typed text; the thread
   *  shows the typed text with pills (REQ-037). */
  contextAttachments?: ContextEnvelope[]
  thinkingLevel?: CodingThinkingLevel
  autoCompactionEnabled?: boolean
  promptMode?: ComposerPromptMode
  promptModeCommand?: string
}

const creating = new Map<string, Promise<boolean>>()
const hydrating = new Map<string, Promise<boolean>>()
/** Counts each chat's session disposals. A start that was under way when its
 *  chat was closed belongs to the session that close ends: it must not be handed
 *  to the chat's next window, nor mark that window's session ready. */
const disposals = new Map<string, number>()

function patchRecovery(panelId: string, patch: Partial<Pick<PanelCateAgentState, 'transcriptLoaded' | 'lastRespondingModel' | 'sessionStarting' | 'sessionRecovery'>>) {
  useCodingStore.setState(state => state.panels[panelId] ? ({ panels: { ...state.panels, [panelId]: { ...state.panels[panelId], ...patch } } }) : state)
}

function clearStartupNotice(panelId: string) {
  const store = useCodingStore.getState()
  const panel = store.panels[panelId]
  if (!panel) return
  store.loadMessages(panelId, panel.messages.filter(message => !(message.type === 'system' && message.code === 'sessionStartFailed')))
}

function startupFailed(panelId: string, error: unknown) {
  clearStartupNotice(panelId)
  const code = agentErrorCode(error, 'startFailedRetry')
  const message = agentErrorMessage(['stopped', 'toolsLoadFailed'].includes(code) ? undefined : error, 'startFailedRetry')
  useCodingStore.getState().appendSystem(panelId, message, 'error', 'sessionStartFailed')
  patchRecovery(panelId, { sessionRecovery: 'startup' })
}

export function directAgentKey(chatId: string): string {
  return `cate-direct:${chatId}`
}

/** The row a failed transcript load leaves in the thread, recognised by its code. */
const isTranscriptLoadError = (message: CodingMessage): boolean => message.type === 'system' && message.code === 'transcriptLoadFailed'

/**
 * Whether this window holds the chat's only copy: its agent ended during the first
 * message (a dropped connection), before Pi wrote anything. Pi saves a chat once
 * an answer completes, so a chat with a finished answer or a tool step was written.
 */
export function chatNeverWritten(panel: PanelCateAgentState | undefined): boolean {
  if (!panel || panel.transcriptLoaded) return false
  const rows = panel.messages
  return rows.some(row => row.type === 'user')
    && !rows.some(row => row.type === 'tool' || (row.type === 'assistant' && (row.stopReason !== undefined || row.entryId !== undefined)))
}

/** The model the chat's last row names when that row is a saved failure. */
function lastFailingModel(rows: CodingMessage[]): CateAgentModelRef | undefined {
  const last = rows.findLast(row => row.type !== 'event')
  return last?.type === 'system' && last.kind === 'error' ? last.failingModel : undefined
}

export function usesTranscriptModel(chat: Chat): boolean {
  return !chat.voice && !chat.workerManaged
}

export function directChatNeedsTranscript(chat: Chat, panel: PanelCateAgentState | undefined): boolean {
  if (chat.quick && chat.lastMessageAt === 0) return false
  return !!chat.sessionFile && !panel?.transcriptLoaded && !panel?.sessionReady && !chatNeverWritten(panel)
}

export function savedDirectChatModel(chat: Chat, panel: PanelCateAgentState | undefined): CateAgentModelRef | undefined {
  return chat.model ?? lastFailingModel(panel?.messages ?? [])
    ?? (usesTranscriptModel(chat) ? panel?.lastRespondingModel : undefined)
}

/** The loaded transcript in place of the window's rows, keeping what arrived meanwhile. */
function showLoaded(panelId: string, loaded: CodingMessage[]): void {
  const current = useCodingStore.getState().panels[panelId]?.messages ?? []
  const arrived = current.filter(message => message.type === 'event' && !loaded.some(row => row.id === message.id))
  // An answer being written while the transcript loaded isn't in it yet (it is
  // saved when it ends): keep what of it has arrived (REQ-006 AC4).
  const writing = current.at(-1)
  const inProgress = writing?.type === 'assistant' && writing.streaming && !loaded.some(row => row.id === writing.id) ? [writing] : []
  useCodingStore.getState().loadMessages(panelId, [...loaded, ...arrived, ...inProgress])
}

/**
 * A chat this window joined while it was running, with no saved file known here
 * (Always-On Server REQ-006 AC4): its panel came by a live layout change, or the
 * chat list doesn't have its file yet. Joining gave only its state and the answer
 * so far, so what was said before (the prompt) is read from the running chat, as
 * a chat opened with its file is. Nothing when this window's rows are the chat
 * (it started here). A chat that has said nothing yet (joined between its start
 * and its first prompt) is read when its next answer starts: by then the prompt
 * is in it.
 */
async function hydrateRunningChat(chat: Chat, workspaceId: string): Promise<void> {
  const panelId = directAgentKey(chat.id)
  const panel = useCodingStore.getState().panels[panelId]
  historyAwaited.delete(panelId)
  if (chat.sessionFile || !panel || panel.transcriptLoaded || chatNeverWritten(panel)) return
  try {
    const state = await window.electronAPI.agentGetState(panelId) as { sessionFile?: string } | null
    if (!state?.sessionFile) return
    const loaded = await window.electronAPI.agentLoadSessionMessages(state.sessionFile, workspaceId) as CodingMessage[]
    if (useCodingStore.getState().panels[panelId]?.transcriptLoaded) return
    if (!loaded.length) { historyAwaited.set(panelId, { chat, workspaceId }); return }
    showLoaded(panelId, loaded)
    patchRecovery(panelId, { transcriptLoaded: true })
  } catch (error) {
    log.debug('[directChatSession] could not read the running chat %s: %O', chat.id, error)
  }
}

/** Chats joined running before they had said anything: read at their next answer's start. */
const historyAwaited = new Map<string, { chat: Chat; workspaceId: string }>()

/** Read saved transcript data without creating a Pi process or resolving a model. */
export async function hydrateDirectChatTranscript(chat: Chat, workspaceId: string): Promise<boolean> {
  const panelId = directAgentKey(chat.id)
  const store = useCodingStore.getState()
  const inFlight = hydrating.get(panelId)
  if (inFlight) return inFlight
  const existingPanel = store.panels[panelId]
  store.init(panelId)
  const sessionFile = chat.sessionFile
  if (!sessionFile || !directChatNeedsTranscript(chat, existingPanel)) return true

  const retired = () => hydrating.get(panelId) !== pending || !useCodingStore.getState().panels[panelId]
  const pending: Promise<boolean> = (async () => {
    const loadEnded = trackLoad()
    try {
      const transcript = await takeChatReadAhead(sessionFile, workspaceId) ?? await readChatTranscript(sessionFile, workspaceId)
      if (retired()) return false
      const loaded = transcript.messages as CodingMessage[]
      showLoaded(panelId, loaded)
      patchRecovery(panelId, { transcriptLoaded: true, sessionRecovery: undefined, lastRespondingModel: transcript.lastRespondingModel })
    } catch (error) {
      if (retired()) return false
      log.warn('[directChatSession] transcript load failed workspace=%s chat=%s: %O', workspaceId, chat.id, error)
      if (!useCodingStore.getState().panels[panelId]?.messages.some(isTranscriptLoadError)) {
        store.appendSystem(panelId, t('agent:chat.notices.transcriptLoadFailed'), 'error', 'transcriptLoadFailed')
      }
      patchRecovery(panelId, { sessionRecovery: 'history' })
      return false
    } finally { loadEnded() }
    return true
  })().finally(() => { if (hydrating.get(panelId) === pending) hydrating.delete(panelId) })
  hydrating.set(panelId, pending)
  return pending
}

export async function ensureDirectChatSession(
  chat: Chat,
  workspaceId: string,
  rootPath: string,
  cwd: string,
  actorDisplayName?: string,
  explicitHumanResume = false,
): Promise<boolean> {
  if (chat.archivedAt || useChatsStore.getState().getChat(rootPath, chat.id)?.archivedAt) return false
  const panelId = directAgentKey(chat.id)
  watchReplies(panelId, rootPath, chat.id)
  watchChatMoves()
  const inFlight = creating.get(panelId)
  if (inFlight) return inFlight

  const disposed = disposals.get(panelId) ?? 0
  const stale = () => (disposals.get(panelId) ?? 0) !== disposed
  const promise = (async () => {
    const store = useCodingStore.getState()
    const existingPanel = store.panels[panelId]
    const startIfUnwritten = !existingPanel?.sessionReady && chatNeverWritten(existingPanel)
    store.init(panelId)
    patchRecovery(panelId, { sessionStarting: true })
    try {
      if (!existingPanel?.sessionReady && !await hydrateDirectChatTranscript(chat, workspaceId)) return false
      const getChat = () => useChatsStore.getState().getChat(rootPath, chat.id) ?? chat
      const retainedModel = existingPanel?.sessionReady || !usesTranscriptModel(chat) ? existingPanel?.model : undefined
      const savedModel = () => retainedModel ?? savedDirectChatModel(getChat(), useCodingStore.getState().panels[panelId])
      const fallback = savedModel() ? undefined : await resolveSessionModel(undefined, workspaceId)
      // The model may have been picked while history or the catalog was loading.
      if (stale()) return false
      const model = savedModel() ?? fallback ?? undefined
      const panel = useCodingStore.getState().panels[panelId]
      if (model && (panel?.model?.provider !== model.provider || panel.model.model !== model.model)) store.setModel(panelId, model)
      // REQ-029: main exclusively creates worker sessions with resolved role tools
      // and ancestry. Mounting their chat may hydrate it, never start a substitute.
      if (chat.workerManaged && (!explicitHumanResume || existingPanel?.sessionReady)) {
        return useCodingStore.getState().panels[panelId]?.sessionReady ?? false
      }
      const current = useChatsStore.getState().getChat(rootPath, chat.id)
      const currentPending = current?.pendingActorName ?? chat.pendingActorName
      const goal = current?.goal ?? chat.goal
      const creationName = chat.workerIdentity?.displayName ?? (currentPending?.trim() || actorDisplayName?.trim() || undefined)
      // Closed before the start reached main: start nothing for a chat no window shows.
      if (stale()) return false
      const result = await codingClient.create({
        panelId,
        askerPanelId: chat.attachedToPanelId ?? chat.hostPanelId,
        ...(chat.attachedToPanelId ? { attachedChat: true } : {}),
        workspaceId,
        cwd,
        workspaceRoot: rootPath,
        model,
        sessionFile: chat.sessionFile ?? undefined,
        ...(startIfUnwritten && chat.sessionFile ? { startIfUnwritten: true } : {}),
        actorDisplayName: creationName,
        ...(goal ? { goal } : {}),
        // Voice REQ-020 c3, c6: main sets this level before the first prompt
        // and loads cate-voice for this chat alone.
        ...(chat.voice ? { voice: { thinkingLevel: chat.voice.thinkingLevel, rootPath, chatId: chat.id,
          ...(chat.voice.lastGuardedCall ? { lastGuardedCall: chat.voice.lastGuardedCall } : {}) } } : {}),
      })
      // The chat was closed while this start was under way: the dispose that
      // followed ends this session, and a reopened chat has started its own.
      if (stale()) return false
      useCodingStore.setState(state => ({ panels: { ...state.panels, [panelId]: { ...state.panels[panelId],
        actorNameError: !result.ok && result.code === 'name-taken' ? (result.messageRef ? messageText(result.messageRef) : result.error) : undefined,
      } } }))
      if (!result.ok) {
        store.setSessionReady(panelId, false)
        if (useCodingStore.getState().panels[panelId]?.modelUnavailable) {
          patchRecovery(panelId, { sessionRecovery: 'startup' })
          return false
        }
        log.warn('[directChatSession] create failed workspace=%s chat=%s: %O', workspaceId, chat.id, result)
        startupFailed(panelId, failureOf(result) ?? result.error)
        return false
      }
      // Runtime preparation can outlive a human editing the name. Apply every
      // pending choice against this actor before consuming the metadata.
      // create() may reuse an already live session on a retry.
      for (;;) {
        const pending = useChatsStore.getState().getChat(rootPath, chat.id)?.pendingActorName
        if (!pending) break
        try {
          await window.electronAPI.actorRename(chat.workerIdentity?.actorId ?? `cate-agent:${workspaceId}:${panelId}`, pending)
        } catch (error) {
          useCodingStore.setState(state => ({ panels: { ...state.panels, [panelId]: { ...state.panels[panelId],
            actorNameError: shownText(error instanceof Error ? error.message : String(error)),
          } } }))
          return false
        }
        if (useChatsStore.getState().getChat(rootPath, chat.id)?.pendingActorName === pending) {
          useChatsStore.getState().patchChat(rootPath, chat.id, { pendingActorName: undefined })
        }
      }
      clearStartupNotice(panelId)
      patchRecovery(panelId, { sessionRecovery: undefined })
      if (!existingPanel?.sessionReady) await hydrateRunningChat(chat, workspaceId)
      if (stale()) return false
      store.setSessionReady(panelId, true)
      return true
    } catch (error) {
      if (stale()) return false
      log.warn('[directChatSession] create failed workspace=%s chat=%s: %O', workspaceId, chat.id, error)
      startupFailed(panelId, error)
      return false
    } finally {
      if (!stale()) patchRecovery(panelId, { sessionStarting: false })
    }
  })().finally(() => { if (creating.get(panelId) === promise) creating.delete(panelId) })
  creating.set(panelId, promise)
  return promise
}

/** Send the first or a later turn through the chat's sole main-agent session. */
export async function promptDirectChat(
  chat: Chat,
  workspaceId: string,
  rootPath: string,
  text: string,
  options: DirectChatTurnOptions = {},
  cwd = rootPath,
  actorDisplayName?: string,
): Promise<boolean> {
  const panelId = directAgentKey(chat.id)
  if (chat.archivedAt || useChatsStore.getState().getChat(rootPath, chat.id)?.archivedAt) return false
  const session = ensureDirectChatSession(chat, workspaceId, rootPath, cwd, actorDisplayName)
  const store = useCodingStore.getState()
  // REQ-036 AC1/AC3: one string is both displayed and prompted — the typed
  // text (tokens included) followed by one context block per attached
  // capture. Pi's session file records exactly this, so the thread renders
  // the same live and after a reload.
  const prompted = encodePromptedText(text, options.contextAttachments ?? [])
  // A brand-new chat has no transcript to hydrate, so show its first message
  // immediately while the agent session starts. Otherwise selecting the newly
  // created chat briefly renders the empty-chat composer before this message
  // arrives and makes the composer jump between layouts.
  const appendedOptimistically = !chat.sessionFile
  // Video Support REQ-028: the message keeps its images, so the thread shows them.
  if (appendedOptimistically) store.appendUser(panelId, prompted, undefined, options.images)
  if (!(await session)) {
    if (appendedOptimistically) forgetOwnSend(panelId)
    return false
  }
  let appended = appendedOptimistically

  const controlUpdates: Promise<unknown>[] = []
  if (options.thinkingLevel) {
    store.setThinkingLevel(panelId, options.thinkingLevel)
    controlUpdates.push(window.electronAPI.agentSetThinkingLevel(panelId, options.thinkingLevel))
  }
  if (options.autoCompactionEnabled != null) {
    store.setAutoCompactionEnabled(panelId, options.autoCompactionEnabled)
    controlUpdates.push(window.electronAPI.agentSetAutoCompaction(panelId, options.autoCompactionEnabled))
  }

  try {
    await Promise.all(controlUpdates)
    if (options.promptMode) {
      await codingClient.prompt(
        panelId,
        options.promptModeCommand?.trim() || `/${options.promptMode}`,
      )
    }
    if (!appendedOptimistically) { store.appendUser(panelId, prompted, undefined, options.images); appended = true }
    noteLastMessage(rootPath, chat.id)
    await codingClient.prompt(panelId, prompted, options.images, options.files)
    return true
  } catch (error) {
    if (appended) forgetOwnSend(panelId)
    log.warn('[directChatSession] prompt failed for %s: %O', panelId, error)
    store.appendSystem(panelId, options.files?.length && error instanceof Error ? `Could not send attachment: ${error.message}` : t('agent:chat.notices.sendFailedRetry'), 'error')
    return false
  }
}

/** Recents sort by the last message, sent or received. */
export function noteLastMessage(rootPath: string, chatId: string, at = Date.now()): void {
  if (useChatsStore.getState().getChat(rootPath, chatId)) useChatsStore.getState().patchChat(rootPath, chatId, { lastMessageAt: at })
}

const replyTargets = new Map<string, { rootPath: string; chatId: string }>()
let watchingReplies = false
/** A finished reply counts as the chat's last message. */
function watchReplies(panelId: string, rootPath: string, chatId: string): void {
  replyTargets.set(panelId, { rootPath, chatId })
  if (watchingReplies || typeof window.electronAPI?.onAgentEvent !== 'function') return
  watchingReplies = true
  window.electronAPI.onAgentEvent((envelope) => {
    if (envelope?.event?.type === 'cate_history_cut') {
      const { root, workspaceId, sessionFile, lastMessageAt } = envelope.event
      const key = envelope.panelId
      if (typeof root !== 'string' || typeof workspaceId !== 'string' || typeof sessionFile !== 'string') return
      const result = { sessionFile, lastMessageAt: typeof lastMessageAt === 'number' ? lastMessageAt : undefined }
      applyChatHistory(root, key, result)
      if (useCodingStore.getState().panels[key]) {
        void readChatTranscript(sessionFile, workspaceId).then(transcript => {
          const current = useChatsStore.getState().getChat(root, key.slice('cate-direct:'.length))
          if (current?.sessionFile === sessionFile) {
            applyChatHistory(root, key, { ...result, messages: transcript.messages })
            patchRecovery(key, { lastRespondingModel: transcript.lastRespondingModel })
          }
        }).catch(error => log.warn('[chat history] refresh failed: %O', error))
      }
      return
    }
    const awaited = historyAwaited.get(envelope?.panelId)
    if (awaited && envelope.event?.type === 'message_start' && (envelope.event as { message?: { role?: unknown } }).message?.role === 'assistant') {
      void hydrateRunningChat(awaited.chat, awaited.workspaceId)
      return
    }
    if (envelope?.event?.type !== 'agent_end') return
    const target = replyTargets.get(envelope.panelId)
    if (target) noteLastMessage(target.rootPath, target.chatId)
  })
}

/** Chats whose window changed from one Pi window to another. A chat that
 *  closed (no window) or newly opened isn't a move: closing ends its session,
 *  and opening starts one in the right window. */
export function movedChats(before: Record<string, Chat[]>, after: Record<string, Chat[]>): Array<{ chatId: string; panelId: string }> {
  const moves: Array<{ chatId: string; panelId: string }> = []
  for (const [root, chats] of Object.entries(after)) {
    if (chats === before[root]) continue
    const old = new Map((before[root] ?? []).map(chat => [chat.id, chat.hostPanelId]))
    for (const chat of chats) {
      const was = old.get(chat.id)
      if (was && chat.hostPanelId && was !== chat.hostPanelId) moves.push({ chatId: chat.id, panelId: chat.hostPanelId })
    }
  }
  return moves
}

let watchingMoves = false
/** Keep main's idea of a live chat's window in step when it's dragged to
 *  another Pi window. Main ignores chats with no running session. */
function watchChatMoves(): void {
  if (watchingMoves || typeof window.electronAPI?.agentSetHostPanel !== 'function') return
  watchingMoves = true
  useChatsStore.subscribe((state, previous) => {
    for (const move of movedChats(previous.chatsByRoot, state.chatsByRoot)) {
      void window.electronAPI.agentSetHostPanel(directAgentKey(move.chatId), move.panelId)
        .catch(error => log.warn('[directChat] could not move the chat window link: %O', error))
    }
  })
}

export function persistDirectSessionFile(rootPath: string, chatId: string, file: string): void {
  const chat = useChatsStore.getState().getChat(rootPath, chatId)
  if (chat && chat.sessionFile !== file) {
    useChatsStore.getState().patchChat(rootPath, chatId, { sessionFile: file })
  }
}

/** Drop a closed chat's in-memory view. Its transcript reloads on reopen. */
export function forgetDirectChatView(chatId: string): void {
  const panelId = directAgentKey(chatId)
  hydrating.delete(panelId)
  useCodingStore.getState().dispose(panelId)
}

export function disposeDirectChatSession(chatId: string, workspaceId: string): void {
  const panelId = directAgentKey(chatId)
  // A start still under way is ended by this dispose; reopening the chat starts afresh.
  disposals.set(panelId, (disposals.get(panelId) ?? 0) + 1)
  creating.delete(panelId)
  hydrating.delete(panelId)
  historyAwaited.delete(panelId)
  if (typeof window.electronAPI?.agentDispose === 'function') {
    void codingClient.dispose(panelId, { stopCodingAgents: true, workspaceId, cause: 'view-closed' })
  }
  useCodingStore.getState().dispose(panelId)
}
