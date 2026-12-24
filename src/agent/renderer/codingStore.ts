import { readExternalToolActivity } from '../../shared/externalTools/activity'
import type { ExternalToolActivity } from '../../shared/externalTools/types'
import { readAskUserDetails, type AskUserDetails } from '../../shared/askUserDetails'
import { EDIT_NAMES } from '../../shared/fileEditTools'
import type { SteeringDeliveryStatus } from '../../shared/types'
// =============================================================================
// Agent Store — per-panel state for Pi coding-agent panels.
//
// Subscribes once to window.electronAPI.onAgentEvent and routes events to the
// matching panel's slice. Each panel owns:
//   • a list of UI messages (user / assistant / tool / system)
//   • current model + running flag
//   • session stats (tokens / cost / context usage)
//   • transient compaction / auto-retry state
//   • pending extension-UI dialog requests
//
// The renderer narrows pi's event shape defensively — unknown event types are
// ignored silently.
// =============================================================================

import { agentErrorCode, type AgentErrorCode } from '../../shared/agentErrorMessage'
import { create } from 'zustand'
import type { ContextAttachment } from './contextAttachments'
import log from '../../renderer/lib/logger'
import { agentErrorMessage, agentErrorText, agentFailureRef, failureOf, type AgentFailureInfo } from '../../shared/agentErrorMessage'
import { messageText, t } from '../../shared/i18n'
import type {
  CateAgentLifecycle,
  CodingExtensionUIRequest,
  CodingImageAttachment,
  CateAgentModelRef,
  CodingSessionStats,
  CodingThinkingLevel,
} from '../../shared/types'

// -----------------------------------------------------------------------------
// Message types — local to the renderer
// -----------------------------------------------------------------------------

export interface DiffInfo {
  path: string
  before?: string
  after?: string
  oldString?: string
  newString?: string
  /** Multi-edit shape — one entry per find/replace block in the same file. */
  edits?: Array<{ oldString: string; newString: string }>
}


export function isEditToolName(name: string): boolean {
  return EDIT_NAMES.has(name)
}

export type ToolStatus = 'pending' | 'running' | 'success' | 'error' | 'denied'

export interface UserMessage {
  images?: CodingImageAttachment[]
  type: 'user'
  delivery?: SteeringDeliveryStatus
  id: string
  text: string
  /** Pi entryId — populated when the message comes from pi's session, used
   *  for fork operations. Absent for messages we synthesized locally before
   *  pi has assigned one. */
  entryId?: string
  /** Wall-clock ms when the message was sent. */
  createdAt?: number
  /** Voice view, display only: a ⌘⌃X message whose capture was included shows
   *  the "+ context" marker; a sent recording reads "Transcribing…" until its
   *  words arrive (Voice Build Spec C-14). */
  voiceContext?: boolean
  transcribing?: boolean
}

export interface AssistantMessage {
  type: 'assistant'
  id: string
  text: string
  thinking?: string
  streaming: boolean
  /** The transcript entry, when the reply was loaded from it (workspace search opens the chat here). */
  entryId?: string
  /** Model id that generated this message (captured when the turn started). */
  model?: string
  /** Wall-clock ms when the turn started. */
  createdAt?: number
  /** Per-turn usage attached on message_end. */
  usage?: { input: number; output: number; cacheRead: number; cacheWrite: number; total?: number }
  stopReason?: 'stop' | 'length' | 'toolUse' | 'error' | 'aborted'
}

export interface ToolMessage {
  entryId?: string
  type: 'tool'
  id: string
  toolCallId: string
  name: string
  args: unknown
  status: ToolStatus
  /** Wall-clock ms when the call started. */
  createdAt?: number
  /** Streaming/final result content. We render the live `partialText` while
   *  status === 'running' and the `result` once it lands. */
  partialText?: string
  result?: string
  error?: string
  diff?: DiffInfo
  /** Structured details for tools that emit them (currently: subagent). */
  subagent?: SubagentDetails
  /** ask_user's recorded questions, options, picks and outcome. */
  askUser?: AskUserDetails
  externalTool?: ExternalToolActivity
}

/** Mirrors the SubagentDetails shape emitted by pi's subagent extension —
 *  see ~/.pi/agent/extensions/subagent/index.ts. We narrow defensively. */
export interface SubagentUsage {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  cost: number
  contextTokens?: number
  turns?: number
}

export interface SubagentToolCall {
  name: string
  args: Record<string, unknown>
}

export interface SubagentMessagePart {
  type: 'text' | 'toolCall'
  text?: string
  toolCall?: SubagentToolCall
}

export interface SubagentResult {
  agent: string
  agentSource?: 'user' | 'project' | 'unknown'
  task: string
  /** -1 = still running, 0 = success, >0 = error. */
  exitCode: number
  parts: SubagentMessagePart[]
  finalText?: string
  stderr?: string
  errorMessage?: string
  stopReason?: string
  usage?: SubagentUsage
  model?: string
  step?: number
}

export interface SubagentDetails {
  mode: 'single' | 'parallel' | 'chain'
  results: SubagentResult[]
}

export interface SystemMessage {
  failureCode?: AgentErrorCode
  failingModel?: import('../../shared/types').CateAgentModelRef
  /** A remote workspace's failure: the server, and the model server it couldn't reach. */
  failurePlace?: import('../../shared/modelServerPlace').FailurePlace
  type: 'system'
  entryId?: string
  id: string
  text: string
  /** Sub-kind so the UI can style differently. */
  kind?: 'info' | 'warning' | 'error'
  /** Identifies a row that code looks for later, so nothing matches on its wording. */
  code?: 'transcriptLoadFailed' | 'sessionStartFailed'
}

export type CodingMessage = UserMessage | AssistantMessage | ToolMessage | SystemMessage | import('../../shared/chatEvents').EventMessage

// -----------------------------------------------------------------------------
// Transient state — compaction + auto-retry banners, status/widget/notify
// payloads emitted by extensions, and pending dialog UI requests.
// -----------------------------------------------------------------------------

export interface CompactionState {
  active: boolean
  reason?: 'manual' | 'threshold' | 'overflow'
  lastResult?: { summary?: string; tokensBefore?: number }
  lastErrorMessage?: string
}

export interface RetryState {
  active: boolean
  attempt?: number
  maxAttempts?: number
  delayMs?: number
  errorMessage?: string
  finalError?: string
  succeededOnAttempt?: number
}

export interface ExtensionStatusEntry {
  key: string
  text: string
}

export interface ExtensionWidgetEntry {
  key: string
  lines: string[]
  placement: 'aboveEditor' | 'belowEditor'
}


// -----------------------------------------------------------------------------
// Per-panel state
// -----------------------------------------------------------------------------

export interface PanelCateAgentState {
  messages: CodingMessage[]
  running: boolean
  lifecycle: CateAgentLifecycle
  stopping: boolean
  attachedSubmitting?: boolean
  transcriptLoaded?: boolean
  lastRespondingModel?: CateAgentModelRef
  sessionStarting?: boolean
  sessionRecovery?: 'history' | 'startup'
  sessionReady: boolean
  actorNameError?: string
  model: CateAgentModelRef | null
  /** Connection used by the latest request, retained if the picker changes mid-turn. */
  requestModel?: CateAgentModelRef | null
  stats: CodingSessionStats | null
  availableThinkingLevels: CodingThinkingLevel[] | null
  modelUnavailable: boolean
  /** Why the agent refused the chosen model: its key or sign-in was missing, or the model is gone
   *  (Always-On Server Fixes REQ-005 AC2, REQ-006 AC5). Set with `modelUnavailable`. */
  modelRefusal?: 'credential' | 'gone'
  thinkingLevel: CodingThinkingLevel | null
  autoCompactionEnabled: boolean
  autoRetryEnabled: boolean
  compaction: CompactionState
  retry: RetryState
  steeringQueue: string[]
  followUpQueue: string[]
  extensionStatuses: ExtensionStatusEntry[]
  extensionWidgets: ExtensionWidgetEntry[]

  /** Pending dialog requests from pi extensions — rendered as in-panel UI. */
  uiRequests: CodingExtensionUIRequest[]
  /** Optional session display name (mirrors pi's `set_session_name`). */
  sessionName?: string
  sessionFile?: string

  /** Unsent composer contents for this chat. Kept per-slice so switching
   *  between open chats preserves each chat's in-progress message + images
   *  rather than sharing one draft across all of them. */
  draft: string
  draftImages: CodingImageAttachment[]
  draftFiles: string[]
  /** Context references pasted into this chat's draft (REQ-035); memory only. */
  draftContext: ContextAttachment[]
}

interface CodingStoreState {
  panels: Record<string, PanelCateAgentState>
}

interface CodingStoreActions {
  init: (panelId: string) => void
  dispose: (panelId: string) => void
  appendUser: (panelId: string, text: string, delivery?: SteeringDeliveryStatus, images?: CodingImageAttachment[]) => string
  setUserDelivery: (panelId: string, messageId: string, status?: SteeringDeliveryStatus) => void
  /** `model`: the model on the message's own event (Always-On Server Fixes REQ-002 AC2). */
  beginAssistant: (panelId: string, model?: string) => void
  appendAssistantDelta: (panelId: string, delta: string) => void
  appendAssistantThinking: (panelId: string, delta: string) => void
  endAssistant: (
    panelId: string,
    extras?: { usage?: AssistantMessage['usage']; stopReason?: AssistantMessage['stopReason']; model?: string },
  ) => void
  addToolCall: (panelId: string, toolCallId: string, name: string, args: unknown) => void
  updateToolCall: (panelId: string, toolCallId: string, patch: Partial<Omit<ToolMessage, 'type' | 'id' | 'toolCallId'>>) => void
  setLifecycle: (panelId: string, lifecycle: CateAgentLifecycle) => void
  setStopping: (panelId: string, stopping: boolean) => void
  setAttachedSubmitting: (panelId: string, submitting: boolean) => void
  setRunning: (panelId: string, running: boolean) => void
  setSessionReady: (panelId: string, ready: boolean) => void
  setModel: (panelId: string, model: CateAgentModelRef | null) => void
  appendSystem: (panelId: string, text: string, kind?: SystemMessage['kind'], code?: SystemMessage['code'], failureCode?: AgentErrorCode, failurePlace?: SystemMessage['failurePlace']) => void
  loadMessages: (panelId: string, messages: CodingMessage[]) => void
  clearMessages: (panelId: string) => void
  setStats: (panelId: string, stats: CodingSessionStats | null) => void
  setThinkingLevel: (panelId: string, level: CodingThinkingLevel) => void
  setAutoCompactionEnabled: (panelId: string, enabled: boolean) => void
  setAutoRetryEnabled: (panelId: string, enabled: boolean) => void
  setSessionMeta: (panelId: string, meta: { sessionName?: string; sessionFile?: string }) => void
  setDraft: (panelId: string, draft: string) => void
  setDraftImages: (panelId: string, images: CodingImageAttachment[]) => void
  setDraftFiles: (panelId: string, files: string[]) => void
  setDraftContext: (panelId: string, attachments: ContextAttachment[]) => void
  setCompaction: (panelId: string, next: Partial<CompactionState>) => void
  setRetry: (panelId: string, next: Partial<RetryState>) => void
  setQueues: (panelId: string, steering: string[], followUp: string[]) => void
  setExtensionStatus: (panelId: string, key: string, text?: string) => void
  setExtensionWidget: (
    panelId: string,
    key: string,
    lines: string[] | undefined,
    placement: 'aboveEditor' | 'belowEditor',
  ) => void

  addUiRequest: (panelId: string, req: CodingExtensionUIRequest) => void
  resolveUiRequest: (panelId: string, id: string) => void
}

export type CodingStore = CodingStoreState & CodingStoreActions

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

let msgIdCounter = 0
/** Per chat, messages this window showed as it sent them whose `message_start` hasn't come back yet. */
const sentHere = new Map<string, number>()

/** A user message's words from a chat event (a string, or its text parts). */
function userEventText(message: Record<string, unknown>): string {
  const content = message.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map(part => (part && typeof part === 'object' && (part as { type?: unknown }).type === 'text' ? String((part as { text?: unknown }).text ?? '') : '')).join('')
}

/** A message this window showed as it sent it never reached the chat (the send
 *  failed): its `message_start` won't come, so a later one from another screen
 *  isn't taken for it. */
export function forgetOwnSend(panelId: string): void {
  const pending = sentHere.get(panelId) ?? 0
  if (pending <= 1) sentHere.delete(panelId)
  else sentHere.set(panelId, pending - 1)
}

/**
 * A user message started in the chat (Always-On Server REQ-006 AC4): sent from
 * this window, its row is already here; sent from another screen into a chat
 * this window shows, it is shown now, live. Commands (`/plan`) show no row.
 */
function showUserFromEvent(panelId: string, message: Record<string, unknown>): void {
  const pending = sentHere.get(panelId) ?? 0
  if (pending > 0) {
    if (pending === 1) sentHere.delete(panelId)
    else sentHere.set(panelId, pending - 1)
    return
  }
  const text = userEventText(message)
  if (!text.trim() || text.startsWith('/')) return
  const state = useCodingStore.getState()
  if (!state.panels[panelId]) return
  const id = nextMsgId()
  useCodingStore.setState(current => withPanel(current, panelId, p => ({
    ...p,
    messages: [...p.messages, { type: 'user', id, text, createdAt: Date.now() }],
  })))
}

function nextMsgId(): string {
  msgIdCounter += 1
  return `m${msgIdCounter}`
}

/** Build a fresh empty streaming assistant message. Its label is the model on the
 *  message's own events, never this screen's pick (Always-On Server Fixes REQ-002 AC2):
 *  another screen may have changed the chat's model, or this screen may be watching. */
function makeStreamingAssistant(model?: string): AssistantMessage {
  return { type: 'assistant', id: nextMsgId(), text: '', streaming: true, ...(model ? { model } : {}), createdAt: Date.now() }
}

/**
 * Append a streaming delta onto the trailing streaming-assistant message's
 * `text` or `thinking` field, creating a fresh streaming message first if the
 * last message isn't one. The chosen field defaults to '' so both the
 * non-optional `text` and the optional `thinking` accumulate correctly.
 */
function appendAssistantField(
  state: CodingStoreState,
  panelId: string,
  field: 'text' | 'thinking',
  delta: string,
): CodingStoreState {
  return withPanel(state, panelId, (p) => {
    const msgs = p.messages.slice()
    let last = msgs[msgs.length - 1]
    if (!last || last.type !== 'assistant' || !last.streaming) {
      last = makeStreamingAssistant()
      msgs.push(last)
    }
    const cur = last as AssistantMessage
    msgs[msgs.length - 1] = { ...cur, [field]: (cur[field] ?? '') + delta }
    return { ...p, messages: msgs }
  })
}

function emptyPanel(): PanelCateAgentState {
  return {
    messages: [],
    running: false,
    lifecycle: { state: 'idle', openDialogs: 0 },
    stopping: false,
    sessionReady: false,
    model: null,
    stats: null,
    availableThinkingLevels: null,
    modelUnavailable: false,
    thinkingLevel: null,
    autoCompactionEnabled: true,
    autoRetryEnabled: true,
    compaction: { active: false },
    retry: { active: false },
    steeringQueue: [],
    followUpQueue: [],
    extensionStatuses: [],
    extensionWidgets: [],
    uiRequests: [],
    draft: '',
    draftImages: [],
    draftFiles: [],
    draftContext: [],
  }
}

function withPanel(
  state: CodingStoreState,
  panelId: string,
  mutate: (p: PanelCateAgentState) => PanelCateAgentState,
): CodingStoreState {
  const current = state.panels[panelId]
  if (!current) return state
  const next = mutate(current)
  if (next === current) return state
  return { panels: { ...state.panels, [panelId]: next } }
}

// -----------------------------------------------------------------------------
// Store
// -----------------------------------------------------------------------------

export const useCodingStore = create<CodingStore>((set, get) => ({
  panels: {},

  init(panelId) {
    set((state) => {
      if (state.panels[panelId]) return state
      return { panels: { ...state.panels, [panelId]: emptyPanel() } }
    })
  },

  dispose(panelId) {
    set((state) => {
      if (!state.panels[panelId]) return state
      const next = { ...state.panels }
      delete next[panelId]
      return { panels: next }
    })
  },

  appendUser(panelId, text, delivery, images) {
    const id = nextMsgId()
    sentHere.set(panelId, (sentHere.get(panelId) ?? 0) + 1)
    set((state) =>
      withPanel(state, panelId, (p) => ({
        ...p,
        ...(!p.running ? { requestModel: p.model ? { ...p.model } : null } : {}),
        messages: [...p.messages, { type: 'user', id, text, createdAt: Date.now(), ...(images?.length ? {images:images.slice()} : {}), ...(delivery ? { delivery } : {}) }],
      })),
    )
    return id
  },

  setUserDelivery(panelId, messageId, status) {
    set(state => withPanel(state, panelId, p => ({ ...p, messages: p.messages.map(message => {
      if (message.type !== 'user' || message.id !== messageId || !message.delivery) return message
      // Explicitly reset a reused voice retry row; delivery events never pass
      // undefined, so acknowledgements cannot reset a terminal state.
      if (status === undefined) {
        const { delivery: _delivery, ...row } = message
        return row
      }
      if (['delivered', 'cancelled', 'failed'].includes(message.delivery)) return message
      if (status === 'sending' && message.delivery === 'queued') return message
      return { ...message, delivery: status }
    }) })))
  },

  appendSystem(panelId, text, kind = 'info', code, failureCode, failurePlace) {
    set((state) =>
      withPanel(state, panelId, (p) => ({
        ...p,
        messages: [...p.messages, {
          type: 'system', id: nextMsgId(), text, kind,
          ...(kind === 'error' ? { failureCode: failureCode ?? agentErrorCode(text) } : {}),
          ...(kind === 'error' && (p.requestModel ?? p.model)
            ? { failingModel: { ...(p.requestModel ?? p.model)! } }
            : {}),
          ...(kind === 'error' && failurePlace ? { failurePlace } : {}),
          ...(code ? { code } : {}),
        }],
      })),
    )
  },

  beginAssistant(panelId, model) {
    set((state) =>
      withPanel(state, panelId, (p) => {
        const last = p.messages[p.messages.length - 1]
        if (last && last.type === 'assistant' && last.streaming) {
          return model && !last.model ? { ...p, messages: [...p.messages.slice(0, -1), { ...last, model }] } : p
        }
        return {
          ...p,
          messages: [...p.messages, makeStreamingAssistant(model)],
        }
      }),
    )
  },

  appendAssistantDelta(panelId, delta) {
    if (!delta) return
    set((state) => appendAssistantField(state, panelId, 'text', delta))
  },

  appendAssistantThinking(panelId, delta) {
    if (!delta) return
    set((state) => appendAssistantField(state, panelId, 'thinking', delta))
  },

  endAssistant(panelId, extras) {
    set((state) =>
      withPanel(state, panelId, (p) => {
        const msgs = p.messages.slice()
        for (let i = msgs.length - 1; i >= 0; i--) {
          const m = msgs[i]
          if (m.type === 'assistant' && m.streaming) {
            msgs[i] = {
              ...m,
              streaming: false,
              ...(extras?.usage ? { usage: extras.usage } : {}),
              ...(extras?.stopReason ? { stopReason: extras.stopReason } : {}),
              ...(extras?.model ? { model: extras.model } : {}),
            }
            break
          }
        }
        return { ...p, messages: msgs }
      }),
    )
  },

  addToolCall(panelId, toolCallId, name, args) {
    set((state) =>
      withPanel(state, panelId, (p) => {
        if (p.messages.some((m) => m.type === 'tool' && m.toolCallId === toolCallId)) return p
        const msg: ToolMessage = {
          type: 'tool',
          id: nextMsgId(),
          toolCallId,
          name,
          args,
          status: 'pending',
          createdAt: Date.now(),
        }
        return { ...p, messages: [...p.messages, msg] }
      }),
    )
  },

  updateToolCall(panelId, toolCallId, patch) {
    set((state) =>
      withPanel(state, panelId, (p) => {
        const idx = p.messages.findIndex(
          (m) => m.type === 'tool' && m.toolCallId === toolCallId,
        )
        if (idx < 0) return p
        const msgs = p.messages.slice()
        const existing = msgs[idx] as ToolMessage
        msgs[idx] = { ...existing, ...patch }
        return { ...p, messages: msgs }
      }),
    )
  },

  setLifecycle(panelId, lifecycle) {
    set((state) => withPanel(state, panelId, (p) => {
      const running = lifecycle.state === 'working' || lifecycle.state === 'waiting'
      return { ...p, lifecycle, running,
        ...(running && !p.running ? { requestModel: p.model ? { ...p.model } : null } : {}),
        stopping: running && p.stopping,
        uiRequests: running ? p.uiRequests : [],
      }
    }))
  },

  setStopping(panelId, stopping) {
    set((state) => withPanel(state, panelId, (p) => ({ ...p, stopping })))
  },

  setAttachedSubmitting(panelId, submitting) {
    set(state => withPanel(state, panelId, p => ({ ...p, attachedSubmitting: submitting })))
  },

  setRunning(panelId, running) {
    const p = get().panels[panelId]
    if (!p || p.running === running) return
    get().setLifecycle(panelId, { state: running ? 'working' : 'settled', openDialogs: 0 })
  },

  setSessionReady(panelId, ready) {
    set((state) => withPanel(state, panelId, (p) => (p.sessionReady === ready ? p : { ...p, sessionReady: ready })))
  },

  setModel(panelId, model) {
    set((state) => withPanel(state, panelId, (p) => ({ ...p, model, modelUnavailable: false, modelRefusal: undefined })))
  },

  loadMessages(panelId, messages) {
    set((state) =>
      withPanel(state, panelId, (p) => ({ ...p, messages: messages.slice() })),
    )
  },

  clearMessages(panelId) {
    set((state) =>
      withPanel(state, panelId, (p) => ({
        ...p,
        messages: [],
        stats: null,
        compaction: { active: false },
        retry: { active: false },
        steeringQueue: [],
        followUpQueue: [],
        extensionStatuses: [],
        extensionWidgets: [],
        uiRequests: [],
      })),
    )
  },

  setStats(panelId, stats) {
    set((state) => withPanel(state, panelId, (p) => ({ ...p, stats })))
  },

  setThinkingLevel(panelId, level) {
    set((state) => withPanel(state, panelId, (p) => ({ ...p, thinkingLevel: level })))
  },

  setAutoCompactionEnabled(panelId, enabled) {
    set((state) =>
      withPanel(state, panelId, (p) =>
        p.autoCompactionEnabled === enabled ? p : { ...p, autoCompactionEnabled: enabled },
      ),
    )
  },

  setAutoRetryEnabled(panelId, enabled) {
    set((state) =>
      withPanel(state, panelId, (p) =>
        p.autoRetryEnabled === enabled ? p : { ...p, autoRetryEnabled: enabled },
      ),
    )
  },

  setSessionMeta(panelId, meta) {
    set((state) =>
      withPanel(state, panelId, (p) => ({
        ...p,
        sessionName: meta.sessionName ?? p.sessionName,
        sessionFile: meta.sessionFile ?? p.sessionFile,
      })),
    )
  },

  setDraft(panelId, draft) {
    set((state) =>
      withPanel(state, panelId, (p) => (p.draft === draft ? p : { ...p, draft })),
    )
  },

  setDraftImages(panelId, images) {
    set((state) => withPanel(state, panelId, (p) => ({ ...p, draftImages: images })))
  },
  setDraftFiles(panelId, files) {
    set((state) => withPanel(state, panelId, (p) => ({ ...p, draftFiles: files })))
  },

  setDraftContext(panelId, attachments) {
    set((state) => withPanel(state, panelId, (p) => (p.draftContext === attachments ? p : { ...p, draftContext: attachments })))
  },

  setCompaction(panelId, next) {
    set((state) =>
      withPanel(state, panelId, (p) => ({ ...p, compaction: { ...p.compaction, ...next } })),
    )
  },

  setRetry(panelId, next) {
    set((state) => withPanel(state, panelId, (p) => ({ ...p, retry: { ...p.retry, ...next } })))
  },

  setQueues(panelId, steering, followUp) {
    set((state) =>
      withPanel(state, panelId, (p) => ({
        ...p,
        steeringQueue: steering.slice(),
        followUpQueue: followUp.slice(),
      })),
    )
  },

  setExtensionStatus(panelId, key, text) {
    set((state) =>
      withPanel(state, panelId, (p) => {
        const filtered = p.extensionStatuses.filter((s) => s.key !== key)
        if (!text) return { ...p, extensionStatuses: filtered }
        return { ...p, extensionStatuses: [...filtered, { key, text }] }
      }),
    )
  },

  setExtensionWidget(panelId, key, lines, placement) {
    set((state) =>
      withPanel(state, panelId, (p) => {
        const filtered = p.extensionWidgets.filter((w) => w.key !== key)
        if (!lines) return { ...p, extensionWidgets: filtered }
        return { ...p, extensionWidgets: [...filtered, { key, lines, placement }] }
      }),
    )
  },


  addUiRequest(panelId, req) {
    set((state) =>
      withPanel(state, panelId, (p) => {
        if (p.uiRequests.some((r) => r.id === req.id)) return p
        return { ...p, uiRequests: [...p.uiRequests, req] }
      }),
    )
  },

  resolveUiRequest(panelId, id) {
    set((state) =>
      withPanel(state, panelId, (p) => ({
        ...p,
        uiRequests: p.uiRequests.filter((r) => r.id !== id),
      })),
    )
  },

}))

// -----------------------------------------------------------------------------
// Module-level event subscription — wired once on first store use.
// -----------------------------------------------------------------------------

let eventSubscribed = false

/** The code and resource a lifecycle keeps for a coded failure. */
function failureFields(failure: AgentFailureInfo | undefined): Pick<CateAgentLifecycle, 'errorCode' | 'errorRef'> {
  return failure ? { errorCode: failure.code, errorRef: failure.messageRef } : {}
}

function failurePlaceOf(value: unknown): import('../../shared/modelServerPlace').FailurePlace | undefined {
  const place = value as { server?: unknown; address?: unknown; networkBlock?: { kind?: unknown; platform?: unknown } } | null | undefined
  if (!place || typeof place !== 'object' || typeof place.server !== 'string' || !place.server) return undefined
  // The server's own Local Network block, as a feature an older server never sends (REQ-007 AC5).
  const block = place.networkBlock?.kind === 'local-network-blocked' && place.networkBlock.platform === 'darwin' ? { kind: 'local-network-blocked' as const, platform: 'darwin' as const } : undefined
  return { server: place.server, ...(typeof place.address === 'string' && place.address ? { address: place.address } : {}), ...(block ? { networkBlock: block } : {}) }
}

function asString(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined
}
function asNumber(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}

/** Pi tool-execution `partialResult` / `result` use a `{ content: [{type, text}] }` shape.
 *  Pull text out of the array, joining if there are multiple blocks. */
function extractContentText(v: unknown): string | undefined {
  if (v == null) return undefined
  if (typeof v === 'string') return v
  if (typeof v !== 'object') return undefined
  const obj = v as Record<string, unknown>
  const content = obj.content
  if (Array.isArray(content)) {
    const parts: string[] = []
    for (const block of content) {
      if (!block || typeof block !== 'object') continue
      const b = block as Record<string, unknown>
      const text = asString(b.text)
      if (text) parts.push(text)
    }
    if (parts.length > 0) return parts.join('')
  }
  // Some shapes are { text: '…' } directly
  const direct = asString(obj.text)
  if (direct) return direct
  return undefined
}

function extractSubagentDetails(v: unknown): SubagentDetails | undefined {
  if (!v || typeof v !== 'object') return undefined
  const root = v as Record<string, unknown>
  const details = root.details
  if (!details || typeof details !== 'object') return undefined
  const d = details as Record<string, unknown>
  const modeRaw = asString(d.mode)
  const mode: SubagentDetails['mode'] =
    modeRaw === 'parallel' || modeRaw === 'chain' ? modeRaw : 'single'
  const rawResults = Array.isArray(d.results) ? (d.results as unknown[]) : []
  const results: SubagentResult[] = []
  for (const item of rawResults) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    const agent = asString(r.agent) ?? t('agent:chat.unknownValue')
    const task = asString(r.task) ?? ''
    const exitCode = asNumber(r.exitCode) ?? -1
    const messages = Array.isArray(r.messages) ? (r.messages as unknown[]) : []
    const parts: SubagentMessagePart[] = []
    let finalText: string | undefined
    for (const m of messages) {
      if (!m || typeof m !== 'object') continue
      const mObj = m as Record<string, unknown>
      if (asString(mObj.role) !== 'assistant') continue
      const content = Array.isArray(mObj.content) ? (mObj.content as unknown[]) : []
      for (const part of content) {
        if (!part || typeof part !== 'object') continue
        const p = part as Record<string, unknown>
        const t = asString(p.type)
        if (t === 'text') {
          const text = asString(p.text) ?? ''
          if (text) {
            parts.push({ type: 'text', text })
            finalText = text
          }
        } else if (t === 'toolCall') {
          const name = asString(p.name) ?? 'tool'
          const args = (p.arguments && typeof p.arguments === 'object'
            ? (p.arguments as Record<string, unknown>)
            : {}) as Record<string, unknown>
          parts.push({ type: 'toolCall', toolCall: { name, args } })
        }
      }
    }
    const usageRaw = r.usage as Record<string, unknown> | undefined
    const usage: SubagentUsage | undefined = usageRaw
      ? {
          input: asNumber(usageRaw.input) ?? 0,
          output: asNumber(usageRaw.output) ?? 0,
          cacheRead: asNumber(usageRaw.cacheRead) ?? 0,
          cacheWrite: asNumber(usageRaw.cacheWrite) ?? 0,
          cost: asNumber(usageRaw.cost) ?? 0,
          contextTokens: asNumber(usageRaw.contextTokens),
          turns: asNumber(usageRaw.turns),
        }
      : undefined
    const agentSourceRaw = asString(r.agentSource)
    const agentSource: SubagentResult['agentSource'] =
      agentSourceRaw === 'user' || agentSourceRaw === 'project' || agentSourceRaw === 'unknown'
        ? agentSourceRaw
        : undefined
    results.push({
      agent,
      agentSource,
      task,
      exitCode,
      parts,
      finalText,
      stderr: asString(r.stderr),
      errorMessage: asString(r.errorMessage),
      stopReason: asString(r.stopReason),
      usage,
      model: asString(r.model),
      step: asNumber(r.step),
    })
  }
  return { mode, results }
}

/** Best-effort parse of a tool's args — pi normally hands us objects but the
 *  occasional code path passes a JSON-encoded string. */
function coerceArgs(args: unknown): Record<string, unknown> {
  if (args == null) return {}
  if (typeof args === 'string') {
    try { return JSON.parse(args) as Record<string, unknown> } catch { return {} }
  }
  if (typeof args === 'object') return args as Record<string, unknown>
  return {}
}

export function deriveDiff(name: string, args: unknown, result?: string): DiffInfo | undefined {
  if (!isEditToolName(name)) return undefined
  const a = coerceArgs(args)
  const path = asString(a.path) ?? asString(a.file_path) ?? asString(a.file) ?? t('agent:chat.unknownValue')
  if (name === 'write') {
    return { path, after: asString(a.content) ?? asString(a.text) ?? result ?? '' }
  }
  // Multi-edit shape: { edits: [{ oldText/old_string, newText/new_string }, …] }
  if (Array.isArray(a.edits)) {
    const edits: Array<{ oldString: string; newString: string }> = []
    for (const e of a.edits) {
      if (!e || typeof e !== 'object') continue
      const r = e as Record<string, unknown>
      const oldString =
        asString(r.oldText) ?? asString(r.old_string) ?? asString(r.oldString) ?? asString(r.search) ?? ''
      const newString =
        asString(r.newText) ?? asString(r.new_string) ?? asString(r.newString) ?? asString(r.replace) ?? ''
      if (oldString || newString) edits.push({ oldString, newString })
    }
    if (edits.length > 0) return { path, edits }
  }
  // Single-edit shape
  const oldString =
    asString(a.old_string) ?? asString(a.oldString) ?? asString(a.oldText) ?? asString(a.search)
  const newString =
    asString(a.new_string) ?? asString(a.newString) ?? asString(a.newText) ?? asString(a.replace)
  if (oldString != null || newString != null) {
    return { path, oldString, newString }
  }
  return undefined
}

export function handleCodingEvent(panelId: string, event: { type: string; [key: string]: unknown }): void {
  const store = useCodingStore.getState()
  if (!store.panels[panelId]) {
    useCodingStore.setState((state) => ({ panels: { ...state.panels, [panelId]: emptyPanel() } }))
  }

  if (typeof event.type !== 'string') return

  try {
    switch (event.type) {
      case 'cate_chat_event': {
        const message = event.message as import('../../shared/chatEvents').EventMessage
        const current = useCodingStore.getState().panels[panelId].messages
        store.loadMessages(panelId, current.some(row => row.id === message.id) ? current.map(row => row.id === message.id ? message : row) : [...current, message])
        return
      }
      case 'agent_start': {
        useCodingStore.getState().setRunning(panelId, true)
        // A new turn: an earlier turn's "Retries exhausted" no longer describes the tail.
        if (useCodingStore.getState().panels[panelId]?.retry.finalError) useCodingStore.getState().setRetry(panelId, { finalError: undefined })
        return
      }
      case 'turn_start':
        return
      case 'cate_agent_state': {
        const previous = useCodingStore.getState().panels[panelId].lifecycle
        // A coded failure is worded here, from its resource; anything else is
        // shown as it arrived.
        const failure = failureOf({ code: event.errorCode, messageRef: event.errorRef })
        const errorMessage = failure ? messageText(failure.messageRef) : asString(event.errorMessage)
        const errorPlace = failurePlaceOf(event.errorPlace)
        const lifecycle: CateAgentLifecycle = {
          state: event.state as CateAgentLifecycle['state'],
          openDialogs: asNumber(event.openDialogs) ?? 0,
          ...(errorMessage !== undefined ? { errorMessage } : {}),
          ...failureFields(failure),
          ...(errorPlace ? { errorPlace } : {}),
        }
        useCodingStore.getState().setLifecycle(panelId, lifecycle)
        // The connection to the server dropped (REQ-013, C-7): the answer being
        // written stops where it was cut off, with no cursor left blinking.
        if (lifecycle.state === 'failed' && lifecycle.errorCode === 'connectionDropped') useCodingStore.getState().endAssistant(panelId)
        if (lifecycle.state !== 'failed') useCodingStore.getState().setSessionReady(panelId, true)
        if (!useCodingStore.getState().panels[panelId].sessionStarting && lifecycle.state === 'failed' && (previous.state !== 'failed' || previous.errorMessage !== lifecycle.errorMessage)) {
          useCodingStore.getState().appendSystem(panelId, lifecycle.errorMessage ?? messageText(agentFailureRef('agentError')), 'error', undefined, agentErrorCode(failure ?? errorMessage), errorPlace)
        }
        return
      }
      case 'cate_ui_request_expired': {
        useCodingStore.getState().resolveUiRequest(panelId, String(event.id))
        return
      }
      case 'agent_end':
      case 'turn_end': {
        useCodingStore.getState().endAssistant(panelId)
        return
      }
      case 'agent_settled': {
        useCodingStore.getState().endAssistant(panelId)
        useCodingStore.getState().setRunning(panelId, false)
        return
      }
      case 'message_start': {
        const msg = (event.message ?? {}) as Record<string, unknown>
        const role = asString(msg.role)
        if (role === 'assistant') {
          useCodingStore.getState().beginAssistant(panelId, asString(msg.model))
        } else if (role === 'user') {
          showUserFromEvent(panelId, msg)
        }
        return
      }
      case 'message_update': {
        const ame = event.assistantMessageEvent as Record<string, unknown> | undefined
        if (ame) {
          const t = asString(ame.type)
          if (t === 'text_delta' || t === 'output_text_delta') {
            const delta = asString(ame.delta) ?? asString(ame.text) ?? ''
            useCodingStore.getState().appendAssistantDelta(panelId, delta)
            return
          }
          if (t === 'thinking_delta' || t === 'reasoning_delta') {
            const delta = asString(ame.delta) ?? asString(ame.text) ?? ''
            useCodingStore.getState().appendAssistantThinking(panelId, delta)
            return
          }
          // text_start/end, thinking_start/end, toolcall_start/delta/end, done, error
          // are all handled implicitly via tool_execution_* and message_end.
        }
        // Anthropic-style fallback
        const delta = (event.delta as Record<string, unknown> | undefined) ?? undefined
        if (delta) {
          const text = asString(delta.text)
          if (text) useCodingStore.getState().appendAssistantDelta(panelId, text)
        }
        return
      }
      case 'message_end': {
        const msg = (event.message ?? {}) as Record<string, unknown>
        const usageRaw = msg.usage as Record<string, unknown> | undefined
        const usage = usageRaw
          ? {
              input: asNumber(usageRaw.input) ?? 0,
              output: asNumber(usageRaw.output) ?? 0,
              cacheRead: asNumber(usageRaw.cacheRead) ?? 0,
              cacheWrite: asNumber(usageRaw.cacheWrite) ?? 0,
              total: asNumber((usageRaw.cost as Record<string, unknown> | undefined)?.total),
            }
          : undefined
        const stopReasonRaw = asString(msg.stopReason)
        const stopReason =
          stopReasonRaw === 'stop' ||
          stopReasonRaw === 'length' ||
          stopReasonRaw === 'toolUse' ||
          stopReasonRaw === 'error' ||
          stopReasonRaw === 'aborted'
            ? stopReasonRaw
            : undefined
        const model = asString(msg.model)
        const provider = asString(msg.provider)
        if (msg.role === 'assistant' && (stopReason === 'stop' || stopReason === 'length' || stopReason === 'toolUse') && model && provider) {
          useCodingStore.setState(state => withPanel(state, panelId, panel => ({ ...panel, lastRespondingModel: { provider, model } })))
        }
        useCodingStore.getState().endAssistant(panelId, { usage, stopReason, model })
        return
      }
      case 'tool_execution_start': {
        const toolCallId = asString(event.toolCallId) ?? asString(event.id) ?? ''
        const name = asString(event.toolName) ?? asString(event.name) ?? 'tool'
        const args = event.args ?? event.input ?? {}
        if (!toolCallId) return
        useCodingStore.getState().addToolCall(panelId, toolCallId, name, args)
        useCodingStore.getState().updateToolCall(panelId, toolCallId, { status: 'running' })
        return
      }
      case 'tool_execution_update': {
        const toolCallId = asString(event.toolCallId) ?? asString(event.id) ?? ''
        if (!toolCallId) return
        const slice = useCodingStore.getState().panels[panelId]
        const toolMsg = slice?.messages.find(
          (m) => m.type === 'tool' && m.toolCallId === toolCallId,
        ) as ToolMessage | undefined
        const patch: Partial<ToolMessage> = {}
        const partial = extractContentText(event.partialResult)
        if (partial !== undefined) patch.partialText = partial
        if (toolMsg?.name === 'subagent') {
          const sub = extractSubagentDetails(event.partialResult)
          if (sub) patch.subagent = sub
        }
        if (Object.keys(patch).length > 0) {
          useCodingStore.getState().updateToolCall(panelId, toolCallId, patch)
        }
        return
      }
      case 'tool_execution_end': {
        const toolCallId = asString(event.toolCallId) ?? asString(event.id) ?? ''
        if (!toolCallId) return
        const error = asString(event.error)
        const isError = event.isError === true || !!error
        const result =
          extractContentText(event.result) ??
          (isError ? undefined : JSON.stringify(event.result ?? null))
        const slice = useCodingStore.getState().panels[panelId]
        const toolMsg = slice?.messages.find(
          (m) => m.type === 'tool' && m.toolCallId === toolCallId,
        ) as ToolMessage | undefined
        const diff = toolMsg && !isError ? deriveDiff(toolMsg.name, toolMsg.args, result) : undefined
        const sub = toolMsg?.name === 'subagent' ? extractSubagentDetails(event.result) : undefined
        const details = (event.result as { details?: unknown } | undefined)?.details
        const externalTool = readExternalToolActivity(details)
        const askUser = toolMsg?.name === 'ask_user' ? readAskUserDetails((event.result as { details?: unknown } | undefined)?.details) : undefined
        useCodingStore.getState().updateToolCall(panelId, toolCallId, {
          status: isError || externalTool?.outcome === 'failed' ? 'error' : 'success',
          result,
          partialText: undefined,
          error: error ?? (isError ? t('agent:chat.notices.toolError') : undefined),
          ...(diff ? { diff } : {}),
          ...(sub ? { subagent: sub } : {}),
          ...(askUser ? { askUser } : {}),
          ...(externalTool ? { externalTool } : {}),
        })
        return
      }
      case 'cate_steering_delivery': {
        const statuses: SteeringDeliveryStatus[] = ['sending', 'queued', 'delivered', 'cancelled', 'failed']
        if (typeof event.messageId === 'string' && statuses.includes(event.status as SteeringDeliveryStatus)) {
          useCodingStore.getState().setUserDelivery(panelId, event.messageId, event.status as SteeringDeliveryStatus)
        }
        return
      }
      case 'queue_update': {
        const steering = Array.isArray(event.steering) ? (event.steering as string[]) : []
        const followUp = Array.isArray(event.followUp) ? (event.followUp as string[]) : []
        useCodingStore.getState().setQueues(panelId, steering, followUp)
        return
      }
      case 'cate_session_ended': {
        useCodingStore.setState(state => withPanel(state, panelId, p => ({ ...p, sessionReady: false, availableThinkingLevels: null })))
        return
      }
      case 'cate_thinking_levels': {
        useCodingStore.setState(state => withPanel(state, panelId, p => ({ ...p, availableThinkingLevels: event.levels as CodingThinkingLevel[] })))
        return
      }
      case 'cate_model_changed': {
        // The chat's model, changed on any screen (Always-On Server Fixes REQ-002 AC1, AC4).
        const model = event.model as CateAgentModelRef | undefined
        if (model && typeof model.provider === 'string' && typeof model.model === 'string') useCodingStore.getState().setModel(panelId, model)
        return
      }
      case 'thinking_level_changed': {
        const level = asString(event.level)
        if (level === 'off' || level === 'minimal' || level === 'low' || level === 'medium' || level === 'high' || level === 'xhigh' || level === 'max') {
          useCodingStore.getState().setThinkingLevel(panelId, level)
        }
        return
      }
      case 'summarization_retry_scheduled':
      case 'summarization_retry_attempt_start':
      case 'summarization_retry_finished':
      case 'bash_execution_update':
      case 'entry_appended':
      case 'session_info_changed':
        return
      case 'compaction_start': {
        const reason = asString(event.reason) as CompactionState['reason']
        useCodingStore.getState().setCompaction(panelId, { active: true, reason })
        return
      }
      case 'compaction_end': {
        if (event.result && !event.errorMessage) useCodingStore.getState().appendSystem(panelId, t('agent:chat.notices.compacted'))
        const reason = asString(event.reason) as CompactionState['reason']
        const result = event.result as Record<string, unknown> | null
        const rawError = asString(event.errorMessage)
        useCodingStore.getState().setCompaction(panelId, {
          active: false,
          reason,
          lastResult: result
            ? {
                summary: asString(result.summary),
                tokensBefore: asNumber(result.tokensBefore),
              }
            : undefined,
          lastErrorMessage: rawError ? agentErrorMessage(rawError) : undefined,
        })
        return
      }
      case 'auto_retry_start': {
        useCodingStore.getState().setRetry(panelId, {
          active: true,
          attempt: asNumber(event.attempt),
          maxAttempts: asNumber(event.maxAttempts),
          delayMs: asNumber(event.delayMs),
          errorMessage: event.errorMessage ? agentErrorMessage(event.errorMessage) : undefined,
          finalError: undefined,
          succeededOnAttempt: undefined,
        })
        return
      }
      case 'auto_retry_end': {
        const success = event.success === true
        useCodingStore.getState().setRetry(panelId, {
          active: false,
          succeededOnAttempt: success ? asNumber(event.attempt) : undefined,
          finalError: success || !event.finalError
            ? undefined
            : asString(event.finalError),
        })
        return
      }
      case 'extension_error': {
        const extensionPath = asString(event.extensionPath) ?? '(unknown extension)'
        const ev = asString(event.event) ?? 'event'
        const errMsg = asString(event.error) ?? 'unknown error'
        log.warn('[agentStore] extension error (%s during %s): %s', extensionPath, ev, errMsg)
        useCodingStore
          .getState()
          .appendSystem(panelId, agentErrorText('toolsLoadFailed'), 'error')
        return
      }
      case 'extension_ui_request': {
        const id = asString(event.id)
        const method = asString(event.method)
        if (!id || !method) return
        const req: CodingExtensionUIRequest = {
          id,
          method: method as CodingExtensionUIRequest['method'],
          ...event,
        }
        // Fire-and-forget methods don't expect a response — render them as
        // panel chrome (statuses / widgets / title) instead of putting them
        // in the dialog queue.
        if (method === 'notify') return
        if (method === 'setStatus') {
          const key = asString(event.statusKey) ?? 'default'
          const text = asString(event.statusText)
          useCodingStore.getState().setExtensionStatus(panelId, key, text)
          return
        }
        if (method === 'setWidget') {
          const key = asString(event.widgetKey) ?? 'default'
          const lines = Array.isArray(event.widgetLines)
            ? (event.widgetLines as string[]).filter((l) => typeof l === 'string')
            : undefined
          const placement =
            asString(event.widgetPlacement) === 'belowEditor' ? 'belowEditor' : 'aboveEditor'
          useCodingStore.getState().setExtensionWidget(panelId, key, lines, placement)
          return
        }
        if (method === 'setTitle' || method === 'set_editor_text') {
          // These are TUI-specific affordances we don't surface in the panel.
          // (set_editor_text is consumed via the CateAgentPanel's draft-set side
          // channel — see CateAgentPanel.)
          return
        }
        // Dialog methods (select / confirm / input / editor) — enqueue for the
        // panel renderer to handle inline.
        useCodingStore.getState().addUiRequest(panelId, req)
        return
      }
      case 'error': {
        if (event.modelUnavailable) {
          // The chat keeps its model: it is never swapped for another (Always-On Server
          // Fixes REQ-005, REQ-006 AC5, INV-06). The flag holds the composer until a pick.
          const modelRefusal = event.code === 'authFailed' ? 'credential' as const : 'gone' as const
          useCodingStore.setState(state => withPanel(state, panelId, p => ({ ...p, modelUnavailable: true, modelRefusal })))
          // A switch the chat made by itself, with no send: the banner and the held composer say
          // so, and no turn failed, so the thread gets no row (DGAP-003 option A, Matt's ruling, 2026-12-11).
          if (event.switchRefused === true) return
        }
        const failure = failureOf(event) ?? (asString(event.message) === undefined ? { code: 'agentError' as const, messageRef: agentFailureRef('agentError') } : undefined)
        const message = failure ? messageText(failure.messageRef) : asString(event.message)!
        const previous = useCodingStore.getState().panels[panelId].lifecycle
        if (!useCodingStore.getState().panels[panelId].sessionStarting && (previous.state !== 'failed' || previous.errorMessage !== message)) {
          // With its code, so the row is the failure's own card (modelGone, …), not "unknown reason".
          useCodingStore.getState().appendSystem(panelId, message, 'error', undefined, agentErrorCode(failure ?? event))
        }
        useCodingStore.getState().setLifecycle(panelId, { state: 'failed', errorMessage: message, ...failureFields(failure), openDialogs: 0 })
        return
      }
      default:
        return
    }
  } catch (err) {
    log.warn('[agentStore] handleEvent error for %s:', event.type, err)
  }
}

function ensureSubscribed(): void {
  if (eventSubscribed) return
  if (typeof window === 'undefined' || !window.electronAPI) return
  eventSubscribed = true
  try {
    window.electronAPI.onAgentEvent((envelope) => {
      if (!envelope?.panelId || !envelope.event) return
      handleCodingEvent(envelope.panelId, envelope.event)
    })
  } catch (err) {
    log.warn('[agentStore] failed to subscribe to agent events', err)
  }
}

ensureSubscribed()
