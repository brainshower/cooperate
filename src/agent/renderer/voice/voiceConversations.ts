import { t } from '../../../shared/i18n'
import { affectsAgentAttention } from '../../../shared/attention'
// Voice mode's conversation bridge (Voice Interface REQ-020 … REQ-033).
//
// A ⌘⌃S / ⌘⌃X recording starts and ends in the recording controller; this
// module is what happens around it: the capture at key-down, opening the Voice
// view, creating or continuing a sidebar Pi chat with the words, steering a
// running turn, answering a question, and what each failure shows. It also
// follows every voice conversation's turns, for the Finished row, the sounds
// and the turn log.
import type { AppSettings, CateAgentLifecycle, Chat, Interrupt } from '../../../shared/types'
import { AgentFailure, failureOf, type AgentFailureCode, type AgentFailureInfo } from '../../../shared/agentErrorMessage'
import { buildContextToken, encodePromptedText, parsePromptedText, type ContextEnvelope } from '../../../shared/contextCapture'
import { speechEntryModel, shownSpeechOutcome, speechRecoveryNotice, type SpeechFailure, type SpeechResult, type VoiceSound } from '../../../shared/voice'
import { voiceTurnStarted } from '../../../shared/voiceChat'
import { buildVoiceTurnRow, type VoiceToolCall, type VoiceTurnFacts } from '../../../shared/voiceTurn'
import { endOfTurnQuestion } from '../../../shared/agentStatus'
import { useAppStore } from '../../../renderer/stores/appStore'
import { useChatsStore } from '../../../renderer/stores/chatsStore'
import { useSettingsStore } from '../../../renderer/stores/settingsStore'
import { useProviderReadinessStore } from '../../../renderer/stores/providerReadinessStore'
import { getSidebarLayout, useUIStore } from '../../../renderer/stores/uiStore'
import { useAgentOverviewStore } from '../../../renderer/stores/agentOverviewStore'
import { useInterruptStore } from '../../../renderer/interrupts/interruptStore'
import { fillAnswer } from '../../../renderer/interrupts/answerSessions'
import { playTone } from '../../../renderer/voice/tones'
import { setVoiceModeBridge, voiceController, voiceTurnSettings, type VoiceModeBridge, type VoiceRecordingTurn } from '../../../renderer/voice/voiceRuntime'
import { useCodingStore, type CodingMessage, type PanelCateAgentState, type ToolMessage, forgetOwnSend } from '../codingStore'
import { codingClient } from '../codingClient'
import { decodeAskUser } from '../AgentPanelChrome'
import { attachedForSend, draftWithContextTokens, toAttachment } from '../contextAttachments'
import { directAgentKey, ensureDirectChatSession } from '../directChatSession'
import { arrivals, createAnnouncer, type BackgroundEvent } from './backgroundEvents'
import { newConversationTitle } from './conversationTitle'
import { settledRecord } from './stackModel'
import { hasSelection, takeVoiceCapture } from './voiceCapture'
import { readVoiceSetup, refreshVoiceSetup, useVoiceSetupStore, type VoiceSetup } from './voiceSetup'
import { clearOffer, showStrip, useVoiceModeStore, type AgentFailureReason, type VoiceTurn } from './voiceStore'
import { restoreWatched, watchConversation, watchedChat } from './watched'
import { prepareVoiceTurn, VoiceModelUnavailable } from './prepareVoiceTurn'

/** How long the Cancelled strip offers Restore (REQ-030 c4). */
export const RESTORE_MS = 5000
/** Main settles a turn and reports its final state in two messages. */
const SETTLE_READ_MS = 40

// -----------------------------------------------------------------------------
// The Voice view
// -----------------------------------------------------------------------------

/** Unhide the sidebar that holds the Voice view and make the view active.
 *  Only store state changes: nothing is focused (REQ-018 c2, INV-05). */
export function openVoiceView(): void {
  const side = getSidebarLayout().left.includes('cateAgent') ? 'left' : 'right'
  const ui = useUIStore.getState()
  if (side === 'left') {
    if (ui.leftSidebarHidden) ui.setLeftSidebarHidden(false)
    if (ui.activeLeftSidebarView !== 'cateAgent') ui.setActiveLeftSidebarView('cateAgent')
  } else {
    if (ui.rightSidebarHidden) ui.setRightSidebarHidden(false)
    if (ui.activeRightSidebarView !== 'cateAgent') ui.setActiveRightSidebarView('cateAgent')
  }
}

/** Whether the recording card for `turn` is on screen: the Voice view is the
 *  active view of a shown sidebar, in the turn's workspace, and set up (INV-03). */
export function recordingCardShown(turn: Pick<VoiceTurn, 'wsId'>): boolean {
  if (useAppStore.getState().selectedWorkspaceId !== turn.wsId) return false
  const setup = useVoiceSetupStore.getState().setup.state
  if (setup !== 'ready' && setup !== 'loading') return false
  const ui = useUIStore.getState()
  return getSidebarLayout().left.includes('cateAgent')
    ? !ui.leftSidebarHidden && ui.activeLeftSidebarView === 'cateAgent'
    : !ui.rightSidebarHidden && ui.activeRightSidebarView === 'cateAgent'
}

/** INV-03: the microphone is live only while its card shows. A voice-mode
 *  recording whose card stops showing — the sidebar hidden,
 *  another rail view, another workspace — is cancelled (cancel tone, the
 *  Cancelled strip with Restore). */
function guardRecordingCard(): void {
  const { recording } = useVoiceModeStore.getState()
  const state = voiceController.getSnapshot()
  if (!recording || state.kind !== 'recording' || state.mode === 'dictate') return
  if (!recordingCardShown(recording)) void voiceController.cancel()
}

function rootPathOf(wsId: string): string {
  return useAppStore.getState().workspaces.find(workspace => workspace.id === wsId)?.rootPath ?? ''
}

function sound(name: VoiceSound, settings: Pick<AppSettings, 'voiceSoundsEnabled' | 'voiceFinishedChime'> = useSettingsStore.getState()): void {
  playTone(name, { enabled: settings.voiceSoundsEnabled, chime: settings.voiceFinishedChime })
}

/** A conversation finished, failed or needs the user: its tone, once per
 *  transition, and only in the workspace the user is in (REQ-038, REQ-040 c2).
 *  Nothing here changes the watched conversation. */
const announcer = createAnnouncer({ play: name => sound(name), currentWorkspace: () => useAppStore.getState().selectedWorkspaceId })
function announce(panel: { wsId: string; chatId: string }, event: BackgroundEvent, key: string): void {
  announcer.announce({ wsId: panel.wsId, chatId: panel.chatId, event, key })
}

// -----------------------------------------------------------------------------
// Conversations
// -----------------------------------------------------------------------------

interface VoicePanel { chatId: string; wsId: string; rootPath: string }
/** Every voice conversation this window knows, by its session key. */
const voicePanels = new Map<string, VoicePanel>()

export function registerVoiceChat(chat: Chat, wsId: string, rootPath: string): void {
  if (chat.voice) voicePanels.set(directAgentKey(chat.id), { chatId: chat.id, wsId, rootPath })
}

/** A new sidebar Pi chat running the voice model at its lowest level, watched
 *  from now on (REQ-020 c1, c3). Settings is reapplied before later turns. */
export function createVoiceConversation(wsId: string, rootPath: string, via: 'key' | 'plus', setup: Pick<VoiceSetup, 'model' | 'thinkingLevel'>): Chat {
  if (!setup.model) throw new Error(t('voice:conversationErrors.modelRequired'))
  const model = { provider: setup.model.provider, id: setup.model.id }
  // Titled by its goal once the agent sets one (REQ-028 c4). Created seen: a
  // conversation that never ran a turn has nothing to show on a card; its
  // first turn moves lastActiveAt past this and makes it unseen (GAP-028).
  const now = Date.now()
  const chat = useChatsStore.getState().createChat(rootPath, newConversationTitle(), undefined, undefined, {
    model: { provider: model.provider, model: model.id },
    voice: { model, thinkingLevel: setup.thinkingLevel, createdVia: via, lastActiveAt: now, seenFinishedAt: now, overviewAutoOpened: false },
    titleIsDefault: true,
  })
  registerVoiceChat(chat, wsId, rootPath)
  watchConversation(wsId, rootPath, chat.id, via === 'key' ? 'key-sent' : 'plus')
  return chat
}

/** The + button: a new conversation without recording (REQ-019 c1). */
export async function newConversation(wsId: string, rootPath: string): Promise<Chat | null> {
  const setup = await readVoiceSetup()
  if (!setup.model) { void refreshVoiceSetup(); return null }
  return createVoiceConversation(wsId, rootPath, 'plus', setup)
}

const readyRoots = new Map<string, Promise<void>>()
/** Load a workspace's chats, take up its watched conversation, and follow its
 *  voice conversations. Once per root. */
export function prepareWorkspace(wsId: string, rootPath: string): Promise<void> {
  if (!wsId || !rootPath) return Promise.resolve()
  const key = `${wsId}\0${rootPath}`
  let ready = readyRoots.get(key)
  if (!ready) {
    ready = (async () => {
      await useChatsStore.getState().loadChats(rootPath)
      for (const chat of useChatsStore.getState().getChats(rootPath)) registerVoiceChat(chat, wsId, rootPath)
      await restoreWatched(wsId, rootPath)
    })().catch(() => { readyRoots.delete(key) })
    readyRoots.set(key, ready)
  }
  return ready
}

function patchVoice(rootPath: string, chatId: string, change: (voice: NonNullable<Chat['voice']>) => NonNullable<Chat['voice']>): void {
  const chat = useChatsStore.getState().getChat(rootPath, chatId)
  if (chat?.voice) useChatsStore.getState().patchChat(rootPath, chatId, { voice: change(chat.voice) })
}

// -----------------------------------------------------------------------------
// Words and context
// -----------------------------------------------------------------------------

/** The message as it is prompted and shown: a pill for the capture, then the
 *  words, then the capture's block — exactly as a pasted capture travels. */
export function voiceMessage(words: string, capture: ContextEnvelope | null | undefined): string {
  if (!hasSelection(capture)) return words
  return encodePromptedText(`${buildContextToken(capture)} ${words}`, [capture])
}

/** The words of a sent message, with attached references omitted from the transcript. */
export function spokenWords(text: string): string {
  const { typed, blocks } = parsePromptedText(text)
  const words = blocks.reduce((draft, block) => draft.replaceAll(buildContextToken(block.envelope), ''), typed)
  return words.replace(/^@context\[[^\]\n]*\]\s*/, '').trim()
}

const captureOf = (turn: VoiceTurn): ContextEnvelope | null => turn.capture?.envelope ?? null
/** The capture that travels with this turn, if any (REQ-023 c2, c3). */
const sentCapture = (turn: VoiceTurn): ContextEnvelope | null => turn.include && hasSelection(captureOf(turn)) ? captureOf(turn) : null

/** Why the agent did not respond, read from whatever its provider or process
 *  said. The strip words the reason: never a status code or a response body
 *  (REQ-030 c6). */
export function plainAgentReason(message: string | undefined, failure?: AgentFailureInfo): AgentFailureReason {
  // A failure the agent host reported is told by its code; what its process
  // printed (the detail) is read like any provider text.
  if (failure) return providerReason(String(failure.messageRef.params?.detail ?? '')) ?? REASON_BY_CODE[failure.code] ?? 'error'
  return providerReason(message ?? '') ?? 'error'
}

/** The reason in text a provider, Pi or the OS wrote. */
function providerReason(message: string): AgentFailureReason | undefined {
  const text = message.toLowerCase()
  if (/no longer available|model[^.]*(not found|unknown|does not exist)/.test(text)) return 'model-gone'
  if (/\b401\b|\b403\b|unauthor|forbidden|api key|invalid.{0,20}key|credential|sign.?in|expired/.test(text)) return 'sign-in'
  if (/\b429\b|rate.?limit|quota|too many requests|overloaded|capacity/.test(text)) return 'rate-limit'
  if (/network|econn|enotfound|fetch failed|socket|timed? ?out|timeout|offline|dns/.test(text)) return 'network'
  if (/exited|session (is )?(gone|ended)/.test(text)) return 'stopped'
  return undefined
}

/** The reason for each failure the agent host reports itself. A code that is
 *  not listed reads as a plain error. */
const REASON_BY_CODE: Partial<Record<AgentFailureCode, AgentFailureReason>> = {
  modelGone: 'model-gone',
  rateLimited: 'rate-limit',
  piTimeout: 'network',
  processExited: 'stopped',
  processEnded: 'stopped',
  piExited: 'stopped',
  piExitedDuringStartup: 'stopped',
  noSession: 'stopped',
  queuedSessionEnded: 'stopped',
  sessionEndedBeforeQueue: 'stopped',
}

/** The coded failure a panel's lifecycle holds, if its failure has a code. */
const lifecycleFailure = (lifecycle: CateAgentLifecycle | undefined): AgentFailureInfo | undefined =>
  lifecycle?.errorCode ? failureOf({ code: lifecycle.errorCode, messageRef: lifecycle.errorRef }) : undefined

// -----------------------------------------------------------------------------
// Turn tracking: the Finished row, the sounds and the turn log
// -----------------------------------------------------------------------------

interface Track {
  panel: VoicePanel
  sentAt: number
  /** When tracking began, by this window's clock. */
  since: number
  /** Set when the turn came from a recording; typed turns are not logged. */
  turn?: VoiceTurn
  /** The message as sent, for Retry. */
  text: string
  attachments?: ContextEnvelope[]
  contextSent: boolean
  toolsBefore: Set<string>
  firstActionAt: number | null
  questions: number
  /** The open questions' ids, as last seen. */
  asked: string[]
  /** When the turn stopped running; its final state is read a moment later. */
  settledAt?: number
  /** Recordings that joined this turn — a steer, an answer — each logged as
   *  its own row when the turn settles (REQ-033 c1, one row per recording). */
  joined: Joined[]
}
interface Joined {
  turn: VoiceTurn; text: string; contextSent: boolean; sentAt: number
  /** When it reached the agent: the calls made from then on are its own. */
  at: number
}
const tracks = new Map<string, Track>()
const settling = new Map<string, ReturnType<typeof setTimeout>>()

function toolIds(slice: PanelCateAgentState | undefined): Set<string> {
  return new Set((slice?.messages ?? []).filter((message): message is ToolMessage => message.type === 'tool').map(message => message.toolCallId))
}

function startTrack(panelId: string, options: { sentAt: number; turn?: VoiceTurn; text: string; contextSent?: boolean; attachments?: ContextEnvelope[] }): void {
  const panel = voicePanels.get(panelId)
  if (!panel) return
  const slice = useCodingStore.getState().panels[panelId]
  tracks.set(panelId, { panel, sentAt: options.sentAt, since: Math.min(options.sentAt, Date.now()), turn: options.turn, text: options.text, attachments: options.attachments, contextSent: options.contextSent ?? false,
    toolsBefore: toolIds(slice), firstActionAt: null, questions: slice?.uiRequests.length ?? 0, asked: (slice?.uiRequests ?? []).map(request => request.id), joined: [] })
  // REQ-031 c2: the interrupted marker clears when the next turn starts.
  // Active from now: a conversation made for these words (created seen, after
  // the send) becomes unseen with its first turn.
  patchVoice(panel.rootPath, panel.chatId, voice => ({ ...voiceTurnStarted(voice, Math.max(options.sentAt, Date.now())), lastOutcome: 'running' }))
}

/** A recording that went into a running turn — a steer, or the answer to its
 *  question — gets its own row when that turn settles. With no turn to join,
 *  it is written now. */
function joinTrack(panelId: string, chat: Chat, wsId: string, joining: Omit<Joined, 'at'>): void {
  const item: Joined = { ...joining, at: Date.now() }
  const track = tracks.get(panelId)
  if (track) { track.joined.push(item); return }
  logFacts(wsId, { ...speechFacts(item.turn), ...modelFacts(chat), sentAt: item.sentAt, transcript: spokenWords(item.text), contextSent: item.contextSent,
    toolCalls: [], firstActionAt: null, settledAt: Date.now(), outcome: 'finished' })
}

function logFacts(wsId: string, facts: VoiceTurnFacts): void {
  if (!wsId) return
  void window.electronAPI.voiceLogTurn({ workspaceId: wsId, row: buildVoiceTurnRow(facts) }).catch(() => { /* Main logs disk failures; the turn is unaffected. */ })
}

/** The service that failed last, as the turn log names it. */
function failedSpeechFacts(failure: SpeechFailure, settings: Pick<AppSettings, 'voiceSpeechChain'>): Pick<VoiceTurnFacts, 'service' | 'sttServiceLabel' | 'sttModel'> {
  const service = failure.service ?? settings.voiceSpeechChain[0].service
  const entry = settings.voiceSpeechChain.find(candidate => candidate.service === service) ?? { service }
  const attempt = failure.attempts?.find(candidate => candidate.service === service && candidate.serviceLabel === failure.serviceLabel && candidate.model)
  return { service, ...(failure.serviceLabel ? { sttServiceLabel: failure.serviceLabel } : {}), sttModel: attempt?.model ?? speechEntryModel(entry) }
}

function speechFacts(turn: VoiceTurn, settings: Pick<AppSettings, 'voiceSpeechChain'> = useSettingsStore.getState()): Pick<VoiceTurnFacts, 'mode' | 'sentAt' | 'service' | 'sttServiceLabel' | 'sttModel' | 'speech' | 'audioMs' | 'capture'> {
  const primary = settings.voiceSpeechChain[0]
  const service = turn.speech?.service ?? primary.service
  return {
    mode: turn.mode, sentAt: turn.sentAt ?? turn.startedAt, service, sttModel: turn.speech?.model ?? speechEntryModel(primary),
    ...(turn.speech?.serviceLabel ? { sttServiceLabel: turn.speech.serviceLabel } : {}),
    ...(turn.speech ? { speech: { audioMs: turn.speech.audioMs, firstWordMs: turn.speech.firstWordMs, finalizeMs: turn.speech.finalizeMs, attempts: turn.speech.attempts } } : {}),
    audioMs: Math.max(0, (turn.sentAt ?? Date.now()) - turn.startedAt),
    capture: captureOf(turn),
  }
}

function modelFacts(chat: Chat | undefined): Pick<VoiceTurnFacts, 'model' | 'thinkingLevel' | 'chatId'> {
  if (!chat?.voice) return {}
  return { model: `${chat.voice.model.provider}/${chat.voice.model.id}`, thinkingLevel: chat.voice.thinkingLevel, chatId: chat.id }
}

function lastAssistant(messages: CodingMessage[]): Extract<CodingMessage, { type: 'assistant' }> | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message.type === 'assistant') return message
    if (message.type === 'user') return undefined
  }
  return undefined
}

function finishTrack(panelId: string): void {
  const track = tracks.get(panelId)
  const slice = useCodingStore.getState().panels[panelId]
  if (!track || !slice || slice.running) return
  tracks.delete(panelId)
  const { panel } = track
  const now = track.settledAt ?? Date.now()
  const reply = lastAssistant(slice.messages)
  const state = slice.lifecycle.state === 'failed' || reply?.stopReason === 'error' ? 'failed'
    : slice.lifecycle.state === 'aborted' || reply?.stopReason === 'aborted' ? 'aborted' : 'settled'
  // A turn that ends on a question — in its reply, or as a request the agent
  // raised and the user has not answered (an access or join request) — needs
  // the user; it has not finished (REQ-026 c5, REQ-038 c2).
  const question = state === 'settled' && (!!endOfTurnQuestion(reply?.text ?? '', 'settled') || awaitingUser(panel, track.since))
  const skipped = new Set(slice.messages.flatMap(message => message.type === 'event' && message.event.kind === 'voice-skip' ? [message.event.toolCallId] : []))
  const calls = slice.messages.filter((message): message is ToolMessage => message.type === 'tool' && !track.toolsBefore.has(message.toolCallId))
  const asCall = (message: ToolMessage): VoiceToolCall => ({ name: message.name, args: message.args, outcome: skipped.has(message.toolCallId) ? 'skipped' : message.status === 'error' || message.status === 'denied' ? 'error' : 'ok' })
  // Each recording that joined the turn owns the calls made after it arrived.
  const joined = [...track.joined].sort((a, b) => a.at - b.at)
  const segmentOf = (message: ToolMessage): number => {
    let index = -1
    joined.forEach((item, at) => { if ((message.createdAt ?? 0) >= item.at) index = at })
    return index
  }
  const mine = calls.filter(message => segmentOf(message) === -1)
  const toolCalls = mine.map(asCall)
  const chat = useChatsStore.getState().getChat(panel.rootPath, panel.chatId)
  const watched = watchedChat(panel.wsId, panel.rootPath)?.id === panel.chatId

  if (state === 'settled' && !question) {
    // REQ-026 c5: the Finished row, send → settled, and the chime.
    void window.electronAPI.agentAppendVoiceEvent(panelId, { kind: 'voice-finished', at: new Date(now).toISOString(), durationMs: Math.max(0, now - track.sentAt) }).catch(() => {})
    announce(panel, 'finished', `settled:${track.sentAt}`)
  } else if (state === 'settled') {
    announce(panel, 'needs-you', `settled:${track.sentAt}`)
  } else if (state === 'failed') {
    announce(panel, 'failed', `settled:${track.sentAt}`)
    // REQ-030 c2: the strip belongs to the view's conversation.
    if (watched) showStrip({ kind: 'agent', wsId: panel.wsId, chatId: panel.chatId, text: track.text, ...(track.attachments?.length && { attachments: track.attachments }), ...withSignIn(plainAgentReason(slice.lifecycle.errorMessage, lifecycleFailure(slice.lifecycle)), panel.chatId) })
  }

  const outcome = state === 'failed' ? 'failed' as const : state === 'aborted' ? 'cancelled' as const : question ? 'needs-input' as const : 'finished' as const
  const failure = state === 'failed' ? { failure: 'agent' as const } : {}
  if (track.turn) {
    logFacts(panel.wsId, {
      ...speechFacts(track.turn), ...modelFacts(chat), sentAt: track.sentAt,
      transcript: spokenWords(track.text), contextSent: track.contextSent, toolCalls,
      firstActionAt: mine.length ? mine[0].createdAt ?? track.firstActionAt : null, settledAt: now, outcome, ...failure,
    })
  }
  joined.forEach((item, index) => {
    const own = calls.filter(message => segmentOf(message) === index)
    logFacts(panel.wsId, {
      ...speechFacts(item.turn), ...modelFacts(chat), sentAt: item.sentAt,
      transcript: spokenWords(item.text), contextSent: item.contextSent, toolCalls: own.map(asCall),
      firstActionAt: own[0]?.createdAt ?? null, settledAt: now, outcome, ...failure,
    })
  })
  // The goal is the conversation's title everywhere (REQ-028 c4).
  const goal = useAgentOverviewStore.getState().workspaces[panel.wsId]?.find(overview => overview.actor.id === voiceActorId(panel.wsId, panel.chatId))?.goal
  // REQ-036 c1: a conversation that finished while watched has been seen.
  if (chat?.voice) useChatsStore.getState().patchChat(panel.rootPath, panel.chatId, { voice: { ...settledRecord(chat.voice, { at: now, finished: state === 'settled' && !question, watched }), lastOutcome: outcome }, ...(goal && goal !== chat.title ? { title: goal } : {}) })
}

/** A request the conversation's agent raised since `since` that still waits on
 *  the user. Information-only records ask nothing. */
function awaitingUser(panel: VoicePanel, since: number): boolean {
  const actorId = voiceActorId(panel.wsId, panel.chatId)
  return useInterruptStore.getState().pending.some(record => record.state === 'pending' && !record.mergedInto && affectsAgentAttention(record)
    && record.workspaceId === panel.wsId && (record.actor.id === actorId || record.askerPanelId === directAgentKey(panel.chatId)) && record.createdAt >= since)
}

export function voiceActorId(wsId: string, chatId: string): string {
  return `cate-agent:${wsId}:${directAgentKey(chatId)}`
}

function followPanel(panelId: string, slice: PanelCateAgentState, previous: PanelCateAgentState | undefined): void {
  // A turn that starts with no recording behind it was typed.
  if (slice.running && !previous?.running && !tracks.has(panelId)) {
    const typed = [...slice.messages].reverse().find(message => message.type === 'user')
    startTrack(panelId, { sentAt: Date.now(), text: typed?.type === 'user' ? typed.text : '' })
  }
  const track = tracks.get(panelId)
  if (!track) return
  if (track.firstActionAt === null) {
    const first = slice.messages.find((message): message is ToolMessage => message.type === 'tool' && !track.toolsBefore.has(message.toolCallId))
    if (first) track.firstActionAt = first.createdAt ?? Date.now()
  }
  // A question opened mid-turn needs the user now.
  const asked = slice.uiRequests.map(request => request.id)
  for (const id of arrivals(track.asked, asked)) announce(track.panel, 'needs-you', `ask:${id}`)
  track.asked = asked
  track.questions = asked.length
  // Settled: it stopped running, or it failed before it ran. A failure left
  // from an earlier turn does not settle the next one (GAP-025).
  if (!slice.running && (previous?.running || (slice.lifecycle.state === 'failed' && previous?.lifecycle.state !== 'failed'))) {
    track.settledAt ??= Date.now()
    clearTimeout(settling.get(panelId))
    settling.set(panelId, setTimeout(() => { settling.delete(panelId); finishTrack(panelId) }, SETTLE_READ_MS))
  }
}

/** The other half of the needs-input derivation: an interrupt — an approval,
 *  or a question — raised by a voice conversation's agent (REQ-038 c2). A
 *  question's dialog shares its key with the open question above. */
function followInterrupts(pending: readonly Interrupt[], previous: readonly Interrupt[]): void {
  const known = new Set(previous.map(record => record.id))
  for (const record of pending) {
    if (known.has(record.id) || record.state !== 'pending' || record.mergedInto || !record.blocking) continue
    const panel = [...voicePanels.values()].find(item => record.workspaceId === item.wsId
      && (record.askerPanelId === directAgentKey(item.chatId) || record.actor.id === voiceActorId(item.wsId, item.chatId)))
    if (panel) announce(panel, 'needs-you', `ask:${record.dialogId ?? record.id}`)
  }
}

function followAgentEvent(envelope: { panelId?: string; event?: { type?: string; [key: string]: unknown } }): void {
  const panel = envelope.panelId ? voicePanels.get(envelope.panelId) : undefined
  if (!panel || !envelope.event) return
  if (envelope.event.type === 'cate_voice_guard') {
    const record = envelope.event.record as NonNullable<Chat['voice']>['lastGuardedCall'] | null
    patchVoice(panel.rootPath, panel.chatId, ({ lastGuardedCall: _previous, ...voice }) => record ? { ...voice, lastGuardedCall: record } : voice)
  } else if (envelope.event.type === 'cate_voice_summary' && typeof envelope.event.summary === 'string') {
    const summary = envelope.event.summary
    patchVoice(panel.rootPath, panel.chatId, voice => ({ ...voice, summary }))
  }
}

// -----------------------------------------------------------------------------
// Sending
// -----------------------------------------------------------------------------

export type Delivery = 'prompted' | 'steered' | 'answered' | 'drafted' | 'failed'

/** Put words in a conversation's composer, unsent (REQ-024 c3, REQ-030 c4, c5).
 *  A ⌘⌃S capture goes with them as an attached pill; a ⌘⌃X capture stays a
 *  clickable chip there until sent (REQ-023 c5). */
export function draftInComposer(chat: Chat, words: string, turn?: VoiceTurn): void {
  const panelId = directAgentKey(chat.id)
  const store = useCodingStore.getState()
  store.init(panelId)
  const capture = turn ? sentCapture(turn) : null
  const current = store.panels[panelId]?.draft ?? ''
  const join = (text: string) => current.trim() ? `${current.trimEnd()} ${text}` : text
  if (turn?.acts === 'new' && hasSelection(capture)) {
    const attachment = toAttachment(capture)
    store.setDraft(panelId, join(`${attachment.token} ${words}`))
    store.setDraftContext(panelId, [...(store.panels[panelId]?.draftContext ?? []).filter(item => item.key !== attachment.key), attachment])
  } else {
    store.setDraft(panelId, join(words))
  }
  // Kept with the draft: the chip's state, and the recording's facts for the turn log.
  if (turn) useVoiceModeStore.setState(state => ({ offers: { ...state.offers, [chat.id]: { turn, include: turn.include } } }))
}

function agentFailed(wsId: string, chatId: string, text: string, error: unknown, attachments?: ContextEnvelope[]): Delivery {
  sound('failed')
  const reason = error instanceof VoiceModelUnavailable ? 'model-gone' : plainAgentReason(error instanceof Error ? error.message : String(error), failureOf(error))
  showStrip({ kind: 'agent', wsId, chatId, text, ...(attachments?.length && { attachments }), ...withSignIn(reason, chatId) })
  return 'failed'
}

/** The voice model's provider: Settings → Voice, else the conversation's own. */
function voiceProvider(chatId: string): string | undefined {
  const selected = useSettingsStore.getState().voiceModel?.provider
  if (selected) return selected
  for (const chats of Object.values(useChatsStore.getState().chatsByRoot)) {
    const chat = chats.find(candidate => candidate.id === chatId)
    if (chat) return chat.voice?.model.provider
  }
  return undefined
}

/** A failure while the voice model's sign-in has expired is a sign-in problem,
 *  whatever Pi called it: Pi refuses a signed-out provider's model as unavailable. */
export function withSignIn(reason: AgentFailureReason, chatId: string): { reason: AgentFailureReason; provider?: string } {
  const provider = voiceProvider(chatId)
  const expired = !!provider && useProviderReadinessStore.getState().verifications[provider]?.health === 'needsReauth'
  if (expired) return { reason: 'sign-in', provider }
  return reason === 'sign-in' && provider ? { reason, provider } : { reason }
}

/** Whether `text` is the thread's latest message from the user — as typed or
 *  as a steer — with no reply after it. Failure rows, tool rows and an
 *  intermediate tool-use or errored reply do not count as a reply. */
function threadEndsWith(panelId: string, text: string): boolean {
  const messages = useCodingStore.getState().panels[panelId]?.messages ?? []
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message.type === 'user') return message.text === text || message.text === `(steer) ${text}`
    if (message.type === 'assistant' && message.text && (message.stopReason === 'stop' || message.stopReason === 'length')) return false
  }
  return false
}

/** Start a new turn with `text`, a whole message. */
async function promptConversation(chat: Chat, wsId: string, rootPath: string, text: string, options: { sentAt: number; turn?: VoiceTurn; contextSent: boolean; retry?: boolean; attachments?: ContextEnvelope[] }): Promise<Delivery> {
  const panelId = directAgentKey(chat.id)
  const store = useCodingStore.getState()
  // Starting the session readies the chat's slice; a brand-new chat then shows
  // its message while the session starts.
  const session = ensureDirectChatSession(chat, wsId, rootPath, rootPath)
  const fresh = !chat.sessionFile
  // A retry re-sends a message the thread already shows (REQ-030 c2, REQ-031
  // c1) — unless it never got there: a start that failed threw before the row
  // was appended, so the retry appends it now (GAP-034).
  const appendEarly = !options.retry || !threadEndsWith(panelId, text)
  if (fresh && appendEarly) store.appendUser(panelId, text)
  let appended = fresh && appendEarly
  try {
    if (!(await session)) {
      const lifecycle = useCodingStore.getState().panels[panelId]?.lifecycle
      const failure = lifecycleFailure(lifecycle)
      throw failure ? new AgentFailure(failure.code, failure.messageRef.params) : new Error(lifecycle?.errorMessage ?? t('voice:conversationErrors.agentDidNotStart'))
    }
    await prepareVoiceTurn(rootPath, chat.id)
    chat = useChatsStore.getState().getChat(rootPath, chat.id) ?? chat
    // Starting the session can reload the thread from the saved conversation,
    // which lacks a message Pi never received: decide again after it.
    const append = fresh ? appendEarly : !options.retry || !threadEndsWith(panelId, text)
    if (!fresh && append) { useCodingStore.getState().appendUser(panelId, text); appended = true }
    if (!append) {
      const reused = useCodingStore.getState().panels[panelId]?.messages.filter(message => message.type === 'user').at(-1)
      if (reused?.type === 'user' && reused.delivery) useCodingStore.getState().setUserDelivery(panelId, reused.id)
    }
    startTrack(panelId, { sentAt: options.sentAt, turn: options.turn, text, contextSent: options.contextSent, attachments: options.attachments })
    await codingClient.prompt(panelId, text, undefined, undefined, options.attachments)
    // A successful send clears the strip (REQ-030 c6).
    showStrip(null)
    return 'prompted'
  } catch (error) {
    // REQ-030 c2: the prompt call threw. The words are in the thread; Retry re-sends them.
    if (appended) forgetOwnSend(panelId)
    tracks.delete(panelId)
    patchVoice(rootPath, chat.id, voice => ({ ...voice, lastOutcome: 'failed' }))
    if (options.turn) {
      logFacts(wsId, { ...speechFacts(options.turn), ...modelFacts(chat), sentAt: options.sentAt, transcript: spokenWords(text), contextSent: options.contextSent,
        toolCalls: [], firstActionAt: null, settledAt: Date.now(), outcome: 'failed', failure: 'agent' })
    }
    return agentFailed(wsId, chat.id, text, error, options.attachments)
  }
}

/** Deliver words to a conversation: answer its open question, steer its
 *  running turn, or start a new turn (REQ-025). `message` is the whole message
 *  when the caller has already put the capture in it. */
export async function sendToConversation(chat: Chat, wsId: string, rootPath: string, words: string, options: { turn?: VoiceTurn; sendImmediately?: boolean; message?: { text: string; contextSent: boolean; attachments?: ContextEnvelope[] } } = {}): Promise<Delivery> {
  const panelId = directAgentKey(chat.id)
  const { turn } = options
  const capture = options.message ? null : turn ? sentCapture(turn) : null
  const text = options.message?.text ?? voiceMessage(words, capture)
  const contextSent = options.message?.contextSent ?? !!capture
  const attachments = options.message?.attachments ?? (capture ? [capture] : undefined)
  // "+ context" marks a continue turn that carried its capture (REQ-023 c3).
  const marker = contextSent && turn?.acts === 'continue'
  registerVoiceChat(chat, wsId, rootPath)
  const sentAt = turn?.sentAt ?? Date.now()
  const slice = useCodingStore.getState().panels[panelId]
  const question = slice?.uiRequests[0]
  if (question) {
    // REQ-025 c4: prompt and steer refuse while a dialog is open.
    const asked = decodeAskUser(question)
    // Only an ask_user question takes spoken words as its answer. Any other
    // dialog — a confirm, a select — is the user's to answer by hand: the words
    // wait in the composer and nothing is submitted (INV-08).
    if (!asked) { draftInComposer(chat, words, turn); return 'drafted' }
    const freeText = asked.every(item => !item.options?.length || item.allowOther)
    const record = useInterruptStore.getState().pending.find(item => item.state === 'pending' && !item.mergedInto && item.dialogId === question.id)
    if (!freeText || !record) { draftInComposer(chat, words, turn); return 'drafted' }
    if (options.sendImmediately === false) {
      fillAnswer(record.id, words)
      // The words wait in the question's answer field, on the user (REQ-033 c1).
      if (turn) logFacts(wsId, { ...speechFacts(turn), ...modelFacts(chat), sentAt, transcript: words, contextSent: false, outcome: 'needs-input' })
      return 'drafted'
    }
    try {
      const questions = 'questions' in record.payload ? record.payload.questions : []
      await window.electronAPI.interruptRespond({ id: record.id, resolution: 'accept', answer: { choices: questions.map(() => []), text: words } })
      showStrip(null)
      if (turn) joinTrack(panelId, chat, wsId, { turn, text: words, contextSent: false, sentAt })
      return 'answered'
    } catch {
      fillAnswer(record.id, words)
      return 'drafted'
    }
  }
  if (slice?.running) {
    // REQ-025 c2: the words steer the running turn, shown as the Pi chat shows a steer.
    const messageId = useCodingStore.getState().appendUser(panelId, text, 'sending')
    try {
      await codingClient.steer(panelId, text, undefined, messageId, undefined, attachments)
      if (marker) void appendContextMarker(panelId)
      showStrip(null)
      if (turn) joinTrack(panelId, chat, wsId, { turn, text, contextSent, sentAt })
      return 'steered'
    } catch (error) {
      forgetOwnSend(panelId)
      if (turn) logFacts(wsId, { ...speechFacts(turn), ...modelFacts(chat), sentAt, transcript: spokenWords(text), contextSent, toolCalls: [], firstActionAt: null, settledAt: Date.now(), outcome: 'failed', failure: 'agent' })
      useCodingStore.getState().setUserDelivery(panelId, messageId, 'failed')
      return agentFailed(wsId, chat.id, text, error, attachments)
    }
  }
  const delivery = await promptConversation(chat, wsId, rootPath, text, { sentAt, turn, contextSent, attachments })
  if (delivery === 'prompted' && marker) void appendContextMarker(panelId)
  return delivery
}

async function appendContextMarker(panelId: string): Promise<void> {
  await window.electronAPI.agentAppendVoiceEvent(panelId, { kind: 'voice-context', at: new Date().toISOString() }).catch(() => {})
}

/** Retry after an agent failure: the message again, as a new prompt (REQ-030 c2). */
export async function retryAgent(wsId: string, rootPath: string, chatId: string, text: string, attachments?: ContextEnvelope[]): Promise<Delivery> {
  const chat = useChatsStore.getState().getChat(rootPath, chatId)
  if (!chat) return 'failed'
  showStrip(null)
  registerVoiceChat(chat, wsId, rootPath)
  return promptConversation(chat, wsId, rootPath, text, { sentAt: Date.now(), contextSent: !!attachments?.length, retry: true, attachments })
}

/** Retry after a quit mid-turn: only the last user message, as a new prompt (REQ-031 c1). */
export async function retryInterrupted(wsId: string, rootPath: string, chat: Chat): Promise<Delivery> {
  const text = chat.voice?.interrupted?.lastUserMessage ?? ''
  if (!text.trim()) {
    patchVoice(rootPath, chat.id, voice => voiceTurnStarted(voice, Date.now()))
    return 'failed'
  }
  return retryAgent(wsId, rootPath, chat.id, text)
}

/** Send what is in a conversation's composer when a recording put it there.
 *  Returns false when there is nothing of voice's in it, and the composer's
 *  own send runs. */
export async function sendComposer(chat: Chat, wsId: string, rootPath: string): Promise<boolean> {
  const offer = useVoiceModeStore.getState().offers[chat.id]
  if (!offer) return false
  const panelId = directAgentKey(chat.id)
  const slice = useCodingStore.getState().panels[panelId]
  const context = slice?.draftContext ?? []
  const draft = draftWithContextTokens(slice?.draft ?? '', context)
  if (!draft || slice?.stopping) return true
  const turn: VoiceTurn = { ...offer.turn, include: offer.include, sentAt: Date.now() }
  const attached = attachedForSend(slice?.draft ?? '', context)
  clearOffer(chat.id)
  useCodingStore.getState().setDraft(panelId, '')
  useCodingStore.getState().setDraftContext(panelId, [])
  // A continued recording offers its capture separately from pasted pills.
  const capture = turn.acts === 'continue' ? sentCapture(turn) : null
  const attachments = capture ? [capture, ...attached] : attached
  const body = capture ? `${buildContextToken(capture)} ${draft}` : draft
  await sendToConversation(chat, wsId, rootPath, draft, {
    turn, message: { text: encodePromptedText(body, attachments), contextSent: attachments.length > 0, attachments },
  })
  return true
}

// -----------------------------------------------------------------------------
// The recording, start to finish
// -----------------------------------------------------------------------------

const voiceOf = (turn: VoiceRecordingTurn): VoiceTurn | null => (turn.target?.voice as VoiceTurn | undefined) ?? null

let restoreTimer: ReturnType<typeof setTimeout> | undefined
function endRestore(): void {
  clearTimeout(restoreTimer)
  restoreTimer = undefined
}

async function begin(mode: 'new' | 'continue', wsId: string): Promise<VoiceTurn | null> {
  // First, before any await and before anything is shown: what the user had
  // selected (REQ-023 c1, INV-05).
  const capture = takeVoiceCapture()
  useVoiceModeStore.setState({ composerCapture: null })
  const rootPath = rootPathOf(wsId)
  // Only then the sidebar, and it takes no focus (REQ-018 c2).
  openVoiceView()
  if (!wsId || !rootPath) return null
  const [setup, record] = await Promise.all([refreshVoiceSetup(), capture.ready, prepareWorkspace(wsId, rootPath)])
  // REQ-019 c3: no recording, the failed tone, and the view open on the state.
  // A missing key or a blocked microphone is found by the recording's own
  // check, which plays the tone for it.
  if (setup.state === 'no-model') { sound('failed'); return null }
  const watched = watchedChat(wsId, rootPath)
  // REQ-021 c4: ⌘⌃X with nothing to continue behaves as ⌘⌃S.
  const acts = mode === 'continue' && watched ? 'continue' : 'new'
  const turn: VoiceTurn = {
    id: crypto.randomUUID(), sessionId: '', wsId, rootPath, mode, acts,
    chatId: acts === 'continue' ? watched!.id : null,
    capture: record, include: true, startedAt: Date.now(),
  }
  endRestore()
  useVoiceModeStore.setState(state => ({ recording: turn, strip: state.strip?.kind === 'cancelled' ? null : state.strip }))
  return turn
}

/** The turn as it stands in the store: the chip may have been clicked since key-down. */
function currentTurn(turn: VoiceRecordingTurn): VoiceTurn | null {
  const initial = voiceOf(turn)
  if (!initial) return null
  const { recording, transcribing } = useVoiceModeStore.getState()
  const live = [recording, transcribing].find(candidate => candidate?.id === initial.id)
  return { ...(live ?? initial), sessionId: turn.sessionId, startedAt: turn.startedAt, sentAt: turn.stoppedAt ?? Date.now() }
}

function clearLive(id: string): void {
  useVoiceModeStore.setState(state => ({
    recording: state.recording?.id === id ? null : state.recording,
    transcribing: state.transcribing?.id === id ? null : state.transcribing,
  }))
}

/** The conversation a turn's words go to, created now for a new one. */
async function conversationFor(turn: VoiceTurn): Promise<Chat | null> {
  const continued = turn.acts === 'continue' && turn.chatId ? useChatsStore.getState().getChat(turn.rootPath, turn.chatId) : undefined
  if (continued) return continued
  // A ⌘⌃X whose conversation was closed before the words arrived goes to a new
  // one, as ⌘⌃X does with nothing to continue (REQ-021 c4): words are never
  // dropped (INV-11, GAP-026).
  const setup = await readVoiceSetup()
  if (!setup.model) return null
  return createVoiceConversation(turn.wsId, turn.rootPath, 'key', setup)
}

async function appendRecoveryNotice(chat: Chat, turn: VoiceTurn, result: SpeechResult): Promise<void> {
  const notice = speechRecoveryNotice(result)
  if (!notice) return
  const panelId = directAgentKey(chat.id)
  // Hydrate an existing thread before adding a local, ordinary chat message.
  if (chat.sessionFile && !useCodingStore.getState().panels[panelId]?.sessionReady) {
    await ensureDirectChatSession(chat, turn.wsId, turn.rootPath, turn.rootPath)
  }
  useCodingStore.getState().init(panelId)
  useCodingStore.getState().appendSystem(panelId, notice)
}

async function deliver(recorded: VoiceRecordingTurn, turn: VoiceTurn, result: SpeechResult, options: { autoStopped: boolean; sendImmediately: boolean }): Promise<void> {
  const words = result.transcript.trim()
  const withSpeech: VoiceTurn = { ...turn, speech: { audioMs: result.audioMs, firstWordMs: result.firstWordMs, finalizeMs: result.finalizeMs, service: result.service, serviceLabel: result.serviceLabel, model: result.model, attempts: result.attempts } }
  const settings = voiceTurnSettings(recorded)
  if (options.autoStopped) {
    // REQ-030 c5, INV-04: never sent. The words so far wait in the composer.
    const chat = words ? await conversationFor(withSpeech) : null
    clearLive(turn.id)
    if (chat) { draftInComposer(chat, words, withSpeech); await appendRecoveryNotice(chat, withSpeech, result) }
    showStrip({ kind: 'auto-stop', wsId: turn.wsId })
    // REQ-033 c1: one row per recording, with a listed outcome. Words wait in
    // the composer with the recording, and its row is written when they are
    // sent — as with send immediately off. Nothing heard is `empty`.
    if (!words) logFacts(turn.wsId, { ...speechFacts(withSpeech, settings), transcript: '', contextSent: false, outcome: 'empty' })
    await recorded.recording.release()
    return
  }
  if (!words) {
    // REQ-024 c4, REQ-030 c3: nothing heard, nothing sent.
    clearLive(turn.id)
    sound('failed', settings)
    showStrip({ kind: 'empty', wsId: turn.wsId })
    logFacts(turn.wsId, { ...speechFacts(withSpeech, settings), transcript: '', contextSent: false, outcome: 'empty' })
    await recorded.recording.release()
    return
  }
  const chat = await conversationFor(withSpeech)
  clearLive(turn.id)
  // The agent has the words, or the composer does: the audio is released (INV-02).
  void recorded.recording.release()
  if (!chat) {
    sound('failed', settings)
    void refreshVoiceSetup()
    return
  }
  if (!options.sendImmediately) {
    // REQ-025 c4: an open question takes the words as its answer, unsubmitted.
    const asking = (useCodingStore.getState().panels[directAgentKey(chat.id)]?.uiRequests.length ?? 0) > 0
    if (asking) await sendToConversation(chat, turn.wsId, turn.rootPath, words, { turn: withSpeech, sendImmediately: false })
    else draftInComposer(chat, words, withSpeech)
    await appendRecoveryNotice(chat, withSpeech, result)
    return
  }
  await sendToConversation(chat, turn.wsId, turn.rootPath, words, { turn: withSpeech, sendImmediately: true })
  await appendRecoveryNotice(chat, withSpeech, result)
}

const SETUP_FAILURES: SpeechFailure['kind'][] = ['not-set-up', 'mic-blocked']

const bridge: VoiceModeBridge = {
  begin,
  async completed(recorded, result, autoStopped) {
    const turn = currentTurn(recorded)
    if (!turn) { await recorded.recording.release(); return }
    showStrip(null)
    await deliver(recorded, turn, result, { autoStopped, sendImmediately: voiceTurnSettings(recorded).voiceSendImmediately })
  },
  async failed(recorded, failure) {
    const turn = currentTurn(recorded)
    if (!turn) { await recorded.recording.release(); return }
    clearLive(turn.id)
    const settings = voiceTurnSettings(recorded)
    logFacts(turn.wsId, { ...speechFacts(turn, settings), ...(failure.service ? failedSpeechFacts(failure, settings) : {}),
      attempts: failure.attempts, transcript: '', contextSent: false, outcome: 'failed', failure: failure.kind })
    if (SETUP_FAILURES.includes(failure.kind)) {
      // REQ-019 c3: the view itself shows the state; there is nothing to retry.
      void refreshVoiceSetup()
      await recorded.recording.release()
      return
    }
    // REQ-030 c1: the audio is kept for Retry.
    const previous = useVoiceModeStore.getState().strip
    if (previous?.kind === 'speech' && previous.turn.id !== turn.id) void window.electronAPI.voiceRelease({ sessionId: previous.turn.sessionId }).catch(() => {})
    showStrip({ kind: 'speech', wsId: turn.wsId, failure, turn, retrying: false })
    speechTurns.set(turn.id, recorded)
  },
  async cancelled(recorded) {
    const turn = currentTurn(recorded)
    if (!turn) { await recorded.recording.release(); return }
    clearLive(turn.id)
    logFacts(turn.wsId, { ...speechFacts(turn, voiceTurnSettings(recorded)), transcript: '', contextSent: false, outcome: 'cancelled' })
    // REQ-030 c4: Restore for 5 s, then the strip and the words go.
    endRestore()
    speechTurns.set(turn.id, recorded)
    showStrip({ kind: 'cancelled', wsId: turn.wsId, turn, expiresAt: Date.now() + RESTORE_MS })
    restoreTimer = setTimeout(() => {
      restoreTimer = undefined
      const strip = useVoiceModeStore.getState().strip
      if (strip?.kind === 'cancelled' && strip.turn.id === turn.id) showStrip(null)
      speechTurns.delete(turn.id)
      void recorded.recording.release()
    }, RESTORE_MS)
  },
}
/** Recordings whose audio or words are still held, for Retry and Restore. */
const speechTurns = new Map<string, VoiceRecordingTurn>()

/** Retry after a speech failure: the kept audio is transcribed again and the
 *  turn continues. The user is never asked to speak again (REQ-030 c1). */
export async function retrySpeech(): Promise<void> {
  const strip = useVoiceModeStore.getState().strip
  if (strip?.kind !== 'speech' || strip.retrying) return
  const recorded = speechTurns.get(strip.turn.id)
  showStrip({ ...strip, retrying: true })
  useVoiceModeStore.setState({ transcribing: strip.turn })
  let result: SpeechResult | SpeechFailure
  try { result = shownSpeechOutcome(await window.electronAPI.voiceRetry({ sessionId: strip.turn.sessionId })) }
  // Never shown: the strip words a failure from its kind and service.
  catch { result = { kind: 'network', service: strip.failure.service, reason: t('voice:conversationErrors.recordingUnavailable') } }
  const current = useVoiceModeStore.getState().strip
  if (current?.kind !== 'speech' || current.turn.id !== strip.turn.id) { clearLive(strip.turn.id); return }
  if ('kind' in result) {
    clearLive(strip.turn.id)
    sound('failed')
    showStrip({ ...strip, failure: result, retrying: false })
    return
  }
  showStrip(null)
  speechTurns.delete(strip.turn.id)
  if (!recorded) { clearLive(strip.turn.id); return }
  await deliver(recorded, strip.turn, result, { autoStopped: false, sendImmediately: voiceTurnSettings(recorded).voiceSendImmediately })
}

/** Restore after Esc: the words so far go to the composer, unsent (REQ-030 c4). */
export async function restoreCancelled(): Promise<void> {
  const strip = useVoiceModeStore.getState().strip
  if (strip?.kind !== 'cancelled') return
  endRestore()
  showStrip(null)
  const recorded = speechTurns.get(strip.turn.id)
  speechTurns.delete(strip.turn.id)
  let words = ''
  try {
    const result = await window.electronAPI.voiceRetry({ sessionId: strip.turn.sessionId })
    if (!('kind' in result)) words = result.transcript.trim()
  } catch { words = '' }
  void (recorded?.recording.release() ?? window.electronAPI.voiceRelease({ sessionId: strip.turn.sessionId }).catch(() => {}))
  if (!words) return
  const chat = await conversationFor(strip.turn)
  if (chat) draftInComposer(chat, words, strip.turn)
}

// -----------------------------------------------------------------------------
// Wiring
// -----------------------------------------------------------------------------

let installed: (() => void) | null = null

/** Connect voice mode to this window. Called once by the main window. */
export function installVoiceConversations(): () => void {
  if (installed) return installed
  setVoiceModeBridge(bridge)
  const offStore = useCodingStore.subscribe((state, previous) => {
    for (const panelId of voicePanels.keys()) {
      const slice = state.panels[panelId]
      if (slice && slice !== previous.panels[panelId]) followPanel(panelId, slice, previous.panels[panelId])
    }
  })
  // Sent: the card becomes the "Transcribing…" message (REQ-024 c1).
  const offController = voiceController.subscribe(() => {
    const state = voiceController.getSnapshot()
    const { recording } = useVoiceModeStore.getState()
    if (state.kind === 'finalizing' && state.mode !== 'dictate' && recording) {
      useVoiceModeStore.setState({ recording: null, transcribing: { ...recording, sessionId: state.sessionId, sentAt: Date.now() } })
    } else if (state.kind === 'recording' && state.mode !== 'dictate' && recording && recording.sessionId !== state.sessionId) {
      useVoiceModeStore.setState({ recording: { ...recording, sessionId: state.sessionId, startedAt: state.startedAt } })
    } else if (state.kind === 'idle' && recording) {
      // The recording never started (a setup failure) or was cancelled.
      useVoiceModeStore.setState({ recording: null })
    }
    guardRecordingCard()
  })
  // INV-03: whatever hides the card ends the recording.
  const offCard = [
    useUIStore.subscribe(guardRecordingCard),
    useAppStore.subscribe((state, previous) => { if (state.selectedWorkspaceId !== previous.selectedWorkspaceId) guardRecordingCard() }),
    useSettingsStore.subscribe((state, previous) => { if (state.sidebarLayout !== previous.sidebarLayout) guardRecordingCard() }),
    useVoiceSetupStore.subscribe(guardRecordingCard),
  ]
  const offEvents = window.electronAPI.onAgentEvent?.(followAgentEvent)
  const offInterrupts = useInterruptStore.subscribe((state, previous) => { if (state.pending !== previous.pending) followInterrupts(state.pending, previous.pending) })
  installed = () => {
    offStore(); offController(); offInterrupts(); offCard.forEach(off => off()); if (typeof offEvents === 'function') offEvents()
    setVoiceModeBridge(null)
    for (const timer of settling.values()) clearTimeout(timer)
    settling.clear(); tracks.clear(); voicePanels.clear(); speechTurns.clear(); readyRoots.clear(); announcer.forget(); endRestore()
    installed = null
  }
  return installed
}

/** Tests and the e2e harness. */
export const voiceInternals = { tracks, voicePanels, bridge, followAgentEvent, followInterrupts, finishTrack, announcer }
