// =============================================================================
// The Workspace Chooser's data (Remote Works Like Local REQ-021 to REQ-026,
// Spec §7.5, §7.6): this computer's history of workspaces, its last three
// sessions, each server's list as last fetched, and the "open workspaces"
// request. Shared by main (the stores, the request) and the renderer (the list).
// =============================================================================

import type { RuntimeConnection } from './types'

export type ServerRuntimeConnection = Extract<RuntimeConnection, { kind: 'server' }>

/** A canvas of a workspace: its panel id where known (this computer's own
 *  workspaces), and its name. */
export interface HistoryCanvas { id?: string; name: string }

/** One workspace used before on this computer (REQ-024): a folder here, or a
 *  folder on a server. */
export interface HistoryEntry {
  /** The workspace's root: a folder of this computer, or a server workspace's locator. */
  rootPath: string
  name: string
  /** Its canvases, in the workspace's order (only shown with more than one). */
  canvases: HistoryCanvas[]
  /** The canvas that was showing when it was last open: an id, or a name for a
   *  server workspace's canvas known only by name. */
  lastCanvas?: string
  /** When it was last opened here (ms since the epoch). */
  lastOpened: number
  /** A workspace on a server: how it is reached. */
  connection?: ServerRuntimeConnection
}

/** A window of a saved session (REQ-025): its workspaces by root, in order. */
export interface SessionWindow {
  front?: string
  workspaces: string[]
  /** The root of the workspace it was showing. */
  selected?: string
  bounds?: { x: number; y: number; width: number; height: number }
}

export interface SavedSession {
  /** When it was saved (ms since the epoch). */
  savedAt: number
  windows: SessionWindow[]
}

/** A server's own workspace, as its list gives it (REQ-008). */
export interface ServerListEntry { folder: string; name: string; canvases: string[]; lastOpened: number }

/** A server this computer has added, with its list as last fetched (REQ-024 AC6). */
export interface ChooserServer {
  /** The server record's id. */
  id: string
  /** Named as typed (B.4 rule 2): the first address, with its port when not 22. */
  label: string
  /** Its list; `known` is the root of the same workspace in the history, when it is there. */
  workspaces: Array<ServerListEntry & { known?: string }>
}

/** Everything the chooser lists, read once when it opens (INV-10: nothing is checked). */
/** After the servers' lists were asked for: how many servers still have none, and how long an
 *  open chooser waits before asking those again. */
export interface ChooserRefreshResult {
  unloaded: number
  retryMs: number
}

export interface ChooserData {
  /** `server`: a server workspace's server, named as typed. */
  history: Array<HistoryEntry & { server?: string }>
  /** Newest first, at most three. */
  sessions: SavedSession[]
  servers: ChooserServer[]
  /** The workspaces open now in any window, by root, with the window that has them. */
  open: OpenWorkspace[]
}

/** A workspace open now. One on a server carries its server, named as typed (its
 *  address when no server here matches), and, when one does, that server's record and
 *  the workspace's folder on it, so the chooser lists it once, as the server's. */
export interface OpenWorkspace {
  viewCount?: number
  rootPath: string
  thisWindow: boolean
  server?: string
  serverId?: string
  folder?: string
}

/** A row to open: a workspace of the history, or one of a server's list. */
export type OpenEntry =
  | { kind: 'history'; rootPath: string; canvas?: string }
  | { kind: 'server'; serverId: string; folder: string; name: string; canvas?: string }

/** Where the choice opens (REQ-026): at launch the session's own windows. */
export type OpenTarget = 'launch' | 'new-window'

/** What a window opens (main → the window's renderer). */
export interface PlannedWorkspace {
  rootPath: string
  name: string
  /** A workspace on a server known here: how it is reached. */
  connection?: ServerRuntimeConnection
  /** The canvas to show: an id, or a name. */
  canvas?: string
}

export interface WindowPlan {
  siblings?: SessionWindow[]
  front?: string
  workspaces: PlannedWorkspace[]
  /** Index into `workspaces` of the one to show. */
  selected: number
}

/** The answer to an "open workspaces" request, for the window that asked. */
export interface OpenWorkspacesResult {
  /** What the asking window opens itself (null: nothing here). */
  plan: WindowPlan | null
  /** How many new windows the choice opened. */
  newWindows: number
  /** Workspaces that couldn't be opened, each said once (REQ-032). */
  failures: OpenFailure[]
}

/** Why a chosen workspace couldn't be opened (REQ-032): its folder here is gone;
 *  its folder on the server is gone; its server couldn't be reached (with the
 *  connection's own message when it gave one); its server isn't known here. */
export interface OpenFailure {
  rootPath: string
  name: string
  reason: 'folder-missing' | 'server-folder-missing' | 'server-unreachable' | 'server-unknown'
    /** The server refused this computer's key, or its identity changed: the chooser shows
     *  Sign in again (S2) or A3, then opens it again (REQ-030 AC1, AC3). */
    | 'sign-in-refused' | 'identity-changed'
  /** The server's record (for Sign in again). */
  recordId?: string
  /** The folder as the person knows it: a path here, or the path on the server. */
  path?: string
  /** The server, named as typed. */
  server?: string
  /** The connection's own message (a resource, `{ key, params }`), when it gave one. */
  messageRef?: { key: string; params?: Record<string, unknown> }
  /** What Remove from list takes away (none for an unreachable server: the entry is fine). */
  remove?: { kind: 'history'; rootPath: string } | { kind: 'server'; serverId: string; folder: string }
}

// -----------------------------------------------------------------------------
// The New workspace step and the folder browser (REQ-027, REQ-028, REQ-036).
// -----------------------------------------------------------------------------

/** A folder as the folder browser lists it (REQ-009 AC2). */
export interface BrowsedFolder {
  name: string
  /** Absolute, as the computer that has it names it. */
  path: string
  /** It holds a workspace (its `.cooperate` folder with a saved workspace). */
  hasWorkspace: boolean
}

/** Why a folder ask was refused: the server's own reasons (REQ-009), or that the
 *  server couldn't be reached, or is older and can't be asked (INV-05). */
export type FolderAskRefusal = 'unreachable' | 'older' | 'cant-open' | 'not-found' | 'exists' | 'bad-name' | 'cant-write'
  /** The server refused this computer's key, or its identity changed (REQ-028 AC2, REQ-030). */
  | 'sign-in-refused' | 'identity-changed'

/** One ask of a server's folders before joining. */
export type ServerFolderAsk =
  | { op: 'home' }
  | { op: 'list'; folder: string }
  | { op: 'check'; folder: string }
  | { op: 'make-folder'; parent: string; name: string }
  | { op: 'make-workspace'; folder: string }

export type ServerFolderAnswer =
  | { ok: true; home?: string; folders?: BrowsedFolder[]; hasWorkspace?: boolean; workspaceName?: string; path?: string; made?: boolean }
  | { ok: false; reason: FolderAskRefusal }

/** The most workspaces open at once (REQ-022 AC6, Matt 2026-12-14). */
export const MAX_OPEN_WORKSPACES = 10
/** How many sessions are kept (REQ-025 AC1). */
export const MAX_SESSIONS = 3

/** How a main window starts (REQ-020, REQ-021), decided in main. The first window
 *  made with none open (`restoreAll`) starts at the chooser, or in a test copy in
 *  its folder; while this copy still holds workspaces with no window (it kept
 *  running), they come back as before. A window made for a plan opens that. */
export function windowStart(state: { restoreAll: boolean; hasPlan: boolean; launch: 'chooser' | 'folder'; workspacesHeld: number }): 'chooser' | 'folder' | undefined {
  if (!state.restoreAll || state.hasPlan) return undefined
  if (state.launch === 'folder') return 'folder'
  return state.workspacesHeld === 0 ? 'chooser' : undefined
}

export type ViewEvent =
  | { kind: 'siblings'; panels: string[]; shared: boolean }
  | { kind: 'editor'; panel: string; content?: string; saved?: boolean }

export type ViewRequest =
  | Extract<ViewEvent, { kind: 'editor' }>
  | { kind: 'focus'; panel: string }
  | { kind: 'visible'; panels: string[] }
  | { kind: 'siblings' | 'close' }
  | { kind: 'restoreFolderless'; workspaceId: string }
  | { kind: 'new'; bounds?: SessionWindow['bounds']; snapshot: import('./types').SessionSnapshot }

export interface ViewClose {
  token: number
  workspaceId: string
  step: 'save' | 'check' | 'view' | 'remove' | 'leave' | 'picker'
}
