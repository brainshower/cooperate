// =============================================================================
// Extension data — shared shapes (Extensions Requirements §7.1, §7.2, §7.5).
//
// An item is one folder an extension owns in a workspace; a record is one
// markdown file in it. Main owns the files; the renderer, the panel bridge and
// the CLI see only these shapes.
// =============================================================================

import type { AccessEntry, ExtensionDeclaration, ItemAction } from './extensionDeclaration'
import { PROJECT_DIR } from './brandFolders'
import type { AppKey } from './i18n'

export const ITEM_ID_PATTERN = /^itm_[0-9a-f]{6}$/
export const BACKUP_ID_PATTERN = /^bk_[0-9a-f]{6}$/
/** Workspace-relative home of extension items and the item registry. */
export const EXTENSION_DATA_DIR = `${PROJECT_DIR}/extensions`
export const ITEM_REGISTRY_FILE = 'registry.json'

export const RECORD_BODY_LIMIT_BYTES = 1024 * 1024
export const ATTACHMENT_LIMIT_BYTES = 25 * 1024 * 1024
export const BACKUPS_KEPT = 5
export const UPGRADE_STEP_TIMEOUT_MS = 30_000
export const PANEL_READY_TIMEOUT_MS = 15_000

export type ExtensionPanelReloadRequest =
  /** Every open panel of the extension in the window; with `panelIds`, those only. `follow`: the
   *  program behind them restarted or was given up on (GAP-057), so the reload asks for no restart. */
  | { extensionId: string; requestId?: undefined; panelIds?: string[]; follow?: boolean }
  | { extensionId: string; requestId: string; panelIds: string[]; preserveFocus?: boolean; follow?: boolean }

export type ExtensionPanelReloadReply = { requestId: string; panelId: string } & (
  | { status: 'accepted' | 'address' | 'navigating' | 'ready' | 'deferred' | 'held' }
  | { status: 'failed'; error: string }
)

/** Who made a change (§7.1). */
export type By =
  | { kind: 'user'; through?: string }
  | { kind: 'agent'; id: string; name: string }
  | { kind: 'cate'; reason: 'upgrade' | 'revert' }
  | { kind: 'file' }

export type ReadOnlyReason = 'archived' | 'upgrade-failed' | 'newer-version'
export type ChangeAction = 'new' | 'set' | 'add' | 'edit' | 'remove' | 'attach' | 'detach' | 'archive' | 'restore' | 'upgrade' | 'revert'
export interface LoggedChange { action: ChangeAction; record?: string; kind?: string; fields?: string[] }
/** One line of an item's `.history/YYYY-MM-DD.jsonl`. */
export interface HistoryEntry { at: string; by: By; changes: LoggedChange[] }
/** What an open panel receives for each applied change set (REQ-032). */
export interface DataChangeSet { item: string; changes: LoggedChange[]; by: By }

export interface UpgradeFailure { version: number; fromFormat: number; toFormat: number; error: string; at: string; noticeShownAt: string | null }
/** One entry of `.cooperate/extensions/registry.json`, keyed by item id. */
export interface ItemRegistryEntry {
  extension: string
  kind: string
  /** Workspace-relative folder. */
  path: string
  savedIn: 'workspace' | 'folder'
  archivedAt: string | null
  updatedAt: string
  missing?: boolean
  upgradeFailed?: UpgradeFailure
  /** The time of the newest change a controlling agent has been shown: it read the item's history, or
   *  the user released their changes to it (REQ-055). */
  agentLooked?: string
  /** The latest user change covered by a dismissed Release reminder. */
  dismissedThrough?: string
}
export type ItemRegistry = Record<string, ItemRegistryEntry>

export interface ItemSourceBinding {
  entryId: string
  path: string
  access: 'read' | 'read-write'
  /** The sheet this item's source uses when the user switched to a look-alike one; otherwise the
   *  contract's own (REQ-031.9). */
  sheet?: string
  /** The workbook's sheets when it was connected: a sheet not among them was added since. */
  sheets?: string[]
  /** Each look-alike sheet offered since, in the order offered, and the user's answer: asked once. */
  lookAlike?: LookAlikeOffer[]
}
/** A source message: an i18n key and its values, so whoever shows it words it (a window in its
 *  language, the agent, the CLI and extension code in English: `sourceText`). Lists go to i18next's
 *  list formatting; a value may be a message itself, such as a check's reason inside "Couldn't
 *  switch". */
export interface SourceMessage { key: AppKey; params?: Record<string, string | number | readonly string[] | SourceMessage> }
const isSourceMessage = (value: unknown): value is SourceMessage =>
  !!value && typeof value === 'object' && !Array.isArray(value) && typeof (value as SourceMessage).key === 'string'
/** A message's words by `translate` (a window's `t`, or English), its messages inside it first. */
export function messageWords(message: SourceMessage, translate: (key: AppKey, params: Record<string, unknown>) => string): string {
  return translate(message.key, Object.fromEntries(Object.entries(message.params ?? {}).map(([name, value]) => [name, isSourceMessage(value) ? messageWords(value, translate) : value])))
}
/** A sheet added to a connected workbook with the same headings, in the same order, as the sheet a
 *  source uses (REQ-031.9). `offered` waits for the user's answer; `failed`, a Switch whose tests
 *  failed, waits for Dismiss (`keepSheet`) or another Switch, and keeps the check's reason. */
export interface LookAlikeOffer { sheet: string; answer: 'offered' | 'failed' | 'switched' | 'kept'; failure?: SourceMessage }

export interface McpSelection {
  serverId: string
  /** null explicitly selects the whole server. */
  dataset: string | null
  access: 'read' | 'read-write'
}
/** A server question's answer: the choice, with the names the user saw so the answer reads back by name (REQ-007 c5). */
export interface McpAnswer extends McpSelection { serverName?: string; dataName?: string }
export interface McpSourceBinding extends McpSelection {
  serverName: string
  dataName: string
}
export function isMcpBinding(raw: unknown): raw is McpSourceBinding {
  if (!raw || typeof raw !== 'object') return false
  const binding = raw as Partial<McpSourceBinding>
  return typeof binding.serverId === 'string' && !!binding.serverId && typeof binding.serverName === 'string'
    && typeof binding.dataName === 'string' && (typeof binding.dataset === 'string' || binding.dataset === null)
    && (binding.access === 'read' || binding.access === 'read-write')
}
export interface McpServerChoice {
  id: string
  name: string
  datasets: Array<{ id: string; name: string }>
  /** `changesData`: a `read` tool the server marks as changing data, refused on a read-only source. */
  settings: Array<{ tool: string; group: string; setting: 'on' | 'ask' | 'off'; write?: boolean; changesData?: boolean }>
}

/** `item.yaml`. */
/** A change the app stopped part way through that, when the workspace opened, left sources the
 *  user had changed since as they are (REQ-027). Kept with the item until the user dismisses it. */
export interface InterruptedChangeNotice {
  change: string
  /** The names of the files left as they are. */
  files: string[]
  /** Something else the change had written was put back. */
  putBack: boolean
}

export interface ItemFile {
  /** Changes stopped part way through whose band the user hasn't dismissed yet. */
  interruptedChanges?: InterruptedChangeNotice[]
  /** Document sources whose attachment stand-in is settled: connected from it, or by the user. */
  standInsSettled?: string[]
  sources?: Record<string, ItemSourceBinding>
  mcpSources?: Record<string, McpSourceBinding>
  id: string
  extension: string
  kind: string
  name: string
  description: string
  settings: Record<string, unknown>
  formatVersion: number
  created: string
  archivedAt: string | null
  /** Actor ids of the agents that may change it. */
  controllers: string[]
}

/** An installed extension (`userData/extensions/installed.json`, §7.1). */
export interface InstalledExtension {
  id: string
  /** Absolute source folder, e.g. ~/.cooperate/apps/sticky-board. Empty for a legacy catalog extension. */
  source: string
  origin: 'agent' | 'legacy'
  state: 'checking' | 'ready'
  version: number
  fingerprint: string
  /** The last installed declaration; kept after Remove. */
  declaration: ExtensionDeclaration
  /** Actor id of the chat of the last approval. */
  approvedInChat: string | null
  /** The chat that installed it first. */
  buildChat: string | null
  /** Where the building chat lives, so "Ask the agent to fix" can find it. */
  buildWorkspace?: string | null
  user: { name?: string; icon?: string; whenToUse?: string }
  installedAt: string
  replacedAt: string | null
  removedAt: string | null
  updatePendingVersion?: number
  updateError?: string
  /** Numbered versions and their fingerprints. Older records predate installation timestamps and notes. */
  history: Array<{ version: number; fingerprint: string; installedAt?: string; notes?: string[] }>
}

/** What the renderer knows about one installed (or removed) extension. */
export interface ExtensionView {
  id: string
  name: string
  icon: string | null
  version: number
  state: 'checking' | 'ready'
  updatePendingVersion?: number
  updateError?: string
  origin: 'agent' | 'legacy'
  removed: boolean
  whenToUse: string
  howTo: string | null
  serverBacked: boolean
  access: AccessEntry[]
  buildChat: string | null
  buildWorkspace: string | null
  /** What the installed version itself declares: "the extension's own wording" (REQ-050.4). `name`,
   *  `icon` and `whenToUse` above are the user's where they edited them. */
  declared: { name: string; icon: string | null; whenToUse: string }
  itemKinds: Array<{ kind: string; label: string; plural: string; actions: ItemAction[]; single: boolean; records: string[] }>
  recordKinds: Array<{ kind: string; label: string; plural: string }>
}

/** What a joining screen learns of one of a joined server's extensions (Always-On Server REQ-030):
 *  what the frame and menus show, nothing of who built it. */
export interface ServedExtensionView {
  id: string
  name: string
  icon: string | null
  version: number
  state: 'checking' | 'ready'
  removed: boolean
  whenToUse: string
  serverBacked: boolean
  itemKinds: ExtensionView['itemKinds']
  recordKinds: ExtensionView['recordKinds']
  /** Built by the agent (its page says when it is ready) or from before. */
  origin: ExtensionView['origin']
  /** The first panel its manifest declares: the one its items open in. */
  panel?: string
  /** The `cate.*` scopes its manifest declares (the frame reads `files.drop`). */
  cateApi?: string[]
  /** An update's checked reload, as the server's install card reads it (Always-On Server Fixes REQ-003 AC5). */
  updatePendingVersion?: number
  updateError?: string
  /** The extension's own "how to use it", shown on a ready card. */
  howTo?: string | null
}

/** A server's install or replace request as a joined screen's card reads it (Always-On Server
 *  Fixes REQ-003, Spec §7.2): what the card shows, never where its code came from or who asked. */
export type ServedApproval = Omit<StoredApproval, 'source' | 'fingerprint' | 'chat' | 'actorId' | 'workspaceId' | 'interruptId'>

/** Where a workspace's extensions come from (REQ-030, Build Spec C-19): this computer's list
 *  (`local`: a local workspace, a back end of its own, an older server); its joined server's,
 *  not reachable now (`unreachable`: nothing is shown in their place); or the server's list, with
 *  its install requests for the workspace when it serves them (`serve.extensionApprovals`). */
export type ServedExtensions =
  | { kind: 'local' }
  | { kind: 'unreachable' }
  | { kind: 'served'; views: ServedExtensionView[]; approvals?: ServedApproval[] }

/** What the panel frame knows about the item it shows. */
export interface SourceIssue { code: 'contract' | 'read-only-file' | 'open-elsewhere' | 'downloading' | 'download-failed'; message: string }
export interface ItemSourceRow {
  /** The item's own attachment stands in for this document until the user locates the original. */
  standIn?: boolean
  serverProblem?: { message: string; signIn?: boolean; reselect?: boolean }
  server?: McpSourceBinding
  contract?: string
  issue?: SourceIssue
  outsideChange?: boolean
  /** A sheet added to the workbook that looks like the one this source uses, offered once the user
   *  refreshed and until they answer (REQ-031.9): Switch (`switchToLookAlikeSheet`), Keep
   *  (`keepSheet`, also the failure notice's Dismiss). `current` is the sheet in use; `sheets`, every
   *  look-alike sheet in the workbook, `current` included, in workbook order; `failure`, the check's
   *  reason when a Switch to `sheet` failed. */
  lookAlike?: { sheet: string; current: string; sheets: string[]; failure?: SourceMessage }
  id: string
  title: string
  meaning: string
  kind: 'file' | 'folder' | 'mcp' | 'own'
  path: string | null
  access: 'read' | 'read-write'
  canWrite: boolean
  formats: string[]
  state: 'connected' | 'missing' | 'unconnected'
  suggestion?: { path: string; reason: string }
  unavailableActions: string[]
}

export interface ExtensionItemView {
  sourceRows?: ItemSourceRow[]
  id: string
  name: string
  kind: string
  extension: string
  savedIn: 'workspace' | 'folder'
  /** Workspace-relative folder. */
  path: string
  archived: boolean
  missing: boolean
  /** When it last changed (the registry's `updatedAt`, REQ-033.5): what Open… orders by. */
  updatedAt?: string
  /** The reason of the band to show (REQ-018.9), or null. */
  readOnly: ReadOnlyReason | null
  /** Unfinished changes that left files as the user changed them since, until dismissed. */
  interruptedChanges?: InterruptedChangeNotice[]
  /** What the user changed since the agent that controls it last looked (REQ-055); absent when
   *  nothing, when no agent controls it, and in lists of items. */
  pending?: ItemPendingChanges
  pendingCursor?: string
}

/** How many records of one kind. */
export interface KindCount { kind: string; count: number }
/** The user's changes to an item that its controlling agent hasn't seen, as the pending strip words
 *  them (REQ-055.1). Each record counts once: one added and then changed was added, one added and
 *  then removed isn't there at all. Kinds are in the order the extension declares them. */
export interface ItemPendingChanges {
  added: KindCount[]
  changed: KindCount[]
  removed: KindCount[]
  /** The item itself was changed (renamed, a setting). */
  item: boolean
  /** The one change was one record put somewhere else: one choice or link field of it was set.
   *  `record` is the record's label, `to` the value it has now. */
  moved?: { record: string; to: string }
  /** The other extension every one of these changes was made through, when there is one. */
  through?: string
}

/** What Release → Send answers. */
export type ItemReleaseResult = { ok: true } | { ok: false; code: 'no-changes' | 'no-agent' | 'no-chat' | 'delivery-failed'; message: string }

/** `cate.panel.context()` (REQ-021.4). */
export interface ExtensionPanelContext {
  item: { id: string; name: string; kind: string } | null
  record: string | null
  readOnly: ReadOnlyReason | null
}

/** What the Delete… dialog says (REQ-017). */
export interface ItemDeleteInfo {
  name: string
  kindLabel: string
  /** Record kinds with a non-zero count, in declared order. */
  counts: Array<{ count: number; label: string; plural: string }>
  savedIn: 'workspace' | 'folder'
  /** For an item in a folder inside a git repository: the workspace-relative folder. */
  gitFolder: string | null
  /** For an item kept in a folder: the workspace-relative folder, in a git repository or not. */
  folder?: string | null
  /** Other items whose records point at this one. */
  pointing: Array<{ count: number; recordLabel: string; recordPlural: string; itemName: string }>
}

// -----------------------------------------------------------------------------
// Refusals (§7.5)
// -----------------------------------------------------------------------------

export const DATA_REFUSAL_CODES = ['bad-args', 'no-such-extension', 'no-such-item', 'no-such-record', 'no-such-kind', 'ambiguous-item',
  'not-in-control', 'already-in-control', 'action-not-allowed', 'field-invalid', 'field-required', 'field-not-changeable', 'unknown-field',
  'link-target-missing', 'read-only', 'not-declared', 'human-only', 'no-actor', 'disabled', 'paused',
  'invalid-extension', 'not-local', 'older-version', 'no-such-backup', 'write-failed', 'host-unavailable'] as const
export type DataRefusalCode = (typeof DATA_REFUSAL_CODES)[number]
export interface DataRefusal { ok: false; code: DataRefusalCode; message: string; [detail: string]: unknown }

export function refusal(code: DataRefusalCode, message: string, details: Record<string, unknown> = {}): DataRefusal {
  return { ok: false, code, ...details, message }
}
export function isRefusal(value: unknown): value is DataRefusal {
  return !!value && typeof value === 'object' && (value as { ok?: unknown }).ok === false && typeof (value as { code?: unknown }).code === 'string'
}

// -----------------------------------------------------------------------------
// extension add (REQ-007, REQ-011)
// -----------------------------------------------------------------------------

/** What the install card is rebuilt from: the persisted `extension_add` result, with what the card
 *  asked for beside the command reference's keys (`extensionAddReply`). */
export interface SkillTrialSample {skill:string;request:string;sample:string;calls:Array<{action:string;input:Record<string,unknown>}>}

export interface ExtensionAddResult {
  schemaChanges?: string[]
  skillSample?: SkillTrialSample
  status: 'pending' | 'installed' | 'unchanged'
  extension: { id: string; name: string; icon: string | null }
  /** The version in place before this call, or null for a first install. */
  installedVersion: number | null
  /** The version this call installs (or asks to install). */
  newVersion: number
  /** What the extension can access, for the card, with what this version adds. */
  accessEntries: Array<AccessEntry & { added?: true }>
  /** English sentences of what this version adds, for the agent. */
  moreAccess: string[]
  requestId?: string
  /** A pending request from a caller with no chat (a terminal agent): the user answers it under Needs input, not on a card. */
  needsInput?: true
}

/** What `extension add` answers a caller: exactly the command reference's keys (§7.2). What only
 *  the install card and the CLI's line for a person use (the icon, the access list as the card
 *  draws it, whether the request is under Needs input) is not part of that shape: it comes under
 *  `labels`, and only when the request asks with `withLabels`, as the data commands do theirs. */
export function extensionAddReply(result: ExtensionAddResult, withLabels: boolean): Record<string, unknown> {
  return {
    status: result.status, extension: { id: result.extension.id, name: result.extension.name },
    installedVersion: result.installedVersion, newVersion: result.newVersion, moreAccess: result.moreAccess,
    ...(result.requestId ? { requestId: result.requestId } : {}),
    ...(result.skillSample ? {skillSample:result.skillSample} : {}),
    ...(result.schemaChanges?.length ? {schemaChanges:result.schemaChanges} : {}),
    ...(withLabels ? { labels: { extension: result.extension, accessEntries: result.accessEntries, ...(result.needsInput ? { needsInput: true } : {}) } } : {}),
  }
}

/** A pending install or replace approval. */
export interface ExtensionApproval {
  skillSample?: SkillTrialSample
  requestId: string
  kind: 'install' | 'replace'
  extensionId: string
  name: string
  icon: string | null
  source: string
  fingerprint: string
  installedVersion: number | null
  newVersion: number
  accessEntries: Array<AccessEntry & { added?: true }>
  /** Actor id of the calling chat, or null for a terminal caller. */
  chat: string | null
  actorId: string | null
  workspaceId: string
  /** The Needs input row of a terminal caller's request. */
  interruptId?: string
  createdAt: string
}

export type ApprovalState = 'pending' | 'approved' | 'declined' | 'superseded'
/** A request as kept: also after it was answered, so its card can say how it ended. */
export interface StoredApproval extends ExtensionApproval {
  state: ApprovalState
  resolvedAt: string | null
  changeNotes?: { lines: string[]; dependencies?: string }
}

/** What Settings → Extensions → Edit saves (REQ-050). A field left out stays as it is; a value equal to
 *  what the installed version declares (or a blank icon or wording) goes back to following the extension. */
export interface ExtensionEdit { name?: string; icon?: string | null; whenToUse?: string }
export type ExtensionEditResult = { ok: true; extension: ExtensionView } | DataRefusal

/** `EXTENSIONS_CHANGED` payload: what happened to which extension. */
export interface ExtensionChange { id: string; kind: 'installed' | 'replaced' | 'ready' | 'removed' | 'approval' | 'edited' }
/** `EXTENSION_ITEMS_CHANGED` payload. */
export interface SourceFixNotice {
  workspaceId: string; itemId: string; panelId: string; sourceId: string; contract: string
  row: {id: string; problem: string; error?: string}
}
export interface SourceUndoNotice { workspaceId: string; itemId: string; panelId: string; summary: string; change: string }
export interface ExtensionItemsChanged { workspaceId: string; itemId: string; kind: 'changed' | 'deleted' | 'upgrade-failed' | 'pending' }

/** A failed upgrade the user has not been told about yet (REQ-035.1). */
export interface UpgradeFailureNotice {
  workspaceId: string
  itemId: string
  itemName: string
  extensionId: string
  extensionName: string
  /** The item's kind, in the extension's words. */
  kindLabel: string
  /** "notes and groups". */
  recordPlural: string
  version: number
  fromFormat: number
  toFormat: number
  error: string
}

/** Main asks a window to open or reveal an item's panel (REQ-014). */
export interface ExtensionOpenRequest {
  requestId: string
  workspaceId: string
  extensionId: string
  extensionPanelId: string
  itemId: string
  itemName: string
  recordId: string | null
  /** The caller's panel (a chat, a terminal, an extension panel) to open beside. */
  originPanelId?: string
  placementGroupId?: string
  /** The agent that asked, to find its chat when no panel is named. */
  actorId?: string
  /** True for an explicit show request, including a user click or an agent's show call. */
  focus: boolean
  fit?: boolean
  /** The agent or the CLI asked: the window draws it as the agent's work, which goes into the
   *  shared layout while a joined screen is in control. Absent: a person's open. */
  byAgent?: boolean
}
export type ExtensionFitResult =
  | { status: 'fitted' | 'already-fits'; capped: boolean }
  | { status: 'unavailable'; reason: 'not-opened' | 'not-on-canvas' | 'locked' | 'maximized' | 'shared-window' | 'measurement-unavailable' }

export interface ExtensionOpenReply { requestId: string; panelId: string | null; alreadyOpen: boolean; focused?: boolean; fit?: ExtensionFitResult; error?: string }

/** The user's own item actions (REQ-016, REQ-017), from the panel frame. */
export type ExtensionItemAction =
  | { action: 'serverQuestionChoices'; workspaceId: string; question: import('./types').SourceServerQuestion }
  | { action: 'mcpChoices'; workspaceId: string; itemId: string; sourceId: string }
  | { action: 'connectMcpSource'; workspaceId: string; itemId: string; sourceId: string; selection: McpSelection }
  | { action: 'connectSource' | 'acceptSourceSuggestion'; workspaceId: string; itemId: string; sourceId: string; path: string; access: 'read' | 'read-write'; create?: boolean }
  | { action:'undoSourceChange'; workspaceId:string; itemId:string; change:string }
  /** The user dismissed the band about changes stopped part way through: it doesn't come back. */
  | { action: 'dismissInterruptedChanges'; workspaceId: string; itemId: string }
  | { action: 'refreshSources'; workspaceId: string; itemId: string; panelId?: string }
  | { action: 'disconnectSource'; workspaceId: string; itemId: string; sourceId: string }
  /** The answer to a look-alike sheet offered on a source row (REQ-031.9). Switch runs the
   *  extension's tests on that sheet first and changes nothing when they fail; Keep stays. Either
   *  is final for that sheet. Answers `{ ok: true }` or `{ ok: false, code, message, reason? }`, where
   *  `reason` is the failed check's `SourceMessage`. */
  | { action: 'switchToLookAlikeSheet' | 'keepSheet'; workspaceId: string; itemId: string; sourceId: string; sheet: string }
  | { action: 'rename'; workspaceId: string; itemId: string; name: string }
  | { action: 'archive' | 'restore' | 'delete' | 'deleteInfo'; workspaceId: string; itemId: string }
  /** Shows the folder picker; null when the user cancels. In a remote workspace there is none: a refusal with `reason: 'remote-workspace'`. */
  | { action: 'pickFolder'; workspaceId: string; itemId: string }
  | { action: 'keep'; workspaceId: string; itemId: string; destination: string }
  /** The one item of a single kind, created if need be (Show me, and a menu's Open). `kind` names it
   *  when the extension has other kinds too. */
  | { action: 'single'; workspaceId: string; extensionId: string; kind?: string }
  /** New <kind>… → Create: the user makes an item. Nothing opens; the window that asked opens it where
   *  its menu was used. Answers the new item's view, or a refusal. */
  | { action: 'new'; workspaceId: string; extensionId: string; kind: string; name: string }
  /** The user is about to open an item at a record (a search result): the item, the record and the
   *  panel that shows it (`ExtensionOpenTarget`), or a refusal when the item or the record is gone. */
  | { action: 'openTarget'; workspaceId: string; itemId: string; recordId?: string }
  /** The user opened or revealed a panel at a record: its page hears the `record` event and its
   *  context names the record, whether the panel was just opened or already open (REQ-014.3). */
  | { action: 'landOn'; workspaceId: string; itemId: string; panelId: string; recordId: string }
  /** A user asks to show a specific record again, including in another window. */
  | { action: 'showRecord'; workspaceId: string; itemId: string; recordId: string; originPanelId?: string }
  /** The pending strip's Send: the user's changes go to the agent that controls the item, with the
   *  note. Answers an `ItemReleaseResult`. */
  | { action: 'release'; workspaceId: string; itemId: string; note?: string }
  | { action: 'dismissPendingChanges'; workspaceId: string; itemId: string; cursor: string }

/** What `openTarget` answers. `extensionPanelId` is the panel the extension declares for its items;
 *  a removed extension still has one (its panel shows the removed state). */
/** `record` is null when the item itself is the target (a search result for the item's own name). */
export interface ExtensionOpenTarget { item: { id: string; name: string; kind: string; extension: string }; record: string | null; extensionPanelId: string }

/** How the install card stands for one `extension_add` call (REQ-011). */
export type InstallCardState = 'install' | 'replace' | 'ready' | 'checking' | 'not-installed' | 'not-replaced' | 'removed'

/** One captured line of an extension's panels or server (REQ-027). */
export interface ExtensionLogEntry {
  at: string
  source: { kind: 'panel'; panelId: string } | { kind: 'server' }
  level: 'warning' | 'error' | 'load' | 'crash' | 'unresponsive' | 'output' | 'exit'
  message: string
  file?: string
  line?: number
}

export type ExtensionTransferRequest =
  | { action: 'export'; id: string }
  | { action: 'pick' }
  | { action: 'finish'; token: string; approve: boolean }

export interface ExtensionImportReview {
  kind: 'review'
  token: string
  id: string
  name: string
  sourceVersion: number
  version: number
  installedVersion?: number
  access: AccessEntry[]
  added: AccessEntry[]
}
export type ExtensionTransferResult =
  | ExtensionImportReview
  | { kind: 'cancelled' | 'exported' | 'unchanged' }
  | { kind: 'installed'; id: string }
  | { kind: 'error'; message: string }
