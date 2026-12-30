// =============================================================================
// IPC channel name constants for main <-> renderer communication
// =============================================================================

// Terminal
export const TERMINAL_CREATE = 'terminal:create'
export const TERMINAL_WRITE = 'terminal:write'
export const TERMINAL_RESIZE = 'terminal:resize'
export const TERMINAL_KILL = 'terminal:kill'
export const TERMINAL_DATA = 'terminal:data' // main -> renderer
export const TERMINAL_EXIT = 'terminal:exit' // main -> renderer
export const TERMINAL_GET_CWD = 'terminal:getCwd'
/** Show a terminal already running for a panel (Always-On Server REQ-008). */
export const TERMINAL_ATTACH = 'terminal:attach'
/** main -> renderer: a joined server placed a terminal in a panel of a workspace
 *  (workspaceId, panelId), or, with panelId null, its notices start (again) and
 *  any panel there showing no terminal asks for one (Always-On Server Fixes REQ-022). */
export const TERMINAL_PLACED = 'terminal:placed'
export const TERMINAL_LOG_READ = 'terminal:logRead'
export const TERMINAL_SCROLLBACK_SAVE = 'terminal:scrollbackSave'
export const TERMINAL_SET_VISIBILITY = 'terminal:setVisibility'
export const TERMINAL_CLIPBOARD_WRITE = 'terminal:clipboardWrite'
export const TERMINAL_CLIPBOARD_READ = 'terminal:clipboardRead'

// WebGL context budget — process-wide cap on terminal WebGL renderers, brokered
// by main because Chromium's live-context limit is per GPU process (shared
// across every window). See src/main/webglBudget.ts.
export const WEBGL_REQUEST_GRANT = 'webgl:requestGrant'
export const WEBGL_RELEASE_GRANT = 'webgl:releaseGrant'

// Filesystem
export const FS_READ_FILE = 'fs:readFile'
export const FS_WRITE_FILE = 'fs:writeFile'
export const FS_READ_DIR = 'fs:readDir'
export const FS_ITEM_MODIFIED_TIMES = 'fs:itemModifiedTimes'
export const FS_WATCH_START = 'fs:watchStart'
export const FS_WATCH_STOP = 'fs:watchStop'
export const FS_WATCH_EVENT = 'fs:watchEvent' // main -> renderer
export const FS_STAT = 'fs:stat'
export const FS_PROBE = 'fs:probe'
export const FS_HOME_DIRECTORY = 'fs:home-directory'
export const FS_ALLOW_CLICKED_FILE = 'fs:allow-clicked-file'
export const FS_DELETE = 'fs:delete'
export const FS_RENAME = 'fs:rename'
export const FS_MKDIR = 'fs:mkdir'
export const FS_COPY = 'fs:copy'
export const FS_IMPORT_ENTRIES = 'fs:import-entries'
export const FS_SEARCH = 'fs:search'
export const FS_READ_BINARY = 'fs:readBinary'
/** Download… a file of a workspace on another computer to this one (Remote Works Like Local REQ-041). */
export const FILE_DOWNLOAD = 'file:download'
export const FILE_DOWNLOAD_CANCEL = 'file:downloadCancel'
/** Main → the asking window: a download's state for its notice (`FileDownloadState`). */
export const FILE_DOWNLOAD_STATE = 'file:downloadState'

// Content search (ripgrep-backed Search view)
export const SEARCH_START = 'search:start'    // renderer -> main (invoke, returns searchId)
export const SEARCH_CANCEL = 'search:cancel'  // renderer -> main (invoke)
export const SEARCH_RESULT = 'search:result'  // main -> renderer (streamed batch)
export const SEARCH_DONE = 'search:done'      // main -> renderer (terminal event)

// Shell utilities
export const SHELL_SHOW_IN_FOLDER = 'shell:showInFolder'
export const SHELL_OPEN_PATH = 'shell:openPath'

// Git
export const GIT_IS_REPO = 'git:isRepo'
export const GIT_FIND_REPOS = 'git:findRepos'
export const GIT_INIT = 'git:init'
export const GIT_LS_FILES = 'git:lsFiles'
export const GIT_BRANCH_UPDATE = 'git:branch-update'         // main -> renderer
export const GIT_MONITOR_START = 'git:monitor-start'
export const GIT_MONITOR_STOP = 'git:monitor-stop'
export const GIT_STATUS = 'git:status'
export const GIT_DIFF = 'git:diff'
export const GIT_STAGE = 'git:stage'
export const GIT_UNSTAGE = 'git:unstage'
export const GIT_COMMIT = 'git:commit'
export const GIT_WORKTREE_LIST = 'git:worktreeList'
export const GIT_WORKTREE_ADD = 'git:worktreeAdd'
export const GIT_WORKTREE_REMOVE = 'git:worktreeRemove'
export const GIT_WORKTREE_PRUNE = 'git:worktreePrune'
export const GIT_WORKTREE_STATUS = 'git:worktreeStatus'
export const GIT_WORKTREE_REVIEW = 'git:worktreeReview'
export const GIT_WORKTREE_MERGE_TO = 'git:worktreeMergeTo'
export const GIT_WORKTREE_ADD_FROM_PR = 'git:worktreeAddFromPr'
export const GIT_WORKTREE_UPDATE_FROM = 'git:worktreeUpdateFrom'
export const GIT_CREATE_PR = 'git:createPR'
export const GIT_PR_STATUS = 'git:prStatus'
export const GIT_PR_LIST = 'git:prList'
export const GIT_PUSH = 'git:push'
export const GIT_PULL = 'git:pull'
export const GIT_FETCH = 'git:fetch'
export const GIT_LOG = 'git:log'
export const GIT_BRANCH_LIST = 'git:branchList'
export const GIT_BRANCH_CREATE = 'git:branchCreate'
export const GIT_BRANCH_DELETE = 'git:branchDelete'
export const GIT_CHECKOUT = 'git:checkout'
export const GIT_DIFF_STAGED = 'git:diffStaged'
export const GIT_STASH = 'git:stash'
export const GIT_STASH_POP = 'git:stashPop'
export const GIT_DISCARD_FILE = 'git:discardFile'

// Shell / Process Monitor
export const SHELL_ACTIVITY_UPDATE = 'shell:activityUpdate' // main -> renderer
export const SHELL_PORTS_UPDATE = 'shell:ports-update'       // main -> renderer
export const SHELL_CWD_UPDATE = 'shell:cwd-update'           // main -> renderer
export const SHELL_AGENT_SESSION_UPDATE = 'shell:agentSessionUpdate' // main -> renderer
// Renderer (where the xterm buffer lives) reports the agent's screen-derived
// state up to main; main re-broadcasts so every window's sidebar agrees.
export const SHELL_AGENT_SCREEN_STATE = 'shell:agentScreenState'
// Normalized push-based agent-CLI hook event (session identity / turn status /
// permission-wait, ingested by the runtime daemon) — main -> owning window.
export const SHELL_AGENT_HOOK_EVENT = 'shell:agentHookEvent'
/** main → windows: a coding agent's run changed (main keeps the record; windows show a copy). */
export const CODING_AGENT_RUN_CHANGED = 'codingAgent:runChanged'
/** main → windows: a discarded run's worktree is gone. */
export const CODING_AGENT_WORKTREE_REMOVED = 'codingAgent:worktreeRemoved'
/** window → main: the latest copy of each run joined servers sent, for a window that loads after them. */
export const CODING_AGENT_JOINED_RUNS = 'codingAgent:joinedRuns'
/** main → windows: a joined server's worktree list (its ids, paths as this app's locators), at the join and on each change. */
export const CODING_AGENT_SERVED_WORKTREES = 'codingAgent:servedWorktrees'
/** window → main: the latest worktree list each joined server sent, for a window that loads after it. */
export const CODING_AGENT_JOINED_WORKTREES = 'codingAgent:joinedWorktrees'
/** window → main: a `cate.codingAgent.*` call from the window itself (its run cards, the e2e harness). */
export const CODING_AGENT_CALL = 'codingAgent:call'
// Inspect a workspace's per-agent hook-file injection state (folder present /
// injected) for the Settings UI — renderer -> main (invoke).
export const AGENT_HOOKS_INSPECT = 'agentHooks:inspect'

// Settings
export const SETTINGS_GET = 'settings:get'
export const SETTINGS_SET = 'settings:set'
export const SETTINGS_GET_ALL = 'settings:getAll'
export const SETTINGS_RESET = 'settings:reset'
// Grant the calling window access to settings.json and return its path so the
// renderer can open it in an editor panel (VS Code "Open Settings (JSON)").
export const SETTINGS_OPEN_IN_EDITOR = 'settings:openInEditor'
// Broadcast when settings.json was edited externally (the user editing the
// file directly). Carries the full settings object so renderers merge live.
export const SETTINGS_RELOADED = 'settings:reloaded' // main -> renderer (broadcast)

// Actor identity settings. The list response redacts the current human's id.
export const ACTORS_LIST = 'actors:list'
export const ACTOR_SELF_ID = 'actors:selfId'
export const ACTOR_CONFIRM_PANEL_CLOSE = 'actors:confirmPanelClose'
export const ACTOR_CLAIM_PANEL = 'actors:claimPanel'
export const ACTOR_FORCE_RELEASE_PANEL = 'actors:forceReleasePanel'
export const ACTOR_TERMINATE = 'actors:terminate'
export const ACTOR_RENAME_SELF = 'actors:renameSelf'
export const ACTOR_RENAME = 'actors:rename'
export const ACTOR_SET_COLOR = 'actors:setColor'
export const PANEL_HUMAN_WRITE = 'panel:humanWrite'
export const PANEL_ATTRIBUTION_GET = 'panel:attributionGet'
export const E2E_ACTOR_CAPABILITY_GRANT = 'e2e:actorCapabilityGrant'
export const E2E_ACTOR_CAPABILITY_REVOKE = 'e2e:actorCapabilityRevoke'
export const E2E_ACTOR_ACTIVITY_SET = 'e2e:actorActivitySet'
export const E2E_ACTOR_TARGET_SET = 'e2e:actorTargetSet'
export const E2E_ACTOR_CONFIRM_RESPONSE_SET = 'e2e:actorConfirmResponseSet'

// UI state — transient cosmetic UI placement (minimap position/size) persisted
// to <userData>/ui-state.json. Kept out of settings.json so the user-facing
// settings file stays focused on preferences.
export const UI_STATE_GET_ALL = 'uiState:getAll' // renderer -> main
export const UI_STATE_SET = 'uiState:set'        // renderer -> main
export const UI_STATE_CHANGED = 'uiState:changed' // main -> renderer (the other windows): a key another window set
// PDF Thumbnails (Phase B): the page window, a child window of a PDF panel's window.
export const PDF_PAGES_BOUNDS = 'pdfPages:bounds'     // main -> opener: { panelId, bounds, displayId }, debounced after a move/resize
export const PDF_PAGES_CLOSED = 'pdfPages:closed'     // main -> opener: { panelId, quitting }
export const PDF_PAGES_ZOOM = 'pdfPages:zoom'         // main -> opener: { panelId, step } — ⌘+ / ⌘− in a focused page window
export const PDF_PAGES_RESTORABLE = 'pdfPages:restorable' // renderer -> main (invoke): saved bounds still usable on today's displays? bounds | null

// Session
export const SESSION_FLUSH_SAVE = 'session:flushSave' // main -> renderer
export const SESSION_FLUSH_SAVE_DONE = 'session:flushSaveDone' // renderer -> main

// Project-local workspace persistence (.cooperate/)
export const PROJECT_STATE_SAVE = 'project:stateSave'     // renderer -> main
export const PROJECT_STATE_LOAD = 'project:stateLoad'     // renderer -> main
// Fired when a project's workspace.json is found to differ on disk from what
// Cate last wrote (edited externally) — or back in sync after a reload.
export const WORKSPACE_UPGRADED = 'project:upgraded'
export const WORKSPACE_EXTERNAL_EDIT = 'project:externalEdit' // main -> renderer
// Renderer tells main the user declined the reload prompt — resume saving so
// the current in-app layout overwrites the external edit.
export const WORKSPACE_EXTERNAL_EDIT_DISMISS = 'project:externalEditDismiss' // renderer -> main

// Per-workspace Cate Agent chats (.cooperate/chats.json) — the agent's front door.
export const AGENT_STARTING_POINTS_GET = 'agent:startingPointsGet'
export const AGENT_STARTING_POINT_QUOTE = 'agent:startingPointQuote'
export const PROJECT_CHAT_ARCHIVE = 'project:chatArchive'
export const PROJECT_CHAT_READS = 'project:chatReads'
export const PROJECT_TIMELINE_LOAD = 'project:timelineLoad'
export const PROJECT_TIMELINE_CHANGED = 'project:timelineChanged'
export const PROJECT_CHATS_LOAD = 'project:chatsLoad' // renderer -> main
export const ATTACHED_CHAT = 'project:attachedChat' // renderer -> main
export const ATTACHED_CHAT_CLOSE = 'project:attachedChatClose' // renderer -> main
export const PROJECT_CHATS_SAVE = 'project:chatsSave' // renderer -> main
export const PROJECT_CHATS_WATCHED_GET = 'project:chatsWatchedGet' // renderer -> main
export const PROJECT_CHATS_WATCHED_SET = 'project:chatsWatchedSet' // renderer -> main

// Boot snapshot — a tiny JSON file (geometry, theme, last workspace id, native
// tabs flag) written by the renderer whenever the relevant settings change.
// Read synchronously at launch by the main process to construct the
// BrowserWindow with the correct bounds + background color, eliminating the
// white-flash before the renderer mounts.
export const BOOT_SNAPSHOT_WRITE = 'boot:snapshotWrite' // renderer -> main

// App
/** Main -> renderer: user dropped a folder on the dock icon (or opened one
 *  via OS "Open With..."). Renderer opens it as a new workspace. */
export const APP_OPEN_PATH = 'app:openPath'

// Auto-updater — in-app "update ready" modal
// Main -> renderer: update lifecycle status. Payload: UpdateStatus
// ({ state, version, percent? }). Broadcast on every electron-updater event.
export const UPDATE_STATUS = 'update:status'
// Renderer -> main: restart now and apply the staged update (quitAndInstall).
export const UPDATE_QUIT_AND_INSTALL = 'update:quitAndInstall'
// Renderer -> main: pull the latest status (the modal can mount after the
// download-finished event already fired). Returns the cached UpdateStatus.
export const UPDATE_GET_STATUS = 'update:getStatus'

// Post-update changelog + feedback prompt
// Main -> renderer: show the modal. Payload: { fromVersion, toVersion }
export const ANALYTICS_FEEDBACK_PROMPT = 'analytics:feedbackPrompt'
// Renderer -> main: user submitted feedback. Payload: { rating: 1-5, comment? }
export const ANALYTICS_FEEDBACK_SUBMIT = 'analytics:feedbackSubmit'
// Renderer -> main: user dismissed the modal without submitting.
export const ANALYTICS_FEEDBACK_DISMISS = 'analytics:feedbackDismiss'
// Renderer -> main: pull-based check for pending feedback (returns payload or null).
export const ANALYTICS_FEEDBACK_GET_PENDING = 'analytics:feedbackGetPending'
// Renderer -> main: track a promo link click (Product Hunt, GitHub, newsletter).
export const ANALYTICS_LINK_CLICK = 'analytics:linkClick'
// Renderer -> main: user dismissed the telemetry notice (WelcomeDialog). No payload.
export const TELEMETRY_ACKNOWLEDGE_NOTICE = 'telemetry:acknowledgeNotice'
// Renderer -> main: a feature was used (anonymous usage signal). Payload:
// { feature: string, props?: Record<string, string|number|boolean> }
export const ANALYTICS_TRACK_USAGE = 'analytics:trackUsage'

// Open an external URL in the user's default browser (renderer -> main).
export const OPEN_EXTERNAL_URL = 'open:externalUrl'


// Menu actions (main -> renderer)
export const MENU_KEEP_RUNNING_SETUP = 'menu:keepRunningSetup'
/** Renderer -> main: whether this window was opened to show that explanation. */
export const MENU_KEEP_RUNNING_SETUP_WANTED = 'menu:keepRunningSetupWanted'
export const MENU_OPEN_SETTINGS = 'menu:openSettings'
/** Generic menu-action dispatch — main sends a MenuActionId and the focused
 *  renderer runs the matching handler (via useShortcuts). */
export const MENU_TRIGGER_ACTION = 'menu:triggerAction'
/** Load a named saved layout — main sends the layout name and the focused
 *  renderer restores it (replacing the workspace). */
export const MENU_LOAD_LAYOUT = 'menu:loadLayout'

/** Browser navigation shortcut (main -> renderer). Sent when a webview guest
 *  swallows a browser key (Cmd+R/[/]/L) via before-input-event, or from the
 *  Browser menu. The focused BrowserPanel acts on it. */
export const BROWSER_SHORTCUT = 'browser:shortcut'
export const BROWSER_VIEW_CREATE = 'browserView:create'
export const BROWSER_VIEW_COMMAND = 'browserView:command'
export const BROWSER_VIEW_BOUNDS = 'browserView:bounds'
export const BROWSER_VIEW_DESTROY = 'browserView:destroy'
export const BROWSER_VIEW_EVENT = 'browserView:event'
export const BROWSER_VIEW_GUEST_MESSAGE = 'browserView:guestMessage'

/** Configure the proxy for a browser panel's Electron session partition
 *  (renderer -> main). Awaited before the panel mounts its <webview> so the
 *  first request already goes through the proxy. */
export const BROWSER_SET_PROXY = 'browser:setProxy'

// Browser password import/autofill. Password plaintext never crosses these
// renderer IPC channels: profile import and suggestion lookup return metadata,
// while fill resolves/decrypts/injects entirely in the main process.
export const BROWSER_CREDENTIAL_PROFILES = 'browserCredentials:profiles'
export const BROWSER_CREDENTIAL_LIST = 'browserCredentials:list'
export const BROWSER_CREDENTIAL_IMPORT = 'browserCredentials:import'
export const BROWSER_CREDENTIAL_IMPORT_FILE = 'browserCredentials:importFile'
export const BROWSER_CREDENTIAL_REMOVE = 'browserCredentials:remove'
export const BROWSER_CREDENTIAL_SUGGESTIONS = 'browserCredentials:suggestions'
export const BROWSER_CREDENTIAL_FILL = 'browserCredentials:fill'
export const BROWSER_CREDENTIAL_CLEAR = 'browserCredentials:clear'

// Native context menu (renderer -> main)
export const MENU_SHOW_CONTEXT = 'menu:showContext'

/** Frameless menu bar (renderer -> main). On Windows/Linux the native menu bar
 *  is gone (frame:false), so the custom title bar draws the top-level labels and
 *  these channels reuse the live application menu as the single source of truth:
 *  one returns the ordered top-level labels, the other pops a top-level item's
 *  native submenu at a screen-relative point below its label. */
export const MENU_GET_BAR_ITEMS = 'menu:getBarItems'
export const MENU_POPUP_BAR_ITEM = 'menu:popupBarItem'

// Dialog
export const DIALOG_CHOOSE_SOURCE_FILE = 'dialog:chooseSourceFile'
export const DIALOG_OPEN_FOLDER = 'dialog:openFolder'
export const DIALOG_OPEN_IMAGE = 'dialog:openImage'
export const DIALOG_SAVE_FILE = 'dialog:saveFile'
export const DIALOG_CONFIRM_UNSAVED = 'dialog:confirmUnsaved'
export const DIALOG_CONFIRM_CLOSE_TERMINAL = 'dialog:confirmCloseTerminal'
export const DIALOG_CONFIRM_CLOSE_CANVAS = 'dialog:confirmCloseCanvas'
export const DIALOG_CONFIRM_IMPORT = 'dialog:confirmImport'
export const DIALOG_CONFIRM_RELOAD_WORKSPACE = 'dialog:confirmReloadWorkspace'
export const DIALOG_CONFIRM_DISCARD_JOB = 'dialog:confirmDiscardJob'
export const DIALOG_CONFIRM_SWITCH_AGENT_WORKTREE = 'dialog:confirmSwitchAgentWorktree'
export const DIALOG_TERMINAL_LINK_OPEN = 'dialog:terminalLinkOpen'

// Canvas wallpaper — read an arbitrary image file as a data URL (the file is
// usually outside the workspace allowed roots, so it bypasses the fs IPC).
export const CANVAS_READ_BACKGROUND_IMAGE = 'canvas:readBackgroundImage'

// Workspace trust (machine-local: which projects may auto-restore process-bearing
// panels and load project MCP config). See shared/panels.ts.
export const PROJECT_TRUST_GET = 'project-trust:get'
export const PROJECT_TRUST_SET = 'project-trust:set'

// Sidebar session (persisted workspace order + active workspace, by root path)
export const SIDEBAR_SESSION_GET = 'sidebar-session:get'
export const SIDEBAR_SESSION_SET = 'sidebar-session:set'
/** Workspaces with no folder, kept in memory while the app outlives its windows
 *  (Always-On Server REQ-009 AC7): set by each session save, taken by the next window. */
export const SESSION_FOLDERLESS_KEEP = 'session:folderlessKeep'
export const SESSION_FOLDERLESS_TAKE = 'session:folderlessTake'
export const NAV_SIDEBAR_GET = 'nav-sidebar:get'
export const NAV_SIDEBAR_SET = 'nav-sidebar:set'
/** Main → other windows: the saved sidebar state changed (one window's save must not drop another's). */
export const NAV_SIDEBAR_CHANGED = 'nav-sidebar:changed'
// The Navigator (the sidebar popped out into its own window).
export const NAVIGATOR_HOST_GET = 'navigator:host-get'
export const NAVIGATOR_VIEW_READY = 'navigator:view-ready'
export const NAVIGATOR_STATUS_GET = 'navigator:status-get'
export const NAVIGATOR_SELECT_WORKSPACE = 'navigator:select-workspace'
export const NAVIGATOR_SET_POPPED_OUT = 'navigator:set-popped-out'
export const NAVIGATOR_SET_FOLLOW = 'navigator:set-follow'
export const NAVIGATOR_HOST = 'navigator:host'
export const NAVIGATOR_STATUS = 'navigator:status'

// What a window restoring at its start reopens, and server workspaces' layouts as last
// saved here, kept with the history (Remote Works Like Local Spec §7.5)
export const WORKSPACE_REOPEN_INFO = 'workspace:reopenInfo'
export const WORKSPACE_SNAPSHOTS_SAVE = 'workspace:snapshotsSave'
export const WORKSPACE_SESSIONS_DROP = 'workspace:sessionsDrop'

// Browser history + bookmarks (global, shared across all workspaces/windows so
// browser panels behave like one consistent browser; see browserStateStore)
export const BROWSER_HISTORY_RECORD = 'browser-history:record'
export const BROWSER_HISTORY_GET = 'browser-history:get'
export const BROWSER_HISTORY_QUERY = 'browser-history:query'
export const BROWSER_HISTORY_REMOVE = 'browser-history:remove'
export const BROWSER_HISTORY_CLEAR = 'browser-history:clear'
export const BROWSER_HISTORY_CHANGED = 'browser-history:changed' // main -> renderer broadcast
export const BROWSER_BOOKMARKS_GET = 'browser-bookmarks:get'
export const BROWSER_BOOKMARKS_ADD = 'browser-bookmarks:add'
export const BROWSER_BOOKMARKS_REMOVE = 'browser-bookmarks:remove'
export const BROWSER_BOOKMARKS_CHANGED = 'browser-bookmarks:changed' // main -> renderer broadcast
export const BROWSER_CLEAR_DATA = 'browser:clearData' // clear shared-session cookies/cache/storage + history
export const BROWSER_CLEAR_RESEARCH_DATA = 'browser:clearResearchData' // clear the research jar only, leaving the authenticated jar and history alone

// Search (Settings -> Cate Agent -> Search). The key itself never crosses this
// boundary in the read direction: SEARCH_KEY_STATUS answers "is one stored?"
// only (REQ-012, REQ-013).
export const SEARCH_KEY_SET = 'search:keySet'
export const SEARCH_KEY_CLEAR = 'search:keyClear'
export const SEARCH_KEY_STATUS = 'search:keyStatus'

// Layouts
export const LAYOUT_SAVE = 'layout:save'
export const LAYOUT_LIST = 'layout:list'
/** window → main: the shortcuts the native menu shows while this window is focused: a joined server's, or null for this computer's (GAP-034). */
export const MENU_SHORTCUTS_SHOWN = 'menu:shortcutsShown'
export const LAYOUT_LOAD = 'layout:load'
export const LAYOUT_DELETE = 'layout:delete'

// Notifications
export const NOTIFY_OS = 'notify:os'
export const NOTIFY_ACTION = 'notify:action' // main -> renderer (OS notification clicked)

// Window management
export const WINDOW_SET_TITLE = 'window:setTitle'
export const WINDOW_SWITCHER_OPEN = 'windowSwitcher:open'
export const WINDOW_SWITCHER_VIEW = 'windowSwitcher:view'
export const WINDOW_SWITCHER_CHOICE = 'windowSwitcher:choice'
export const MENU_TERMINAL_FOCUS = 'menu:terminalFocus'
export const WINDOW_SWITCHER_RECORDING = 'windowSwitcher:recording'
// Custom window controls (frameless Windows/Linux chrome). Each is per-window —
// the handler resolves the calling window from the IPC event sender.
export const WINDOW_MINIMIZE = 'window:minimize'              // renderer -> main
export const WINDOW_TOGGLE_MAXIMIZE = 'window:toggleMaximize' // renderer -> main
export const WINDOW_TOGGLE_FULLSCREEN = 'window:toggle-fullscreen'
export const WINDOW_FORCE_RELOAD = 'window:force-reload'
export const WINDOW_CLOSE = 'window:close'                    // renderer -> main
export const WINDOW_IS_MAXIMIZED = 'window:isMaximized'       // renderer -> main (sync pull)
export const WINDOW_CURSOR_POSITION = 'window:cursorPosition' // renderer -> main
export const WINDOW_MOVE_ZOOM_POINTER = 'window:moveZoomPointer'
export const WINDOW_MAXIMIZE_STATE = 'window:maximizeState'   // main -> renderer (push)
// Close every detached (dock) window belonging to a workspace — used when the
// workspace is closed or reloaded so its detached windows go with it.
export const WINDOW_CLOSE_FOR_WORKSPACE = 'window:closeForWorkspace' // renderer -> main
// Run a workspace-level action (e.g. reload-from-disk) in the MAIN window when it
// was invoked from a detached window, whose per-window store doesn't own the real
// workspace. Main forwards it to the active main window via MENU_TRIGGER_ACTION.
export const RUN_ACTION_IN_MAIN = 'window:runActionInMain' // renderer -> main
// The detached window sends its file reveal to the main window's Navigator.
export const FILE_REVEAL_IN_MAIN = 'window:fileRevealInMain'
export const FILE_REVEAL_FROM_DOCK = 'window:fileRevealFromDock'
// A detached renderer has no canvas. Route pin promotion to the main renderer,
// whose workspace store owns the canonical canvas and persisted session.
export const WORKSPACE_SEARCH_PIN_TO_MAIN = 'workspaceSearch:pinToMain' // dock renderer -> main

// Context capture (Context Service, Requirements §7.3). Nothing on these
// channels is persisted: main holds one record in memory (INV-01).
/** Renderer -> main (one-way): a hotkey capture record, as soon as assembled. */
export const CONTEXT_CAPTURED = 'context:captured'
/** Main -> every renderer: the capture record just received, so pinned readouts update. */
export const CONTEXT_CAPTURE_BROADCAST = 'context:capture-broadcast'
/** Main -> host renderer: run a context action ('contextReadout' | 'contextCopy')
 *  caught by a guest before-input-event hook or a hidden menu item. */
export const CONTEXT_ACTION = 'context:action'
/** Renderer -> main (sendSync): this renderer's BrowserWindow id, for rendering.windowId. */
export const CONTEXT_WINDOW_ID = 'context:windowId'
/** Main -> host renderer: a <webview> guest gained focus ([ASSUMPTION-01]
 *  fallback, REQ-019 AC2). Payload: { webContentsId }. */
export const CONTEXT_GUEST_FOCUS = 'context:guestFocus'
/** Dock renderer -> main: pin the readout into the main window (routePinsToMain). */
export const CONTEXT_READOUT_PIN_TO_MAIN = 'context:readoutPinToMain'
/** Main -> main-window renderer: place the pinned readout (from a dock window). */
export const CONTEXT_READOUT_PIN_FROM_DOCK = 'context:readoutPinFromDock'
/** Renderer → main: whether this window's floating readout is open (GAP-002), so a
 *  guest's Escape can close it. */
export const CONTEXT_READOUT_STATE = 'context:readoutState'
/** Main → host renderer: a focused guest pressed Escape while the floating readout was open. */
export const CONTEXT_READOUT_CLOSE = 'context:readoutClose'
/** Renderer → main (invoke): write the copy reference for an envelope to the
 *  clipboard — both flavors in one call (REQ-033). Resolves the write result. */
export const CONTEXT_COPY = 'context:copy'
export const CONTEXT_READ_GUEST = 'context:readGuest'
// Video Support (REQ-027): the capture button writes the frame image with the moment context.
export const CONTEXT_COPY_WITH_IMAGE = 'context:copyWithImage'
export const WORKSPACE_SEARCH_PIN_FROM_DOCK = 'workspaceSearch:pinFromDock' // main -> main renderer
/** Renderer → main: claim native keyboard focus after a canvas action actually ran. */
export const CANVAS_CLAIM_KEYBOARD = 'canvas:claimKeyboard'
/** Phase 13 (REQ-009). Renderer → main: whether this window's Ctrl+Tab switcher
 *  is open, so a focused guest's Tab / arrows / Escape and its modifier
 *  key-ups are forwarded to the host instead of reaching the page. */
export const CANVAS_SWITCHER_STATE = 'canvas:switcherState'
/** Main → host renderer: a switcher key from a focused guest while the switcher
 *  is open. Payload: { type: 'keyDown' | 'keyUp', key, meta, control, alt, shift }. */
export const CANVAS_SWITCHER_KEY = 'canvas:switcherKey'

// Panel transfer (cross-window)
export const PANEL_RECEIVE = 'panel:receive'       // main -> renderer
export const PANEL_TRANSFER_ACK = 'panel:transferAck'

// Cross-window drag-and-drop
export const DRAG_DETACH = 'drag:detach'
export const DRAG_END = 'drag:end'                 // main -> renderer

// Fullscreen state — main broadcasts every time a window enters/leaves native
// fullscreen. Renderers cache the value so drag handlers can synchronously
// refuse cross-window detach while fullscreen is active.
export const WINDOW_FULLSCREEN_STATE = 'window:fullscreenState' // main -> renderer

// Dock window management
export const DOCK_WINDOW_INIT = 'dock:windowInit'           // main -> renderer
export const DOCK_WINDOW_SYNC_STATE = 'dock:windowSyncState' // renderer -> main
export const DOCK_WINDOWS_LIST = 'dock:windowsList'          // renderer -> main
export const DOCK_WINDOW_RESTORE = 'dock:windowRestore'      // renderer -> main
// Final awaited sync from a dock window before quit reads listDockWindows().
export const DOCK_WINDOW_FLUSH_SYNC = 'dock:windowFlushSync' // main -> renderer
export const DOCK_WINDOW_FLUSH_SYNC_DONE = 'dock:windowFlushSyncDone' // renderer -> main

// Cross-window panel discovery — main maintains the union of panels across ALL
// windows and broadcasts it, so every window's overview + Cmd+K can find/reveal
// panels that live in other windows. Every window type reports its own panels via
// WINDOW_PANELS_REPORT (lightweight, on appStore change), kept separate from the
// heavier dock/panel session-persistence syncs.
export const WINDOW_PANELS_CHANGED = 'window:panelsChanged'   // main -> renderer (broadcast)
export const FOCUS_WINDOW_PANEL = 'window:focusPanel'         // renderer -> main
export const REVEAL_PANEL_IN_WINDOW = 'detached:revealPanelInWindow' // main -> owning renderer
export const CLOSE_WINDOW_PANEL = 'window:closePanel'         // renderer -> main
export const CLOSE_PANEL_IN_WINDOW = 'detached:closePanelInWindow' // main -> owning renderer
export const RELOAD_WINDOW_PANEL = 'window:reloadPanel'       // renderer -> main
export const RELOAD_PANEL_IN_WINDOW = 'detached:reloadPanelInWindow' // main -> owning renderer
export const WINDOW_LOADING_REPORT = 'window:loading'         // renderer -> main (this window is loading, being used, or neither)
export const WINDOW_LOADING_OTHERS = 'window:loadingOthers'   // main -> renderer (the same, of the other windows)
export const WINDOW_PANELS_REPORT = 'window:panelsReport'     // renderer -> main (this window's panels)
export const WINDOW_SESSION_RESTORED = 'window:sessionRestored' // renderer -> main (this main window restored its session and can answer forwards)
/** Internal CATE_HOST_FORWARD action, separate from the public cate.* API. */
export const FLUSH_WINDOW_PANEL_REPORT = 'internal.windowPanels.flush'
export const OFFER_PANEL_ACTION = 'internal.panelActions.offer'
export const APPLY_PANEL_ACTION = 'internal.panelActions.apply'

// Cross-window drag coordination
export const CROSS_WINDOW_DRAG_START = 'crossDrag:start'       // renderer -> main
export const CROSS_WINDOW_DRAG_UPDATE = 'crossDrag:update'     // main -> renderer
export const CROSS_WINDOW_DRAG_DROP = 'crossDrag:drop'         // renderer -> main
export const CROSS_WINDOW_PANEL_TRANSFER_ABORT = 'crossDrag:panelTransferAbort' // renderer -> main
export const CROSS_WINDOW_DRAG_CANCEL = 'crossDrag:cancel'     // renderer -> main
export const CROSS_WINDOW_DRAG_RESOLVE = 'crossDrag:resolve'   // renderer -> main (mouseup — resolve drop or create window)

// Webview
export const WEBVIEW_SCREENSHOT = 'webview:screenshot'
export const BROWSER_CONTROL = 'browser:control'   // renderer -> main (agent browser ops needing a real webContents)
export const NATIVE_FILE_DRAG = 'native:fileDrag'

// Pi agent (renderer <-> main)
export const CODING_CREATE = 'coding:create'           // renderer -> main
export const CODING_PROMPT = 'coding:prompt'           // renderer -> main
export const CODING_STOP = 'coding:stop'     // renderer -> main
export const CODING_DISPOSE = 'coding:dispose'         // renderer -> main
export const CODING_SET_HOST_PANEL = 'coding:setHostPanel' // renderer -> main (a live chat moved windows)
export const CODING_SET_MODEL = 'coding:setModel'      // renderer -> main
export const CODING_GET_COMMANDS = 'coding:getCommands' // renderer -> main (skills + prompts + extension cmds)
export const AGENT_FILES_CHANGED = 'coding:files-changed' // main -> all renderer windows
export const CODING_EVENT = 'coding:event'             // main -> renderer (forwarded pi event)

// Pi agent — extended RPC surface
export const CODING_STEER = 'coding:steer'                       // renderer -> main
export const CODING_SET_THINKING_LEVEL = 'coding:setThinkingLevel' // renderer -> main
export const CODING_COMPACT = 'coding:compact'                   // renderer -> main
export const CODING_SET_AUTO_COMPACTION = 'coding:setAutoCompaction'
export const CODING_ABORT_RETRY = 'coding:abortRetry'
export const CODING_GET_SESSION_STATS = 'coding:getSessionStats'
export const CODING_GET_STATE = 'coding:getState'
export const CODING_TRUNCATE_HISTORY = 'coding:truncateHistory'
export const CODING_FORK = 'coding:fork'
export const CODING_GET_FORK_MESSAGES = 'coding:getForkMessages'
export const CODING_LIST_MODELS = 'coding:listModels'
export const CODING_VOICE_EVENT = 'coding:voiceEvent'            // renderer -> main (display-only voice row)
export const CODING_UI_RESPONSE = 'coding:uiResponse'            // renderer -> main (reply to extension_ui_request)

// Disk-backed pi sessions (~/.pi/agent/sessions/<encoded-cwd>/*.jsonl)
export const CODING_LIST_SESSIONS = 'coding:listSessions'         // renderer -> main
export const CODING_SESSION_VERSION = 'coding:sessionVersion' // renderer -> main
export const CODING_LOAD_SESSION_MESSAGES = 'coding:loadSessionMessages' // renderer -> main
export const CODING_DELETE_SESSION = 'coding:deleteSession'       // renderer -> main

// Custom OpenAI-compatible provider (pi models.json)
export const CODING_CUSTOM_MODELS_GET = 'coding:customModelsGet'   // renderer -> main
export const CODING_CUSTOM_MODELS_SAVE = 'coding:customModelsSave' // renderer -> main
export const CODING_CUSTOM_MODELS_DELETE = 'coding:customModelsDelete' // renderer -> main

// Skills (cross-agent skill manager)
export const SKILLS_GET_INDEX = 'skills:getIndex'             // renderer -> main (merged catalog)
export const SKILLS_REFRESH = 'skills:refresh'               // renderer -> main (bust caches)
export const SKILLS_GET_PREVIEW = 'skills:getPreview'         // renderer -> main (fetch SKILL.md body)
export const SKILLS_REINSTALL_CATE_CLI = 'skills:reinstallCateCli' // renderer -> main
export const SKILLS_LIST_SOURCES = 'skills:listSources'       // renderer -> main
export const SKILLS_ADD_SOURCE = 'skills:addSource'           // renderer -> main
export const SKILLS_REMOVE_SOURCE = 'skills:removeSource'     // renderer -> main
export const SKILLS_GET_TOKEN = 'skills:getToken'             // renderer -> main
export const SKILLS_SET_TOKEN = 'skills:setToken'             // renderer -> main

// Pi auth / providers
export const AUTH_LIST_PROVIDERS = 'auth:listProviders'
export const AUTH_STATUS = 'auth:status'
export const AUTH_VERIFY = 'auth:verify'
export const AUTH_OAUTH_START = 'auth:oauthStart'
export const AUTH_OAUTH_PROMPT_REPLY = 'auth:oauthPromptReply' // renderer -> main
export const AUTH_OAUTH_EVENT = 'auth:oauthEvent'              // main -> renderer
export const AUTH_CHANGED = 'auth:changed'                    // main -> renderer (broadcast)
export const AUTH_SAVE_API_KEY = 'auth:saveApiKey'
export const AUTH_DELETE = 'auth:delete'

// Workspace management (main process is source of truth)
export const WORKSPACE_CREATE = 'workspace:create'
export const WORKSPACE_UPDATE = 'workspace:update'
export const WORKSPACE_VIEW_EVENT = 'workspace:view-event'
export const WORKSPACE_VIEW = 'workspace:view'
export const WORKSPACE_VIEW_CLOSE = 'workspace:view-close'
export const WORKSPACE_VIEW_ANSWER = 'workspace:view-answer'
export const WORKSPACE_REMOVE = 'workspace:remove'
export const WORKSPACE_CHANGED = 'workspace:changed' // main -> renderer (broadcast)
export const WORKSPACE_WINDOW_SESSION = 'workspace:windowSession'
export const WINDOW_WORKSPACES_STATE = 'workspace:windowState' // renderer -> main (send: this main window's workspaces in order and the one shown; the sessions, Remote Works Like Local REQ-025)
export const CHOOSER_DATA = 'chooser:data' // renderer -> main (the chooser's history, sessions, servers and what is open; REQ-021 to REQ-026)
export const CHOOSER_REFRESH_SERVERS = 'chooser:refreshServers' // renderer -> main (refresh each server's list quietly; REQ-024 AC6)
export const CHOOSER_SERVER_LIST = 'chooser:serverList' // main -> renderer (broadcast: a server's list, refreshed)
export const CHOOSER_REMOVE_ENTRY = 'chooser:removeEntry' // renderer -> main (Remove from list: this computer's history, or the server's list; REQ-024 AC3, AC4)
export const CHOOSER_LAUNCH_SHOWING = 'chooser:launchShowing' // renderer -> main (send: this window shows the launch chooser; closing it keeps CoOperate running, REQ-021 AC4)
export const WORKSPACES_OPEN = 'workspaces:open' // renderer -> main (the "open workspaces" request, Spec §7.6)
export const CHOOSER_LOCAL_FOLDER = 'chooser:localFolder' // renderer -> main (is a folder chosen here there, and does it hold a workspace; REQ-027 AC4)
export const CHOOSER_MAKE_LOCAL_WORKSPACE = 'chooser:makeLocalWorkspace' // renderer -> main (make a workspace in a folder here, its .cooperate folder now; REQ-027 AC3, REQ-010)
export const CHOOSER_SERVER_FOLDERS = 'chooser:serverFolders' // renderer -> main (a server's folders before joining: home, list, check, New Folder, make the workspace; REQ-028)
export const WORKSPACE_START_FOLDER = 'workspace:startFolder' // renderer -> main (a test copy's start folder, made and trusted; Remote Works Like Local REQ-020)
export const WORKSPACE_LIST = 'workspace:list'
export const WORKSPACE_ACTIVATE = 'workspace:activate'
export const WORKSPACE_SELECT = 'workspace:selectInOwner'
export const WORKSPACE_SEARCH = 'workspace:search'
export const WORKSPACE_SEARCH_INDEXING = 'workspace:searchIndexing'
export const WORKSPACE_SEARCH_STATUS = 'workspace:searchStatus'

// Runtime connections (remote / WSL backends)
export const RUNTIME_CONNECT = 'runtime:connect'       // renderer -> main
export const RUNTIME_ENSURE = 'runtime:ensure'         // renderer -> main (reconnect from a stored connection)
export const RUNTIME_LIST = 'runtime:list'             // renderer -> main
export const RUNTIME_WSL_DISTROS = 'runtime:wsl-distros' // renderer -> main (list installed WSL distros)
export const RUNTIME_SSH_HOSTS = 'runtime:ssh-hosts'   // renderer -> main (host aliases from ~/.ssh/config)
export const RUNTIME_INSTALL = 'runtime:install'       // renderer -> main (explicit clean install + connect)
export const RUNTIME_STATUS = 'runtime:status'         // main -> renderer (broadcast)
export const RUNTIME_LOCAL_STATUS = 'runtime:local-status' // renderer -> main (current LOCAL phase, seeds the loading blocker)
export const RUNTIME_RETRY_LOCAL = 'runtime:retry-local' // renderer -> main (relaunch the built-in LOCAL daemon after a failed connect)
export const RUNTIME_PICK_SSH_KEY = 'runtime:pick-ssh-key' // renderer -> main (native file picker for an SSH private key)
export const RUNTIME_STATUS_SNAPSHOT = 'runtime:status-snapshot' // renderer -> main (latest status of every remote runtime, seeds a starting window)
export const RUNTIME_REMOVE_FROM_SERVER = 'runtime:remove-from-server' // renderer -> main (Remove: delete copies connecting computers made, for every workspace on that server)
export const RUNTIME_UPDATE_SERVER = 'runtime:update-server' // renderer -> main (Update: copy this computer's server program, reconnect that server's workspaces)
export const RUNTIME_CHECK_ADDRESS = 'runtime:check-address' // renderer -> main (does an address reach this workspace's server? Always-On Server REQ-004)
export const RUNTIME_OPEN_LOCAL_NETWORK_SETTINGS = 'runtime:open-local-network-settings' // renderer -> main (macOS's Local Network pane; Always-On Server Fixes REQ-008 AC4)
export const RUNTIME_UPDATE_JOINED_SERVER = 'runtime:update-joined-server' // renderer -> main (ask a joined server app to update itself, Always-On Server REQ-005)
export const RUNTIME_SERVER_ACTIVITY = 'runtime:server-activity' // renderer -> main (running terminals / agent chats on a server's workspaces)
export const RUNTIME_E2E_FAULT = 'runtime:e2e-fault' // renderer -> main (CATE_E2E=1 only: drop a connection, fail next attempts, seed a loopback copy)
export const SERVER_SIGN_IN_START = 'server-sign-in:start' // renderer -> main (start adding a server or signing in again; Remote Works Like Local REQ-012)
export const SERVER_SIGN_IN_ANSWER = 'server-sign-in:answer' // renderer -> main (the person's answer to an attempt's state, by attempt id)
export const SERVER_SIGN_IN_STATE = 'server-sign-in:state' // main -> renderer (broadcast: an attempt's new state)
export const SERVER_FORGET = 'server:forget' // renderer -> main (Forget this server: its record here and this computer's key there, REQ-018)
export const SERVER_WORKSPACES_CLOSE = 'server:workspaces-close' // main -> renderer (broadcast: close a server's open workspaces, as closing them does; Forget, REQ-018 AC5)
export const SERVER_REMOTE_LOGIN = 'server-settings:remote-login' // renderer -> main (Remote Login / the SSH server's state on this computer, REQ-035)
export const SERVER_REMOTE_LOGIN_OPEN = 'server-settings:open-remote-login' // renderer -> main (open the system's Remote Login setting, a Mac only)
export const SERVER_COMPUTERS_LIST = 'server-settings:computers' // renderer -> main (the computers that can connect to this one)
export const SERVER_COMPUTERS_REMOVE = 'server-settings:remove-computer' // renderer -> main (remove one computer's key here)


// Performance profiler (only active under CATE_PERF=1)
export const PERF_GET = 'perf:get' // renderer -> main (pull latest resource snapshot)
export const PERF_CPU_SAMPLE = 'perf:cpu-sample' // fresh cumulative CPU for gesture windows

// =============================================================================
// Extensions
// =============================================================================

// Extension management (renderer <-> main)
export const EXTENSION_LIST = 'extension:list'                 // renderer -> main: active manifests + enable state
export const EXTENSION_PROXY_URL = 'extension:proxyUrl'        // renderer -> main: resolve webview URL for (extensionId, workspaceId, panelId)
export const EXTENSION_LOAD_PROGRESS = 'extension:loadProgress' // renderer -> main: what a joined extension's page has received while it loads
export const EXTENSION_PANEL_CLOSED = 'extension:panelClosed'  // renderer -> main: a server-backed panel unmounted (start grace)
export const EXTENSION_SERVER_RESTART = 'extension:serverRestart' // renderer -> main: manual restart of a crashed/errored server
export const EXTENSIONS_CHANGED = 'extension:changed'          // main -> renderer (broadcast)
// Installed extensions and their items (Extensions stage 3)
export const EXTENSION_INSTALLED = 'extension:installed'       // renderer -> main: every kept extension, as views
export const EXTENSION_TRANSFER = 'extension:transfer'
export const EXTENSION_REMOVE = 'extension:remove'             // renderer -> main: the user's Remove
export const EXTENSION_EDIT = 'extension:edit'                 // renderer -> main: the user's own name, icon and "when to use it" (Settings → Edit → Save)
export const EXTENSION_APPROVALS = 'extension:approvals'       // renderer -> main: install/replace requests and how each ended
export const EXTENSION_APPROVAL_ANSWER = 'extension:approvalAnswer' // renderer -> main: the user's Install / Not now
export const EXTENSION_ITEM = 'extension:item'                 // renderer -> main: one item, for the panel frame
export const EXTENSION_ITEMS = 'extension:items'               // renderer -> main: a workspace's items
export const EXTENSION_ITEM_ACTION = 'extension:itemAction'    // renderer -> main: the user's own item actions
export const EXTENSION_SOURCE_FIX = 'extension:source-fix'
export const EXTENSION_SOURCE_UNDO = 'extension:source-undo'
export const EXTENSION_ITEMS_CHANGED = 'extension:itemsChanged' // main -> renderer (broadcast)
export const EXTENSION_SERVED_VIEWS = 'extension:servedViews'  // renderer -> main: a joined workspace's extensions, its server's (REQ-030)
export const EXTENSION_SERVED_VIEWS_CHANGED = 'extension:servedViewsChanged' // main -> renderer (broadcast): read them again
export const EXTENSION_PANEL_LOG = 'extension:panelLog'        // renderer -> main: a panel's console error, failed load or crash
export const EXTENSION_PANEL_RELOAD_REPLY = 'extension:panelReloadReply'
export const EXTENSION_PANEL_RELOAD = 'extension:panelReload'  // main -> renderer (broadcast): reload an extension's open panels
export const EXTENSION_OPEN_REQUEST = 'extension:openRequest'  // main -> renderer: open or reveal an item's panel
export const EXTENSION_FRAME_TARGET = 'extension:frameTarget' // main -> owning renderer: frame an extension's revealed record
export const EXTENSION_OPEN_REPLY = 'extension:openReply'      // renderer -> main
export const EXTENSION_UPGRADE_FAILURES = 'extension:upgradeFailures' // renderer -> main: failed upgrades not yet shown
export const EXTENSION_UPGRADE_NOTICE_SHOWN = 'extension:upgradeNoticeShown' // renderer -> main
export const EXTENSION_UPGRADE_FAILED = 'extension:upgradeFailed' // main -> renderer (broadcast)

// Extension reverse API ("cateHost" bridge, webview-guest <-> main)
export const CATE_HOST_INVOKE = 'cate:invoke'        // guest -> main: { extensionId, workspaceId, panelId, method, args } -> result
export const CATE_HOST_SUBSCRIBE = 'cate:subscribe'  // guest -> main: { extensionId, workspaceId, panelId, topic }
export const CATE_HOST_UNSUBSCRIBE = 'cate:unsubscribe' // guest -> main
export const CATE_HOST_EVENT = 'cate:event'          // main -> guest: { panelId, topic, payload }
export const CATE_HOST_THEME_SYNC = 'cate:themeSync' // guest -> main (sync): the panel's theme variables, before first paint
/** host page -> guest: the pointer was released over the host's own page (a press that began in the panel and left it never sees its release) */
export const CATE_POINTER_RELEASED = 'cate:pointerReleased'
export const CATE_PANEL_READY = 'cate:panelReady'    // guest -> its <webview> host: the panel's first render is on screen
export const CATE_PANEL_CONTENT_SIZE = 'cate:panelContentSize' // guest -> its <webview> host: preferred viewport size
export const CATE_PANEL_DEFER_UPDATE = 'cate:panelDeferUpdate'
export const CATE_PANEL_APPLY_UPDATE = 'cate:panelApplyUpdate'
export const CATE_PANEL_UPDATE_RESULT = 'cate:panelUpdateResult'

// Forward a reverse-API call that mutates renderer state to the guest's owner
// window and await its reply (editor.openFile, canvas.createPanel, panel.setTitle).
export const CATE_HOST_FORWARD = 'cate:hostAction'        // main -> renderer: { requestId, workspaceId, panelId, extensionId, method, args }
export const CATE_HOST_FORWARD_REPLY = 'cate:hostActionReply' // renderer -> main: { requestId, ok, result?, error? }
// Durable human interrupts. Answering and clearing are renderer IPC only.
export const INTERRUPT_STATE = 'interrupt:state'
export const INTERRUPT_DRAFT = 'interrupt:draft'
export const LOCK_STATE = 'lock:state'
export const INTERRUPT_OPEN_TOOL_FILE = 'interrupt:open-tool-file'
export const INTERRUPT_SUGGESTED_FILES = 'interrupt:suggested-files'
export const INTERRUPT_VALIDATE_TOOL = 'interrupt:validate-tool'
export const INTERRUPT_RESPOND = 'interrupt:respond'
export const INTERRUPT_CLEAR = 'interrupt:clear'
export const NEEDS_YOU_DISMISS = 'needsYou:dismiss'
export const NEEDS_YOU_DISMISSED = 'needsYou:dismissed'
export const AGENT_CLEAR_QUESTION = 'agent:clearQuestion'

// File-backed boards (main owns records; windows project snapshots).
export const BOARD_STATE = 'board:state'
export const BOARD_OP = 'board:op'
export const BOARD_OPEN = 'board:open'
export const BOARD_OPENED = 'board:opened'
export const BOARD_DETAIL = 'board:detail'
// Always-On Server REQ-019: the workspace's layout as a live model in the server app's main.
// renderer -> main: this view's changes as intents; main -> renderer: every numbered change.
export const LIVE_LAYOUT_APPLY = 'liveLayout:apply'
export const LIVE_LAYOUT_SNAPSHOT = 'liveLayout:snapshot'
export const LIVE_LAYOUT_CHANGED = 'liveLayout:changed'
/** Control of a workspace (Always-On Server REQ-020, REQ-021): what this screen shows, and Take control. */
export const CONTROL_GET = 'control:get'
export const CONTROL_TAKE = 'control:take'
export const CONTROL_CHANGED = 'control:changed'
/** Unsaved edits per screen (Always-On Server Fixes REQ-017, GAP-039): this window's editor panels
 *  with unsaved edits, and the other screens with unsaved edits in the panels about to close. */
export const CONTROL_UNSAVED_REPORT = 'control:unsavedReport'
export const CONTROL_UNSAVED_ELSEWHERE = 'control:unsavedElsewhere'
/** main -> renderer: a change from a panel on this screen was refused while not in control; the strip nudges (C-16). */
export const CONTROL_NUDGE = 'control:nudge'

// REQ-028: workspace team snapshots include historical worker outcomes.
export const TEAM_STATE = 'team:state'

export const TEAM_SPAWN_OPTIONS = 'team:spawnOptions'
export const TEAM_SPAWN = 'team:spawn'
export const WORKER_PANEL_RESTORE = 'team:restoreWorkerPanel'

export const PANEL_TAKE_OVER = 'panel:takeOver'

export const PAUSE_SET = 'pause:set'
export const PAUSE_STATE = 'pause:state'

// REQ-046 — read-only Agent jar grants and per-site sign-out.
export const BROWSER_RESEARCH_GRANTS = 'browser:researchGrants'
export const BROWSER_CLEAR_RESEARCH_SITE = 'browser:clearResearchSite'

// REQ-045: a panel/workspace switch is a notification delivery breakpoint.
export const UI_BREAKPOINT = 'ui:breakpoint'

export const BOARD_READ_MARKS = 'board:read-marks'
export const BOARD_MARK_READ = 'board:mark-read'

// Knowledge map transport (read marks are internal, not host operations).
export const MAP_STATE = 'map:state'
export const MAP_OP = 'map:op'
export const MAP_OPEN = 'map:open'
export const MAP_OPENED = 'map:opened'
export const MAP_READ_MARKS = 'map:read-marks'
export const MAP_MARK_READ = 'map:mark-read'
export const MAP_DISMISS_HANDOFF = 'map:dismiss-handoff'

/** Renderer revalidates an in-flight agent close after confirmation dialogs. */
export const CATE_PANEL_CLOSE_VALIDATE = 'cate:panel-close-validate'

export const AGENT_SET_GOAL = 'agent:setGoal'

// Voice: write-only credentials, in-memory speech sessions and microphone access.
export const VOICE_START = 'voice:start'
export const VOICE_AUDIO = 'voice:audio'
/** 16 kHz mono PCM for a speech server, sent only when the chain has one. */
export const VOICE_PCM = 'voice:pcm'
/** Words as you speak, main → the window that owns the session only. */
export const VOICE_WORDS = 'voice:words'
export const VOICE_FINALIZE = 'voice:finalize'
export const VOICE_CANCEL = 'voice:cancel'
export const VOICE_RETRY = 'voice:retry'
export const VOICE_RELEASE = 'voice:release'
export const VOICE_DIAGNOSTICS = 'voice:diagnostics'
export const VOICE_DIAGNOSTICS_CHANGED = 'voice:diagnosticsChanged'
export const VOICE_KEY_STATUS = 'voice:keyStatus'
/** Reads each speech server's model list fresh, in the main process (Voice settings or the endpoint form opened). */
export const VOICE_SPEECH_MODELS_REFRESH = 'voice:speechModelsRefresh'
/** Checks a typed speech model name against its server with a short silent recording. */
export const VOICE_SPEECH_MODEL_CHECK = 'voice:speechModelCheck'
export const VOICE_KEY_SET = 'voice:keySet'
export const VOICE_KEY_CLEAR = 'voice:keyClear'
export const VOICE_KEY_STATUS_CHANGED = 'voice:keyStatusChanged'
export const VOICE_MIC_ACCESS = 'voice:micAccess'
export const VOICE_REQUEST_MIC_ACCESS = 'voice:requestMicAccess'
export const VOICE_OPEN_MIC_SETTINGS = 'voice:openMicSettings'

export const VOICE_HALT = 'voice:halt'
export const VOICE_LOG_TURN = 'voice:logTurn'
export const VOICE_ESCAPE = 'voice:escape'
export const VOICE_SEND = 'voice:send'
export const VOICE_GUEST_TARGET = 'voice:guest-target'

export const SKILLS_SCOPE_READ = 'skills:scope-read'
export const SKILLS_SCOPE_CHECK = 'skills:scope-check'
export const SKILLS_SCOPE_CHANGE = 'skills:scope-change'
export const SKILLS_SCOPE_CATALOG = 'skills:scope-catalog'
export const SKILLS_SCOPE_FILE = 'skills:scope-file'

export const WORKSPACE_CONFIG_GET = 'workspace-config:get'
export const WORKSPACE_CONFIG_CHANGE = 'workspace-config:change'
export const WORKSPACE_CONFIG_CHANGED = 'workspace-config:changed'

export const WORKSPACE_DIAGNOSTICS = 'workspace:diagnostics'
export const WORKSPACE_ABOUT_GET = 'workspace-about:get'
export const WORKSPACE_ABOUT_SET = 'workspace-about:set'
export const WORKSPACE_ABOUT_OPEN = 'workspace-about:open'
export const WORKSPACE_ABOUT_CHANGED = 'workspace-about:changed'

export const SKILLS_CONFIG_CHANGED = 'skills:configChanged'

export const KEY_CHECK_CANCEL = 'connections:keyCheckCancel'

export const AUTH_OAUTH_CANCEL = 'auth:oauthCancel'

export const CODING_CUSTOM_MODELS_LIST_REMOTE = 'coding:customModelsListRemote'

// A workspace joined to a server app (Always-On Server REQ-012, REQ-013): the
// server's label, and signing that server in from this screen.
export const SERVE_JOINED_SERVER = 'serve:joinedServer'
// A joined workspace's browser panel runs on the server (REQ-023, REQ-024): its
// `browser` service called from a window, and its pictures and page events to
// the windows showing the panel (the picture's bytes beside the event).
export const SERVED_BROWSER_CALL = 'servedBrowser:call'
export const SERVED_BROWSER_EVENT = 'servedBrowser:event'
export const SERVED_BROWSER_HOSTED = 'servedBrowser:hosted'
// The server's settings for a joined workspace in front (REQ-026): read them,
// change an S setting there, keep or clear this computer's override of a
// D-override setting, read and save the server's settings.json (its S keys
// only, GAP-B5); and, main -> renderer,
// "the server's settings changed, or it came or went: ask again".
export const SERVED_SETTINGS_GET = 'servedSettings:get'
export const SERVED_SETTINGS_SET = 'servedSettings:set'
export const SERVED_SETTINGS_OVERRIDE = 'servedSettings:override'
export const SERVED_SETTINGS_FILE_READ = 'servedSettings:fileRead'
export const SERVED_SETTINGS_FILE_WRITE = 'servedSettings:fileWrite'
export const SERVED_SETTINGS_CHANGED = 'servedSettings:changed'
/** main -> renderer: a joined server's saved layouts changed; list them again (Always-On Server REQ-022 AC1). */
export const SAVED_LAYOUTS_CHANGED = 'savedLayouts:changed'
/** Your name and colour for a joined workspace: the server's (Always-On Server, Q-23). */
export const SERVED_IDENTITY_GET = 'servedIdentity:get'
export const SERVED_IDENTITY_SET = 'servedIdentity:set'
export const SERVED_LISTS_GET = 'servedLists:get'
/** "Do you trust this folder" for a joined folder: asked of the server and answered there (Always-On Server REQ-026 AC5). */
export const SERVED_TRUST_GET = 'servedTrust:get'
export const SERVED_TRUST_SET = 'servedTrust:set'
/** A joined screen trusted a folder of this server app: its windows read the list again. */
export const PROJECT_TRUST_CHANGED = 'project-trust:changed'
/** main -> renderer: a joined screen changed a folder's chat list; read it again (REQ-006 AC4). */
export const PROJECT_CHATS_CHANGED = 'project:chatsChanged'
export const SERVE_SIGN_IN_STATE = 'serve:signInState'
export const SERVE_SIGN_IN = 'serve:signIn'
export const SERVE_SIGN_IN_AGAIN = 'serve:signInAgain'
export const SERVE_USE_KEY_THERE = 'serve:useKeyThere'
export const SERVE_SAVE_KEY_THERE = 'serve:saveKeyThere'

export const INSTALLED_FONTS = 'settings:installedFonts'

export const KEY_HEALTH_STATUS = 'connections:keyHealthStatus'

export const WORKSPACE_CONFIG_DISMISS_CORRUPT = 'workspaceConfig:dismissCorrupt'

export const SETTINGS_LAUNCH_GPU = 'settings:launchGpu'

export const AUTH_RETRY = 'auth:retry'

// Artifacts (stage 2)
export const ARTIFACT_VIEW = 'artifact:view'
export const ARTIFACT_SET_SIZE = 'artifact:setSize'
export const ARTIFACT_CHANGED = 'artifact:changed'
export const ARTIFACT_OPENED = 'artifact:opened'
export const ARTIFACT_COPY_TEXT = 'artifact:copyText'
// What only the user can do with an artifact (never the host API: REQ-021.5).
export const ARTIFACT_LIST = 'artifact:list'
export const ARTIFACT_RENAME = 'artifact:rename'
export const ARTIFACT_RELOCATE = 'artifact:relocate'
export const ARTIFACT_PICK_FOLDER = 'artifact:pickFolder'
export const ARTIFACT_DELETE = 'artifact:delete'
export const ARTIFACT_EXPORT_HTML = 'artifact:exportHtml'
export const ARTIFACT_SET_CREATOR_CHAT = 'artifact:setCreatorChat'
/** Send (REQ-029): the viewer hands main the baseline, the current data and the note. */
export const ARTIFACT_SEND_CHANGES = 'artifact:sendChanges'
/** A window tells main which of its viewers hold unsent changes (REQ-030.4). */
export const ARTIFACT_UNSENT_STATE = 'artifact:unsentState'
/** Quit asks one window to settle the unsent changes of every window (payload:
 *  the other windows' labels); it answers once the user chose. */
export const ARTIFACT_UNSENT_QUIT = 'artifact:unsentQuit'
export const ARTIFACT_UNSENT_QUIT_DONE = 'artifact:unsentQuitDone'
/** The asking window's Send or Discard, for the other windows' changes (invoke; resolves why a send failed, or null). */
export const ARTIFACT_UNSENT_SETTLE_OTHERS = 'artifact:unsentSettleOthers'
/** Main → window: send or discard all your unsent changes without asking; answered with ARTIFACT_UNSENT_SETTLE_DONE. */
export const ARTIFACT_UNSENT_SETTLE = 'artifact:unsentSettle'
export const ARTIFACT_UNSENT_SETTLE_DONE = 'artifact:unsentSettleDone'
/** Main → window: ⌘⇧⏎ was pressed inside an artifact's frame (payload: the frame's webContents id). */
export const ARTIFACT_SEND_KEY = 'artifact:sendKey'

// Video Support (REQ-016): search a transcript's cues with the shared BM25 index.
export const MEDIA_TRANSCRIPT_SEARCH = 'media:transcriptSearch'
// Video Support (REQ-015 AC4): pick a transcript file, starting in the media's folder.
export const DIALOG_OPEN_TRANSCRIPT = 'dialog:openTranscript'
// Video Support (REQ-023): save a captured frame inside the workspace, never replacing a file.
export const MEDIA_SAVE_FRAME = 'media:saveFrame'
/** Show a media file at a time from any window, through main's routing (REQ-025 AC1). */
export const MEDIA_SHOW_AT = 'media:showAt'
/** Transcript choices (REQ-015), kept by main so every window shares them. */
export const MEDIA_TRANSCRIPT_CHOICE_SET = 'media:transcriptChoiceSet'
export const MEDIA_TRANSCRIPT_CHOICES_GET = 'media:transcriptChoicesGet'
export const MEDIA_TRANSCRIPT_CHOICE_CHANGED = 'media:transcriptChoiceChanged'

export const EXTERNAL_TOOLS_LIST = 'external-tools:list'
export const EXTERNAL_TOOLS_GET = 'external-tools:get'
export const EXTERNAL_TOOLS_HEALTH = 'external-tools:health'
export const EXTERNAL_TOOLS_SAVE = 'external-tools:save'
export const EXTERNAL_TOOLS_REMOVE = 'external-tools:remove'
export const EXTERNAL_TOOLS_SET_ENABLED = 'external-tools:set-enabled'
export const EXTERNAL_TOOLS_TEST = 'external-tools:test'
export const EXTERNAL_TOOLS_SET_SECRET = 'external-tools:set-secret'
export const EXTERNAL_TOOLS_CLEAR_SECRET = 'external-tools:clear-secret'
export const EXTERNAL_TOOLS_SECRET_STATUS = 'external-tools:secret-status'
export const SETTINGS_ATTENTION_LIST = 'settings-attention:list'
export const SETTINGS_ATTENTION_DISMISS = 'settings-attention:dismiss'
export const SETTINGS_ATTENTION_CHANGED = 'settings-attention:changed'
export const EXTERNAL_TOOLS_SCAN_IMPORTS = 'external-tools:scan-imports'
export const EXTERNAL_TOOLS_IMPORT = 'external-tools:import'
export const EXTERNAL_TOOLS_PROPOSALS = 'external-tools:proposals'
export const EXTERNAL_TOOLS_RESPOND_PROPOSAL = 'external-tools:respond-proposal'
export const EXTERNAL_TOOLS_PROPOSALS_CHANGED = 'external-tools:proposals-changed'
export const EXTERNAL_TOOLS_CHANGED = 'external-tools:changed'
export const EXTERNAL_TOOLS_SIGN_IN = 'external-tools:sign-in'
export const EXTERNAL_TOOLS_SIGN_OUT = 'external-tools:sign-out'
export const EXTERNAL_TOOLS_CANCEL_SIGN_IN = 'external-tools:cancel-sign-in'
export const EXTERNAL_TOOLS_GALLERY_CONNECT = 'external-tools:gallery-connect'
export const EXTERNAL_TOOLS_GOOGLE_SETUP = 'external-tools:google-setup'
export const EXTERNAL_TOOLS_SAVE_DRAFT = 'external-tools:save-draft'
export const EXTERNAL_TOOLS_SET_ACTION = 'external-tools:set-action'
export const EXTERNAL_TOOLS_MOVE_ACTION = 'external-tools:move-action'
export const EXTERNAL_TOOLS_WORKSPACE_OFF = 'external-tools:workspace-off'
export const EXTERNAL_TOOLS_WORKSPACE_COUNT = 'external-tools:workspace-count'
export const EXTERNAL_TOOLS_ADD_DRAFTS = 'external-tools:add-drafts'

// Always-On Server REQ-011: the sleep-setting offer and Settings › General › Server.
export const SERVER_SLEEP_OFFER_SHOW = 'server-sleep:offer-show' // main -> renderer (requestId)
export const SERVER_SLEEP_OFFER_ANSWER = 'server-sleep:offer-answer'
export const SERVER_SLEEP_SETTING_GET = 'server-sleep:setting-get'
export const SERVER_SLEEP_SETTING_TURN_OFF = 'server-sleep:setting-turn-off'
export const SERVER_SLEEP_SETTING_TURN_ON = 'server-sleep:setting-turn-on'
export const SERVER_SLEEP_OFFER_PENDING = 'server-sleep:offer-pending'

export const CAPTURE_GET = 'capture:get'
export const CAPTURE_PICK = 'capture:pick'
export const CAPTURE_REVEAL = 'capture:reveal'
export const CAPTURE_STATS = 'capture:statistics'
export const CAPTURE_CLEAR = 'capture:clear'
export const CAPTURE_FLAG = 'capture:flag'
export const CAPTURE_SERVER = 'capture:server'
export const CAPTURE_SERVER_CHANGED = 'capture:server-changed'
export const CAPTURE_STATUS_CHANGED = 'capture:status-changed'
export const CAPTURE_JOURNAL_REPORT = 'capture:journal-report'
