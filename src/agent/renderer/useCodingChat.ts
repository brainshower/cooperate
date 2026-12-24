import type { ReplyCard } from './replyCards'
import { encodePromptedText } from '../../shared/contextCapture'
import { affectsAgentAttention } from '../../shared/attention'
import { useInterruptStore } from '../../renderer/interrupts/interruptStore'
import { takeOverPanel } from '../../renderer/lib/takeOver'
import { useVoiceModeStore } from './voice/voiceStore'
import { prepareVoiceTurn } from './voice/prepareVoiceTurn'
// =============================================================================
// useCodingChat — headless per-chat logic for ONE pi coding chat.
//
// Extracted from CodingChatView so the transcript and a separately positioned
// (e.g. floating) composer can be rendered for the SAME chat while sharing one
// useCodingStore slice subscription and one set of handlers. It owns everything
// that depends only on a single `agentKey` and its slice: the composer draft,
// send/steer/stop, model/thinking/compaction/plan controls, image drop/paste,
// history removal, the extension UI dialog, and stats refresh.
//
// Multi-chat bookkeeping (which chats are open, readiness, the session
// registry, worktree/model MENU DATA) stays in the host and is threaded in via
// params, exactly as CodingChatView received them.
// =============================================================================

import { toModelOption, type ModelOption } from '../../shared/modelOption'
import { createElement, useCallback, useEffect, useRef, useState } from 'react'
import {
  attachPasted,
  attachedForSend,
  composerContextChips,
  contextPayloadsFromPaste,
  detachAttachment,
  draftWithContextTokens,
  syncAttachmentsToDraft,
  type ContextAttachment, frameFileName, framePathFromHtml } from './contextAttachments'

const EMPTY_CONTEXT: ContextAttachment[] = []
import log from '../../renderer/lib/logger'
import { t } from '../../shared/i18n'
import { AgentFailure, agentErrorCode, agentErrorMessage as toErrorMessage } from '../../shared/agentErrorMessage'
import { forgetOwnSend, useCodingStore, type CodingMessage } from './codingStore'
import { applyChatHistory, chatHistoryAnchors } from './chatHistory'
import { encodeReplies, replySources } from './replyCards'
import { useReplyCards, useReplyCardsStore } from './replyCardsStore'
import { attachedChatContext, encodeChatTurn } from './attachedChatContext'
import { ReplyCards } from './ReplyCardList'
import { codingClient } from './codingClient'
import { useChatsStore } from '../../renderer/stores/chatsStore'
import { useControlStore } from '../../renderer/lib/workspace/workspaceControl'
import { useSettingsStore } from '../../renderer/stores/settingsStore'
import { buildFileMentions, withExternalFiles, type LineRef } from './codingDrop'
import { isRuntimeLocator } from '../../shared/runtimeLocator'
import {
  type ChatComposerProps,
  type ComposerPromptMode,
} from '../../renderer/chat/ChatComposer'
import type { JoinedWorktree } from '../../renderer/stores/useWorktrees'
import type { PrListItem } from '../../renderer/sidebar/CreateWorktreeForm'
import {
  readFileAsImage,
  readPathAsImage,
  imageMimeForPath,
} from './AgentPanelChrome'
import type {
  CodingImageAttachment,
  CateAgentModelRef,
  CodingRpcState,
  CodingSlashCommand,
  CodingThinkingLevel,
} from '../../shared/types'
import { resolveEffectiveAgentModel } from '../../shared/agentModels'
import { loadDefaultModel, previewDefaultModel } from './codingModelPrefs'
import { directAgentKey, directChatNeedsTranscript, ensureDirectChatSession, savedDirectChatModel, usesTranscriptModel } from './directChatSession'
import { useCodingReadiness, type CodingReadiness, type ReadinessKind } from '../../renderer/stores/providerReadinessStore'

/** The chat's readiness: the provider's, or `modelGone` for a chosen model the agent no longer has. */
export type ChatReadiness = Omit<CodingReadiness, 'kind'> & { kind: ReadinessKind | 'modelGone' }
import { useReadinessScope } from '../../renderer/stores/readinessScope'
import { saveDefaultThinkingLevel } from './codingThinkingPrefs'

const EMPTY_MESSAGES: CodingMessage[] = []

/** A direct chat's agent did not start for an early send. `reported` says the
 *  start itself already put an error row in the thread (Voice GAP-035). */
class StartFailure extends AgentFailure {
  constructor(readonly reported: boolean) { super('couldNotStart') }
}

// Host-owned composer menu data + handlers, threaded through so the shared
// composer carries the same model/worktree controls the host would.
export interface CodingChatComposerExtras {
  availableModels: ModelOption[]
  refreshModels: () => void
  openProviderSettings: () => void
  worktrees: JoinedWorktree[]
  selectedWorktreeId: string | null
  onPickWorktree: (id: string) => void
  onCreateWorktree: (name: string, baseRef?: string) => Promise<string | null>
  onCheckoutPr: (pr: PrListItem) => Promise<string | null>
}

/** Persist pi's assigned session name onto the durable coding chat's title so the
 *  sidebar tab strip and the panel's own chat list agree (the panel reads pi's
 *  live title, the sidebar reads this durable title). Resolves the chat by
 *  agentKey — the same lookup handlePickModel uses — and only writes when pi has a
 *  non-empty name that differs from the stored title, avoiding redundant persists
 *  / update loops. */
export function writeBackSessionTitle(
  rootPath: string,
  agentKey: string,
  sessionName: string | null | undefined,
): void {
  if (typeof sessionName !== 'string' || sessionName.length === 0) return
  const chat = useChatsStore
    .getState()
    .getChats(rootPath)
    .find((candidate) => directAgentKey(candidate.id) === agentKey)
  if (chat && !chat.workerManaged && chat.title !== sessionName) {
    useChatsStore.getState().patchChat(rootPath, chat.id, { title: sessionName })
  }
}

export interface UseCodingChatParams {
  /** The pi session this hook drives. Null during the brief window before the
   *  host has resolved an active chat — the empty-state composer shows then. */
  agentKey: string | null
  workspaceId: string
  rootPath: string
  hostPanelId?: string
  /** Per-chat pi readiness (host's readyByKey[agentKey]). Polling effects bail
   *  until true. */
  sessionReady: boolean
  /** Host counter bumped whenever any chat's readiness flips — preserves the
   *  polling effects' re-run semantics. */
  readyTick: number
  /** Persist pi's learned on-disk session file onto host bookkeeping + the
   *  durable coding chat. */
  onSessionFile: (agentKey: string, file: string) => void
  /** Slash-command list for this chat (host-fetched) + a request to refresh it
   *  when the "/" popup opens. */
  commands: CodingSlashCommand[]
  onSlashOpen: () => void
  /** Controlled model-picker open state (the readiness banner opens it). */
  modelPickerOpen: boolean
  onModelPickerOpenChange: (open: boolean) => void
  promptModeCommands?: Partial<Record<ComposerPromptMode, string>>
  composerExtras: CodingChatComposerExtras
}

export function useCodingChat({
  agentKey,
  workspaceId,
  rootPath,
  hostPanelId,
  sessionReady: hostSessionReady,
  readyTick,
  onSessionFile,
  commands,
  onSlashOpen,
  modelPickerOpen,
  onModelPickerOpenChange,
  promptModeCommands,
  composerExtras,
}: UseCodingChatParams) {
  const {
    availableModels: staticModels,
    refreshModels: refreshStaticModels,
    openProviderSettings,
    worktrees,
    selectedWorktreeId,
    onPickWorktree,
    onCreateWorktree,
    onCheckoutPr,
  } = composerExtras

  const prepareHumanInput = useCallback(async (key: string) => {
    const chat = useChatsStore.getState().getChats(rootPath).find(candidate => directAgentKey(candidate.id) === key)
    if (chat?.workerManaged && hostPanelId) await takeOverPanel(workspaceId, hostPanelId)
    if (chat?.workerManaged && !useCodingStore.getState().panels[key]?.sessionReady) {
      if (!await ensureDirectChatSession(chat, workspaceId, rootPath, worktrees.find(worktree => worktree.id === chat.worktreeId)?.path ?? rootPath, chat.workerIdentity?.displayName, true)) {
        throw new Error(t('agent:errors.resumeWorkerChat'))
      }
    } else if (chat && !useCodingStore.getState().panels[key]?.sessionReady) {
      // A direct chat opened a moment ago is still starting its agent: an early
      // send waits for it (the in-flight start is shared) instead of reaching
      // main before there is a session (Voice GAP-029).
      const rowsBefore = useCodingStore.getState().panels[key]?.messages.length ?? 0
      if (!await ensureDirectChatSession(chat, workspaceId, rootPath, worktrees.find(worktree => worktree.id === chat.worktreeId)?.path ?? rootPath)) {
        // A failed start is reported once: when the start already put its
        // error row in the thread, the caller adds none (Voice GAP-035).
        const rows = useCodingStore.getState().panels[key]?.messages ?? []
        const reported = rows.slice(rowsBefore).some(row => row.type === 'system' && row.kind === 'error')
        throw new StartFailure(reported)
      }
    }
    if (chat?.voice) await prepareVoiceTurn(rootPath, chat.id)
  }, [hostPanelId, workspaceId, rootPath, worktrees])
  const humanPrompt = useCallback(async (...args: Parameters<typeof codingClient.prompt>) => {
    await prepareHumanInput(args[0])
    return codingClient.prompt(...args)
  }, [prepareHumanInput])

  // Active chat's store slice. All UI-visible state derives from this.
  const slice = useCodingStore((s) => (agentKey ? s.panels[agentKey] : undefined))
  const sessionReady = hostSessionReady && !!slice?.sessionReady
  const [liveCatalog, setLiveCatalog] = useState<{ key: string; models: ModelOption[] } | null>(null)
  const liveModels = liveCatalog?.key === agentKey ? liveCatalog.models : null
  const refreshModels = useCallback(() => {
    if (!agentKey || !sessionReady) { refreshStaticModels(); return }
    void window.electronAPI.agentListModels(agentKey).then(list => {
      setLiveCatalog({ key: agentKey, models: list.map(toModelOption) })
    }).catch(err => log.warn('[CateAgentPanel] live models failed', err))
  }, [agentKey, sessionReady, refreshStaticModels])
  useEffect(() => {
    let cancelled = false
    setLiveCatalog(null)
    if (agentKey && sessionReady) {
      void window.electronAPI.agentListModels(agentKey).then(list => {
        if (!cancelled) setLiveCatalog({ key: agentKey, models: list.map(toModelOption) })
      }).catch(err => log.warn('[CateAgentPanel] live models failed', err))
    }
    return () => { cancelled = true }
  }, [agentKey, sessionReady, readyTick])
  useEffect(() => window.electronAPI.onAuthChanged?.(refreshModels),[refreshModels])
  // A running Pi lists only providers it can use; keep a signed-out provider's
  // models pickable, so its banner explains the sign-in when one is chosen.
  const availableModels = sessionReady && liveModels ? withSignedOutModels(liveModels, staticModels) : staticModels
  const modelUnavailable = slice?.modelUnavailable ?? false
  const running = slice?.running ?? false
  const messages = slice?.messages ?? EMPTY_MESSAGES
  // Another screen is in control of this workspace: this one shows the chat's model and
  // never picks or sends one (Always-On Server Fixes REQ-002 AC1, AC3).
  const watching = useControlStore(state => { const view = rootPath ? state.views[rootPath] : undefined; return !!view && !view.inControl && !!view.holderName })
  const chat = useChatsStore(state => state.chatsByRoot[rootPath]?.find(chat => directAgentKey(chat.id) === agentKey))
  const recordModel = chat?.model
  const restoresModel = !!chat && usesTranscriptModel(chat)
  const defaultModel = useSettingsStore(state => state.agentDefaultModel)
  const selectedModel = restoresModel
    ? ((slice?.sessionReady || slice?.modelUnavailable || slice?.sessionStarting) ? slice.model : null)
      ?? savedDirectChatModel(chat, slice)
      ?? (watching || directChatNeedsTranscript(chat, slice) ? null : previewDefaultModel(defaultModel, staticModels))
    // A worker chat not started here (its sign-in holds it) shows the model it runs on,
    // as the sign-in check does, so the banner speaks about that model.
    : slice?.model ?? (chat?.workerManaged ? recordModel : undefined) ?? null
  const isVoiceChat = !!chat?.voice
  const voiceModel = useSettingsStore(state => state.voiceModel)
  const nextModel = isVoiceChat && voiceModel ? { provider: voiceModel.provider, model: voiceModel.id } : selectedModel
  const shownModel = useRef(nextModel)
  shownModel.current = nextModel
  const stats = slice?.stats ?? null
  const thinkingLevel = slice?.thinkingLevel ?? null
  const autoCompactionEnabled = slice?.autoCompactionEnabled ?? true
  const compaction = slice?.compaction ?? { active: false }
  const retry = slice?.retry ?? { active: false }
  const steeringQueue = slice?.steeringQueue ?? []
  const followUpQueue = slice?.followUpQueue ?? []
  const extensionStatuses = slice?.extensionStatuses ?? []
  const extensionWidgets = slice?.extensionWidgets ?? []
  const planModeActive = extensionStatuses.some((status) => status.key === 'plan-mode')
  const canvasModeActive = extensionStatuses.some((status) => status.key === 'canvas-mode')
  const orchestratorModeActive = extensionStatuses.some(
    (status) => status.key === 'orchestrator-mode',
  )
  // Set by the `extension` command (cate-data/buildMode.ts) while Build an extension mode is on.
  const buildExtensionModeActive = extensionStatuses.some((status) => status.key === 'extension-mode')
  const activePromptMode: ComposerPromptMode | null =
    planModeActive
      ? 'plan'
      : canvasModeActive
        ? 'canvas'
        : orchestratorModeActive
          ? 'orchestrate'
          : buildExtensionModeActive
            ? 'extension'
            : null
  // Composer draft lives in the active chat's slice so switching chats keeps
  // each chat's own in-progress message + image attachments.
  const draft = slice?.draft ?? ''
  const draftImages = slice?.draftImages ?? []
  const draftFiles = slice?.draftFiles ?? []
  const [fileError, setFileError] = useState<string | null>(null)
  const draftContext = slice?.draftContext ?? EMPTY_CONTEXT
  const replyCards = useReplyCards(agentKey)

  const uiRequests = slice?.uiRequests ?? []
  const currentUiRequest = uiRequests[0]

  // Provider connection + health come from the shared readiness store (one source
  // of truth across the app). Voice checks the model its next turn will use.
  const providerReadiness = useCodingReadiness(nextModel, useReadinessScope(workspaceId))
  const piHasModel = !!nextModel && !!liveModels?.some(m => m.provider === nextModel.provider && m.model === nextModel.model)
  // A model the agent refused stays chosen, and nothing is sent until another is picked
  // (Always-On Server Fixes REQ-006 AC5). A refusal can be for a key or sign-in missing
  // at the time, so when the provider's readiness comes back to ok the switch is asked
  // once more (REQ-005 AC2); only a model the agent still refuses then is held as gone.
  const modelToken = agentKey && nextModel ? `${agentKey}\u0000${nextModel.provider}\u0000${nextModel.model}` : null
  const [recheck, setRecheck] = useState<string | null>(null)
  const readyBefore = useRef(providerReadiness.kind === 'ok')
  useEffect(() => {
    const ready = providerReadiness.kind === 'ok'
    const wasReady = readyBefore.current
    readyBefore.current = ready
    if (ready && !wasReady && modelUnavailable && modelToken) setRecheck(modelToken)
  }, [providerReadiness.kind, modelUnavailable, modelToken])
  // A watching screen never switches, so it keeps the ask for when it takes control; until
  // then it shows the hold (a screen that opens a held chat gets the model, then its readiness).
  const rechecking = modelUnavailable && !!modelToken && recheck === modelToken && !watching
  // Pi has not switched to the picked model yet (it was signed out when picked), or a
  // refused switch is asked again: hold the composer until it has, so the model shown is
  // the model used.
  const piSwitching = sessionReady && !!slice?.model && !!nextModel && !!liveModels && providerReadiness.kind === 'ok'
    && (rechecking || (!piHasModel && !modelUnavailable))
  const modelGone = !!nextModel && modelUnavailable && !rechecking && !piHasModel && providerReadiness.kind === 'ok'
  // A refused model whose key is still missing: the key row says what to do, even if the agent lists it.
  const readiness: ChatReadiness = modelUnavailable && providerReadiness.kind !== 'ok' ? providerReadiness
    : sessionReady && piHasModel && !rechecking ? { kind: 'ok' as const, message: '' }
    : modelGone ? slice?.modelRefusal === 'credential'
      // Readiness says the key is there, yet the agent still found none: say so, not "gone".
      ? { kind: 'error' as const, message: t('agent:errors.authFailed') }
      // Its own kind, not `noModel`: the server sign-in row reads `noModel` (DGAP-002).
      : { kind: 'modelGone' as const, message: t('agent:errors.modelGone', { provider: nextModel!.provider, model: nextModel!.model }) }
    : piSwitching ? { kind: 'loading' as const, message: '' } : providerReadiness
  const [history, setHistory] = useState<{ key: string; file: string; revision: string; anchors: Record<string, string> }>()
  const [cutting, setCutting] = useState(false)
  const cutInFlight = useRef(false)
  const [historyRefresh, refreshHistory] = useState(0)
  const [pendingPromptMode, setPendingPromptMode] = useState<ComposerPromptMode | null>(null)
  const promptMode: ComposerPromptMode | null = activePromptMode ?? pendingPromptMode

  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const promptModeChangeInFlight = useRef(false)
  useEffect(() => {
    setPendingPromptMode(null)
  }, [agentKey])
  useEffect(() => {
    if (activePromptMode && pendingPromptMode === activePromptMode) setPendingPromptMode(null)
  }, [activePromptMode, pendingPromptMode])

  // Draft setters that target the active chat's slice. Accept the same value /
  // updater-function forms as a React state setter so call sites read unchanged.
  const setDraft = useCallback((value: string | ((prev: string) => string)) => {
    const key = agentKey
    if (!key) return
    const store = useCodingStore.getState()
    const prev = store.panels[key]?.draft ?? ''
    const next = typeof value === 'function' ? value(prev) : value
    store.setDraft(key, next)
    // Token-linked captures are detached when their token leaves the draft.
    const context = store.panels[key]?.draftContext ?? EMPTY_CONTEXT
    if (context.length > 0) store.setDraftContext(key, syncAttachmentsToDraft(next, context))
  }, [agentKey])

  const setDraftContext = useCallback((value: (prev: ContextAttachment[]) => ContextAttachment[]) => {
    const key = agentKey
    if (!key) return
    const prev = useCodingStore.getState().panels[key]?.draftContext ?? EMPTY_CONTEXT
    useCodingStore.getState().setDraftContext(key, value(prev))
  }, [agentKey])

  const setDraftImages = useCallback(
    (value: CodingImageAttachment[] | ((prev: CodingImageAttachment[]) => CodingImageAttachment[])) => {
      const key = agentKey
      if (!key) return
      const prev = useCodingStore.getState().panels[key]?.draftImages ?? []
      const next = typeof value === 'function' ? value(prev) : value
      useCodingStore.getState().setDraftImages(key, next)
    },
    [agentKey],
  )
  const setDraftFiles = useCallback((update: (files: string[]) => string[]) => {
    if (!agentKey) return
    const store = useCodingStore.getState()
    store.setDraftFiles(agentKey, update(store.panels[agentKey]?.draftFiles ?? []))
  }, [agentKey])

  // Keep pending text local so controlled input does not drop rapid keystrokes.
  // Durable edits (including attachments) commit in order only after ownership
  // is acknowledged. Failed transfers discard the batch and allow a retry.
  const pendingEdits = useRef(new Map<string, { edits: Array<() => void>; promise: Promise<boolean>; draft?: string }>())
  const [pendingDraft, setPendingDraft] = useState<{ key: string; value: string } | null>(null)
  const editComposer = useCallback((edit: () => void, nextDraft?: string): void | Promise<boolean> => {
    if (!agentKey) return
    const key = agentKey
    const chat = useChatsStore.getState().getChats(rootPath).find(candidate => directAgentKey(candidate.id) === key)
    if (!chat?.workerManaged || !hostPanelId) { edit(); return }
    let batch = pendingEdits.current.get(key)
    if (!batch) {
      const edits: Array<() => void> = []
      const promise = takeOverPanel(workspaceId, hostPanelId).then(() => {
        for (const apply of edits) apply()
        return true
      }).catch(error => {
        useCodingStore.getState().appendSystem(key, toErrorMessage(error), 'error', undefined, agentErrorCode(error))
        return false
      }).finally(() => {
        pendingEdits.current.delete(key)
        setPendingDraft(current => current?.key === key ? null : current)
      })
      batch = { edits, promise }
      pendingEdits.current.set(key, batch)
    }
    batch.edits.push(edit)
    if (nextDraft !== undefined) {
      batch.draft = nextDraft
      setPendingDraft({ key, value: nextDraft })
    }
    return batch.promise
  }, [agentKey, hostPanelId, rootPath, workspaceId])
  const claimHumanControl = useCallback(async () => {
    if (!agentKey) return false
    const chat = useChatsStore.getState().getChats(rootPath).find(candidate => directAgentKey(candidate.id) === agentKey)
    if (!chat?.workerManaged || !hostPanelId) return true
    try {
      await takeOverPanel(workspaceId, hostPanelId)
      return true
    } catch (error) {
      useCodingStore.getState().appendSystem(agentKey, toErrorMessage(error), 'error', undefined, agentErrorCode(error))
      return false
    }
  }, [agentKey, hostPanelId, rootPath, workspaceId])
  const editDraft = useCallback((value: string | ((prev: string) => string)) => {
    if (!agentKey) return
    const prev = pendingEdits.current.get(agentKey)?.draft ?? useCodingStore.getState().panels[agentKey]?.draft ?? ''
    const next = typeof value === 'function' ? value(prev) : value
    if (next === prev) return
    return editComposer(() => setDraft(next), next)
  }, [agentKey, editComposer, setDraft])

  // An Anthropic method switch changes the next request without changing its model.
  useEffect(() => {
    if (!agentKey || !selectedModel || slice?.model !== selectedModel) return
    const entry = availableModels.find(model => model.provider === selectedModel.provider && model.model === selectedModel.model)
    if (
      entry?.method
      && (entry.method !== selectedModel.method || entry.endpointName !== selectedModel.endpointName)
    ) {
      useCodingStore.getState().setModel(agentKey, {
        ...selectedModel, method: entry.method, endpointName: entry.endpointName,
      })
    }
  },[agentKey,availableModels,selectedModel,slice?.model])

  // Direct typed chats resolve at session startup. The other agent surfaces
  // still initialize their own model once auth resolves.
  useEffect(() => {
    if (!agentKey || restoresModel) return
    if (selectedModel || modelUnavailable) return
    if (watching) {
      if (recordModel) useCodingStore.getState().setModel(agentKey, recordModel)
      return
    }
    if (availableModels.length === 0) return
    const pick = resolveEffectiveAgentModel(
      undefined,
      loadDefaultModel(),
      availableModels.map(({ provider, model }) => ({ provider, model })),
    )
    if (pick) useCodingStore.getState().setModel(agentKey, { ...pick, method: availableModels.find(model => model.provider === pick.provider && model.model === pick.model)?.method })
  }, [availableModels, selectedModel, agentKey, modelUnavailable, watching, recordModel, restoresModel])

  // Switch a running Pi to the picked model once that provider's sign-in works.
  const switchingTo = useRef<string | null>(null)
  const pickedProvider = nextModel?.provider
  const pickedModel = nextModel?.model
  useEffect(() => {
    if (!agentKey || !piSwitching || !pickedProvider || !pickedModel || isVoiceChat || watching) return
    const key = `${agentKey}\u0000${pickedProvider}\u0000${pickedModel}`
    if (switchingTo.current === key) return
    switchingTo.current = key
    const model = { provider: pickedProvider, model: pickedModel }
    window.electronAPI.agentSetModel(agentKey, model)
      .then(() => {
        // The agent took the model: whatever refused it before no longer holds the chat.
        useCodingStore.setState(state => state.panels[agentKey]?.modelUnavailable ? { panels: { ...state.panels, [agentKey]: { ...state.panels[agentKey], modelUnavailable: false, modelRefusal: undefined } } } : state)
        refreshModels()
      })
      .catch(err => {
        log.warn('[CateAgentPanel] switching to the picked model failed', err)
        // Keep the chosen model; the composer says it is gone (REQ-006 AC5, INV-06).
        const code = agentErrorCode(err)
        const modelRefusal = code === 'authFailed' ? 'credential' as const : 'gone' as const
        useCodingStore.setState(state => state.panels[agentKey] ? { panels: { ...state.panels, [agentKey]: { ...state.panels[agentKey], modelUnavailable: true, modelRefusal } } } : state)
        // A refused model's row (gone, or its key or sign-in missing) comes with the agent's own
        // error event; adding one here doubled it.
        if (code !== 'modelUnavailable' && code !== 'authFailed') useCodingStore.getState().appendSystem(agentKey, toErrorMessage(err), 'error', undefined, code)
      })
      .finally(() => {
        if (switchingTo.current === key) switchingTo.current = null
        // Asked once: a model refused again stays held until the readiness changes or a pick.
        setRecheck(current => current === key ? null : current)
      })
  }, [agentKey, piSwitching, pickedProvider, pickedModel, isVoiceChat, refreshModels, watching])

  // A model the agent refused stays on the chat's record too (REQ-005, REQ-006 AC5):
  // the chat is never moved to another model by itself.

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------

  const sending = useRef(false)
  const handleSend = useCallback(async (single?: ReplyCard) => {
    if (!agentKey || sending.current || cutInFlight.current) return
    const pending = pendingEdits.current.get(agentKey)
    if (pending && !await pending.promise) return
    if (sending.current || cutInFlight.current) return
    // Read the draft straight from the active slice so we never send a stale
    // closure value mid-stream.
    const cur = useCodingStore.getState().panels[agentKey]
    // The model the composer shows counts: a chat still starting has not stored it yet,
    // and its send waits for the start below.
    if (!cur || (!cur.model && !shownModel.current && !isVoiceChat) || cur.stopping) return
    const draft = single ? '' : cur?.draft ?? ''
    const context = single ? [] : cur.draftContext
    const images = single ? [] : (cur?.draftImages ?? []).slice()
    const files = single ? [] : (cur?.draftFiles ?? []).slice()
    // Smart Agent Replies: queued reply cards go first, then the typed text.
    const replies = single ? [single] : useReplyCardsStore.getState().cards(agentKey)
    const body = encodeReplies(replies, draftWithContextTokens(draft, context))
    if (!body && images.length === 0 && files.length === 0) return
    const attachments = attachedForSend(draft, context)
    const sources = [...replySources(replies), ...attachments]
    const clearSentDraft = () => {
      if (single) return
      const remaining = useCodingStore.getState().panels[agentKey]?.draft ?? ''
      setDraft(remaining.startsWith(draft) ? remaining.slice(draft.length).trimStart() : remaining)
      setDraftContext(current => current.filter(attachment => !attachment.standalone || !context.includes(attachment)))
    }
    sending.current = true
    const chatEntry = useChatsStore.getState().getChats(rootPath).find(candidate => directAgentKey(candidate.id) === agentKey)
    const actorId = chatEntry?.workerIdentity?.actorId ?? `cate-agent:${workspaceId}:${agentKey}`
    const attachedTo = chatEntry?.attachedToPanelId
    if (cur.uiRequests.length > 0) {
      if (images.length || files.length) {
        useCodingStore.getState().appendSystem(agentKey, t('agent:chat.notices.replyTextOnly'), 'error')
        sending.current = false; return
      }
      const records = useInterruptStore.getState().pending.filter(r => r.state === 'pending' && affectsAgentAttention(r) && r.source === 'ask_user' && r.workspaceId === workspaceId && r.actor.id === actorId)
      if (!records.length || !body) { sending.current = false; return }
      try {
        const subject = attachedTo && !chatEntry.quickSource ? await attachedChatContext(workspaceId, attachedTo) : undefined
        const prompted = encodeChatTurn(body, sources, actorId, subject)
        await window.electronAPI.interruptRespond({ id: records[0].id, resolution: 'reply', answer: { text: prompted } })
        useCodingStore.getState().appendUser(agentKey, prompted)
        clearSentDraft()
        if (!single && replies.length > 0) useReplyCardsStore.getState().clear(agentKey)
      } catch (error) { useCodingStore.getState().appendSystem(agentKey, t('agent:chat.failures.send', { detail: toErrorMessage(error) }), 'error') }
      finally { sending.current = false }
      return
    }
    let subject: Awaited<ReturnType<typeof attachedChatContext>> | undefined
    const finishSend = () => {
      sending.current = false
      if (attachedTo) useCodingStore.getState().setAttachedSubmitting(agentKey, false)
    }
    if (attachedTo) useCodingStore.getState().setAttachedSubmitting(agentKey, true)
    try {
      // Capture the source at submit, before starting or waking Pi.
      if (attachedTo && !chatEntry.quickSource) subject = await attachedChatContext(workspaceId, attachedTo)
      await prepareHumanInput(agentKey)
    } catch (error) {
      if (!(error instanceof StartFailure && error.reported)) useCodingStore.getState().appendSystem(agentKey, toErrorMessage(error), 'error', undefined, agentErrorCode(error))
      finishSend()
      return
    }
    const isSteering = useCodingStore.getState().panels[agentKey]?.running ?? false
    const prompted = isVoiceChat
      ? encodePromptedText(withExternalFiles(body, files), sources)
      : encodeChatTurn(withExternalFiles(body, files), sources, actorId, subject)
    const voiceContext = isVoiceChat ? attachments : undefined
    const messageId = useCodingStore.getState().appendUser(agentKey, prompted, isSteering ? 'sending' : undefined, images)
    if (!single && replies.length > 0) useReplyCardsStore.getState().clear(agentKey)
    // Keep words and pills added while the send waited for the agent.
    clearSentDraft()
    setDraftImages(prev => prev.filter(image => !images.includes(image)))
    setDraftFiles(prev => prev.filter(file => !files.includes(file)))
    try {
      if (isSteering) {
        await codingClient.steer(agentKey, prompted, images.length > 0 ? images : undefined, messageId, files, voiceContext)
      } else {
        await codingClient.prompt(agentKey, prompted, images.length > 0 ? images : undefined, files, voiceContext)
      }
    } catch (err) {
      forgetOwnSend(agentKey)
      if (files.length) setDraftFiles(prev => [...files, ...prev])
      if (isSteering) useCodingStore.getState().setUserDelivery(agentKey, messageId, 'failed')
      const msg = toErrorMessage(err)
      useCodingStore.getState().appendSystem(agentKey, t('agent:chat.failures.send', { detail: msg }), 'error')
    } finally {
      finishSend()
    }
  }, [agentKey, isVoiceChat, workspaceId, rootPath, prepareHumanInput, setDraft, setDraftContext, setDraftImages, setDraftFiles])

  const handleStop = useCallback(async () => {
    if (!agentKey || !await claimHumanControl()) return
    const store = useCodingStore.getState()
    if (store.panels[agentKey]?.stopping) return
    store.setStopping(agentKey, true)
    try {
      const queued = await codingClient.stop(agentKey)
      const current = useCodingStore.getState().panels[agentKey]
      if (!current) return
      useCodingStore.getState().setDraft(agentKey,
        [current.draft, ...queued.steering, ...queued.followUp].filter((text) => text.length > 0).join('\n\n'))
    } catch (err) {
      log.warn('[CateAgentPanel] stop failed', err)
      useCodingStore.getState().setStopping(agentKey, false)
    }
  }, [claimHumanControl, agentKey])

  const handlePickModel = useCallback(async (m: ModelOption) => {
    if (!agentKey || !await claimHumanControl()) return false
    const ref: CateAgentModelRef = { provider: m.provider, model: m.model, method: m.method, endpointName:m.endpointName }
    useCodingStore.getState().setModel(agentKey, ref)
    // Remember the pick on the durable chat so a re-adopting mount resumes with it.
    const entry = useChatsStore.getState().getChats(rootPath).find((candidate) => directAgentKey(candidate.id) === agentKey)
    if (entry) useChatsStore.getState().setChatModel(rootPath, entry.id, ref)
    // Pi left this provider out because its sign-in cannot be used; the banner
    // asks to reconnect, and Pi switches to the pick once it has.
    if (sessionReady && liveModels && !liveModels.some(model => model.provider === ref.provider)) return false
    if (!sessionReady) return true
    try { await window.electronAPI.agentSetModel(agentKey, ref); return true }
    catch (err) { log.warn('[CateAgentPanel] setModel failed', err); return false }
  }, [claimHumanControl, agentKey, rootPath, sessionReady, liveModels])

  // The composer is usable only once we have a connected, working provider AND a
  // model. Anything else (no provider, no model, expired sign-in, failed probe)
  // disables it; the banner below explains which, and the placeholder mirrors it.
  const pendingInterrupts = useInterruptStore(state => state.pending)
  const canReply = !!currentUiRequest && pendingInterrupts.some(record => record.source === 'ask_user' && record.state === 'pending' && record.workspaceId === workspaceId && record.dialogId === currentUiRequest.id)
  const composerDisabled = readiness.kind !== 'ok' || (!!currentUiRequest && !canReply)
  const composerPlaceholder =
    currentUiRequest ? canReply ? t('agent:composer.placeholder.replyInstead') : t('agent:composer.placeholder.answerInSlideout')
      : readiness.kind === 'ok' || readiness.kind === 'loading' ? undefined : readiness.message

  // ---------------------------------------------------------------------------
  // Stats polling — refresh after every assistant turn (cheap; the call just
  // reads pi's already-computed counters). We pull state too so the renderer
  // mirrors pi's authoritative thinking level / auto-flags / session name.
  // ---------------------------------------------------------------------------

  // Hosts pass an inline callback. Keeping it out of the dependencies stops a host
  // re-render from refreshing again, which re-rendered the host: a refresh loop that
  // kept the agent from ever sleeping.
  const onSessionFileRef = useRef(onSessionFile)
  onSessionFileRef.current = onSessionFile

  const refreshStatsAndState = useCallback(async () => {
    if (!agentKey) return
    const key = agentKey
    try {
      const [statsResp, stateResp] = await Promise.all([
        window.electronAPI.agentGetSessionStats(key),
        window.electronAPI.agentGetState(key),
      ])
      useCodingStore.getState().setStats(key, statsResp ?? null)
      const st = stateResp as CodingRpcState | null
      if (st) {
        useCodingStore.getState().setThinkingLevel(key, st.thinkingLevel)
        useCodingStore.getState().setAutoCompactionEnabled(key, st.autoCompactionEnabled)
        useCodingStore.getState().setSessionMeta(key, {
          sessionName: st.sessionName,
          sessionFile: st.sessionFile,
        })
        // Pi owns the session name too — mirror it onto the durable coding chat so
        // the sidebar tab strip shows the same title the panel's chat list does.
        writeBackSessionTitle(rootPath, key, st.sessionName)
        // Pi owns the session file path — keep our openChats entry in sync so
        // the sidebar highlights the right row and so reopening from the
        // sidebar reuses this live chat rather than spawning a duplicate.
        if (st.sessionFile) {
          onSessionFileRef.current(key, st.sessionFile)
        }
      }
    } catch {
      /* RPC not ready yet — silently retry on the next tick. */
    }
  }, [agentKey, rootPath])

  // Pull stats on every transition out of running (turn finished) and once at mount.
  useEffect(() => {
    if (running || !sessionReady) return
    void refreshStatsAndState()
  }, [running, sessionReady, refreshStatsAndState, readyTick])

  // ---------------------------------------------------------------------------
  const historyFile = slice?.sessionFile
  const historyIdle = !running && !slice?.stopping && !slice?.compaction.active && !slice?.retry.active &&
    !slice?.attachedSubmitting && !steeringQueue.length && !followUpQueue.length && !currentUiRequest
  useEffect(() => {
    if (!historyIdle || cutting || !sessionReady || !agentKey || !historyFile || !messages.length) return
    if (typeof window.electronAPI.agentTruncateHistory !== 'function') return
    let cancelled = false
    void (async () => {
      try {
        const before = await window.electronAPI.agentSessionVersion(historyFile, workspaceId)
        const saved = await window.electronAPI.agentLoadSessionMessages(historyFile, workspaceId)
        const after = await window.electronAPI.agentSessionVersion(historyFile, workspaceId)
        if (!cancelled && before.version === after.version) setHistory({
          key: agentKey, file: historyFile, revision: after.version, anchors: chatHistoryAnchors(messages, saved as CodingMessage[]),
        })
      } catch (error) {
        log.debug('[chat history] could not read saved messages: %O', error)
      }
    })()
    return () => { cancelled = true }
  }, [agentKey, cutting, historyFile, historyIdle, historyRefresh, messages, sessionReady, workspaceId])

  // ---------------------------------------------------------------------------
  // Extension UI dialog response
  // ---------------------------------------------------------------------------

  const handleUiResponse = useCallback(
    (response: { id: string; value?: string; confirmed?: boolean; cancelled?: boolean; resolution?: 'decline' }) => {
      if (!agentKey) return
      try {
        window.electronAPI.agentUiResponse(agentKey, response)
      } catch (err) {
        log.warn('[CateAgentPanel] uiResponse failed', err)
      }
    },
    [agentKey],
  )

  // ---------------------------------------------------------------------------
  // Compaction / retry controls
  // ---------------------------------------------------------------------------

  const handleManualCompact = useCallback(async () => {
    if (!agentKey || !await claimHumanControl()) return
    const key = agentKey
    try {
      useCodingStore.getState().setCompaction(key, { active: true, reason: 'manual' })
      await window.electronAPI.agentCompact(key)
    } catch (err) {
      const msg = toErrorMessage(err)
      useCodingStore.getState().appendSystem(key, t('agent:chat.failures.compact', { detail: msg }), 'error')
      useCodingStore.getState().setCompaction(key, { active: false, lastErrorMessage: msg })
    } finally {
      void refreshStatsAndState()
    }
  }, [claimHumanControl, agentKey, refreshStatsAndState])

  const handleAbortRetry = useCallback(async () => {
    if (!agentKey || !await claimHumanControl()) return
    try { await window.electronAPI.agentAbortRetry(agentKey) }
    catch (err) { log.warn('[CateAgentPanel] abortRetry failed', err) }
  }, [claimHumanControl, agentKey])

  const handleToggleAutoCompaction = useCallback(async () => {
    if (!agentKey || !await claimHumanControl()) return
    const next = !autoCompactionEnabled
    useCodingStore.getState().setAutoCompactionEnabled(agentKey, next)
    try { await window.electronAPI.agentSetAutoCompaction(agentKey, next) }
    catch (err) { log.warn('[CateAgentPanel] setAutoCompaction failed', err) }
  }, [claimHumanControl, agentKey, autoCompactionEnabled])

  // ---------------------------------------------------------------------------
  // Thinking level
  // ---------------------------------------------------------------------------

  const handlePickThinkingLevel = useCallback(async (level: CodingThinkingLevel) => {
    if (!agentKey || !await claimHumanControl()) return
    saveDefaultThinkingLevel(level)
    useCodingStore.getState().setThinkingLevel(agentKey, level)
    try { await window.electronAPI.agentSetThinkingLevel(agentKey, level) }
    catch (err) { log.warn('[CateAgentPanel] setThinkingLevel failed', err) }
  }, [claimHumanControl, agentKey])

  // ---------------------------------------------------------------------------
  // Remove later chat history
  // ---------------------------------------------------------------------------

  const handleRemoveAfter = useCallback(async (entryId: string) => {
    if (!history || !agentKey || history.key !== agentKey || cutInFlight.current || !historyIdle || sending.current) return
    const voice = useVoiceModeStore.getState()
    if ([voice.recording, voice.transcribing].some(turn => turn?.chatId && directAgentKey(turn.chatId) === agentKey)) return
    cutInFlight.current = true
    setCutting(true)
    try {
      if (!await claimHumanControl()) return
      const result = await window.electronAPI.agentTruncateHistory(agentKey, entryId, history.revision)
      applyChatHistory(rootPath, agentKey, result, history.anchors)
      void refreshStatsAndState()
    } catch (error) {
      useCodingStore.getState().appendSystem(agentKey, t('agent:chat.history.failed', { detail: toErrorMessage(error) }), 'error')
      refreshHistory(value => value + 1)
    } finally {
      cutInFlight.current = false
      setCutting(false)
    }
  }, [agentKey, claimHumanControl, history, historyIdle, refreshStatsAndState, rootPath])

  // ---------------------------------------------------------------------------
  // Prompt modes (plan, canvas, coding-agent orchestration and build-an-extension)
  // ---------------------------------------------------------------------------

  const handlePromptModeChange = useCallback(async (mode: ComposerPromptMode | null) => {
    if (promptModeChangeInFlight.current) return
    setPendingPromptMode(mode)
    if (!agentKey || activePromptMode === mode) return
    promptModeChangeInFlight.current = true
    try {
      if (activePromptMode) await humanPrompt(agentKey, `/${activePromptMode}`)
      if (mode) {
        await humanPrompt(agentKey, promptModeCommands?.[mode]?.trim() || `/${mode}`)
      }
    }
    catch (err) {
      setPendingPromptMode(null)
      useCodingStore.getState().appendSystem(agentKey, t('agent:chat.failures.setPromptMode', { detail: toErrorMessage(err) }), 'error')
    } finally {
      promptModeChangeInFlight.current = false
    }
  }, [activePromptMode, agentKey, humanPrompt, promptModeCommands])

  const configurePromptMode = useCallback(async (mode: ComposerPromptMode, command: string) => {
    if (!agentKey || promptMode !== mode) return
    try {
      await humanPrompt(agentKey, command)
    } catch (err) {
      useCodingStore.getState().appendSystem(agentKey, t('agent:chat.failures.configurePromptMode', { detail: toErrorMessage(err) }), 'error')
    }
  }, [agentKey, humanPrompt, promptMode])

  const handleImplementPlan = useCallback(async () => {
    if (!agentKey) return
    const key = agentKey
    try {
      // The cate-plan-mode extension clears plan mode and starts the implement
      // turn itself (via a custom message), so there's no synthetic user prompt.
      await humanPrompt(key, '/apply-plan')
    } catch (err) {
      const msg = toErrorMessage(err)
      useCodingStore.getState().appendSystem(key, t('agent:chat.failures.implement', { detail: msg }), 'error')
    }
  }, [agentKey, humanPrompt])

  const handleRefinePlan = useCallback(async (text: string) => {
    if (!agentKey) return
    const key = agentKey
    try { await humanPrompt(key, text) }
    catch (err) {
      const msg = toErrorMessage(err)
      useCodingStore.getState().appendSystem(key, t('agent:chat.failures.refine', { detail: msg }), 'error')
    }
  }, [agentKey, humanPrompt])

  const handleClearAndImplement = useCallback(async () => {
    if (!agentKey || !await claimHumanControl()) return
    const key = agentKey
    try {
      useCodingStore.getState().setCompaction(key, { active: true, reason: 'manual' })
      await window.electronAPI.agentCompact(key)
      useCodingStore.getState().setCompaction(key, { active: false })
      // 'fresh' tells the extension to restate the full plan: compaction dropped
      // the original plan_complete call from context.
      await humanPrompt(key, '/apply-plan fresh')
    } catch (err) {
      const msg = toErrorMessage(err)
      useCodingStore.getState().appendSystem(key, t('agent:chat.failures.clearAndImplement', { detail: msg }), 'error')
      useCodingStore.getState().setCompaction(key, { active: false, lastErrorMessage: msg })
    } finally {
      void refreshStatsAndState()
    }
  }, [claimHumanControl, agentKey, humanPrompt, refreshStatsAndState])

  // ---------------------------------------------------------------------------
  // Image drop / paste
  // ---------------------------------------------------------------------------

  const handleAddImage = useCallback((img: CodingImageAttachment) => {
    return editComposer(() => setDraftImages((prev) => [...prev, img]))
  }, [editComposer, setDraftImages])

  const handleRemoveImage = useCallback((idx: number) => {
    return editComposer(() => setDraftImages((prev) => prev.filter((_, i) => i !== idx)))
  }, [editComposer, setDraftImages])

  const handlePaste = useCallback(async (e: React.ClipboardEvent) => {
    const payloads = contextPayloadsFromPaste(e.clipboardData)
    if (payloads.length > 0) e.preventDefault()
    // Clipboard file handles are only readable during the paste event, before
    // any ownership IPC or image decoding yields back to the browser.
    const files = Array.from(e.clipboardData.items)
      .filter(item => item.kind === 'file' && item.type.startsWith('image/'))
      .map(item => item.getAsFile()).filter((file): file is File => file !== null)
    // Video Support REQ-028: a captured frame keeps its saved file, so the sent
    // thumbnail opens it.
    const framePath = files.length === 1 ? framePathFromHtml(e.clipboardData.getData('text/html')) : null
    if (files.length > 0) e.preventDefault()
    if (payloads.length > 0) {
      if (await editComposer(() => setDraftContext(prev => attachPasted(prev, payloads, { standalone: true }))) === false) return
    }
    for (const file of files) {
      const img = await readFileAsImage(file)
      if (img && await handleAddImage(framePath ? { ...img, path: framePath, fileName: frameFileName(framePath) } : img) === false) return
    }
  }, [editComposer, handleAddImage, setDraftContext])

  const handleRemoveContextChip = useCallback((key: string) => {
    return editComposer(() => setDraftContext((prev) => detachAttachment(prev, key)))
  }, [editComposer, setDraftContext])

  // Whole-panel file drop. The drop indicator is rendered globally by
  // <FileDropOverlay/> (this root is marked data-filedrop="cateAgent"); the chat
  // input also forwards drops here and handleDrop stops propagation so a drop
  // never fires twice.
  const handlePanelDragOver = useCallback((e: React.DragEvent) => {
    const types = e.dataTransfer?.types
    if (types && (types.includes('application/cate-files') || types.includes('application/cate-file') || types.includes('Files'))) {
      e.preventDefault()
      e.dataTransfer.dropEffect = 'copy'
    }
  }, [])

  const handleDrop = useCallback(async (e: React.DragEvent) => {
    // Files dragged from Cate's own Explorer come through as a JSON payload of
    // absolute paths under `application/cate-files`. Insert references for
    // every file, including images, rather than copying their contents.
    const cateRaw = e.dataTransfer?.getData('application/cate-files')
    if (cateRaw) {
      e.preventDefault()
      e.stopPropagation()
      try {
        const paths = JSON.parse(cateRaw) as string[]
        if (Array.isArray(paths) && paths.length > 0) {
          // A search-line drag carries the line number — mention it as
          // @path:line so the agent gets the exact location.
          let lineRef: LineRef | null = null
          const lineRaw = e.dataTransfer.getData('application/cate-file-line')
          if (lineRaw) {
            try { lineRef = JSON.parse(lineRaw) } catch { /* ignore */ }
          }
          const mentions = buildFileMentions(paths, lineRef)
          await editDraft((prev) => (prev ? `${prev}${prev.endsWith(' ') ? '' : ' '}${mentions} ` : `${mentions} `))
        }
      } catch { /* ignore malformed payload */ }
      return
    }
    // External OS file drop. Read image bytes directly off the dropped File
    // (no fs permission needed); fall back to its real path for cases where the
    // File has no readable type but a known image extension.
    if (!e.dataTransfer?.files?.length) return
    e.preventDefault()
    e.stopPropagation()
    const dropped = Array.from(e.dataTransfer.files).map(file => ({ file, path: window.electronAPI?.getPathForFile?.(file) }))
    for (const { file, path } of dropped) {
      let img = await readFileAsImage(file)
      if (!img) {
        const filePath = window.electronAPI?.getPathForFile?.(file)
        if (filePath && imageMimeForPath(filePath)) img = await readPathAsImage(filePath)
      }
      if (img && await handleAddImage(img) === false) return
      if (!img) {
        if (isRuntimeLocator(rootPath)) setFileError(t('agent:attachments.remoteWorkspace'))
        else if (!path) setFileError(t('agent:attachments.missingLocalPath', { name: file.name }))
        else { setFileError(null); await editComposer(() => setDraftFiles(prev => [...prev, path])) }
      }
    }
  }, [handleAddImage, editDraft, editComposer, setDraftFiles, rootPath])

  // Editing a past user message drops its text back into the composer and
  // refocuses. Kept here (not inline) so both layouts share one handler.
  const handleEditResend = useCallback((text: string) => {
    void editDraft(text)
    textareaRef.current?.focus()
  }, [editDraft])

  // ---------------------------------------------------------------------------
  // Composer
  //
  // Both call sites (empty state and below-thread) render the same shared
  // composer with the same props; only the placeholder differs.
  // ---------------------------------------------------------------------------

  const composerProps: Omit<ChatComposerProps, 'placeholder'> = {
    replySlot: agentKey && replyCards.length > 0 ? createElement(ReplyCards, { chatKey: agentKey, editComposer }) : undefined,
    replyCount: replyCards.length,
    draft: pendingDraft?.key === agentKey ? pendingDraft.value : draft,
    onChange: editDraft,
    onSubmit: () => handleSend(),
    onStop: handleStop,
    stopping: slice?.stopping ?? false,
    disabled: composerDisabled || cutting,
    running,
    textareaRef,
    commands,
    images: draftImages,
    onAddImage: handleAddImage,
    onRemoveImage: handleRemoveImage,
    files: draftFiles,
    onRemoveFile: (index) => editComposer(() => setDraftFiles(prev => prev.filter((_, i) => i !== index))),
    fileError,
    contextChips: composerContextChips(draft, draftContext),
    onRemoveContextChip: handleRemoveContextChip,
    onPaste: handlePaste,
    onDrop: handleDrop,
    stats,
    thinkingLevel,
    availableThinkingLevels: sessionReady ? slice?.availableThinkingLevels ?? [] : undefined,
    onPickThinkingLevel: handlePickThinkingLevel,
    autoCompactionEnabled,
    onManualCompact: handleManualCompact,
    onToggleAutoCompaction: handleToggleAutoCompaction,
    compactionActive: compaction.active,
    promptMode,
    onPromptModeChange: handlePromptModeChange,
    onSlashOpen,
    // Model is per-chat: the pick targets the active chat's slice only and
    // never writes the persisted default.
    models: availableModels,
    selectedModel,
    onPickModel: handlePickModel,
    onManageModels: openProviderSettings,
    onModelMenuOpen: () => { void refreshModels() },
    modelMenuOpen: modelPickerOpen,
    onModelMenuOpenChange: onModelPickerOpenChange,
    // Worktree = this panel's working directory.
    worktrees,
    selectedWorktreeId,
    onPickWorktree: async (id) => {
      if (!agentKey || await claimHumanControl()) onPickWorktree(id)
    },
    rootPath,
    worktreeTitle: t('agent:composer.worktree.chatTitle'),
    onCreateWorktree,
    onCheckoutPr,
  }

  return {
    // transcript-facing
    messages,
    running,
    retry,
    historyAnchors: historyIdle && !cutting && history?.key === agentKey && history?.file === historyFile ? history?.anchors : undefined,
    onRemoveAfter: handleRemoveAfter,
    onEditResend: handleEditResend,
    resendFailedMessage: async (message: import('./codingStore').UserMessage) => {
      const applied=await editComposer(()=>{setDraft(message.text);setDraftImages(message.images ?? [])},message.text)
      if(applied !== false) await handleSend()
    },
    onImplementPlan: handleImplementPlan,
    onRefinePlan: handleRefinePlan,
    onClearAndImplement: handleClearAndImplement,
    onAbortRetry: handleAbortRetry,
    /** ChatThread scroll-memory key, minus the surface namespace which the
     *  view prepends (`${surface}:${scrollKeyBase}`). */
    scrollKeyBase: agentKey ?? '',
    // composer-facing
    composerProps,
    sendReply: handleSend,
    configurePromptMode,
    // banner / state
    readiness,
    composerDisabled,
    composerPlaceholder,
    // whole-panel drop wiring (root marked data-filedrop="cateAgent")
    onDragOver: handlePanelDragOver,
    onDrop: handleDrop,
    // extension UI
    currentUiRequest,
    onUiResponse: handleUiResponse,
    extensionWidgets,
    steeringQueue,
    followUpQueue,
  }
}

/** Pi's live models plus every model of a provider Pi left out (its sign-in
 *  cannot be used right now). Exported for tests. */
export function withSignedOutModels(live: ModelOption[], all: ModelOption[]): ModelOption[] {
  const livePresent = new Set(live.map(model => model.provider))
  return [...live, ...all.filter(model => !livePresent.has(model.provider))]
}
