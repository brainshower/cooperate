import type { CaptureFolderResult, CaptureOverview, CaptureStatisticsData, PanelLoadReport } from './optimizationCapture'
// =============================================================================
// Type declaration for window.electronAPI exposed via contextBridge
// =============================================================================

import type { WorkspaceConfigSnapshot, WorkspaceConfigChange, ResolvedWorkspaceConfig } from './workspaceConfig'
import type { CodingCreateOptions, CodingEventEnvelope, AgentFilesChangedEvent, CodingExtensionUIResponse, CodingImageAttachment, CateAgentModelRef, CodingModelDescriptor, CodingRpcState, CodingSessionListEntry, CodingSessionStats, CodingSlashCommand, CodingThinkingLevel, FileStat, AppSettings, ActorSettingsView, AgentState, AuthProviderDescriptor, AuthProviderStatus, CustomOpenAIProvider, DockWindowInitPayload, DockWindowSyncState, DetachedDockWindowSnapshot, WindowPanelInfo, WindowPanelReport, FileSearchOptions, FileSearchResult, SearchOptions, SearchResultBatch, SearchDoneEvent, NotificationAction, OAuthFlowEvent, PanelAttributionResult, PanelTransferSnapshot, PerfSnapshot, Point, ProviderVerification, SidebarSession, TerminalActivity, TerminalAgentSession, WorkspaceInfo, WorkspaceMutationResult, RemoteConnectSpec, RuntimeConnectResult, RuntimeStatusEvent, RuntimeConnection, RuntimePhase, RuntimeServerActionResult, RuntimeServerActivity, RuntimeE2eFault, SessionSnapshot, SshHostEntry, UIState } from './types'
import type { BrowserResearchClearReport } from './browserPartition'
import type { SearchKeyStatus } from './search/types'
import type { SpeechStart, SpeechResult, SpeechFailure, SpeechKeyStatus, SpeechModelCheck, MicAccess, VoiceDiagnostics } from './voice'
import type { ActorCapability, CodingSessionTranscript, WorktreeMeta } from './types'
import type { Interrupt, InterruptResolution } from './types'
import type { CodingAgentLaunch, CodingAgentRun, CodingAgentRunStatus } from './codingAgentRuns'
import type { SkillEntry, SkillSource, SkillsScope, SkillsMutation, SkillsSnapshot, SkillsReply } from './skills'
import type { AgentHookEvent, AgentHookAgentState } from './agentHooks'
import type { ExtensionListEntry } from './extensions'
import type { SleepChange, SleepOfferAnswer, SleepSettingState } from './sleepSetting'
import type { WorkspaceSearchOptions, WorkspaceSearchResult, WorkspaceSearchStatus } from './workspaceSearch'
import type { ChooserData, ChooserRefreshResult, FolderAskRefusal, OpenEntry, OpenTarget, OpenWorkspacesResult, ServerFolderAnswer, ServerFolderAsk, ServerListEntry, WindowPlan } from './workspaceChooser'

/** A file grant returns the locator the window can read. */
export type ClickedFileAnswer = { locator: string } | 'folder' | 'none'

/** Lifecycle state of the auto-updater, surfaced to the renderer for the
 *  in-app "update ready" modal. `downloaded` is the one the modal acts on. */
export type UpdateState = 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'error'
export interface UpdateStatus {
  state: UpdateState
  /** Version of the update in flight, or null when unknown. */
  version: string | null
  /** Download progress 0-100 (present while state === 'downloading'). */
  percent?: number
  /** Transient flag on a re-broadcast of an already-staged 'downloaded' update,
   *  set when the user explicitly asked ("Check for Updates…"). Tells the in-app
   *  modal to re-open even for a version it was already dismissed for. Never
   *  cached into lastStatus — it's a one-off, not part of the steady state. */
  forceShow?: boolean
}

export interface NativeContextMenuItem {
  id?: string
  label?: string
  accelerator?: string
  enabled?: boolean
  type?: 'normal' | 'separator' | 'checkbox' | 'radio'
  sectionColor?: import("./types").CanvasSection["colorKey"]
  checked?: boolean
  submenu?: NativeContextMenuItem[]
}

export interface BrowserViewState {
  /** A hosted guest keeps its contents id across multiple native attachments. */
  attachmentId?: number
  webContentsId: number
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
}

/** A browser panel's view. `partition` is the renderer's pick for a local
 *  workspace; main ignores it for a remote workspace and picks that server's
 *  store and route itself (phase 23 REQ-015/016, INV-04). */
export interface BrowserViewCreateRequest {
  /** Attach the workspace's existing page, seeding this URL only if no page exists. */
  hostedUrl?: string
  restoring?: boolean
  panelId: string
  partition: string
  /** The workspace the panel is in. */
  workspaceId?: string
  /** The panel's jar: which of the server's two stores a remote panel uses. */
  jar?: import('./types').BrowserJar
}

export interface BrowserViewEvent {
  panelId: string
  webContentsId: number
  state?: BrowserViewState
  type:
    | 'dom-ready'
    | 'did-navigate'
    | 'did-navigate-in-page'
    | 'page-favicon-updated'
    | 'page-title-updated'
    | 'did-fail-load'
    | 'did-start-loading'
    | 'did-stop-loading'
    | 'render-process-gone'
    | 'password-focus'
    | 'human-write-error'
    | 'focus'
    | 'open-background-tab'
    | 'found-in-page'
    /** The page refused an input while this screen watches (Always-On Server Fixes REQ-012). */
    | 'refused-input'
  url?: string
  title?: string
  favicons?: string[]
  errorDescription?: string
  errorCode?: number
  isMainFrame?: boolean
  retryAttempt?: number
  /** `did-fail-load` of a remote workspace's panel: the route failed because
   *  the server program lacks the browser route feature (REQ-020 AC4). */
  serverNeedsUpdate?: boolean
  reason?: string
  payload?: unknown
  findResult?: { token: number; matches: number; activeMatchOrdinal: number }
}

export type BrowserViewCommand =
  | { op: 'findInPage'; text: string; token: number; forward: boolean; findNext: boolean }
  | { op: 'stopFindInPage' }
  | { op: 'pageSearch'; action: import('./browserPageSearch').PageSearchAction }
  | { op: 'loadURL'; url: string; restoring?: boolean }
  | { op: 'reload' | 'reloadIgnoringCache' | 'goBack' | 'goForward' | 'focus' }
  | { op: 'executeJavaScript'; code: string }
  /** The guest's DOM selection as a plain string, or null (REQ-039 AC8). */
  | { op: 'readSelection' }
  | { op: 'sendInputEvent'; event: Electron.MouseInputEvent | Electron.MouseWheelInputEvent | Electron.KeyboardInputEvent }
  | { op: 'capturePage' }
  | { op: 'getState' }
  /** Tell the page whether this screen watches, and which keys pass (Always-On Server Fixes REQ-012, REQ-014). */
  | { op: 'setWatching'; state: { watching: boolean; pass: import('./types').StoredShortcut[]; platform: string; wheelGap?: number } }

export interface BrowserViewLayout {
  deviceScale?: number
  rect: { x: number; y: number; width: number; height: number }
  rendererSize: { width: number; height: number }
  visible: boolean
  zoomFactor: number
}

export interface ElectronAPI {
  captureGet(): Promise<CaptureOverview | null>
  captureChat(workspaceId: string, report: import('./optimizationCapture').ChatReport): void
  captureRendererError(message: string, stack?: string): void
  capturePick(): Promise<CaptureFolderResult>
  captureReveal(): Promise<void>
  captureStatistics(): Promise<CaptureStatisticsData | null>
  captureClear(): Promise<string[]>
  captureServer(workspaceId: string, method: import('./optimizationCapture').CaptureServerMethod, args: unknown[]): Promise<unknown>
  onCaptureStatusChanged(callback: (status: import('./optimizationCapture').OptimizationCaptureStatus) => void): () => void
  onCaptureServerChanged(callback: (workspaceId: string) => void): () => void
  captureFlag(note: string, envelope: import('./contextCapture').ContextEnvelope, workspaceId?: string): Promise<'written' | 'unavailable' | 'failed'>
  capturePanelLoad(workspaceId: string, panelId: string, report: PanelLoadReport): void
  /** A batch of this window's slow frames, for the journal (REQ-072). */
  captureSlowFrames(frames: import('../renderer/lib/perf/slowFrameReporter').ReportedFrame[]): void
  /** This window's renders and store updates over 10 seconds, and its heap, for the journal (REQ-073, REQ-074). */
  captureWorkCounts(counts: import('../renderer/lib/perf/workCounts').WindowCount[], heapMb?: number): void

  externalTools: import('./externalTools/types').ExternalToolsAPI
  voiceHalt(value: { sessionId: string }): Promise<void>
  voiceLogTurn(value: { workspaceId: string; row: import('./voice').VoiceTurnRow }): Promise<void>
  onVoiceEscape(callback: () => void): () => void
  onVoiceSend(callback: () => void): () => void
  voiceGuestTarget(request: import('./voice').GuestDictationRequest): Promise<boolean>
  voiceStart(request: SpeechStart): Promise<SpeechFailure | null>
  voiceAudio(request: { sessionId: string; chunk: Uint8Array }): Promise<void>
  /** 16 kHz mono 16-bit PCM (little-endian) for a speech server in the chain. */
  voicePcm(request: { sessionId: string; frame: Uint8Array }): Promise<void>
  voiceFinalize(request: { sessionId: string }): Promise<SpeechResult | SpeechFailure>
  voiceCancel(request: { sessionId: string }): Promise<{ partial: string }>
  voiceRetry(request: { sessionId: string }): Promise<SpeechResult | SpeechFailure>
  voiceRelease(request: { sessionId: string }): Promise<void>
  voiceDiagnostics(): Promise<VoiceDiagnostics>
  onVoiceDiagnosticsChanged(callback: () => void): () => void
  voiceKeyStatus(): Promise<SpeechKeyStatus>
  /** Reads the speech servers' model lists fresh (one endpoint's, with its id); keys stay in the main process. */
  voiceSpeechModelsRefresh(providerId?: string): Promise<void>
  /** Checks a typed speech model name: the typed key, or the endpoint's saved key when the address is unchanged. */
  voiceSpeechModelCheck(request: { baseUrl: string; model: string; apiKey?: string; providerId?: string }): Promise<SpeechModelCheck>
  voiceKeyClear(request: { service: 'deepgram' }): Promise<void>
  onVoiceKeyStatusChanged(callback: (status: SpeechKeyStatus) => void): () => void
  /** Words as you speak for this window's own recording, in order; the final text replaces them. */
  onVoiceWords(callback: (words: import('./voice').SpeechWords) => void): () => void
  voiceMicAccess(): Promise<MicAccess>
  voiceRequestMicAccess(): Promise<MicAccess>
  /** Open the operating system's microphone privacy settings; false when it has none to open. */
  voiceOpenMicSettings(): Promise<boolean>
  /** True when launched with CATE_E2E=1 (Playwright). Renderer uses this to
   *  install the test harness on window.__cateE2E. */
  isE2E: boolean

  /** True when launched with CATE_PERF=1. Renderer mounts the resource HUD. */
  isPerf: boolean
  /** Visible production-like performance measurement launch. */
  isPerfVisible?: boolean
  /** `CATE_I18N_PSEUDO=1`: translated strings render wrapped in ⟦ ⟧. */
  i18nPseudo?: boolean

  /** Pull the latest main-process resource snapshot (null until first sample). */
  perfGetSnapshot(): Promise<PerfSnapshot | null>
  perfSampleCpu(): Promise<import('./types').PerfCpuSnapshot | null>

  /** Set this window's UI zoom factor (Cate chrome only). Clamped to 0.5–2.0. */
  setUiScale(scale: number): void

  // ---------------------------------------------------------------------------
  // Terminal
  // ---------------------------------------------------------------------------

  /** Create a new PTY terminal. Returns the terminal ID. */
  terminalCreate(options: {
    cols: number
    rows: number
    cwd?: string
    shell?: string
    workspaceId?: string
    /** Owning Cate panel, exposed to the spawned shell as CATE_PANEL_ID. */
    panelId?: string
    /** Opaque canvas affinity, exposed to the shell for host-API creates. */
    placementGroupId?: string
    /** Actor requesting the process; absent only for first-party human UI opens. */
    callerActorId?: string
    /** Optional display name applied when an agent is first detected in this PTY. */
    requestedActorName?: string
    spawnedAgent?: boolean
    /** Closed agent launch contract; main resolves the executable and argv. */
    codingAgentLaunch?: CodingAgentLaunch
  }): Promise<string>

  /** Write data (keystrokes) to a terminal. */
  /** `byPerson`: keys a person typed (Always-On Server REQ-020 AC2: refused in main
   *  while another screen is in control of the folder), not the agent's or a resume. */
  terminalWrite(terminalId: string, data: string, byPerson?: boolean): Promise<void>

  /** Resize a terminal PTY. */
  terminalResize(terminalId: string, cols: number, rows: number): Promise<void>

  /** Kill a terminal process. */
  terminalKill(terminalId: string, callerActorId?: string): Promise<void>

  /** Subscribe to terminal data output (main -> renderer). */
  onTerminalData(callback: (terminalId: string, data: string) => void): () => void

  /** Subscribe to terminal exit events (main -> renderer). */
  /** `reason` is 'connectionClosed' when the shell ended because the connection
   *  to its server closed (phase 23 REQ-011), absent for a normal exit. */
  onTerminalExit(callback: (terminalId: string, exitCode: number, reason?: 'connectionClosed') => void): () => void
  /** A joined server placed a terminal in a panel of `workspaceId`; `panelId`
   *  null: every panel there showing no terminal asks again (Always-On Server
   *  Fixes REQ-022). */
  onTerminalPlaced(callback: (workspaceId: string, panelId: string | null) => void): () => void

  /** Get the current working directory of a PTY process by ID. */
  terminalGetCwd(ptyId: string): Promise<string | null>
  /** The terminal already running for this panel (started by another window,
   *  screen or the agent), with its recent output; null when none runs. */
  terminalAttach(workspaceId: string, panelId: string): Promise<{ ptyId: string; replay: string } | null>

  /** Read the persisted scrollback log for a terminal. */
  terminalLogRead(terminalId: string): Promise<string | null>

  /** Save terminal scrollback content (plain text) for session restore. */
  terminalScrollbackSave(ptyId: string, content: string): Promise<void>

  /** Notify main of a terminal panel's on-screen visibility. Used by the
   *  idle-suspend logic to SIGSTOP terminals that are offscreen and silent. */
  terminalSetVisibility(terminalId: string, visible: boolean): Promise<void>

  terminalClipboardWrite(text: string): Promise<void>
  terminalClipboardRead(): Promise<string>

  /** Request a process-wide WebGL context slot for a terminal panel. Chromium
   *  caps live WebGL contexts per GPU process (shared across windows), so the
   *  budget is brokered in main. Resolves true when granted; false means the
   *  panel should stay on xterm's DOM renderer. See src/main/webglBudget.ts. */
  webglRequestGrant(panelId: string): Promise<boolean>

  /** Release a terminal panel's WebGL context slot (on context loss / dispose). */
  webglReleaseGrant(panelId: string): Promise<void>

  // ---------------------------------------------------------------------------
  // Filesystem
  // ---------------------------------------------------------------------------

  /** Read a file as UTF-8 text. The optional workspaceId scopes path
   *  validation to the owning workspace's allowed roots. */
  fsReadFile(filePath: string, workspaceId?: string, editorRead?: boolean): Promise<string>

  /** Read a file as binary (ArrayBuffer). */
  fsReadBinary(filePath: string, workspaceId?: string): Promise<ArrayBuffer>
  /** The same, or null for a file larger than `maxBytes`, which is not read. */
  fsReadBinaryUpTo(filePath: string, workspaceId: string, maxBytes: number): Promise<ArrayBuffer | null>

  /** Write UTF-8 text to a file. */
  fsWriteFile(filePath: string, content: string, workspaceId?: string, editedPanelId?: string): Promise<void>

  /** Read a directory and return FileTreeNode entries. */
  fsItemModifiedTimes(root: string, targets: import('./types').ItemModifiedTimeTarget[], workspaceId: string): Promise<Array<number | null>>
  fsReadDir(dirPath: string, workspaceId?: string, includeFolderTools?: boolean): Promise<FileTreeNode[]>

  /** Quick file finder — matches file names only (flat result list). */
  fsSearch(rootPath: string, query: string, options?: FileSearchOptions, workspaceId?: string): Promise<FileSearchResult[]>

  /** Start watching a directory for changes. */
  fsWatchStart(dirPath: string, workspaceId?: string): Promise<void>

  /** Stop watching a directory. */
  fsWatchStop(dirPath: string, workspaceId?: string): Promise<void>

  /** Home directory on the host owning this workspace root. */
  fsHomeDirectory(rootPath: string): Promise<string | undefined>

  /** Allow a file outside the workspace that the user clicked a link to, for
   *  this window, as a file dialog pick would; a folder there opens in the
   *  system file manager. `none`: inside the workspace, not there, or no click. */
  fsAllowClickedFile(locator: string, workspaceId: string): Promise<ClickedFileAnswer>

  /** Stat a path to determine if it is a file or directory. */
  fsStat(filePath: string, workspaceId?: string): Promise<FileStat>

  /** Probe a path without treating an expected missing or denied result as an IPC failure. */
  fsProbe(filePath: string, workspaceId?: string): Promise<
    | { status: 'ok'; isDirectory: boolean; isFile: boolean }
    | { status: 'missing' | 'denied' }
  >

  /** Subscribe to filesystem watch events (main -> renderer). */
  onFsWatchEvent(
    callback: (event: { type: 'create' | 'update' | 'delete'; path: string }) => void,
  ): () => void

  // ---------------------------------------------------------------------------
  // Content search (ripgrep-backed Search view)
  // ---------------------------------------------------------------------------

  /** Start a streaming content search. The caller supplies a searchId (set in
   *  the store first) so streamed events can be correlated without a race.
   *  Cancels any previous search for this window. */
  searchStart(rootPath: string, searchId: string, options: SearchOptions, workspaceId?: string): Promise<string>

  /** Cancel the in-flight search for this window. */
  searchCancel(): Promise<void>

  /** Subscribe to streamed search result batches (main -> renderer). */
  onSearchResult(callback: (batch: SearchResultBatch) => void): () => void

  /** Subscribe to the terminal search event with final stats / error. */
  onSearchDone(callback: (event: SearchDoneEvent) => void): () => void

  // ---------------------------------------------------------------------------
  // Git
  //
  // Every git method takes the calling workspace's id as its REQUIRED last
  // argument (optional middle args are `| undefined` so the trailing id can be
  // required). The main process validates the cwd against that workspace's
  // registered roots, so a workspace can only run git inside its own scope —
  // mirroring how the fs* methods thread workspaceId.
  // ---------------------------------------------------------------------------

  /** Check if a path is inside a git repository. */
  gitIsRepo(dirPath: string, workspaceId: string): Promise<boolean>

  /** Discover git repos at or below `dirPath`, scanning at most `maxDepth`
   *  levels (default 1) and stopping at each repo found. Returns locators (one
   *  per repo) ready to hand back to the other git APIs as their cwd. */
  gitFindRepos(dirPath: string, maxDepth: number | undefined, workspaceId: string): Promise<string[]>

  /** Initialize a new git repository at the given directory. */
  gitInit(dirPath: string, workspaceId: string): Promise<void>

  /** List tracked + untracked files (git ls-files --cached --others --exclude-standard). */
  gitLsFiles(dirPath: string, workspaceId: string): Promise<string[]>

  /** Get git status for a repository. */
  gitStatus(cwd: string, workspaceId: string): Promise<{
    files: Array<{ path: string; index: string; working_dir: string }>
    current: string | null
    tracking: string | null
    ahead: number
    behind: number
  }>

  /** Get diff output for a file or the whole working tree. */
  gitDiff(cwd: string, filePath: string | undefined, workspaceId: string): Promise<string>

  /** Stage a file. */
  gitStage(cwd: string, filePath: string, workspaceId: string): Promise<void>

  /** Unstage a file. */
  gitUnstage(cwd: string, filePath: string, workspaceId: string): Promise<void>

  /** Commit staged changes with a message. */
  gitCommit(cwd: string, message: string, workspaceId: string): Promise<void>

  /** List git worktrees for a repository. */
  gitWorktreeList(cwd: string, workspaceId: string): Promise<Array<{
    path: string
    branch: string
    isBare: boolean
    isCurrent: boolean
  }>>

  /** Create a new git worktree at `targetPath` checked out on `branch`. When
   *  `options.createBranch` is true, the branch is created from `baseRef`
   *  (defaults to HEAD). */
  gitWorktreeAdd(
    repoCwd: string,
    branch: string,
    targetPath: string,
    options: { createBranch?: boolean; baseRef?: string; symlinkPaths?: string[] } | undefined,
    workspaceId: string,
  ): Promise<{ path: string; branch: string }>

  /** Remove a git worktree registration and delete its directory from disk. */
  gitWorktreeRemove(repoCwd: string, worktreePath: string, options: { force?: boolean } | undefined, workspaceId: string): Promise<void>

  /** Prune git worktree metadata for directories that no longer exist. */
  gitWorktreePrune(repoCwd: string, workspaceId: string): Promise<{ output: string }>

  /** Cheap status snapshot for a worktree — used for sidebar badges. */
  gitWorktreeStatus(worktreePath: string, workspaceId: string): Promise<{
    branch: string
    dirty: boolean
    ahead: number
    behind: number
    staged: number
    unstaged: number
    untracked: number
  } | null>

  /** Review committed and uncommitted changes in a worktree relative to the
   *  target branch before offering integration. */
  gitWorktreeReview(worktreePath: string, baseBranch: string, workspaceId: string): Promise<{
    branch: string
    baseBranch: string
    dirty: boolean
    canApply: boolean
    commits: Array<{ hash: string; message: string }>
    files: Array<{ path: string; status: string }>
    workingFiles: string[]
    diff: string
    truncated: boolean
    /** English, for the model and logs; the window shows `messageRef`. */
    message?: string
    reason?: 'compare-failed' | 'detached' | 'dirty' | 'no-commits'
    messageRef?: import('./i18n').MessageRef
  }>

  /** Fetch + checkout `toBranch` + merge `fromBranch` into it. Returns
   *  `{ ok: false, conflict }` on merge failure so the renderer can show a
   *  conflict prompt instead of throwing. */
  gitWorktreeMergeTo(
    repoCwd: string,
    fromBranch: string,
    toBranch: string,
    workspaceId: string,
  ): Promise<{ ok: true; result: unknown } | { ok: false; conflict: boolean; message: string; reason?: string; messageRef?: import('./i18n').MessageRef }>

  /** Fetch + merge `fromBranch` (the primary branch) into a worktree's own
   *  branch, run inside the worktree so the primary checkout is untouched. */
  gitWorktreeUpdateFrom(
    worktreePath: string,
    fromBranch: string,
    workspaceId: string,
  ): Promise<{ ok: true; result: unknown } | { ok: false; conflict: boolean; message: string; reason?: string; messageRef?: import('./i18n').MessageRef }>

  /** Check out an open pull request (including fork branches) into its own
   *  worktree via `gh pr checkout`. Requires the `gh` CLI. */
  gitWorktreeAddFromPr(
    repoCwd: string,
    prNumber: number,
    targetPath: string,
    options: { symlinkPaths?: string[] } | undefined,
    workspaceId: string,
  ): Promise<{ path: string; branch: string }>

  /** List open pull requests for the branch picker. Returns [] without `gh`. */
  gitPrList(
    repoCwd: string,
    workspaceId: string,
  ): Promise<Array<{ number: number; title: string; headRefName: string; author: string; isFork: boolean }>>

  /** Push the branch (with upstream) and open a GitHub PR via the `gh` CLI,
   *  falling back to a github.com compare URL when `gh` is unavailable. */
  gitCreatePR(
    worktreePath: string,
    branch: string,
    workspaceId: string,
  ): Promise<
    | { ok: true; created: boolean; url: string; fallback?: boolean }
    | { ok: false; message: string; reason?: string; messageRef?: import('./i18n').MessageRef }
  >

  /** Look up the PR for a branch via `gh`. Returns null when `gh` is missing
   *  or the branch has no PR. */
  gitPrStatus(
    worktreePath: string,
    branch: string,
    workspaceId: string,
  ): Promise<{ number: number; state: string; url: string; isDraft: boolean } | null>

  /** Push to remote. */
  gitPush(cwd: string, remote: string | undefined, branch: string | undefined, workspaceId: string): Promise<void>

  /** Pull from remote. */
  gitPull(cwd: string, remote: string | undefined, branch: string | undefined, workspaceId: string): Promise<{
    summary: { changes: number; insertions: number; deletions: number }
  }>

  /** Fetch from remote. */
  gitFetch(cwd: string, remote: string | undefined, workspaceId: string): Promise<void>

  /** Get commit log. */
  gitLog(cwd: string, maxCount: number | undefined, workspaceId: string): Promise<Array<{
    hash: string
    message: string
    author_name: string
    author_email: string
    date: string
  }>>

  /** List all branches. */
  gitBranchList(cwd: string, workspaceId: string): Promise<{
    current: string
    branches: Array<{
      name: string
      current: boolean
      commit: string
      label: string
      isRemote: boolean
    }>
  }>

  /** Create a new branch and switch to it. */
  gitBranchCreate(cwd: string, branchName: string, startPoint: string | undefined, workspaceId: string): Promise<void>

  /** Delete a branch. */
  gitBranchDelete(cwd: string, branchName: string, force: boolean | undefined, workspaceId: string): Promise<void>

  /** Checkout a branch. */
  gitCheckout(cwd: string, branchName: string, workspaceId: string): Promise<void>

  /** Get diff of staged changes. */
  gitDiffStaged(cwd: string, filePath: string | undefined, workspaceId: string): Promise<string>

  /** Stash changes. */
  gitStash(cwd: string, message: string | undefined, workspaceId: string): Promise<void>

  /** Pop stashed changes. */
  gitStashPop(cwd: string, workspaceId: string): Promise<void>

  /** Discard changes to a file (checkout -- file). */
  gitDiscardFile(cwd: string, filePath: string, workspaceId: string): Promise<void>

  // ---------------------------------------------------------------------------
  // Shell / Process Monitor
  // ---------------------------------------------------------------------------

  /** Subscribe to shell activity updates (main -> renderer). */
  onShellActivityUpdate(
    callback: (
      terminalId: string,
      activity: TerminalActivity,
      agentName: string | null,
      agentPresent: boolean,
    ) => void,
  ): () => void

  /** Subscribe to port scan updates (main -> renderer). */
  onShellPortsUpdate(callback: (terminalId: string, ports: number[]) => void): () => void

  /** Subscribe to agent-session stamps for terminal restore (main -> renderer).
   *  `session` is the agent session currently open in the terminal, or null
   *  when the agent exited (clears the persisted stamp). */
  onShellAgentSessionUpdate(
    callback: (terminalId: string, session: TerminalAgentSession | null) => void,
  ): () => void

  /** Subscribe to normalized agent-CLI hook events (push-based session
   *  identity / turn status / permission-wait, ingested by the terminal's
   *  runtime daemon and routed to the owning window). Mechanism only — the
   *  status/notification/session features wire onto this stream. */
  onShellAgentHookEvent(
    callback: (terminalId: string, event: AgentHookEvent) => void,
  ): () => void

  /** A coding agent's run changed: main keeps every run; a window shows a copy on its panel. */
  onCodingAgentRunChanged(
    callback: (workspaceId: string, run: CodingAgentRun, status?: CodingAgentRunStatus) => void,
  ): () => void

  /** A discarded run's worktree is gone. */
  onCodingAgentWorktreeRemoved(
    callback: (workspaceId: string, worktree: { id: string; path: string }) => void,
  ): () => void

  /** A joined server's worktree list for this app's workspace (Always-On Server REQ-007 AC2): its ids, paths as locators. */
  onCodingAgentServedWorktrees(
    callback: (workspaceId: string, worktrees: WorktreeMeta[]) => void,
  ): () => void

  /** The latest worktree list each joined server sent, for a window that loads after it. */
  codingAgentJoinedWorktrees(): Promise<Array<{ workspaceId: string; worktrees: WorktreeMeta[] }>>

  /** The latest copy of each coding-agent run joined servers sent, for a window that loads after them. */
  codingAgentJoinedRuns(): Promise<Array<{ workspaceId: string; run: CodingAgentRun; status?: CodingAgentRunStatus }>>

  /** A `cate.codingAgent.*` call made by this window itself (a run card's buttons), answered by main. */
  codingAgentCall(
    workspaceId: string, ownerPanelId: string, name: string, args: Record<string, unknown>,
  ): Promise<{ ok: true; result: unknown } | { ok: false; error: string }>

  /** Subscribe to CWD updates (main -> renderer). */
  onShellCwdUpdate(callback: (terminalId: string, cwd: string) => void): () => void

  /**
   * Report an agent's screen-derived state up to main. The renderer that owns
   * the xterm instance reads its buffer to detect prompt vs. working, and
   * pushes the result here so other windows' sidebars can mirror it.
   */
  shellReportAgentScreenState(terminalId: string, state: AgentState): void

  /** Subscribe to screen-state broadcasts from main (originating in any window). */
  onAgentScreenStateUpdate(
    callback: (terminalId: string, state: AgentState) => void,
  ): () => void

  /** Subscribe to git branch updates (main -> renderer). */
  onGitBranchUpdate(
    callback: (workspaceId: string, branch: string, isDirty: boolean) => void,
  ): () => void

  /** Start git monitoring for a workspace. */
  gitMonitorStart(workspaceId: string, rootPath: string): void

  /** Stop git monitoring for a workspace. */
  gitMonitorStop(workspaceId: string): void

  // ---------------------------------------------------------------------------
  // Settings
  // ---------------------------------------------------------------------------

  /** Get a single setting value. */
  workspaceDiagnostics(workspaceId: string, recheck?: boolean): Promise<import('./workspaceDiagnostics').WorkspaceReport | undefined>
  workspaceAboutGet(workspaceId: string): Promise<import('./workspaceConfig').WorkspaceAboutSnapshot>
  workspaceAboutSet(workspaceId: string, text: string): Promise<{ ok: boolean }>
  workspaceAboutOpen(workspaceId: string, file?: string): Promise<string>
  onWorkspaceAboutChanged(callback: (event: { workspaceId: string; value: import('./workspaceConfig').WorkspaceAboutSnapshot }) => void): () => void
  workspaceConfigGet(workspaceId: string): Promise<WorkspaceConfigSnapshot>
  workspaceConfigChange(workspaceId: string, change: WorkspaceConfigChange): Promise<{ ok: true } | { ok: false; code: string; messageRef: import('./i18n').MessageRef }>
  onSkillsConfigChanged(callback: () => void): () => void
  onWorkspaceConfigChanged(callback: (event: { workspaceId: string; config: ResolvedWorkspaceConfig; corruptBackup?: string; corruptKeepingValues?: boolean }) => void): () => void
  settingsGet<K extends keyof AppSettings>(key: K): Promise<AppSettings[K]>

  /** Set a single setting value. */
  settingsSet<K extends keyof AppSettings>(key: K, value: AppSettings[K]): Promise<void>

  /** Inspect a workspace's per-agent hook-file injection state (for the
   *  Settings UI). `locator` is the workspace's rootPath locator. */
  agentHooksInspect(locator: string): Promise<AgentHookAgentState[]>

  /** Get all settings. */
  settingsGetAll(): Promise<AppSettings>

  /** Reset all settings to defaults. */
  settingsReset(): Promise<void>

  /** List actor labels for Settings. The current human row never contains its id. */
  actorList(workspaceId?: string, actorId?: string): Promise<ActorSettingsView[]>

  /** Resolve Cate's persistent human id solely for panel creator attribution. */
  actorSelfId(): Promise<string | null>

  /** Read current actor identities and write history for one visible panel. */
  panelAttribution(workspaceId: string, panelId: string): Promise<PanelAttributionResult>

  /** Confirm interrupting an active actor before closing its claimed panel. */
  actorConfirmPanelClose(workspaceId: string, panelId: string): Promise<boolean>

  /** Claim one visible, unclaimed panel as the persistent human actor. */
  actorClaimPanel(workspaceId: string, panelId: string): Promise<{
    ok: boolean
    code?: string
    message?: string
    owner?: string
  }>

  /** Human-only claim release; confirms first when the holder is active. */
  actorForceReleasePanel(workspaceId: string, panelId: string): Promise<{ ok: boolean; code?: string; message?: string; messageRef?: import('./i18n').MessageRef }>

  /** Human-only process termination; confirms first when the actor is active. */
  actorTerminate(workspaceId: string, actorId: string): Promise<{
    ok: boolean
    code?: string
    message?: string
    /** What a window shows for `message`, when the refusal is a resource. */
    messageRef?: import('./i18n').MessageRef
    actorId?: string
    process?: 'terminal' | 'coding-agent' | null
    alreadyTerminated?: boolean
  }>

  /** Rename the current human without exposing its id to the renderer. */
  actorRenameSelf(displayName: string): Promise<void>

  /** Human-only rename affordance for another actor, keyed by opaque id. */
  actorRename(actorId: string, displayName: string): Promise<void>

  /** Human-only actor colour override; accepts configured accent slots only. */
  actorSetColor(actorId: string | undefined, color: string): Promise<{
    ok: boolean
    code?: string
    message?: string
    messageRef?: import('./i18n').MessageRef
    actor?: import('./types').Actor
  }>

  /** E2E-only actor authorization seams; main registers them only under CATE_E2E=1. */
  actorCapabilityGrant(holderActorId: string, capability: ActorCapability, targetActorId?: string): Promise<void>
  actorCapabilityRevoke(holderActorId: string, capability: ActorCapability, targetActorId?: string): Promise<void>
  actorActivitySet(actorId: string, activity: 'active' | 'idle'): Promise<void>
  actorTargetSet(workspaceId: string, actorId: string, panelId: string): Promise<void>
  actorConfirmResponseSet(confirmed: boolean): Promise<void>

  /** Record a renderer-side human write in the main-process panel ledger. */
  panelHumanWrite(workspaceId: string, panelId: string, action: string): void

  /** Get all transient UI state (minimap placement) from ui-state.json. */
  uiStateGetAll(): Promise<UIState>

  /** Set a single UI-state value. */
  uiStateSet<K extends keyof UIState>(key: K, value: UIState[K]): Promise<void>

  /** Another window set a UI-state key (PDF Thumbnails REQ-008). Returns unsubscribe. */
  onUIStateChanged(callback: (key: keyof UIState, value: unknown) => void): () => void

  /** PDF Thumbnails (Phase B): a PDF panel's page window moved or resized (debounced). */
  onPdfPagesBounds(callback: (message: import('./pdfPages').PdfPagesBoundsMessage) => void): () => void
  /** A PDF panel's page window closed; `quitting` when the app is quitting (no dock back). */
  onPdfPagesClosed(callback: (message: import('./pdfPages').PdfPagesClosedMessage) => void): () => void
  /** ⌘+ / ⌘− were pressed in a focused page window. */
  onPdfPagesZoom(callback: (message: import('./pdfPages').PdfPagesZoomMessage) => void): () => void
  /** Saved page-window bounds if they are still usable on today's displays, else null. */
  pdfPagesRestorable(saved: { bounds?: { x: number; y: number; width: number; height: number }; displayId?: number }): Promise<{ x: number; y: number; width: number; height: number } | null>

  /** Subscribe to setting-change broadcasts from main (key + new value). Returns unsubscribe. */

  /** Grant this window access to settings.json and return its absolute path so
   *  it can be opened in an editor panel. */
  settingsOpenInEditor(): Promise<string>

  /** Subscribe to full-settings broadcasts emitted when settings.json is edited
   *  externally. Returns unsubscribe. */
  onSettingsReloaded(callback: (settings: AppSettings) => void): () => void

  // ---------------------------------------------------------------------------
  // Session
  // ---------------------------------------------------------------------------


  /** Register a callback for flush-save requests from the main process. Returns unsubscribe. */
  onSessionFlushSave(callback: (requestId?: number) => void): () => void

  /** Notify the main process that the flush save completed. */
  sessionFlushSaveDone(requestId?: number): void

  /** Save project-local workspace + session state to .cooperate/ directory. */
  projectStateSave(
    rootPath: string,
    workspace: import('./types').ProjectWorkspaceFile,
    session: import('./types').ProjectSessionFile,
  ): Promise<void>

  /** Load project-local state from .cooperate/ directory. Returns null if not found. */
  projectStateLoad(rootPath: string): Promise<{
    workspace: import('./types').ProjectWorkspaceFile
    session: import('./types').ProjectSessionFile | null
  } | null>

  /** Load the per-workspace Cate Agent chats from .cooperate/chats.json (empty if absent). */
  agentStartingPointsGet(workspaceId: string, panelId?: string, nearby?: string[], chatId?: string): Promise<import('./startingPoints').StartingPoint[]>
  agentStartingPointQuote(workspaceId: string, chatId: string): Promise<string | undefined>
  projectChatArchive(root: string, id: string, mode: 'archive' | 'restore', stop?: boolean): Promise<{ ok: boolean; code?: string; workers?: number }>
  projectChatReads(rootPath: string, chatId: string): Promise<import('./provenance').ReadRecord[]>
  projectTimelineLoad(rootPath: string, chatId: string): Promise<import('./timeline').ChatTimelineFile | null>
  onProjectTimelineChanged(callback: (rootPath: string, chatId: string) => void): () => void
  projectChatsLoad(rootPath: string): Promise<import('./types').Chat[]>
  attachedChat(workspaceId: string, panelId: string, action: 'list', source?: undefined, saved?: import('./types').QuickChatState[]): Promise<import('./types').Chat[]>
  attachedChat(workspaceId: string, panelId: string, action: 'act', source: NonNullable<import('./types').Chat['quickSource']>): Promise<import('./types').Chat | null>
  attachedChat(workspaceId: string, panelId: string, action: 'continue', source: {index:number; entryId?:string}, chatId:string): Promise<import('./types').Chat | null>
  attachedChat(workspaceId: string, panelId: string, action: 'get' | 'open' | 'openNew' | 'close', source?: import('./types').QuickChatSource | import('./types').Chat['quickOutcome'], chatId?: string): Promise<import('./types').Chat | null>
  closeAttachedChats(targets: import('./types').AttachedChatCloseTarget[], checkOnly?: boolean): Promise<import('./types').AttachedChatCloseResult>

  /** Persist the whole per-workspace Cate Agent chat list to .cooperate/chats.json. */
  projectChatsSave(rootPath: string, chats: import('./types').Chat[], requireSuccess?: boolean, deletedQuick?: string): Promise<void>
  /** The workspace's watched voice conversation, kept beside its chats. */
  projectChatsWatchedGet(rootPath: string): Promise<string | null>
  projectChatsWatchedSet(rootPath: string, chatId: string | null): Promise<void>

  // ---------------------------------------------------------------------------
  // App
  // ---------------------------------------------------------------------------

  /** Subscribe to folder/file paths forwarded from the OS — e.g. the user
   *  dropped a folder on the dock icon or opened one via "Open With Cate".
   *  Returns an unsubscribe function. */
  onOpenPath(callback: (filePath: string) => void): () => void

  // ---------------------------------------------------------------------------
  // Dialog
  // ---------------------------------------------------------------------------

  /** Open a native folder picker. Returns the selected path or null if canceled. */
  /** `startIn`: an absolute folder the picker opens in. */
  chooseSourceFile(mode: 'open' | 'create' | 'folder', formats?: string[]): Promise<string | null>
  openFolderDialog(startIn?: string): Promise<string | null>

  /** Open a native image picker for the canvas wallpaper. Returns the selected
   *  absolute path or null if canceled. */
  openImageDialog(workspaceId?: string): Promise<string | null>

  /** Video Support (REQ-016): search a transcript's cues. `mtimeMs` and `size`
   *  key main's index cache, so an unchanged file is indexed once. */
  mediaTranscriptSearch(request: {
    path: string; mtimeMs: number; size: number; cues: import('./media/transcript').Cue[]
    query: string; speaker?: string; limit?: number; duration?: number
  }): Promise<import('./media/transcript').TranscriptHit[]>
  /** Video Support (REQ-015 AC4): a native picker for a transcript file,
   *  opening in `startIn` (the media's folder). The absolute path, or null. */
  openTranscriptDialog(workspaceId: string, startIn?: string): Promise<string | null>
  /** Video Support (REQ-023): save a PNG as `<dirPath>/<baseName>` inside the
   *  workspace, creating the folder; a clash becomes `<name> 2.png`, … */
  mediaSaveFrame(workspaceId: string, dirPath: string, baseName: string, png: Uint8Array): Promise<{ path: string } | { error: 'outside-workspace' | 'bad-name' | 'write-failed' }>
  /** Open a video or audio file at a time and bring it into view, in whichever window holds it. */
  mediaShowAt(workspaceId: string, path: string, at: number): Promise<unknown>
  /** Set (or with null, forget) a media file's chosen transcript; main tells every window. */
  mediaTranscriptChoiceSet(workspaceId: string, mediaPath: string, transcriptPath: string | null): Promise<void>
  /** Every transcript choice main holds for a workspace. */
  mediaTranscriptChoicesGet(workspaceId: string): Promise<Record<string, string>>
  onMediaTranscriptChoiceChanged(callback: (change: { workspaceId: string; mediaPath: string; transcriptPath: string | null }) => void): () => void

  /** Read a canvas-wallpaper image file as a `data:` URL (or null if the path is
   *  missing, not an image, or too large). Reads in main, so the file may live
   *  outside the workspace allowed roots. */
  readCanvasBackgroundImage(filePath: string, workspaceId?: string): Promise<string | null>

  /** Open a native Save-As dialog. Returns the chosen path or null if canceled.
   *  defaultName is used as the filename pre-fill, defaultPath as the starting
   *  directory + filename (takes precedence). The returned path is the canonical
   *  (realpath-of-parent + basename) form that the main process granted access
   *  to — store that exact string on the panel state to keep future
   *  reads/writes aligned with the grant set. */
  saveFileDialog(payload?: { defaultName?: string; defaultPath?: string }): Promise<string | null>

  /** Native unsaved-changes confirmation. Returns 'save' | 'discard' | 'cancel'.
   *  `filePath`, when supplied for a single dirty file, is shown as the dialog
   *  detail so the user can see exactly which file on disk is about to change. */
  /** `elsewhere`: another screen has the unsaved edits (Close Anyway: 'discard', or 'cancel'). */
  confirmUnsavedChanges(payload: { fileName?: string; fileCount?: number; multiple?: boolean; filePath?: string; elsewhere?: { screens: string[] } }): Promise<'save' | 'discard' | 'cancel'>

  /** Native confirmation shown when closing a terminal whose PTY is currently
   *  running a foreground process (a dev server, an editor, an agent like Claude
   *  or Codex, …). `processName`, when known for a single terminal, is shown so
   *  the user sees what is about to be killed. Returns 'close' | 'cancel'. */
  confirmCloseTerminal(payload: { count: number; processName?: string | null }): Promise<'close' | 'cancel'>

  /** Native confirmation shown when closing a canvas panel. When the canvas is
   *  not the last and has open panels, returns 'move' | 'delete' | 'cancel'.
   *  Otherwise returns 'close' | 'cancel'. */
  confirmCloseCanvas(payload: { panelCount: number; isLast: boolean }): Promise<'move' | 'delete' | 'close' | 'cancel'>

  /** Confirm reloading the canvas after workspace.json changed on disk. */
  confirmReloadWorkspace(payload: { name?: string }): Promise<'reload' | 'cancel'>

  /** Native confirmation shown when discarding an agent job, which deletes its
   *  worktree and closes its terminals. The detail adapts to what the job has.
   *  Returns 'discard' | 'cancel'. */
  confirmDiscardJob(payload: { hasWorktree?: boolean; terminalCount?: number }): Promise<'discard' | 'cancel'>

  /** Native confirmation shown when the agent panel's working directory is
   *  switched to another worktree, which disposes its open chats and reopens a
   *  single fresh one in the new checkout. Returns 'switch' | 'cancel'. */
  confirmSwitchAgentWorktree(payload: { chatCount: number; hasMessages: boolean; worktreeName?: string }): Promise<'switch' | 'cancel'>

  /** Native confirmation shown when external files/folders are dropped onto the
   *  file explorer. Returns 'copy' (duplicate into the directory), 'move'
   *  (relocate into the directory, removing the originals), or 'cancel'. */
  confirmImportEntries(payload: { count: number; destName: string }): Promise<'copy' | 'move' | 'cancel'>

  /** Native dialog asking where a Cmd/Ctrl+clicked terminal link should open,
   *  shown the first time while the terminalLinkOpenTarget setting is 'ask'.
   *  Returns 'canvas' (in-app browser panel), 'external' (system browser), or
   *  'cancel'. The renderer remembers the choice by writing the setting. */
  promptTerminalLinkOpen(url: string): Promise<'canvas' | 'external' | 'cancel'>

  // ---------------------------------------------------------------------------
  // Workspace trust (GHSA-8769-jp52-985f)
  // ---------------------------------------------------------------------------

  /** Locators the user has explicitly trusted to auto-restore process-bearing
   *  panels (agent/terminal/browser/extension) and load project MCP config.
   *  Machine-local — a repo can never vouch for itself. */
  projectTrustGet(): Promise<string[]>

  /** Record or revoke a trust decision. Returns the updated list. */
  projectTrustSet(locator: string, trusted: boolean): Promise<string[]>

  // ---------------------------------------------------------------------------
  // Browser history + bookmarks (global, shared across all workspaces/windows)
  // ---------------------------------------------------------------------------

  /** Record a page visit in the global browsing history (deduped by URL). */
  browserHistoryRecord(url: string, title: string): Promise<void>

  /** Get the full browsing history, most-recent first. */
  browserHistoryGet(): Promise<import('./types').BrowserHistoryEntry[]>

  /** Query history by URL/title substring for URL-bar autocomplete. */
  browserHistoryQuery(query: string, limit: number): Promise<import('./types').BrowserHistoryEntry[]>

  /** Remove a single history entry by URL. */
  browserHistoryRemove(url: string): Promise<void>

  /** Clear all browsing history. */
  browserHistoryClear(): Promise<void>

  /** Get all bookmarks/favorites, most-recently-added first. */
  browserBookmarksGet(): Promise<import('./types').BrowserBookmark[]>

  /** Add a bookmark (idempotent by URL). */
  browserBookmarksAdd(url: string, title: string): Promise<void>

  /** Remove a bookmark by URL. */
  browserBookmarksRemove(url: string): Promise<void>

  /** Clear the shared browser session's cookies/cache/storage + history. */
  browserClearData(): Promise<void>

  /** Clear the research jar only — its cookies, cache and storage. Never
   *  touches the authenticated jar, any proxy session, or history. Returns
   *  what was actually cleared so the UI can report it (REQ-030). */
  browserClearResearchData(): Promise<BrowserResearchClearReport>
  browserResearchGrants(): Promise<Array<{ host: string; cookieCount: number; newest: number }>>
  browserClearResearchSite(args: { host: string }): Promise<{ removed: number }>

  /** Store a search provider's API key, encrypted via safeStorage. Resolves to
   *  null on success, or why it could not be stored (REQ-012 — never a silent
   *  plaintext fallback): `unavailable` when the OS has no secure storage,
   *  else `failed` with the technical detail. The key travels one way only. */

  /** Forget a search provider's stored API key. With a joined workspace's id: its
   *  server's key (Always-On Server Q-3). */
  searchKeyClear(providerId: string, workspaceId?: string): Promise<void>

  /** Whether a usable key is stored for a provider. Never returns the key. With a
   *  joined workspace's id: whether its server has it. */
  searchKeyStatus(providerId: string, workspaceId?: string): Promise<SearchKeyStatus>

  /** Subscribe to history changes (any window's mutation, or an external edit). */
  onBrowserHistoryChanged(callback: () => void): () => void

  /** Subscribe to bookmark changes (any window's mutation, or an external edit). */
  onBrowserBookmarksChanged(callback: () => void): () => void

  /** Get the persisted sidebar arrangement (workspace order + active workspace). */
  sidebarSessionGet(): Promise<SidebarSession | null>

  /** Persist the sidebar arrangement (workspace order + active workspace). */
  sidebarSessionSet(session: SidebarSession): Promise<void>
  /** Keep this window's workspaces with no folder in the app's memory (never on
   *  disk) so a window opened later in the same run gets them back (REQ-009 AC7). */
  sessionKeepFolderless(snapshots: import('./types').SessionSnapshot[]): Promise<void>
  /** The workspaces with no folder kept by a window that has closed; once. */
  sessionTakeFolderless(options?: { includeUnowned?: boolean; workspaceId?: string }): Promise<import('./types').SessionSnapshot[]>
  /** The left sidebar's sections, width and hidden list (sidebar.json `nav`). */
  navSidebarGet(): Promise<import('./navSidebar').NavSidebarState>
  navSidebarSet(nav: import('./navSidebar').NavSidebarState): Promise<void>
  /** Another window saved the sidebar state. */
  onNavSidebarChanged(callback: (nav: import('./navSidebar').NavSidebarState) => void): () => void
  /** What this main window should draw for the Navigator: open it (at these bounds), or not. */
  navigatorHostGet(): Promise<import('./navigator').NavigatorHostMessage>
  navigatorViewReady(generation: number, ready: boolean): void
  navigatorStatusGet(): Promise<import('./navigator').NavigatorStatus>
  navigatorSelectWorkspace(workspaceId: string): Promise<void>
  navigatorSetPoppedOut(poppedOut: boolean): Promise<void>
  navigatorSetFollow(follow: boolean): Promise<void>
  onNavigatorHost(callback: (message: import('./navigator').NavigatorHostMessage) => void): () => void
  onNavigatorStatus(callback: (status: import('./navigator').NavigatorStatus) => void): () => void

  /** What a window restoring at its start reopens (`roots` null: the newest saved
   *  session's workspaces), and for those on a server how each is reached and its layout
   *  as last saved here (Remote Works Like Local Spec §7.5). */
  workspaceReopenInfo(roots: string[] | null): Promise<{ roots: string[]; servers: Array<{ rootPath: string; name: string; connection: Extract<RuntimeConnection, { kind: 'server' }>; snapshot?: SessionSnapshot }> }>

  /** Server workspaces' layouts as just saved, kept with the history. */
  workspaceSnapshotsSave(saved: Array<{ rootPath: string; snapshot: SessionSnapshot }>): Promise<void>

  /** A workspace declined at a start leaves the saved sessions ("Don't open" is also "stop asking"). */
  workspaceSessionsDrop(rootPath: string): Promise<void>

  // ---------------------------------------------------------------------------
  // Layouts
  // ---------------------------------------------------------------------------

  // `workspaceId`: the workspace in front. A joined one's saved layouts are its
  // server's one list (Always-On Server REQ-022 AC1); otherwise this computer's.

  /** Save a named layout snapshot. */
  layoutSave(name: string, layout: unknown, workspaceId?: string): Promise<void>

  /** List names of all saved layouts. */
  layoutList(workspaceId?: string): Promise<string[]>
  /** The shortcuts the native menu shows while this window is focused: a joined server's, or null for this computer's (GAP-034). */
  menuShortcutsShown(shortcuts: unknown): Promise<void>

  /** Load a named layout snapshot. Returns null if not found. */
  layoutLoad(name: string, workspaceId?: string): Promise<unknown>

  /** Delete a named layout. */
  layoutDelete(name: string, workspaceId?: string): Promise<void>

  /** Capture a webview's content and save as PNG. Returns file path + data URL or
   *  null. Pass `{ wantDataUrl: false }` (CLI/agent path) to skip the base64
   *  encode and get back only the file path; `saveTo: 'temp'` writes into the OS
   *  temp dir instead of the Desktop (default). */
  webviewScreenshot(webContentsId: number, options: { wantDataUrl: false; saveTo?: 'desktop' | 'temp' }): Promise<{ filePath: string } | null>
  webviewScreenshot(webContentsId: number, options?: { wantDataUrl?: boolean; saveTo?: 'desktop' | 'temp' }): Promise<{ filePath: string; dataUrl: string } | null>

  browserViewCreate(request: BrowserViewCreateRequest): Promise<BrowserViewState | null>
  browserViewCommand(panelId: string, webContentsId: number, command: BrowserViewCommand): Promise<unknown>
  browserViewDestroy(panelId: string, webContentsId: number, attachmentId?: number): Promise<void>
  browserViewSetBounds(panelId: string, webContentsId: number, layout: BrowserViewLayout): void
  onBrowserViewEvent(callback: (event: BrowserViewEvent) => void): () => void

  /** Main-process agent-browser control plane. The target must be a webview
   *  guest of the calling window. See main/ipc/browserControl. */
  browserControl(request: {
    op:
      | 'registerAgentBrowser'
      | 'agentBrowser'
      | 'downloads'
      | 'extract'
    webContentsId: number
    panelId?: string
    tabId?: string
    method?: string
    args?: Record<string, unknown>
  }): Promise<{
    error?: string
    ok?: boolean
    result?: unknown
    /** `extract` only: the guest's serialised DOM and the URL it was loaded from. */
    title?: string
    html?: string
    url?: string
    /** `extract` only: a high-confidence main-frame challenge signal. */
    challengeHint?: 'cloudflare'
    cursor?: {
      kind: 'move' | 'click' | 'dblclick' | 'hover' | 'drag' | 'scroll' | 'type' | 'press'
      x?: number
      y?: number
      rect?: [number, number, number, number]
      label: string
    }
    downloads?: Array<{ url: string; filePath: string; state: string; at: number }>
  }>

  /** Configure the proxy for a browser panel's session partition (issue #241).
   *  Pass an empty/undefined proxyUrl to use a direct connection. */
  browserSetProxy(partition: string, proxyUrl?: string): Promise<void>

  /** Chrome profile metadata and imported-password count. Never includes a password.
   *  With a joined `workspaceId`, the count and safe keeping are its server's (REQ-038). */
  browserCredentialProfiles(workspaceId?: string): Promise<import('./types').BrowserCredentialProfilesResult>
  /** All saved credential metadata for the in-browser password manager: a joined workspace's server's. */
  browserCredentialList(workspaceId?: string): Promise<import('./types').BrowserCredentialSuggestion[]>
  /** Explicitly import one discovered Chrome profile into Cate's encrypted store (a joined workspace's server's). */
  browserCredentialImport(profileId: string, workspaceId?: string): Promise<{ imported: number; skipped: number; total: number }>
  /** Import Chrome's portable CSV export selected through Cate's native file picker. */
  browserCredentialImportFile(workspaceId?: string): Promise<{
    canceled: boolean
    imported: number
    skipped: number
    total: number
  }>
  browserCredentialRemove(credentialId: string, workspaceId?: string): Promise<void>
  /** Matching usernames for the current URL of an owned browser guest, or of a joined
   *  workspace's page on its server (`served`). */
  browserCredentialSuggestions(webContentsId: number, served?: { workspaceId: string; panelId: string }): Promise<{
    suggestions?: import('./types').BrowserCredentialSuggestion[]
    error?: string
  }>
  /** Main-process-only decrypt + agent-browser fill; password never returns over IPC. A joined
   *  workspace's page (`workspaceId`, `panelId`) is filled on its server, from its store. */
  browserCredentialFill(request: {
    webContentsId: number
    credentialId: string
    targetId: string
    workspaceId?: string
    panelId?: string
  }): Promise<{ ok?: true; error?: string }>
  browserCredentialClear(workspaceId?: string): Promise<void>

  /** Initiate a native OS file drag from the renderer. */
  nativeFileDrag(filePath: string): Promise<void>

  // ---------------------------------------------------------------------------
  // Shell utilities
  // ---------------------------------------------------------------------------

  fsDelete(filePath: string, workspaceId?: string): Promise<void>
  fsRename(oldPath: string, newPath: string, workspaceId?: string): Promise<void>
  fsMkdir(dirPath: string, workspaceId?: string): Promise<void>
  fsCopy(srcPath: string, destDir: string, workspaceId?: string): Promise<string>
  /** Import external files/folders (dragged in from the OS) into `destDir`,
   *  which must resolve inside a workspace root. `mode` is 'copy' or 'move'.
   *  Returns the created destination paths and a count of entries that failed. */
  fsImportEntries(sources: string[], destDir: string, mode: 'copy' | 'move', workspaceId?: string): Promise<{ created: string[]; failed: number }>
  shellShowInFolder(filePath: string, workspaceId?: string, ancestorOf?: string): Promise<void>
  /** Open a validated local file in its OS-default application. */
  shellOpenPath(filePath: string, workspaceId?: string, reportFailure?: boolean): Promise<void>

  // ---------------------------------------------------------------------------
  // Notifications
  // ---------------------------------------------------------------------------

  /** Send an OS notification via the main process. */
  notifyOS(payload: { title: string; body: string; action?: NotificationAction }): Promise<void>

  uiBreakpoint(payload: { workspaceId: string }): void
  interruptState(): Promise<{ pending: Interrupt[]; resolvedIds: string[]; resolved?: Interrupt[]; drafts?: Record<string, import('./types').InterruptAnswerDraft> }>
  mapState(request: {workspaceId: string; mapId?: string}): Promise<import('./mapBridge').MapStatePayload>
  mapOp(request: import('./mapBridge').MapTransportRequest): Promise<unknown>
  mapOpen(request: {workspaceId: string; path?: string}): Promise<{mapId: string} | import('./boards').BoardFailure | null>
  mapReadMarks(request: {workspaceId: string; mapId: string}): Promise<Record<string, number>>
  mapMarkRead(request: {workspaceId: string; mapId: string; node: string; index: number}): Promise<void>
  mapDismissHandoff(request: {workspaceId: string; mapId: string; cursor: string}): Promise<void>
  onMapState(callback: (state: import('./mapBridge').MapStatePayload) => void): () => void
  onMapOpen(callback: (request: import('./mapBridge').MapOpenedPayload) => void): () => void
  artifactView(request: { workspaceId: string; artifactId: string }): Promise<import('./artifacts').ArtifactViewResult>
  artifactSetSize(request: { workspaceId: string; artifactId: string; size: import('./artifacts').ArtifactSize }): Promise<void>
  artifactCopyText(text: string): Promise<boolean>
  /** Every artifact in the workspace (Navigator). Empty where artifacts are not available. */
  artifactList(workspaceId: string): Promise<import('./artifacts').ArtifactSummary[]>
  artifactRename(request: { workspaceId: string; artifactId: string; label: string }): Promise<import('./artifacts').ArtifactActionResult<{ label: string }>>
  /** Keep in workspace / Move: `destination` is the folder the user picked (absolute, or relative to the workspace). */
  artifactRelocate(request: { workspaceId: string; artifactId: string; destination: string }): Promise<import('./artifacts').ArtifactActionResult<{ folder: string }>>
  /** The folder picker for Keep in workspace… / Move…, opened in `<workspace>/artifacts/`. Null when cancelled. */
  artifactPickFolder(request: { workspaceId: string; artifactId: string }): Promise<string | null>
  artifactDelete(request: { workspaceId: string; artifactId: string }): Promise<import('./artifacts').ArtifactActionResult<{ folderLeft?: true }>>
  /** Opens the save dialog (suggesting `<folder-name>.html`) and writes the file. */
  artifactExportHtml(request: { workspaceId: string; artifactId: string }): Promise<import('./artifacts').ArtifactExportResult>
  /** Download… a file of a workspace on another computer (REQ-041): this computer's save dialog in
   *  its Downloads folder, then the file read in ranges. Resolves when it ends. */
  fileDownload(locator: string, workspaceId?: string): Promise<import('./types').FileDownloadResult>
  /** Cancel a download under way (its notice's Cancel): no partial file is left. */
  fileDownloadCancel(id: string): Promise<void>
  /** A new chat takes over an artifact whose creator chat was deleted. `actorId` null clears it. */
  artifactSetCreatorChat(request: { workspaceId: string; artifactId: string; actorId: string | null }): Promise<import('./artifacts').ArtifactActionResult<{ creatorChat: string | null }>>
  /** Send (REQ-029): writes `changes.json` and delivers the release brief to the creator chat. */
  artifactSendChanges(request: { workspaceId: string; artifactId: string; baseline: unknown; data: unknown; note?: string | null }): Promise<import('./artifacts').ArtifactSendResult>
  /** This window's viewers with unsent changes, by label (asked about at quit). */
  artifactUnsentState(labels: string[]): void
  /** The answer to a quit's question: true to go on quitting, false when the user cancelled. */
  artifactUnsentQuitDone(proceed: boolean): void
  /** Quit asks this window for the unsent changes of every window; `others` are the other windows' labels. */
  onArtifactUnsentQuit(callback: (request: { others: string[] }) => void): () => void
  /** The quit dialog's Send or Discard, carried to the other windows; resolves why a send failed, or null. */
  artifactUnsentSettleOthers(action: 'send' | 'discard'): Promise<string | null>
  /** Main asks this window to send or discard all its unsent changes without asking. */
  onArtifactUnsentSettle(callback: (action: 'send' | 'discard') => Promise<string | null>): () => void
  /** ⌘⇧⏎ was pressed inside an artifact's frame in this window. */
  onArtifactSendKey(callback: (payload: { webContentsId: number }) => void): () => void
  onArtifactChanged(callback: (payload: import('./artifacts').ArtifactChangedPayload) => void): () => void
  onArtifactOpen(callback: (payload: import('./artifacts').ArtifactOpenedPayload) => void): () => void
  /** `forDisplay`: the caller shows a rejection through `shownText`, so it may carry a message tag. */
  boardState(request: {workspaceId: string; boardId?: string; forDisplay?: boolean}): Promise<import('./boardBridge').BoardStatePayload>
  boardOp(request: import('./boards').BoardOperationRequest): Promise<unknown>
  boardReadMarks(request: {workspaceId: string; boardId: string}): Promise<Record<string, number>>
  boardMarkRead(request: {workspaceId: string; boardId: string; card: string; index: number}): Promise<void>
  boardDetail(request: {workspaceId: string; card: string; forDisplay?: boolean}): Promise<import('./boardBridge').BoardDetailResult>
  boardOpen(request: {workspaceId: string; path?: string}): Promise<{boardId: string} | null>
  onBoardState(callback: (state: import('./boardBridge').BoardStatePayload) => void): () => void
  onBoardOpen(callback: (request: {workspaceId: string; boardId: string; actorId?: string; panelId?: string}) => void): () => void
  teamSpawnOptions(request: { workspaceId: string }): Promise<import('./teams').HumanSpawnOptions>
  teamSpawn(request: import('./teams').HumanSpawnRequest): Promise<import('./teams').HumanSpawnReply>
  panelTakeOver(request: { workspaceId: string; panelId: string }): Promise<{ ok: boolean; changed?: boolean; owner?: string }>
  workerPanelRestore(request: { workspaceId: string; panelId: string; parentActorId?: string }): Promise<{ ok: boolean; changed?: boolean; owner?: string }>
  /** Bring an agent's skills up to date with its saved conversation. The overview tells of the change. */
  agentOverviewSkills(workspaceId: string, actorId: string): Promise<void>
  agentOverviewGet(workspaceId: string): Promise<import('./agentOverview').AgentOverview[]>
  agentOverviewToolsGet(workspaceId: string): Promise<import('./externalTools/types').ToolCallEvent[]>
  onAgentOverviewChanged(callback: (state: { workspaceId: string; overviews: import('./agentOverview').AgentOverview[]; toolEvents?: import('./externalTools/types').ToolCallEvent[] }) => void): () => void
  agentSnapshotStats(actorId: string): Promise<{ entryId?: string }>
  agentSetGoal(actorId: string, goal: string): Promise<{ ok: true; previous: string | null }>
  pauseSet(request: { workspaceId: string; scope: import('./teams').PauseScope; paused: boolean }): Promise<import('./teams').PauseState>
  pauseState(workspaceId: string): Promise<import('./teams').PauseState>
  onPauseState(callback: (state: { workspaceId: string } & import('./teams').PauseState) => void): () => void
  teamState(workspaceId: string): Promise<import('./types').TeamState>
  onTeamState(callback: (state: { workspaceId: string } & import('./types').TeamState) => void): () => void
  lockState(workspaceId?: string): Promise<import('./locks').Lock[]>
  onLockState(callback: (state: { workspaceId: string; locks: import('./locks').Lock[] }) => void): () => void
  onInterruptState(callback: (state: { pending: Interrupt[]; resolvedIds: string[]; resolved?: Interrupt[]; drafts?: Record<string, import('./types').InterruptAnswerDraft> }) => void): () => void
  interruptDraft(request: { id: string; draft: import('./types').InterruptAnswerDraft }): Promise<void>
  /** Which of a pending file question's suggested files are still there. */
  interruptSuggestedFiles(id: string, index: number): Promise<string[]>
  interruptOpenToolFile(id: string, field: string, index: number, itemId?: string): Promise<boolean>
  interruptValidateTool(id: string, args: Record<string, unknown>, itemId?: string): Promise<string | undefined>
  interruptRespond(response: { id: string; resolution: Exclude<InterruptResolution, 'timeout'>; answer?: Interrupt['answer'] }): Promise<void>
  interruptClear(response: { id: string }): Promise<void>
  needsYouDismiss(target: string | { actorId: string; workspaceId: string }): Promise<{ seen: string[]; failed: string[] }>
  agentClearQuestion(actorId: string): Promise<void>
  onNeedsYouDismissed(callback: (panelId: string) => void): () => void

  /** Subscribe to notification action events (OS notification clicked, main -> renderer). */
  onNotifyAction(callback: (action: NotificationAction) => void): () => void

  // ---------------------------------------------------------------------------
  // Window management
  // ---------------------------------------------------------------------------

  /** Minimize the calling window. Used by the custom window controls on the
   *  frameless Windows/Linux chrome. */
  windowMinimize(): Promise<void>

  /** Toggle maximize/restore on the calling window. */
  windowToggleMaximize(): Promise<void>
  windowCursorPosition(): Promise<Point | null>
  windowMoveZoomPointer(previous: Point, next: Point): Promise<Point | null>

  /** Close the calling window. */
  windowToggleFullscreen(): Promise<void>
  windowForceReload(): Promise<void>
  browserShortcut(action: import('./types').BrowserShortcutAction): Promise<void>
  windowClose(): Promise<void>

  /** Close every detached (dock) window belonging to a workspace. Used when the
   *  workspace is reloaded so its detached windows are discarded with it. */
  windowsCloseForWorkspace(workspaceId: string): Promise<void>
  runActionInMain(action: string): Promise<void>
  revealInMainNavigator(locator: string): Promise<void>
  onRevealFromDock(callback: (workspaceId: string, locator: string) => void): () => void
  workspaceSearchPinInMain(request: import('./workspaceSearch').WorkspaceSearchPinRequest): Promise<void>
  onWorkspaceSearchPinFromDock(callback: (request: import('./workspaceSearch').WorkspaceSearchPinMainRequest) => void): () => void

  // Context capture (Context Service, Requirements §7.3)
  /** Report a hotkey capture record to main (one-way) as soon as it is assembled. */
  contextCaptured(record: import('./contextCapture').CaptureRecord): void
  /** Every capture record main receives, from any window. */
  onContextCaptureBroadcast(callback: (record: import('./contextCapture').CaptureRecord) => void): () => void
  /** A context action caught by a guest before-input-event hook or a hidden menu item. */
  onContextAction(callback: (action: import('./shortcutPlatform').GuestForwardedAction, dictationTargetId?: string) => void): () => void
  /** This renderer's BrowserWindow id (synchronous; cached after the first call). */
  contextWindowId(): number
  contextReadGuest(webContentsId: number): Promise<unknown>
  /** A <webview> guest in this window gained focus ([ASSUMPTION-01] fallback). */
  onContextGuestFocus(callback: (payload: { webContentsId: number }) => void): () => void
  /** Dock window: place the pinned readout in the main window instead. */
  contextReadoutPinInMain(request: { record: import('./contextCapture').CaptureRecord | null }): Promise<void>
  onContextReadoutPinFromDock(callback: (request: { workspaceId: string; record: import('./contextCapture').CaptureRecord | null }) => void): () => void
  /** Tell main whether this window's floating readout is open, so Escape in a
   *  focused browser or extension guest can close it (REQ-025 AC3). */
  contextReadoutState(open: boolean): void
  /** A focused guest pressed Escape while the floating readout was open. */
  onContextReadoutClose(callback: () => void): () => void
  /** Copy action (REQ-032–033): main writes the token and the HTML flavor for
   *  this envelope in one clipboard call and reports whether it succeeded. */
  contextCopy(envelope: import('./contextCapture').ContextEnvelope): Promise<{ ok: true; text: string } | { ok: false; error: string }>
  /** Video Support (REQ-027): one clipboard write of the frame image plus the
   *  moment context; `framePath` (the saved PNG) rides in the HTML. */
  contextCopyWithImage(envelope: import('./contextCapture').ContextEnvelope, png: Uint8Array, framePath: string | null): Promise<{ ok: true; text: string } | { ok: false; error: string }>

  // Phase 13 — Ctrl+Tab switcher (REQ-009)
  /** Claim native keyboard focus after a canvas action actually ran. */
  canvasClaimKeyboard(): void
  /** Tell main whether this window's switcher is open, so a focused guest's
   *  Tab / arrows / Escape and modifier key-ups are forwarded, not delivered. */
  canvasSwitcherState(open: boolean): void
  /** A switcher key (or any key-up) from a focused guest while the switcher is open. */
  onCanvasSwitcherKey(callback: (event: import('./switcherKeys').GuestSwitcherKey) => void): () => void

  /** Set the OS title of the calling window. Drives the macOS native tab label. */
  windowSetTitle(title: string, workspace?: import('./windowSwitcher').WindowWorkspaceLabel): Promise<void>
  onWindowSwitcherView(callback: (view: import('./windowSwitcher').WindowSwitcherView | null) => void): () => void
  windowSwitcherChoice(sessionId: number, targetId: number | null): void
  openWindowSwitcher(): void
  windowSwitcherRecording(recording: boolean): void

  /** Merge a partial into the boot snapshot so the next cold launch constructs
   *  the BrowserWindow with the persisted theme/background/appearance. */
  bootSnapshotWrite(partial: Record<string, unknown>): Promise<void>

  /** Synchronous cached check: is the calling window maximized? Backs the
   *  maximize/restore glyph swap in the custom window controls. */
  isWindowMaximized(): boolean

  /** Subscribe to the calling window's maximize-state changes. Fires with the
   *  new boolean whenever the window is maximized or restored. */
  onWindowMaximizeChange(callback: (isMaximized: boolean) => void): () => void

  // ---------------------------------------------------------------------------
  // Panel transfer (cross-window)
  // ---------------------------------------------------------------------------

  /** Acknowledge receipt of a panel transfer (flushes buffered terminal data). */
  panelTransferAck(ptyId?: string): Promise<void>

  /** Subscribe to incoming panel transfers (main -> renderer). */
  onPanelReceive(callback: (snapshot: PanelTransferSnapshot) => void): () => void

  // ---------------------------------------------------------------------------
  // Cross-window drag-and-drop
  // ---------------------------------------------------------------------------

  /** Panel was dropped on desktop — create a new dock window. Resolves to
   *  `null` when the main window is in macOS native fullscreen; the caller
   *  should treat that as "detach refused" and keep the panel where it was. */
  dragDetach(snapshot: PanelTransferSnapshot, workspaceId?: string): Promise<number | null>

  /** Synchronous cached check: is the main window currently in native
   *  fullscreen? Drag handlers use this to refuse cross-window detach
   *  without an IPC round-trip per mousemove. */
  isMainWindowFullscreen(): boolean

  /** Subscribe to drag end events (main -> renderer), targeted to one drag session. */
  onDragEnd(callback: (dragId: string) => void): () => void

  /** Subscribe to native-fullscreen state changes. Fires with the new boolean
   *  whenever any Cate window enters or leaves macOS native fullscreen. */
  onFullscreenChange(callback: (isFullscreen: boolean) => void): () => void

  /** Subscribe to external edits of a project's workspace.json. Fires when the
   *  on-disk file is found to differ from what Cate last wrote (i.e. a reload
   *  should be offered). */
  onWorkspaceUpgraded(callback: (payload: { workspaceId: string; name?: string; findings?: import('./workspaceDiagnostics').WorkspaceFinding[]; version?: number; unresolved?: number; recovery?: string; issues: string[] }) => void): () => void
  onWorkspaceExternalEdit(callback: (payload: { rootPath: string }) => void): () => void

  /** Tell main the user declined the reload prompt — resume normal saving so
   *  the current in-app layout overwrites the external edit. */
  dismissWorkspaceExternalEdit(rootPath: string): Promise<void>

  /** Always-On Server REQ-019: send this view's layout changes to the model that
   *  holds the workspace's layout (this app's main, or the joined server app's).
   *  `onlyIfEmpty`: applied only while the model has no layout yet (null: refused). */
  /** `by: 'agent'`: the agent's work this window drew (main checks it forwarded the window an agent command);
   *  `'first'`: the server window's layout when it became a view (taken once). */
  layoutApply?(rootPath: string, intents: import('./layoutIntents').LayoutIntent[], viewId: string, onlyIfEmpty?: boolean, by?: 'agent' | 'person' | 'first' | 'handover', baseSeq?: number): Promise<number | null>
  /** The layout as the model holds it now; `live: false` when no model holds it. */
  layoutSnapshot?(rootPath: string): Promise<import('./layoutIntents').LayoutSnapshotAnswer>
  /** Every numbered change of a live workspace's layout (and `resync` after a reconnect). */
  onLayoutChanged?(callback: (change: import('./layoutIntents').LayoutChangeEvent) => void): () => void
  /** Control of the workspace at `rootPath` (Always-On Server REQ-020): what this screen shows. */
  controlGet?(rootPath: string): Promise<import('./types').WorkspaceControlView>
  /** Take control of the workspace at `rootPath` at once; answers what this screen shows then. */
  controlTake?(rootPath: string): Promise<import('./types').WorkspaceControlView>
  onControlChanged?(callback: (event: import('./types').WorkspaceControlEvent) => void): () => void
  /** This window has unsaved edits in exactly these editor panels of the workspace at `rootPath` (REQ-017, GAP-039). */
  controlUnsavedReport?(rootPath: string, panelIds: string[]): Promise<void>
  /** The other screens of the workspace at `rootPath` with unsaved edits in any of `panelIds`, named as the control strip names them. */
  controlUnsavedElsewhere?(rootPath: string, panelIds: string[]): Promise<Array<{ name: string; panelIds: string[] }>>
  /** A change from an extension panel on this screen was refused while not in control (REQ-030 AC9). */
  onControlNudge?(callback: (event: { workspaceId: string }) => void): () => void

  // ---------------------------------------------------------------------------
  // Dock window management
  // ---------------------------------------------------------------------------

  /** Subscribe to dock window initialization (main -> renderer). */
  onDockWindowInit(callback: (payload: DockWindowInitPayload) => void): () => void

  /** Sync dock window state to main process for session persistence. */
  dockWindowSyncState(state: DockWindowSyncState): Promise<void>

  /** List all dock windows with their state and bounds. */
  dockWindowsList(): Promise<DetachedDockWindowSnapshot[]>

  /** Re-create a detached dock window from its persisted snapshot (full restore:
   *  all top-level tabs, terminal replay, canvas children). Returns the new
   *  window id, or null when restore was refused. */
  dockWindowRestore(payload: DetachedDockWindowSnapshot & { initPayload: DockWindowInitPayload }): Promise<number | null>

  /** Subscribe to a final pre-quit sync request from main (dock windows). */
  onDockWindowFlushSync(callback: () => void): () => void

  /** ACK that this dock window's final pre-quit sync has been sent. */
  dockWindowFlushSyncDone(): void

  // ---------------------------------------------------------------------------
  // Cross-window panel discovery
  // ---------------------------------------------------------------------------

  /** Subscribe to the union of panels across all windows (for discovering panels
   *  that live in other windows). */
  onWindowPanelsChanged(callback: (panels: WindowPanelInfo[]) => void): () => void

  /** Ask main to focus the window that owns `panelId` and reveal it. */
  focusWindowPanel(panelId: string, interruptId?: string, chatId?: string, target?: import('./panelRevealTarget').PanelRevealTarget): Promise<boolean>

  /** Ask main to have the window that owns `panelId` close it (behind that
   *  window's own dirty/running confirmation gates). */
  closeWindowPanel(panelId: string): Promise<void>

  /** Ask main to have the window that owns `panelId` reload it, as the panel's
   *  own Reload would. */
  reloadWindowPanel(panelId: string): Promise<void>

  /** Report this window's panels (across its workspaces) for cross-window discovery.
   *  `unloadedWorkspaceIds`: workspaces whose panels aren't loaded yet; main keeps
   *  their last reported panels rather than reading them as closed. */
  reportWindowPanels(report: WindowPanelReport[], unloadedWorkspaceIds?: string[]): Promise<void>
  /** This main window has restored its session: commands forwarded to it can be answered. */
  windowSessionRestored(): Promise<void>

  /** This window owns `panelId` — bring it forward within this window. */
  onRevealPanelInWindow(callback: (panelId: string, chatId?: string, target?: import('./panelRevealTarget').PanelRevealTarget) => void): () => void

  /** This window owns `panelId` — close it (with the usual confirmation gates). */
  onClosePanelInWindow(callback: (panelId: string) => void): () => void

  /** This window owns `panelId` — reload it. */
  onReloadPanelInWindow(callback: (panelId: string) => void): () => void

  /** Say what this window is doing, so that another doesn't start work that can wait. */
  reportWindowLoading(state: import('./windowLoading').WindowLoading): void
  onOtherWindowsLoading(callback: (state: import('./windowLoading').WindowLoading) => void): () => void

  // ---------------------------------------------------------------------------
  // Cross-window drag coordination
  // ---------------------------------------------------------------------------

  /** Start a cross-window drag — notifies main to broadcast to other windows. */
  crossWindowDragStart(snapshot: PanelTransferSnapshot, screenPos: Point): Promise<void>

  /** Subscribe to cross-window drag cursor updates (main -> renderer). The
   *  `dragId` identifies the drag session so a window can match a later
   *  targeted DRAG_END against the drag it's tracking. */
  onCrossWindowDragUpdate(callback: (screenPos: Point, snapshot: PanelTransferSnapshot, dragId: string) => void): () => void

  /** Claim the in-flight cross-window drop. Main is the arbiter: `accepted` is
   *  false when the drag already resolved unclaimed (the source has fallen back
   *  to a detach) — the caller must NOT materialize the panel in that case. */
  crossWindowDragDrop(panelId: string, reject?: boolean | 'placement'): Promise<{ accepted: boolean }>
  crossWindowPanelTransferAbort(panelId: string): Promise<void>

  /** Cancel an active cross-window drag. */
  crossWindowDragCancel(): Promise<void>

  /** Resolve a cross-window drag on mouseup. Returns whether a target window claimed the drop.
   *  If not claimed, the caller should fall back to dragDetach(). */
  crossWindowDragResolve(): Promise<{ claimed: boolean; rejected?: true; rejection?: 'placement' }>

  // ---------------------------------------------------------------------------
  // Workspace management (main process is source of truth)
  // ---------------------------------------------------------------------------

  /** Register a workspace. A saved rooted workspace can defer its first window claim. */
  workspaceCreate(options?: { name?: string; nameIsDefault?: boolean; rootPath?: string; id?: string; connection?: RuntimeConnection; deferActivation?: boolean }): Promise<WorkspaceMutationResult>
  /** How this window starts: `start` is set for a window made with none open
   *  (Remote Works Like Local REQ-020, REQ-021): `chooser` at a real launch, `folder`
   *  for a test copy that starts without it. */
  workspaceWindowSession(): Promise<{ restoreAll: boolean; owned: WorkspaceInfo[]; start?: 'chooser' | 'folder'; plan?: WindowPlan; view?: SessionSnapshot }>
  /** A test copy's start folder, made and trusted (REQ-020 AC1); null outside one. */
  workspaceStartFolder(): Promise<string | null>
  /** This main window's workspaces, in order, and the one shown (the sessions, REQ-025). */
  windowWorkspacesState(state: { order: string[]; selected: string | null }): void
  /** The Workspace Chooser (Remote Works Like Local REQ-021 to REQ-026). */
  chooserData(): Promise<ChooserData>
  /** Asks each server for its list (only those whose list didn't load, with `onlyUnloaded`). */
  chooserRefreshServers(options?: { onlyUnloaded?: boolean }): Promise<ChooserRefreshResult>
  onChooserServerList(callback: (update: { serverId: string; workspaces: ServerListEntry[]; replaces?: string }) => void): () => void
  chooserRemoveEntry(entry: { kind: 'history'; rootPath: string } | { kind: 'server'; serverId: string; folder: string }): Promise<{ ok: boolean }>
  chooserLaunchShowing(showing: boolean): void
  workspacesOpen(request: { entries: OpenEntry[]; target: OpenTarget; session?: number }): Promise<OpenWorkspacesResult>
  /** A folder chosen here: there, and whether it holds a workspace (REQ-027 AC4). */
  chooserLocalFolder(folder: string): Promise<{ ok: true; hasWorkspace: boolean } | { ok: false; reason: FolderAskRefusal }>
  /** Make a workspace in a folder here (REQ-027 AC3); `made` false when one was there. */
  chooserMakeLocalWorkspace(folder: string): Promise<{ ok: true; made: boolean } | { ok: false; reason: FolderAskRefusal }>
  /** Ask a server about its folders before joining (REQ-028). */
  chooserServerFolders(serverId: string, ask: ServerFolderAsk): Promise<ServerFolderAnswer>
  workspaceList(): Promise<WorkspaceInfo[]>
  /** A first claim of a rooted workspace also asks the caller to restore its saved session. */
  workspaceActivate(id: string): Promise<'local' | 'restore' | 'forwarded' | 'missing'>
  onWorkspaceSelect(callback: (id: string) => void): () => void

  /** Search the registered root of one workspace on its owning runtime. */
  workspaceSearch(workspaceId: string, options: WorkspaceSearchOptions, requestId?: string): Promise<WorkspaceSearchResult>

  /** Signals a missing index for this renderer's correlated search request. */
  onWorkspaceSearchIndexing(callback: (event: { requestId: string }) => void): () => void
  /** Reconcile and return search-index status for one registered workspace. */
  workspaceSearchStatus(workspaceId: string): Promise<WorkspaceSearchStatus>

  /** Connect to a remote (SSH) or WSL runtime. Returns the locator rootPath +
   *  connection record to create the workspace with. */
  runtimeConnect(spec: RemoteConnectSpec): Promise<RuntimeConnectResult>

  /** Re-establish a connection from a stored connection record (session restore
   *  / reconnect). Auth comes from the encrypted secret store. No-op if already
   *  connected. While main is retrying on its own this is Reconnect now: an
   *  attempt at once, the schedule resumes if it fails. `origin: 'form'` marks a
   *  connect from the Connect form (first connect or Edit): until the runtime
   *  has connected once this session, a failure to reach it shows can't reach
   *  with no automatic retry (phase 23 REQ-006 AC5). */
  runtimeEnsure(connection: RuntimeConnection, opts?: { origin?: 'form' | 'restore' }): Promise<RuntimeConnectResult>

  /** The latest status of every remote runtime main knows (phase 23 REQ-002):
   *  a starting window subscribes to onRuntimeStatus first, then reads this. */
  runtimeStatusSnapshot(): Promise<RuntimeStatusEvent[]>

  /** Remove {{appName}} from the server of `connection` (phase 23 REQ-007):
   *  deletes only the copies connecting computers made, for every open
   *  workspace on the same user, host and port (or WSL distro). Each of them
   *  disconnects and shows its card, with no automatic retry. `reason:
   *  'unreachable'`: nothing was deleted and nothing changed. */
  runtimeRemoveFromServer(connection: RuntimeConnection): Promise<RuntimeServerActionResult>

  /** Update {{appName}} on the server of `connection` (phase 23 REQ-021): copy
   *  this computer's server program there and connect every open workspace on
   *  that server again. `reason: 'unreachable'`: nothing changed. */
  runtimeUpdateServer(connection: RuntimeConnection): Promise<RuntimeServerActionResult>

  /** Running terminals and agent chats in the open workspaces on the server of
   *  `connection` (phase 23 REQ-021 AC3: whether Update asks first). */
  runtimeServerActivity(connection: RuntimeConnection): Promise<RuntimeServerActivity>
  /** Whether `address` reaches the server of this workspace (Always-On Server REQ-004 AC3, AC4): checked by the server's hello, nothing joined. */
  runtimeCheckAddress(connection: RuntimeConnection, address: import('./types').ServerAddress): Promise<import('./types').ServerAddressCheck>
  /** macOS's Privacy & Security › Local Network pane (REQ-008 AC4); false where there is none. */
  runtimeOpenLocalNetworkSettings(): Promise<boolean>
  /** Ask a joined workspace's server app to update itself (Always-On Server REQ-005);
   *  `stopWork` false: only if nothing runs there now. */
  runtimeUpdateJoinedServer(connection: RuntimeConnection, stopWork: boolean): Promise<import('./types').ServerUpdateResult>

  /** E2E only (CATE_E2E=1; rejects otherwise): inject a remote-connection fault. */
  runtimeE2eFault(fault: RuntimeE2eFault): Promise<{ ok: boolean; routeConnections?: number }>

  /** Ids of currently-connected remote/WSL runtimes. */
  runtimeList(): Promise<string[]>

  /** Current connection phase of the built-in LOCAL runtime — a seed for the
   *  startup loading blocker, since the local connect can finish (or fail) before
   *  a window subscribes to the RUNTIME_STATUS broadcast. */
  runtimeLocalStatus(): Promise<{ phase: RuntimePhase; message?: string }>

  /** Relaunch the built-in LOCAL runtime daemon after a failed connect — the
   *  recovery behind Retry buttons (a failed startup connect is otherwise dead
   *  until app restart). Resolves once the connect settles; no-op when live. */
  runtimeRetryLocal(): Promise<{ ok: boolean; error?: string }>

  /** Names of WSL distros installed on this host ([] on non-Windows / no WSL). */
  runtimeWslDistros(): Promise<string[]>

  /** Connectable host aliases from the user's ~/.ssh/config ([] if none). */
  runtimeSshHosts(): Promise<SshHostEntry[]>

  /** Open a native file picker for an SSH private key. Returns the chosen
   *  absolute path, or null if the dialog was cancelled. */
  runtimePickSshKey(): Promise<string | null>

  /** Explicit clean install of a remote runtime's daemon (wipes the host
   *  install dir, re-pulls/pushes the bundle, then connects). The only call that
   *  installs — probes (connect/ensure) never do. */
  runtimeInstall(connection: RuntimeConnection): Promise<RuntimeConnectResult>

  /** Literally delete a runtime: stop its daemon and rm -rf the host install,
   *  keeping the saved auth. Drops the workspace to `missing`; recover via
   *  Install. */

  /** Subscribe to runtime connection status (main -> renderer). */
  onRuntimeStatus(callback: (event: RuntimeStatusEvent) => void): () => void

  /** Start adding a server, or signing in again to a saved one (Remote Works Like Local REQ-012): the attempt's id. */
  serverSignInStart(target: import('./serverSignIn').SignInStart, purpose: import('./serverSignIn').SignInPurpose): Promise<{ ok: true; attemptId: string } | { ok: false }>
  /** The person's answer to an attempt's state; false when the attempt has ended or wasn't waiting for it. */
  serverSignInAnswer(attemptId: string, answer: import('./serverSignIn').SignInAnswer): Promise<boolean>
  /** Each attempt's new state (main -> renderer). */
  onServerSignInState(callback: (event: import('./serverSignIn').SignInStateEvent) => void): () => void
  /** Forget (REQ-018 AC5): close this window's open workspaces on that server, as closing them does. */
  onServerWorkspacesClose(callback: (event: import('./serverSignIn').ServerWorkspacesClose) => void): () => void
  /** Forget a server: its record and workspaces here, this computer's key there (REQ-018).
   *  Unless `evenIfUnreachable`, a server that can't be reached is left as it is and the
   *  answer says so (REQ-031 AC3). */
  serverForget(recordId: string, opts?: { evenIfUnreachable?: boolean }): Promise<import('./serverSignIn').ForgetServerResult>
  /** This computer's Remote Login (a Mac) or SSH server (Linux), for its own settings (REQ-035). */
  serverRemoteLogin(): Promise<import('./serverComputers').RemoteLoginView>
  /** Open the system's Remote Login setting (a Mac); false where there is none. */
  serverOpenRemoteLogin(): Promise<boolean>
  /** The computers that can connect to this one (REQ-035 AC3). */
  serverComputers(): Promise<import('./serverComputers').ServerComputersAnswer>
  /** Remove one computer's key here; false when it wasn't removed. */
  serverRemoveComputer(id: string): Promise<boolean>

  /** Update workspace metadata in the main process. */
  workspaceUpdate(id: string, changes: Partial<Omit<WorkspaceInfo, 'id'>>): Promise<WorkspaceMutationResult>

  /** Remove a workspace from the main process. Returns true if removed. */
  workspaceView(request: import('./workspaceChooser').ViewRequest): Promise<string[]>
  onViewEvent(callback: (event: import('./workspaceChooser').ViewEvent) => void): () => void
  onViewClose(callback: (request: import('./workspaceChooser').ViewClose) => void): () => void
  answerViewClose(token: number, accepted: boolean): void
  workspaceRemove(id: string): Promise<boolean>

  /** Subscribe to workspace list changes broadcast from main process. */
  onWorkspaceChanged(callback: (workspaces: WorkspaceInfo[], originWindowId: number | null) => void): () => void

  // ---------------------------------------------------------------------------
  // File drag-and-drop helpers
  // ---------------------------------------------------------------------------

  /** Get the absolute file path for a File object from an OS drag-and-drop. */
  getPathForFile(file: File): string

  // ---------------------------------------------------------------------------
  // Menu actions (main -> renderer)
  // ---------------------------------------------------------------------------

  onKeepRunningSetup(callback: () => void): () => void
  /** True once, in the window opened to show the keep-running explanation. */
  keepRunningSetupWanted(): Promise<boolean>
  onMenuOpenSettings(callback: () => void): () => void

  /** Subscribe to native menu action dispatches (File, Edit, etc.). */
  onMenuTriggerAction(callback: (action: import('./types').MenuActionId) => void): () => void

  /** Subscribe to "load this saved layout" dispatches from the native Layouts menu. */
  onMenuLoadLayout(callback: (name: string) => void): () => void

  /** Subscribe to browser navigation shortcuts forwarded from a focused webview
   *  guest (Cmd+R/[/]/L) or the Browser menu. */
  onBrowserShortcut(callback: (action: import('./types').BrowserShortcutAction) => void): () => void

  /** Show a native context menu. Returns the clicked item id, or null if dismissed. */
  showContextMenu(items: NativeContextMenuItem[], target?: 'navigator'): Promise<string | null>

  /** Ordered top-level labels of the application menu. Backs the custom menu bar
   *  drawn in the frameless Windows/Linux title bar. */
  getAppMenuBarItems(): Promise<string[]>

  /** Pop the native submenu of top-level menu `index` at window-relative (x, y),
   *  anchored below its label in the title-bar menu bar. */
  popupAppMenu(index: number, x: number, y: number): Promise<void>

  // -------------------------------------------------------------------------
  // Auto-updater — in-app "update ready" modal
  // -------------------------------------------------------------------------

  // -------------------------------------------------------------------------
  // Always-On Server REQ-011 — the sleep-setting offer and its Settings row
  // -------------------------------------------------------------------------

  /** Main asks this window to show the sleep offer; answer with `answerSleepOffer`. */
  onSleepOffer(callback: (requestId: number) => void): () => void
  /** The person's answer; `dismissed` (Escape) records nothing. Resolves with the
   *  system change's outcome after a yes, `{ ok: true }` otherwise. */
  answerSleepOffer(requestId: number, answer: SleepOfferAnswer): Promise<SleepChange>
  /** This computer's sleep setting on mains power. */
  getSleepSetting(): Promise<SleepSettingState>
  /** Turn sleep off on mains power through the system's own prompt (Settings). */
  turnOffSleep(): Promise<SleepChange>
  /** Turn sleep back on (only after this app turned it off; REQ-011 AC3). */
  turnSleepBackOn(): Promise<SleepChange>
  /** The offer this window should show now, if one was asked before it was listening. */
  pendingSleepOffer(): Promise<number | null>

  /** Subscribe to auto-updater status changes. Returns an unsubscribe fn. */
  onUpdateStatus(callback: (status: UpdateStatus) => void): () => void
  /** Pull the latest auto-updater status (the modal mounts after the event). */
  getUpdateStatus(): Promise<UpdateStatus>
  /** Restart now and apply the staged update (electron-updater quitAndInstall).
   *  Resolves false if no update is staged or self-update isn't possible. */
  quitAndInstallUpdate(): Promise<boolean>

  // -------------------------------------------------------------------------
  // Post-update changelog + feedback prompt
  // -------------------------------------------------------------------------

  /** Subscribe to the main-process request to show the changelog + feedback modal. */
  onFeedbackPrompt(
    callback: (payload: { fromVersion: string; toVersion: string }) => void,
  ): () => void
  /** Send a feedback submission (1-5 rating + optional comment). Resolves
   *  with `{ ok: true }` on a successful send, `{ ok: true, buffered: true }`
   *  if the request failed but was queued for retry, or `{ ok: false }` on
   *  fatal validation errors. The dialog uses this to show success/retry UX. */
  submitFeedback(payload: { rating: number; comment?: string }): Promise<{ ok: boolean; buffered?: boolean }>
  /** Mark the feedback prompt as dismissed without submitting. */
  dismissFeedback(method: string): void
  /** Pull-based check for pending feedback (renderer calls on mount). */
  getPendingFeedback(): Promise<{ fromVersion: string; toVersion: string } | null>
  /** Track a promo link click (e.g. product_hunt, github_star, newsletter). */
  trackLinkClick(link: string): void
  /** Record that the telemetry notice (WelcomeDialog) was acknowledged for the
   *  current TELEMETRY_NOTICE_VERSION. Informational only — telemetry is always
   *  on in packaged builds and does not depend on this. */
  acknowledgeTelemetryNotice(): Promise<void>
  /** Report an anonymous feature-usage signal (gated by analytics consent).
   *  `feature` is a short key; `props` are small primitives, clamped in main. */
  trackFeatureUsed(feature: string, props?: Record<string, string | number | boolean>): void
  /** Open an external URL in the user's default browser. */
  openExternalUrl(url: string): void

  // ---------------------------------------------------------------------------
  // Pi agent
  // ---------------------------------------------------------------------------

  /** Create a new agent session bound to a panel. */
  agentCreate(options: CodingCreateOptions): Promise<{ ok: true } | { ok: false; error: string; code?: string; messageRef?: import('./i18n').MessageRef }>

  /** Send a user prompt to the panel's agent. Optional images go alongside as
   *  pi `ImageContent` blocks (base64 + mime). */
  agentPrompt(panelId: string, text: string, images?: CodingImageAttachment[], files?: string[], voiceContext?: import('./contextCapture').ContextEnvelope[]): Promise<void>

  /** Queue a steering message to deliver after the current assistant turn. */
  agentSteer(panelId: string, text: string, images?: CodingImageAttachment[], messageId?: string, files?: string[], voiceContext?: import('./contextCapture').ContextEnvelope[]): Promise<void>

  /** Set the reasoning level (off/minimal/low/medium/high/xhigh). */
  agentSetThinkingLevel(panelId: string, level: CodingThinkingLevel): Promise<void>

  /** Manually compact session context. */
  agentCompact(panelId: string, customInstructions?: string): Promise<unknown>

  /** Enable/disable automatic compaction on context-threshold overflow. */
  agentSetAutoCompaction(panelId: string, enabled: boolean): Promise<void>

  /** Abort an in-progress auto-retry (cancels backoff and stops retrying). */
  agentAbortRetry(panelId: string): Promise<void>

  /** Get token + cost + context-usage stats for the current session. */
  agentGetSessionStats(panelId: string): Promise<CodingSessionStats>

  /** Read Cate-managed custom OpenAI-compatible provider configs. */
  authRetry(id: string): Promise<void>
  settingsLaunchGpu(): Promise<boolean>
  workspaceConfigDismissCorrupt(workspaceId: string): Promise<void>
  keyHealthStatus(): Promise<Record<string, 'ok' | 'needsAttention' | 'unreachable'>>
  installedFonts(): Promise<string[] | null>
  /** `workspaceId`: in a workspace joined to a server app, the lookup runs there (Always-On Server REQ-013). */
  agentCustomModelsListRemote(request: { baseUrl: string; apiKey?: string; providerId?: string; workspaceId?: string; /** The person's own act (leaving the address field, Refresh list): an edited address may then get the saved key. */ explicit?: boolean }): Promise<
    /** `speechModels` and `typed` are missing from an older server app's answer. */
    | { result: 'ok'; models: string[]; speechModels?: string[]; typed?: boolean }
    | { result: 'unlisted' | 'unreachable' | 'rejected' | 'needs-key' }
  >
  /** `workspaceId`: a workspace joined to a server app lists, saves and removes the server's model servers. */
  agentCustomModelsGet(workspaceId?: string): Promise<CustomOpenAIProvider[]>

  /** Add or update a Cate-managed custom OpenAI-compatible provider. */
  agentCustomModelsSave(cfg: CustomOpenAIProvider, workspaceId?: string): Promise<void>

  /** Delete one Cate-managed custom OpenAI-compatible provider. */
  agentCustomModelsDelete(providerId: string, workspaceId?: string): Promise<void>

  /** A joined screen changed `rootPath`'s chat list (this app serves it): read it again. */
  onProjectChatsChanged(callback: (rootPath: string) => void): () => void
  /** The server app a workspace is joined to (its label as typed), or null: this computer runs its chats. */
  serveJoinedServer(workspaceId: string): Promise<{ server: string } | null>
  /** The server's settings for a joined workspace in front, or null when it isn't one (REQ-026). */
  servedSettingsGet?(workspaceId: string): Promise<import('./types').ServedSettingsView | null>
  /** Changes an S setting on the joined server (AC1); rejects when it can't. */
  servedSettingsSet?(workspaceId: string, key: string, value: unknown): Promise<void>
  /** Keeps (`{ value }`) or clears (null) this computer's override of a D-override setting (AC3). */
  servedSettingsOverride?(workspaceId: string, key: string, change: { value: unknown } | null): Promise<void>
  /** The joined server's settings.json as text, for the editor on this screen (GAP-B6), or null. */
  servedSettingsFileRead?(workspaceId: string): Promise<string | null>
  /** Saves it on the server: its S keys only; the keys left as the server has them, and why (GAP-B5). */
  servedSettingsFileWrite?(workspaceId: string, text: string): Promise<import('./types').ServedSettingsFileSave>
  /** Whether the server trusts a joined folder (REQ-026 AC5): `local` when the folder isn't on a
   *  server app that answers it (this computer's list decides), `unreachable` when it can't be asked. */
  servedTrustGet?(locator: string): Promise<'trusted' | 'not-trusted' | 'unreachable' | 'local'>
  /** Your name and colour for a joined workspace: the server's; null for this computer's own (Q-23). */
  servedIdentityGet?(workspaceId: string): Promise<import('./types').ServedIdentityAnswer | null>
  /** Changes the server's name or colour; rejects when it can't be. */
  servedIdentitySet?(workspaceId: string, change: { displayName?: string; color?: string }): Promise<void>
  /** A joined server's Extensions and External tools lists (read only), or null when this computer's apply. */
  servedListsGet?(workspaceId: string): Promise<import('./types').ServedListsAnswer | null>
  /** Trusts the joined folder on the server; false when the server couldn't save it. */
  servedTrustSet?(locator: string): Promise<boolean>
  /** A joined screen trusted a folder of this app: read the list again. */
  onProjectTrustChanged?(callback: () => void): () => void
  /** The joined server's settings changed, or it came or went. */
  onServedSettingsChanged?(callback: (event: { serverId: string }) => void): () => void
  /** A joined server's saved layouts changed (REQ-022 AC1). */
  onSavedLayoutsChanged?(callback: (event: { runtimeId?: string }) => void): () => void
  /** A joined workspace's browser panel, run on the server (REQ-023, REQ-024): calls its `browser` service. */
  servedBrowserCall(workspaceId: string, panelId: string, method: string, args: unknown[]): Promise<{ ok: true; value: unknown } | { ok: false; code?: string; message?: string }>
  /** Whether a browser panel of a workspace on this computer is hosted here (shown as the hosted page's pictures). */
  servedBrowserHosted(workspaceId: string, panelId: string): Promise<boolean>
  /** The server's pictures and page events for browser panels this window shows. */
  onServedBrowserEvent(callback: (event: { panelId: string; kind: string; seq?: number; width?: number; height?: number; event?: unknown }, bin?: Uint8Array) => void): () => void
  /** A download this window asked for changed state (REQ-041, C-52). */
  onFileDownloadState(callback: (state: import('./types').FileDownloadState) => void): () => void
  /** For a chat on a joined server needing `providerId`: whether the server has it, and whether this computer has an API key to lend. */
  serveSignInState(workspaceId: string, providerId: string): Promise<{ server: string; serverHas: boolean; localKey: boolean } | null>
  /** Signs the joined server in to `providerId`; the page opens in this computer's browser. Resolves when done. */
  serveSignIn(workspaceId: string, providerId: string): Promise<boolean>
  /** Opens that sign-in page again. */
  serveSignInAgain(providerId: string): Promise<boolean>
  /** Copies this computer's API key for `providerId` to the joined server (the person said yes). */
  serveUseKeyThere(workspaceId: string, providerId: string): Promise<boolean>
  /** Saves a key typed here in the joined server's own sign-ins, checked there as
   *  Connections checks one; nothing is stored on this computer (REQ-012 AC7). */
  serveSaveKeyThere(workspaceId: string, providerId: string, key: string, skipCheck?: boolean): Promise<import('./types').KeySaveResult>

  /** Get pi's RPC session state snapshot. With `workspaceId`, a joined workspace's chat
   *  this window hasn't opened yet is asked of its server (Always-On Server Fixes REQ-001). */
  agentGetState(panelId: string, workspaceId?: string): Promise<CodingRpcState>

  /** Fork from a specific prior user message. */
  agentTruncateHistory(panelId: string, entryId: string, revision: string): Promise<{ sessionFile: string; lastMessageAt?: number; messages: unknown[] }>
  agentFork(panelId: string, entryId: string): Promise<{ text: string; cancelled: boolean }>

  /** Fork-eligible user messages (entryId + text). */
  agentGetForkMessages(panelId: string, passive?: boolean): Promise<Array<{ entryId: string; text: string }>>

  /** Selectable models from the live panel session, or the static catalog without one.
   * Static models are derived from connected providers
   *  in auth.json + the custom OpenAI endpoint. No agent session required.
   *  With `workspaceId` of a joined workspace and no running chat, the server's models (REQ-012). */
  agentListModels(panelId?: string, workspaceId?: string): Promise<CodingModelDescriptor[]>

  /** Reply to a pending extension UI request (fire-and-forget). */
  agentUiResponse(panelId: string, response: CodingExtensionUIResponse): void

  /** List pi sessions on disk for a given workspace cwd. Newest first. */
  agentListSessions(cwd: string, workspaceId: string): Promise<CodingSessionListEntry[]>

  /** How long a saved chat is and how it ends, to tell whether it changed since it was read. Reads only its end. */
  agentSessionVersion(sessionFile: string, workspaceId: string): Promise<{ bytes: number; version: string }>
  /** Load a pi session file from disk and return a renderer-shape transcript. */
  agentLoadSessionMessages(sessionFile: string, workspaceId: string, includeModel: true): Promise<CodingSessionTranscript | unknown[]>
  agentLoadSessionMessages(sessionFile: string, workspaceId: string): Promise<unknown[]>
  /** Append a display-only voice row (Finished, "+ context") to a voice conversation's thread. */
  agentAppendVoiceEvent(panelId: string, event: Extract<import('./chatEvents').ChatEvent, { kind: 'voice-finished' | 'voice-context' }>): Promise<boolean>

  /** Delete a pi session file from disk. Refuses paths outside ~/.pi/agent/sessions. */
  agentDeleteSession(sessionFile: string, workspaceId: string): Promise<void>

  /** Clear queued work, cancel dialogs and stop the run; return queued text for the composer. */
  /** `close`: the stop closes the chat, so a waiting ask is recorded as closed. */
  agentStop(panelId: string, cause?: 'close'): Promise<import('./types').CodingStopResult>

  /** Dispose the agent session for this panel. Deleting a durable mission chat
   *  also stops the coding-agent workers owned by that session. */
  agentDispose(panelId: string, options?: {
    stopCodingAgents?: boolean
    cause?: import('./chatEvents').SessionDisposalCause
    workspaceId?: string
  }): Promise<void>

  /** A live chat moved to another Pi window: main points its session there
   *  (questions, claims, spawn placement). False when nothing changed. */
  agentSetHostPanel(sessionKey: string, panelId: string): Promise<boolean>

  /** Change the model used by an existing agent session. */
  agentSetModel(panelId: string, model: CateAgentModelRef): Promise<void>

  /** Available slash commands (skills, prompt templates, extension commands). */
  agentGetCommands(panelId: string, passive?: boolean): Promise<CodingSlashCommand[]>

  // ---------------------------------------------------------------------------
  skillsScopeRead(scope: SkillsScope): Promise<SkillsReply<SkillsSnapshot>>
  skillsScopeCheck(scope: SkillsScope): Promise<SkillsReply<SkillsSnapshot>>
  skillsScopeChange(scope: SkillsScope, change: SkillsMutation): Promise<SkillsReply<SkillsSnapshot>>
  skillsScopeCatalog(scope: SkillsScope, entry: SkillEntry, update?: boolean): Promise<SkillsReply<SkillsSnapshot>>
  skillsScopeFile(scope: SkillsScope, filePath: string, action: 'read' | 'open' | 'reveal'): Promise<SkillsReply<{content: string; locator: string}>>
  // Cross-agent skills
  // ---------------------------------------------------------------------------

  /** The merged skill catalog: curated index ∪ live-crawled user repos. */
  skillsGetIndex(): Promise<SkillEntry[]>
  /** Bust the index caches and return the freshly-loaded catalog. */
  skillsRefresh(): Promise<SkillEntry[]>
  /** Fetch a skill's SKILL.md body for the detail preview. */
  skillsGetPreview(entry: SkillEntry): Promise<string>
  /** Install/update a skill from its source. Existing workspace/library bytes
   *  are used only as an offline fallback (reported in warnings). */
  /** Uninstall a skill from a workspace agent. */
  /** Replace installed cate-cli skill copies in a workspace with the bundled version. */
  skillsReinstallCateCli(cwd: string, workspaceId?: string): Promise<{ ok: boolean; error?: string; messageRef?: import('./i18n').MessageRef; warnings?: string[]; installedTargets?: number }>
  /** Installs recorded in this workspace's .cooperate/skills.json. */
  /** Skills saved to the user's Cate library (cached in userData). */
  /** Save a skill to the library: fetch its files + cache them in userData. */
  /** Remove a skill from the library (drops the cached bytes). */
  /** User-added repos crawled in addition to the curated index. */
  skillsListSources(): Promise<SkillSource[]>
  /** Add a repo ("owner/name" or URL) to the live-crawled sources. */
  skillsAddSource(repo: string, opts?: { ref?: string; path?: string }): Promise<{ ok: boolean; error?: string; source?: SkillSource }>
  /** Remove a user-added source. */
  skillsRemoveSource(id: string): Promise<{ ok: boolean }>
  /** Whether a GitHub token is stored (for higher rate limits / private repos). */
  skillsGetToken(): Promise<{ hasToken: boolean }>
  /** Store or clear the GitHub token. */

  /** Stream of agent events forwarded from the main process. */
  onAgentEvent(callback: (envelope: CodingEventEnvelope) => void): () => void

  /** Reconcile open documents after Pi tools may have changed disk. */
  onAgentFilesChanged(callback: (event: AgentFilesChangedEvent) => void): () => void

  // ---------------------------------------------------------------------------
  // Pi auth / providers
  // ---------------------------------------------------------------------------

  /** List all known providers (built-in + custom). */
  authListProviders(): Promise<AuthProviderDescriptor[]>

  /** Get current connection status for each provider (presence-only, cheap). */
  /** With `workspaceId`, the sign-ins of the server app that workspace is joined to
   *  (Always-On Server REQ-012); rejects when it isn't joined. */
  authStatus(workspaceId?: string): Promise<AuthProviderStatus[]>

  /** Verify a provider's credential is usable: refreshes an OAuth token (→
   *  `needsReauth` if it can't), or reports presence for API-key / env / custom
   *  providers (→ `error` if no credential). Does not make model requests — that
   *  runs through the runtime session, not the desktop process. */
  authVerify(providerId: string, workspaceId?: string): Promise<ProviderVerification>

  /** Begin an OAuth login flow for the given provider. Returns when done or errored. */
  authOAuthStart(providerId: string): Promise<{ ok: true } | { ok: false; error: string; messageRef?: import('./i18n').MessageRef }>

  /** Reply to an OAuth interactive prompt (text or selected option id). */
  authOAuthPromptReply(promptId: string, value: string | null): Promise<void>

  /** Subscribe to OAuth flow events for the in-app login UI. */
  onAuthOAuthEvent(callback: (providerId: string, event: OAuthFlowEvent) => void): () => void

  /** Broadcast fired (to every window) after any credential change — OAuth
   *  sign-in, API-key save, or disconnect — once the shared auth.json has been
   *  mirrored into live sessions. Renderers re-fetch provider status + models. */
  onAuthChanged(callback: () => void): () => void

  /** Save an API key for a built-in keyed provider in the shared pi auth config. */
  authOAuthCancel(id: string): Promise<void>
  voiceKeySet(request: import('./types').KeySaveRequest): Promise<import('./types').KeySaveResult>
  /** With a joined workspace's id: checked and saved on its server, never here. */
  searchKeySet(request: import('./types').KeySaveRequest & { workspaceId?: string }): Promise<import('./types').KeySaveResult>
  skillsSetToken(request: import('./types').KeySaveRequest): Promise<import('./types').KeySaveResult>
  authSaveApiKey(request: import('./types').KeySaveRequest): Promise<import('./types').KeySaveResult>
  keyCheckCancel(request: { requestId: string }): Promise<void>

  /** Disconnect a provider (clears stored credentials). */
  authDelete(providerId: string): Promise<void>

  // ---------------------------------------------------------------------------
  // Extensions
  // ---------------------------------------------------------------------------

  /** Every extension the panel platform knows, with whether it is installed. */
  extensionList(): Promise<ExtensionListEntry[]>

  /** Resolve the webview URL + cateHost preload path for an extension panel
   *  instance. Returns null if the extension is unknown or not enabled. For a
   *  server-backed extension this joins the panel + spawns/awaits its server;
   *  a spawn/ready failure returns `{ error }` for the panel to render. */
  extensionProxyUrl(args: {
    extensionId: string
    workspaceId: string
    panelId: string
    /** This mount of the panel (one per panel component): its close lets go of its own hold only. */
    mountId?: string
  }): Promise<{ url: string; preloadPath: string } | { error: string; messageRef?: import('./i18n').MessageRef } | null>

  /** Tell main a server-backed extension panel unmounted (fire-and-forget) so it
   *  starts the grace timer (and stops the server when the last panel leaves). */
  extensionPanelClosed(args: {
    extensionId: string
    workspaceId: string
    panelId: string
    mountId?: string
  }): void

  /** Manually restart a crashed/errored extension server (resets the crash
   *  budget). Used by the panel's error-state Retry. */
  extensionServerRestart(args: {
    extensionId: string
    workspaceId: string
  }): Promise<{ ok: boolean; error?: string; messageRef?: import('./i18n').MessageRef }>

  /** Fired (broadcast) whenever the known/enabled extension set changes; the
   *  payload says what happened to which installed extension, when that is known. */
  onExtensionsChanged(cb: (change?: import('./extensionData').ExtensionChange) => void): () => void

  /** Every extension CoOperate keeps: installed (ready or still being checked)
   *  and removed. The installed list in Settings shows the ready ones. */
  extensionInstalled(): Promise<import('./extensionData').ExtensionView[]>
  /** Export, or pick, review and import an extension archive (Settings → Extensions). */
  extensionTransfer(request: import('./extensionData').ExtensionTransferRequest): Promise<import('./extensionData').ExtensionTransferResult>
  /** The user's Remove (Settings → Extensions). Data stays. */
  extensionRemove(extensionId: string): Promise<{ ok: boolean }>
  /** The user's own name, icon and "when to use it" for an extension (Settings → Extensions → Edit → Save).
   *  A field left out stays as it is. A value equal to what the installed version declares, or a blank
   *  icon or wording, goes back to following the extension. The version never changes. */
  extensionEdit(extensionId: string, edit: import('./extensionData').ExtensionEdit): Promise<import('./extensionData').ExtensionEditResult>
  /** Install and replace requests, pending and answered, for the install cards. */
  extensionApprovals(): Promise<import('./extensionData').StoredApproval[]>
  /** The user's answer on an install card or a Needs input row. */
  /** `workspaceId`: the card's workspace; a joined one's request is its server's, answered there. */
  extensionApprovalAnswer(requestId: string, answer: 'install' | 'not-now', workspaceId?: string): Promise<{ ok: true; state: import('./extensionData').ApprovalState } | import('./extensionData').DataRefusal>
  /** One item as the panel frame needs it; null when it is gone. */
  extensionItem(workspaceId: string, itemId: string): Promise<import('./extensionData').ExtensionItemView | null>
  /** A workspace's items, archived ones included. */
  extensionItems(workspaceId: string, extensionId?: string): Promise<import('./extensionData').ExtensionItemView[]>
  /** The user's own item actions: rename, archive, restore, keep in workspace, delete. */
  extensionItemAction(request: import('./extensionData').ExtensionItemAction): Promise<unknown>
  /** An item was renamed, archived, restored, moved, deleted, or its upgrade failed or cleared. */
  onSourceFix(cb: (payload: import('./extensionData').SourceFixNotice) => void): () => void
  onSourceUndoNotice(cb: (payload: import('./extensionData').SourceUndoNotice) => void): () => void
  onExtensionItemsChanged(cb: (payload: import('./extensionData').ExtensionItemsChanged) => void): () => void
  /** What a joined extension's page has received while it loads; null when none was asked for. */
  extensionLoadProgress(args: { extensionId: string; workspaceId: string }): Promise<import('./extensionLoadProgress').ExtensionLoadProgress | null>
  /** A joined workspace's extensions as its server lists them, or this computer's (REQ-030). */
  extensionServedViews?(workspaceId: string): Promise<import('./extensionData').ServedExtensions>
  /** A joined server's list may have changed (a join, a drop, a change there): read it again. */
  onExtensionServedViewsChanged?(cb: (payload: { workspaceId?: string; reset?: boolean }) => void): () => void
  /** A panel's console warning or error, failed load, crash or hang (fire-and-forget). */
  extensionPanelLog(entry: { extensionId: string; workspaceId: string; panelId: string; level: import('./extensionData').ExtensionLogEntry['level']; message: string; file?: string; line?: number }): void
  /** `extension reload`: reload every open panel of this extension in place. */
  onExtensionPanelReload(cb: (payload: import('./extensionData').ExtensionPanelReloadRequest) => void): () => void
  extensionPanelReloadReply(reply: import('./extensionData').ExtensionPanelReloadReply): void
  /** Main asks this window to open or reveal an item's panel; answer with `extensionOpenReply`. */
  onExtensionOpenRequest(cb: (request: import('./extensionData').ExtensionOpenRequest) => void): () => void
  onExtensionFrameTarget(cb: (request: { workspaceId: string; panelId: string; bounds: { x: number; y: number; width: number; height: number; viewportWidth: number; viewportHeight: number } }) => void): () => void
  extensionOpenReply(reply: import('./extensionData').ExtensionOpenReply): void
  /** Failed upgrades in a workspace the user has not been told about. */
  extensionUpgradeFailures(workspaceId: string): Promise<import('./extensionData').UpgradeFailureNotice[]>
  /** The notice for this item is on screen: it is not shown again (REQ-035.2). */
  extensionUpgradeNoticeShown(workspaceId: string, itemId: string): void
  /** An item's upgrade just failed. */
  onExtensionUpgradeFailed(cb: (notice: import('./extensionData').UpgradeFailureNotice) => void): () => void

  /** Main forwards a state-mutating cateHost call to the owning renderer. */
  onCateHostAction(
    cb: (payload: {
      requestId: string
      workspaceId: string
      panelId: string
      extensionId: string
      method: string
      args: unknown
    }) => void,
  ): () => void

  /** Reply to a forwarded cateHost action (fire-and-forget). */
  applyPanelAction(token: string, panelId: string): Promise<boolean>
  cateValidatePanelClose(requestId: string, panelIds: string[]): Promise<{ ok: boolean; error?: string }>
  cateHostActionReply(payload: {
    requestId: string
    ok: boolean
    result?: unknown
    error?: string
  }): void
}

declare global {
  interface Window {
    electronAPI: ElectronAPI
  }
}
