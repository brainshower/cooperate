// =============================================================================
// Extension data in one workspace: what this layer is given (the extensions it
// knows, who is calling) and what it offers (Extensions Requirements §6.5–§6.7).
// Pure Node: nothing here touches Electron, windows or IPC.
// =============================================================================

import { MessageError } from '../../shared/i18n/messageError'
import type { ExtensionDeclaration } from '../../shared/extensionDeclaration'
import type { ItemSourceRow, ItemFile, ItemSourceBinding, DataChangeSet, DataRefusal, DataRefusalCode, ExtensionItemView, ItemDeleteInfo, ItemReleaseResult, UpgradeFailure } from '../../shared/extensionData'
import { refusal } from '../../shared/extensionData'
import type { ItemFs } from './itemFs'

export interface KnownExtension {
  id: string
  name: string
  version: number
  /** False after Remove: the declaration is kept (REQ-029.6, REQ-049.3). */
  installed: boolean
  serverBacked: boolean
  declaration: ExtensionDeclaration
  /** When to use it, in the user's wording when they edited it (REQ-050); the declaration's otherwise. */
  whenToUse?: string
  /** '' when there is none. */
  installedCodeFolder?(): Promise<string>
  readSourceContract?(relative: string): Promise<string | null>
  /** The text of the declared upgrade module. */
  readUpgradeSource(): Promise<string | null>
}

export interface ExtensionCatalogue {
  get(id: string): KnownExtension | undefined
  /** By id or name, as the caller may see it (an extension still being checked is hidden from other callers). */
  find(reference: string, viewer: DataCaller): KnownExtension | undefined
  list(viewer: DataCaller): KnownExtension[]
}

export type DataCaller =
  | { kind: 'agent'; id: string; name: string; selectedItem?: (id: string) => boolean }
  /** CoOperate's own frame UI (Rename…, Archive, Restore, Keep in workspace…). */
  | { kind: 'user' }
  /** An extension's panel, acting as the user (REQ-021, REQ-047). */
  | { kind: 'panel'; extension: string }
  | { kind: 'cate'; reason: 'upgrade' | 'revert' }

export interface WorkspaceItemsOptions {
  mcpGrants?: ReturnType<typeof import('../externalTools/mcpSourceGrants').workspaceMcpGrants>
  mcpChoices?(source: import('../../shared/actionSchema').McpSourceDeclaration): Promise<import('../../shared/extensionData').McpServerChoice[]>
  exampleFailure?(extensionId: string, message: string): Promise<void>
  notifySourceData?(itemId: string): void
  /** Grants the item's own attachment as a source file, when it stands in for a document. */
  approveStandIn?(path: string): Promise<void>
  approvedSourcePaths?(): Promise<string[]>
  workspacePath: string
  fs: ItemFs
  extensions: ExtensionCatalogue
  /** False in a remote workspace (REQ-013: `data new` for a server-backed extension → not-local). */
  local?: boolean
  now?: () => Date
  logger?: Pick<Console, 'warn' | 'error'> & Partial<Pick<Console, 'info'>>
  /** Is a panel showing it. */
  isOpen?(itemId: string): boolean
  /** The workspace's boards, maps and artifacts, as this caller may see them (`data list`, REQ-037.3). */
  builtInItems?(caller: DataCaller): Promise<BuiltInItem[]>
  /** Opens the item beside the caller (data new); resolves once it is showing, or with false when it couldn't be shown. */
  openItem?(itemId: string, caller: DataCaller): Promise<boolean | void>
  /** Creates (or finds) the Needs input request for `data join`. */
  requestJoin?(item: { id: string; name: string; extension: string; kind: string }, agent: { id: string; name: string }, narrative: string): Promise<{ requestId: string; existing?: boolean }>
  /** The workspace's agents, for the pending strip (REQ-055). Without it no item has pending changes. */
  agents?: ItemAgents
  /** Whether the folder is inside a git repository (Delete… dialog). */
  inGitRepository?(folder: string): Promise<boolean>
  /** How often folders are looked over for items that appeared or went (default 2 s). */
  rescanMs?: number
  /** Every how many of those looks the whole workspace is walked for items kept in its ordinary
   *  folders. Default 2 (within 5 s); 15 where the host tells of what arrives (`ItemFs.watchArrivals`),
   *  which is then registered as it is told, and the walk is only a backstop. */
  wideScanEvery?: number
  /** How long opening waits for the first walk of the workspace's ordinary folders (default 1 s);
   *  a longer walk finishes in the background. */
  loadWalkWaitMs?: number
  /** The bound on one upgrade step (default 30 s). */
  upgradeStepTimeoutMs?: number
  /** How long a command waits for an item's running upgrade (default 30 s). */
  upgradeWaitMs?: number
}

/** Why control of an item can't be given: it is never rewritten while it is in this state (REQ-035.1, .5). */
export class ControlNotGiven extends MessageError {
  constructor(readonly reason: 'newer-version' | 'upgrade-failed', item: string) {
    super({ key: reason === 'newer-version' ? 'context:interrupts.errors.itemControlNewerVersion' : 'context:interrupts.errors.itemControlUpgradeFailed', params: { item } }, 'read-only')
  }
}

export interface ItemAgents {
  /** Whether a controller is still an agent of this workspace (its chat has not ended). */
  isActive(actorId: string): boolean
  /** Running chats attached to panels showing this item. */
  attachedControllers?(itemId: string): string[]
  /** Whether its chat is running, so a brief sent now is read. */
  isReachable(actorId: string): boolean | Promise<boolean>
  /** Hands it a brief: steers it while it works, prompts it otherwise. */
  wake(actorId: string, text: string): Promise<void>
}

export const BUILT_IN_ITEM_KINDS = ['board', 'map', 'artifact'] as const
/** A board, a map or an artifact in `data list`: listed beside extension items, worked on with its own tools. */
export interface BuiltInItem {
  id: string
  name: string
  kind: (typeof BUILT_IN_ITEM_KINDS)[number]
  savedIn: 'workspace' | 'folder'
  /** Workspace-relative folder; left out of one the caller may find but not read. */
  path?: string
  open: boolean
  archived: boolean
  inControl: boolean
  updated: string
  /** What it holds, for the list a person reads ("12 cards"). */
  holds?: string
}

export type OpenTarget = { item: { id: string; name: string; kind: string; extension: string }; record: string | null }
export type KeepRefusalReason = 'outside-workspace' | 'inside-cate' | 'workspace-root' | 'not-empty' | 'other-item'
/** `pending`: only what the pending strip shows changed (REQ-055). */
export interface ItemEvent { itemId: string; kind: 'changed' | 'deleted' | 'upgrade-failed' | 'pending' }
export interface UpgradeNotice { itemId: string; name: string; extension: string; failure: UpgradeFailure }

export interface WorkspaceItems {
  clearSourceNotice(itemId: string): void
  /** The user dismissed the band about changes stopped part way through (REQ-027): it doesn't come back. */
  dismissInterruptedChanges(itemId: string): Promise<void>
  sourceRows(itemId: string): Promise<ItemSourceRow[]>
  trackRecordWrite(path: string, fingerprint: string | null): void
  withItemLock<T>(itemId: string, work: () => Promise<T>): Promise<T>
  /** `upgrade: false` reads the item as it is on disk, never starting an upgrade first. */
  sourceContext(itemId: string, options?: { upgrade?: boolean }): Promise<{ folder: string; file: ItemFile; bindings: Record<string, ItemSourceBinding & { tested: boolean; lastAppFingerprint?: string }> }>
  observeSourceWrite(entryId: string): void
  reportMcpStatus(itemId: string, source: string, problem?: ItemSourceRow['serverProblem']): void
  mcpChoices(itemId: string, sourceId: string): Promise<import('../../shared/extensionData').McpServerChoice[]>
  connectMcpSource(itemId: string, sourceId: string, selection: import('../../shared/extensionData').McpSelection): Promise<void>
  /** `test: false` when more are to be connected: `testSources` follows the last. */
  connectSource(itemId: string, sourceId: string, path: string, access: 'read' | 'read-write', create?: boolean, test?: boolean): Promise<ItemSourceBinding>
  testSources(itemId: string): Promise<void>
  disconnectSource(itemId: string, sourceId: string): Promise<void>
  /** After the user's Refresh: offers a sheet added to a connected workbook that looks like the one a source uses (REQ-031.9). */
  offerLookAlikeSheets(itemId: string): Promise<void>
  /** The user's (or, agreed with the user, the agent's) Switch to an offered look-alike sheet: the extension's tests run on it
   *  first; when they fail, the item stays on its sheet and this throws a SourceError whose `details.reason` is the check's reason. */
  switchToLookAlikeSheet(itemId: string, sourceId: string, sheet: string): Promise<void>
  /** Keep using the sheet in use (also Dismiss after a failed Switch): that sheet isn't asked about again. */
  keepSheet(itemId: string, sourceId: string, sheet: string): Promise<void>
  /** A connected workbook source's sheets, read only (`data sheets <item> --source`): the engine's discovery on
   *  the sheet the item uses, that sheet, and the look-alike sheet offered and not yet answered. */
  sourceSheets(itemId: string, sourceId: string): Promise<Record<string, unknown>>
  /** A workbook the user chose, before there is a contract (`data sheets --file`): its sheets and which look alike (REQ-007.8). */
  fileSheets(path: string, headerRow?: number): Promise<Record<string, unknown>>
  /** Read or rebuild the registry, register folders found on disk, upgrade old items, start watching. */
  load(): Promise<void>
  close(): Promise<void>
  /** `cate.data.<command>`: the result object, or a refusal. Never throws for a refusal. */
  run(caller: DataCaller, command: string, args: unknown): Promise<unknown>
  /** What an extension's own tool returns (REQ-056.2): its description, its items here, and the data tools. Changes nothing. */
  /** For `extension open <extension|item>`: the item to open (creating a single kind's item if needed), or a refusal. */
  resolveOpenTarget(caller: DataCaller, target: string, record?: string): Promise<OpenTarget | DataRefusal>
  /** For the panel frame. */
  view(itemId: string): Promise<ExtensionItemView | null>
  /** Includes archived items. */
  listViews(extensionId?: string): Promise<ExtensionItemView[]>
  /** REQ-016.2. Refused with `bad-args` and a `reason` (KeepRefusalReason). */
  keepInWorkspace(itemId: string, destinationFolder: string): Promise<{ ok: true; path: string } | DataRefusal>
  deleteInfo(itemId: string): Promise<ItemDeleteInfo | null>
  deleteItem(itemId: string): Promise<{ ok: true } | DataRefusal>
  /** The pending strip's Send (REQ-055.2): a `review-released` brief to the agent that controls the item. */
  releaseChanges(itemId: string, note?: string): Promise<ItemReleaseResult>
  dismissPendingChanges(itemId: string, cursor: string): Promise<boolean>
  /** The user's Allow (REQ-041.3). */
  grantControl(itemId: string, actorId: string): Promise<void>
  hasControl(itemId: string, actorId: string): Promise<boolean>
  /** Upgrade every item of an extension now (a replace raised the format; also retries failed ones, REQ-035.4). */
  upgradeExtension(extensionId: string): Promise<void>
  /** Mark that the failed-upgrade notice for this item was shown (REQ-035.2/.6). */
  noteUpgradeNoticeShown(itemId: string): Promise<void>
  /** Failed upgrades whose notice hasn't been shown yet (for a window that opens later). */
  pendingUpgradeNotices(): Promise<UpgradeNotice[]>
  /** The file behind an attachment, when the caller may read that record (REQ-031.4). */
  attachmentPath(caller: DataCaller, item: string, record: string, name: string): Promise<{ ok: true; path: string; type: string } | DataRefusal>
  /** One call per applied change set (REQ-032). */
  subscribe(listener: (change: DataChangeSet) => void): () => void
  /** Registry and state changes: rename, archive, restore, keep, delete, missing, upgrade failed or cleared. */
  subscribeItems(listener: (event: ItemEvent) => void): () => void
}

/** A refusal on its way out of a command. `run` turns it into the result. */
export class Refused extends Error {
  constructor(readonly refusal: DataRefusal) {
    super(refusal.message)
    this.name = 'Refused'
  }
}

export function refuse(code: DataRefusalCode, message: string, details: Record<string, unknown> = {}): never {
  throw new Refused(refusal(code, message, details))
}
