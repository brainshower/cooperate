// Build Spec C-9 — the Voice view (REQ-018). It takes the Cate Agent view's
// place in the sidebar, under the same view id: the same Pi chat underneath,
// with voice around it. Top to bottom: row one, the watched conversation's
// header, its thread, the failure strip, then the composer — or the recording
// card while a voice-mode recording runs.
import React, { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { Microphone, MicrophoneSlash } from '@phosphor-icons/react'
import { Trans } from 'react-i18next'
import type { Chat, CodingSlashCommand } from '../../../shared/types'
import type { AppKey } from '../../../shared/i18n'
import { contextRef, encodePromptedText, type ContextEnvelope } from '../../../shared/contextCapture'
import { useT } from '../../../renderer/i18n'
import { NEUTRAL_ACTOR_COLOR } from '../../../shared/colors'
import { detectShortcutPlatform, platformKeyLabel, resolveShortcuts } from '../../../shared/shortcutPlatform'
import { isVoiceChat, useChatsStore } from '../../../renderer/stores/chatsStore'
import { useSettingsStore } from '../../../renderer/stores/settingsStore'
import { useStatusStore } from '../../../renderer/stores/statusStore'
import { useUIStore } from '../../../renderer/stores/uiStore'
import { useAgentOverviews } from '../../../renderer/stores/agentOverviewStore'
import { aggregateAgentStatus } from '../../../shared/agentStatus'
import { agentStateFromStatus } from '../../../shared/agentStatusDisplay'
import { voiceController } from '../../../renderer/voice/voiceRuntime'
import { liveWordsOn, useLiveWords } from '../../../renderer/voice/liveWords'
import { useComposerModels } from '../../../renderer/chat/useComposerModels'
import { useCateAgentWs } from '../agentChatStore'
import { ChatThread } from '../ChatThread'
import { ExtensionWidget, QueueBadges } from '../AgentPanelChrome'
import { useCodingChat } from '../useCodingChat'
import { useCodingStore } from '../codingStore'
import { attachPasted, attachedForSend, attachmentKey, composerContextChips, contextPayloadsFromPaste, detachAttachment, draftWithContextTokens, type ComposerContextChip, type ContextAttachment } from '../contextAttachments'
import { ArchivedBar } from '../quickChat/ArchivedBar'
import { restoreChat } from '../restoreChat'
import { directAgentKey, hydrateDirectChatTranscript, ensureDirectChatSession, persistDirectSessionFile } from '../directChatSession'
import { AgentHeader, type HeaderDisplayStatus } from '../header/AgentHeader'
import { FOCUS_RING } from '../header/focusRing'
import { useSlideOutOpen } from '../slideout/slideOutPrefs'
import type { AgentOverview } from '../../../shared/agentOverview'
import { conversationTitle, showsHeader } from './conversationTitle'
import { VoiceStack } from './ConversationStack'
import { FailureStrip, type StripView } from './FailureStrip'
import { IncludeChip } from './IncludeChip'
import { OverviewFlyout } from './OverviewFlyout'
import { RecordingCard } from './RecordingCard'
import { VoiceComposer } from './VoiceComposer'
import { VoiceRowOne } from './VoiceRowOne'
import { takeVoiceComposerContext } from './voiceCapture'
import {
  newConversation, prepareWorkspace, registerVoiceChat, restoreCancelled, retryAgent, retryInterrupted, retrySpeech, sendComposer, sendToConversation, voiceActorId,
} from './voiceConversations'
import { useVoiceSetup, type VoiceSetupState } from './voiceSetup'
import { voiceStatus } from './voiceStatus'
import { setInclude, setOfferInclude, showStrip, useVoiceModeStore, type VoiceStrip, type VoiceTurn } from './voiceStore'
import { voiceThread } from './voiceThread'
import { rememberWatched } from './watched'
import './voice.css'

/** The statusStore key the sidebar's conversations publish under (no panel). */
export const SIDEBAR_STATUS_KEY = 'cate-agent-sidebar'

const SETUP_TEXT: Record<Exclude<VoiceSetupState, 'ready' | 'loading'>, { title: AppKey; action: AppKey }> = {
  'no-key': { title: 'voice:setup.noKey', action: 'voice:setup.connections' },
  'mic-blocked': { title: 'context:dictation.failure.micBlocked', action: 'voice:actions.micSettings' },
  'no-model': { title: 'voice:setup.noModel', action: 'voice:setup.connections' },
}

export function openVoiceSettings(): void { useUIStore.getState().openSettings({ screen: 'global', section: 'voice' }) }
/** macOS Privacy → Microphone. Where the system has no such page, Settings →
 *  Voice, which has the microphone row. */
export function openMicSettings(): void {
  void window.electronAPI.voiceOpenMicSettings().then((opened) => { if (!opened) openVoiceSettings() }).catch(openVoiceSettings)
}

/** Build Spec C-11 — one line, one action, no other words. */
export function VoiceSetupState({ state }: { state: Exclude<VoiceSetupState, 'ready' | 'loading'> }) {
  const t = useT()
  const Icon = state === 'mic-blocked' ? MicrophoneSlash : Microphone
  return (
    <div className="voice-setup" data-voice-setup={state}>
      <span className="voice-setup-tile"><Icon size={22} /></span>
      <span className="voice-setup-title">{t(SETUP_TEXT[state].title)}</span>
      <button
        type="button"
        className={`inline-flex h-7 items-center justify-center px-2.5 rounded-[7px] border border-subtle bg-surface-3 text-[12.5px] font-medium text-secondary hover:text-primary hover:bg-hover ${FOCUS_RING}`}
        data-voice-setup-action
        onClick={state === 'mic-blocked' ? openMicSettings : () => useUIStore.getState().openSettings({
          screen: 'global', section: 'connections', anchor: state === 'no-key' ? 'voice' : 'ai-models',
        })}
      >
        {t(SETUP_TEXT[state].action)}
      </button>
    </div>
  )
}

function useRecording() {
  return useSyncExternalStore(voiceController.subscribe, voiceController.getSnapshot)
}

function useComposerCapture(wsId: string, draftChips: readonly ComposerContextChip[] = []) {
  const capture = useVoiceModeStore(state => state.composerCapture?.wsId === wsId ? state.composerCapture.envelope : null)
  const ref = capture ? contextRef(capture) : null
  const alreadyAttached = ref !== null && draftChips.some(chip => chip.attached && contextRef(chip.envelope) === ref)
  useEffect(() => {
    if (alreadyAttached) useVoiceModeStore.setState(state => state.composerCapture?.envelope === capture ? { composerCapture: null } : state)
  }, [alreadyAttached, capture])
  const pending = alreadyAttached ? null : capture
  return {
    chips: pending ? composerContextChips('', attachPasted([], [pending], { standalone: true })) : [],
    remove: (chipKey: string) => {
      if (!pending || chipKey !== attachmentKey(pending)) return false
      useVoiceModeStore.setState(state => state.composerCapture?.envelope === pending ? { composerCapture: null } : state)
      return true
    },
  }
}

function attachComposerCapture(draft: string, attachments: ContextAttachment[], capture: ContextEnvelope | null): ContextAttachment[] {
  // Clicking to edit recorded words can capture the selection that came with them.
  if (!capture) return attachments
  const ref = contextRef(capture)
  if (attachedForSend(draft, attachments).some(envelope => contextRef(envelope) === ref)) return attachments
  return attachPasted(attachments, [capture], { standalone: true })
}

function sendKeyLabel(mode: 'new' | 'continue', customShortcuts: unknown): string {
  const platform = detectShortcutPlatform()
  return platformKeyLabel(resolveShortcuts(customShortcuts, platform)[mode === 'new' ? 'voiceNew' : 'voiceContinue'], platform)
}

function stripView(strip: VoiceStrip): StripView {
  if (strip.kind === 'speech') return { kind: 'speech', failure: strip.failure, retrying: strip.retrying }
  if (strip.kind === 'agent') return { kind: 'agent', reason: strip.reason, provider: strip.provider }
  return { kind: strip.kind }
}

/** The bottom of the view: the strip, then the recording card or the composer. */
function VoiceFooter({ wsId, rootPath, chat, turn, composer }: {
  wsId: string
  rootPath: string
  chat: Chat | null
  /** The voice-mode recording in progress, if any. */
  turn: VoiceTurn | null
  composer: React.ReactNode
}) {
  const state = useRecording()
  const strip = useVoiceModeStore(store => store.strip)
  const customShortcuts = useSettingsStore(store => store.customShortcuts)
  const recording = state.kind === 'recording' && state.mode !== 'dictate' && turn
  // Words as you speak on the recording card (Voice Models Build Spec C-12): words come from the
  // service transcribing, when it can. With the setting on and a Primary that can, the block is
  // there from the start; otherwise once words arrive from a fallback that can (Plan §7 Decisions 13a, 14).
  const liveOn = useSettingsStore(liveWordsOn)
  const liveWords = useLiveWords(store => state.kind === 'recording' ? store.bySession[state.sessionId] : undefined)
  const interrupted = !recording && !!chat?.voice?.interrupted
  const shown = strip && strip.wsId === wsId && (strip.kind !== 'agent' || strip.chatId === chat?.id) ? strip : null
  return (
    <>
      {shown
        ? <FailureStrip strip={stripView(shown)}
          onRetry={() => { if (shown.kind === 'speech') void retrySpeech(); else if (shown.kind === 'agent') void retryAgent(wsId, rootPath, shown.chatId, shown.text, shown.attachments) }}
          onRestore={() => { void restoreCancelled() }}
          onVoiceSettings={openVoiceSettings}
          onMicSettings={openMicSettings}
          onReconnect={() => useUIStore.getState().openSettings({
            screen: 'global', section: 'connections', anchor: 'ai-models',
          })} />
        : interrupted && chat
          ? <FailureStrip strip={{ kind: 'interrupted' }} onRetry={() => { void retryInterrupted(wsId, rootPath, chat) }} />
          : null}
      {recording
        ? <RecordingCard acts={turn.acts} capture={turn.capture?.envelope ?? null} included={turn.include} level={state.level} seconds={state.seconds}
          sendKey={sendKeyLabel(turn.mode, customShortcuts)} words={liveOn || liveWords ? liveWords ?? null : undefined} onToggleInclude={setInclude}
          onSend={() => { void voiceController.stop(false) }} onCancel={() => { void voiceController.cancel() }} />
        : composer}
    </>
  )
}

const NO_COMMANDS: CodingSlashCommand[] = []
const NO_WORKTREES: never[] = []

function ArchivedVoice({ wsId, rootPath, chat }: { wsId: string; rootPath: string; chat: Chat }) {
  const messages = useCodingStore(state => state.panels[directAgentKey(chat.id)]?.messages)
  useEffect(() => { void hydrateDirectChatTranscript(chat, wsId) }, [chat, wsId])
  const rows = useMemo(() => voiceThread(messages ?? [], null), [messages])
  return <div className="voice-conversation" data-voice-conversation={chat.id}>
    <ChatThread jumpChatId={chat.id} workspaceId={wsId} rootPath={rootPath} scrollKey={`voice:${chat.id}`} messages={rows} running={false}/>
    <ArchivedBar onRestore={() => restoreChat(wsId, rootPath, chat.id)}/>
  </div>
}

/** The watched conversation: header, thread, strip, composer. */
function VoiceConversation({ wsId, rootPath, chat, turn, transcribing }: {
  wsId: string
  rootPath: string
  chat: Chat
  turn: VoiceTurn | null
  transcribing: VoiceTurn | null
}) {
  const t = useT()
  const agentKey = directAgentKey(chat.id)
  const actorId = chat.workerIdentity?.actorId ?? voiceActorId(wsId, chat.id)
  const overview = useAgentOverviews(wsId).find(item => item.actor.id === actorId)
  const sliceExists = useCodingStore(state => !!state.panels[agentKey])
  const [ready, setReady] = useState(sliceExists)
  const [readyTick, setReadyTick] = useState(0)
  const [modelPickerOpen, setModelPickerOpen] = useState(false)
  const { models, refreshModels } = useComposerModels()
  const offer = useVoiceModeStore(store => store.offers[chat.id])
  const chatRef = React.useRef(chat)
  chatRef.current = chat

  useEffect(() => {
    let cancelled = false
    registerVoiceChat(chatRef.current, wsId, rootPath)
    void ensureDirectChatSession(chatRef.current, wsId, rootPath, rootPath).then((ok) => {
      if (cancelled) return
      setReady(ok)
      setReadyTick(value => value + 1)
    })
    return () => { cancelled = true }
  }, [chat.id, rootPath, wsId])

  const onSessionFile = useCallback((_key: string, file: string) => persistDirectSessionFile(rootPath, chat.id, file), [chat.id, rootPath])
  const {
    messages, running, retry, historyAnchors, onRemoveAfter, onEditResend, onAbortRetry, scrollKeyBase, composerProps, composerPlaceholder,
    currentUiRequest, extensionWidgets, steeringQueue, followUpQueue,
  } = useCodingChat({
    agentKey, workspaceId: wsId, rootPath, sessionReady: ready || sliceExists, readyTick, onSessionFile,
    commands: NO_COMMANDS, onSlashOpen: () => {}, modelPickerOpen, onModelPickerOpenChange: setModelPickerOpen,
    composerExtras: {
      availableModels: models, refreshModels, openProviderSettings: () => useUIStore.getState().openSettings({ screen: 'global', section:'connections',anchor:'ai-models' }),
      worktrees: NO_WORKTREES, selectedWorktreeId: null, onPickWorktree: () => {}, onCreateWorktree: async () => null, onCheckoutPr: async () => null,
    },
  })

  // The goal is the title everywhere; keep it on the chat for the times the
  // agent is not running (REQ-028 c4).
  const goal = overview?.goal ?? null
  useEffect(() => {
    if (chat.voice && goal && goal !== chat.title) useChatsStore.getState().patchChat(rootPath, chat.id, { title: goal })
  }, [chat.id, chat.title, chat.voice, goal, rootPath])

  const pending = transcribing && (transcribing.chatId === chat.id) ? transcribing : null
  const rows = useMemo(
    () => voiceThread(messages, pending ? { capture: pending.include ? pending.capture?.envelope ?? null : null, at: pending.sentAt ?? pending.startedAt } : null),
    [messages, pending],
  )
  const display = voiceStatus(overview?.status ?? 'idle', { outcome: overview?.outcome, voice: chat.voice })
  const displayStatus: HeaderDisplayStatus | undefined = display.interrupted ? { kind: 'interrupted', reason: display.interrupted }
    : display.display === 'finished' ? { kind: 'finished' } : undefined
  const header = showsHeader(chat, overview)
  // A conversation cut off by a quit shows its header, with the goal it had,
  // even before its agent is back.
  const shown = useMemo(() => {
    const cut = chat.voice?.interrupted
    // The header is drawn only for a conversation that has a title. Where the
    // agent has no goal of its own — a conversation whose agent has just come
    // back — the title stands in it.
    if (!cut) return overview && !overview.goal ? { ...overview, goal: conversationTitle(chat) } : overview
    const goal = overview?.goal ?? conversationTitle(chat)
    if (overview) return { ...overview, goal }
    const at = new Date(cut.at).toISOString()
    const standIn: AgentOverview = {
      actor: { id: actorId, name: t('voice:view.agentName'), host: 'pi', workspaceId: wsId, color: NEUTRAL_ACTOR_COLOR }, status: 'idle', goal, activity: null, activityKind: null,
      since: at, stalled: false, stats: { notMetered: true, models: [], messages: { user: 0, agent: 0 }, toolCalls: 0, startedAt: at },
      subAgents: [], resources: [], files: [],
    }
    return standIn
  }, [actorId, chat, overview, t, wsId])

  const composerCapture = useComposerCapture(wsId, composerProps.contextChips)
  const submit = useCallback(async () => {
    const capture = await takeVoiceComposerContext(wsId)
    const coding = useCodingStore.getState()
    const slice = coding.panels[agentKey]
    const attachments = slice?.draftContext ?? []
    const context = attachComposerCapture(slice?.draft ?? '', attachments, capture)
    if (context !== attachments) coding.setDraftContext(agentKey, context)
    if (currentUiRequest || !await sendComposer(chat, wsId, rootPath)) composerProps.onSubmit()
  }, [agentKey, chat, composerProps, currentUiRequest, rootPath, wsId])

  return (
    <div className="voice-conversation" data-interrupt-chat={agentKey} data-workspace-id={wsId} data-voice-conversation={chat.id}>
      {header && (
        <div className="voice-header" data-cate-agent-header-block data-testid="cate-agent-header-block" data-voice-header data-voice-display={display.display}>
          <AgentHeader workspaceId={wsId} actorId={actorId} overview={shown} stacked standalone displayStatus={displayStatus} />
        </div>
      )}
      <ExtensionWidget widgets={extensionWidgets} placement="aboveEditor" />
      <QueueBadges steering={steeringQueue} followUp={followUpQueue} />
      {rows.length === 0
        ? <div className="voice-thread-empty" data-voice-thread-empty />
        : <ChatThread jumpChatId={chat.id} workspaceId={wsId} rootPath={rootPath} scrollKey={`voice:${scrollKeyBase}`} messages={rows} running={running} historyAnchors={turn || pending ? undefined : historyAnchors} onRemoveAfter={onRemoveAfter} onEditResend={onEditResend} retry={retry} onAbortRetry={onAbortRetry} />}
      <ExtensionWidget widgets={extensionWidgets} placement="belowEditor" />
      <VoiceFooter wsId={wsId} rootPath={rootPath} chat={chat} turn={turn} composer={
        <VoiceComposer
          draft={composerProps.draft} onChange={composerProps.onChange} onSubmit={submit} onStop={composerProps.onStop}
          disabled={composerProps.disabled} running={composerProps.running} stopping={composerProps.stopping}
          textareaRef={composerProps.textareaRef} placeholder={composerPlaceholder}
          contextChips={[...composerCapture.chips, ...composerProps.contextChips ?? []]}
          onRemoveContextChip={key => { if (!composerCapture.remove(key)) composerProps.onRemoveContextChip?.(key) }}
          onPaste={composerProps.onPaste}
          offer={offer?.turn.acts === 'continue'
            ? <IncludeChip capture={offer.turn.capture?.envelope ?? null} included={offer.include} onToggle={included => setOfferInclude(chat.id, included)} />
            : undefined}
        />
      } />
    </div>
  )
}

/** No conversation is watched: a new one is being recorded, or none exists
 *  yet. An empty area and the composer — no header, and no placeholder text. */
function VoiceBlank({ wsId, rootPath, turn, transcribing }: { wsId: string; rootPath: string; turn: VoiceTurn | null; transcribing: VoiceTurn | null }) {
  const [draft, setDraft] = useState('')
  const [attachments, setAttachments] = useState<ContextAttachment[]>([])
  const [sending, setSending] = useState(false)
  const draftChips = composerContextChips(draft, attachments)
  const composerCapture = useComposerCapture(wsId, draftChips)
  const rows = useMemo(
    () => transcribing ? voiceThread([], { capture: transcribing.include ? transcribing.capture?.envelope ?? null : null, at: transcribing.sentAt ?? transcribing.startedAt }) : [],
    [transcribing],
  )
  const submit = useCallback(() => {
    const words = draft.trim()
    if (!words || sending) return
    setSending(true)
    void (async () => {
      try {
        const chat = await newConversation(wsId, rootPath)
        if (!chat) return
        const capture = await takeVoiceComposerContext(wsId)
        const context = attachComposerCapture(words, attachments, capture)
        const sentAttachments = attachedForSend(words, context)
        const text = encodePromptedText(draftWithContextTokens(words, context), sentAttachments)
        setDraft('')
        setAttachments([])
        await sendToConversation(chat, wsId, rootPath, words, { message: { text, contextSent: sentAttachments.length > 0, attachments: sentAttachments } })
      } finally { setSending(false) }
    })()
  }, [attachments, draft, rootPath, sending, wsId])
  const t = useT()
  const startKey = sendKeyLabel('new', useSettingsStore(store => store.customShortcuts))
  return (
    <div className="voice-conversation" data-voice-conversation="">
      {rows.length === 0
        ? <div className="voice-thread-empty" data-voice-thread-empty>
          {/* Nothing else to show: say which key starts a conversation. */}
          {!turn && <p className="voice-start-hint" data-voice-start-hint>
            {startKey
              ? <Trans ns="voice" i18nKey="empty.startHint" values={{ key: startKey }} components={{ kbd: <kbd className="voice-start-key" /> }} />
              : t('voice:empty.noKey')}
          </p>}
        </div>
        : <ChatThread scrollKey="voice:new" messages={rows} running={false} />}
      <VoiceFooter wsId={wsId} rootPath={rootPath} chat={null} turn={turn} composer={
        <VoiceComposer draft={draft} onChange={setDraft} onSubmit={submit} onStop={() => {}} disabled={sending} running={false}
          contextChips={[...composerCapture.chips, ...draftChips]}
          onRemoveContextChip={key => { if (!composerCapture.remove(key)) setAttachments(current => detachAttachment(current, key)) }}
          onPaste={event => {
            const captures = contextPayloadsFromPaste(event.clipboardData)
            if (!captures.length) return
            event.preventDefault()
            setAttachments(current => attachPasted(current, captures, { standalone: true }))
          }}
        />
      } />
    </div>
  )
}

export const VoiceView: React.FC<{ wsId: string; rootPath: string }> = ({ wsId, rootPath }) => {
  const t = useT()
  const setup = useVoiceSetup()
  const { activeChatId } = useCateAgentWs(wsId)
  const allChats = useChatsStore(state => state.chatsByRoot[rootPath])
  const chats = useMemo(() => (allChats ?? []).filter(isVoiceChat), [allChats])
  const chatsLoaded = useChatsStore(state => !!state.loadedRoots[rootPath])
  const recording = useVoiceModeStore(store => store.recording)
  const transcribing = useVoiceModeStore(store => store.transcribing)
  const [host, setHost] = useState<HTMLDivElement | null>(null)
  const watched = chats.find(chat => chat.id === activeChatId) ?? null
  const actorId = watched ? watched.workerIdentity?.actorId ?? voiceActorId(wsId, watched.id) : undefined
  const overviews = useAgentOverviews(wsId)
  const overview = actorId ? overviews.find(item => item.actor.id === actorId) : undefined
  const openKey = `${wsId}:sidebar`
  const overviewOpen = useSlideOutOpen(state => state.panels[openKey] ?? false)
  const setOverviewOpen = useCallback((value: boolean) => useSlideOutOpen.getState().setOpen(openKey, value), [openKey])

  useEffect(() => { void prepareWorkspace(wsId, rootPath) }, [rootPath, wsId])
  // The watched conversation is remembered beside the workspace's chats (REQ-021 c3).
  useEffect(() => { if (chatsLoaded && watched) rememberWatched(rootPath, watched.id) }, [chatsLoaded, rootPath, watched])

  // The sidebar's conversations publish status like panel chats (Phase 9 REQ-037 AC3).
  const sidebarActorIds = useMemo(() => chats.map(chat => chat.workerIdentity?.actorId ?? voiceActorId(wsId, chat.id)), [chats, wsId])
  const sidebarStatus = aggregateAgentStatus(overviews.filter(item => sidebarActorIds.includes(item.actor.id)).map(item => item.status))
  useEffect(() => {
    useStatusStore.getState().setAgentState(wsId, SIDEBAR_STATUS_KEY, agentStateFromStatus(sidebarStatus), t('voice:view.agentName'))
    return () => useStatusStore.getState().setAgentState(wsId, SIDEBAR_STATUS_KEY, 'notRunning', null)
  }, [sidebarStatus, t, wsId])

  if (!rootPath) return <div className="flex h-full items-center justify-center px-6 text-center text-xs text-muted">{t('agent:panel.noFolder')}</div>

  // A recording of a new conversation, or its words on their way, takes the
  // view: the message will land in a conversation of its own.
  const live = recording ?? transcribing
  const blank = !watched || (live?.wsId === wsId && live.acts === 'new')
  const ready = !!watched?.archivedAt || setup.state === 'ready' || setup.state === 'loading'
  return (
    <div
      ref={setHost}
      className="voice-view"
      data-cate-agent-host="sidebar"
      data-voice-view
      data-voice-workspace={wsId} data-testid="cate-agent-host-sidebar"
    >
      <VoiceRowOne
        workspaceId={wsId} actorId={ready && !blank ? actorId : undefined} overview={ready && !blank ? overview : undefined}
        onNew={() => { showStrip(null); void newConversation(wsId, rootPath) }}
        overviewOpen={overviewOpen} onToggleOverview={() => setOverviewOpen(!overviewOpen)}
      />
      {!ready
        ? <VoiceSetupState state={setup.state as Exclude<VoiceSetupState, 'ready' | 'loading'>} />
        : !chatsLoaded ? null : <>
          <VoiceStack wsId={wsId} rootPath={rootPath} watchedId={watched?.id ?? null} />
          <div className="voice-body">
            <div className="voice-conversation">
              {blank || !watched
                ? <VoiceBlank wsId={wsId} rootPath={rootPath} turn={recording} transcribing={transcribing} />
                : watched.archivedAt ? <ArchivedVoice key={watched.id} wsId={wsId} rootPath={rootPath} chat={watched}/>
                : <VoiceConversation key={watched.id} wsId={wsId} rootPath={rootPath} chat={watched} turn={recording} transcribing={transcribing} />}
            </div>
          </div>
          {/* The overview flyout (C-24): outside the sidebar, over the canvas
              edge; it follows the watched conversation and opens itself once
              per conversation (REQ-042). */}
          <OverviewFlyout wsId={wsId} rootPath={rootPath} host={host} chat={blank ? null : watched} actorId={blank ? undefined : actorId} overview={blank ? undefined : overview}
            open={overviewOpen} onClose={() => setOverviewOpen(false)} setOpen={setOverviewOpen} />
        </>}
    </div>
  )
}
