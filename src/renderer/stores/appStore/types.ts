// =============================================================================
// App Store — type definitions (state + actions interfaces).
// =============================================================================

import type { StoreApi } from 'zustand'
import type {
  WorkspaceState,
  WorkspaceInfo,
  PanelState,
  TerminalAgentSession,
  BrowserJar,
  BrowserTab,
  Point,
  Size,
  DockZonePosition,
  WorktreeMeta,
  RemoteConnectSpec,
  RuntimeConnection,
  RuntimePhase,
  PanelSearchState,
} from '../../../shared/types'
import type { CodingAgentLaunch, CodingAgentRun } from '../../../shared/codingAgentRuns'

// -----------------------------------------------------------------------------
// Panel placement — specifies where a newly created panel should go
// -----------------------------------------------------------------------------

export type PanelPlacement =
  /** `canvasPanelId` pins the create to a SPECIFIC canvas (the one the toolbar /
   *  right-click menu / drop originated from). Without it, placement routes to
   *  the workspace's primary canvas — correct for session restore and auto
   *  creates, but wrong for an interactive create on a secondary/nested canvas.
   *  `size` pins the node's size (used by layout restore to reproduce the saved
   *  geometry exactly); without it the panel type's default size is used.
   *  `focus: false` adds the node WITHOUT focusing it or moving the viewport —
   *  for background creates (Cate Agent terminals). An off-view unfocused node
   *  is culled, so a creator that needs it mounted (a terminal booting its pty)
   *  must keep it exempt itself (see useVisibleNodeIds' alwaysMount). */
  | {
      target: 'canvas'
      position?: Point
      canvasPanelId?: string
      size?: Size
      focus?: boolean
      /** Bring the node into view when it has to land outside it. Defaults to
       *  `focus`; a user's own pin that must not take focus sets it alone, as `'pan'`. */
      reveal?: boolean | 'pan'
      /** Prefer the exact position when clear, without snapping. */
      exact?: boolean
      /** Opaque affinity: automatic creates sharing this value stack together. */
      placementGroupId?: string
      placementBatch?: { id: string; index: number }
      /** Renderer-only notification after the canvas node is actually placed. */
      onPlaced?: (panelId: string, nodeId: string) => void
    }
  /** `stackId` docks the panel as a new tab in a SPECIFIC stack (the one the
   *  user is working in — e.g. the focused pane of a split). Without it the
   *  panel lands in the zone's default stack. A stale stackId falls back to the
   *  zone (dockPanel handles that). */
  | {
      target: 'dock'
      zone: DockZonePosition
      stackId?: string
      /** Split `stackId` and put the panel in the new half on this side. */
      split?: 'right' | 'bottom'
      /** False: add the tab without bringing it to the front (background creates). */
      focus?: boolean
      /** Renderer-only notification after the panel is docked. */
      onDocked?: (panelId: string) => void
    }
  | { target: 'auto'; focus?: boolean } // default: canvas
  /** No global routing — caller (e.g. canvas-node mini-dock) will place the
   *  panel itself into a private DockStore. The panel is added to the
   *  workspace.panels record only. */
  | { target: 'none' }

// -----------------------------------------------------------------------------
// Store interface
// -----------------------------------------------------------------------------

export interface AppStoreState {
  workspaces: WorkspaceState[]
  selectedWorkspaceId: string
  /** Phase of the built-in LOCAL runtime daemon (a process-wide singleton, so
   *  it's global rather than per-workspace). Drives the local loading blocker.
   *  `null` until seeded at init. */
  localRuntimePhase: RuntimePhase | null
  /** Per-workspace reload counter. Bumped when a workspace's layout is rebuilt
   *  from disk (reload / hydrate), so the main shell can remount and respawn its
   *  terminals cleanly. Defaults to 0 for any workspace not present here. */
  reloadEpochs: Record<string, number>
}

export interface AppStoreActions {
  // Workspace management
  addWorkspace: (name?: string, rootPath?: string, id?: string, connection?: RuntimeConnection, nameIsDefault?: boolean) => string
  selectWorkspace: (id: string) => Promise<void>
  /** Switch to the workspace `offset` steps away in list order, wrapping around
   *  both ends. No-op with fewer than two workspaces. Backs the next/previous
   *  workspace shortcuts. */
  switchWorkspaceByOffset: (offset: number) => Promise<void>
  /** `userClose`: the person closed it (nothing more to forget: the saved session holds only
   *  what is open). `leaveWork`: a joined workspace, left as on quit; its server's terminals and
   *  chats go on. */
  removeWorkspace: (id: string, userClose?: boolean, leaveWork?: boolean, removedInMain?: boolean) => void

  // Panel creation — each adds a PanelState to the workspace AND places it
  createTerminal: (
    workspaceId: string,
    initialInput?: string,
    position?: Point,
    placement?: PanelPlacement,
    cwd?: string,
    codingAgentLaunch?: CodingAgentLaunch,
    requestedActorName?: string,
    spawnedAgent?: boolean,
  ) => string
  createBrowser: (workspaceId: string, url?: string, position?: Point, placement?: PanelPlacement, proxyUrl?: string, jar?: BrowserJar) => string
  createEditor: (workspaceId: string, filePath?: string, position?: Point, placement?: PanelPlacement, initial?: { markdownPreview?: boolean }) => string
  setEditorOutline: (workspaceId: string, panelId: string, changes: Pick<PanelState, 'outlineOpen' | 'outlineWidth'>) => void
  createDiffEditor: (workspaceId: string, filePath: string, diffMode: 'staged' | 'working', position?: Point, placement?: PanelPlacement) => string
  createCanvas: (workspaceId: string, position?: Point, placement?: PanelPlacement) => string
  createCateAgent: (workspaceId: string, position?: Point, placement?: PanelPlacement) => string
  createKanban: (workspaceId: string, boardId?: string, position?: Point, placement?: PanelPlacement) => string
  createMap: (workspaceId: string, mapId?: string, position?: Point, placement?: PanelPlacement) => string
  createArtifact: (workspaceId: string, artifactId: string, position?: Point, placement?: PanelPlacement) => string
  createDocument: (workspaceId: string, filePath?: string, documentType?: 'pdf' | 'docx' | 'image' | 'video' | 'audio', position?: Point, placement?: PanelPlacement, page?: number) => string
  createSearch: (workspaceId: string, initial: PanelSearchState, position?: Point, placement?: PanelPlacement) => string
  /** Context Service REQ-028: the pinned debug readout panel. */
  createContextReadout: (workspaceId: string, position?: Point, placement?: PanelPlacement) => string
  /** Open an extension-hosted panel on the canvas. `extensionPanelId` selects
   *  which panel from the extension's manifest. `title` defaults to the panel
   *  id when omitted (a title-resolver can fill the manifest label later). */
  createExtensionPanel: (workspaceId: string, extensionId: string, extensionPanelId: string, position?: Point, placement?: PanelPlacement, title?: string,
    /** The item the panel shows, and the record to land on (Extensions REQ-014). */
    item?: { itemId?: string; recordId?: string | null }) => string

  // Sweep orphaned canvases and tabs, then add a canvas only if the center dock
  // zone is completely empty. A center zone with tabs and no canvas is fine.
  ensureCenterCanvas: (workspaceId: string, mode?: 'live') => void

  // Panel management
  closePanel: (workspaceId: string, panelId: string) => void
  setPanelQuickChats: (workspaceId: string, panelId: string, chats: NonNullable<PanelState['quickChats']>) => void
  setPanelAttachedChat: (workspaceId: string, panelId: string) => void
  setPanelAttachedChatRatio: (workspaceId: string, panelId: string, ratio: number | undefined) => void
  updatePanelTitle: (workspaceId: string, panelId: string, title: string) => void
  /** An extension panel was asked to land on a record (Extensions REQ-014.3). */
  setPanelExtensionRecord: (workspaceId: string, panelId: string, recordId: string | null) => void
  updatePanelName: (workspaceId: string, panelId: string, name: string) => void
  updatePanelWorkerIdentity: (workspaceId: string, panelId: string, identity: import('../../../shared/types').WorkerIdentity) => void
  updatePanelRequestedActorName: (workspaceId: string, panelId: string, name: string) => void
  updatePanelOwner: (workspaceId: string, panelId: string, owner: string | null) => void
  /** Replace the creation sentinel exactly once, immediately after an actor-created panel is added. */
  initializePanelCreatorActorId: (workspaceId: string, panelId: string, creatorActorId: string) => void
  /** Apply a title that came from the running process (xterm OSC 0/1/2). Skips
   *  the update if the user has manually renamed the tab. */
  updatePanelTitleFromAgent: (workspaceId: string, panelId: string, title: string) => void
  /** User-initiated rename. Marks the panel as user-overridden so OSC updates
   *  no longer fight the chosen name. */
  renamePanelByUser: (workspaceId: string, panelId: string, title: string) => void | Promise<void>
  updateBrowserActiveTabUrl: (workspaceId: string, panelId: string, url: string) => void
  /** Browser panels only: persist the sole navigation authority. */
  updatePanelTabs: (workspaceId: string, panelId: string, tabs: BrowserTab[], activeTabId: string) => void
  /** Browser panels only: set/clear the per-panel proxy. Pass undefined to
   *  revert the panel to the shared (direct) browser session. */
  updatePanelProxy: (workspaceId: string, panelId: string, proxyUrl?: string) => void
  /** Move a browser panel between cookie jars. Reached only from the panel's
   *  own chrome — no CLI verb calls this (REQ-028). */
  updatePanelJar: (workspaceId: string, panelId: string, jar: BrowserJar) => void
  updatePanelFilePath: (workspaceId: string, panelId: string, filePath: string) => void
  updatePanelSearch: (workspaceId: string, panelId: string, search: PanelSearchState) => void
  setPanelDirty: (workspaceId: string, panelId: string, dirty: boolean) => void
  setPanelZoom: (workspaceId: string, panelId: string, zoom: number) => void
  /** Video Support REQ-006: a media panel's saved position and captions setting. */
  setPanelMedia: (workspaceId: string, panelId: string, patch: { mediaTime?: number; captionsOn?: boolean }) => void
  /** PDF Thumbnails REQ-007 AC2: the only writer of a PDF panel's strip state and width. */
  setPanelPdfThumbnails: (workspaceId: string, panelId: string, patch: { pdfThumbnails?: 'hidden' | 'docked' | 'popped'; pdfThumbnailsWidth?: number; pdfPagesWindow?: import('../../../shared/types').PdfPagesWindowState }) => void
  setPanelMarkdownPreview: (workspaceId: string, panelId: string, preview: boolean) => void
  setPanelUnsavedContent: (workspaceId: string, panelId: string, content: string | undefined) => void
  setPanelInitialChat: (workspaceId: string, panelId: string, chatId: string) => void
  setPanelReopenedReadOnly: (workspaceId: string, panelId: string, readOnly: boolean) => void
  setPanelAgentSession: (workspaceId: string, panelId: string, session: TerminalAgentSession | null) => void
  setPanelCodingAgentLaunch: (workspaceId: string, panelId: string, launch: CodingAgentLaunch | undefined) => void
  setPanelCodingAgentRun: (workspaceId: string, panelId: string, run: CodingAgentRun | undefined) => void
  addPanel: (workspaceId: string, panel: PanelState) => void
  removePanelRecord: (workspaceId: string, panelId: string) => void

  // Helpers
  getWorkspace: (id: string) => WorkspaceState | undefined
  selectedWorkspace: () => WorkspaceState | undefined

  // Workspace operations
  setWorkspaceRootPath: (wsId: string, rootPath: string) => Promise<boolean>
  connectRemoteWorkspace: (wsId: string, spec: RemoteConnectSpec) => Promise<boolean>
  /** Probe + connect from the stored connection. `origin: 'form'` marks a
   *  connect from the Connect form (first connect or Edit): until it has
   *  connected once this session, a failure to reach the server shows can't
   *  reach with no automatic retry (phase 23 REQ-006 AC5). While main is
   *  retrying on its own, this is Reconnect now. `origin: 'restore'` (a reload
   *  or a switch) shows a state main already holds instead of probing (REQ-002 AC3). */
  ensureWorkspaceRuntime: (wsId: string, opts?: { origin?: 'form' | 'restore' }) => Promise<boolean>
  /** Cheap relaunch of an existing connection — for a disconnected/unreachable
   *  runtime. Remote/WSL re-probe via runtime:ensure; a local workspace
   *  relaunches the built-in daemon via runtime:retry-local. */
  retryRuntime: (wsId: string) => Promise<boolean>
  /** Explicit clean install of the runtime daemon, then connect. The entry
   *  action of the `missing` phase — the only action that installs. */
  installRuntime: (wsId: string) => Promise<boolean>
  /** The single writer of a workspace's runtime phase. Called ONLY by the
   *  RUNTIME_STATUS broadcast — the main process is the sole authority for the
   *  phase (it probes the connection step by step). The connect/ensure/install/
   *  delete actions never set it themselves. */
  setWorkspaceRuntimePhase: (wsId: string, phase: RuntimePhase, error?: string | { message?: string; messageRef?: import('../../../shared/i18n').MessageRef } | null) => void
  /** Apply a whole RUNTIME_STATUS event (phase, reason, reconnect times, set-up
   *  details, server info) to the workspace using its runtime. An event older
   *  (lower `seq`) than what the workspace holds is ignored. */
  applyRuntimeStatus: (wsId: string, event: import('../../../shared/types').RuntimeStatusEvent) => void
  /** Save a server workspace's connection (its identity and addresses, Always-On
   *  Server REQ-004) in main and the session. */
  saveServerConnection: (wsId: string, connection: import('../../../shared/types').RuntimeConnection) => Promise<boolean>
  /** Whether an address reaches this workspace's server (REQ-004 AC3, AC4). */
  checkServerAddress: (wsId: string, address: import('../../../shared/types').ServerAddress) => Promise<import('../../../shared/types').ServerAddressCheck>
  /** Add a checked address to a server workspace, after the known ones (REQ-004 AC3). */
  addServerAddress: (wsId: string, address: import('../../../shared/types').ServerAddress) => Promise<boolean>
  /** Remove {{appName}} from this workspace's server (phase 23 REQ-007): deletes
   *  the copies connecting computers made, for every open workspace on that
   *  server. `reason: 'unreachable'`: nothing changed (show the C-10 notice). */
  removeFromServer: (wsId: string) => Promise<import('../../../shared/types').RuntimeServerActionResult>
  /** Update {{appName}} on this workspace's server (phase 23 REQ-021): copy this
   *  computer's server program and reconnect that server's workspaces. */
  updateServer: (wsId: string) => Promise<import('../../../shared/types').RuntimeServerActionResult>
  /** Running terminals and agent chats on this workspace's server (REQ-021 AC3:
   *  Update asks first when either is above zero). */
  /** Running terminals and agent chats on the workspace's server; null when it
   *  couldn't be told (then Update asks anyway, REQ-021 AC3). */
  serverActivity: (wsId: string) => Promise<import('../../../shared/types').RuntimeServerActivity | null>
  /** Set the global LOCAL runtime phase (drives the local loading blocker).
   *  Written by the RUNTIME_STATUS handler for LOCAL events + the init seed. */
  setLocalRuntimePhase: (phase: RuntimePhase) => void
  setWorkspaceColor: (wsId: string, color: string) => void
  renameWorkspace: (wsId: string, name: string) => void
  closeAllPanels: (wsId: string, restoredPanelIds?: ReadonlySet<string>, reason?: 'workspace') => void
  /** Increment a workspace's reload epoch so the main shell remounts and
   *  respawns its terminals after a from-disk layout rebuild. */
  bumpReloadEpoch: (wsId: string) => void
  /** Remove every panel currently living on one canvas (dispose terminals, drop
   *  their records, empty the canvas store) without touching the rest of the
   *  workspace. Used by layout restore to replace a single canvas's contents. */
  clearCanvas: (wsId: string, canvasPanelId: string) => void
  reorderWorkspaces: (fromIndex: number, toIndex: number) => void
  addAdditionalRoot: (wsId: string, rootPath: string) => void
  removeAdditionalRoot: (wsId: string, rootPath: string) => void

  // Parallel Work (git worktrees) — see ParallelWorkTab.tsx
  ensurePrimaryWorktree: (wsId: string) => void
  /** Seed the worktree registry from a persisted session, merging by path so a
   *  saved color/label/id wins over anything a background sync already
   *  discovered. Used on restore (see session.ts) to keep colors stable. */
  hydrateWorktrees: (wsId: string, list: WorktreeMeta[]) => void
  /** Video Support REQ-015: choose (or with null, forget) a media file's transcript. */
  setMediaTranscript: (wsId: string, mediaPath: string, transcriptPath: string | null) => void
  /** Restore the saved choices (replaces them). */
  hydrateMediaTranscripts: (wsId: string, map: Record<string, string>) => void
  upsertWorktree: (wsId: string, wt: WorktreeMeta) => void
  removeWorktree: (wsId: string, worktreeId: string) => void
  setWorktreeColor: (wsId: string, worktreeId: string, color: string) => void
  setWorktreeLabel: (wsId: string, worktreeId: string, label: string | undefined) => void
  setPanelWorktreeId: (wsId: string, panelId: string, worktreeId: string | undefined) => void
  /** Re-spawn a terminal panel's PTY in a new working directory and re-tag its
   *  worktree. Disposes the live terminal and bumps `ptyEpoch` so TerminalPanel
   *  re-creates the shell rooted at `cwd`. Used by the worktree chip switcher. */
  respawnPanelTerminal: (wsId: string, panelId: string, cwd: string, worktreeId: string | undefined) => void

  // Cross-window sync: merge metadata from main-process broadcast
  mergeWorkspaceInfos: (infos: WorkspaceInfo[]) => void
}

export type AppStore = AppStoreState & AppStoreActions

export type AppSet = StoreApi<AppStore>['setState']
export type AppGet = StoreApi<AppStore>['getState']
