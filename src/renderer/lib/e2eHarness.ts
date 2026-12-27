import { openWorkspaceChooser } from '../chooser/chooserStore'
import { downloadToThisComputer } from './download'
import type { SettingsTarget } from '../settings/settingsSections'
import { workspaceConfigFor, useWorkspaceConfigStore } from '../stores/workspaceConfigStore'
import { useNavigatorStore } from '../nav/navigatorStore'
import { relationsSnapshot } from '../stores/showRelatedStore'
import { requestPointerSnapshot } from '../stores/requestPointerStore'
import { browserLivePagesSnapshot } from '../stores/browserLivePageStore'
import { voiceController, voiceKeyDeliveries } from '../voice/voiceRuntime'
import { useVoiceModeStore } from '../../agent/renderer/voice/voiceStore'
import { watchedChatId } from '../../agent/renderer/voice/watched'
import { getNodeDockStore } from '../panels/nodeDockRegistry'
import { createBrowserTabBeside, panelStack } from './workspace/panelStack'
import { voiceMicLive } from '../voice/recorder'
import { observeVoiceSounds } from '../voice/tones'
import { installE2EAnimationStyle } from './e2eAnimations'
import { useAgentOverviewStore } from '../stores/agentOverviewStore'
import { aggregateAgentStatus } from '../../shared/agentStatus'
import type { AgentOverview, AgentStatus } from '../../shared/agentOverview'
// E2E test harness — exposes a tiny inspect/seed API on window.__cateE2E
// when the app is launched with CATE_E2E=1.
//
// Why a harness: drag tests need deterministic seed (1-2 nodes at known
// positions, known zoom) and assertions against canvas-space state. Driving
// the UI for setup is brittle; reaching into stores is reliable.

import { useAppStore } from '../stores/appStore'
import { useServerUpdateStore } from '../stores/serverUpdateStore'
import { workspaceRuntime } from './workspace/workspaceRuntime'
import { awaitWorkspaceSync } from './workspace/workspaceSync'
import { isStartWorkspace } from './workspace/startWorkspace'
import { connectSpecForTarget } from './sshTarget'
import { holdRejoinReopen } from '../panels/BrowserPicture'
import { defaultSwitcherEnv, useSwitcherStore } from '../canvas/switcher/switcherStore'
import { buildSwitcherItems } from './canvas/switcherItems'
import { switcherRowData } from './canvas/switcherRows'
import { rowContextFor } from './canvas/switcherRowContext'
import { useUIStore, type SidebarView } from '../stores/uiStore'
import { getOrCreateCanvasStoreForPanel, isCanvasCameraAnimating } from '../stores/canvasStore'
import { gitStatusStore, type GitWorktreeEntry } from '../stores/gitStatusStore'
import { useDragStore } from '../drag/store'
import { useSearchStore } from '../stores/searchStore'
import { useWindowPanelStore } from '../stores/windowPanelStore'
import { getLastReveal } from './editor/editorReveal'
import { useCaptureStore } from '../context/captureStore'
import { contextActionDispatchCount } from '../context/actions'
import { documentPageReaders, editorSelectionReaders, kanbanSelectionReaders, searchChoiceReaders } from '../context/readers'
import * as monaco from 'monaco-editor'
import { openFileAsPanel } from './fs/fileRouting'
import { getActivePanelId, setActivePanel } from './activePanel'
import { getCanvasOpsById, resolvePanelLocation } from './workspace/canvasAccess'
import { applyTheme } from './themeManager'
import { BUILT_IN_THEMES } from '../../shared/themes'
import { terminalRegistry } from './terminal/terminalRegistry'
import { terminalStartupState as terminalStartupStateOf } from './terminal/terminalStartupState'
import type { ActorAttribution, AgentState, Point, WindowPanelInfo, WorktreeMeta } from '../../shared/types'
import { activeDockPanelId } from '../../shared/collectPanelIds'
import { getOrCreateWorkspaceDockStore, getWorkspaceDockStore } from './workspace/dockRegistry'
import { useSettingsStore } from '../stores/settingsStore'
import { useStatusStore } from '../stores/statusStore'
import { bodyClassRefCount } from './dom/bodyClassRefcount'
import { __forceWebGL2Available } from '../canvas/worktree/territoryCapability'
import { parseCodingAgentId, type CodingAgentRunSnapshot } from '../../shared/codingAgentRuns'
import { codingAgentSnapshot } from './agent/codingAgentDriver'
import type { AgentHookMode } from '../../shared/agentHookModes'
import { movePanelToNewWindow } from './workspace/movePanelToNewWindow'
import {
  browserGuestReady,
  browserGuestText,
  handleBrowserMethod,
} from './browser/browserDriver'
import { subscribeAgentCursor, type AgentCursorEvent } from './browser/agentCursor'
import { useChatsStore } from '../stores/chatsStore'
import { useCodingStore, type CodingMessage } from '../../agent/renderer/codingStore'
import { directAgentKey, ensureDirectChatSession } from '../../agent/renderer/directChatSession'
import { useCateAgentStore } from '../../agent/renderer/agentChatStore'
import { open as openWorkspaceSearchSurface } from '../workspaceSearch/entryPoint'
import type { WorkspaceSearchResult } from '../../shared/workspaceSearch'
import { lastContextMenuLabels } from './contextMenuDiagnostics'
import { findFilePanel } from './fs/filePanelLookup'
import { openChat } from './agent/openChat'
import { deleteChat } from '../../agent/renderer/deleteChat'
import { showNavSection, showWorkspaceList } from '../nav/navActions'
import { useNavStore } from '../nav/navStore'
import { openExtensionItemAsUser } from '../extensions/openExtensionItem'

/** Serializable snapshot of the search store for e2e assertions. */
export type EditorSelectTarget =
  | { line: number; column: number }
  | { startLine: number; startColumn: number; endLine: number; endColumn: number }

export interface SearchSnapshot {
  query: string
  isRegex: boolean
  matchCase: boolean
  wholeWord: boolean
  includes: string
  excludes: string
  respectIgnore: boolean
  optionsExpanded: boolean
  status: string
  searchId: string | null
  truncated: boolean
  error: string | null
  fileCount: number
  filePaths: string[]
  totalMatches: number
  dismissedFiles: number
  dismissedLines: number
}

declare global {
  interface Window {
    __cateE2E?: {
      relations(): ReturnType<typeof relationsSnapshot>
      requestPointers(): ReturnType<typeof requestPointerSnapshot>
      browserLivePages(): ReturnType<typeof browserLivePagesSnapshot>
      ready: true
      perfState(): { viewportOffset: Point; selection: string[]; minimapOpen: boolean; worktreeCount: number }
      perfConfigure(options: { minimapOpen: boolean; territoryVisible?: boolean }): void
      perfAddTab(nodeId: string): string
      /** Seed a panel's agent state in the status store (Phase 10 design-parity captures of the status glow). */
      seedAgentState(panelId: string, state: AgentState): void
      /** Switch the canvas tool (Phase 10 cursor specs). */
      setCanvasTool(tool: 'select' | 'hand'): void
      /** Outstanding holders of a refcounted body class (Phase 10: no stranded gesture class). */
      bodyClassRefCount(cls: string): number
      /** Force the terrace's WebGL2 probe (REQ-033 T-E-031); null restores the real answer. */
      forceWebGL2Available(value: boolean | null): void
      pauseState(): Promise<import('../../shared/teams').PauseState>
      activeCanvasPanelId(): string | null
      selectedWorkspaceId(): string
      agentOverview(actorId: string): AgentOverview | undefined
      panelStatus(panelId: string): AgentStatus
      createTerminal(point: Point): string
      createCodingAgentTerminal(point: Point): string
      createCateAgent(point: Point): Promise<string>
      /** A Pi Agent panel the way the canvas UI makes one: no chat and no session until the user sends. */
      createCateAgentPanel(point: Point): string
      /** Open the right sidebar on one view (Phase 9.2 E2E: the right-sidebar Pi chat). */
      showRightSidebarView(view: 'cateAgent'): void
      seedCateAgentChat(point: Point, messages: CodingMessage[], selectedModel?: { provider: string; model: string }): { panelId: string; nodeId: string; chatId: string }
      setCateAgentChatMessages(chatId: string, messages: CodingMessage[]): void
      /** Context Service (Phase 7.2, T-E-038/039): the chat's thread as the
       *  store holds it — user rows carry the full prompted text. */
      cateAgentChatMessages(chatId: string): CodingMessage[]
      /** The chat a Pi panel is showing, or null while it shows the new-chat composer. */
      activeCateAgentChatId(panelId: string): string | null
      /** The chat's sidebar title (REQ-038: derived from the typed text). */
      cateAgentChatTitle(chatId: string): string | null
      /** Point a chat at a Pi session file (what Pi would report after its first turn). */
      cateAgentSetSessionFile(chatId: string, sessionFile: string): void
      /** Drop the chat's renderer transcript and hydrate it again through
       *  `ensureDirectChatSession` → `loadSessionTranscript` (REQ-037 AC4). */
      cateAgentReopenChat(chatId: string): Promise<number>
      /** Open a chat the way the chat list does: reveal it, or a new Pi window (Navigation Consolidation phase 1). */
      openChat(chatId: string, asTab?: boolean): Promise<string | null>
      /** Every chat of the selected workspace with the window showing it. */
      chatList(): Array<{ id: string; title: string; hostPanelId: string | null; voice: boolean; lastMessageAt: number | null }>
      /** Delete chat… from the chat list. */
      deleteChat(chatId: string): Promise<void>
      actorCapabilityGrant(holderActorId: string, capability: 'spawn' | 'terminate' | 'observe' | 'task', targetActorId?: string): Promise<void>
      actorCapabilityRevoke(holderActorId: string, capability: 'spawn' | 'terminate' | 'observe' | 'task', targetActorId?: string): Promise<void>
      actorActivitySet(actorId: string, activity: 'active' | 'idle'): Promise<void>
      actorColorSet(actorId: string | undefined, color: string): ReturnType<Window['electronAPI']['actorSetColor']>
      actorTargetSet(actorId: string, panelId: string): Promise<void>
      forceReleasePanel(panelId: string): Promise<{ ok: boolean; code?: string; message?: string }>
      actorConfirmResponseSet(confirmed: boolean): Promise<void>
      /** Create a browser panel the way the canvas UI does — no cate.* call —
       *  so it lands in the authenticated jar (REQ-027). Returns the panelId,
       *  which is what the CLI needs; pair with nodeForPanel for the node. */
      createBrowser(point: Point, url?: string): string
      navigateBrowser(panelId: string, url: string): Promise<void>
      /** True once the panel's guest exists and has finished loading. This
       *  bypasses the CLI intentionally so security-boundary tests can inspect
       *  a human-owned authenticated panel without inventing a human CLI actor. */
      browserReady(panelId: string): Promise<boolean>
      /** Read text from the browser guest directly through the renderer bridge,
       *  never through cate.browser.* or an actor session. */
      browserText(panelId: string, selector: string): Promise<string | null>
      watchAgentCursor(panelId: string): void
      agentCursorEvents(panelId: string): AgentCursorEvent[]
      driveBrowserWithActor(
        panelId: string,
        method: string,
        args: Record<string, unknown>,
        actor: ActorAttribution,
      ): Promise<{ ok: boolean; result?: unknown; error?: string }>
      createEditor(point: Point): string
      createCanvasPanel(point: Point): string
      selectRelationWindows(ids: string[]): void
      createRelationResource(type: 'map' | 'kanban', point: Point, mapId?: string): string
      loadLockedPair(first: string, second: string): void
      nodes(): { id: string; panelId: string; origin: Point; size: { width: number; height: number }; selected: boolean; active: boolean }[]
      /** The active canvas's sections, copied: name, canvas bounds and member window ids. */
      sections(): { id: string; name: string; bounds: { x: number; y: number; w: number; h: number }; memberNodeIds: string[] }[]
      zoom(): number
      /** Phase 13 §7.5: the active canvas camera. */
      viewport(): { zoom: number; offset: Point; containerSize: { width: number; height: number } }
      /** True while any active-canvas camera tween has a pending frame. */
      cameraAnimating(): boolean
      /** Available items before opening the switcher (including live dock tabs). */
      switcherItemCount(): number
      /** Phase 13 §7.5: the switcher's state, or null when closed. */
      switcher(): { open: boolean; overlayShown: boolean; highlight: number; items: Array<{ key: string; nodeId: string; panelId: string; title: string; locator: string }>; scale: number } | null
      /** Phase 13 §7.5: a canvas's MRU item keys (the active canvas by default). */
      mru(canvasPanelId?: string): string[]
      /** Phase 13 E2E seeding: add an editor as a dock tab of a canvas node's stack. */
      addEditorTab(nodeId: string): string
      /** Make a canvas window split-root: a new browser panel is docked as a split
       *  beside the window's root tab stack (Window Relations DGAP-006). Returns
       *  the browser's panelId. */
      splitNodeWithBrowser(nodeId: string, url?: string, edge?: 'left' | 'right' | 'top' | 'bottom'): string
      /** Phase 13 E2E seeding: a context readout window (no switcher items). */
      createReadoutWindow(point: Point): string
      /** Phase 13 E2E seeding: open a browser tab through the panel's controller. */
      browserNewTab(panelId: string, url?: string): string | null
      browserSelectTab(panelId: string, tabId: string): boolean
      browserTabs(panelId: string): { tabs: Array<{ id: string; url: string; title: string }>; activeTabId: string | null }
      setZoom(z: number, exact?: boolean): void
      /** Exercise render-scale invariants beyond the normal canvas zoom limits. */
      setVisualTestZoom(z: number): void
      resetViewport(): void
      /** Set the canvas viewport offset (canvas-space pan), for driving a pan
       *  sweep deterministically from a test (the windowless e2e harness doesn't
       *  reliably route wheel-pan to the canvas). */
      setViewport(offset: Point): void
      /** Move a node's origin in the canvas store — drives the same per-frame
       *  geometry-rebuild + redraw path a live node-drag does, without depending
       *  on synthetic mouse drag working in the hidden window. */
      moveNode(nodeId: string, origin: Point): void
      /** Phase 9.2 E2E: size a canvas node (e.g. a Pi panel at its 360px minimum). */
      resizeNode(nodeId: string, size: { width: number; height: number }): void
      /** Close every panel in the selected workspace (clears the canvas between
       *  perf scenarios so node counts/layout don't accumulate). */
      clearCanvas(): void
      /** Make the workspace's canvas the visible centre tab. Specs that open the
       *  REAL repo as their workspace inherit whatever dock layout previous runs
       *  persisted into <root>/.cate, and every editor those runs opened pushes
       *  the canvas out of view — so a spec that needs to see the canvas has to
       *  ask for it rather than assume it. Returns false when no canvas exists. */
      showCanvas(): boolean
      addWorkspace(name?: string, rootPath?: string, id?: string): string
      /** Close a workspace as the person does (its panels, then the workspace; forgotten from recents). */
      removeWorkspace(id: string): void
      /** Close the window's workspace with its layout saved, as File > Close Workspace
       *  does, and leave the window empty. A joined workspace's work stays on its server. */
      closeWorkspace(): Promise<void>
      workspaceList(): Array<{ id: string; name: string; color: string; rootPath: string }>
      /** A workspace's saved connection (a server's identity and addresses, Always-On Server REQ-004). */
      workspaceConnection(id: string): import('../../shared/types').RuntimeConnection | null
      /** Design checks of the connection card (Always-On Server C-1, C-2): show
       *  `status` on a workspace's card as main would send it, and a chosen
       *  update's stage (null forgets it). */
      showRuntimeStatus(id: string, status: import('../../shared/types').RuntimeStatus): void
      showServerUpdateStage(id: string, stage: import('../stores/serverUpdateStore').ServerUpdateStage | null, block?: import('../stores/serverUpdateStore').ServerUpdateBlock): void
      /** A new editor in a dock zone of this window (default the centre). */
      createDockEditor(zone?: 'left' | 'right' | 'bottom' | 'center'): string
      /** A new canvas as a tab in this window's centre, as New Canvas makes one. */
      createDockCanvas(): string
      setNavigatorPoppedOut(poppedOut: boolean): void
      panelForFile(filePath: string): string | null
      panelIdsOfType(type: string): string[]
      selectWorkspace(id: string): Promise<void>
      /** The Workspace Chooser over this window, as its ways in open it (Remote Works Like Local REQ-026). */
      openWorkspaceChooser(): void
      /** Download… of a file of a workspace on a server, as its menus' item runs it, so the
       *  driver can show the download notice (Remote Works Like Local REQ-041; C-52). */
      downloadToThisComputer(locator: string, workspaceId?: string): Promise<void>
      /** Panel types present in a workspace (defaults to the selected one). Used
       *  by the workspace-trust spec to assert that a repo-supplied
       *  process-bearing panel never materializes. */
      panelTypes(wsId?: string): string[]
      panelIdentity(panelId: string): { title: string; name?: string; owner: string | null; creatorActorId: string } | null
      /** Panel ids whose authoritative routing-union owner is a dock window.
       *  Detached-window tests wait on this instead of racing the change-driven
       *  report debounce or accepting the source window's stale transfer row. */
      dockWindowPanelIds(): string[]
      /** Read-only routing acknowledgement broadcast by main after discovery. */
      windowPanelRoutes(): Array<Pick<WindowPanelInfo, 'panelId' | 'workspaceId' | 'ownerWindowId' | 'ownerWindowType'>>
      namePanel(panelId: string, name: string): void
      detachPanel(panelId: string): Promise<boolean>
      /** Seed N worktrees on the selected workspace (index 0 = primary, keyed by
       *  the workspace root) WITHOUT a real on-disk repo: writes UI metadata
       *  (id/color/label) and injects a pinned live `git worktree list` so the
       *  worktree terrace / minimap outlines render. Returns the seeded records. */
      seedWorktrees(specs: { color: string; label?: string }[]): { id: string; path: string; color: string }[]
      /** Tag a terminal/agent node's panel with a worktree id (the real path,
       *  flowing through CanvasNode → setNodeActiveWorktree). Returns false if the
       *  node has no resolvable panel. */
      tagNodeWorktree(nodeId: string, worktreeId: string): boolean
      /** Inspect the worktree-terrace pipeline for perf-test assertions: how many
       *  live worktrees, how many nodes are tagged, how many distinct groups they
       *  form, and whether the GL (vs CPU-fallback) territory backend is active. */
      worktreeDebug(): {
        liveWorktrees: number
        metaWorktrees: number
        taggedNodes: number
        distinctGroups: number
        glActive: boolean
      }
      /** Resolve the PTY id backing a terminal node (null until the PTY spawns). */
      terminalPtyId(nodeId: string): string | null
      /** Diagnose a terminal that did not become ready without changing its wait budget. */
      terminalStartupState(nodeId: string): {
        ready: boolean
        panelId: string
        ptyId: string | null
        error: string | null
        hasEntry: boolean
      }
      /** Write raw data to a terminal node's PTY (e.g. a flooding command). */
      writeTerminal(nodeId: string, data: string): boolean
      /** Plain text currently held by a terminal's active xterm buffer. */
      terminalText(nodeId: string): string | null
      /** The xterm grid of a node's active terminal panel. */
      terminalSize(nodeId: string): { cols: number; rows: number } | null
      terminalTextForPanel(panelId: string): string | null
      setCodingAgentHookMode(agentId: string, mode: AgentHookMode): boolean
      codingAgentInvoke(
        ownerPanelId: string,
        method: 'create' | 'inspect' | 'send' | 'stop' | 'wait',
        args: Record<string, unknown>,
      ): Promise<{ ok: boolean; result?: unknown; error?: string }>
      codingAgentRuns(ownerPanelId: string): CodingAgentRunSnapshot[]
      nodeForPanel(panelId: string): string | null
      /** Point the selected workspace at a real directory (registers it as an
       *  allowed root) so content search has files to scan. */
      setWorkspaceRoot(rootPath: string): Promise<boolean>
      /** Connect the selected workspace to a remote host, as the Connect form does.
       *  The host `cate-e2e-loopback` is a second runtime on this machine (main/ipc/runtime.ts). */
      connectRemoteWorkspace(spec: import('../../shared/types').RemoteConnectSpec): Promise<boolean>
      /** Add a workspace for a server and connect it as the Connect form does, from the
       *  address the person types (`[user@]host[:port]`). Used by the app driver's `connect`. */
      connectRemoteTarget(args: { target: string; remotePath: string; keyPath?: string }): Promise<{ workspaceId: string; ok: boolean }>
      /** A workspace's runtime phase as the UI reads it (workspaceRuntime): `local`,
       *  `connecting`, `connected`, `missing`, `unreachable`, ... Unknown phases pass through. */
      runtimePhase(workspaceId?: string): string
      /** Hold back (or let go) the reopen a rejoin makes in browser panels (BrowserPicture). */
      holdBrowserReopen(hold: boolean): void
      /** The number of the last runtime status main sent for a workspace (rises with
       *  each one), so a test can tell an attempt has ended with the same phase. */
      runtimeStatusSeq(workspaceId: string): number
      /** Start Set up for a remote workspace that is not set up, as its Set up button does. */
      installRuntime(workspaceId?: string): Promise<boolean>
      /** Open an extension's item in the selected workspace, as the user's click on a link to it does. */
      openExtensionItem(itemId: string): Promise<void>
      /** Drive the public workspace-search entry point with deterministic
       * precomputed results for renderer-to-OS boundary tests. */
      openWorkspaceSearch(query: string, results?: WorkspaceSearchResult): void
      /** Open the Settings dialog at a tab, so a spec can drive the real
       *  settings UI (the permission matrix has no other entry point). */
      openSettings(target?: SettingsTarget): void
      voiceState(): {kind:string;mode?:string;sessionId?:string}
      voiceKeyDeliveries(): Record<string,number>
      editorText(panelId:string): string | null
      /** What an editor shows and whether it takes typing: the first `head` characters of its
       *  first line, the text's length, read-only, and the "updating" strip (REQ-017). */
      editorState(panelId: string, head?: number): { head: string; length: number; readOnly: boolean; updating: boolean } | null
      voiceMicLive(): boolean
      voiceSounds(): string[]
      setVoiceSettings(settings: Partial<import('../../shared/types').AppSettings>): void
      /** Voice chat records of the selected workspace (Voice Test Plan §3.5). */
      voiceChats(): import('../../shared/types').Chat[]
      /** The watched conversation of the selected workspace, or null. */
      voiceWatchedChatId(): string | null
      /** The Voice view's transient state: the recording's capture and include
       *  state, what is being transcribed, and the strip. */
      voiceMode(): { recording: { mode: string; acts: string; include: boolean; capture: import('../../shared/contextCapture').CaptureRecord | null } | null; transcribing: boolean; strip: string | null }
      /** End the recording as two minutes of silence would (REQ-011 c7): the
       *  same stop the silence timer makes. */
      voiceAutoStop(): Promise<void>
      /** Move a sidebar view to a rail, as dragging its icon does. */
      /** Hide or show a whole sidebar (rail and content). */
      setSidebarHidden(side: 'left' | 'right', hidden: boolean): void
      sidebarState(): { leftHidden: boolean; rightHidden: boolean; activeLeft: SidebarView | null; activeRight: SidebarView | null }
      closeSettings(): void
      /** Show what an old rail view held: 'explorer' opens Files, 'git' opens
       *  Changes, 'workspaces' opens the workspace list, 'cateAgent' shows Voice. */
      openSidebarView(view: SidebarView): void
      /** Show the left sidebar with one of its sections open. */
      showNavSection(section: 'files' | 'changes' | 'windows'): void
      /** Set the left sidebar's width (px, clamped). */
      setNavSidebarWidth(width: number): void
      /** As openSidebarView; null hides the left sidebar, for canvas geometry
       *  tests that need the full-width canvas the pushed sidebar would shrink. */
      setActiveLeftSidebarView(view: SidebarView | null): void
      /** File paths of currently-open editor panels (for open-at-match asserts). */
      editorPaths(): string[]
      /** Serializable snapshot of the search store (query, options, results). */
      getSearchSnapshot(): SearchSnapshot
      /** The most recent editor reveal request (panelId + line/column), or null. */
      lastEditorReveal(): { panelId: string; line: number; column?: number } | null
      /** Context Service REQ-031 AC1: the most recent capture record seen by
       *  this window (envelope + sequence number + source action), or null. */
      lastContextCapture(): import('../../shared/contextCapture').CaptureRecord | null
      /** How many context actions (readout or copy) this window has dispatched. */
      contextActionDispatches(): number
      /** Rename a panel the way the user does (its title, e.g. a canvas's label). */
      renamePanel(panelId: string, title: string): void | Promise<void>
      /** Context Service e2e seeding — open a file (editor/document by extension). */
      openFile(filePath: string, point?: Point): string
      /** Editor: switch a markdown panel between source and preview. */
      setMarkdownPreview(panelId: string, preview: boolean): void
      /** Editor: set the primary cursor or selection (1-based) in a mounted Monaco. */
      editorSelect(panelId: string, target: EditorSelectTarget): boolean
      /** Replace the mounted Monaco model value through the real editor instance. */
      editorSetValue(panelId: string, value: string): boolean
      /** The window's active panel id (lib/activePanel), or null. */
      activePanelId(): string | null
      /** The center/zone stack a docked panel is in, or null. */
      dockStackOf(panelId: string): string | null
      /** Return the editor owning the requested outline, including while temporarily collapsed. */
      outlineForEditor(editorPanelId: string): string | null
      unregisterEditorSelectionReader(editorPanelId: string): void
      lastContextMenuLabels(): string[]
      panelExists(panelId: string): boolean
      /** A copy of a panel's record in the selected workspace (saved fields with no visible form), or null. */
      panelRecord(panelId: string): Record<string, unknown> | null
      panelLocation(panelId: string): ReturnType<typeof resolvePanelLocation>
      editorPosition(panelId: string): { line: number; column: number } | null
      /** Terminal: select the whole buffer of a mounted xterm. */
      terminalSelectAll(panelId: string): boolean
      /** Select the contents of the first element matching `selector` in the DOM. */
      selectDom(selector: string): boolean
      /** Focus a panel: the active panel plus its canvas node (a click's effect). */
      focusPanel(panelId: string): boolean
      /** Leave no panel focused (canvas selection cleared, no active panel). */
      clearPanelFocus(): void
      /** Move a canvas panel into a dock zone, optionally splitting beside another panel's stack. */
      movePanelToZone(panelId: string, zone: 'left' | 'right' | 'bottom' | 'center', splitBeside?: string): boolean
      saveLayout(name: string): Promise<void>
      loadLayout(name: string): Promise<boolean>
      /** Persist the active workspace through the production session writer,
       *  then rebuild it through the production from-disk restore path. */
      saveAndReloadWorkspace(): Promise<void>
      createExtensionPanel(extensionId: string, extensionPanelId: string, point: Point): string
      windowId(): number
      /** The current settings' customShortcuts (for rebinding assertions). */
      customShortcuts(): Record<string, unknown>
      /** Close one panel through the store (no confirm dialog). */
      closePanel(panelId: string): void
      /** Diagnostics for the context readers of a panel (tests only). */
      contextDebug(panelId: string): Record<string, unknown>
      /** Run the editor symbol lookup directly, reporting any error. */
      editorSymbols(panelId: string, line: number, column: number): Promise<{ names: string[]; error: string | null }>
      /** Apply a theme by id (for cross-theme visual checks). */
      setTheme(id: string): void
      /** All available theme ids + their light/dark type. */
      themeIds(): { id: string; type: string }[]
      dragSnapshot(): {
        isDragging: boolean
        sourceKind: string | null
        sourceNodeId: string | null
        targetKind: string | null
      }
    }
  }
}

export function installE2EHarness(): void {
  if (window.__cateE2E) return
  const sounds: string[] = []
  observeVoiceSounds((sound) => sounds.push(sound))

  // Kill CSS transitions/animations under e2e. The windows are hidden (main's
  // revealWindow is a no-op under CATE_E2E), and a hidden window throttles the
  // compositor — so anything animated over time (node enter/exit, drag opacity,
  // layout) would otherwise leave the timing-sensitive specs reading a
  // mid-animation rect. Making every transition instant keeps geometry/visual
  // state final the moment it changes. (Node enter/exit state is also forced to
  // its final value at the source — see canvasStore/CanvasNode — since those are
  // rAF/timer driven, not pure CSS.)
  installE2EAnimationStyle(Boolean(window.electronAPI.isPerfVisible))

  // The Canvas component stamps data-canvas-panel-id on its root — use the
  // DOM as the source of truth for which canvas is currently mounted/active.
  const activeCanvasPanelId = (): string | null => {
    const el = document.querySelector('[data-canvas-panel-id]')
    return el?.getAttribute('data-canvas-panel-id') ?? null
  }

  const activeCanvasStore = () => {
    const pid = activeCanvasPanelId()
    return pid ? getOrCreateCanvasStoreForPanel(pid) : null
  }

  const watchedCursorEvents = new Map<string, AgentCursorEvent[]>()
  const watchAgentCursor = (panelId: string): void => {
    if (watchedCursorEvents.has(panelId)) return
    const events: AgentCursorEvent[] = []
    watchedCursorEvents.set(panelId, events)
    subscribeAgentCursor(panelId, (event) => events.push(structuredClone(event)))
  }
  const agentCursorEvents = (panelId: string): AgentCursorEvent[] =>
    watchedCursorEvents.get(panelId)?.map((event) => structuredClone(event)) ?? []
  const driveBrowserWithActor = (
    panelId: string,
    method: string,
    args: Record<string, unknown>,
    actor: ActorAttribution,
  ) => handleBrowserMethod(
    useAppStore.getState().selectedWorkspaceId,
    method,
    { ...args, panelId },
    actor,
  )

  const createTerminal = (point: Point): string => {
    const wsId = useAppStore.getState().selectedWorkspaceId
    const panelId = useAppStore.getState().createTerminal(wsId, undefined, point)
    const cs = activeCanvasStore()
    if (!cs) return panelId
    return cs.getState().nodeForPanel(panelId) ?? panelId
  }

  const createCodingAgentTerminal = (point: Point): string => {
    const wsId = useAppStore.getState().selectedWorkspaceId
    const panelId = useAppStore.getState().createTerminal(
      wsId,
      undefined,
      point,
      undefined,
      undefined,
      {
        runId: 'e2e-actor-run',
        agentId: 'claude-code',
        // eslint-disable-next-line messages/no-hardcoded-message -- this E2E fixture names a simulated agent
        title: 'Claude Code',
        prompt: 'E2E actor lifecycle fixture',
        ownerPanelId: 'e2e-supervisor',
        background: true,
      },
    )
    const cs = activeCanvasStore()
    if (!cs) return panelId
    return cs.getState().nodeForPanel(panelId) ?? panelId
  }

  const createCateAgent = async (point: Point): Promise<string> => {
    const wsId = useAppStore.getState().selectedWorkspaceId
    const panelId = useAppStore.getState().createCateAgent(wsId, point)
    const workspace = useAppStore.getState().workspaces.find((candidate) => candidate.id === wsId)
    const cwd = workspace?.rootPath ?? ''
    const result = await window.electronAPI.agentCreate({
      panelId,
      workspaceId: wsId,
      cwd,
      workspaceRoot: cwd,
    })
    if (!result.ok) throw new Error(result.error)
    return panelId
  }

  const createBrowser = (point: Point, url?: string): string => {
    const wsId = useAppStore.getState().selectedWorkspaceId
    return useAppStore.getState().createBrowser(wsId, url, point)
  }

  const navigateBrowser = async (panelId: string, url: string): Promise<void> => {
    const wsId = useAppStore.getState().selectedWorkspaceId
    const result = await handleBrowserMethod(wsId, 'cate.browser.open', { panelId, url })
    if (!result.ok) throw new Error(result.error)
  }

  const browserReady = async (panelId: string): Promise<boolean> => browserGuestReady(panelId)

  const browserText = async (panelId: string, selector: string): Promise<string | null> =>
    browserGuestText(panelId, selector)

  const createEditor = (point: Point): string => {
    const wsId = useAppStore.getState().selectedWorkspaceId
    const panelId = useAppStore.getState().createEditor(wsId, undefined, point)
    const cs = activeCanvasStore()
    if (!cs) return panelId
    return cs.getState().nodeForPanel(panelId) ?? panelId
  }

  const namePanel = (panelId: string, name: string): void => {
    const wsId = useAppStore.getState().selectedWorkspaceId
    useAppStore.getState().updatePanelName(wsId, panelId, name)
  }

  const createCanvasPanel = (point: Point): string => {
    const wsId = useAppStore.getState().selectedWorkspaceId
    useAppStore.getState().createCanvas(wsId, point)
    const cs = activeCanvasStore()
    if (!cs) return ''
    const nodes = Object.values(cs.getState().nodes)
    return nodes.length ? nodes[nodes.length - 1].id : ''
  }

  const sections = () =>
    (activeCanvasStore()?.getState().sections ?? []).map((x) => ({
      id: x.id, name: x.name, bounds: { ...x.bounds }, memberNodeIds: [...x.memberNodeIds],
    }))
  const nodes = () => {
    const cs = activeCanvasStore()
    if (!cs) return []
    const state = cs.getState()
    return Object.values(state.nodes).map((n) => ({
      id: n.id,
      panelId: activeDockPanelId(n.dockLayout) ?? '',
      origin: { x: n.origin.x, y: n.origin.y },
      size: { width: n.size.width, height: n.size.height },
      selected: state.selection.includes(n.id),
      active: state.selectionActive && state.selection[state.selection.length - 1] === n.id,
    }))
  }

  const zoom = () => activeCanvasStore()?.getState().zoomLevel ?? 1
  const switcher = () => {
    const state = useSwitcherStore.getState()
    if (!state.open) return null
    const wsId = useAppStore.getState().selectedWorkspaceId
    const panels = useAppStore.getState().workspaces.find((ws) => ws.id === wsId)?.panels ?? {}
    const ctx = rowContextFor(wsId)
    return {
      open: state.open,
      overlayShown: state.overlayShown,
      highlight: state.highlight,
      scale: state.scale,
      items: state.items.map((item) => {
        const panel = panels[item.panelId]
        const row = panel ? switcherRowData(item, panel, ctx) : { title: '', locator: '' }
        return { key: item.key, nodeId: item.nodeId, panelId: item.panelId, title: row.title, locator: row.locator }
      }),
    }
  }
  const mru = (canvasPanelId?: string) => {
    const store = canvasPanelId ? getCanvasOpsById(canvasPanelId)?.storeApi : activeCanvasStore()
    return [...(store?.getState().mru ?? [])]
  }
  const viewport = () => {
    const state = activeCanvasStore()?.getState()
    return {
      zoom: state?.zoomLevel ?? 1,
      offset: { x: state?.viewportOffset.x ?? 0, y: state?.viewportOffset.y ?? 0 },
      containerSize: { width: state?.containerSize.width ?? 0, height: state?.containerSize.height ?? 0 },
    }
  }

  const setZoom = (z: number, exact = false) => {
    const canvas = activeCanvasStore()
    if (exact && Number.isFinite(z) && z > 0) {
      canvas?.getState().cancelZoomAnimation()
      canvas?.setState({ zoomLevel: z })
    }
    else canvas?.getState().setZoom(z)
  }
  const setVisualTestZoom = (z: number) => {
    // eslint-disable-next-line messages/no-hardcoded-message -- this E2E harness reports an invalid test argument
    if (!Number.isFinite(z) || z <= 0) throw new Error('Invalid visual test zoom')
    activeCanvasStore()?.setState({ zoomLevel: z })
  }

  const resetViewport = () => {
    const canvas = activeCanvasStore()
    canvas?.getState().cancelZoomAnimation()
    canvas?.setState({ viewportOffset: { x: 0, y: 0 } })
  }

  const setViewport = (offset: Point) => {
    activeCanvasStore()?.getState().setViewportOffset(offset)
  }

  const moveNode = (nodeId: string, origin: Point) => {
    activeCanvasStore()?.getState().moveNode(nodeId, origin)
  }

  const showCanvas = (): boolean => {
    const wsId = useAppStore.getState().selectedWorkspaceId
    const ws = useAppStore.getState().workspaces.find((w) => w.id === wsId)
    const canvasId = Object.values(ws?.panels ?? {}).find((p) => p.type === 'canvas')?.id
    if (!canvasId) return false
    const dock = getOrCreateWorkspaceDockStore(wsId)
    let found = false
    const visit = (node: unknown): void => {
      if (!node || typeof node !== 'object' || found) return
      const n = node as { type?: string; id?: string; panelIds?: string[]; children?: unknown[] }
      if (n.type === 'tabs' && n.id && n.panelIds) {
        const index = n.panelIds.indexOf(canvasId)
        if (index >= 0) {
          dock.getState().setActiveTab(n.id, index)
          found = true
        }
        return
      }
      for (const child of n.children ?? []) visit(child)
    }
    for (const zone of Object.values(dock.getState().zones)) visit((zone as { layout?: unknown }).layout)
    return found
  }

  const clearCanvas = () => {
    const wsId = useAppStore.getState().selectedWorkspaceId
    const ws = useAppStore.getState().workspaces.find((w) => w.id === wsId)
    for (const panelId of Object.keys(ws?.panels ?? {})) {
      useAppStore.getState().closePanel(wsId, panelId)
    }
    // Clearing the fixture promises an empty canvas. Closing the last tab now leaves Start here.
    useAppStore.getState().ensureCenterCanvas(wsId)
  }

  // A window holds one workspace: a test copy's start folder closes first, as a
  // person closes a workspace before opening another from the picker.
  const closeStartFolder = (): boolean => {
    const app = useAppStore.getState()
    if (!isStartWorkspace(app.selectedWorkspaceId)) return false
    app.removeWorkspace(app.selectedWorkspaceId, true)
    return true
  }

  const closeWorkspace = async (): Promise<void> => {
    const id = useAppStore.getState().selectedWorkspaceId
    if (!id) return
    const { saveSession } = await import('./workspace/sessionSave')
    const { isJoinedWorkspace } = await import('./closePanelWithConfirm')
    await saveSession()
    useAppStore.getState().removeWorkspace(id, true, await isJoinedWorkspace(id))
    await awaitWorkspaceSync()
  }

  const addWorkspace = (name?: string, rootPath?: string, id?: string): string => {
    closeStartFolder()
    const empty = !useAppStore.getState().selectedWorkspaceId
    const added = useAppStore.getState().addWorkspace(name, rootPath, id)
    // Nothing is chosen yet, as at the picker: choosing it loads its layout and gives it a canvas.
    if (empty) useAppStore.setState({ selectedWorkspaceId: '' })
    return added
  }

  const selectWorkspace = async (id: string): Promise<void> => {
    if (id !== useAppStore.getState().selectedWorkspaceId && closeStartFolder()) await awaitWorkspaceSync()
    await useAppStore.getState().selectWorkspace(id)
  }

  const panelTypes = (wsId?: string): string[] => {
    const state = useAppStore.getState()
    const id = wsId ?? state.selectedWorkspaceId
    const ws = state.workspaces.find((w) => w.id === id)
    return Object.values(ws?.panels ?? {}).map((p) => p.type)
  }

  const panelIdentity = (panelId: string) => {
    const state = useAppStore.getState()
    const panel = state.workspaces.find((workspace) => workspace.id === state.selectedWorkspaceId)
      ?.panels[panelId]
    return panel ? {
      title: panel.title,
      name: panel.name,
      owner: panel.owner,
      creatorActorId: panel.creatorActorId,
    } : null
  }

  const detachPanel = (panelId: string): Promise<boolean> => {
    const workspaceId = useAppStore.getState().selectedWorkspaceId
    return movePanelToNewWindow(workspaceId, panelId)
  }

  const seedWorktrees = (
    specs: { color: string; label?: string }[],
  ): { id: string; path: string; color: string }[] => {
    const wsId = useAppStore.getState().selectedWorkspaceId
    const ws = useAppStore.getState().workspaces.find((w) => w.id === wsId)
    if (!ws) return []
    // The primary worktree is keyed by the workspace root; synthesize a path if
    // the e2e workspace has none so useWorktrees has a stable join key.
    const rootPath = ws.rootPath || `/private/tmp/cate-e2e-wt-${wsId}`
    const metas: WorktreeMeta[] = specs.map((s, i) => ({
      id: `wt-e2e-${i}`,
      path: i === 0 ? rootPath : `${rootPath}/.cate-wt/feature-${i}`,
      color: s.color,
      label: s.label,
    }))
    // Set the workspace root + worktree metadata in one go (deterministic — no
    // dependence on ensurePrimaryWorktree / upsert ordering).
    useAppStore.setState((state) => ({
      workspaces: state.workspaces.map((w) =>
        w.id === wsId ? { ...w, rootPath, worktrees: metas } : w,
      ),
    }))
    // Inject the matching live worktree list so membership sees 2+ live (the
    // metadata alone would all read as orphans and gate the terrace off).
    const live: GitWorktreeEntry[] = metas.map((m, i) => ({
      path: m.path,
      branch: i === 0 ? 'main' : `feature-${i}`,
      isPrimary: i === 0,
      isCurrent: i === 0,
    }))
    gitStatusStore._seedWorktrees(rootPath, live)
    return metas.map((m) => ({ id: m.id, path: m.path, color: m.color }))
  }

  const tagNodeWorktree = (nodeId: string, worktreeId: string): boolean => {
    const wsId = useAppStore.getState().selectedWorkspaceId
    const cs = activeCanvasStore()
    const node = cs?.getState().nodes[nodeId]
    const panelId = activeDockPanelId(node?.dockLayout) ?? nodeId
    if (!panelId) return false
    useAppStore.getState().setPanelWorktreeId(wsId, panelId, worktreeId)
    return true
  }

  const worktreeDebug = () => {
    const wsId = useAppStore.getState().selectedWorkspaceId
    const ws = useAppStore.getState().workspaces.find((w) => w.id === wsId)
    const rootPath = ws?.rootPath ?? ''
    const cs = activeCanvasStore()
    const tags = cs ? cs.getState().nodeActiveWorktreeId : {}
    const values = Object.values(tags).filter((v): v is string => !!v)
    const glCanvas = document.querySelector('[data-worktree-territory]') as HTMLElement | null
    const glActive = !!glCanvas && getComputedStyle(glCanvas).display !== 'none'
    return {
      liveWorktrees: gitStatusStore.getSnapshot(rootPath).worktrees.length,
      metaWorktrees: ws?.worktrees?.length ?? 0,
      taggedNodes: values.length,
      distinctGroups: new Set(values).size,
      glActive,
    }
  }

  // These take a canvas node id, or a panel id (a terminal in a tab, or no canvas).
  const terminalPtyId = (nodeId: string): string | null => {
    const node = activeCanvasStore()?.getState().nodes[nodeId]
    const panelId = activeDockPanelId(node?.dockLayout) ?? nodeId
    return terminalRegistry.getEntry(panelId)?.ptyId || null
  }

  const terminalStartupState = (nodeId: string) => {
    const cs = activeCanvasStore()
    const node = cs?.getState().nodes[nodeId]
    const panelId = activeDockPanelId(node?.dockLayout) ?? nodeId
    return terminalStartupStateOf(panelId, terminalRegistry.getEntry(panelId), terminalRegistry.getFailure(panelId))
  }

  const writeTerminal = (nodeId: string, data: string): boolean => {
    const ptyId = terminalPtyId(nodeId)
    if (!ptyId) return false
    void window.electronAPI?.terminalWrite(ptyId, data)
    return true
  }

  const terminalText = (nodeId: string): string | null => {
    const node = activeCanvasStore()?.getState().nodes[nodeId]
    const panelId = activeDockPanelId(node?.dockLayout) ?? nodeId
    const terminal = terminalRegistry.getEntry(panelId)?.terminal
    if (!terminal) return null
    const buffer = terminal.buffer.active
    const lines: string[] = []
    for (let i = 0; i < buffer.length; i++) {
      const line = buffer.getLine(i)
      const text = line?.translateToString(true) ?? ''
      if (line?.isWrapped && lines.length > 0) lines[lines.length - 1] += text
      else lines.push(text)
    }
    while (lines.at(-1) === '') lines.pop()
    return lines.join('\n')
  }

  const terminalSize = (nodeId: string): { cols: number; rows: number } | null => {
    const node = activeCanvasStore()?.getState().nodes[nodeId]
    const terminal = terminalRegistry.getEntry(activeDockPanelId(node?.dockLayout) ?? nodeId)?.terminal
    return terminal ? { cols: terminal.cols, rows: terminal.rows } : null
  }

  const terminalTextForPanel = (panelId: string): string | null => {
    const terminal = terminalRegistry.getEntry(panelId)?.terminal
    if (!terminal) return null
    const buffer = terminal.buffer.active
    const lines: string[] = []
    for (let i = 0; i < buffer.length; i++) {
      const line = buffer.getLine(i)
      const text = line?.translateToString(true) ?? ''
      if (line?.isWrapped && lines.length > 0) lines[lines.length - 1] += text
      else lines.push(text)
    }
    while (lines.at(-1) === '') lines.pop()
    return lines.join('\n')
  }

  const setCodingAgentHookMode = (agentId: string, mode: AgentHookMode): boolean => {
    const parsed = parseCodingAgentId(agentId)
    if (!parsed) return false
    const workspaceId = useAppStore.getState().selectedWorkspaceId
    void useWorkspaceConfigStore.getState().change(workspaceId, { section: 'terminalAgents', value: { status: { ...workspaceConfigFor(workspaceId).terminalAgents.status, [parsed]: mode } } })
    return true
  }

  const codingAgentInvoke = (
    ownerPanelId: string,
    method: 'create' | 'inspect' | 'send' | 'stop' | 'wait',
    args: Record<string, unknown>,
  ) => {
    // Answered by main, as the agent's own calls are (workspaceModel/codingAgentRuns.ts).
    return window.electronAPI.codingAgentCall(useAppStore.getState().selectedWorkspaceId, ownerPanelId, method, args)
  }

  const codingAgentRuns = (ownerPanelId: string): CodingAgentRunSnapshot[] => {
    const state = useAppStore.getState()
    const workspace = state.workspaces.find((candidate) => candidate.id === state.selectedWorkspaceId)
    return Object.values(workspace?.panels ?? {})
      .filter((panel) => panel.codingAgentRun?.ownerPanelId === ownerPanelId)
      .map((panel) => codingAgentSnapshot(state.selectedWorkspaceId, ownerPanelId, panel.codingAgentRun!.id))
      .filter((snapshot): snapshot is CodingAgentRunSnapshot => snapshot !== null)
  }

  const nodeForPanel = (panelId: string): string | null =>
    activeCanvasStore()?.getState().nodeForPanel(panelId) ?? null

  const openSettings = (target?: SettingsTarget): void => {
    useUIStore.getState().openSettings(target)
  }

  const closeSettings = (): void => {
    useUIStore.setState({ showSettings: false })
  }

  const setWorkspaceRoot = (rootPath: string): Promise<boolean> => {
    const wsId = useAppStore.getState().selectedWorkspaceId
    return useAppStore.getState().setWorkspaceRootPath(wsId, rootPath)
  }

  const connectRemoteWorkspace = (spec: import('../../shared/types').RemoteConnectSpec): Promise<boolean> => {
    const wsId = useAppStore.getState().selectedWorkspaceId
    return useAppStore.getState().connectRemoteWorkspace(wsId, spec)
  }

  const connectRemoteTarget = async (args: { target: string; remotePath: string; keyPath?: string }): Promise<{ workspaceId: string; ok: boolean }> => {
    const spec = connectSpecForTarget(args)
    const app = useAppStore.getState()
    const here = app.getWorkspace(app.selectedWorkspaceId)
    // A window holds one workspace: the one here closes first.
    if (here?.rootPath && !isStartWorkspace(here.id)) await closeWorkspace()
    const workspaceId = here && !here.rootPath ? here.id : addWorkspace()
    await awaitWorkspaceSync()
    await app.selectWorkspace(workspaceId)
    return { workspaceId, ok: await app.connectRemoteWorkspace(workspaceId, spec) }
  }

  const runtimePhase = (workspaceId?: string): string => {
    const state = useAppStore.getState()
    const id = workspaceId ?? state.selectedWorkspaceId
    return workspaceRuntime(state.workspaces.find(w => w.id === id)).status
  }

  const installRuntime = (workspaceId?: string): Promise<boolean> =>
    useAppStore.getState().installRuntime(workspaceId ?? useAppStore.getState().selectedWorkspaceId)

  const openExtensionItem = (itemId: string): Promise<void> =>
    openExtensionItemAsUser(useAppStore.getState().selectedWorkspaceId, itemId)

  const openSidebarView = (view: SidebarView): void => {
    if (view === 'explorer') showNavSection('files')
    else if (view === 'git') showNavSection('changes')
    else if (view === 'workspaces') showWorkspaceList()
    else { useUIStore.getState().setRightSidebarHidden(false); useUIStore.getState().setActiveRightSidebarView(view) }
  }

  const setActiveLeftSidebarView = (view: SidebarView | null): void => {
    if (view === null) useUIStore.getState().setLeftSidebarHidden(true)
    else openSidebarView(view)
  }

  const editorPaths = (): string[] => {
    const s = useAppStore.getState()
    const ws = s.workspaces.find((w) => w.id === s.selectedWorkspaceId)
    if (!ws) return []
    return Object.values(ws.panels)
      .filter((p) => p.type === 'editor' && !!p.filePath)
      .map((p) => p.filePath as string)
  }

  const getSearchSnapshot = (): SearchSnapshot => {
    const s = useSearchStore.getState()
    return {
      query: s.query,
      isRegex: s.isRegex,
      matchCase: s.matchCase,
      wholeWord: s.wholeWord,
      includes: s.includes,
      excludes: s.excludes,
      respectIgnore: s.respectIgnore,
      optionsExpanded: s.optionsExpanded,
      status: s.status,
      searchId: s.currentSearchId,
      truncated: s.truncated,
      error: s.error,
      fileCount: s.files.length,
      filePaths: s.files.map((f) => f.relativePath),
      totalMatches: s.files.reduce((n, f) => n + f.matchCount, 0),
      dismissedFiles: s.dismissedFiles.size,
      dismissedLines: s.dismissedLines.size,
    }
  }

  const lastEditorReveal = () => getLastReveal()
  const lastContextCapture = () => useCaptureStore.getState().lastRecord
  const contextActionDispatches = () => contextActionDispatchCount()
  const renamePanel = (panelId: string, title: string): void | Promise<void> => {
    const wsId = useAppStore.getState().selectedWorkspaceId
    return useAppStore.getState().renamePanelByUser(wsId, panelId, title)
  }

  // --- Context Service seeding helpers -------------------------------------
  const openFile = (filePath: string, point?: Point): string => {
    const wsId = useAppStore.getState().selectedWorkspaceId
    return openFileAsPanel(wsId, filePath, point)
  }
  const setMarkdownPreview = (panelId: string, preview: boolean): void => {
    const wsId = useAppStore.getState().selectedWorkspaceId
    useAppStore.getState().setPanelMarkdownPreview(wsId, panelId, preview)
  }
  const editorFor = (panelId: string): monaco.editor.ICodeEditor | null => {
    const host = document.querySelector(`[data-panel-host="${CSS.escape(panelId)}"]`)
    if (!host) return null
    const editors: monaco.editor.ICodeEditor[] = [
      ...monaco.editor.getEditors(),
      ...monaco.editor.getDiffEditors().map((diff) => diff.getModifiedEditor()),
    ]
    return editors.find((editor) => host.contains(editor.getDomNode())) ?? null
  }
  const editorSelect = (panelId: string, target: EditorSelectTarget): boolean => {
    const editor = editorFor(panelId)
    if (!editor) return false
    if ('startLine' in target) {
      editor.setSelection({ startLineNumber: target.startLine, startColumn: target.startColumn, endLineNumber: target.endLine, endColumn: target.endColumn })
      editor.revealLineInCenter(target.startLine)
    } else {
      editor.setPosition({ lineNumber: target.line, column: target.column })
      editor.revealLineInCenter(target.line)
    }
    editor.focus()
    return true
  }
  const terminalSelectAll = (panelId: string): boolean => {
    const entry = terminalRegistry.getEntry(panelId)
    if (!entry) return false
    entry.terminal.selectAll()
    return true
  }
  const selectDom = (selector: string): boolean => {
    const element = document.querySelector(selector)
    if (!element) return false
    const range = document.createRange()
    range.selectNodeContents(element)
    const selection = window.getSelection()
    if (!selection) return false
    selection.removeAllRanges()
    selection.addRange(range)
    return true
  }
  const focusPanel = (panelId: string): boolean => {
    const wsId = useAppStore.getState().selectedWorkspaceId
    const location = resolvePanelLocation(wsId, panelId)
    if (location?.kind === 'canvas') {
      const store = getCanvasOpsById(location.canvasPanelId)?.storeApi
      const nodeId = store?.getState().nodeForPanel(panelId)
      if (store && nodeId) store.getState().focusNode(nodeId)
    }
    setActivePanel(panelId)
    return true
  }
  const clearPanelFocus = (): void => {
    activeCanvasStore()?.getState().clearSelection()
    setActivePanel(null)
    ;(document.activeElement as HTMLElement | null)?.blur()
  }
  const movePanelToZone = (panelId: string, zone: 'left' | 'right' | 'bottom' | 'center', splitBeside?: string): boolean => {
    const wsId = useAppStore.getState().selectedWorkspaceId
    const location = resolvePanelLocation(wsId, panelId)
    const dock = getOrCreateWorkspaceDockStore(wsId)
    if (location?.kind === 'canvas') {
      const store = getCanvasOpsById(location.canvasPanelId)?.storeApi
      const nodeId = store?.getState().nodeForPanel(panelId)
      if (store && nodeId) store.getState().finalizeRemoveNode(nodeId)
    } else if (location?.kind === 'dock') {
      dock.getState().undockPanel(panelId)
    }
    if (splitBeside) {
      const beside = dock.getState().getPanelLocation(splitBeside)
      if (beside?.type !== 'dock') return false
      dock.getState().dockPanel(panelId, beside.zone, { type: 'split', stackId: beside.stackId, edge: 'right' })
      return true
    }
    dock.getState().dockPanel(panelId, zone)
    return true
  }
  const saveLayout = async (name: string): Promise<void> => {
    const store = activeCanvasStore()
    // eslint-disable-next-line messages/no-hardcoded-message -- this E2E harness reports a missing test precondition
    if (!store) throw new Error('no active canvas')
    const { saveLayout: save } = await import('./layouts')
    await save(name, store)
  }
  const loadLayout = async (name: string): Promise<boolean> => {
    const { loadLayoutIntoActiveCanvas } = await import('./layouts')
    return loadLayoutIntoActiveCanvas(name)
  }
  const saveAndReloadWorkspace = async (): Promise<void> => {
    const { saveSession } = await import('./workspace/sessionSave')
    const { reloadActiveWorkspaceFromDisk } = await import('./workspace/sessionRestore')
    await saveSession()
    await reloadActiveWorkspaceFromDisk()
  }
  const createExtensionPanel = (extensionId: string, extensionPanelId: string, point: Point): string => {
    const wsId = useAppStore.getState().selectedWorkspaceId
    return useAppStore.getState().createExtensionPanel(wsId, extensionId, extensionPanelId, point)
  }
  const windowId = (): number => window.electronAPI.contextWindowId()
  const activePanelId = (): string | null => getActivePanelId()
  const dockStackOf = (panelId: string): string | null => {
    const location = getWorkspaceDockStore(useAppStore.getState().selectedWorkspaceId)?.getState().getPanelLocation(panelId)
    return location?.type === 'dock' ? location.stackId : null
  }
  const outlineForEditor = (editorPanelId: string): string | null => {
    const wsId = useAppStore.getState().selectedWorkspaceId
    const workspace = useAppStore.getState().workspaces.find((candidate) => candidate.id === wsId)
    return workspace?.panels[editorPanelId]?.outlineOpen ? editorPanelId : null
  }
  const unregisterEditorSelectionReader = (editorPanelId: string): void => {
    editorSelectionReaders.unregister(editorPanelId)
  }
  const panelExists = (panelId: string): boolean => {
    const wsId = useAppStore.getState().selectedWorkspaceId
    return !!useAppStore.getState().workspaces.find((candidate) => candidate.id === wsId)?.panels[panelId]
  }
  const panelRecord = (panelId: string): Record<string, unknown> | null => {
    const wsId = useAppStore.getState().selectedWorkspaceId
    const record = useAppStore.getState().workspaces.find((candidate) => candidate.id === wsId)?.panels[panelId]
    return record ? JSON.parse(JSON.stringify(record)) as Record<string, unknown> : null
  }
  const panelLocation = (panelId: string) => {
    const wsId = useAppStore.getState().selectedWorkspaceId
    return resolvePanelLocation(wsId, panelId)
  }
  const editorPosition = (panelId: string): { line: number; column: number } | null => {
    const position = editorFor(panelId)?.getPosition()
    return position ? { line: position.lineNumber, column: position.column } : null
  }
  const editorSetValue = (panelId: string, value: string): boolean => {
    const editor = editorFor(panelId)
    if (!editor) return false
    editor.setValue(value)
    return true
  }
  const customShortcuts = (): Record<string, unknown> => ({ ...useSettingsStore.getState().customShortcuts })
  const contextDebug = (panelId: string): Record<string, unknown> => {
    const host = document.querySelector(`[data-panel-host="${CSS.escape(panelId)}"]`)
    const selection = window.getSelection()
    const anchor = selection?.anchorNode ?? null
    const anchorElement = anchor ? (anchor.nodeType === Node.ELEMENT_NODE ? (anchor as Element) : anchor.parentElement) : null
    const editor = editorSelectionReaders.read(panelId)
    return {
      host: !!host,
      selectionText: selection?.toString() ?? null,
      selectionInHost: !!(host && anchor && host.contains(anchor)),
      commentRow: anchorElement?.closest('[data-comment-index]')?.getAttribute('data-comment-index') ?? null,
      kanban: kanbanSelectionReaders.read(panelId) ?? null,
      editor: editor ? { mode: editor.mode, languageId: editor.languageId, previewContainer: !!editor.previewContainer, previewHasSelection: !!(editor.previewContainer && anchor && editor.previewContainer.contains(anchor)), cursor: editor.cursor, selection: editor.selection } : null,
      document: documentPageReaders.read(panelId) ?? null,
      search: searchChoiceReaders.read(panelId) ?? null,
    }
  }
  const editorSymbols = async (panelId: string, line: number, column: number): Promise<{ names: string[]; error: string | null }> => {
    const editor = editorFor(panelId)
    const model = editor?.getModel()
    // eslint-disable-next-line messages/no-hardcoded-message -- this E2E harness reports a missing test precondition
    if (!model) return { names: [], error: 'no model' }
    const within = <T,>(label: string, promise: Promise<T>, ms = 4000): Promise<T> => new Promise<T>((resolve, reject) => {
      // eslint-disable-next-line messages/no-hardcoded-message -- this E2E harness reports an expired test action
      const timer = setTimeout(() => reject(new Error(`${label}: timed out after ${ms}ms`)), ms)
      promise.then((value) => { clearTimeout(timer); resolve(value) }, (error) => { clearTimeout(timer); reject(error) })
    })
    try {
      const { enclosingSymbols, symbolProviderCount } = await import('../context/editorSymbols')
      const providers = symbolProviderCount(model)
      if (model.getLanguageId() === 'typescript' || model.getLanguageId() === 'javascript') {
        await within('getTypeScriptWorker', monaco.languages.typescript.getTypeScriptWorker().then((getter) => getter(model.uri)))
      }
      const names = await within(`provideDocumentSymbols (${providers} providers, language ${model.getLanguageId()})`, enclosingSymbols(model, line, column))
      return { names, error: null }
    } catch (error) {
      return { names: [], error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) }
    }
  }
  const closePanel = (panelId: string): void => {
    const wsId = useAppStore.getState().selectedWorkspaceId
    useAppStore.getState().closePanel(wsId, panelId)
  }

  const setTheme = (id: string): void => applyTheme(id)
  const themeIds = (): { id: string; type: string }[] =>
    BUILT_IN_THEMES.map((t) => ({ id: t.id, type: t.type }))

  const dragSnapshot = () => {
    const s = useDragStore.getState()
    return {
      isDragging: s.isDragging,
      sourceKind: s.source?.origin.kind ?? null,
      sourceNodeId:
        s.source?.origin.kind === 'canvas-node' ? s.source.origin.nodeId : null,
      targetKind: s.target?.kind ?? null,
    }
  }

  window.__cateE2E = {
    voiceState: () => { const state=voiceController.getSnapshot(); return state.kind==='idle'?{kind:state.kind}:{kind:state.kind,mode:state.mode,sessionId:state.sessionId} },
    voiceKeyDeliveries,
    editorText: panelId => editorFor(panelId)?.getModel()?.getValue() ?? null,
    editorState: (panelId, head = 16) => {
      const editor = editorFor(panelId)
      const model = editor?.getModel()
      if (!editor || !model) return null
      return {
        head: model.getLineContent(1).slice(0, head),
        length: model.getValueLength(),
        readOnly: editor.getOption(monaco.editor.EditorOption.readOnly),
        updating: !!document.querySelector(`[data-panel-host="${panelId}"] [data-editor-updating]`),
      }
    },
    voiceMicLive,
    voiceSounds: () => [...sounds],
    setVoiceSettings: (settings) => useSettingsStore.setState(settings),
    voiceChats: () => {
      const state = useAppStore.getState()
      const root = state.workspaces.find(workspace => workspace.id === state.selectedWorkspaceId)?.rootPath ?? ''
      return (useChatsStore.getState().chatsByRoot[root] ?? []).filter(chat => !!chat.voice)
    },
    voiceWatchedChatId: () => watchedChatId(useAppStore.getState().selectedWorkspaceId),
    voiceMode: () => {
      const { recording, transcribing, strip } = useVoiceModeStore.getState()
      return { recording: recording ? { mode: recording.mode, acts: recording.acts, include: recording.include, capture: recording.capture } : null,
        transcribing: !!transcribing, strip: strip?.kind ?? null }
    },
    voiceAutoStop: () => voiceController.stop(true),
    setSidebarHidden: (side, hidden) => side === 'left' ? useUIStore.getState().setLeftSidebarHidden(hidden) : useUIStore.getState().setRightSidebarHidden(hidden),
    sidebarState: () => { const ui = useUIStore.getState(); return { leftHidden: ui.leftSidebarHidden, rightHidden: ui.rightSidebarHidden, activeLeft: ui.activeLeftSidebarView, activeRight: ui.activeRightSidebarView } },
    relations: relationsSnapshot,
    requestPointers: requestPointerSnapshot,
    browserLivePages: browserLivePagesSnapshot,
    ready: true,
    agentOverview: actorId => Object.values(useAgentOverviewStore.getState().workspaces).flat().find(item => item.actor.id === actorId),
    panelStatus: panelId => aggregateAgentStatus(Object.values(useAgentOverviewStore.getState().workspaces).flat().filter(item => item.actor.panelId === panelId).map(item => item.status)),
    pauseState: () => window.electronAPI.pauseState(useAppStore.getState().selectedWorkspaceId),
    activeCanvasPanelId,
    selectedWorkspaceId: () => useAppStore.getState().selectedWorkspaceId,
    createTerminal,
    createCodingAgentTerminal,
    createCateAgent,
    showRightSidebarView: (view: 'cateAgent') => { useUIStore.getState().setRightSidebarHidden(false); useUIStore.getState().setActiveRightSidebarView(view) },
    createCateAgentPanel: (point: Point) => useAppStore.getState().createCateAgent(useAppStore.getState().selectedWorkspaceId, point),
    seedCateAgentChat: (point, messages, selectedModel) => {
      const state = useAppStore.getState()
      const wsId = state.selectedWorkspaceId
      const rootPath = state.workspaces.find((workspace) => workspace.id === wsId)!.rootPath!
      const panelId = state.createCateAgent(wsId, point)
      // A renderer fixture uses the normal panel/chat lifecycle without starting
      // a Pi process or making model requests.
      const chat = useChatsStore.getState().createChat(rootPath, 'Scroll fixture', panelId, undefined, {
        workerManaged: true,
        model: selectedModel ?? { provider: 'scroll-fixture', model: 'fixture' },
      })
      const agentKey = directAgentKey(chat.id)
      useCodingStore.getState().init(agentKey)
      useCodingStore.getState().loadMessages(agentKey, messages)
      if (selectedModel) useCodingStore.getState().setModel(agentKey, selectedModel)
      return { panelId, nodeId: activeCanvasStore()!.getState().nodeForPanel(panelId)!, chatId: chat.id }
    },
    setCateAgentChatMessages: (chatId, messages) => useCodingStore.getState().loadMessages(directAgentKey(chatId), messages),
    cateAgentChatMessages: (chatId) => useCodingStore.getState().panels[directAgentKey(chatId)]?.messages ?? [],
    activeCateAgentChatId: (panelId) => useCateAgentStore.getState().activeChatByPanel[panelId] ?? null,
    cateAgentChatTitle: (chatId) => {
      for (const chats of Object.values(useChatsStore.getState().chatsByRoot)) {
        const chat = chats.find((candidate) => candidate.id === chatId)
        if (chat) return chat.title
      }
      return null
    },
    cateAgentSetSessionFile: (chatId, sessionFile) => {
      for (const [rootPath, chats] of Object.entries(useChatsStore.getState().chatsByRoot)) {
        if (chats.some((chat) => chat.id === chatId)) useChatsStore.getState().patchChat(rootPath, chatId, { sessionFile })
      }
    },
    openChat: (chatId, asTab) => {
      const state = useAppStore.getState()
      const wsId = state.selectedWorkspaceId
      return openChat(wsId, state.workspaces.find(workspace => workspace.id === wsId)!.rootPath!, chatId, { asTab: !!asTab })
    },
    chatList: () => {
      const state = useAppStore.getState()
      const root = state.workspaces.find(workspace => workspace.id === state.selectedWorkspaceId)?.rootPath ?? ''
      return (useChatsStore.getState().chatsByRoot[root] ?? []).map(chat => ({
        id: chat.id, title: chat.title, hostPanelId: chat.hostPanelId ?? null, voice: !!chat.voice, lastMessageAt: chat.lastMessageAt ?? null,
      }))
    },
    deleteChat: (chatId) => {
      const state = useAppStore.getState()
      const wsId = state.selectedWorkspaceId
      return deleteChat(wsId, state.workspaces.find(workspace => workspace.id === wsId)!.rootPath!, chatId)
    },
    cateAgentReopenChat: async (chatId) => {
      const state = useAppStore.getState()
      const wsId = state.selectedWorkspaceId
      const rootPath = state.workspaces.find((workspace) => workspace.id === wsId)!.rootPath!
      const chat = useChatsStore.getState().getChat(rootPath, chatId)
      if (!chat) return -1
      const agentKey = directAgentKey(chatId)
      useCodingStore.getState().dispose(agentKey)
      await ensureDirectChatSession(chat, wsId, rootPath, rootPath)
      return useCodingStore.getState().panels[agentKey]?.messages.length ?? -1
    },
    actorCapabilityGrant: (...args) => window.electronAPI.actorCapabilityGrant(...args),
    actorCapabilityRevoke: (...args) => window.electronAPI.actorCapabilityRevoke(...args),
    actorActivitySet: (...args) => window.electronAPI.actorActivitySet(...args),
    actorColorSet: (...args) => window.electronAPI.actorSetColor(...args),
    actorTargetSet: (actorId, panelId) => window.electronAPI.actorTargetSet(
      useAppStore.getState().selectedWorkspaceId,
      actorId,
      panelId,
    ),
    forceReleasePanel: (panelId) => window.electronAPI.actorForceReleasePanel(
      useAppStore.getState().selectedWorkspaceId,
      panelId,
    ),
    actorConfirmResponseSet: (confirmed) => window.electronAPI.actorConfirmResponseSet(confirmed),
    createBrowser,
    navigateBrowser,
    browserReady,
    browserText,
    watchAgentCursor,
    agentCursorEvents,
    driveBrowserWithActor,
    createEditor,
    createCanvasPanel,
    selectRelationWindows: ids => activeCanvasStore()?.getState().selectNodes(ids),
    createRelationResource: (type, point, mapId) => {
      const app = useAppStore.getState()
      return type === 'map' ? app.createMap(app.selectedWorkspaceId, mapId, point) : app.createKanban(app.selectedWorkspaceId, undefined, point)
    },
    nodes,
    sections,
    loadLockedPair(first, second) {
      const store = activeCanvasStore()?.getState()
      if (!store) return
      const origin = { x: 1800, y: 900 }
      const nodes = { ...store.nodes }
      for (const id of [first, second]) nodes[id] = { ...nodes[id], isPinned: true, origin }
      store.loadWorkspaceCanvas(nodes, store.viewportOffset, store.zoomLevel, store.sections)
    },
    perfState: () => ({ viewportOffset: activeCanvasStore()!.getState().viewportOffset, selection: activeCanvasStore()!.getState().selection, minimapOpen: useUIStore.getState().minimapOpen, worktreeCount: worktreeDebug().liveWorktrees }),
    perfConfigure: ({ minimapOpen, territoryVisible }) => {
      useUIStore.getState().setMinimapOpen(minimapOpen)
      if (territoryVisible !== undefined) useSettingsStore.setState({ showWorktreeTerritory: territoryVisible })
    },
    setCanvasTool: (tool) => useUIStore.getState().setActiveTool(tool),
    bodyClassRefCount,
    forceWebGL2Available: __forceWebGL2Available,
    seedAgentState: (panelId, state) => {
      useStatusStore.getState().setAgentState(useAppStore.getState().selectedWorkspaceId, panelId, state, 'Seeded agent')
    },
    splitNodeWithBrowser: (nodeId, url, edge = 'right') => {
      const store = getNodeDockStore(activeCanvasPanelId()!, nodeId)
      const layout = store?.getState().zones.center.layout
      // eslint-disable-next-line messages/no-hardcoded-message -- this E2E harness reports a missing test precondition
      if (!store || layout?.type !== 'tabs') throw new Error('splitNodeWithBrowser requires a mounted tab stack')
      const panelId = useAppStore.getState().createBrowser(useAppStore.getState().selectedWorkspaceId, url, undefined, { target: 'none' })
      store.getState().dockPanel(panelId, 'center', { type: 'split', stackId: layout.id, edge })
      return panelId
    },
    addEditorTab: (nodeId) => {
      const store = getNodeDockStore(activeCanvasPanelId()!, nodeId)
      const layout = store?.getState().zones.center.layout
      // eslint-disable-next-line messages/no-hardcoded-message -- this E2E harness reports a missing test precondition
      if (!store || layout?.type !== 'tabs') throw new Error('addEditorTab requires a mounted tab stack')
      const panelId = useAppStore.getState().createEditor(useAppStore.getState().selectedWorkspaceId, undefined, undefined, { target: 'none' })
      store.getState().dockPanel(panelId, 'center', { type: 'tab', stackId: layout.id })
      return panelId
    },
    createReadoutWindow: (point) => {
      const app = useAppStore.getState()
      return app.createContextReadout(app.selectedWorkspaceId, point)
    },
    browserNewTab: (panelId, url) => createBrowserTabBeside(useAppStore.getState().selectedWorkspaceId, panelId, url) ?? null,
    browserSelectTab: (panelId, tabId) => panelStack(useAppStore.getState().selectedWorkspaceId, panelId)?.select(tabId) ?? false,
    browserTabs: (panelId) => {
      const wsId = useAppStore.getState().selectedWorkspaceId
      const panel = useAppStore.getState().workspaces.find((ws) => ws.id === wsId)?.panels[panelId]
      return { tabs: (panel?.tabs ?? []).map((tab) => ({ id: tab.id, url: tab.url, title: tab.title })), activeTabId: panel?.activeTabId ?? null }
    },
    perfAddTab: (nodeId) => {
      const store = getNodeDockStore(activeCanvasPanelId()!, nodeId)
      const layout = store?.getState().zones.center.layout
      // eslint-disable-next-line messages/no-hardcoded-message -- this performance harness reports a missing test precondition
      if (!store || layout?.type !== 'tabs') throw new Error('perfAddTab requires a mounted tab stack')
      const panelId = useAppStore.getState().createTerminal(useAppStore.getState().selectedWorkspaceId, undefined, undefined, { target: 'none' })
      store.getState().dockPanel(panelId, 'center', { type: 'tab', stackId: layout.id })
      return panelId
    },
    zoom,
    setZoom,
    viewport,
    cameraAnimating: () => {
      const store = activeCanvasStore()
      return store ? isCanvasCameraAnimating(store) : false
    },
    switcherItemCount: () => {
      const id = defaultSwitcherEnv.canvasPanelId()
      const input = id ? defaultSwitcherEnv.canvasInput(id) : null
      return input ? buildSwitcherItems(input).length : 0
    },
    switcher,
    mru,
    setVisualTestZoom,
    resetViewport,
    setViewport,
    moveNode,
    resizeNode: (nodeId: string, size: { width: number; height: number }) => activeCanvasStore()?.getState().resizeNode(nodeId, size),
    clearCanvas,
    showCanvas,
    addWorkspace,
    removeWorkspace: (id: string) => useAppStore.getState().removeWorkspace(id, true),
    closeWorkspace,
    setNavigatorPoppedOut: (poppedOut: boolean) => (poppedOut ? useNavigatorStore.getState().popOut() : useNavigatorStore.getState().dockBack()),
    createDockCanvas: () => useAppStore.getState().createCanvas(useAppStore.getState().selectedWorkspaceId, undefined, { target: 'dock', zone: 'center' }),
    createDockEditor: (zone: 'left' | 'right' | 'bottom' | 'center' = 'center') => useAppStore.getState().createEditor(useAppStore.getState().selectedWorkspaceId, undefined, undefined, { target: 'dock', zone }),
    panelIdsOfType: (type: string) => Object.values(useAppStore.getState().workspaces.find(w => w.id === useAppStore.getState().selectedWorkspaceId)?.panels ?? {}).filter(p => p.type === type).map(p => p.id),
    panelForFile: (filePath: string) => findFilePanel(useAppStore.getState().selectedWorkspaceId, filePath) ?? null,
    workspaceList: () => useAppStore.getState().workspaces.map(w => ({ id: w.id, name: w.name, color: w.color, rootPath: w.rootPath })),
    workspaceConnection: (id: string) => useAppStore.getState().workspaces.find(w => w.id === id)?.connection ?? null,
    showRuntimeStatus: (id, status) => useAppStore.setState(s => ({ workspaces: s.workspaces.map(w => (w.id === id ? { ...w, runtime: status } : w)) })),
    showServerUpdateStage: (id, stage, block) => useServerUpdateStore.setState(s => {
      const stages = { ...s.stages }
      const blocked = { ...s.blocked }
      if (stage) stages[id] = stage
      else delete stages[id]
      if (stage === 'blocked' && block) blocked[id] = block
      else delete blocked[id]
      return { stages, blocked }
    }),
    selectWorkspace,
    openWorkspaceChooser,
    downloadToThisComputer: (locator, workspaceId) => downloadToThisComputer(locator, workspaceId ?? useAppStore.getState().selectedWorkspaceId ?? undefined),
    panelTypes,
    panelIdentity,
    dockWindowPanelIds: () => useWindowPanelStore.getState().panels
      .filter((panel) => panel.ownerWindowType === 'dock')
      .map((panel) => panel.panelId),
    windowPanelRoutes: () => useWindowPanelStore.getState().panels.map(({ panelId, workspaceId, ownerWindowId, ownerWindowType }) => ({
      panelId, workspaceId, ownerWindowId, ownerWindowType,
    })),
    namePanel,
    detachPanel,
    seedWorktrees,
    tagNodeWorktree,
    worktreeDebug,
    terminalPtyId,
    terminalStartupState,
    writeTerminal,
    terminalText,
    terminalSize,
    terminalTextForPanel,
    setCodingAgentHookMode,
    codingAgentInvoke,
    codingAgentRuns,
    nodeForPanel,
    setWorkspaceRoot,
    connectRemoteWorkspace,
    connectRemoteTarget,
    runtimePhase,
    holdBrowserReopen: holdRejoinReopen,
    runtimeStatusSeq: (workspaceId: string) => useAppStore.getState().workspaces.find(w => w.id === workspaceId)?.runtime?.seq ?? -1,
    installRuntime,
    openExtensionItem,
    openWorkspaceSearch: (query, results) => openWorkspaceSearchSurface(query, results),
    openSettings,
    closeSettings,
    openSidebarView,
    showNavSection,
    setNavSidebarWidth: (width) => useNavStore.getState().setWidth(width),
    setActiveLeftSidebarView,
    editorPaths,
    getSearchSnapshot,
    lastEditorReveal,
    lastContextCapture,
    contextActionDispatches,
    renamePanel,
    openFile,
    setMarkdownPreview,
    editorSelect,
    editorSetValue,
    terminalSelectAll,
    selectDom,
    focusPanel,
    clearPanelFocus,
    movePanelToZone,
    saveLayout,
    loadLayout,
    saveAndReloadWorkspace,
    createExtensionPanel,
    windowId,
    activePanelId,
    dockStackOf,
    outlineForEditor,
    unregisterEditorSelectionReader,
    lastContextMenuLabels,
    panelExists,
    panelRecord,
    panelLocation,
    editorPosition,
    customShortcuts,
    closePanel,
    contextDebug,
    editorSymbols,
    setTheme,
    themeIds,
    dragSnapshot,
  }
}
