export type { Lock } from './locks'
// =============================================================================
// Shared TypeScript types for CanvasIDE Electron app
// Ported from Swift source files to maintain exact parity.
// =============================================================================

import { DEFAULT_OPTIMIZATION_CAPTURE, type OptimizationCaptureSettings } from './optimizationCapture'
import type { Theme } from './theme'
import type { AppKey } from './i18n'
export type { Theme } from './theme'
import type { CodingAgentLaunch, CodingAgentRun, CodingAgentRunStatus } from './codingAgentRuns'
import type { WorkspaceSearchResult } from './workspaceSearch'
import { DEFAULT_SEARCH_PROVIDER } from './search/providers'
import { BRAND } from './brand'

// -----------------------------------------------------------------------------
// Actor identity
// -----------------------------------------------------------------------------

/** A principal that can initiate actions in Cate. Identity is stable; only the
 * human-facing displayName may change. */
export type WorkerOutcome = 'done' | 'incomplete' | 'escalate' | 'handoff' | 'failed' | 'aborted'
export interface WorkerUsage { input: number; output: number; total: number; cost?: number }
export interface WorkerIdentity { actorId: string; displayName: string; parentActorId?: string }
export type ActorMetadata = Pick<Actor, 'startedBy' | 'parentActorId' | 'role' | 'lifetime' | 'host' | 'model' | 'workspaceId' | 'outcome' | 'outcomeSummary' | 'usage' | 'workerLaunch' | 'goal' | 'goalSetAt' | 'chatSessionFile' | 'spawnEvent' | 'returnEvent' | 'finalStats' | 'finalStatsEvent' | 'todoBoardId' | 'deliverablePanelIds' | 'naming'>
export interface TeamNode { actor: Actor; children: TeamNode[]; cost?: number; ownUsage?: WorkerUsage; usage?: WorkerUsage; workers?: number; unmetered?: number }
export interface TeamState {
  roots: TeamNode[]; usage?: WorkerUsage; unmetered?: number
  /** Shared ownership directory; includes the human and actors outside a team. */
  ownerActors?: Actor[]
  ownerGrants?: Record<string, string[]>
  panelAttributions?: Record<string, PanelAttributionResult>
}

export interface ActorNaming {
  source: 'default' | 'user' | 'generated'
  status: 'ready' | 'running' | 'complete' | 'failed'
  /** Usage of the one ephemeral naming request, separate from session stats. */
  usage?: WorkerUsage
}

export interface Actor {
  /** Absent on legacy actors: automatic naming never retroactively claims them. */
  naming?: ActorNaming
  finalStats?: import('./agentOverview').AgentStats
  finalStatsEvent?: { entryId: string }
  chatSessionFile?: string
  spawnEvent?: { toolCallId: string }
  returnEvent?: { entryId: string }
  goal?: string
  goalSetAt?: string
  /** Original worker restrictions, retained for explicit human continuation. */
  workerLaunch?: { systemPrompt: string; allowedTools: string[]; handoffKind?: 'map' | 'board' }
  /** Known initiator at creation; absent for legacy or unidentified launches. */
  startedBy?: { kind: 'actor'; actorId: string } | { kind: 'extension' | 'background' }
  parentActorId?: string
  /** Phase 12 D5: this chat's to-do board. Actors persist, so it survives resume. */
  todoBoardId?: string
  /** The panels this agent named as deliverables when it finished work cleanly: a later
   *  finish keeps them open (harness review 2026-12-16, cluster 5). */
  deliverablePanelIds?: string[]
  role?: string
  lifetime?: 'one-shot' | 'persistent'
  host?: 'pi' | 'terminal'
  model?: string
  /** Durable membership keeps ended workers in their workspace after restart. */
  workspaceId?: string
  outcome?: WorkerOutcome
  outcomeSummary?: string
  usage?: WorkerUsage

  id: string
  displayName: string
  kind: 'agent' | 'human'
  /** Persisted palette slot used only for visual attribution. */
  color: string
  createdAt: string
  /** Set when an agent session ends. Ended actors remain for historical attribution. */
  endedAt?: string
}

/** Actor identity safe to expose on renderer observation channels. */
export type ActorAttribution = Pick<Actor, 'id' | 'displayName' | 'kind' | 'color'>

/** Project a principal onto the exact observation-safe attribution contract. */
export function toActorTriple(actor: ActorAttribution): ActorAttribution {
  return {
    id: actor.id,
    displayName: actor.displayName,
    kind: actor.kind,
    color: actor.color,
  }
}

/** Session-to-principal link used to resolve the caller of a cate.* request. */
export interface ActorBinding {
  sessionKey: string
  actorId: string
  createdAt: string
}

/** Redacted renderer model. The current human intentionally has no id field. */
export interface ActorSettingsView {
  id?: string
  displayName: string
  kind: Actor['kind']
  color: string
  isSelf: boolean
  /** REQ-036 activity, so the Settings list can say what an actor is doing.
   *  Auto-numbered display names alone cannot identify an actor the human is
   *  about to terminate — see GAP-064. */
  activity?: 'active' | 'idle'
  /** The actor's current target panel, already visibility-filtered by
   *  `actorOperations.status`. Absent when there is none, or when the caller
   *  cannot see it (REQ-039). */
  currentTarget?: { id: string; displayName: string; kind: string }
}

export type ActorCapability = 'spawn' | 'terminate' | 'observe' | 'task'

export interface ActorCapabilityGrant {
  holderActorId: string
  capability: ActorCapability
  targetActorId?: string
}

export interface ActorCapabilityRef {
  capability: ActorCapability
  targetActorId?: string
}

export interface ActorWriteHistoryRecord {
  actorId: string
  delegatedFrom: string | null
  action: 'rename'
  targetId: string
  targetKind: 'actor'
  timestamp: string
}

/** Process-local audit row for a write to panel state (REQ-026). */
export interface PanelWriteHistoryRecord {
  kind?: 'write' | 'ownership-change'
  previousOwner?: string | null
  nextOwner?: string | null
  actorId: string
  delegatedFrom: string | null
  action: string
  targetId: string
  targetKind: 'panel'
  timestamp: string
}

export type PanelAttributionResult =
  | {
      ok: true
      actors: Actor[]
      history: PanelWriteHistoryRecord[]
      owner?: string | null
      creatorActorId?: string
      terminalActorId?: string
    }
  | { ok: false; code: string; message: string }

// -----------------------------------------------------------------------------
// Geometry primitives
// -----------------------------------------------------------------------------

export interface Point {
  x: number
  y: number
}

export interface Size {
  width: number
  height: number
}

export interface Rect {
  origin: Point
  size: Size
}

// -----------------------------------------------------------------------------
// Panel types
// -----------------------------------------------------------------------------

export type PanelType = 'terminal' | 'browser' | 'editor' | 'outline' | 'canvas' | 'cateAgent' | 'document' | 'extension' | 'kanban' | 'map' | 'search' | 'contextReadout' | 'artifact'

/** Persisted state owned by a pinned workspace-search panel. */
export interface PanelSearchState {
  workspaceId: string
  query: string
  mode?: 'ranked' | 'text'
  includes?: string[]
  excludes?: string[]
  isRegex?: boolean
  matchCase?: boolean
  wholeWord?: boolean
  respectIgnore?: boolean
  kinds?: import('./workspaceSearch').WorkspaceSearchKind[]
  /** Of extension results, only these extensions'. */
  extensions?: string[]
  includeArchived?: boolean
  limit?: number
  cursor?: string
  results?: WorkspaceSearchResult
}

// -----------------------------------------------------------------------------
// Canvas node
// -----------------------------------------------------------------------------

/** Opaque string identifier (UUID) for canvas nodes. */
export type CanvasNodeId = string

export interface CanvasNodeState {
  /** Spatial evidence from the last completed manual move. */
  smartGroup?: string
  smartNeighbors?: CanvasNodeId[]
  questionSlideoutWidth?: number
  reviewSlideoutWidth?: number
  id: CanvasNodeId
  origin: Point
  size: Size
  zOrder: number
  creationIndex: number
  preMaximizeOrigin?: Point
  preMaximizeSize?: Size
  isPinned?: boolean
  /** Per-node dock layout tree — what's actually rendered inside the node.
   *  Each canvas node owns a private DockStore whose `center` zone holds this
   *  layout. Splits, stacks and drag-and-drop all use the same primitives as
   *  the main dock zones. */
  dockLayout: DockLayoutNode
  animationState?: 'entering' | 'exiting' | 'idle'
}

/** Computed helper — mirrors the Swift `isMaximized` computed property. */
export function isMaximized(node: CanvasNodeState): boolean {
  return node.preMaximizeOrigin != null
}

// -----------------------------------------------------------------------------
// Panel state (renderer-side representation)
// -----------------------------------------------------------------------------

/** A coding-agent CLI session observed in a terminal — pushed exclusively by
 *  the agent's own hook events (src/main/ipc/agentSessionStamps.ts); an agent
 *  whose hooks never speak has no session stamp. Persisted on the terminal's
 *  PanelState so restore can re-attach the agent by id. */
export interface TerminalAgentSession {
  /** AgentId from src/shared/agents.ts (e.g. 'claude-code'). */
  agentId: string
  sessionId: string
  /** The cwd the session belongs to (from the hook payload, or the terminal's
   *  cwd when the payload carries none). */
  cwd: string
}

/** The two persistent browser cookie jars. `authenticated` is the session the
 *  human curates by logging in by hand; `research` holds no curated logins and
 *  is what agent-opened panels use. Exactly two, deliberately — named
 *  per-purpose cookie profiles are out of scope (Requirements §1.3). */
export type BrowserJar = 'authenticated' | 'research'

export interface QuickChatState {
  /** An empty id requests one fresh chat for a legacy saved pane. */
  chatId: string
  offset?: Point
  size?: { w: number; h: number }
  manual?: boolean
}

export interface PanelState {
  /** This panel has a quick chat pane. */
  attachedChat?: boolean
  quickChats?: QuickChatState[]
  attachedChatRatio?: number
  /** Machine-local tab/split content zoom; set aside while on a canvas. */
  zoom?: number
  questionSlideoutWidth?: number
  reviewSlideoutWidth?: number
  boardId?: string
  mapId?: string
  artifactId?: string
  id: string
  type: PanelType
  title: string
  isDirty: boolean
  /** Persistent human-readable panel label, unique case-insensitively within a workspace. */
  name?: string
  /** Live claim holder. Claims reset on process restart, so restored panels are normalised to null. */
  owner: string | null
  /** Actor that originally created the panel. Immutable after creation. */
  creatorActorId: string
  /** Opaque, ephemeral affinity used by generic canvas placement. New members
   *  reuse the canvas recommendations around the group's source panel; the
   *  subsystem assigning the value owns its meaning. */
  placementGroupId?: string
  filePath?: string
  outlineOpen?: boolean
  outlineWidth?: number
  /** Outline panels only: stable binding to the editor panel they describe. */
  sourceEditorPanelId?: string
  /** Browser panels only: open tabs (light model). This is the sole persisted
   *  navigation state; the current URL is derived through browserPanelUrl. */
  tabs?: BrowserTab[]
  activeTabId?: string
  /** Browser panels only: per-panel HTTP/HTTPS/SOCKS5/PAC proxy. When set, the
   *  panel runs in its own proxy-derived persistent session instead of the
   *  shared browser session. Supports auth (`user:pass@host`), a `;bypass=`
   *  suffix, and `pac://` PAC scripts. See `configureBrowserProxy` in
   *  `src/main/browserProxy.ts`. */
  proxyUrl?: string
  /** Browser panels only: which cookie jar the panel runs in. Agent-opened
   *  panels default to the research jar, panels the user creates to the
   *  authenticated one. Persisted so the jar survives session restore; a panel
   *  saved before this field existed reads as `authenticated`, which is the
   *  jar it was actually using. See `partitionFor` in
   *  `src/renderer/lib/browser/browserPartition.ts`. */
  browserJar?: BrowserJar
  /** When set, EditorPanel renders as a Monaco diff editor. */
  diffMode?: 'staged' | 'working'
  /** Editor panels with a markdown file only: render the rendered preview
   *  instead of the source. Kept per-panel (not local component state) because
   *  a single EditorPanel mount is reused across dock tabs. */
  markdownPreview?: boolean
  /** Unsaved buffer content for scratch (no-filePath) editors. Persisted so
   *  content survives canvas switches and app restarts. */
  unsavedContent?: string
  /** Terminal panels only: explicit working directory override. When unset
   *  the terminal uses the workspace's `rootPath`. Set when the terminal was
   *  created from a dropped folder or worktree to scope it to that path. */
  cwd?: string
  /** Optional display name requested for the first agent detected in this
   * terminal. Carried to main with the PTY spawn and consumed at actor registration. */
  requestedActorName?: string
  spawnedAgent?: boolean
  /** Registered worker identity retained independently of terminal/process state. */
  workerIdentity?: WorkerIdentity
  /** Document panels only: sub-type discriminator for the viewer. */
  documentType?: 'pdf' | 'docx' | 'image' | 'video' | 'audio'
  /** PDF document panels only: requested initial page, validated by the viewer. */
  initialPage?: number
  /** Media document panels only: playback position in seconds, restored paused (Video Support REQ-006). */
  mediaTime?: number
  /** Media document panels only: captions shown; undefined means on (REQ-006 AC5). */
  captionsOn?: boolean
  /** PDF document panels only: the page-thumbnails strip (PDF Thumbnails REQ-007). Undefined takes the last choice on first load (REQ-008). */
  pdfThumbnails?: 'hidden' | 'docked' | 'popped'
  /** PDF document panels only: the docked strip's width in px (PDF Thumbnails REQ-005, REQ-007). */
  pdfThumbnailsWidth?: number
  /** PDF document panels only: the popped-out page window's layout, grid size and place (PDF Thumbnails REQ-014). */
  pdfPagesWindow?: PdfPagesWindowState
  /** Search panels only: independent submitted query/options/results snapshot. */
  search?: PanelSearchState
  /** Terminal panels only: id of the WorktreeMeta in the parent workspace that
   *  this terminal is associated with. Cate Agent worktrees live on Chat. */
  worktreeId?: string
  /** Terminal panels only. Set to true the first time the user renames the
   *  tab so that subsequent OSC-0/1/2 title escapes from the running agent
   *  no longer overwrite the chosen name. */
  titleUserOverridden?: boolean
  /** True while `title` is the default the app gave a panel that has no file
   *  (an untitled editor); cleared when the title is set again. Compared instead
   *  of the title's wording. See shared/defaultTitles. */
  titleIsDefault?: boolean
  /** Terminal panels only: bumped to force the PTY to be re-spawned in place
   *  (e.g. when switching the terminal to another worktree's checkout). The
   *  registry entry is disposed and `TerminalPanel`'s create effect re-runs at
   *  the new `cwd`. */
  ptyEpoch?: number
  /** Terminal panels only: the coding-agent session running in this terminal
   *  at save time (pushed by the agent's own hook events and cleared after an
   *  observed exit).
   *  On restore, TerminalPanel types the agent's resume command into the
   *  fresh shell and retains this until newer agent evidence replaces or
   *  clears it. */
  agentSession?: TerminalAgentSession
  /** Terminal panels created by Cate Agent carry durable ownership metadata.
   *  This is the native mission/run record; live status is derived from the
   *  terminal registry and agent hooks rather than persisted stale state. */
  codingAgentRun?: CodingAgentRun
  /** One-shot direct-process launch. Cleared immediately after PTY creation so
   *  restoring a workspace never repeats an already-started task. */
  codingAgentLaunch?: CodingAgentLaunch
  /** Extension panels only: which installed extension + which of its declared
   *  panels this instance renders. */
  extensionId?: string
  extensionPanelId?: string
  /** Extension panels only: the item this panel shows, and the record it was
   *  last asked to land on (Extensions REQ-015.6). */
  extensionItemId?: string
  extensionRecordId?: string
  /** Agent panels only: a durable chatsStore chat id to open when the panel first
   *  mounts (set when a chat is dragged onto the canvas / a dock zone). After the
   *  panel adopts it, its own state owns the active chat; re-seeding on reload is
   *  idempotent. */
  initialChatId?: string
  /** Cate Agent panels only: a closed sub-agent reopened from its parent's
   *  Sub-agents row. It runs nothing until the user continues it (REQ-036). */
  reopenedReadOnly?: boolean
}

// -----------------------------------------------------------------------------
// Worktree metadata — per-workspace registry of UI-owned facts about the git
// worktrees Cate manages, keyed by worktree path. This persists ONLY the UI
// metadata (id/color/label/PR identity). The live facts (branch / isPrimary / isCurrent)
// are authoritative from `git worktree list` (owned by gitStatusStore) and are
// joined onto this metadata at read time by useWorktrees — they are never
// persisted here, so they can't drift out of sync with the repo.
// -----------------------------------------------------------------------------

export interface WorktreeMeta {
  /** Stable client id (uuid). */
  id: string
  /** Absolute filesystem path to the worktree checkout (the join key). */
  path: string
  /** Hex color used for the title-bar pill + panel accent border. */
  color: string
  /** Optional friendly label shown in the sidebar in place of the branch. */
  label?: string
  /** Pull request this worktree was created from, if any. */
  prNumber?: number
}

// -----------------------------------------------------------------------------
// Workspace metadata — shared across windows, managed by main process
// -----------------------------------------------------------------------------

/**
 * Where a workspace's files physically live, and how the runtime that hosts
 * its terminal/fs/git operations is reached. Absent ⇒ `{ kind: 'local' }` (the
 * canonical compact representation for a local workspace). Secrets
 * (SSH passphrases/keys) NEVER live here — they are stored encrypted via
 * Electron safeStorage, keyed by runtimeId.
 */
/** One way to reach a server: `user@host:port` (Always-On Server REQ-004). */
export interface ServerAddress {
  host: string
  /** Empty when OpenSSH should resolve User from ~/.ssh/config. */
  user: string
  port?: number
}

/** Whether an address reaches a workspace's server (Always-On Server REQ-004):
 *  `same` server, a `different` one, or it couldn't be reached to check. */
export type ServerAddressCheck = 'same' | 'different' | 'unreachable'

export type RuntimeConnection =
  | { kind: 'local' }
  | {
      kind: 'server'
      /** Routing key; matches the authority in this workspace's rootPath URI. */
      runtimeId: string
      host: string
      /** Empty when OpenSSH should resolve User from ~/.ssh/config. */
      user: string
      port?: number
      /** Runtime-absolute root on the server. */
      remotePath: string
      /** The server's identity, recorded at the first join (Always-On Server
       *  REQ-004 AC5): the workspace is known by it and its folder, whatever
       *  address reached it. Absent until that join. */
      serverId?: string
      /** The folder as the server resolved it at the join (links followed). */
      serverFolder?: string
      /** The server's platform as it reported it at the last join: the asleep
       *  card names its sleep setting by it (REQ-003 AC2). Absent: unknown. */
      serverPlatform?: 'darwin' | 'linux'
      /** The server's computer name as it sent it at the last join (Matt,
       *  2026-12-08): the server is named so. Absent: by its address. */
      serverName?: string
      /** Every address that reaches this server, the last that worked first
       *  (REQ-004 AC3). Absent: only `user@host:port` above. The fields above
       *  stay the address first typed, so the server keeps its name. */
      addresses?: ServerAddress[]
    }
  | {
      kind: 'wsl'
      runtimeId: string
      distro: string
      /** Runtime-absolute root inside the distro. */
      distroPath: string
    }

export interface WorkspaceInfo {
  /** Live main window, including a workspace waiting for its first selection. */
  holderWindowId?: number
  id: string
  name: string
  /** True while `name` is still the placeholder the app assigned; cleared when
   *  the user (or opening a folder) names the workspace. See shared/defaultTitles. */
  nameIsDefault?: boolean
  color: string
  /** Locator string: a bare absolute path for local, a `cate-runtime://`
   *  URI otherwise. See src/shared/runtimeLocator.ts. */
  rootPath: string
  /** Absent is the canonical local-workspace representation. */
  connection?: RuntimeConnection
}

/** What the connect UI sends to main to establish a remote runtime. SSH auth
 *  secrets are passed once to be stored encrypted (safeStorage); they are not
 *  echoed back. */
export type RemoteConnectSpec =
  | {
      kind: 'server'
      host: string
      user: string
      port?: number
      remotePath: string
      auth?: { keyPath?: string; passphrase?: string; useAgent?: boolean }
      /** From a saved connection only (REQ-004): the server's identity and every
       *  address, the last that worked first. */
      serverId?: string
      addresses?: ServerAddress[]
    }
  | { kind: 'wsl'; distro: string; distroPath: string }

export type RuntimeConnectResult =
  | { ok: true; runtimeId: string; rootPath: string; connection: RuntimeConnection }
  /** `error` is English; `errorRef` is set when it is a first-party message. */
  | { ok: false; error: string; errorRef?: import('./i18n').MessageRef }

/** A connectable host alias parsed for the picker. The alias itself is passed to
 *  OpenSSH unchanged; these resolved fields are display metadata only. Wildcard
 *  patterns (`Host *`) are excluded — only concrete aliases the user can dial. */
export interface SshHostEntry {
  alias: string
  host: string
  user?: string
  port?: number
  identityFile?: string
}

/**
 * Canonical lifecycle phase of a remote runtime. Emitted by the main process
 * (RuntimeManager) and projected onto the owning workspace, where it is the
 * single source of truth the UI derives its runtime status from. Local
 * workspaces have no phase (absent ⇒ no runtime). Phase 23 (Remote Connection
 * Requirements §7.1) maps each to one connection-card state:
 *
 *  - `installing`   — Set up / Update is copying the server program ("Setting up")
 *  - `connecting`   — the FIRST connect of a workspace this session ("Connecting")
 *  - `connected`    — the server program is live; no card
 *  - `reconnecting` — the connection dropped (or a restored workspace can't be
 *                     reached yet); main retries on its own. Carries `droppedAt`,
 *                     `nextAttemptAt` and `attempting`
 *  - `missing`      — "Not set up": the server has no {{appName}} and no
 *                     compatible server program; Set up can copy one
 *  - `incompatible` — "Doesn't work with this computer": the server has
 *                     {{appName}}, nothing compatible, and Set up can copy this
 *                     computer's program. Carries `incompatible`
 *  - `updateNeeded` — nothing compatible and this computer can't supply a copy.
 *                     Carries `updateNeeded` (which side, the server's release)
 *  - `unreachable`  — "Can't reach": a first connect from the form, sign-in
 *                     refused, or the server's identity changed. No auto-retry
 *  - `disconnected` — legacy; main no longer emits it for a remote workspace
 *                     (`reconnecting` replaced it)
 */
export type RuntimePhase =
  | 'installing'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'unreachable'
  | 'missing'
  | 'incompatible'
  | 'updateNeeded'
  /** A joined server (Always-On Server REQ-003 AC1): {{appName}} isn't running
   *  there, and isn't started now: nobody is logged in there, or (`quit`) it was
   *  quit there and only "Start it there" starts it again (run log Parked 4 A). */
  | 'notRunning'
  /** A joined server: the start command ran but {{appName}} didn't come up there (REQ-003 AC3). */
  | 'cantStart'
  /** A joined server: {{appName}} isn't installed there (REQ-003 AC5). */
  | 'notInstalled'
  /** A joined server: another copy of {{appName}} there holds the folder (REQ-001 AC2). */
  | 'folderLocked'
  /** A joined server has "Let other computers connect" off (REQ-003 AC7, REQ-029). */
  | 'servingOff'
  /** A Linux server with no display and no `xvfb-run` (REQ-003 AC8, REQ-027 AC2). */
  | 'noXvfb'

/** `incompatible`: the server has {{appName}} but no compatible server program,
 *  and Set up can copy this computer's (REQ-009 AC5). */
export interface RuntimeIncompatibleInfo {
  /** The server's newest {{appName}} release. */
  serverRelease: string
  /** This computer's release. */
  localRelease: string
  /** Which side's release is newer: picks between the two REQ-009 AC5 bodies. */
  newer: 'server' | 'computer'
}

/** `updateNeeded`: nothing compatible on the server and this computer can't
 *  supply a copy (REQ-010). */
export interface RuntimeUpdateNeededInfo {
  /** Which side to update: `server` ("Update {{appName}} on this server", AC1 and
   *  AC3) or `computer` ("…on this computer", AC2). */
  side: 'server' | 'computer'
  /** The server's newest {{appName}} release. Absent when the server has none or
   *  it can't be told: then the body is REQ-010 AC3's "can't set up … Install
   *  {{appName}} there". */
  serverRelease?: string
  localRelease: string
  /** A joined server (Always-On Server): nothing of this computer's is copied
   *  there, so the body about copying doesn't apply. */
  joined?: boolean
  /** A joined server outside the contract: what runs there now (REQ-005 AC2,
   *  AC3). Absent when the server couldn't say. */
  work?: ServerWorkItem[]
  /** With `work`: the server's updater has an update downloaded (REQ-005 AC6).
   *  False or absent: the card offers no update from there, Retry only. */
  updateReady?: boolean
  /** The server's own quit gate stopped its last update's restart (REQ-005 AC7). */
  updateBlocked?: 'chat' | 'extension'
}

/** One piece of work running on a server app (Always-On Server REQ-005 AC2;
 *  Build Spec C-2): a chat answering or waiting for the person, or a terminal
 *  running a foreground process. Names are the person's own titles. */
export interface ServerWorkItem {
  kind: 'chat' | 'terminal'
  /** The chat's title or the terminal's; empty when it has none. */
  name: string
  state: 'answering' | 'waitingForYou' | 'running'
  /** A terminal's foreground process. */
  process?: string
}

/** What a server app said to "update now" (REQ-005): it is updating and
 *  restarts; work started meanwhile (`busy`, only when asked not to stop work);
 *  it can't update itself from here; or it couldn't be reached. */
export type ServerUpdateResult = 'updating' | 'busy' | 'unavailable' | 'unreachable'

/** What main knows about the server a remote runtime connects to, from its last
 *  look at the server's copies (REQ-007 Server section, REQ-021 note). */
export interface RuntimeServerInfo {
  /** A server program copied by a connecting computer is on the server: the
   *  Server section offers Remove (REQ-007 AC1/AC8). */
  setUpCopy: boolean
  /** Connected: the release of the server program in use. Otherwise the server's
   *  newest {{appName}} release. Absent when unknown. */
  serverRelease?: string
  /** This computer's release. */
  localRelease: string
  /** The server's processor (as probed) is the one this computer's own server
   *  program is built for, so Update can copy it there. Update is offered only
   *  when true (REQ-021 AC1/AC4, §7.2). */
  processorsMatch: boolean
  /** This computer can supply a copy for that server's processor at all (its
   *  own, a dev build, the cache, or a release download): decides "Doesn't work
   *  with this computer" (Set up) against "Update needed" (REQ-009 AC5, REQ-010). */
  canSupply: boolean
  /** The workspace joins the server app there (Always-On Server REQ-001): no
   *  copy of this computer's to remove or update (Build Spec C-4). */
  joined?: boolean
  /** Joined: the server's identity, the folder as it resolved it, and the
   *  address that reached it (REQ-004). */
  serverId?: string
  serverFolder?: string
  /** The server's platform, from the join's hello (REQ-003 AC2). */
  serverPlatform?: 'darwin' | 'linux'
  /** The server's computer name, from `join-ok` (Matt, 2026-12-08). */
  serverName?: string
  address?: ServerAddress
}

/** Live connection state pushed to the renderer (RUNTIME_STATUS), and what the
 *  RUNTIME_STATUS_SNAPSHOT returns per remote runtime. */
export interface RuntimeStatusEvent {
  runtimeId: string
  phase: RuntimePhase
  /** English text of the reason, for logs. */
  message?: string
  /** Set when `message` is a first-party message: what the window shows. */
  messageRef?: import('./i18n').MessageRef
  /** Order of emission in main (rises by one per status). A window keeps the
   *  higher of a live event and a snapshot entry for the same runtime. */
  seq?: number
  /** `reconnecting`: when the connection dropped (epoch ms). */
  droppedAt?: number
  /** `reconnecting`: when the next attempt runs (epoch ms). Absent while one runs. */
  nextAttemptAt?: number
  /** `reconnecting`: an attempt is running now ("Trying now…"; Reconnect now disabled). */
  attempting?: boolean
  /** `incompatible` only. */
  incompatible?: RuntimeIncompatibleInfo
  /** `updateNeeded` only. */
  updateNeeded?: RuntimeUpdateNeededInfo
  /** `notRunning`: it was quit there; only "Start it there" starts it (Build Spec C-1). */
  quit?: boolean
  /** `unreachable`: the latest attempt got no answer at all, so the computer may
   *  be asleep or off (REQ-003 AC2). While retries continue, `nextAttemptAt` /
   *  `attempting` carry the countdown as for `reconnecting`. */
  asleep?: boolean
  /** `unreachable`: this computer's operating system clearly blocked the
   *  connection to its home network (Always-On Server Fixes REQ-008 AC1). Absent
   *  for every other failure, which keeps today's card. */
  networkBlock?: NetworkBlock
  /** `unreachable`: the server refused this computer's key, or its identity changed:
   *  the card offers Sign in again or Clear the saved identity (Remote Works Like
   *  Local REQ-030 AC2, AC3). */
  signIn?: import('./serverSignIn').SignInNeeded
  /** The server, once main has looked at its copies (any phase). */
  server?: RuntimeServerInfo
}

/** A clear block of a connection to the home network by the platform that made
 *  it (Always-On Server Fixes §7.4). Only macOS gives one today. */
export interface NetworkBlock {
  kind: 'local-network-blocked'
  platform: 'darwin'
}

/** The canonical runtime runtime state stored on a remote workspace. Written
 *  by exactly one path in the renderer (the RUNTIME_STATUS subscription, plus
 *  the snapshot seed for a window that starts late). Absent ⇒ local workspace,
 *  or a remote workspace whose runtime hasn't been contacted yet this session. */
export interface RuntimeStatus {
  phase: RuntimePhase
  /** Human-readable failure reason for unreachable/missing/disconnected. */
  error?: string
  /** The status's `seq` (see RuntimeStatusEvent). */
  seq?: number
  droppedAt?: number
  nextAttemptAt?: number
  attempting?: boolean
  incompatible?: RuntimeIncompatibleInfo
  updateNeeded?: RuntimeUpdateNeededInfo
  quit?: boolean
  asleep?: boolean
  networkBlock?: NetworkBlock
  signIn?: import('./serverSignIn').SignInNeeded
  server?: RuntimeServerInfo
}

/** Result of Remove / Update for a server (REQ-007, REQ-021). `unreachable`:
 *  the server couldn't be reached, nothing changed (Build Spec §C-10 notice). */
export type RuntimeServerActionResult =
  | { ok: true; runtimeIds: string[] }
  | { ok: false; reason: 'unreachable' | 'failed'; error: string; errorRef?: import('./i18n').MessageRef }

/** What is running on a server's workspaces (REQ-021 AC3: whether Update asks first). */
export interface RuntimeServerActivity {
  terminals: number
  agentChats: number
}

/** E2E only (CATE_E2E=1): faults the remote-connection specs inject. */
export type RuntimeE2eFault =
  /** Drop the live connection as a network loss or a stopped server program would. */
  | { action: 'drop'; runtimeId: string }
  /** Make the next `count` (default: every) attempts fail as can't reach or sign-in
   *  refused, each after `delayMs` (so "Trying now…" can be seen). `runtimeId` '*':
   *  every loopback runtime without its own fault (e.g. each one a launch opens). */
  | { action: 'failNext'; runtimeId: string; as: 'unreachable' | 'authFailed' | 'hostChanged' | 'noAnswer'; count?: number; delayMs?: number }
  /** Make the next `count` (default: every) attempts fail with OpenSSH's "No route
   *  to host" to `address`, each after `delayMs` (a Local Network block is
   *  immediate; Always-On Server Fixes REQ-008). The real classification reads it. */
  | { action: 'failNext'; runtimeId: string; as: 'noRoute'; address: string; count?: number; delayMs?: number }
  /** Forget the faults of one runtime, or of all. */
  | { action: 'clear'; runtimeId?: string }
  /** Loopback server: place a server program copy in its home (e.g. an own copy
   *  of another release or contract) to simulate another computer's set-up. */
  | { action: 'seedCopy'; release: string; contract: number; own: boolean; processor?: string }
  /** Loopback server: its look answers as a server on `processor` (default this
   *  Mac's) that this computer can (`canSupply`, default false) or can't copy to —
   *  the "update needed" states. No `runtimeId`: every loopback runtime. */
  | { action: 'probeAs'; runtimeId?: string; processor?: string; canSupply?: boolean }
  /** Loopback server: its server program reports `release` in the handshake (the
   *  server note and Update). A Set up clears it. */
  | { action: 'fakeRelease'; runtimeId?: string; release: string }
  /** Loopback server: the next `count` (default: every) looks and Set ups each
   *  take `ms` (the busy dot, "Connecting…", "Setting up…"). */
  | { action: 'slow'; runtimeId?: string; ms: number; count?: number }
  /** Joining copy on the loopback server: its link carries server-to-screen data at
   *  `bytesPerSecond` (a slow network; null: no limit), and each way takes `delayMs`
   *  more (half the link's round trip; none when left out). */
  | { action: 'link'; runtimeId?: string; bytesPerSecond: number | null; delayMs?: number }
  /** Read how many connections the server program opened for the browser route
   *  through this runtime (`routeConnections` in the answer). */
  | { action: 'routeStats'; runtimeId: string }
  /** The made-up server Add a server and Sign in again meet (Remote Works Like Local
   *  Test Plan §2.4); null: none (the steps then can't start). */
  | { action: 'signInScript'; script: import('./serverSignIn').E2eSignInScript | null }
  /** The next system open dialog chooses `open`, the next save dialog saves at `save`
   *  (null: the real dialog again). Paths of the test copy's own folders only. */
  | { action: 'dialogAnswer'; open?: string[] | null; save?: string | null }
  /** Each server folder list takes `ms` more (the folder browser's Loading; 0: none). */
  | { action: 'slowFolders'; ms: number }
  /** A new main window, as File › New Workspace… makes one with no window open: with
   *  nothing of its own, it starts at the chooser (another window may have workspaces open). */
  | { action: 'newMainWindow' }

export interface WorkspaceMutationError {
  code: 'INVALID_ROOT_PATH' | 'INVALID_WORKSPACE_ID' | 'WORKSPACE_NOT_FOUND' | 'DUPLICATE_ROOT' | 'ROOT_REGISTRATION_FAILED' | 'ATTACHED_CHAT_BUSY'
    /** The folder can't be written, so no workspace was made there (Remote Works Like Local REQ-010 AC6). */
    | 'FOLDER_NOT_WRITABLE'
  message: string
  /** Present for DUPLICATE_ROOT so the renderer can focus the existing workspace. */
  conflictingWorkspaceId?: string
}

export type WorkspaceMutationResult =
  | { ok: true; workspace: WorkspaceInfo }
  | { ok: false; error: WorkspaceMutationError }

// -----------------------------------------------------------------------------
// Window type system
// -----------------------------------------------------------------------------

export type CateWindowType = 'main' | 'dock' | 'navigator' | 'pdf-pages'

/** A shadow record of a panel and the window that hosts it. Main maintains the
 *  union across ALL windows (main + detached) and broadcasts it, so every window
 *  can list/reveal the panels that live in OTHER windows (it filters out its own
 *  by panel id). `parentCanvasId` is set for panels nested inside a canvas, so
 *  the overview can render a detached canvas with its children. */
export interface WindowPanelInfo extends WindowPanelReport {
  ownerWindowId: number
  ownerWindowType: CateWindowType
}

/** A single window's report of its panels for cross-window discovery, sent on
 *  appStore change by every window type. Main stamps the owning window + type to
 *  turn each into a WindowPanelInfo. `parentCanvasId` is resolved renderer-side
 *  from the window's canvas stores. */
export interface WindowPanelReport {
  /** Outline panels are removed together with their source editor. */
  sourceEditorPanelId?: string
  /** All hosted chats, including idle/manual ones, for safe panel cleanup. */
  hostedActorIds?: string[]
  hostedChatCount?: number
  workerIdentity?: WorkerIdentity
  boardId?: string
  mapId?: string
  artifactId?: string
  /** Extension panels: the extension and the item shown, and the record the panel was last opened at. */
  extensionId?: string
  extensionItemId?: string
  extensionRecordId?: string
  panelId: string
  type: PanelType
  title: string
  workspaceId: string
  name?: string
  owner?: string | null
  creatorActorId?: string
  browserJar?: BrowserJar
  /** File/browser identity used by the cross-window cate.panel.list surface. */
  filePath?: string
  url?: string
  /** Canonical active-panel marker from the owning window. */
  focused?: boolean
  /** Placement and chat goal as observed by the host renderer. */
  dockZone?: DockZonePosition
  goal?: string
  reportedAt?: string
  /** Set when this panel lives inside a canvas panel in its window. */
  parentCanvasId?: string
  /** The panel's worktree tag (if any), so the overview can tint a detached
   *  panel's row title with its worktree accent — resolved against the (same)
   *  workspace's worktree registry, which the listing window already holds. */
  worktreeId?: string
  /** Live agent state for a terminal/agent panel, stamped by the OWNER window
   *  (the only window that receives this panel's activity scans). Carried so the
   *  overview can render a detached row's running shimmer / awaiting indicator
   *  exactly like a local row. */
  agentState?: AgentState
  /** Agent display name (gated on the agent still being present), so the owner's
   *  agent logo can be resolved for the detached row's icon. */
  agentName?: string | null
  /** Whether the owner window's scan found listening ports for this panel, so a
   *  detached row shows the same port dot as a local one. */
  hasPorts?: boolean
  /** Whether the owner window can reload this panel now. */
  canReload?: boolean
  /** Mission identity used only for exact owner-window routing of a live
   * Cate-owned worker after cross-window terminal transfer. */
  codingAgentRunId?: string
  codingAgentOwnerPanelId?: string
  codingAgentStatus?: CodingAgentRunStatus
}

export interface CateWindowParams {
  type: CateWindowType
  /** For dock windows: workspace context */
  workspaceId?: string
}

/** Payload sent to a dock window after creation to initialize its dock state */
export interface DockWindowInitPayload {
  panels: Record<string, PanelState>
  dockState: WindowDockState
  workspaceId: string
  /** Owning workspace's project root, so the detached window's stub workspace
   *  can resolve a cwd for newly-created terminals instead of re-prompting. */
  rootPath?: string
  /** Owning workspace's display name for the stub workspace (Context Service REQ-002). */
  workspaceName?: string
  /** Owning workspace's worktree registry (id/path/color/label). Carried so the
   *  detached window's stub workspace can resolve each panel's worktree accent —
   *  without it, worktree pills/tab tints render colorless in detached windows. */
  worktrees?: WorktreeMeta[]
  /** Session-restore marker. When true, the receiving shell arms scrollback
   *  replay for EVERY terminal panel (top-level + canvas children) by its stable
   *  panelId — identical to the main window's restore. Absent/false for a fresh
   *  live detach, where the terminal arrives live via PANEL_RECEIVE instead. */
  restore?: boolean
  /** Session-restore only: per terminal panelId → its last working directory, so
   *  a respawned terminal lands where it was. Keyed by the stable panelId (same
   *  as the main window's snapshot.terminalCwds). */
  terminalCwds?: Record<string, string>
  /** Session-restore only: per top-level canvas panelId → its reconstructed
   *  canvas hydration (nodes/viewport + child panels), so EVERY canvas tab
   *  restores its children rather than only the first. Absent for a fresh live
   *  detach. */
  canvasStates?: Record<string, PanelTransferSnapshot['canvasState']>
}

/** A named area on one canvas. Membership uses window IDs, independent of panel tabs. */
export interface CanvasSection {
  id: string
  name: string
  bounds: { x: number; y: number; w: number; h: number }
  colorKey: typeof import('./canvasSections').SECTION_COLORS[number]
  appearance: 'outline' | 'tinted'
  memberNodeIds: CanvasNodeId[]
}

export interface CanvasLayoutSnapshot {
  sections?: CanvasSection[]
  nodes: Record<CanvasNodeId, CanvasNodeState>
  viewportOffset: Point
  zoomLevel: number
}

/** Snapshot of a detached dock window for session persistence */
export interface DetachedDockWindowSnapshot {
  dockState: DockStateSnapshot
  panels: Record<string, PanelState>
  bounds: { x: number; y: number; width: number; height: number }
  workspaceId: string
  /** Per terminal panelId → its last working directory, so a respawned terminal
   *  lands where it was. Scrollback itself is persisted on disk keyed by the
   *  stable panelId (`<panelId>.scrollback`), exactly like the main window — no
   *  ptyId indirection, so restore never depends on a captured live-ptyId map. */
  terminalCwds?: Record<string, string>
  /** Per-canvas-panel layout snapshots (nodes + viewport), keyed by canvas panelId,
   *  so a detached canvas window restores its children instead of landing empty. */
  canvasStates: Record<string, CanvasLayoutSnapshot>
}

// -----------------------------------------------------------------------------
// Panel transfer protocol — cross-window panel handoff
// -----------------------------------------------------------------------------

export interface PanelTransferSnapshot {
  /** Settings keyed by chat id, including chats of child panels. */
  attachedChats?: Record<string, Pick<Chat, 'id' | 'model' | 'worktreeId'>>
  panel: PanelState
  geometry: { origin: Point; size: Size }
  sourceLocation: PanelLocation
  dragHost?: 'main-dock' | 'canvas'

  /** Owning workspace's project root. Carried so a detached window's stub
   *  workspace inherits the cwd context (new terminals resolve to the project
   *  folder instead of re-prompting). */
  rootPath?: string

  /** Owning workspace's display name. Carried so a detached window's stub
   *  workspace is named like the real one — a context capture's workspace
   *  level (Context Service REQ-002 AC1) must read the same in every window. */
  workspaceName?: string

  /** Owning workspace's worktree registry (id/path/color/label). Carried so the
   *  receiving window's stub workspace can resolve the panel's (and a canvas's
   *  children's) worktree accent colors — pills/tab tints would otherwise be
   *  colorless in detached windows whose stub workspace has no worktree records. */
  worktrees?: WorktreeMeta[]

  /** Pinned context readout only: the capture record it was showing, so the
   *  receiving window's panel keeps showing it instead of "no capture yet"
   *  (Context Service REQ-028 AC6, GAP-033). Memory to memory, never persisted. */
  contextRecord?: import('./contextCapture').CaptureRecord


  /** Artifact viewers only (this panel, or a canvas's children), by panel id:
   *  changes the user has not sent, so they arrive with the viewer instead of
   *  being lost on the way (Artifacts REQ-030). Memory to memory, never persisted. */
  artifactChanges?: Record<string, { artifactId: string; hash: string | null; state: { baseline: unknown; current: unknown } }>

  // Terminal-specific
  terminalPtyId?: string
  terminalScrollback?: string
  // Canvas-specific — child nodes/viewport for nested canvas panels.
  // Without this, detaching a canvas panel to a new window would land with an
  // empty store (fresh per-process), losing every panel inside it.
  //
  // `childPanels` carries the PanelState records for every panel referenced
  // by the canvas's nodes (including tabbed panels inside a node's mini-dock).
  // Without these the receiving window can't resolve child panel types/titles
  // and falls back to a generic "Panel" stub.
  //
  // `childTerminals` carries each child terminal's LIVE-transfer hand-off, keyed
  // by child panel id: the receiving window RECONNECTS to the still-running
  // process (`ptyId` + `scrollback`) — the same live transfer a top-level
  // terminal gets via `terminalPtyId`. Cold session restore does NOT use this:
  // the receiving shell arms scrollback replay for every terminal panel by its
  // stable panelId (see DockWindowInitPayload.restore), mirroring the main window.
  canvasState?: CanvasLayoutSnapshot & {
    childPanels: Record<string, PanelState>
    childTerminals?: Record<string, { ptyId?: string; scrollback?: string }>
  }
}

// -----------------------------------------------------------------------------
// Dock zone types — VS Code-style panel docking (Phase 2)
// -----------------------------------------------------------------------------

export type DockZonePosition = 'left' | 'right' | 'bottom' | 'center'

/** Side zones only (excludes center) — for visibility toggling and sizing */
export const SIDE_ZONES: DockZonePosition[] = ['left', 'right', 'bottom']
/** All dock zones including center */
export const ALL_ZONES: DockZonePosition[] = ['left', 'right', 'bottom', 'center']

/** Recursive layout tree node for dock zones */
export type DockLayoutNode = DockSplitNode | DockTabStack

export interface DockSplitNode {
  type: 'split'
  id: string
  direction: 'horizontal' | 'vertical'
  children: DockLayoutNode[]
  ratios: number[] // proportional sizes, sum = 1.0
}

export interface DockTabStack {
  type: 'tabs'
  id: string
  panelIds: string[]
  activeIndex: number
}

export interface DockZoneState {
  position: DockZonePosition
  visible: boolean
  size: number // width (left/right) or height (bottom) in pixels
  layout: DockLayoutNode | null // null = empty/collapsed
}

export interface WindowDockState {
  left: DockZoneState
  right: DockZoneState
  bottom: DockZoneState
  center: DockZoneState
}

/** Where a panel lives — determines how/where it renders */
export type PanelLocation =
  | { type: 'canvas'; canvasId: string; canvasNodeId: string }
  | { type: 'dock'; zone: DockZonePosition; stackId: string }
  | { type: 'detached'; windowId: number }

/** Drop target for dock drag-and-drop */
export type DockDropTarget =
  | {
      type: 'split'
      stackId: string
      edge: 'top' | 'bottom' | 'left' | 'right'
      /** New panel's share of the source stack's space; defaults to 0.5. */
      ratio?: number
    }
  | { type: 'tab'; stackId: string; index?: number }
  | { type: 'newWindow'; screenPosition: Point }
  | { type: 'zone'; zone: DockZonePosition }

// -----------------------------------------------------------------------------
// Canvas state snapshot — used for multi-canvas support (Phase 2+)
// -----------------------------------------------------------------------------

export interface CanvasSnapshot {
  sections?: CanvasSection[]
  id: string
  canvasNodes: Record<CanvasNodeId, CanvasNodeState>
  zoomLevel: number
  viewportOffset: Point
}

// -----------------------------------------------------------------------------
// Workspace state — full state including per-window canvas/panel data
// -----------------------------------------------------------------------------

export interface WorkspaceState {
  /** Canvas tabs hidden on this computer. */
  closedCanvasIds?: string[]
  closedCanvasDock?: DockStateSnapshot
  /** Live main window, including a workspace waiting for its first selection. */
  holderWindowId?: number
  id: string
  name: string
  /** True while `name` is still the placeholder the app assigned; cleared when
   *  the user (or opening a folder) names the workspace. See shared/defaultTitles. */
  nameIsDefault?: boolean
  color: string
  rootPath: string
  /** Runtime connection for a remote/WSL workspace (absent ⇒ local). Mirrors
   *  WorkspaceInfo.connection; drives reconnect-on-restore. */
  connection?: RuntimeConnection
  /** Canonical runtime runtime state for a remote workspace (set from
   *  RUNTIME_STATUS, seeded during initial connect). The single source of
   *  truth the UI derives editability + the lock overlay from. Absent ⇒ local,
   *  or remote-not-yet-contacted. See lib/workspaceRuntime.ts. */
  runtime?: RuntimeStatus
  /** Additional project roots opened alongside the primary `rootPath`.
   *  Used to keep multiple repos in one canvas. Order is user-controlled. */
  additionalRoots?: string[]
  /** Worktrees managed for this workspace. Includes the primary rootPath as
   *  an `isPrimary: true` entry once it has been materialized on first load. */
  worktrees?: WorktreeMeta[]
  /** Video Support REQ-015: the transcript chosen for each media file, by
   *  absolute path. Saved relative to the root in workspace.json. */
  mediaTranscripts?: Record<string, string>
  rootPathError?: string | null
  isRootPathPending?: boolean
  panels: Record<string, PanelState>
  // PERSISTENCE-ONLY projection of the live per-workspace DockStore. Read via
  // getWorkspaceDockSnapshot(workspaceId), never directly.
  dockState?: DockStateSnapshot
  // PERSISTENCE-ONLY per-canvas projection, keyed by canvas panel id. A workspace
  // can host several canvas panels; each canvas's live CanvasStore projects into
  // this map at save time, and a never-mounted (cold-start) canvas restores from
  // it — the single source for canvas geometry, primary and secondary alike.
  // Read via getCanvasSnapshotForPanel(canvasPanelId), never directly.
  canvases?: Record<string, CanvasSnapshot>
  activeCanvasId?: string
}

// -----------------------------------------------------------------------------
// Theme selection
// -----------------------------------------------------------------------------

/** Active theme selection: the literal 'system' (auto light/dark) or a theme id
 *  (built-in or custom). */
export type ThemeSelection = 'system' | string

// -----------------------------------------------------------------------------
// Browser search engine
// -----------------------------------------------------------------------------

export type BrowserSearchEngine = 'google' | 'duckDuckGo' | 'bing' | 'brave'

/** What a new browser panel / new tab opens to. */
export type BrowserNewTabBehavior = 'startPage' | 'homepage'

/** Where the canvas toolbar's buttons sit (Toolbar and Sidebar REQ-009): a bar
 *  floating at the bottom of each canvas, or a column in the right sidebar. */
export type ToolbarPosition = 'bottom' | 'right'

export const SEARCH_ENGINE_URLS: Record<BrowserSearchEngine, string> = {
  google: 'https://www.google.com/search?q=',
  duckDuckGo: 'https://duckduckgo.com/?q=',
  bing: 'https://www.bing.com/search?q=',
  brave: 'https://search.brave.com/search?q=',
}

// -----------------------------------------------------------------------------
// Keyboard shortcuts
// -----------------------------------------------------------------------------

export interface StoredShortcut {
  key: string
  command: boolean
  shift: boolean
  option: boolean
  control: boolean
}

/** Build a StoredShortcut with defaults matching the Swift initializer. */
export function storedShortcut(
  key: string,
  mods: { command?: boolean; shift?: boolean; option?: boolean; control?: boolean } = {},
): StoredShortcut {
  return {
    key,
    command: mods.command ?? false,
    shift: mods.shift ?? false,
    option: mods.option ?? false,
    control: mods.control ?? false,
  }
}

/** Convert DOM KeyboardEvent key names to Cate's persisted shortcut keys.
 *  With `code` given, the bracket keys are stored unshifted (`[` / `]`) and
 *  Shift stays a flag: a physical Cmd+Shift+] reports key `}`, which would
 *  otherwise never match the `]`+shift default of Next Tab (Phase 13 REQ-002). */
export function normaliseShortcutKey(key: string, code?: string, modifiers?: {shiftKey?:boolean;altKey?:boolean}): string {
  // Shift/Option alter these characters; unmodified non-US keys retain their text.
  if (modifiers?.shiftKey || modifiers?.altKey) {
    if (modifiers.altKey && code === 'Comma') return ','
    if (code === 'Equal') return '='
    if (code === 'Minus') return '-'
    if (code === 'Digit0') return '0'
  }
  if (code === 'BracketLeft' && (key === '[' || key === '{')) return '['
  if (code === 'BracketRight' && (key === ']' || key === '}')) return ']'
  switch (key) {
    case 'Tab': return '\t'
    case 'Enter': return '\r'
    case ' ': return ' '
    case 'Backspace': return 'Backspace'
    case 'Escape': return 'Escape'
    case 'ArrowLeft': return '\u2190'
    case 'ArrowRight': return '\u2192'
    case 'ArrowDown': return '\u2193'
    case 'ArrowUp': return '\u2191'
    default: return key.toLowerCase()
  }
}

const keyNames: Record<string, string> = {
  '=': '+', '-': '−', '\t': 'Tab', '\r': 'Enter', ' ': 'Space', Escape: 'Esc',
  Backspace: 'Backspace', pageup: 'PageUp', pagedown: 'PageDown',
}
const macKeys: Record<string, string> = { Backspace: '⌫', '\r': '↩' }
const arrowNames: Record<string, string> = { '↑': 'Up', '↓': 'Down', '←': 'Left', '→': 'Right' }

/** A disabled binding has no display text. Settings supplies its own empty label. */
export function displayString(s: StoredShortcut, platform: ShortcutPlatform = detectShortcutPlatform()): string {
  if (!s.key) return ''
  const mac = platform === 'darwin'
  const parts: string[] = []
  if (s.control || (!mac && s.command)) parts.push(mac ? '⌃' : 'Ctrl')
  if (s.option) parts.push(mac ? '⌥' : 'Alt')
  if (s.shift) parts.push(mac ? '⇧' : 'Shift')
  if (mac && s.command) parts.push('⌘')
  parts.push((mac ? macKeys : arrowNames)[s.key] ?? keyNames[s.key] ?? s.key.toUpperCase())
  return parts.join(mac ? '' : '+')
}

/** Canonical shortcut-action catalog. Action ids, labels, ordering, and default
 * bindings are derived from this one declaration. A label is a resource key;
 * `shortcutLabel(action)` in shared/i18n/labels turns it into text. */
export const SHORTCUT_DEFINITIONS = {
  newTerminal: { labelKey: 'common:actions.newTerminal', shortcut: storedShortcut('t', { command: true }) },
  newBrowser: { labelKey: 'common:actions.newBrowser', shortcut: storedShortcut('b', { command: true, shift: true }) },
  newEditor: { labelKey: 'common:actions.newEditor', shortcut: storedShortcut('e', { command: true, shift: true }) },
  newAgent: { labelKey: 'common:actions.newAgent', shortcut: storedShortcut('a', { command: true, shift: true }) },
  // Agent UI Redesign REQ-037 AC5: a quick chat on the window you are clicked into,
  // per platform beside the context keys (win32 unbound, as they are).
  quickChat: {
    labelKey: 'common:actions.quickChat', shortcut: storedShortcut(''),
    platforms: { darwin: storedShortcut('k', { command: true, control: true }), linux: storedShortcut('k', { control: true, option: true }) },
  },
  newCanvas: { labelKey: 'common:actions.newCanvas', shortcut: storedShortcut('n', { command: true, shift: true }) },
  // File › New Workspace… and Open Workspace… (Remote Works Like Local REQ-033): the chooser's step and list.
  newWorkspace: { labelKey: 'common:actions.newWorkspace', shortcut: storedShortcut('n', { command: true }) },
  openWorkspace: { labelKey: 'common:actions.openWorkspace', shortcut: storedShortcut('o', { command: true }) },
  closePanel: { labelKey: 'common:actions.closePanel', shortcut: storedShortcut('w', { command: true }) },
  toggleSidebar: { labelKey: 'common:actions.toggleSidebar', shortcut: storedShortcut('b', { command: true }) },
  toggleFileExplorer: { labelKey: 'common:actions.toggleFileExplorer', shortcut: storedShortcut('') },
  toggleSearch: { labelKey: 'common:actions.toggleSearch', shortcut: storedShortcut('f', { command: true, shift: true }) },
  toggleMinimap: { labelKey: 'common:actions.toggleMinimap', shortcut: storedShortcut('m', { command: true, shift: true }) },
  commandPalette: { labelKey: 'common:actions.commandPalette', shortcut: storedShortcut('k', { command: true }) },
  shortcutHelp: { labelKey: 'common:actions.shortcutHelp', shortcut: storedShortcut('h', { command: true, shift: true }) },
  closeWorkspace: { labelKey: 'common:actions.closeWorkspace', shortcut: storedShortcut('') },
  newWorkspaceWindow: { labelKey: 'common:actions.newWorkspaceWindow', shortcut: storedShortcut('') },
  nextCanvas: {
    labelKey: 'common:actions.nextCanvas',
    shortcut: storedShortcut('→', { command: true, option: true }),
    platforms: {
      darwin: storedShortcut('→', { command: true, option: true }),
      win32: storedShortcut('→', { command: true, option: true }),
      linux: storedShortcut('pagedown', { control: true, option: true }),
    },
  },
  previousCanvas: {
    labelKey: 'common:actions.previousCanvas',
    shortcut: storedShortcut('←', { command: true, option: true }),
    platforms: {
      darwin: storedShortcut('←', { command: true, option: true }),
      win32: storedShortcut('←', { command: true, option: true }),
      linux: storedShortcut('pageup', { control: true, option: true }),
    },
  },
  switchWorkspaceWindow: {
    labelKey: 'common:actions.switchWorkspaceWindow',
    shortcut: storedShortcut(''),
    platforms: {
      darwin: storedShortcut('`', { command: true, control: true }),
      win32: storedShortcut('w', { control: true, option: true }),
      linux: storedShortcut('w', { control: true, option: true }),
    },
  },
  zoomIn: { labelKey: 'common:actions.zoomIn', shortcut: storedShortcut('=', { command: true }) },
  zoomOut: { labelKey: 'common:actions.zoomOut', shortcut: storedShortcut('-', { command: true }) },
  interfaceBigger: {
    labelKey: 'common:actions.interfaceBigger',
    shortcut: storedShortcut('=', { command: true, option: true }),
    platforms: {
      darwin: storedShortcut('=', { command: true, option: true }),
      win32: storedShortcut('=', { control: true, shift: true }),
      linux: storedShortcut('=', { control: true, shift: true }),
    },
  },
  interfaceSmaller: {
    labelKey: 'common:actions.interfaceSmaller',
    shortcut: storedShortcut('-', { command: true, option: true }),
    platforms: {
      darwin: storedShortcut('-', { command: true, option: true }),
      win32: storedShortcut('-', { control: true, shift: true }),
      linux: storedShortcut('-', { control: true, shift: true }),
    },
  },
  interfaceReset: {
    labelKey: 'common:actions.interfaceReset',
    shortcut: storedShortcut('0', { command: true, option: true }),
    platforms: {
      darwin: storedShortcut('0', { command: true, option: true }),
      win32: storedShortcut('0', { control: true, shift: true }),
      linux: storedShortcut('0', { control: true, shift: true }),
    },
  },
  zoomReset: { labelKey: 'common:actions.zoomReset', shortcut: storedShortcut('0', { command: true }) },
  // Phase 13 (REQ-001): relabelled only — the ids are stable so stored
  // overrides keep applying (INV-02). Ctrl+Tab opens the MRU switcher.
  focusNext: { labelKey: 'common:actions.focusNext', shortcut: storedShortcut('\t', { control: true }) },
  focusPrevious: { labelKey: 'common:actions.focusPrevious', shortcut: storedShortcut('\t', { shift: true, control: true }) },
  // Phase 13 (REQ-002): Cmd+Escape (Ctrl+Escape on Linux) hands keyboard
  // control back to the canvas from any surface, leaving the window selected.
  releaseToCanvas: { labelKey: 'common:actions.releaseToCanvas', shortcut: storedShortcut('Escape', { command: true }) },
  showRelated: {
    labelKey: 'common:actions.showRelated',
    shortcut: storedShortcut(''),
    platforms: {
      darwin: storedShortcut('r', { command: true, control: true }),
      linux: storedShortcut('r', { control: true, option: true }),
    },
  },
  // Phase 13 (REQ-002): cycle the innermost tab strip. The Linux default avoids
  // Ctrl+Shift+[ / ] so Monaco's fold / unfold keep working there.
  nextTab: {
    labelKey: 'common:actions.nextTab',
    shortcut: storedShortcut(''),
    platforms: {
      darwin: storedShortcut(']', { command: true, shift: true }),
      linux: storedShortcut('pagedown', { control: true }),
      win32: storedShortcut('pagedown', { control: true }),
    },
  },
  previousTab: {
    labelKey: 'common:actions.previousTab',
    shortcut: storedShortcut(''),
    platforms: {
      darwin: storedShortcut('[', { command: true, shift: true }),
      linux: storedShortcut('pageup', { control: true }),
      win32: storedShortcut('pageup', { control: true }),
    },
  },
  markdownPreview: { labelKey: 'common:actions.markdownPreview', shortcut: storedShortcut('v', { command: true, shift: true }) },
  toggleOutline: { labelKey: 'common:actions.toggleOutline', shortcut: storedShortcut('o', { command: true, shift: true }) },
  workspaceConfiguration: { labelKey: 'common:actions.workspaceConfiguration', shortcut: storedShortcut(',', { command: true, option: true }) },
  saveFile: { labelKey: 'common:actions.saveFile', shortcut: storedShortcut('s', { command: true }) },
  zoomToFit: { labelKey: 'common:actions.zoomToFit', shortcut: storedShortcut('1', { command: true }) },
  zoomToSelection: { labelKey: 'common:actions.zoomToSelection', shortcut: storedShortcut('2', { command: true }) },
  zoomToPointer: { labelKey: 'common:actions.zoomToPointer', shortcut: storedShortcut('3', { command: true }) },
  fitToContents: { labelKey: 'canvas:node.controls.fitToContents', shortcut: storedShortcut('4', { command: true }) },
  tidyUp: {labelKey:'canvas:section.tidy',shortcut:storedShortcut('g',{command:true})},
  autoLayout: { labelKey: 'common:actions.autoLayout', shortcut: storedShortcut('') },
  undo: { labelKey: 'common:actions.undo', shortcut: storedShortcut('z', { command: true }) },
  redo: { labelKey: 'common:actions.redo', shortcut: storedShortcut('z', { command: true, shift: true }) },
  deleteNode: { labelKey: 'common:actions.deleteNode', shortcut: storedShortcut('Backspace', { command: true }) },
  // Control+Space is safe while typing; Shift+Space used to swallow ordinary spaces.
  toggleTool: { labelKey: 'common:actions.toggleTool', shortcut: storedShortcut(' ', { control: true }) },
  navigateUp: { labelKey: 'common:actions.navigateUp', shortcut: storedShortcut('↑', { command: true }) },
  navigateDown: { labelKey: 'common:actions.navigateDown', shortcut: storedShortcut('↓', { command: true }) },
  navigateLeft: { labelKey: 'common:actions.navigateLeft', shortcut: storedShortcut('←', { command: true }) },
  navigateRight: { labelKey: 'common:actions.navigateRight', shortcut: storedShortcut('→', { command: true }) },
  panUp: { labelKey: 'common:actions.panUp', shortcut: storedShortcut('↑', { shift: true }) },
  panDown: { labelKey: 'common:actions.panDown', shortcut: storedShortcut('↓', { shift: true }) },
  panLeft: { labelKey: 'common:actions.panLeft', shortcut: storedShortcut('←', { shift: true }) },
  panRight: { labelKey: 'common:actions.panRight', shortcut: storedShortcut('→', { shift: true }) },
  // Context Service (REQ-022): per-platform defaults. `shortcut` is the base
  // (win32: unbound, OQ-18); `platforms` carries the macOS and Linux bindings.
  // Rebindings of these two actions are stored tagged with the platform they
  // were recorded on. The three voice actions (voiceNew, voiceContinue, dictate)
  // follow them with the same per-platform shape: Phase 11 REQ-010 supersedes
  // Phase 7's hold-key note, which kept the voice bindings out of this table.
  contextReadout: {
    labelKey: 'common:actions.contextReadout',
    shortcut: storedShortcut(''),
    platforms: {
      darwin: storedShortcut('e', { command: true, control: true }),
      linux: storedShortcut('e', { control: true, option: true }),
    },
  },
  contextCopy: {
    labelKey: 'common:actions.contextCopy',
    shortcut: storedShortcut(''),
    platforms: {
      darwin: storedShortcut('c', { command: true, control: true }),
      linux: storedShortcut('c', { control: true, option: true }),
    },
  },
  contextFlag: {
    labelKey: 'common:actions.contextFlag',
    shortcut: storedShortcut(''),
    platforms: {
      darwin: storedShortcut('e', { command: true, control: true, shift: true }),
      linux: storedShortcut('e', { control: true, option: true, shift: true }),
    },
  },
  voiceNew: {
    labelKey: 'common:actions.voiceNew', shortcut: storedShortcut(''),
    platforms: { darwin: storedShortcut('v', { command: true, control: true }), linux: storedShortcut('v', { control: true, option: true }) },
  },
  voiceContinue: {
    labelKey: 'common:actions.voiceContinue', shortcut: storedShortcut(''),
    platforms: { darwin: storedShortcut('v', { shift: true, command: true, control: true }), linux: storedShortcut('v', { shift: true, control: true, option: true }) },
  },
  dictate: {
    labelKey: 'common:actions.dictate', shortcut: storedShortcut(''),
    platforms: { darwin: storedShortcut('a', { command: true, control: true }), linux: storedShortcut('a', { control: true, option: true }) },
  },
} as const satisfies Record<string, { labelKey: AppKey; shortcut: StoredShortcut; platforms?: Partial<Record<ShortcutPlatform, StoredShortcut>> }>

export type ShortcutAction = keyof typeof SHORTCUT_DEFINITIONS

/** The platforms a shortcut default can differ on. */
export type ShortcutPlatform = 'darwin' | 'linux' | 'win32'

/** A persisted override of a per-platform action carries the platform it was
 *  recorded on; on any other platform it is ignored (REQ-022 AC4). Overrides
 *  recorded on OTHER platforms ride along in `foreign`, so saving a shortcut on
 *  one machine never deletes a rebinding made on another (GAP-010). */
export interface StoredShortcutOverride extends StoredShortcut {
  platform?: ShortcutPlatform
  foreign?: Partial<Record<ShortcutPlatform, StoredShortcut>>
}

/** Actions the native menu can dispatch into the renderer. Superset of
 *  ShortcutAction — includes a few menu-only items that have no keyboard
 *  binding. */
export type MenuActionId = ShortcutAction | 'reloadWorkspace' | 'manageLayouts' | 'newMap' | 'openMap' | 'newBoard' | 'openBoard' | 'buildExtension'
  | 'navSectionFiles' | 'navSectionChanges' | 'navSectionWindows' | 'navSectionArtifacts' | 'resetSidebarLayout'

/** Browser-panel navigation actions. These are panel-scoped (handled by the
 *  focused BrowserPanel) rather than global shortcuts, so they don't collide
 *  with Monaco keys like Cmd+[ / Cmd+] / Cmd+L. */
export type BrowserShortcutAction = 'reload' | 'reloadHard' | 'back' | 'forward' | 'focusUrl' | 'find'

/** A single global browsing-history entry, deduplicated by URL. Shared across
 *  all workspaces and browser panels so Cate behaves like one browser. */
export interface BrowserHistoryEntry {
  url: string
  title: string
  lastVisited: number // epoch ms
  visitCount: number
}

/** A global bookmark/favorite, deduplicated by URL. */
export interface BrowserBookmark {
  url: string
  title: string
  addedAt: number // epoch ms
}

export interface BrowserCredentialProfile {
  id: string
  appName: 'Google Chrome'
  profileName: string
}

export interface BrowserCredentialSuggestion {
  id: string
  username: string
  origin: string
}

export interface BrowserCredentialProfilesResult {
  directImportSupported: boolean
  secureStorageAvailable: boolean
  profiles: BrowserCredentialProfile[]
  importedCount: number
}

/** One open tab in a browser panel. Every non-start-page tab owns a live guest
 *  while mounted; this record is the persisted restore state. */
export interface BrowserTab {
  id: string
  url: string
  title: string
  /** Favicon URL captured from the page (page-favicon-updated). Absent until the
   *  page reports one; the UI falls back to a globe glyph. */
  favicon?: string
  /** Pinned ("fixed") tabs sort left, render compact, and resist accidental close. */
  pinned?: boolean
}

/** Sentinel URL for the browser start page ("new tab"). Persisted in a browser
 *  tab so a start-page panel survives session restore; never
 *  recorded to history and never passed to the <webview> as src. */
export const BROWSER_NEW_TAB_URL = `${BRAND.pinned.startPageScheme}://newtab`

/** The selected browser tab, if the panel carries a valid current-schema tab
 *  selection. Consumers use this instead of maintaining a parallel URL field. */
export function activeBrowserTab(
  panel: Pick<PanelState, 'tabs' | 'activeTabId'>,
): BrowserTab | undefined {
  return panel.tabs?.find((tab) => tab.id === panel.activeTabId)
}

/** Current URL selector for browser panel state. */
export function browserPanelUrl(
  panel: Pick<PanelState, 'tabs' | 'activeTabId'>,
): string | undefined {
  return activeBrowserTab(panel)?.url
}

/** True when a URL is the browser start-page sentinel. */
export function isStartPageUrl(url: string | undefined | null): boolean {
  return url === BROWSER_NEW_TAB_URL
}

export const SHORTCUT_ACTIONS = Object.keys(SHORTCUT_DEFINITIONS) as ShortcutAction[]

/** Platform-independent base defaults: the pre-existing actions' bindings, and
 *  the Windows (unbound) binding of the per-platform context actions. Use
 *  `defaultShortcutsFor(platform)` for what a platform actually resolves to. */
export const DEFAULT_SHORTCUTS = Object.fromEntries(
  SHORTCUT_ACTIONS.map((action) => [action, SHORTCUT_DEFINITIONS[action].shortcut]),
) as Record<ShortcutAction, StoredShortcut>

/** Actions whose default differs by platform (REQ-022 AC1). */
export const PER_PLATFORM_SHORTCUT_ACTIONS = SHORTCUT_ACTIONS.filter(
  (action) => 'platforms' in SHORTCUT_DEFINITIONS[action],
) as ShortcutAction[]

export function isPerPlatformShortcutAction(action: ShortcutAction): boolean {
  return PER_PLATFORM_SHORTCUT_ACTIONS.includes(action)
}

/** The default binding of `action` on `platform`: the platform entry when the
 *  action has one, else the base default. An absent platform entry means unbound. */
export function defaultShortcutFor(action: ShortcutAction, platform: ShortcutPlatform): StoredShortcut {
  const definition = SHORTCUT_DEFINITIONS[action] as { shortcut: StoredShortcut; platforms?: Partial<Record<ShortcutPlatform, StoredShortcut>> }
  if (definition.platforms) return definition.platforms[platform] ?? storedShortcut('')
  return definition.shortcut
}

export function defaultShortcutsFor(platform: ShortcutPlatform): Record<ShortcutAction, StoredShortcut> {
  return Object.fromEntries(
    SHORTCUT_ACTIONS.map((action) => [action, defaultShortcutFor(action, platform)]),
  ) as Record<ShortcutAction, StoredShortcut>
}

/** The platform this process runs on, shared by main (menu accelerators, guest
 *  hooks) and the renderer (matcher, Settings) so the two can never disagree
 *  (REQ-022 AC3). Honors the `?platform=` dev preview override the renderer's
 *  IS_MAC already uses. */
export function detectShortcutPlatform(): ShortcutPlatform {
  try {
    const fake = new URLSearchParams(location.search).get('platform')
    if (fake === 'darwin' || fake === 'linux' || fake === 'win32') return fake
  } catch { /* no location (main process, tests) */ }
  if (typeof process !== 'undefined' && typeof process.platform === 'string') {
    return process.platform === 'darwin' ? 'darwin' : process.platform === 'win32' ? 'win32' : 'linux'
  }
  if (typeof navigator !== 'undefined') {
    const agent = navigator.userAgent
    if (agent.includes('Mac')) return 'darwin'
    if (agent.includes('Windows')) return 'win32'
  }
  return 'linux'
}

function parseStoredShortcut(value: unknown): StoredShortcut | null {
  if (typeof value !== 'object' || value === null) return null
  const candidate = value as Record<string, unknown>
  if (typeof candidate.key !== 'string') return null
  const legacyBracket = candidate.shift === true && (candidate.key === '{' || candidate.key === '}')
  const key = legacyBracket ? (candidate.key === '{' ? '[' : ']') : candidate.key
  return storedShortcut(key, {
    command: candidate.command === true,
    shift: candidate.shift === true,
    option: candidate.option === true,
    control: candidate.control === true,
  })
}

/** Resolve persisted overrides over the platform's defaults, in every process
 *  from one parser. An override of a per-platform action counts only when it
 *  was recorded on `platform` (REQ-022 AC4). */
export function resolveShortcuts(raw: unknown, platform: ShortcutPlatform = detectShortcutPlatform()): Record<ShortcutAction, StoredShortcut> {
  const shortcuts = defaultShortcutsFor(platform)
  if (typeof raw !== 'object' || raw === null) return shortcuts
  const appliedOverrides = new Map<ShortcutAction, StoredShortcut>()
  for (const action of SHORTCUT_ACTIONS) {
    const entry = (raw as Record<string, unknown>)[action]
    // Older profiles stored section fitting separately, with platform-specific keys.
    const parsed = parseStoredShortcut(entry) ?? (action === 'fitToContents'
      ? platformOverridesOf((raw as Record<string, unknown>).fitSection)[platform]
      : undefined)
    if (!parsed) continue
    let override: StoredShortcut | null = parsed
    if (isPerPlatformShortcutAction(action)) {
      const tagged = entry as { platform?: unknown; foreign?: Record<string, unknown> }
      // Recorded elsewhere: only this platform's own entry, if carried, applies.
      if (tagged.platform !== platform) override = parseStoredShortcut(tagged.foreign?.[platform])
    }
    if (!override) continue
    shortcuts[action] = override
    appliedOverrides.set(action, override)
  }
  // A saved key owns its effective chord. Displacing a default is temporary,
  // so removing the override brings the default back on the next resolution.
  for (const action of SHORTCUT_ACTIONS) {
    const binding = shortcuts[action]
    if (appliedOverrides.has(action) || !binding.key) continue
    for (const override of appliedOverrides.values()) {
      if (override.key !== binding.key || override.shift !== binding.shift || override.option !== binding.option) continue
      const matches = platform === 'darwin'
        ? override.command === binding.command && override.control === binding.control
        : (override.command || override.control) === (binding.command || binding.control)
      if (matches) {
        shortcuts[action] = storedShortcut('')
        break
      }
    }
  }
  return shortcuts
}

/** Every platform's override of a per-platform action held in one stored
 *  entry — the tagged entry itself plus its `foreign` companions. */
export function platformOverridesOf(entry: unknown): Partial<Record<ShortcutPlatform, StoredShortcut>> {
  const out: Partial<Record<ShortcutPlatform, StoredShortcut>> = {}
  if (typeof entry !== 'object' || entry === null) return out
  const tagged = entry as { platform?: unknown; foreign?: Record<string, unknown> }
  for (const platform of ['darwin', 'linux', 'win32'] as const) {
    const own = tagged.platform === platform ? parseStoredShortcut(entry) : null
    const carried = parseStoredShortcut(tagged.foreign?.[platform])
    const shortcut = own ?? carried
    if (shortcut) out[platform] = shortcut
  }
  return out
}

// -----------------------------------------------------------------------------
// Activity / status types
// -----------------------------------------------------------------------------

export type AgentState = 'waitingOnSubAgents' | 'failed' | 'notRunning' | 'running' | 'waitingForInput' | 'finished'

export type TerminalActivity =
  | { type: 'idle' }
  | { type: 'running'; processName: string | null }

export interface GitInfo {
  branch: string
  isDirty: boolean
}

// -----------------------------------------------------------------------------
// File tree
// -----------------------------------------------------------------------------

/** Path to an artifact file or to a folder containing a named workspace item. */
export interface ItemModifiedTimeTarget {
  path: string
  kind: 'artifact' | 'item' | 'board' | 'map'
}

export interface FileTreeNode {
  name: string
  path: string
  isDirectory: boolean
  isExpanded: boolean
  children: FileTreeNode[]
  fileExtension: string
  /** Filesystem modification time for ordinary files, in milliseconds since the Unix epoch. */
  mtimeMs?: number
  /** Optional hint from an opted-in listing. Opening still validates the descriptor. */
  folderTool?: { kind: 'map' | 'board'; name?: string }
}

/** What a file stat reports. `size` and `mtimeMs` tell an editor whether a file changed
 *  since it was read without reading it again; a back end that predates them leaves them out. */
export interface FileStat {
  isDirectory: boolean
  isFile: boolean
  size?: number
  mtimeMs?: number
}

export interface FileSearchResult {
  name: string
  path: string
  /** Path relative to the search root, with forward slashes. */
  relativePath: string
  isDirectory: boolean
  /** Always true — the quick finder matches file names only. Kept for callers. */
  nameMatch: boolean
}

export interface FileSearchOptions {
  /** Hard cap on the number of results returned (default 200). */
  maxResults?: number
}

// -----------------------------------------------------------------------------
// Content search (ripgrep-backed, VS Code-style Search view)
// -----------------------------------------------------------------------------

export interface SearchOptions {
  /** The search query (literal text, or a regex when isRegex is set). */
  query: string
  /** Treat the query as a regular expression (ripgrep/Rust regex syntax). */
  isRegex?: boolean
  /** Case-sensitive match. When false, search is case-insensitive (VS Code default). */
  matchCase?: boolean
  /** Match whole words only. */
  wholeWord?: boolean
  /** Glob patterns to include (e.g. "src/**", "*.ts"). Empty = all files. */
  includes?: string[]
  /** Glob patterns to exclude (e.g. "*.lock", "dist/**"). */
  excludes?: string[]
  /** When true (default), respect .gitignore/.ignore and the project exclusion
   *  set. When false, also search ignored and hidden files (ripgrep
   *  --no-ignore --hidden), like VS Code's "Use Exclude Settings and Ignore
   *  Files" toggle turned off. */
  respectIgnore?: boolean
  /** Hard cap on total matches before the search is truncated (default 5000). */
  maxResults?: number
}

/** Character offset range of a single match within a line's text. */
export interface SearchMatchRange {
  /** 0-based character index where the match starts. */
  start: number
  /** 0-based character index where the match ends (exclusive). */
  end: number
}

/** One rendered line of a search result — either a match line or context line. */
export interface SearchResultLine {
  /** 1-based line number in the file. */
  line: number
  /** The line text (trailing newline stripped, long lines truncated). */
  text: string
  /** Highlight ranges within `text`. Empty array means this is a context line. */
  ranges: SearchMatchRange[]
  /** Shown instead of `:line` for a board or map part, e.g. `Description`. */
  label?: string
}

/** All matches (and surrounding context) for a single file. */
export interface SearchFileResult {
  /** Absolute file path. */
  path: string
  /** Path relative to the search root, with forward slashes. */
  relativePath: string
  /** Match + context lines in ascending line order. */
  lines: SearchResultLine[]
  /** Number of individual matches (submatches) in this file. */
  matchCount: number
  /** A board, card, map or map item, shown by its own title, icon and
   *  location instead of the file name and folder. */
  item?: import('./workspaceSearch').WorkspaceSearchItem
  /** A record of an extension's item, shown by its summary, the extension's
   *  icon and "<record kind> · <item name>". */
  record?: import('./workspaceSearch').WorkspaceSearchExtensionItem
  /** A chat, shown by its title, the chat icon and its location. */
  chat?: import('./workspaceSearch').WorkspaceSearchChat
  /** An artifact, shown by its glyph and label alone: the row itself is the
   *  result, with no lines under it. */
  artifact?: import('./workspaceSearch').WorkspaceSearchArtifact
  /** The location text shown with `item`, `record` or `chat`. */
  itemLocation?: string
}

/** A streamed batch of completed file results for an in-flight search. */
export interface SearchResultBatch {
  searchId: string
  files: SearchFileResult[]
}

/** Final stats for a content search. */
export interface SearchStats {
  /** Total matches found (capped at maxResults). */
  matches: number
  /** Number of files with at least one match. */
  files: number
  /** True if the search stopped early at the result cap. */
  truncated: boolean
  /** True if ripgrep failed. With no `error` text beside it, the window shows
   *  its own "search failed" message. */
  failed?: boolean
}

/** Terminal event for a search — carries final stats and any engine error. */
export interface SearchDoneEvent {
  searchId: string
  stats: SearchStats
  /** Set when the search failed (e.g. invalid regex); results are then empty. */
  error?: string
}

// -----------------------------------------------------------------------------
// Session persistence
// -----------------------------------------------------------------------------

/** In-memory workspace snapshot — the single bridge between the live stores and
 *  the on-disk project files. Every canvas (primary and secondary alike) is just
 *  an entry in `canvases`; every placed panel is a record in `panels`. There is
 *  no special "primary nodes" list — the primary canvas is whichever canvas panel
 *  the dock layout puts in the center zone. */
export interface SessionSnapshot {
  /** Canvas tabs hidden on this computer. */
  closedCanvasIds?: string[]
  workspaceId?: string
  workspaceName: string
  /** Saved `nameIsDefault` marker of the workspace. */
  workspaceNameIsDefault?: boolean
  rootPath: string | null
  /** Dock zone layout state. Missing = empty dock. */
  dockState?: DockStateSnapshot
  /** Every placed panel's record, keyed by panel id — dock-zone panels AND every
   *  canvas's child panels (including each canvas panel itself). Geometry lives
   *  in `canvases`; this carries type/title/filePath/browser tabs/etc. */
  panels?: Record<string, PanelState>
  /** Every canvas's geometry (nodes + viewport + zoom), keyed by canvas panel id,
   *  including the primary/center canvas. */
  canvases?: Record<string, CanvasSnapshot>
  /** See ProjectWorkspaceFile. */
  canvasesEmptied?: true
  /** Machine-local terminal respawn directories, keyed by panel id. Carries the
   *  live working directory so a restored terminal respawns where it was rather
   *  than at the workspace root. Sourced from / saved to session.json. */
  terminalCwds?: Record<string, string>
  /** Git worktree registry (with per-worktree color/label). Persisted so colors
   *  stay stable across restarts instead of being re-assigned round-robin from
   *  the palette, and so panel.worktreeId references still resolve. */
  worktrees?: WorktreeMeta[]
  /** Video Support REQ-015: chosen transcripts by absolute media path. */
  mediaTranscripts?: Record<string, string>
  /** Resolved runtime connection for a remote/WSL workspace (absent ⇒ local).
   *  Persisted so the runtime can be reconnected on restore before any
   *  fs/git/terminal op runs. Mirrors WorkspaceState.connection. */
  connection?: RuntimeConnection
}

/** One remote workspace as an earlier version kept it in `remote-workspaces.json`,
 *  read once, on the first day (Remote Works Like Local Spec §7.5): its full
 *  restore snapshot + reconnect info, keyed by the `cate-runtime://` locator. */
export interface RemoteProjectEntry {
  /** The `cate-runtime://` locator string (this workspace's rootPath). */
  locator: string
  /** Reconnect info, used by ensureWorkspaceRuntime on restore. */
  connection: RuntimeConnection
  /** Full session snapshot to rebuild the canvas/panels on restore. */
  snapshot: SessionSnapshot
}

/** Persisted sidebar arrangement (stored in `sidebar.json`). Keyed by
 *  workspace root paths — workspace IDs are runtime UUIDs and can't be persisted.
 *  Manual order and the active workspace survive a restart. */
export interface SidebarSession {
  /** Workspace root paths in sidebar order. */
  order: string[]
  /** Root path of the active workspace, or '' when none applies. */
  selected: string
}

/** Serialized dock zone state for session persistence. */
export interface DockStateSnapshot {
  zones: WindowDockState
}

/** Dock-window sync payload sent renderer -> main for session persistence.
 *  Deliberately carries NO workspaceId: the workspace a dock window belongs to
 *  is owned by main alone (set at window creation in the registry). A renderer
 *  echo could only ever be the process-local stub id, and overwriting the real
 *  id would silently drop the window from session.json. */
export interface DockWindowSyncState {
  dockState: DockStateSnapshot
  panels: Record<string, PanelState>
  terminalCwds?: Record<string, string>
  canvasStates: Record<string, CanvasLayoutSnapshot>
}

export interface MultiWorkspaceSession {
  version: 2
  selectedWorkspaceIndex: number | null
  workspaces: SessionSnapshot[]
  /** Detached dock windows with full dock layout. */
  dockWindows?: DetachedDockWindowSnapshot[]
}

// -----------------------------------------------------------------------------
// Project-local workspace file (.cooperate/workspace.json) — VCS-friendly, shareable
// -----------------------------------------------------------------------------

export interface ProjectWorkspaceFile {
  version: 1
  name: string
  /** Saved `nameIsDefault` marker of the workspace. Absent in files written before it existed. */
  nameIsDefault?: boolean
  color: string
  dockState?: DockStateSnapshot
  /** Every placed panel's shareable metadata, keyed by panel id — dock-zone
   *  panels AND every canvas's child panels (each canvas panel itself included).
   *  Geometry lives in `canvases`; machine-local facts (worktree tag, working
   *  directory, unsaved scratch content) live in session.json. */
  panels?: Record<string, ProjectPanelRef>
  /** Every canvas's node geometry + viewport, keyed by canvas panel id, including
   *  the primary/center canvas. The primary canvas is identified at restore time
   *  from the dock layout (center zone), not a dedicated field. */
  canvases?: Record<string, CanvasSnapshot>
  /** No canvas has a window because the user closed or moved the ones it had, so
   *  this layout is meant to replace one that had some (issue #220). */
  canvasesEmptied?: true
  /** Video Support REQ-015: the transcript chosen for each media file, both
   *  relative to the workspace root. */
  mediaTranscripts?: Record<string, string>
}

/** Where a browser panel's page runs (Always-On Server REQ-025). */
export type BrowserRunsOn = 'server' | 'device'

export interface ProjectPanelRef {
  /** Terminal preference inside this workspace, relative to its root. */
  workingDirectory?: string
  /** Saved `titleIsDefault` marker of the panel. */
  titleIsDefault?: boolean
  questionSlideoutWidth?: number
  reviewSlideoutWidth?: number
  boardId?: string
  mapId?: string
  artifactId?: string
  type: string
  title: string
  name?: string
  owner?: string | null
  creatorActorId?: string
  requestedActorName?: string
  filePath?: string
  /** Browser panels only: canonical navigation state. */
  tabs?: BrowserTab[]
  activeTabId?: string
  /** Browser panels only: per-panel proxy URL (see PanelState.proxyUrl). */
  proxyUrl?: string
  /** Browser panels only: cookie jar (see PanelState.browserJar). */
  browserJar?: BrowserJar
  /** Browser panels only: where the page runs (Always-On Server REQ-025 AC1);
   *  absent means the server. Only the server is used in this sub-phase. */
  runsOn?: BrowserRunsOn
  /** Browser panels only, with `runsOn: 'device'`: the screen it belongs to;
   *  other screens show it as open there, never a copy (REQ-025 AC2). */
  onlyOn?: string
  /** Document panels only: sub-type discriminator for the viewer. */
  documentType?: 'pdf' | 'docx' | 'image' | 'video' | 'audio'
  /** PDF document panels only: requested initial page, validated by the viewer. */
  initialPage?: number
  /** Media document panels only: playback position in seconds, restored paused (Video Support REQ-006). */
  mediaTime?: number
  /** Media document panels only: captions shown; undefined means on (REQ-006 AC5). */
  captionsOn?: boolean
  /** PDF document panels only: the page-thumbnails strip (PDF Thumbnails REQ-007). Undefined takes the last choice on first load (REQ-008). */
  pdfThumbnails?: 'hidden' | 'docked' | 'popped'
  /** PDF document panels only: the docked strip's width in px (PDF Thumbnails REQ-005, REQ-007). */
  pdfThumbnailsWidth?: number
  /** PDF document panels only: the popped-out page window's layout, grid size and place (PDF Thumbnails REQ-014). */
  pdfPagesWindow?: PdfPagesWindowState
  /** Search panels only: submitted query/options and its last result snapshot. */
  search?: PanelSearchState
  /** Extension panels only: which installed extension + which of its declared
   *  panels this instance renders. Persisted so a restored extension panel
   *  re-binds to its extension instead of coming back as "unavailable". */
  extensionId?: string
  extensionPanelId?: string
  /** Extension panels only: the item shown and the record last landed on. */
  extensionItemId?: string
  extensionRecordId?: string
  outlineOpen?: boolean
  outlineWidth?: number
  /** Outline panels only: stable binding to the editor panel they describe.
   *  Persisted so a restored Outline re-binds to its source editor. */
  sourceEditorPanelId?: string
}

// -----------------------------------------------------------------------------
// Project-local session file (.cooperate/session.json) — ephemeral, gitignored
// -----------------------------------------------------------------------------

export interface ProjectSessionFile {
  /** Canvas tabs hidden on this computer. */
  closedCanvasIds?: string[]
  version: 1
  /** Stable machine-local workspace id, reused across restores so the
   *  main-process workspace list isn't duplicated on renderer reload. */
  workspaceId?: string
  /** Machine-local per-panel facts, keyed by panel id — for every panel in
   *  workspace.json `panels` (canvas children + dock). Carries the worktree tag,
   *  terminal working directory, and unsaved scratch content kept out of the
   *  committed file. */
  panels: Record<string, ProjectSessionPanel>
  /** Detached dock windows (machine-local, not committed). */
  dockWindows?: DetachedDockWindowSnapshot[]
  /** Git worktree registry (id/path/branch/color/label). Machine-local because
   *  the checkouts under `.cooperate/worktrees` are gitignored and personal — kept
   *  here (not in committed workspace.json) so colors/labels survive a restart.
   *  Paths inside the workspace are relative on disk and absolute in memory. */
  worktrees?: WorktreeMeta[]
  /** Resolved runtime connection for THIS workspace on THIS machine. Machine-
   *  local on purpose — a server/wsl choice is the opener's, not the repo's, so
   *  it lives here and never in the VCS-committed workspace.json. Absent ⇒ local. */
  connection?: RuntimeConnection
}

export interface ProjectSessionPanel {
  zoom?: number
  panelId: string
  attachedChat?: boolean
  quickChats?: QuickChatState[]
  attachedChatRatio?: number
  ptyId?: string
  workingDirectory?: string
  unsavedContent?: string
  /** Worktree this terminal panel is tagged with. Machine-local (worktree ids
   *  are runtime uuids), so it lives in session.json, not workspace.json. */
  worktreeId?: string
  /** Agent-CLI session running in this terminal at save time. Machine-local
   *  (session ids reference stores on this machine's runtime host). */
  agentSession?: TerminalAgentSession
  /** Cate-owned coding-agent mission metadata. The initial one-shot launch is
   *  deliberately excluded; restoring may resume a stamped CLI session but
   *  never repeats the original task. */
  codingAgentRun?: CodingAgentRun
}

// -----------------------------------------------------------------------------
// Cate Agent — durable main-agent chats (.cooperate/chats.json)
//
// Pi owns each chat's transcript in its session JSONL. Cate persists only the
// metadata needed to reopen that one session and place it in the UI.
// -----------------------------------------------------------------------------

export type QuickChatSource = Pick<PanelState, 'title' | 'filePath' | 'boardId' | 'mapId' | 'extensionItemId' | 'artifactId' | 'name'>

export interface QuickChatSubject {
  kind: 'file' | 'board' | 'map' | 'extension' | 'artifact' | 'panel' | 'chat'
  id: string
  name: string
  entryId?: string
}

export interface ChatView {
  details: 'hidden' | 'shown'
  width: 'narrow' | 'medium' | 'wide' | 'full'
}

export interface Chat {
  /** A deliberate new session when the earlier history was unavailable. */
  continuedFromChatId?: string
  /** Missing on older chats, which follow the current defaults. */
  view?: ChatView
  timeline?: true
  quickSubject?: QuickChatSubject
  quickOriginPanelId?: string
  quickSource?: {chatId:string; entryId:string; quote:string; instruction:string}
  quickContinueEntryId?: string
  quickContinueAt?: number
  quickOutcome?: {line:string; made?: {kind:string; id:string; name:string}}
  quickProfile?: string
  /** Only set while this panel can resume the chat from its saved session. */
  quickResumePanelId?: string
  archivedAt?: number
  quick?: boolean
  /** The source panel of a quick chat. */
  attachedToPanelId?: string
  /** Human-selected name before this chat has a registered actor. */
  pendingActorName?: string
  /** Worker lifecycle is owned by main; opening this chat must never spawn a process. */
  workerManaged?: boolean
  /** Registered worker identity, retained after completion and panel closure. */
  workerIdentity?: WorkerIdentity
  id: string
  title: string
  /** Last known agent goal, retained when the agent is unavailable. */
  goal?: string
  /** True while `title` is the placeholder the chat was created with (a voice
   *  conversation before its agent sets a goal). Cleared when a title is set. */
  titleIsDefault?: boolean
  createdAt: number
  updatedAt: number
  /** The Pi window showing this chat. Absent means it is not open anywhere.
   *  Voice conversations belong to the Voice view through `voice`, not this. */
  hostPanelId?: string
  /** Original panel of a layout split, so a restore interrupted before layout save can finish. */
  splitFromPanelId?: string
  /** When the last message was sent or received. Recents sort by this, so
   *  opening or closing a window never reorders the list. */
  lastMessageAt?: number
  /** Pinned chats are listed first, by `pinOrder` (lowest first). */
  pinned?: boolean
  pinOrder?: number
  /** Kept from other agents: workspace search never returns it, or its workers, to an agent. */
  private?: boolean
  /** Worktree this chat's agent runs in. Follows the chat between hosts. */
  worktreeId?: string
  /** Per-chat model override. The Cate Agent otherwise uses the global default. */
  model?: CateAgentModelRef
  /** On-disk Pi transcript for this chat's sole main-agent session. */
  sessionFile?: string | null
  /** Present on a voice conversation (Voice Interface §7.5). A chat without it
   *  is a typed chat. */
  voice?: VoiceChatRecord
}

export interface AttachedChatCloseTarget {
  workspaceId: string
  /** Omit to include chats in every window of the workspace. */
  panelIds?: string[]
}

export type AttachedChatCloseResult = { status: 'ok' } | { status: 'busy'; panelId: string }

/** The voice half of a chat record (Voice Interface Requirements §7.5). */
export interface VoiceChatRecord {
  model: { provider: string; id: string }
  /** null for a model that has no thinking levels. */
  thinkingLevel: CodingThinkingLevel | null
  createdVia: 'key' | 'plus'
  lastActiveAt: number
  seenFinishedAt?: number
  overviewAutoOpened: boolean
  summary?: string
  /** Set when Cate quit (or crashed) while this conversation was working. */
  interrupted?: { at: number; lastUserMessage: string }
  /** The last guarded write the voice agent made (REQ-029 c2). */
  lastGuardedCall?: { toolName: string; argsHash: string }
  /** How the last turn ended; `running` while one is under way. A closed
   *  agent is Finished on a card only when its last turn finished (§7.6). */
  lastOutcome?: VoiceLastOutcome
}
export type VoiceLastOutcome = 'running' | 'finished' | 'failed' | 'needs-input' | 'cancelled'

export interface ProjectChatsFile {
  version: 1
  chats: Chat[]
  /** The workspace's watched voice conversation (REQ-021 c3). */
  watchedChatId?: string
}

// -----------------------------------------------------------------------------
// Notification types
// -----------------------------------------------------------------------------

export type TerminalLinkOpenTarget = 'ask' | 'canvas' | 'external'

export type CanvasGridStyle = 'dots' | 'lines' | 'none'

export type NotificationAction =
  | { type: 'focusTerminal'; workspaceId: string; terminalId: string }
  | { type: 'revealInterrupt'; interruptId: string }

// -----------------------------------------------------------------------------
// App settings — mirrors AppSettings.swift with all defaults
// -----------------------------------------------------------------------------

// -----------------------------------------------------------------------------
// Terminal theme data — both built-in presets and user-imported palettes use
// this shape. `theme` mirrors xterm.js's ITheme.
// -----------------------------------------------------------------------------


// -----------------------------------------------------------------------------
// File exclusions — folder/file names hidden in the file explorer by default.
// Serves as the default for the workspace configuration’s excluded-name list.
// -----------------------------------------------------------------------------

export const FILE_EXCLUSIONS: string[] = [
  '.git',
  '.DS_Store',
  '.Trash',
  'node_modules',
  '__pycache__',
  '.npm',
  '.cache',
  '.build',
  '.swiftpm',
  'DerivedData',
  'Pods',
]

/** A sidebar view (left/right rail tabs). */
export type SidebarView = 'workspaces' | 'explorer' | 'git' | 'cateAgent'

/** Which sidebar views live in the left vs. right rail. Persisted in settings. */
export interface SidebarLayout {
  left: SidebarView[]
  right: SidebarView[]
}

/** Version of the telemetry/privacy notice. Bump when the privacy policy
 *  materially changes so every user sees the informational notice once more.
 *  v1 = the old opt-in consent dialog era; v2 = always-on telemetry notice. */
export const TELEMETRY_NOTICE_VERSION = 2

export interface AppSettings {
  optimizationCapture: OptimizationCaptureSettings
  /** Video Support REQ-010: caption text size, app-wide (13 / 15 / 19 / 24 px). */
  captionTextSize: CaptionTextSize
  /** Video Support REQ-010: white-on-black captions in every theme. */
  captionHighContrast: boolean
  /** The speech chain: the Primary first, then the fallbacks in the order they're tried.
   *  Replaced voiceSpeechService + voiceAutoFallback (carried over once, settingsFile.ts). */
  voiceSpeechChain: import('./voice').SpeechChainEntry[]
  /** Whether the person has ever changed the speech chain on this computer. Until they do,
   *  the first speech service set up becomes the Primary (Voice Models Plan §7, Decision 6). */
  voiceSpeechChainChosen: boolean
  /** Show words as you speak (Voice Models Build Spec C-03): dictation types them at the cursor and
   *  voice mode shows them on the recording card. Used only while the Primary can show words; the
   *  choice is kept when it can't. */
  voiceLiveWords: boolean
  voiceModel: { provider: string; id: string } | null
  voiceSendImmediately: boolean
  voiceSoundsEnabled: boolean
  voiceFinishedChime: 'soft' | 'bright' | 'wood'
  voiceInputDeviceId: string | null
  voiceDeckFolded: boolean
  // General
  defaultShellPath: string
  warnBeforeQuit: boolean
  /** Settings › General › Server: other computers may connect to this one
   *  (Always-On Server REQ-029). This computer's own; never sent to or changed
   *  from a joined screen (side D). */
  acceptConnections: boolean
  /** When discarding a worktree, also close its terminal and agent panels. */
  closeWorktreePanelsOnDelete: boolean

  // Appearance
  /** Active unified theme: 'system' (auto light/dark) or a theme id. */
  activeThemeId: ThemeSelection
  /** Theme ids used by 'system' mode for OS light / dark. */
  systemLightThemeId: string
  systemDarkThemeId: string
  /** Where the toolbar's buttons sit, in every workspace and window (REQ-009).
   *  App-wide: never read from workspace configuration. */
  toolbarPosition: ToolbarPosition
  /** User-imported / agent-authored unified themes. */
  customThemes: Theme[]
  editorFontSize: number
  /** CSS font-family for Monaco editor panels. Empty string = built-in default
   *  stack (Menlo, Monaco, "Courier New", monospace). */
  editorFontFamily: string
  /** Global UI zoom for Cate's own chrome (panels, sidebars, editor, terminal),
   *  applied via webFrame.setZoomFactor in every window. 1.0 = 100%. Does not
   *  affect web pages shown in browser panels (those keep their own zoom).
   *  Range 0.5–2.0. */
  uiScale: number
  /** Text scale in tabbed panels. */
  tabTextScale: number
  /** Text scale in canvas panels. */
  canvasTextScale: number
  /** Base font size for Markdown previews. */
  markdownPreviewFontSize: number
  /** Disable Chromium's GPU rasterization (text glyphs included) while leaving
   *  WebGL and GPU compositing on. A workaround for intermittent glyph dropout —
   *  text repainting with random missing characters — caused by GPU glyph-atlas
   *  corruption under this app's GPU load (many xterm WebGL contexts + the
   *  worktree-territory renderer + canvas compositing churn). Off by default
   *  (full GPU). Applied as a command-line switch at launch, so a change only
   *  takes effect after restarting the app. */
  disableGpuRasterization: boolean

  // Canvas
  showMinimap: boolean
  zoomSpeed: number
  /** When enabled, the node that occupies the most visible canvas area is
   *  automatically focused as the user pans/zooms. */
  autoFocusLargestVisibleNode: boolean
  /** Snap panels to the canvas grid while dragging and resizing, so windows
   *  align to a uniform lattice. Hold Alt during a same-window drag/resize to
   *  bypass it (the Alt bypass can't apply to drags between windows, since the
   *  modifier state isn't carried across the cross-window IPC). */
  snapToGrid: boolean
  /** When creating a new panel without an explicit position (Cmd+T, toolbar
   *  click), show the recommendation picker — zoom out and let the user choose
   *  among numbered spots / click anywhere. When off, the best spot is chosen
   *  automatically and the panel is placed immediately. */
  placementPicker: boolean
  /** Paint the soft per-worktree "territory" backgrounds behind panels when a
   *  workspace has multiple git worktrees. Off hides the visualization. */
  showWorktreeTerritory: boolean
  /** REQ-033 (Research §6.3.2, OQ-01): whether `showWorktreeTerritory` is the
   *  user's explicit choice ('on' | 'off') or still the default ('default').
   *  When WebGL2 is unavailable the terrace is off by default; an explicit 'on'
   *  gets the CPU renderer. The auto-disable is never stored as a choice, so the
   *  default applies again when WebGL2 becomes available. */
  worktreeTerritoryChoice: 'default' | 'on' | 'off'

  // Terminal
  terminalFontFamily: string
  terminalFontSize: number
  /** xterm.js scrollback buffer size, in lines. Lower = less memory per terminal. */
  terminalScrollback: number
  /** Vertical wheel-scroll speed multiplier for terminals (xterm scrollSensitivity).
   *  1.0 = xterm default; lower = slower. Range 0.25–3.0. */
  terminalScrollSpeed: number
  /** Minimum contrast ratio enforced between terminal text and its background
   *  (xterm `minimumContrastRatio`). xterm lightens/darkens low-contrast or dim
   *  text until it meets this WCAG ratio, so dim output stays readable on dark
   *  themes. 1 = off (use the theme colors exactly); 4.5 = WCAG AA — the default,
   *  matching VS Code's `terminal.integrated.minimumContrastRatio`. Range 1–21. */
  terminalContrast: number
  /** Blink the terminal cursor. Off by default: each blink forces a GPU draw +
   *  compositor update, so a focused terminal keeps the compositor awake even
   *  when otherwise idle. A steady cursor is still fully visible. */
  terminalCursorBlink: boolean
  /** Treat the macOS ⌥ Option key as Meta in the terminal (xterm macOptionIsMeta).
   *  On (default): ⌥+key sends a Meta/ESC sequence (e.g. ⌥F/⌥B word motion in
   *  readline). Off: ⌥ produces the macOS layout's special characters — e.g.
   *  ⌥⇧- types an em dash (—) — and Meta is sent via the Esc-prefix instead. */
  terminalOptionIsMeta: boolean
  /** Auto-suspend (SIGSTOP) idle background terminals to reduce memory use.
   *  A terminal is suspended after it has been offscreen AND produced no PTY
   *  output for 2 minutes. SIGCONT is sent on focus/interaction. POSIX-only;
   *  no effect on Windows. */
  autoSuspendIdleTerminals: boolean
  /** Enable the `cate` command-line control endpoint. When on, terminals and the
   *  pi agent get a per-workspace CATE_API loopback endpoint + bearer token in
   *  their env so the `cate` CLI can drive Cate (browser, panels, editor, canvas).
   *  When OFF (fail closed): no endpoint is opened and no env is injected, so the
   *  CLI is unreachable — `cate` stays on PATH but only explains how to enable it.
   *  On by default. The trade-off: the token lands in the env of every process
   *  spawned in a terminal, so any of them (e.g. an npm postinstall) could drive
   *  the browser on the user's live session — turn it off to close that.
   *  Existing installs keep the value already written in their settings.json
   *  (the file is seeded with full defaults on first run). */
  cliEnabled: boolean
  /** CLI permission matrix (the grid in Global Settings → Terminal agents): surface × access,
   *  Read observes and
   *  Control acts. Each guards one half of one `cate` command group at
   *  main-process dispatch; when off, those verbs return a stable error naming
   *  the cell. cliEnabled above is the master switch — off, no endpoint exists
   *  and these never come into play. The rows and the method → cell mapping live
   *  in shared/cliPermissions.ts. */
  /** Read half of `cate browser *` — screenshot, snapshot and conditional wait.
   *  Sees whatever the user's live logged-in session is showing. On by default. */
  cliBrowserReadEnabled: boolean
  /** Navigate half of `cate browser *` — open, navigate, back, forward, reload,
   *  tab and viewport changes. These change which page is displayed but cannot
   *  submit anything, and they are how an agent recovers from a bad navigation.
   *  On by default. */
  cliBrowserNavigateEnabled: boolean
  /** Control half of `cate browser *` — click, fill, type, press, eval and the
   *  rest of the acting verbs, which act on the user's live logged-in session.
   *  **Off by default.** Navigation moved to cliBrowserNavigateEnabled above, so
   *  a read-only research posture no longer needs this cell. */
  cliBrowserControlEnabled: boolean
  /** `cate terminal read` — read other terminal panels' screens/scrollback,
   *  which may contain printed secrets. On by default. */
  cliTerminalReadEnabled: boolean
  /** `cate terminal type` / `press` — SEND INPUT to terminal panels. Off by
   *  default: injecting keystrokes into a live shell is a bigger grant than
   *  reading it, so it is a separate opt-in. (Terminal → Control in the matrix;
   *  the key keeps its original name so existing settings.json files apply.) */
  cliTerminalInputEnabled: boolean
  /** `cate panel list` — enumerate open panels across windows (browser rows
   *  carry their url). On by default. */
  cliPanelReadEnabled: boolean
  /** `cate panel create / close / set-title` — add, close and rename panels.
   *  On by default. */
  cliPanelControlEnabled: boolean
  /** Read the active editor panel's file. On by default. */
  cliEditorReadEnabled: boolean
  /** `cate editor open` — open a file in an editor/document panel. On by default. */
  cliEditorControlEnabled: boolean
  /** `cate notify` — post a desktop notification. On by default. */
  cliNotifyEnabled: boolean
  /** Read half of `cate coding-agent *` — list, wait for, inspect, and review workers.
   *  On by default. */
  cliAgentReadEnabled: boolean
  /** Control half of `cate coding-agent *` — create, prompt, apply, keep, discard, and
   *  stop workers. On by default. */
  cliAgentControlEnabled: boolean
  /** Read-only `cate workspace` search, read, outline and status. On by default. */
  cliWorkspaceReadEnabled: boolean
  /** `cate search` — run a web search through the configured provider. Its own
   *  surface rather than a Browser cell (REQ-014): a search makes an outbound
   *  network call on the user's account and costs money per query, which is not
   *  observation of a page. On by default. */
  cliSearchEnabled: boolean
  cliToolsReadEnabled: boolean
  cliToolsControlEnabled: boolean

  // Search
  /** Provider `cate search` uses when `--provider` is not given. Ids come from
   *  the adapter registry (shared/search/providers), never hard-coded here. The
   *  API key is NOT stored in settings.json — it lives encrypted in
   *  search-api-keys.json via safeStorage (REQ-012). */
  searchProvider: string

  // Browser
  browserHomepage: string
  browserSearchEngine: BrowserSearchEngine
  /** Proxy used by browser panels. Empty means a direct connection. */
  browserProxyUrl: string
  /** What a freshly-opened browser panel / new tab loads. */
  browserNewTabBehavior: BrowserNewTabBehavior
  /** Where a Cmd/Ctrl+clicked terminal link opens.
   *  - 'ask': prompt once, with an option to remember the choice.
   *  - 'canvas': reuse/create an in-app browser panel.
   *  - 'external': open in the system default browser.
   *  (Cmd/Ctrl+Shift+click always forces 'external' regardless of this.) */
  terminalLinkOpenTarget: TerminalLinkOpenTarget

  // Sidebar
  showFileExplorerOnLaunch: boolean

  // File Explorer
  /** Show dot files and folders in the Files tree only. */
  fileExplorerShowDotFiles: boolean
  fileExplorerShowModifiedTimes: boolean

  // Notifications (OS-level only)
  notificationsEnabled: boolean
  notifyOnlyWhenUnfocused: boolean

  // Privacy
  /** Highest TELEMETRY_NOTICE_VERSION the user has dismissed the telemetry
   *  notice (WelcomeDialog) for. The notice shows whenever this is below the
   *  current TELEMETRY_NOTICE_VERSION — on first install, and again for every
   *  existing user when the constant is bumped. Informational only — telemetry
   *  does not depend on it. */
  telemetryNoticeAcknowledgedVersion: number

  // Onboarding
  /** Whether the user has finished (or skipped) the first-run guided tour.
   *  Set false to replay it. */
  onboardingCompleted: boolean

  // Updates
  /** Opt in to beta (pre-release / staged) builds. When on, the in-app
   *  auto-updater also considers GitHub pre-releases (e.g. v1.2.0-beta.1) — see
   *  src/main/auto-updater.ts (autoUpdater.allowPrerelease). Off by default, so
   *  stable users and the public website download are never offered betas. */
  betaUpdatesEnabled: boolean

  // Shortcuts
  /** User keyboard-shortcut overrides, keyed by action. Only bindings that
   *  differ from DEFAULT_SHORTCUTS are stored; an entry with an empty key
   *  means the shortcut is disabled. */
  customShortcuts: Partial<Record<ShortcutAction, StoredShortcutOverride>>

  // Agent
  /** The user-pinned default model applied to every new agent chat, or null for
   *  none. Was renderer localStorage (cate.agent.defaultModel.v1) before. */
  agentDefaultModel: CateAgentModelRef | null
  /** Last thinking level selected by the user, applied to new agent chats. */
  agentDefaultThinkingLevel: CodingThinkingLevel | null
  /** Minutes before a retained idle chat releases its Pi process; zero disables. */
  agentSleepMinutes: number
  /** Fold a finished work run (thoughts and tool calls between Pi's replies)
   *  into one line. Off: runs stay open. */
  agentCollapseFinishedWork: boolean
  agentDetailsDefault: ChatView['details']
  agentTextWidth: Exclude<ChatView['width'], 'full'>
  agentTimeline: boolean
  agentTimelineModel: CateAgentModelRef | null

  // Layout
  /** Which sidebar views live in the left vs. right rail. Was renderer
   *  localStorage (cate.sidebarLayout.v3) before. */
  sidebarLayout: SidebarLayout

  // Extensions
  /** Ids of enabled extensions. */
  enabledExtensions: string[]
  /** Catalog index URLs (used in Phase 2). */
  extensionCatalogSources: string[]
  /** Absolute local folders sideloaded for dev. */
  extensionSideloadPaths: string[]
}

export type CaptionTextSize = 'small' | 'medium' | 'large' | 'extraLarge'

export const DEFAULT_SETTINGS: AppSettings = {
  optimizationCapture: DEFAULT_OPTIMIZATION_CAPTURE,
  captionTextSize: 'medium',
  captionHighContrast: false,
  voiceSpeechChain: [{ service: 'deepgram' }],
  voiceSpeechChainChosen: false,
  voiceLiveWords: false,
  voiceModel: null,
  voiceSendImmediately: true,
  voiceSoundsEnabled: true,
  voiceFinishedChime: 'soft',
  voiceInputDeviceId: null,
  voiceDeckFolded: false,
  // General
  // Empty string = auto-detect from $SHELL / platform fallback chain at spawn
  // time (see src/runtime/capabilities/shellResolver.ts). Avoids hardcoding /bin/zsh on Linux,
  // where it commonly isn't installed.
  defaultShellPath: '',
  warnBeforeQuit: false,
  acceptConnections: true,
  closeWorktreePanelsOnDelete: true,

  // Appearance
  activeThemeId: 'cooperate-light',
  systemLightThemeId: 'cooperate-light',
  systemDarkThemeId: 'cooperate-dark',
  toolbarPosition: 'bottom',
  customThemes: [],
  editorFontSize: 12,
  editorFontFamily: '',
  tabTextScale: 1,
  canvasTextScale: 1,
  markdownPreviewFontSize: 13,
  uiScale: 1.0,
  disableGpuRasterization: false,

  // Canvas
  showMinimap: true,
  zoomSpeed: 1.0,
  autoFocusLargestVisibleNode: false,
  snapToGrid: false,
  placementPicker: true,
  showWorktreeTerritory: true,
  worktreeTerritoryChoice: 'default',

  // Terminal
  terminalFontFamily: '',
  terminalFontSize: 13,
  terminalScrollback: 2000,
  terminalScrollSpeed: 1.0,
  terminalContrast: 4.5,
  terminalCursorBlink: false,
  terminalOptionIsMeta: true,
  autoSuspendIdleTerminals: true,
  cliEnabled: true,
  cliBrowserReadEnabled: true,
  cliBrowserNavigateEnabled: true,
  // Off by default (REQ-021). Existing installs generally keep Control enabled:
  // settings.json is seeded with the full defaults on first run and rewritten
  // wholesale by any setSetting, so a seeded install already has `true` on disk.
  cliBrowserControlEnabled: false,
  cliTerminalReadEnabled: true,
  cliTerminalInputEnabled: false,
  cliPanelReadEnabled: true,
  cliPanelControlEnabled: true,
  cliEditorReadEnabled: true,
  cliEditorControlEnabled: true,
  cliNotifyEnabled: true,
  cliAgentReadEnabled: true,
  cliAgentControlEnabled: true,
  cliWorkspaceReadEnabled: true,
  cliSearchEnabled: true,
  cliToolsReadEnabled: true,
  cliToolsControlEnabled: true,

  // Search
  searchProvider: DEFAULT_SEARCH_PROVIDER,

  // Browser
  browserHomepage: '',
  browserSearchEngine: 'google',
  browserProxyUrl: '',
  browserNewTabBehavior: 'startPage',
  terminalLinkOpenTarget: 'ask',

  // Sidebar
  showFileExplorerOnLaunch: false,

  // File Explorer
  fileExplorerShowDotFiles: false,
  fileExplorerShowModifiedTimes: false,

  // Notifications (OS-level only)
  notificationsEnabled: true,
  notifyOnlyWhenUnfocused: true,

  // Privacy notice. Telemetry is always on in packaged builds.
  telemetryNoticeAcknowledgedVersion: 0,

  // Onboarding
  onboardingCompleted: false,

  // Updates
  betaUpdatesEnabled: false,

  // Shortcuts
  customShortcuts: {},

  // Agent
  agentDefaultModel: null,
  agentDefaultThinkingLevel: null,
  agentSleepMinutes: 5,
  agentCollapseFinishedWork: true,
  agentDetailsDefault: 'hidden',
  agentTextWidth: 'medium',
  agentTimeline: true,
  agentTimelineModel: null,

  // Layout — keep in sync with the sidebar's default arrangement.
  sidebarLayout: {
    left: ['workspaces', 'explorer'],
    right: ['git'],
  },

  // Extensions
  enabledExtensions: [],
  // No catalog: extensions are built by the agent and installed with `extension add`
  // (Extensions REQ-048.3). The three keys stay so an older profile's values still
  // load; they only tell which extensions were enabled before (ASSUMPTION-05).
  extensionCatalogSources: [],
  extensionSideloadPaths: [],
}

// -----------------------------------------------------------------------------
// UI state — transient, cosmetic per-machine UI placement (minimap position /
// size). Persisted to `<userData>/ui-state.json` rather than settings.json so
// the user-facing settings file stays focused on preferences. Was renderer
// localStorage before.
// -----------------------------------------------------------------------------

/** PDF Thumbnails REQ-014: a PDF panel's page window, saved with the panel. */
export interface PdfPagesWindowState {
  layout: 'vertical' | 'horizontal' | 'grid'
  /** Grid card width in px, 100–420. */
  size: number
  /** Fit all pages: the grid size follows the window so every page shows (REQ-012 AC6). Absent means off. */
  auto?: boolean
  bounds?: { x: number; y: number; width: number; height: number }
  displayId?: number
}

export type CanvasCorner = 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left'

export interface UIState {
  /** Corner the floating minimap is docked in. */
  minimapCorner: CanvasCorner
  /** Floating minimap size in px. */
  minimapSize: { w: number; h: number }
  /** Corner the minimap toggle button (canvas toolbar) is docked in. */
  minimapButtonCorner: CanvasCorner
  /** PDF Thumbnails REQ-008: the strip as the user last left it, applied to a newly opened PDF. */
  pdfThumbnailsLast: { shown: boolean; width: number }
}

export const DEFAULT_UI_STATE: UIState = {
  minimapCorner: 'bottom-right',
  minimapSize: { w: 200, h: 150 },
  minimapButtonCorner: 'bottom-right',
  pdfThumbnailsLast: { shown: true, width: 168 },
}

// -----------------------------------------------------------------------------
// Panel size constants — derived from the panel registry so the sizes for a
// new panel type are declared in one place. Kept as named exports so existing
// call sites can keep importing them.
// -----------------------------------------------------------------------------

import { PANEL_DEFINITIONS } from './panels'

export const PANEL_DEFAULT_SIZES: Record<PanelType, Size> = Object.fromEntries(
  (Object.keys(PANEL_DEFINITIONS) as PanelType[]).map((t) => [t, PANEL_DEFINITIONS[t].defaultSize]),
) as Record<PanelType, Size>

export const PANEL_MINIMUM_SIZES: Record<PanelType, Size> = Object.fromEntries(
  (Object.keys(PANEL_DEFINITIONS) as PanelType[]).map((t) => [t, PANEL_DEFINITIONS[t].minimumSize]),
) as Record<PanelType, Size>

// Compact sizes used when a panel is dropped onto the canvas from a non-
// canvas-node source (e.g. a tab dragged out of a side/main dock window).
// PANEL_DEFAULT_SIZES sizes fresh windows in their own shells and is too
// large for an in-canvas drop.
export const PANEL_CANVAS_DROP_SIZES: Record<PanelType, Size> = {
  terminal: { width: 520, height: 340 },
  browser: { width: 640, height: 440 },
  editor: { width: 540, height: 420 },
  outline: PANEL_DEFINITIONS.outline.defaultSize,
  canvas: { width: 640, height: 480 },
  cateAgent: { width: 520, height: 440 },
  document: { width: 640, height: 480 },
  extension: { width: 520, height: 360 },
  kanban: { width: 1010, height: 580 },
  map: PANEL_DEFINITIONS.map.defaultSize,
  search: PANEL_DEFINITIONS.search.defaultSize,
  contextReadout: PANEL_DEFINITIONS.contextReadout.defaultSize,
  artifact: PANEL_DEFINITIONS.artifact.defaultSize,
}

// -----------------------------------------------------------------------------
// Zoom constants — from CanvasState.swift
// -----------------------------------------------------------------------------

export const ZOOM_MIN = 0.1
export const ZOOM_MAX = 3.0
export const ZOOM_DEFAULT = 1.0

// =============================================================================
// Pi agent + auth shared types
// =============================================================================

/** Provider category — drives which form the auth UI shows. */
export type AuthProviderKind = 'oauth' | 'apiKey'

export interface AuthProviderDescriptor {
  /** Stable pi-ai provider id (e.g. 'anthropic', 'openai', 'google'). */
  id: string
  /** Display name. */
  name: string
  kind: AuthProviderKind
  /** Hint shown under the input (e.g. where to get a key). */
  helpUrl?: string
}

export type ConnectionMethod = 'oauth' | 'api_key' | 'env' | 'custom'
export type KeyCheckResult = { result: 'saved' | 'rejected' | 'unreachable' | 'cancelled' }
export type KeySaveResult = KeyCheckResult | { ok: false; code: 'write-failed'; messageRef: import('./i18n').MessageRef }
export type KeySaveRequest = { id: string; key: string | null } & Partial<KeyCheckOptions>
export interface KeyCheckOptions { requestId: string; skipCheck?: boolean }

export interface AuthProviderStatus {
  method: ConnectionMethod
  health?: 'ok' | 'needsAttention' | 'unreachable'
  environmentVariable?: string
  id: string
  connected: boolean
  /** Last connect time as ISO string, if known. */
  connectedAt?: string
  /** Where the credential lives. */
  source?: 'oauth' | 'env' | 'config'
}

/** Result of actively verifying that a provider's credential works.
 *  - `ok`         — the credential authenticated (OAuth token minted/refreshed, or a
 *                   live model request succeeded).
 *  - `needsReauth`— the provider rejected the saved sign-in; the user must reconnect.
 *  - `error`      — a live request failed (bad/expired API key, endpoint unreachable, …). */
export type ProviderHealth = 'ok' | 'needsReauth' | 'error'

export interface ProviderVerification {
  id: string
  health: ProviderHealth
  /** Human-readable failure detail for `needsReauth` / `error`. */
  error?: string
}

/** A Cate-managed OpenAI-compatible endpoint (Ollama, LM Studio, vLLM, a
 *  proxy, ...), written to pi's models.json. */
export interface CustomOpenAIProvider {
  /** Stable pi provider id. `custom-openai` is retained for legacy configs. */
  id: string
  /** Friendly name shown in provider settings. */
  name: string
  baseUrl: string
  /** Empty for local servers that ignore auth; pi gets a placeholder. */
  apiKey: string
  /** Chat model ids exposed by the endpoint, e.g. ['llama3.1:8b']; the only ones the agent gets.
   *  May be empty: a server used only for speech. */
  models: string[]
  /** Speech-to-text model ids, chosen in Voice settings; never given to the agent. The ones the
   *  server lists, refreshed from it. */
  speechModels?: string[]
  /** Speech model names typed in the endpoint form, each added only once its check succeeded
   *  (for a server that lists no models). Kept when a later lookup still lists nothing. */
  typedSpeechModels?: string[]
}

export interface CateAgentModelRef {
  endpointName?: string
  method?: ConnectionMethod
  provider: string
  model: string
}

export interface CodingSessionTranscript {
  messages: unknown[]
  lastRespondingModel?: CateAgentModelRef
}

/** A selectable model, derived session-independently from the connected
 *  providers in auth.json (plus the custom OpenAI endpoint in models.json). */
export interface CodingModelDescriptor {
  method?: ConnectionMethod
  endpointName?: string
  /** Pi's model-specific supported levels, available without starting a session. */
  thinkingLevels?: CodingThinkingLevel[]
  provider: string
  /** Model id passed to pi (e.g. `claude-sonnet-4-6`). */
  id: string
  /** Human label for the picker (pi's model name, falling back to the id). */
  label: string
  contextWindow: number
  reasoning: boolean
}

/** Slash command exposed by pi — a skill, prompt template, or extension cmd. */
export interface CodingSlashCommand {
  name: string
  description?: string
  source: 'extension' | 'prompt' | 'skill'
  /** Absolute path to the file that defines this command (if any). */
  path?: string
  /** Where it lives — user-installed vs. shipped with a package. */
  scope?: 'user' | 'project' | 'temporary'
  /** Whether the file is editable/deletable by the user (true for files under
   *  ~/.pi/agent, false for things shipped inside packages). */
  editable?: boolean
}

export interface CodingCreateOptions {
  panelId: string
  attachedChat?: true
  /** Physical panel hosting the asking chat; panelId remains the stable session key. */
  askerPanelId?: string
  workspaceId: string
  cwd: string
  /** Actor requesting the process; absent only for first-party human UI opens. */
  callerActorId?: string
  /** Optional unique display name requested when this pi actor is first created. */
  actorDisplayName?: string
  /** The chat's saved name, given to its agent when the agent has no goal yet. */
  goal?: string
  model?: CateAgentModelRef
  /** Resume an existing pi session file (jsonl). When set, pi will load it
   *  on start instead of creating a fresh session. */
  sessionFile?: string
  /** The window holds the chat's only copy: its agent ended during the first
   *  message, before Pi wrote anything. When `sessionFile` doesn't exist, start
   *  afresh instead of refusing. A missing file is refused in every other case. */
  startIfUnwritten?: boolean
  /** Locator of the WORKSPACE this session belongs to, which may differ from
   *  `cwd` when the panel is pinned to a worktree. Main resolves the workspace's
   *  trust state from this to decide whether project MCP config (`.mcp.json` /
   *  `.pi/mcp.json`) may be honoured — those files are repo-controlled and can
   *  start local commands (GHSA-8769-jp52-985f). Absent ⇒ treated as untrusted. */
  workspaceRoot?: string
  /** Set for a voice conversation: main loads the `cate-voice` extension, sets
   *  this thinking level before the first prompt and skips the global default
   *  (REQ-020 c3, c6). */
  voice?: {
    thinkingLevel: CodingThinkingLevel | null
    lastGuardedCall?: { toolName: string; argsHash: string }
    /** The chat's project root, for the interrupted marker and the summary. */
    rootPath: string
    chatId: string
  }
}

/** Disk invalidation after a Pi tool. Omitted paths means reconcile all open
 *  documents in this workspace/runtime (e.g. after a shell command). */
export interface AgentFilesChangedEvent {
  workspaceId: string
  runtimeId: string
  paths?: string[]
}

/** Pi agent events forwarded from main to renderer. We keep the shape loose
 *  since pi's event union is large and may evolve — renderer narrows by `type`. */
export interface CodingEventEnvelope {
  panelId: string
  event: {
    type: string
    [key: string]: unknown
  }
}

/** Pi's reasoning levels (mirrors `ThinkingLevel` from pi-agent-core). */
export type CodingThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/** Cate-local status of a user message submitted during an active Pi run. */
export type SteeringDeliveryStatus = 'sending' | 'queued' | 'delivered' | 'cancelled' | 'failed'

/** Image attachment sent alongside a prompt/steer/followUp. Data is raw base64
 *  (no `data:` prefix) so pi can forward it verbatim as `ImageContent`. */
export interface CodingImageAttachment {
  data: string
  mimeType: string
  /** Optional filename, kept around so the renderer can display a chip. */
  fileName?: string
  /** Video Support REQ-028: the workspace file the image came from (a captured
   *  frame); its thumbnail in the thread opens it. Absent for other images. */
  path?: string
}

/** Snapshot of pi's session stats — fed from `get_session_stats`. */
export interface CodingSessionStats {
  sessionFile?: string
  sessionId?: string
  userMessages: number
  assistantMessages: number
  toolCalls: number
  toolResults: number
  totalMessages: number
  tokens: {
    input: number
    output: number
    cacheRead: number
    cacheWrite: number
    total: number
  }
  cost: number
  contextUsage?: {
    tokens: number | null
    contextWindow: number
    percent: number | null
  }
}

/** Pi RPC session state snapshot. */
export interface CodingRpcState {
  model: { id: string; provider: string; name?: string; contextWindow?: number; reasoning?: boolean } | null
  thinkingLevel: CodingThinkingLevel
  isStreaming: boolean
  isCompacting: boolean
  steeringMode: 'all' | 'one-at-a-time'
  followUpMode: 'all' | 'one-at-a-time'
  sessionFile?: string
  sessionId?: string
  sessionName?: string
  autoCompactionEnabled: boolean
  messageCount: number
  pendingMessageCount: number
}

/** Pi extension UI request — forwarded verbatim through agent:event so the
 *  renderer can render an in-panel dialog. Dialog methods expect a reply via
 *  CODING_UI_RESPONSE; fire-and-forget methods don't. */
export interface CodingExtensionUIRequest {
  id: string
  method: 'select' | 'confirm' | 'input' | 'editor' | 'notify' | 'setStatus' | 'setWidget' | 'setTitle' | 'set_editor_text'
  [key: string]: unknown
}

export interface CodingExtensionUIResponse {
  id: string
  resolution?: 'accept' | 'decline' | 'cancel'
  /** `notes` holds one typed note per question, aligned with `choices`; `text` stays the merged form. */
  answer?: { text?: string; choices?: string[][]; notes?: string[] }
  value?: string
  confirmed?: boolean
  cancelled?: boolean
}

/** A pi session file on disk, parsed enough to populate the chat sidebar. */
export interface CodingSessionListEntry {
  /** Absolute path to the .jsonl file. */
  path: string
  /** Pi session id (UUID from header). */
  id: string
  /** Display title — explicit session_info.name when set, otherwise
   *  derived from the first user message. */
  title: string
  /** True iff title came from `set_session_name`. */
  named: boolean
  /** Cwd recorded in the header (so we can filter by workspace). */
  cwd: string
  /** Header timestamp (ISO). */
  createdAt: string
  /** File mtime (ISO). */
  updatedAt: string
  /** Best-effort count of pi `message` entries. */
  messageCount: number
  /** Last `model_change` entry recorded in the session, if any. Used to
   *  restore the chat's prior model selection on resume. */
  lastModel?: { provider: string; model: string }
}

/** OAuth UI events forwarded to renderer during a login flow. */
export type OAuthFlowEvent =
  | { type: 'auth'; url: string; instructions?: string }
  | { type: 'deviceCode'; userCode: string; verificationUri: string; intervalSeconds?: number; expiresInSeconds?: number }
  | { type: 'progress'; message: string }
  | { type: 'prompt'; promptId: string; message: string; placeholder?: string; allowEmpty?: boolean }
  | { type: 'select'; promptId: string; message: string; options: Array<{ id: string; label: string }> }
  | { type: 'manualCode'; promptId: string }
  | { type: 'done' }
  | { type: 'error'; message: string; messageRef?: import('./i18n').MessageRef }

// -----------------------------------------------------------------------------
// Performance profiler (CATE_PERF=1) — shared between main sampler and the
// renderer HUD.
// -----------------------------------------------------------------------------

export interface PerfProcSample {
  type: string
  pid: number
  /** percentCPUUsage since last sample (relative to one core; may exceed 100). */
  cpu: number
  /** working-set memory in MB. */
  memMB: number
}

export interface PerfSnapshot {
  /** Sampling window in ms; all rates below are per-second. */
  windowMs: number
  focused: boolean
  totalCpu: number
  procs: PerfProcSample[]
  spawnsPerSec: Record<string, number>
  ipc: Array<{ channel: string; kbPerSec: number; callsPerSec: number }>
  terminal: { kbPerSec: number; chunksPerSec: number }
}

export interface PerfCpuSnapshot {
  /** Monotonic main-process clock, in milliseconds. */
  sampledAt: number
  procs: Array<{ pid: number; type: string; seconds: number }>
}

export type { CateAgentLifecycle, CateAgentLifecycleState, CodingStopResult } from '../agent/main/agentLifecycle'

export type InterruptSource = 'ask_user' | 'extension-dialog' | 'cate-ask' | 'terminal-hook' | 'notify' | 'system' | 'worker-return' | 'external-tool'
export type InterruptReason = 'question' | 'authorize' | 'disambiguate-goal' | 'disambiguate-input' | 'acquire' | 'inform'
  | 'escalate' | 'stalled' | 'human-took-over' | 'join-request' | 'claim-return-request' | 'comment-reply'
export type InterruptTier = 'timeSensitive' | 'active' | 'passive'
export type InterruptState = 'pending' | 'answered' | 'declined' | 'cancelled' | 'expired' | 'replied'
export type InterruptResolution = 'accept' | 'decline' | 'cancel' | 'timeout' | 'reply'

/** `choices` are the answer values (what the asker receives). `choiceLabels`, when present, is the
 *  parallel list of display labels for host-authored choices; absent means the value is shown as is. */
/** `choiceIcons`, when present, is the parallel list of icon names the asker gave: every choice has one (Extensions REQ-001.4). */
export type SourceServerQuestion = import('./actionSchema').McpSourceDeclaration & { extensionTitle: string; sourceId: string }
export interface SourceFileQuestion {
  kind?: 'spreadsheet' | 'records-file' | 'markdown-folder' | 'document'
  title: string
  extensionTitle: string
  formats: string[]
  readDescription: string
  changeDescription: string
  /** Files the agent thinks are the one, likeliest first. In a record they are full, real paths main checked. */
  suggestions?: string[]
}
/** `choiceDetails` and `choiceRecommended`, when present, are parallel to `choices`: the one-line reason the
 *  asker gave for each choice ('' for none), and the ones it recommends. */
export interface InterruptQuestion { text: string; file?: SourceFileQuestion; serverSource?: SourceServerQuestion; choices?: string[]; choiceLabels?: import('./i18n').MessageRef[]; choiceIcons?: string[]; choiceDetails?: string[]; choiceRecommended?: boolean[]; multi?: boolean; modelPicker?: CodingModelDescriptor[]; suggestedModel?: string }

export interface Interrupt {
  id: string                                   // uuid
  actor: { id: string; displayName: string; kind: 'agent' | 'human'; color: string }   // the Phase 3 redacted triple, nothing more
  workspaceId: string
  surfaceId?: string                           // the concerned panel; required for 'acquire'
  askerPanelId?: string                        // the chat panel or terminal the asker runs in
  source: InterruptSource
  reason: InterruptReason
  blocking: boolean                            // true for every ask; false for 'notify'
  reversibility: 'reversible' | 'irreversible' // meaningful for 'authorize'; 'reversible' otherwise
  tier: InterruptTier                          // derived (REQ-002), never supplied
  affordances: { accept?: boolean; decline?: boolean; cancel?: boolean }   // absent = unavailable; {} for terminal-hook and notify records; { cancel: true } for escalation records (amended by D-28)
  narrative?: string
  sourceCard?: string
  /** Durable board identity for question routing after its window is reopened. */
  sourceBoardId?: string
  /** Reopen target retained when the concerned panel is closed. */
  concernedWindow?: Pick<WindowPanelReport, 'type' | 'title' | 'url' | 'filePath' | 'boardId' | 'mapId' | 'browserJar'>
  recipientActorId?: string
  mergedActors?: ActorAttribution[]
  mergedFrom?: string[]
  mergedInto?: string
  suppressed?: boolean
  deferredUntil?: number
  payload: { questions: InterruptQuestion[] } | { site: string; panelId: string }
    | { message: string; cardId?: string; boardId?: string; mapId?: string; handoffCursor?: string; idleMinutes?: number; nodeId?: string; commentKey?: string; replyToKey?: string }
    | { escalation: { summary: string; cardId?: string; boardId?: string; fromActorId: string } }
    | { panelId: string; initialClaim?: boolean } | { boardId: string; boardName: string } | { mapId: string; mapName: string }
    /** An agent asks for control of an extension's item (Extensions REQ-041). */
    | { itemId: string; itemName: string; extensionId: string; recordPlural: string }
    /** A caller with no chat asks to install or replace an extension (Extensions REQ-007.8). */
    | { extensionApproval: import('./extensionData').ExtensionApproval }
    | { toolApproval: import('./externalTools/types').ToolApproval }
    | { toolQuestion: import('./externalTools/types').ToolQuestion }
  timeoutMs?: number                           // only if the asker asked
  onTimeout?: 'proceed' | 'abandon' | 'escalate'
  createdAt: number; firstSurfacedAt?: number; resolvedAt?: number; seenAt?: number
  state: InterruptState
  resolution?: InterruptResolution
  /** `notes` holds one typed note per question, aligned with `choices`; `text` stays the merged form. */
  answer?: { text?: string; choices?: string[][]; notes?: string[]; toolApproval?: import('./externalTools/types').ToolApprovalAnswer }
  answeredBy?: string                          // the human session key; never an actor id
  /** Internal durable intent for recovering an interrupted human participation approval. */
  joinApproval?: { answeredBy: string; applied: boolean }
  /** `close`: its quick chat was closed while it waited (a Stop that closes the chat). */
  cancelledBy?: 'human' | 'stop' | 'close' | 'restart' | 'asker-exit' | 'agent'
  dialogId?: string                            // Pi's extension_ui_request id, for 'ask_user' / 'extension-dialog'
  terminalId?: string                          // for 'terminal-hook'
}

/** Transient question draft shared across answering windows; never persisted. */
export interface InterruptAnswerDraft { selected: string[][]; texts: string[]; modelTouched: boolean }

/** What a screen shows about control of a workspace (Always-On Server REQ-020,
 *  REQ-021; Build Spec C-16). */
export interface WorkspaceControlView {
  /** This screen's changes go through: nothing about control shows. */
  inControl: boolean
  /** The screen in control, by its computer's name; null: nothing shows. */
  holderName: string | null
  /** This screen had control and another took it. */
  lost: boolean
}

/** The server's settings as a window with a joined workspace in front shows
 *  them (Always-On Server REQ-026; main/serve/joinedSettings.ts). */
/** Your name and colour for a joined workspace: the server's (Always-On Server, Q-23);
 *  not reachable: nothing to show, the row read-only. */
export type ServedIdentityAnswer = { reachable: true; displayName: string; color: string } | { reachable: false }

/** An extension installed on a joined server, as its Settings list shows it (Parked 30 B). */
export interface ServedExtension { id: string; name: string; icon: string | null; whenToUse: string }
/** A joined server's external tool, as its Settings list shows it: never its keys. */
export interface ServedExternalTool { id: string; name: string; icon?: string; enabled: boolean; addedBy?: string; galleryId?: string }
/** A joined server's Extensions and External tools lists, read only on a screen. */
export type ServedListsAnswer = { reachable: true; extensions: ServedExtension[]; externalTools: ServedExternalTool[] } | { reachable: false }

export interface ServedSettingsView {
  workspaceId: string
  serverId: string
  /** The server as the marks name it: its computer name, else the address. */
  serverName: string
  /** The server's S and D-override values (last seen, when not `reachable`). */
  values: Partial<AppSettings>
  /** This computer's overrides of the server's D-override settings. */
  overrides: Partial<AppSettings>
  /** The server answers now; when not, its S settings are shown read-only. */
  reachable: boolean
  /** The server's CoOperate keeps these items of the workspace's settings for a screen
   *  (Remote Works Like Local REQ-037, REQ-038): its wallpapers, its saved website sign-ins.
   *  False: an older server, said plainly; nothing of this computer's is used in its place. */
  serves?: { wallpapers: boolean; signIns: boolean }
}

/** What a save of the server's settings.json from a joined screen did (GAP-B5):
 *  its S keys that changed were applied; the others stay as the server has them.
 *  `server-only`: a D or D-override key, changed at the server itself (the server
 *  switch among them); `not-served`: an S key each computer still keeps for
 *  itself; `refused`: a value the server didn't accept; `unknown`: no such setting. */
export interface ServedSettingsFileSave {
  applied: string[]
  notApplied: Array<{ key: string; reason: 'server-only' | 'not-served' | 'refused' | 'unknown' }>
}

/** A change of a workspace's control, for the windows showing `rootPath`. */
export interface WorkspaceControlEvent {
  rootPath: string
  view: WorkspaceControlView
}

/** A download's state, for the asking window's notice (Remote Works Like Local REQ-041, C-52):
 *  `progress` once it has taken ~2 s, then `done` (only after a `progress`) or `failed`. */
export interface FileDownloadState {
  id: string
  phase: 'progress' | 'done' | 'failed'
  /** The file's name. */
  file: string
  /** The computer it comes from, as the marks name it ('' when unknown). */
  server: string
  /** A failure's side: `source`, the file's computer stopped answering; `here`, this computer couldn't save it. */
  cause?: 'source' | 'here'
}

/** How Download… ended: saved at `path`, or not (canceled in the dialog or by Cancel, failed,
 *  or a file of this computer, which has nothing to download). */
export type FileDownloadResult = { ok: true; path: string } | { ok: false; reason: 'canceled' | 'failed' | 'local' }
