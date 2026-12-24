import type { MessageRef } from '../i18n'
import type { InterruptQuestion } from '../types'

export type ToolKind = 'web' | 'program'
export type ActionSetting = 'on' | 'ask' | 'off'
export type ActionGroup = 'reads' | 'changes' | 'sends'
export type ToolSource = 'gallery' | 'google-workspace' | 'paste' | 'form' | 'import' | 'agent'

export interface ToolField {
  secret: boolean
  value?: string
}

export interface ActionInfo {
  name: string
  title?: string
  description?: string
  inputSchema: { type: 'object'; [key: string]: unknown }
  hints?: { readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean; idempotentHint?: boolean }
}

export interface ToolRecord {
  icon?: string
  id: string
  name: string
  kind: ToolKind
  url?: string
  headers?: Record<string, ToolField>
  command?: string
  args?: string[]
  credentialArgs?: number[]
  credentialQuery?: string[]
  env?: Record<string, ToolField>
  signIn: 'browser' | 'key' | 'none'
  oauthClient?: { clientId: string; hasSecret: boolean }
  enabled: boolean
  addedBy?: ToolSource
  galleryId?: string
  actions: Record<string, { setting?: ActionSetting; group?: ActionGroup; movedByUser?: boolean; isNew?: boolean }>
  knownActions?: ActionInfo[]
}

export interface ExternalToolsFile {
  version: 1
  tools: ToolRecord[]
}

export interface ToolHealth {
  status: 'connected' | 'connecting' | 'needs-sign-in' | 'needs-key' | 'not-working' | 'not-tried' | 'off'
  reason?: MessageRef
  account?: string
  actionCount?: number
}

export interface ToolTestResult {
  health: ToolHealth
  actions?: ActionInfo[]
}

export interface ToolFailureDiagnostic {
  reference: string
  stage: 'initialize' | 'refresh' | 'discover' | 'resources' | 'call'
  kind: 'http' | 'protocol' | 'network' | 'response' | 'tool' | 'timeout' | 'unknown'
  httpStatus?: number
  mcpCode?: number
  networkCode?: string
  providerCode?: string
}

export type ToolSecretStatus = Record<string, { stored: boolean }>

export interface ToolDraftSave {
  record: ToolRecord
  credentials: Record<string, string>
}

export interface ExternalToolsAPI {
  list(): Promise<ToolRecord[]>
  get(id: string): Promise<ToolRecord | undefined>
  health(id: string): Promise<ToolHealth | undefined>
  save(record: ToolRecord): Promise<ToolRecord>
  remove(id: string): Promise<void>
  setEnabled(id: string, enabled: boolean): Promise<ToolRecord>
  test(record: ToolRecord, credentials?: Record<string, string>, saved?: boolean): Promise<ToolTestResult>
  setSecret(id: string, field: string, value: string): Promise<void>
  clearSecret(id: string, field: string): Promise<void>
  secretStatus(id: string): Promise<ToolSecretStatus>
  signIn(id: string): Promise<ToolTestResult>
  signOut(id: string): Promise<void>
  cancelSignIn(id: string): Promise<void>
  connectGallery(id: string): Promise<ToolTestResult>
  googleSetup(input: GoogleSetupInput): Promise<GoogleSetupResult>
  addDrafts(drafts: ToolDraftSave[]): Promise<ToolRecord[]>
  saveDraft(record: ToolRecord, credentials: Record<string, string>, clear: string[], existing: boolean): Promise<ToolRecord>
  setAction(id: string, action: string, setting: ActionSetting): Promise<ToolRecord>
  moveAction(id: string, action: string, group: ActionGroup): Promise<ToolRecord>
  setWorkspaceOff(workspaceId: string, id: string, off: boolean): Promise<void>
  workspaceOffCount(id: string): Promise<number>
  scanImports(): Promise<import('./imports').ImportScan>
  importTools(scanId: string, selection: string[]): Promise<import('./imports').ImportedTool[]>
  proposals(): Promise<ToolProposalState[]>
  respondProposal(id: string, response: ToolProposalResponse): Promise<void>
  onProposalsChanged(listener: (items: ToolProposalState[]) => void): () => void
  attentionList(): Promise<import('../settingsAttention').SettingsAttentionItem[]>
  dismissAttention(id: string): Promise<void>
  onAttentionChanged(listener: (items: import('../settingsAttention').SettingsAttentionItem[]) => void): () => void
  onChanged(listener: () => void): () => void
}

export interface GoogleSetupInput {
  clientId: string
  clientSecret: string
  services: import('./gallery').GoogleServiceId[]
}

export interface GoogleSetupResult {
  added: ToolRecord[]
  failed: { service: import('./gallery').GoogleServiceId; health: ToolHealth }[]
  error?: { step: 'client' | 'admin'; reason: MessageRef }
}

/** Deliberately excludes the connection fields and credentials. */
export interface AgentTool {
  id: string
  name: string
  galleryId?: string
  status: ToolHealth['status']
  actions: (Pick<ActionInfo, 'name' | 'description' | 'inputSchema'> & { setting: ActionSetting; group: ActionGroup })[]
}

export interface ExternalToolActivity {
  toolId: string
  service: string
  galleryId?: string
  icon?: string
  action: string
  group: ActionGroup
  via: 'tool' | 'script'
  outcome: 'ok' | 'failed' | 'refused' | 'declined'
  subject?: string
  meta?: string
  approved?: boolean
  repetitions?: number
  edited?: string[]
  fix?: ToolHealth
  message?: MessageRef
  diagnostic?: ToolFailureDiagnostic
  /** Why the arguments were refused, for the journal's error record (REQ-055 AC5). */
  validation?: { argument?: string; rule?: string; message?: string }
}

export interface ToolApproval {
  variant?: 'journal'
  callId?: string
  toolId: string
  service: string
  galleryId?: string
  icon?: string
  action: string
  group: ActionGroup
  catchAll: boolean
  batchKey?: string
  items: { id: string; args: Record<string, unknown>; schemaRef: ActionInfo['inputSchema']; summary: string }[]
  callerKind: 'agent' | 'terminal'
}

export interface ToolApprovalAnswer {
  choice: 'allow-once' | 'allow-turn'
  args?: Record<string, unknown>
  items?: { id: string; args?: Record<string, unknown>; dropped?: boolean }[]
}

export interface ToolCallEvent {
  id: string
  at: number
  actorId: string
  color: string
  callerKind: 'agent' | 'terminal'
  panelId: string
  workspaceId: string
  toolId: string
  service: string
  galleryId?: string
  icon?: string
  action: string
  verbKind: 'read' | 'change' | 'send' | 'delete'
  via: 'tool' | 'script'
  phase: 'start' | 'waiting-approval' | 'waiting-question' | 'end' | 'failed'
  count?: number
  callRef?: string
  turnId?: string
  subject?: string
  fix?: ToolHealth
  interruptId?: string
  outcome?: ExternalToolActivity['outcome']
  message?: MessageRef
  diagnostic?: ToolFailureDiagnostic
}

export interface ToolQuestionField extends InterruptQuestion {
  key: string
  kind: 'string' | 'number' | 'integer' | 'boolean' | 'choice'
  required: boolean
  description?: string
  labels?: string[]
  min?: number
  max?: number
  minLength?: number
  maxLength?: number
}

export interface ToolQuestion {
  toolId: string
  service: string
  galleryId?: string
  icon?: string
  callRef: string
  action: string
  actionTitle?: string
  message: string
  questions: ToolQuestionField[]
}

export type ToolProposal =
  | { kind: 'tool'; name: string; source?: string; url?: string; command?: string; args?: string[];
      signIn?: ToolRecord['signIn']; keyFields?: string[] }
  | { kind: 'import'; source?: import('./imports').ImportSource }

export type ToolSetupDraft =
  | { kind: 'tool'; record: ToolRecord; source?: string; programFound?: boolean; builtIn?: import('./pasteParse').PastedTool['builtIn'] }
  | { kind: 'import'; scan: import('./imports').ImportScan }

export interface ToolProposalState {
  id: string
  actorId: string
  workspaceId: string
  callRef: string
  draft: ToolSetupDraft
  status: 'pending' | 'adding' | 'added' | 'not-now'
  added?: { id: string; name: string; actions: number; asks: number }
  imported?: import('./imports').ImportedTool[]
  failure?: ToolHealth
}

export type ToolProposalResponse =
  | { decision: 'not-now' }
  | { decision: 'add'; keys?: Record<string, string> }
  | { decision: 'form-added'; toolId: string }
  | { decision: 'import'; selection: string[] }
  | { decision: 'built-in' }
