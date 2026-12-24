import type { MessageRef } from './i18n'
import type { AgentFailureCode } from './agentErrorMessage'

export type AgentStatus = 'working' | 'waiting-on-sub-agents' | 'needs-input' | 'waiting-on-user' | 'idle' | 'failed' | 'closed'
export type ClosedOutcome = 'done' | 'failed' | 'stopped' | 'incomplete' | 'escalated' | 'handed-off'
export type PauseLabel = 'pausing' | 'paused'
export type CannotReopenCode = 'noSavedConversation'
export type FailureSource = 'reported' | 'turn-error' | 'tool-call'
export type FileMarker = 'read' | 'write' | 'edit' | 'deleted'
export type ActivityKind = 'file' | 'terminal' | 'browser' | 'board' | 'map' | 'search' | 'wait'
  | 'thinking' | 'reply' | 'question' | 'error' | 'result' | 'tool'     // REQ-013 criterion 9

export interface AgentRef {
  id: string
  name: string                 // Actor.displayName
  automaticName?: true         // the actor's name was assigned or generated automatically
  host: 'pi' | 'terminal'
  parentId?: string            // absent for a primary panel
  workspaceId: string
  panelId?: string             // the agent's window, when it has one
  activityPanelId?: string     // the source panel of an Attached Chat
  color: string                // the actor's saved colour (actorColor), for its pulses
  voice?: true                 // a voice conversation's agent, while that conversation is active
}

export interface AgentTokens { input: number; output: number; cacheRead: number; cacheWrite: number; total: number }

export interface AgentStats {
  tokens?: AgentTokens         // absent iff notMetered
  notMetered?: true
  context?: { used: number; window: number }        // only when the window is known
  cost?: { usd: number; estimate: true }            // only under the cost rule (REQ-044)
  costAbsentReason?: 'account' | 'none'             // why cost is absent, when it is
  costAbsentProvider?: string                        // account provider's display name, with 'account' (REQ-044 criterion 2)
  models: string[]                                  // "provider/model", in order of first use
  messages: { user: number; agent: number }
  toolCalls: number
  startedAt: string                                 // ISO
}

export interface SubAgentSummary {
  actor: AgentRef
  status: AgentStatus
  outcome?: ClosedOutcome
  pause?: PauseLabel
  goal: string | null
  activity: string | null
  activityRef?: MessageRef                                // as on AgentOverview
  activityKind: ActivityKind | null                      // REQ-013 criterion 9
  since: string                                          // closed: its end
  startedAt: string                                      // actor creation (REQ-020 criterion 7)
  lastActivityAt?: string                                // authoritative main-process activity clock (ISO)
  stalled: boolean
  tokens?: AgentTokens
  notMetered?: true
  failure?: AgentFailure
  result?: { outcome: ClosedOutcome; summary: string }   // once returned
  windowOpen: boolean                                    // its panel exists in some window (REQ-020 criterion 7)
  canReopen: boolean
  cannotReopenReason?: string
  spawnEvent?: { toolCallId: string }                    // Phase 9.3b (REQ-039 criterion 6)
  returnEvent?: { entryId: string }                      // Phase 9.3b (REQ-040 criterion 5)
}

/** `textRef` is set only when `text` is the app's own fallback wording, not the
 *  agent's or a tool's; windows show it in place of `text`. `code` is set when
 *  the failure began as one of the agent host's coded failures; windows only. */
export interface AgentFailure { source: FailureSource; text: string; textRef?: MessageRef; code?: AgentFailureCode; toolCallId?: string }   // REQ-008 criteria 3, 7

export interface AccessEvent {  // one past access, for the expanded record (REQ-035)
  kind: 'read' | 'write' | 'edit' | 'delete' | 'rename' | 'close'
  at: string                   // ISO
  via: { tool: string; detail?: string }   // tool or host method; detail = its template argument, ≤ 60 chars
}

export interface ResourceEntry {
  key: string                  // 'panel:<id>' | 'board:<id>' | 'map:<id>' | 'artifact:<id>'
  panelId?: string
  filePath?: string            // file identity for editor/document reopening
  type: string                 // PanelType
  name: string
  access: 'read' | 'write'     // history marker
  live?: 'read' | 'write'
  lastAt: string
  open: boolean
  closedAt?: string            // set when its panel closes
  gone?: true                  // the artifact itself was deleted: a click expands the record (Artifacts REQ-017.3)
  history: AccessEvent[]       // newest first, at most 5 (REQ-016 criterion 6)
}

export interface FileEntry {
  path: string                 // absolute
  marker: FileMarker
  writeDeleted: boolean
  renamedFrom?: string
  live?: FileMarker
  lastAt: string
  history: AccessEvent[]       // newest first, at most 5 (REQ-017 criterion 7)
}

export interface SkillEntry {
  name: string
  path: string                 // runtime-aware locator for the instruction file
  lastAt: string               // ISO time of the most recent successful load
}

export interface AgentOverview {
  /** Physical host availability, derived from main's current panel inventory. */
  windowOpen?: boolean
  canReopen?: boolean
  cannotReopenReason?: string
  /** Why, as a code. Sent to windows only, which show its message in place of
   *  `cannotReopenReason` (fixed English: the CLI and agents). */
  cannotReopenCode?: CannotReopenCode
  actor: AgentRef
  status: AgentStatus
  outcome?: ClosedOutcome      // present iff status === 'closed'
  pause?: PauseLabel
  goal: string | null
  /** Fixed English: what the CLI and the agent_overview tool read. */
  activity: string | null
  /** The message `activity` was made from, when it is the app's own sentence
   *  ("Reading a.md", "Thinking"). Sent to windows only, which show it in place
   *  of `activity`. Absent when the line is content: a question, a failure
   *  reason, a result summary. */
  activityRef?: MessageRef
  activityKind: ActivityKind | null
  since: string
  lastActivityAt?: string                                // authoritative main-process activity clock (ISO)
  stalled: boolean
  failure?: AgentFailure
  stats: AgentStats
  subAgents: SubAgentSummary[]
  resources: ResourceEntry[]   // [] for terminal agents
  files: FileEntry[]           // [] for terminal agents
  skills?: SkillEntry[]        // absent in older snapshots; [] for terminal agents
}
