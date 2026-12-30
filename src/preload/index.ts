import { CAPTURE_GET, CAPTURE_PICK, CAPTURE_REVEAL, CAPTURE_STATS, CAPTURE_CLEAR, CAPTURE_FLAG, CAPTURE_SERVER, CAPTURE_SERVER_CHANGED, CAPTURE_STATUS_CHANGED, CAPTURE_JOURNAL_REPORT } from '../shared/ipc-channels'
import {
  AUTH_RETRY, SETTINGS_LAUNCH_GPU, WORKSPACE_CONFIG_DISMISS_CORRUPT, KEY_HEALTH_STATUS, INSTALLED_FONTS,
  CODING_CUSTOM_MODELS_LIST_REMOTE, AUTH_OAUTH_CANCEL, KEY_CHECK_CANCEL,
  SERVE_JOINED_SERVER, SERVED_SETTINGS_GET, SERVED_SETTINGS_SET, SERVED_SETTINGS_OVERRIDE, SERVED_SETTINGS_FILE_READ, SERVED_SETTINGS_FILE_WRITE, SERVED_SETTINGS_CHANGED, SAVED_LAYOUTS_CHANGED, SERVED_IDENTITY_GET, SERVED_IDENTITY_SET, SERVED_LISTS_GET, SERVED_TRUST_GET, SERVED_TRUST_SET, PROJECT_TRUST_CHANGED, SERVED_BROWSER_CALL, SERVED_BROWSER_EVENT, SERVED_BROWSER_HOSTED, PROJECT_CHATS_CHANGED, SERVE_SIGN_IN_STATE, SERVE_SIGN_IN, SERVE_SIGN_IN_AGAIN, SERVE_USE_KEY_THERE,
  SERVE_SAVE_KEY_THERE,
} from '../shared/ipc-channels'
import { SKILLS_CONFIG_CHANGED } from '../shared/ipc-channels'
import { WORKSPACE_DIAGNOSTICS, WORKSPACE_ABOUT_GET, WORKSPACE_ABOUT_SET, WORKSPACE_ABOUT_OPEN, WORKSPACE_ABOUT_CHANGED } from '../shared/ipc-channels'
import { WORKSPACE_CONFIG_GET, WORKSPACE_CONFIG_CHANGE, WORKSPACE_CONFIG_CHANGED } from '../shared/ipc-channels'
import { SKILLS_SCOPE_READ, SKILLS_SCOPE_CHECK, SKILLS_SCOPE_CHANGE, SKILLS_SCOPE_CATALOG, SKILLS_SCOPE_FILE } from '../shared/ipc-channels'
import { VOICE_HALT, VOICE_LOG_TURN, VOICE_ESCAPE, VOICE_SEND, VOICE_GUEST_TARGET } from '../shared/ipc-channels'
import { CATE_PANEL_CLOSE_VALIDATE } from '../shared/ipc-channels'
import { SERVER_SLEEP_OFFER_ANSWER, SERVER_SLEEP_OFFER_PENDING, SERVER_SLEEP_OFFER_SHOW, SERVER_SLEEP_SETTING_GET, SERVER_SLEEP_SETTING_TURN_OFF, SERVER_SLEEP_SETTING_TURN_ON } from '../shared/ipc-channels'
import { VOICE_START, VOICE_AUDIO, VOICE_PCM, VOICE_FINALIZE, VOICE_CANCEL, VOICE_RETRY, VOICE_RELEASE,
  VOICE_DIAGNOSTICS, VOICE_DIAGNOSTICS_CHANGED, VOICE_KEY_STATUS, VOICE_KEY_SET, VOICE_KEY_CLEAR, VOICE_KEY_STATUS_CHANGED,
  VOICE_MIC_ACCESS, VOICE_REQUEST_MIC_ACCESS, VOICE_OPEN_MIC_SETTINGS, VOICE_SPEECH_MODELS_REFRESH, VOICE_SPEECH_MODEL_CHECK, VOICE_WORDS } from '../shared/ipc-channels'
import { FILE_DOWNLOAD, FILE_DOWNLOAD_CANCEL, FILE_DOWNLOAD_STATE } from '../shared/ipc-channels'
import { MAP_STATE, MAP_OP, MAP_OPEN, MAP_OPENED, MAP_READ_MARKS, MAP_MARK_READ, MAP_DISMISS_HANDOFF, ARTIFACT_VIEW, ARTIFACT_SET_SIZE, ARTIFACT_CHANGED, ARTIFACT_OPENED, ARTIFACT_COPY_TEXT, ARTIFACT_LIST, ARTIFACT_RENAME, ARTIFACT_RELOCATE, ARTIFACT_PICK_FOLDER, ARTIFACT_DELETE, ARTIFACT_EXPORT_HTML, ARTIFACT_SET_CREATOR_CHAT, ARTIFACT_SEND_CHANGES, ARTIFACT_UNSENT_STATE, ARTIFACT_UNSENT_QUIT, ARTIFACT_UNSENT_QUIT_DONE, ARTIFACT_UNSENT_SETTLE_OTHERS, ARTIFACT_UNSENT_SETTLE, ARTIFACT_UNSENT_SETTLE_DONE, ARTIFACT_SEND_KEY } from '../shared/ipc-channels'
import { UI_BREAKPOINT, BOARD_READ_MARKS, BOARD_MARK_READ, BOARD_STATE, BOARD_OP, BOARD_DETAIL, BOARD_OPEN, BOARD_OPENED } from '../shared/ipc-channels'
import { externalTools } from './externalTools'
import { contextBridge, ipcRenderer, webUtils, webFrame } from 'electron'
import { unwrapFileRead, type FileReadResult } from '../shared/fileReadResult'

// Phase 0 perf marker — capture preload entry as early as possible.
try { performance.mark('preload-start') } catch { /* noop */ }

import {
  TERMINAL_CREATE,
  TERMINAL_WRITE,
  TERMINAL_RESIZE,
  TERMINAL_KILL,
  TERMINAL_DATA,
  TERMINAL_EXIT,
  TERMINAL_GET_CWD,
  TERMINAL_ATTACH,
  TERMINAL_PLACED,
  TERMINAL_LOG_READ,
  TERMINAL_SCROLLBACK_SAVE,
  TERMINAL_SET_VISIBILITY,
  TERMINAL_CLIPBOARD_WRITE,
  TERMINAL_CLIPBOARD_READ,
  WEBGL_REQUEST_GRANT,
  WEBGL_RELEASE_GRANT,
  FS_READ_FILE,
  FS_READ_BINARY,
  FS_WRITE_FILE,
  FS_READ_DIR,
  FS_ITEM_MODIFIED_TIMES,
  FS_WATCH_START,
  FS_WATCH_STOP,
  FS_WATCH_EVENT,
  FS_STAT,
  FS_PROBE,
  FS_HOME_DIRECTORY,
  FS_ALLOW_CLICKED_FILE,
  GIT_IS_REPO,
  GIT_FIND_REPOS,
  GIT_INIT,
  GIT_LS_FILES,
  GIT_BRANCH_UPDATE,
  GIT_MONITOR_START,
  GIT_MONITOR_STOP,
  GIT_STATUS,
  GIT_DIFF,
  GIT_STAGE,
  GIT_UNSTAGE,
  GIT_COMMIT,
  GIT_WORKTREE_LIST,
  GIT_WORKTREE_ADD,
  GIT_WORKTREE_REMOVE,
  GIT_WORKTREE_PRUNE,
  GIT_WORKTREE_STATUS,
  GIT_WORKTREE_REVIEW,
  GIT_WORKTREE_MERGE_TO,
  GIT_WORKTREE_ADD_FROM_PR,
  GIT_WORKTREE_UPDATE_FROM,
  GIT_CREATE_PR,
  GIT_PR_STATUS,
  GIT_PR_LIST,
  GIT_PUSH,
  GIT_PULL,
  GIT_FETCH,
  GIT_LOG,
  GIT_BRANCH_LIST,
  GIT_BRANCH_CREATE,
  GIT_BRANCH_DELETE,
  GIT_CHECKOUT,
  GIT_DIFF_STAGED,
  GIT_STASH,
  GIT_STASH_POP,
  GIT_DISCARD_FILE,
  SHELL_ACTIVITY_UPDATE,
  SHELL_PORTS_UPDATE,
  SHELL_AGENT_SESSION_UPDATE,
  SHELL_CWD_UPDATE,
  SHELL_AGENT_SCREEN_STATE,
  SHELL_AGENT_HOOK_EVENT,
  CODING_AGENT_RUN_CHANGED,
  CODING_AGENT_WORKTREE_REMOVED,
  CODING_AGENT_CALL,
  CODING_AGENT_JOINED_RUNS,
  CODING_AGENT_JOINED_WORKTREES,
  MENU_SHORTCUTS_SHOWN,
  CODING_AGENT_SERVED_WORKTREES,
  AGENT_HOOKS_INSPECT,
  SETTINGS_GET,
  SETTINGS_SET,
  SETTINGS_GET_ALL,
  SETTINGS_RESET,
  SETTINGS_OPEN_IN_EDITOR,
  SETTINGS_RELOADED,
  ACTORS_LIST,
  ACTOR_SELF_ID,
  ACTOR_CONFIRM_PANEL_CLOSE,
  ACTOR_CLAIM_PANEL,
  ACTOR_FORCE_RELEASE_PANEL,
  ACTOR_TERMINATE,
  E2E_ACTOR_ACTIVITY_SET,
  E2E_ACTOR_CAPABILITY_GRANT,
  E2E_ACTOR_CAPABILITY_REVOKE,
  E2E_ACTOR_TARGET_SET,
  E2E_ACTOR_CONFIRM_RESPONSE_SET,
  ACTOR_RENAME_SELF,
  ACTOR_RENAME,
  ACTOR_SET_COLOR,
  PANEL_HUMAN_WRITE,
  PANEL_ATTRIBUTION_GET,
  UI_STATE_GET_ALL,
  UI_STATE_SET,
  UI_STATE_CHANGED,
  PDF_PAGES_BOUNDS,
  PDF_PAGES_CLOSED,
  PDF_PAGES_ZOOM,
  PDF_PAGES_RESTORABLE,
  SESSION_FLUSH_SAVE,
  SESSION_FLUSH_SAVE_DONE,
  PROJECT_STATE_SAVE,
  PROJECT_STATE_LOAD,
  AGENT_STARTING_POINTS_GET, AGENT_STARTING_POINT_QUOTE,
  PROJECT_CHAT_ARCHIVE,
  PROJECT_CHAT_READS,
  PROJECT_TIMELINE_CHANGED, PROJECT_TIMELINE_LOAD,
  PROJECT_CHATS_LOAD,
  ATTACHED_CHAT,
  ATTACHED_CHAT_CLOSE,
  PROJECT_CHATS_SAVE,
  PROJECT_CHATS_WATCHED_GET,
  PROJECT_CHATS_WATCHED_SET,
  WORKSPACE_UPGRADED,
  WORKSPACE_EXTERNAL_EDIT,
  WORKSPACE_EXTERNAL_EDIT_DISMISS,
  LIVE_LAYOUT_APPLY,
  LIVE_LAYOUT_SNAPSHOT,
  LIVE_LAYOUT_CHANGED,
  CONTROL_GET,
  CONTROL_TAKE,
  CONTROL_CHANGED,
  CONTROL_UNSAVED_REPORT,
  CONTROL_UNSAVED_ELSEWHERE,
  CONTROL_NUDGE,
  BOOT_SNAPSHOT_WRITE,
  APP_OPEN_PATH,
  MENU_KEEP_RUNNING_SETUP,
  MENU_KEEP_RUNNING_SETUP_WANTED,
  MENU_OPEN_SETTINGS,
  MENU_TRIGGER_ACTION,
  MENU_LOAD_LAYOUT,
  BROWSER_SHORTCUT,
  BROWSER_VIEW_CREATE,
  BROWSER_VIEW_COMMAND,
  BROWSER_VIEW_BOUNDS,
  BROWSER_VIEW_DESTROY,
  BROWSER_VIEW_EVENT,
  MENU_SHOW_CONTEXT,
  MENU_GET_BAR_ITEMS,
  MENU_POPUP_BAR_ITEM,
  DIALOG_OPEN_FOLDER,
  DIALOG_CHOOSE_SOURCE_FILE,
  DIALOG_OPEN_IMAGE,
  MEDIA_TRANSCRIPT_SEARCH,
  DIALOG_OPEN_TRANSCRIPT,
  MEDIA_SAVE_FRAME,
  MEDIA_SHOW_AT,
  MEDIA_TRANSCRIPT_CHOICE_SET,
  MEDIA_TRANSCRIPT_CHOICES_GET,
  MEDIA_TRANSCRIPT_CHOICE_CHANGED,
  CANVAS_READ_BACKGROUND_IMAGE,
  DIALOG_SAVE_FILE,
  DIALOG_CONFIRM_UNSAVED,
  DIALOG_CONFIRM_CLOSE_TERMINAL,
  DIALOG_CONFIRM_CLOSE_CANVAS,
  DIALOG_CONFIRM_RELOAD_WORKSPACE,
  DIALOG_CONFIRM_DISCARD_JOB,
  DIALOG_CONFIRM_SWITCH_AGENT_WORKTREE,
  DIALOG_CONFIRM_IMPORT,
  DIALOG_TERMINAL_LINK_OPEN,
  PROJECT_TRUST_GET,
  PROJECT_TRUST_SET,
  SIDEBAR_SESSION_GET,
  SIDEBAR_SESSION_SET,
  SESSION_FOLDERLESS_KEEP,
  SESSION_FOLDERLESS_TAKE,
  NAV_SIDEBAR_GET,
  NAV_SIDEBAR_SET,
  NAV_SIDEBAR_CHANGED,
  NAVIGATOR_HOST_GET,
  NAVIGATOR_VIEW_READY,
  NAVIGATOR_STATUS_GET,
  NAVIGATOR_SELECT_WORKSPACE,
  NAVIGATOR_SET_POPPED_OUT,
  NAVIGATOR_SET_FOLLOW,
  NAVIGATOR_HOST,
  NAVIGATOR_STATUS,
  WORKSPACE_REOPEN_INFO,
  WORKSPACE_SNAPSHOTS_SAVE,
  WORKSPACE_SESSIONS_DROP,
  LAYOUT_SAVE,
  LAYOUT_LIST,
  LAYOUT_LOAD,
  LAYOUT_DELETE,
  BROWSER_HISTORY_RECORD,
  BROWSER_HISTORY_GET,
  BROWSER_HISTORY_QUERY,
  BROWSER_HISTORY_REMOVE,
  BROWSER_HISTORY_CLEAR,
  BROWSER_HISTORY_CHANGED,
  BROWSER_BOOKMARKS_GET,
  BROWSER_BOOKMARKS_ADD,
  BROWSER_BOOKMARKS_REMOVE,
  BROWSER_BOOKMARKS_CHANGED,
  BROWSER_CLEAR_DATA,
  BROWSER_CLEAR_RESEARCH_DATA,
  BROWSER_RESEARCH_GRANTS,
  BROWSER_CLEAR_RESEARCH_SITE,
  SEARCH_KEY_SET,
  SEARCH_KEY_CLEAR,
  SEARCH_KEY_STATUS,
  FS_DELETE,
  FS_RENAME,
  FS_MKDIR,
  FS_COPY,
  FS_IMPORT_ENTRIES,
  FS_SEARCH,
  SEARCH_START,
  SEARCH_CANCEL,
  SEARCH_RESULT,
  SEARCH_DONE,
  SHELL_SHOW_IN_FOLDER,
  SHELL_OPEN_PATH,
  NOTIFY_OS,
  NOTIFY_ACTION,
  WINDOW_SET_TITLE,
  WINDOW_SWITCHER_VIEW,
  WINDOW_SWITCHER_CHOICE,
  WINDOW_SWITCHER_OPEN,
  MENU_TERMINAL_FOCUS,
  WINDOW_SWITCHER_RECORDING,
  WINDOW_MINIMIZE,
  WINDOW_TOGGLE_MAXIMIZE,
  WINDOW_TOGGLE_FULLSCREEN,
  WINDOW_FORCE_RELOAD,
  WINDOW_CLOSE,
  WINDOW_IS_MAXIMIZED,
  WINDOW_CURSOR_POSITION,
  WINDOW_MOVE_ZOOM_POINTER,
  WINDOW_MAXIMIZE_STATE,
  PANEL_RECEIVE,
  PANEL_TRANSFER_ACK,
  WINDOW_CLOSE_FOR_WORKSPACE,
  RUN_ACTION_IN_MAIN,
  FILE_REVEAL_IN_MAIN,
  FILE_REVEAL_FROM_DOCK,
  WORKSPACE_SEARCH_PIN_TO_MAIN,
  WORKSPACE_SEARCH_PIN_FROM_DOCK,
  CONTEXT_CAPTURED,
  CONTEXT_CAPTURE_BROADCAST,
  CONTEXT_ACTION,
  CONTEXT_READOUT_CLOSE,
  CONTEXT_READOUT_STATE,
  CONTEXT_WINDOW_ID,
  CONTEXT_GUEST_FOCUS,
  CONTEXT_READOUT_PIN_TO_MAIN,
  CONTEXT_READOUT_PIN_FROM_DOCK,
  CONTEXT_COPY,
  CONTEXT_READ_GUEST,
  CONTEXT_COPY_WITH_IMAGE,
  CANVAS_CLAIM_KEYBOARD,
  CANVAS_SWITCHER_STATE,
  CANVAS_SWITCHER_KEY,
  DRAG_DETACH,
  WINDOW_FULLSCREEN_STATE,
  DRAG_END,
  DOCK_WINDOW_INIT,
  DOCK_WINDOW_SYNC_STATE,
  DOCK_WINDOW_RESTORE,
  DOCK_WINDOW_FLUSH_SYNC,
  DOCK_WINDOW_FLUSH_SYNC_DONE,
  DOCK_WINDOWS_LIST,
  WINDOW_PANELS_CHANGED,
  FOCUS_WINDOW_PANEL,
  REVEAL_PANEL_IN_WINDOW,
  CLOSE_WINDOW_PANEL,
  CLOSE_PANEL_IN_WINDOW,
  RELOAD_WINDOW_PANEL,
  RELOAD_PANEL_IN_WINDOW,
  WINDOW_LOADING_REPORT,
  WINDOW_LOADING_OTHERS,
  CODING_SESSION_VERSION,
  WINDOW_PANELS_REPORT,
  WINDOW_SESSION_RESTORED,
  CROSS_WINDOW_DRAG_START,
  CROSS_WINDOW_DRAG_UPDATE,
  CROSS_WINDOW_DRAG_DROP,
  CROSS_WINDOW_PANEL_TRANSFER_ABORT,
  CROSS_WINDOW_DRAG_CANCEL,
  CROSS_WINDOW_DRAG_RESOLVE,
  WORKSPACE_CREATE,
  WORKSPACE_UPDATE,
  WORKSPACE_VIEW_EVENT, WORKSPACE_VIEW, WORKSPACE_VIEW_CLOSE, WORKSPACE_VIEW_ANSWER,
  WORKSPACE_REMOVE,
  WORKSPACE_CHANGED,
  WORKSPACE_WINDOW_SESSION,
  WORKSPACE_START_FOLDER,
  WINDOW_WORKSPACES_STATE,
  CHOOSER_DATA,
  CHOOSER_REFRESH_SERVERS,
  CHOOSER_SERVER_LIST,
  CHOOSER_REMOVE_ENTRY,
  CHOOSER_LAUNCH_SHOWING,
  WORKSPACES_OPEN,
  CHOOSER_LOCAL_FOLDER,
  CHOOSER_MAKE_LOCAL_WORKSPACE,
  CHOOSER_SERVER_FOLDERS,
  WORKSPACE_LIST,
  WORKSPACE_ACTIVATE,
  WORKSPACE_SELECT,
  WORKSPACE_SEARCH,
  WORKSPACE_SEARCH_STATUS,
  WORKSPACE_SEARCH_INDEXING,
  RUNTIME_CONNECT,
  RUNTIME_ENSURE,
  RUNTIME_LIST,
  RUNTIME_WSL_DISTROS,
  RUNTIME_SSH_HOSTS,
  RUNTIME_INSTALL,
  RUNTIME_STATUS,
  RUNTIME_LOCAL_STATUS,
  RUNTIME_RETRY_LOCAL,
  RUNTIME_STATUS_SNAPSHOT,
  RUNTIME_REMOVE_FROM_SERVER,
  RUNTIME_UPDATE_SERVER,
  RUNTIME_SERVER_ACTIVITY,
  RUNTIME_CHECK_ADDRESS,
  RUNTIME_OPEN_LOCAL_NETWORK_SETTINGS,
  RUNTIME_UPDATE_JOINED_SERVER,
  RUNTIME_E2E_FAULT,
  RUNTIME_PICK_SSH_KEY,
  SERVER_SIGN_IN_START,
  SERVER_SIGN_IN_ANSWER,
  SERVER_SIGN_IN_STATE,
  SERVER_FORGET,
  SERVER_WORKSPACES_CLOSE,
  SERVER_REMOTE_LOGIN,
  SERVER_REMOTE_LOGIN_OPEN,
  SERVER_COMPUTERS_LIST,
  SERVER_COMPUTERS_REMOVE,
  WEBVIEW_SCREENSHOT,
  BROWSER_CONTROL,
  BROWSER_SET_PROXY,
  BROWSER_CREDENTIAL_PROFILES,
  BROWSER_CREDENTIAL_LIST,
  BROWSER_CREDENTIAL_IMPORT,
  BROWSER_CREDENTIAL_IMPORT_FILE,
  BROWSER_CREDENTIAL_REMOVE,
  BROWSER_CREDENTIAL_SUGGESTIONS,
  BROWSER_CREDENTIAL_FILL,
  BROWSER_CREDENTIAL_CLEAR,
  NATIVE_FILE_DRAG,
  UPDATE_STATUS,
  UPDATE_QUIT_AND_INSTALL,
  UPDATE_GET_STATUS,
  ANALYTICS_FEEDBACK_PROMPT,
  ANALYTICS_FEEDBACK_SUBMIT,
  ANALYTICS_FEEDBACK_DISMISS,
  ANALYTICS_FEEDBACK_GET_PENDING,
  ANALYTICS_LINK_CLICK,
  ANALYTICS_TRACK_USAGE,
  TELEMETRY_ACKNOWLEDGE_NOTICE,
  OPEN_EXTERNAL_URL,
  CODING_CREATE,
  CODING_PROMPT,
  CODING_STOP,
  CODING_DISPOSE,
  CODING_SET_HOST_PANEL,
  CODING_SET_MODEL,
  CODING_GET_COMMANDS,
  CODING_EVENT,
  AGENT_FILES_CHANGED,
  CODING_STEER,
  CODING_SET_THINKING_LEVEL,
  CODING_COMPACT,
  CODING_SET_AUTO_COMPACTION,
  CODING_ABORT_RETRY,
  CODING_GET_SESSION_STATS,
  CODING_GET_STATE,
  CODING_FORK,
  CODING_TRUNCATE_HISTORY,
  CODING_GET_FORK_MESSAGES,
  CODING_LIST_MODELS,
  CODING_UI_RESPONSE,
  CODING_VOICE_EVENT,
  CODING_LIST_SESSIONS,
  CODING_LOAD_SESSION_MESSAGES,
  CODING_DELETE_SESSION,
  CODING_CUSTOM_MODELS_GET,
  CODING_CUSTOM_MODELS_SAVE,
  CODING_CUSTOM_MODELS_DELETE,
  SKILLS_GET_INDEX,
  SKILLS_REFRESH,
  SKILLS_GET_PREVIEW,
  SKILLS_REINSTALL_CATE_CLI,
  SKILLS_LIST_SOURCES,
  SKILLS_ADD_SOURCE,
  SKILLS_REMOVE_SOURCE,
  SKILLS_GET_TOKEN,
  SKILLS_SET_TOKEN,
  AUTH_LIST_PROVIDERS,
  AUTH_STATUS,
  AUTH_VERIFY,
  AUTH_OAUTH_START,
  AUTH_OAUTH_PROMPT_REPLY,
  AUTH_OAUTH_EVENT,
  AUTH_CHANGED,
  AUTH_SAVE_API_KEY,
  AUTH_DELETE,
  PERF_GET,
  PERF_CPU_SAMPLE,
  EXTENSION_LIST,
  EXTENSION_PROXY_URL,
  EXTENSION_LOAD_PROGRESS,
  EXTENSION_PANEL_CLOSED,
  EXTENSION_SERVER_RESTART,
  EXTENSIONS_CHANGED,
  EXTENSION_INSTALLED,
  EXTENSION_TRANSFER,
  EXTENSION_REMOVE,
  EXTENSION_EDIT,
  EXTENSION_APPROVALS,
  EXTENSION_APPROVAL_ANSWER,
  EXTENSION_ITEM,
  EXTENSION_ITEMS,
  EXTENSION_ITEM_ACTION,
  EXTENSION_ITEMS_CHANGED,
  EXTENSION_SERVED_VIEWS,
  EXTENSION_SERVED_VIEWS_CHANGED,
  EXTENSION_SOURCE_FIX, EXTENSION_SOURCE_UNDO,
  EXTENSION_PANEL_LOG,
  EXTENSION_PANEL_RELOAD, EXTENSION_PANEL_RELOAD_REPLY,
  EXTENSION_OPEN_REQUEST,
  EXTENSION_FRAME_TARGET,
  EXTENSION_OPEN_REPLY,
  EXTENSION_UPGRADE_FAILURES,
  EXTENSION_UPGRADE_NOTICE_SHOWN,
  EXTENSION_UPGRADE_FAILED,
  CATE_HOST_FORWARD,
  CATE_HOST_FORWARD_REPLY,
  APPLY_PANEL_ACTION,
} from '../shared/ipc-channels'
import type { WindowLoading } from '../shared/windowLoading'
import type { AppSettings, SearchResultBatch, SearchDoneEvent, WorktreeMeta } from '../shared/types'
import type { CodingAgentRun, CodingAgentRunStatus } from '../shared/codingAgentRuns'
import type { ElectronAPI, UpdateStatus } from '../shared/electron-api'

// Cache native-fullscreen state so renderer drag handlers can synchronously
// check it without an IPC round-trip on every mousemove. Main BROADCASTS
// `WINDOW_FULLSCREEN_STATE` whenever any window enters/leaves fullscreen
// (push updates) AND also supports `sendSync` with the same channel as a
// definitive pull — used once per drag start to avoid stale state.
let cachedFullscreen = false
// Report the actual xterm input, including terminals in split panes and tabs.
if (process.platform === 'linux' || process.platform === 'darwin') {
  for (const type of ['focusin', 'focusout']) {
    document.addEventListener(type, event => {
      if (event.target instanceof Element && event.target.classList.contains('xterm-helper-textarea')) {
        ipcRenderer.send(MENU_TERMINAL_FOCUS, type === 'focusin')
      }
    }, true)
  }
}

ipcRenderer.on(WINDOW_FULLSCREEN_STATE, (_event, value: boolean) => {
  cachedFullscreen = Boolean(value)
})
function fullscreenLiveCheck(): boolean {
  try {
    const v = ipcRenderer.sendSync(WINDOW_FULLSCREEN_STATE)
    cachedFullscreen = Boolean(v)
    return cachedFullscreen
  } catch {
    return cachedFullscreen
  }
}

// This window's own maximize state, pushed by main on maximize/unmaximize. Cached
// so the custom window controls can render synchronously on first paint, with a
// `sendSync` pull as the authoritative fallback (mirrors the fullscreen pattern).
let cachedMaximized = false
ipcRenderer.on(WINDOW_MAXIMIZE_STATE, (_event, value: boolean) => {
  cachedMaximized = Boolean(value)
})
function maximizedLiveCheck(): boolean {
  try {
    const v = ipcRenderer.sendSync(WINDOW_IS_MAXIMIZED)
    cachedMaximized = Boolean(v)
    return cachedMaximized
  } catch {
    return cachedMaximized
  }
}

// Shared factory for the many `onXyz(callback)` subscription methods below.
// Registers an ipcRenderer listener that strips the IPC event and forwards the
// remaining args verbatim to `callback`, and returns an unsubscribe closure.
function createIpcListener<Args extends unknown[]>(
  channel: string,
  callback: (...args: Args) => void,
): () => void {
  const listener = (_event: Electron.IpcRendererEvent, ...args: Args): void => {
    callback(...args)
  }
  ipcRenderer.on(channel, listener)
  return () => {
    ipcRenderer.removeListener(channel, listener)
  }
}

// Shared factory for the many pure pass-through invoke methods below. Builds a
// forwarder that calls `ipcRenderer.invoke(channel, ...args)` and returns the
// promise verbatim. The type parameter pins each entry to its `ElectronAPI`
// method signature, so the `invokeForwarders` table (spread into the exposed
// object) is enforced by `satisfies ElectronAPI` at typecheck. Only fully pure
// forwarders live in the table — methods that transform args before invoking
// (saveFileDialog, promptTerminalLinkOpen, popupAppMenu) stay hand-written.
// The BrowserWindow id of this renderer, fetched once (sendSync) on first use.
let cachedWindowId: number | null = null

function makeInvoker<K extends keyof ElectronAPI>(channel: string): ElectronAPI[K] {
  return ((...args: unknown[]) => ipcRenderer.invoke(channel, ...args)) as ElectronAPI[K]
}

const invokeForwarders = {
  voiceHalt: makeInvoker<'voiceHalt'>(VOICE_HALT),
  voiceLogTurn: makeInvoker<'voiceLogTurn'>(VOICE_LOG_TURN),
  onVoiceEscape: (callback: () => void) => createIpcListener(VOICE_ESCAPE, callback),
  onVoiceSend: (callback: () => void) => createIpcListener(VOICE_SEND, callback),
  voiceGuestTarget: makeInvoker<'voiceGuestTarget'>(VOICE_GUEST_TARGET),
  voiceStart: makeInvoker<'voiceStart'>(VOICE_START),
  voiceAudio: makeInvoker<'voiceAudio'>(VOICE_AUDIO),
  voicePcm: makeInvoker<'voicePcm'>(VOICE_PCM),
  voiceFinalize: makeInvoker<'voiceFinalize'>(VOICE_FINALIZE),
  voiceCancel: makeInvoker<'voiceCancel'>(VOICE_CANCEL),
  voiceRetry: makeInvoker<'voiceRetry'>(VOICE_RETRY),
  voiceRelease: makeInvoker<'voiceRelease'>(VOICE_RELEASE),
  voiceDiagnostics: makeInvoker<'voiceDiagnostics'>(VOICE_DIAGNOSTICS),
  onVoiceDiagnosticsChanged: (callback) => createIpcListener(VOICE_DIAGNOSTICS_CHANGED, callback),
  voiceKeyStatus: makeInvoker<'voiceKeyStatus'>(VOICE_KEY_STATUS),
  voiceSpeechModelsRefresh: makeInvoker<'voiceSpeechModelsRefresh'>(VOICE_SPEECH_MODELS_REFRESH),
  voiceSpeechModelCheck: makeInvoker<'voiceSpeechModelCheck'>(VOICE_SPEECH_MODEL_CHECK),
  voiceKeySet: makeInvoker<'voiceKeySet'>(VOICE_KEY_SET),
  voiceKeyClear: makeInvoker<'voiceKeyClear'>(VOICE_KEY_CLEAR),
  voiceMicAccess: makeInvoker<'voiceMicAccess'>(VOICE_MIC_ACCESS),
  voiceRequestMicAccess: makeInvoker<'voiceRequestMicAccess'>(VOICE_REQUEST_MIC_ACCESS),
  voiceOpenMicSettings: makeInvoker<'voiceOpenMicSettings'>(VOICE_OPEN_MIC_SETTINGS),
  perfGetSnapshot: makeInvoker<'perfGetSnapshot'>(PERF_GET),
  perfSampleCpu: makeInvoker<'perfSampleCpu'>(PERF_CPU_SAMPLE),

  // Terminal
  terminalCreate: makeInvoker<'terminalCreate'>(TERMINAL_CREATE),
  terminalWrite: makeInvoker<'terminalWrite'>(TERMINAL_WRITE),
  terminalResize: makeInvoker<'terminalResize'>(TERMINAL_RESIZE),
  terminalKill: makeInvoker<'terminalKill'>(TERMINAL_KILL),
  terminalGetCwd: makeInvoker<'terminalGetCwd'>(TERMINAL_GET_CWD),
  terminalAttach: makeInvoker<'terminalAttach'>(TERMINAL_ATTACH),
  terminalLogRead: makeInvoker<'terminalLogRead'>(TERMINAL_LOG_READ),
  terminalScrollbackSave: makeInvoker<'terminalScrollbackSave'>(TERMINAL_SCROLLBACK_SAVE),
  terminalSetVisibility: makeInvoker<'terminalSetVisibility'>(TERMINAL_SET_VISIBILITY),
  terminalClipboardWrite: makeInvoker<'terminalClipboardWrite'>(TERMINAL_CLIPBOARD_WRITE),
  terminalClipboardRead: makeInvoker<'terminalClipboardRead'>(TERMINAL_CLIPBOARD_READ),
  webglRequestGrant: makeInvoker<'webglRequestGrant'>(WEBGL_REQUEST_GRANT),
  webglReleaseGrant: makeInvoker<'webglReleaseGrant'>(WEBGL_RELEASE_GRANT),

  // Filesystem
  fsReadFile: async (filePath, workspaceId, editorRead) => unwrapFileRead(await ipcRenderer.invoke(FS_READ_FILE, filePath, workspaceId, editorRead) as FileReadResult),
  fsReadBinary: makeInvoker<'fsReadBinary'>(FS_READ_BINARY),
  fsReadBinaryUpTo: makeInvoker<'fsReadBinaryUpTo'>(FS_READ_BINARY),
  fsWriteFile: makeInvoker<'fsWriteFile'>(FS_WRITE_FILE),
  fsReadDir: makeInvoker<'fsReadDir'>(FS_READ_DIR),
  fsItemModifiedTimes: makeInvoker<'fsItemModifiedTimes'>(FS_ITEM_MODIFIED_TIMES),
  fsSearch: makeInvoker<'fsSearch'>(FS_SEARCH),
  fsWatchStart: makeInvoker<'fsWatchStart'>(FS_WATCH_START),
  fsWatchStop: makeInvoker<'fsWatchStop'>(FS_WATCH_STOP),
  fsStat: makeInvoker<'fsStat'>(FS_STAT),
  fsProbe: makeInvoker<'fsProbe'>(FS_PROBE),
  fsHomeDirectory: makeInvoker<'fsHomeDirectory'>(FS_HOME_DIRECTORY),
  // Whether this is the user's own click is read here, where a page script
  // cannot fake it; without one, main allows only a file an extension panel's
  // click just asked the window to open.
  fsAllowClickedFile: (locator: string, workspaceId: string) =>
    ipcRenderer.invoke(FS_ALLOW_CLICKED_FILE, locator, workspaceId, navigator.userActivation?.isActive === true),
  fsDelete: makeInvoker<'fsDelete'>(FS_DELETE),
  fsRename: makeInvoker<'fsRename'>(FS_RENAME),
  fsMkdir: makeInvoker<'fsMkdir'>(FS_MKDIR),
  fsCopy: makeInvoker<'fsCopy'>(FS_COPY),
  fsImportEntries: makeInvoker<'fsImportEntries'>(FS_IMPORT_ENTRIES),

  // Content search
  searchStart: makeInvoker<'searchStart'>(SEARCH_START),
  searchCancel: makeInvoker<'searchCancel'>(SEARCH_CANCEL),

  // Git
  gitIsRepo: makeInvoker<'gitIsRepo'>(GIT_IS_REPO),
  gitFindRepos: makeInvoker<'gitFindRepos'>(GIT_FIND_REPOS),
  gitInit: makeInvoker<'gitInit'>(GIT_INIT),
  gitLsFiles: makeInvoker<'gitLsFiles'>(GIT_LS_FILES),
  gitStatus: makeInvoker<'gitStatus'>(GIT_STATUS),
  gitDiff: makeInvoker<'gitDiff'>(GIT_DIFF),
  gitStage: makeInvoker<'gitStage'>(GIT_STAGE),
  gitUnstage: makeInvoker<'gitUnstage'>(GIT_UNSTAGE),
  gitCommit: makeInvoker<'gitCommit'>(GIT_COMMIT),
  gitWorktreeList: makeInvoker<'gitWorktreeList'>(GIT_WORKTREE_LIST),
  gitWorktreeAdd: makeInvoker<'gitWorktreeAdd'>(GIT_WORKTREE_ADD),
  gitWorktreeRemove: makeInvoker<'gitWorktreeRemove'>(GIT_WORKTREE_REMOVE),
  gitWorktreePrune: makeInvoker<'gitWorktreePrune'>(GIT_WORKTREE_PRUNE),
  gitWorktreeStatus: makeInvoker<'gitWorktreeStatus'>(GIT_WORKTREE_STATUS),
  gitWorktreeReview: makeInvoker<'gitWorktreeReview'>(GIT_WORKTREE_REVIEW),
  gitWorktreeMergeTo: makeInvoker<'gitWorktreeMergeTo'>(GIT_WORKTREE_MERGE_TO),
  gitWorktreeUpdateFrom: makeInvoker<'gitWorktreeUpdateFrom'>(GIT_WORKTREE_UPDATE_FROM),
  gitWorktreeAddFromPr: makeInvoker<'gitWorktreeAddFromPr'>(GIT_WORKTREE_ADD_FROM_PR),
  gitPrList: makeInvoker<'gitPrList'>(GIT_PR_LIST),
  gitCreatePR: makeInvoker<'gitCreatePR'>(GIT_CREATE_PR),
  gitPrStatus: makeInvoker<'gitPrStatus'>(GIT_PR_STATUS),
  gitPush: makeInvoker<'gitPush'>(GIT_PUSH),
  gitPull: makeInvoker<'gitPull'>(GIT_PULL),
  gitFetch: makeInvoker<'gitFetch'>(GIT_FETCH),
  gitLog: makeInvoker<'gitLog'>(GIT_LOG),
  gitBranchList: makeInvoker<'gitBranchList'>(GIT_BRANCH_LIST),
  gitBranchCreate: makeInvoker<'gitBranchCreate'>(GIT_BRANCH_CREATE),
  gitBranchDelete: makeInvoker<'gitBranchDelete'>(GIT_BRANCH_DELETE),
  gitCheckout: makeInvoker<'gitCheckout'>(GIT_CHECKOUT),
  gitDiffStaged: makeInvoker<'gitDiffStaged'>(GIT_DIFF_STAGED),
  gitStash: makeInvoker<'gitStash'>(GIT_STASH),
  gitStashPop: makeInvoker<'gitStashPop'>(GIT_STASH_POP),
  gitDiscardFile: makeInvoker<'gitDiscardFile'>(GIT_DISCARD_FILE),

  // Shell / Process Monitor

  // Settings
  agentHooksInspect: makeInvoker<'agentHooksInspect'>(AGENT_HOOKS_INSPECT),
  codingAgentCall: makeInvoker<'codingAgentCall'>(CODING_AGENT_CALL),
  codingAgentJoinedRuns: makeInvoker<'codingAgentJoinedRuns'>(CODING_AGENT_JOINED_RUNS),
  codingAgentJoinedWorktrees: makeInvoker<'codingAgentJoinedWorktrees'>(CODING_AGENT_JOINED_WORKTREES),
  workspaceDiagnostics: (id: string, recheck?: boolean) => ipcRenderer.invoke(WORKSPACE_DIAGNOSTICS, id, recheck),
  workspaceAboutGet: (workspaceId: string) => ipcRenderer.invoke(WORKSPACE_ABOUT_GET, workspaceId),
  workspaceAboutSet: (workspaceId: string, text: string) => ipcRenderer.invoke(WORKSPACE_ABOUT_SET, workspaceId, text),
  workspaceAboutOpen: (workspaceId: string, file?: string) => ipcRenderer.invoke(WORKSPACE_ABOUT_OPEN, workspaceId, file),
  onWorkspaceAboutChanged(callback: (event: { workspaceId: string; value: import('../shared/workspaceConfig').WorkspaceAboutSnapshot }) => void) {
    const listener = (_event: Electron.IpcRendererEvent, value: Parameters<typeof callback>[0]) => callback(value)
    ipcRenderer.on(WORKSPACE_ABOUT_CHANGED, listener)
    return () => ipcRenderer.removeListener(WORKSPACE_ABOUT_CHANGED, listener)
  },
  onSkillsConfigChanged: (callback: () => void) => createIpcListener(SKILLS_CONFIG_CHANGED, callback),
  workspaceConfigGet: (workspaceId: string) => ipcRenderer.invoke(WORKSPACE_CONFIG_GET, { workspaceId }),
  workspaceConfigChange: (workspaceId: string, change: import('../shared/workspaceConfig').WorkspaceConfigChange) => ipcRenderer.invoke(WORKSPACE_CONFIG_CHANGE, { workspaceId, change }),
  onWorkspaceConfigChanged(callback: (event: { workspaceId: string; config: import('../shared/workspaceConfig').ResolvedWorkspaceConfig }) => void) {
    const listener = (_event: Electron.IpcRendererEvent, value: Parameters<typeof callback>[0]) => callback(value)
    ipcRenderer.on(WORKSPACE_CONFIG_CHANGED, listener)
    return () => ipcRenderer.removeListener(WORKSPACE_CONFIG_CHANGED, listener)
  },
  captureGet: makeInvoker<'captureGet'>(CAPTURE_GET),
  captureChat: (workspaceId, report) => ipcRenderer.send(CAPTURE_JOURNAL_REPORT, { kind: 'chat', workspaceId, report, at: Date.now() }),
  captureRendererError: (message: string, stack?: string) => ipcRenderer.send(CAPTURE_JOURNAL_REPORT, { kind: 'renderer-error', message, stack, at: Date.now() }),
  capturePick: makeInvoker<'capturePick'>(CAPTURE_PICK),
  captureReveal: makeInvoker<'captureReveal'>(CAPTURE_REVEAL),
  captureStatistics: makeInvoker<'captureStatistics'>(CAPTURE_STATS),
  captureClear: makeInvoker<'captureClear'>(CAPTURE_CLEAR),
  captureFlag: makeInvoker<'captureFlag'>(CAPTURE_FLAG),
  capturePanelLoad: (workspaceId, panelId, report) => ipcRenderer.send(CAPTURE_JOURNAL_REPORT, { kind: 'panel-load', workspaceId, panelId, report, at: Date.now() }),
  captureSlowFrames: frames => ipcRenderer.send(CAPTURE_JOURNAL_REPORT, { kind: 'slow-frames', frames, at: Date.now() }),
  captureWorkCounts: (counts, heapMb) => ipcRenderer.send(CAPTURE_JOURNAL_REPORT, { kind: 'work-counts', counts, heapMb, at: Date.now() }),
  captureServer: makeInvoker<'captureServer'>(CAPTURE_SERVER),
  onCaptureStatusChanged: callback => createIpcListener(CAPTURE_STATUS_CHANGED, callback),
  onCaptureServerChanged: callback => createIpcListener(CAPTURE_SERVER_CHANGED, callback),
  settingsGet: makeInvoker<'settingsGet'>(SETTINGS_GET),
  settingsSet: makeInvoker<'settingsSet'>(SETTINGS_SET),
  settingsGetAll: makeInvoker<'settingsGetAll'>(SETTINGS_GET_ALL),
  settingsReset: makeInvoker<'settingsReset'>(SETTINGS_RESET),
  actorList: makeInvoker<'actorList'>(ACTORS_LIST),
  actorSelfId: makeInvoker<'actorSelfId'>(ACTOR_SELF_ID),
  panelAttribution: makeInvoker<'panelAttribution'>(PANEL_ATTRIBUTION_GET),
  actorConfirmPanelClose: makeInvoker<'actorConfirmPanelClose'>(ACTOR_CONFIRM_PANEL_CLOSE),
  actorClaimPanel: makeInvoker<'actorClaimPanel'>(ACTOR_CLAIM_PANEL),
  actorForceReleasePanel: makeInvoker<'actorForceReleasePanel'>(ACTOR_FORCE_RELEASE_PANEL),
  actorTerminate: makeInvoker<'actorTerminate'>(ACTOR_TERMINATE),
  actorRenameSelf: makeInvoker<'actorRenameSelf'>(ACTOR_RENAME_SELF),
  actorRename: makeInvoker<'actorRename'>(ACTOR_RENAME),
  actorSetColor: makeInvoker<'actorSetColor'>(ACTOR_SET_COLOR),
  actorCapabilityGrant: makeInvoker<'actorCapabilityGrant'>(E2E_ACTOR_CAPABILITY_GRANT),
  actorCapabilityRevoke: makeInvoker<'actorCapabilityRevoke'>(E2E_ACTOR_CAPABILITY_REVOKE),
  actorActivitySet: makeInvoker<'actorActivitySet'>(E2E_ACTOR_ACTIVITY_SET),
  actorTargetSet: makeInvoker<'actorTargetSet'>(E2E_ACTOR_TARGET_SET),
  actorConfirmResponseSet: makeInvoker<'actorConfirmResponseSet'>(E2E_ACTOR_CONFIRM_RESPONSE_SET),
  panelHumanWrite(workspaceId, panelId, action) {
    ipcRenderer.send(PANEL_HUMAN_WRITE, workspaceId, panelId, action)
  },
  uiStateGetAll: makeInvoker<'uiStateGetAll'>(UI_STATE_GET_ALL),
  uiStateSet: makeInvoker<'uiStateSet'>(UI_STATE_SET),
  onUIStateChanged: (callback: Parameters<ElectronAPI['onUIStateChanged']>[0]) => createIpcListener(UI_STATE_CHANGED, callback),
  onPdfPagesBounds: (callback: Parameters<ElectronAPI['onPdfPagesBounds']>[0]) => createIpcListener(PDF_PAGES_BOUNDS, callback),
  onPdfPagesClosed: (callback: Parameters<ElectronAPI['onPdfPagesClosed']>[0]) => createIpcListener(PDF_PAGES_CLOSED, callback),
  onPdfPagesZoom: (callback: Parameters<ElectronAPI['onPdfPagesZoom']>[0]) => createIpcListener(PDF_PAGES_ZOOM, callback),
  pdfPagesRestorable: makeInvoker<'pdfPagesRestorable'>(PDF_PAGES_RESTORABLE),
  settingsOpenInEditor: makeInvoker<'settingsOpenInEditor'>(SETTINGS_OPEN_IN_EDITOR),

  // Session
  projectStateSave: makeInvoker<'projectStateSave'>(PROJECT_STATE_SAVE),
  projectStateLoad: makeInvoker<'projectStateLoad'>(PROJECT_STATE_LOAD),
  agentStartingPointsGet: makeInvoker<'agentStartingPointsGet'>(AGENT_STARTING_POINTS_GET),
  agentStartingPointQuote: makeInvoker<'agentStartingPointQuote'>(AGENT_STARTING_POINT_QUOTE),
  projectChatArchive: makeInvoker<'projectChatArchive'>(PROJECT_CHAT_ARCHIVE),
  projectChatReads: makeInvoker<'projectChatReads'>(PROJECT_CHAT_READS),
  projectTimelineLoad: makeInvoker<'projectTimelineLoad'>(PROJECT_TIMELINE_LOAD),
  onProjectTimelineChanged: (callback: (rootPath: string, chatId: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, root: string, id: string) => callback(root,id)
    ipcRenderer.on(PROJECT_TIMELINE_CHANGED, listener)
    return () => { ipcRenderer.removeListener(PROJECT_TIMELINE_CHANGED, listener) }
  },
  projectChatsLoad: makeInvoker<'projectChatsLoad'>(PROJECT_CHATS_LOAD),
  attachedChat: makeInvoker<'attachedChat'>(ATTACHED_CHAT),
  closeAttachedChats: makeInvoker<'closeAttachedChats'>(ATTACHED_CHAT_CLOSE),
  projectChatsSave: makeInvoker<'projectChatsSave'>(PROJECT_CHATS_SAVE),
  projectChatsWatchedGet: makeInvoker<'projectChatsWatchedGet'>(PROJECT_CHATS_WATCHED_GET),
  projectChatsWatchedSet: makeInvoker<'projectChatsWatchedSet'>(PROJECT_CHATS_WATCHED_SET),

  // Dialog
  chooseSourceFile: makeInvoker<'chooseSourceFile'>(DIALOG_CHOOSE_SOURCE_FILE),
  openFolderDialog: makeInvoker<'openFolderDialog'>(DIALOG_OPEN_FOLDER),
  openImageDialog: makeInvoker<'openImageDialog'>(DIALOG_OPEN_IMAGE),

  // Video Support
  mediaTranscriptSearch: makeInvoker<'mediaTranscriptSearch'>(MEDIA_TRANSCRIPT_SEARCH),
  openTranscriptDialog: makeInvoker<'openTranscriptDialog'>(DIALOG_OPEN_TRANSCRIPT),
  mediaSaveFrame: makeInvoker<'mediaSaveFrame'>(MEDIA_SAVE_FRAME),
  mediaShowAt: makeInvoker<'mediaShowAt'>(MEDIA_SHOW_AT),
  mediaTranscriptChoiceSet: makeInvoker<'mediaTranscriptChoiceSet'>(MEDIA_TRANSCRIPT_CHOICE_SET),
  mediaTranscriptChoicesGet: makeInvoker<'mediaTranscriptChoicesGet'>(MEDIA_TRANSCRIPT_CHOICES_GET),
  onMediaTranscriptChoiceChanged(callback: (change: { workspaceId: string; mediaPath: string; transcriptPath: string | null }) => void) {
    return createIpcListener(MEDIA_TRANSCRIPT_CHOICE_CHANGED, callback)
  },
  readCanvasBackgroundImage: makeInvoker<'readCanvasBackgroundImage'>(CANVAS_READ_BACKGROUND_IMAGE),
  confirmUnsavedChanges: makeInvoker<'confirmUnsavedChanges'>(DIALOG_CONFIRM_UNSAVED),
  confirmCloseTerminal: makeInvoker<'confirmCloseTerminal'>(DIALOG_CONFIRM_CLOSE_TERMINAL),
  confirmCloseCanvas: makeInvoker<'confirmCloseCanvas'>(DIALOG_CONFIRM_CLOSE_CANVAS),
  confirmReloadWorkspace: makeInvoker<'confirmReloadWorkspace'>(DIALOG_CONFIRM_RELOAD_WORKSPACE),
  confirmDiscardJob: makeInvoker<'confirmDiscardJob'>(DIALOG_CONFIRM_DISCARD_JOB),
  confirmSwitchAgentWorktree: makeInvoker<'confirmSwitchAgentWorktree'>(DIALOG_CONFIRM_SWITCH_AGENT_WORKTREE),
  confirmImportEntries: makeInvoker<'confirmImportEntries'>(DIALOG_CONFIRM_IMPORT),

  // Workspace trust
  projectTrustGet: makeInvoker<'projectTrustGet'>(PROJECT_TRUST_GET),
  projectTrustSet: makeInvoker<'projectTrustSet'>(PROJECT_TRUST_SET),

  // Browser history + bookmarks (global)
  browserHistoryRecord: makeInvoker<'browserHistoryRecord'>(BROWSER_HISTORY_RECORD),
  browserHistoryGet: makeInvoker<'browserHistoryGet'>(BROWSER_HISTORY_GET),
  browserHistoryQuery: makeInvoker<'browserHistoryQuery'>(BROWSER_HISTORY_QUERY),
  browserHistoryRemove: makeInvoker<'browserHistoryRemove'>(BROWSER_HISTORY_REMOVE),
  browserHistoryClear: makeInvoker<'browserHistoryClear'>(BROWSER_HISTORY_CLEAR),
  browserBookmarksGet: makeInvoker<'browserBookmarksGet'>(BROWSER_BOOKMARKS_GET),
  browserBookmarksAdd: makeInvoker<'browserBookmarksAdd'>(BROWSER_BOOKMARKS_ADD),
  browserBookmarksRemove: makeInvoker<'browserBookmarksRemove'>(BROWSER_BOOKMARKS_REMOVE),
  browserClearData: makeInvoker<'browserClearData'>(BROWSER_CLEAR_DATA),
  browserClearResearchData: makeInvoker<'browserClearResearchData'>(BROWSER_CLEAR_RESEARCH_DATA),
  browserResearchGrants: makeInvoker<'browserResearchGrants'>(BROWSER_RESEARCH_GRANTS),
  browserClearResearchSite: makeInvoker<'browserClearResearchSite'>(BROWSER_CLEAR_RESEARCH_SITE),

  externalTools,
  searchKeySet: makeInvoker<'searchKeySet'>(SEARCH_KEY_SET),
  searchKeyClear: makeInvoker<'searchKeyClear'>(SEARCH_KEY_CLEAR),
  searchKeyStatus: makeInvoker<'searchKeyStatus'>(SEARCH_KEY_STATUS),

  sidebarSessionGet: makeInvoker<'sidebarSessionGet'>(SIDEBAR_SESSION_GET),
  sidebarSessionSet: makeInvoker<'sidebarSessionSet'>(SIDEBAR_SESSION_SET),
  sessionKeepFolderless: makeInvoker<'sessionKeepFolderless'>(SESSION_FOLDERLESS_KEEP),
  sessionTakeFolderless: makeInvoker<'sessionTakeFolderless'>(SESSION_FOLDERLESS_TAKE),
  navSidebarGet: makeInvoker<'navSidebarGet'>(NAV_SIDEBAR_GET),
  navSidebarSet: makeInvoker<'navSidebarSet'>(NAV_SIDEBAR_SET),
  navigatorHostGet: makeInvoker<'navigatorHostGet'>(NAVIGATOR_HOST_GET),
  navigatorViewReady: (generation: number, ready: boolean) => ipcRenderer.send(NAVIGATOR_VIEW_READY, generation, ready),
  navigatorStatusGet: makeInvoker<'navigatorStatusGet'>(NAVIGATOR_STATUS_GET),
  navigatorSelectWorkspace: makeInvoker<'navigatorSelectWorkspace'>(NAVIGATOR_SELECT_WORKSPACE),
  navigatorSetPoppedOut: makeInvoker<'navigatorSetPoppedOut'>(NAVIGATOR_SET_POPPED_OUT),
  navigatorSetFollow: makeInvoker<'navigatorSetFollow'>(NAVIGATOR_SET_FOLLOW),
  onNavigatorHost: (callback: (message: import('../shared/navigator').NavigatorHostMessage) => void) => createIpcListener(NAVIGATOR_HOST, callback),
  onNavigatorStatus: (callback: (status: import('../shared/navigator').NavigatorStatus) => void) => createIpcListener(NAVIGATOR_STATUS, callback),
  workspaceReopenInfo: makeInvoker<'workspaceReopenInfo'>(WORKSPACE_REOPEN_INFO),
  workspaceSnapshotsSave: makeInvoker<'workspaceSnapshotsSave'>(WORKSPACE_SNAPSHOTS_SAVE),
  workspaceSessionsDrop: makeInvoker<'workspaceSessionsDrop'>(WORKSPACE_SESSIONS_DROP),

  // Layouts
  layoutSave: makeInvoker<'layoutSave'>(LAYOUT_SAVE),
  layoutList: makeInvoker<'layoutList'>(LAYOUT_LIST),
  menuShortcutsShown: makeInvoker<'menuShortcutsShown'>(MENU_SHORTCUTS_SHOWN),
  layoutLoad: makeInvoker<'layoutLoad'>(LAYOUT_LOAD),
  layoutDelete: makeInvoker<'layoutDelete'>(LAYOUT_DELETE),

  // Capture / browser
  webviewScreenshot: makeInvoker<'webviewScreenshot'>(WEBVIEW_SCREENSHOT),
  browserViewCreate: makeInvoker<'browserViewCreate'>(BROWSER_VIEW_CREATE),
  browserViewCommand: makeInvoker<'browserViewCommand'>(BROWSER_VIEW_COMMAND),
  browserViewDestroy: makeInvoker<'browserViewDestroy'>(BROWSER_VIEW_DESTROY),
  browserViewSetBounds(panelId, webContentsId, layout) {
    ipcRenderer.send(BROWSER_VIEW_BOUNDS, panelId, webContentsId, layout)
  },
  browserControl: makeInvoker<'browserControl'>(BROWSER_CONTROL),
  browserSetProxy: makeInvoker<'browserSetProxy'>(BROWSER_SET_PROXY),
  browserCredentialProfiles: makeInvoker<'browserCredentialProfiles'>(BROWSER_CREDENTIAL_PROFILES),
  browserCredentialList: makeInvoker<'browserCredentialList'>(BROWSER_CREDENTIAL_LIST),
  browserCredentialImport: makeInvoker<'browserCredentialImport'>(BROWSER_CREDENTIAL_IMPORT),
  browserCredentialImportFile: makeInvoker<'browserCredentialImportFile'>(BROWSER_CREDENTIAL_IMPORT_FILE),
  browserCredentialRemove: makeInvoker<'browserCredentialRemove'>(BROWSER_CREDENTIAL_REMOVE),
  browserCredentialSuggestions: makeInvoker<'browserCredentialSuggestions'>(BROWSER_CREDENTIAL_SUGGESTIONS),
  browserCredentialFill: makeInvoker<'browserCredentialFill'>(BROWSER_CREDENTIAL_FILL),
  browserCredentialClear: makeInvoker<'browserCredentialClear'>(BROWSER_CREDENTIAL_CLEAR),
  nativeFileDrag: makeInvoker<'nativeFileDrag'>(NATIVE_FILE_DRAG),

  // Shell utilities
  shellShowInFolder: makeInvoker<'shellShowInFolder'>(SHELL_SHOW_IN_FOLDER),
  shellOpenPath: makeInvoker<'shellOpenPath'>(SHELL_OPEN_PATH),

  // Notifications
  notifyOS: makeInvoker<'notifyOS'>(NOTIFY_OS),
  uiBreakpoint: (payload) => ipcRenderer.send(UI_BREAKPOINT, payload),
  interruptState: makeInvoker<'interruptState'>(INTERRUPT_STATE),
  mapState: makeInvoker<'mapState'>(MAP_STATE),
  mapOp: makeInvoker<'mapOp'>(MAP_OP),
  mapOpen: makeInvoker<'mapOpen'>(MAP_OPEN),
  mapReadMarks: makeInvoker<'mapReadMarks'>(MAP_READ_MARKS),
  mapMarkRead: makeInvoker<'mapMarkRead'>(MAP_MARK_READ),
  mapDismissHandoff: makeInvoker<'mapDismissHandoff'>(MAP_DISMISS_HANDOFF),
  boardState: makeInvoker<'boardState'>(BOARD_STATE),
  boardOp: makeInvoker<'boardOp'>(BOARD_OP),
  boardReadMarks: makeInvoker<'boardReadMarks'>(BOARD_READ_MARKS),
  boardMarkRead: makeInvoker<'boardMarkRead'>(BOARD_MARK_READ),
  boardDetail: makeInvoker<'boardDetail'>(BOARD_DETAIL),
  boardOpen: makeInvoker<'boardOpen'>(BOARD_OPEN),
  teamSpawnOptions: makeInvoker<'teamSpawnOptions'>(TEAM_SPAWN_OPTIONS),
  teamSpawn: makeInvoker<'teamSpawn'>(TEAM_SPAWN),
  panelTakeOver: makeInvoker<'panelTakeOver'>(PANEL_TAKE_OVER),
  workerPanelRestore: makeInvoker<'workerPanelRestore'>(WORKER_PANEL_RESTORE),
  agentSnapshotStats: makeInvoker<'agentSnapshotStats'>('agent:snapshotStats'),
  agentOverviewToolsGet: makeInvoker<'agentOverviewToolsGet'>('agentOverview:toolsGet'),
  agentOverviewSkills: makeInvoker<'agentOverviewSkills'>('agentOverview:skills'),
  agentOverviewGet: makeInvoker<'agentOverviewGet'>('agentOverview:get'),
  onAgentOverviewChanged: (callback: Parameters<ElectronAPI['onAgentOverviewChanged']>[0]) => {
    const listener = (_event: Electron.IpcRendererEvent, state: Parameters<typeof callback>[0]) => callback(state)
    ipcRenderer.on('agentOverview:changed', listener)
    return () => { ipcRenderer.removeListener('agentOverview:changed', listener) }
  },
  agentSetGoal: makeInvoker<'agentSetGoal'>(AGENT_SET_GOAL),
  pauseSet: makeInvoker<'pauseSet'>(PAUSE_SET),
  pauseState: makeInvoker<'pauseState'>(PAUSE_STATE),
  onPauseState: (callback: Parameters<ElectronAPI['onPauseState']>[0]) => {
    const listener = (_event: Electron.IpcRendererEvent, state: Parameters<typeof callback>[0]) => callback(state)
    ipcRenderer.on(PAUSE_STATE, listener)
    return () => { ipcRenderer.removeListener(PAUSE_STATE, listener) }
  },
  teamState: makeInvoker<'teamState'>(TEAM_STATE),
  lockState: makeInvoker<'lockState'>(LOCK_STATE),
  interruptDraft: makeInvoker<'interruptDraft'>(INTERRUPT_DRAFT),
  interruptOpenToolFile: makeInvoker<'interruptOpenToolFile'>(INTERRUPT_OPEN_TOOL_FILE),
  interruptSuggestedFiles: makeInvoker<'interruptSuggestedFiles'>(INTERRUPT_SUGGESTED_FILES),
  interruptValidateTool: makeInvoker<'interruptValidateTool'>(INTERRUPT_VALIDATE_TOOL),
  interruptRespond: makeInvoker<'interruptRespond'>(INTERRUPT_RESPOND),
  interruptClear: makeInvoker<'interruptClear'>(INTERRUPT_CLEAR),
  needsYouDismiss: makeInvoker<'needsYouDismiss'>(NEEDS_YOU_DISMISS),
  agentClearQuestion: makeInvoker<'agentClearQuestion'>(AGENT_CLEAR_QUESTION),

  // Window management
  windowMinimize: makeInvoker<'windowMinimize'>(WINDOW_MINIMIZE),
  windowToggleMaximize: makeInvoker<'windowToggleMaximize'>(WINDOW_TOGGLE_MAXIMIZE),
  windowCursorPosition: makeInvoker<'windowCursorPosition'>(WINDOW_CURSOR_POSITION),
  windowMoveZoomPointer: makeInvoker<'windowMoveZoomPointer'>(WINDOW_MOVE_ZOOM_POINTER),
  windowToggleFullscreen: makeInvoker<'windowToggleFullscreen'>(WINDOW_TOGGLE_FULLSCREEN),
  windowForceReload: makeInvoker<'windowForceReload'>(WINDOW_FORCE_RELOAD),
  browserShortcut: makeInvoker<'browserShortcut'>(BROWSER_SHORTCUT),
  windowClose: makeInvoker<'windowClose'>(WINDOW_CLOSE),
  windowsCloseForWorkspace: makeInvoker<'windowsCloseForWorkspace'>(WINDOW_CLOSE_FOR_WORKSPACE),
  runActionInMain: makeInvoker<'runActionInMain'>(RUN_ACTION_IN_MAIN),
  revealInMainNavigator: makeInvoker<'revealInMainNavigator'>(FILE_REVEAL_IN_MAIN),
  onRevealFromDock: (callback: Parameters<ElectronAPI['onRevealFromDock']>[0]) =>
    createIpcListener(FILE_REVEAL_FROM_DOCK, callback),
  workspaceSearchPinInMain: makeInvoker<'workspaceSearchPinInMain'>(WORKSPACE_SEARCH_PIN_TO_MAIN),
  onWorkspaceSearchPinFromDock: (callback: Parameters<ElectronAPI['onWorkspaceSearchPinFromDock']>[0]) =>
    createIpcListener(WORKSPACE_SEARCH_PIN_FROM_DOCK, callback),

  // Context capture (Context Service). One-way report, broadcast subscription,
  // guest/menu action dispatch, a synchronous window id, and dock→main pinning.
  contextCaptured: (record) => ipcRenderer.send(CONTEXT_CAPTURED, record),
  onContextCaptureBroadcast: (callback: Parameters<ElectronAPI['onContextCaptureBroadcast']>[0]) =>
    createIpcListener(CONTEXT_CAPTURE_BROADCAST, callback),
  onContextAction: (callback: Parameters<ElectronAPI['onContextAction']>[0]) =>
    createIpcListener(CONTEXT_ACTION, callback),
  contextWindowId: (): number => {
    if (cachedWindowId != null) return cachedWindowId
    try {
      const id = ipcRenderer.sendSync(CONTEXT_WINDOW_ID)
      cachedWindowId = typeof id === 'number' ? id : -1
    } catch {
      cachedWindowId = -1
    }
    return cachedWindowId
  },
  onContextGuestFocus: (callback: Parameters<ElectronAPI['onContextGuestFocus']>[0]) =>
    createIpcListener(CONTEXT_GUEST_FOCUS, callback),
  contextReadoutPinInMain: makeInvoker<'contextReadoutPinInMain'>(CONTEXT_READOUT_PIN_TO_MAIN),
  onContextReadoutPinFromDock: (callback: Parameters<ElectronAPI['onContextReadoutPinFromDock']>[0]) =>
    createIpcListener(CONTEXT_READOUT_PIN_FROM_DOCK, callback),
  contextReadoutState: (open) => ipcRenderer.send(CONTEXT_READOUT_STATE, open),
  onContextReadoutClose: (callback: Parameters<ElectronAPI['onContextReadoutClose']>[0]) =>
    createIpcListener(CONTEXT_READOUT_CLOSE, callback),
  contextCopy: makeInvoker<'contextCopy'>(CONTEXT_COPY),
  contextReadGuest: makeInvoker<'contextReadGuest'>(CONTEXT_READ_GUEST),
  contextCopyWithImage: makeInvoker<'contextCopyWithImage'>(CONTEXT_COPY_WITH_IMAGE),
  // Phase 13 switcher (REQ-009): the open flag and guest switcher keys.
  canvasClaimKeyboard: () => ipcRenderer.send(CANVAS_CLAIM_KEYBOARD),
  canvasSwitcherState: (open) => ipcRenderer.send(CANVAS_SWITCHER_STATE, open),
  onCanvasSwitcherKey: (callback: Parameters<ElectronAPI['onCanvasSwitcherKey']>[0]) =>
    createIpcListener(CANVAS_SWITCHER_KEY, callback),

  // Panel transfer (cross-window)
  panelTransferAck: makeInvoker<'panelTransferAck'>(PANEL_TRANSFER_ACK),

  // Cross-window drag-and-drop
  dragDetach: makeInvoker<'dragDetach'>(DRAG_DETACH),

  // Workspace external edit
  dismissWorkspaceExternalEdit: makeInvoker<'dismissWorkspaceExternalEdit'>(WORKSPACE_EXTERNAL_EDIT_DISMISS),
  layoutApply: makeInvoker<'layoutApply'>(LIVE_LAYOUT_APPLY),
  layoutSnapshot: makeInvoker<'layoutSnapshot'>(LIVE_LAYOUT_SNAPSHOT),
  controlGet: makeInvoker<'controlGet'>(CONTROL_GET),
  controlTake: makeInvoker<'controlTake'>(CONTROL_TAKE),
  controlUnsavedReport: makeInvoker<'controlUnsavedReport'>(CONTROL_UNSAVED_REPORT),
  controlUnsavedElsewhere: makeInvoker<'controlUnsavedElsewhere'>(CONTROL_UNSAVED_ELSEWHERE),

  // Dock window management
  dockWindowSyncState: makeInvoker<'dockWindowSyncState'>(DOCK_WINDOW_SYNC_STATE),
  dockWindowsList: makeInvoker<'dockWindowsList'>(DOCK_WINDOWS_LIST),
  dockWindowRestore: makeInvoker<'dockWindowRestore'>(DOCK_WINDOW_RESTORE),

  // Cross-window panel discovery
  focusWindowPanel: makeInvoker<'focusWindowPanel'>(FOCUS_WINDOW_PANEL),
  closeWindowPanel: makeInvoker<'closeWindowPanel'>(CLOSE_WINDOW_PANEL),
  reloadWindowPanel: makeInvoker<'reloadWindowPanel'>(RELOAD_WINDOW_PANEL),
  reportWindowPanels: makeInvoker<'reportWindowPanels'>(WINDOW_PANELS_REPORT),
  windowSessionRestored: makeInvoker<'windowSessionRestored'>(WINDOW_SESSION_RESTORED),

  // Cross-window drag coordination
  crossWindowDragStart: makeInvoker<'crossWindowDragStart'>(CROSS_WINDOW_DRAG_START),
  crossWindowDragDrop: makeInvoker<'crossWindowDragDrop'>(CROSS_WINDOW_DRAG_DROP),
  crossWindowPanelTransferAbort: makeInvoker<'crossWindowPanelTransferAbort'>(CROSS_WINDOW_PANEL_TRANSFER_ABORT),
  crossWindowDragCancel: makeInvoker<'crossWindowDragCancel'>(CROSS_WINDOW_DRAG_CANCEL),
  crossWindowDragResolve: makeInvoker<'crossWindowDragResolve'>(CROSS_WINDOW_DRAG_RESOLVE),

  // Workspace management
  workspaceCreate: makeInvoker<'workspaceCreate'>(WORKSPACE_CREATE),
  workspaceWindowSession: makeInvoker<'workspaceWindowSession'>(WORKSPACE_WINDOW_SESSION),
  workspaceStartFolder: makeInvoker<'workspaceStartFolder'>(WORKSPACE_START_FOLDER),
  windowWorkspacesState: (state) => ipcRenderer.send(WINDOW_WORKSPACES_STATE, state),
  chooserData: makeInvoker<'chooserData'>(CHOOSER_DATA),
  chooserRefreshServers: makeInvoker<'chooserRefreshServers'>(CHOOSER_REFRESH_SERVERS),
  onChooserServerList: (callback) => createIpcListener(CHOOSER_SERVER_LIST, callback),
  chooserRemoveEntry: makeInvoker<'chooserRemoveEntry'>(CHOOSER_REMOVE_ENTRY),
  chooserLaunchShowing: (showing) => ipcRenderer.send(CHOOSER_LAUNCH_SHOWING, showing),
  workspacesOpen: makeInvoker<'workspacesOpen'>(WORKSPACES_OPEN),
  chooserLocalFolder: makeInvoker<'chooserLocalFolder'>(CHOOSER_LOCAL_FOLDER),
  chooserMakeLocalWorkspace: makeInvoker<'chooserMakeLocalWorkspace'>(CHOOSER_MAKE_LOCAL_WORKSPACE),
  chooserServerFolders: makeInvoker<'chooserServerFolders'>(CHOOSER_SERVER_FOLDERS),
  workspaceList: makeInvoker<'workspaceList'>(WORKSPACE_LIST),
  workspaceActivate: makeInvoker<'workspaceActivate'>(WORKSPACE_ACTIVATE),
  onWorkspaceSelect: (callback) => createIpcListener(WORKSPACE_SELECT, callback),
  workspaceUpdate: makeInvoker<'workspaceUpdate'>(WORKSPACE_UPDATE),
  workspaceView: makeInvoker<'workspaceView'>(WORKSPACE_VIEW),
  onViewEvent: callback => createIpcListener(WORKSPACE_VIEW_EVENT, callback),
  onViewClose: callback => createIpcListener(WORKSPACE_VIEW_CLOSE, callback),
  answerViewClose: (token, accepted) => ipcRenderer.send(WORKSPACE_VIEW_ANSWER, token, accepted),
  workspaceRemove: makeInvoker<'workspaceRemove'>(WORKSPACE_REMOVE),
  workspaceSearch: makeInvoker<'workspaceSearch'>(WORKSPACE_SEARCH),
  onWorkspaceSearchIndexing: (callback: Parameters<ElectronAPI['onWorkspaceSearchIndexing']>[0]) =>
    createIpcListener(WORKSPACE_SEARCH_INDEXING, callback),
  workspaceSearchStatus: makeInvoker<'workspaceSearchStatus'>(WORKSPACE_SEARCH_STATUS),

  // Runtime connections (remote / WSL)
  runtimeConnect: makeInvoker<'runtimeConnect'>(RUNTIME_CONNECT),
  runtimeEnsure: makeInvoker<'runtimeEnsure'>(RUNTIME_ENSURE),
  runtimeList: makeInvoker<'runtimeList'>(RUNTIME_LIST),
  runtimeLocalStatus: makeInvoker<'runtimeLocalStatus'>(RUNTIME_LOCAL_STATUS),
  runtimeWslDistros: makeInvoker<'runtimeWslDistros'>(RUNTIME_WSL_DISTROS),
  runtimeSshHosts: makeInvoker<'runtimeSshHosts'>(RUNTIME_SSH_HOSTS),
  runtimePickSshKey: makeInvoker<'runtimePickSshKey'>(RUNTIME_PICK_SSH_KEY),
  runtimeInstall: makeInvoker<'runtimeInstall'>(RUNTIME_INSTALL),
  runtimeRetryLocal: makeInvoker<'runtimeRetryLocal'>(RUNTIME_RETRY_LOCAL),
  runtimeStatusSnapshot: makeInvoker<'runtimeStatusSnapshot'>(RUNTIME_STATUS_SNAPSHOT),
  runtimeRemoveFromServer: makeInvoker<'runtimeRemoveFromServer'>(RUNTIME_REMOVE_FROM_SERVER),
  runtimeUpdateServer: makeInvoker<'runtimeUpdateServer'>(RUNTIME_UPDATE_SERVER),
  runtimeServerActivity: makeInvoker<'runtimeServerActivity'>(RUNTIME_SERVER_ACTIVITY),
  runtimeCheckAddress: makeInvoker<'runtimeCheckAddress'>(RUNTIME_CHECK_ADDRESS),
  runtimeOpenLocalNetworkSettings: makeInvoker<'runtimeOpenLocalNetworkSettings'>(RUNTIME_OPEN_LOCAL_NETWORK_SETTINGS),
  serverSignInStart: makeInvoker<'serverSignInStart'>(SERVER_SIGN_IN_START),
  serverSignInAnswer: makeInvoker<'serverSignInAnswer'>(SERVER_SIGN_IN_ANSWER),
  serverForget: makeInvoker<'serverForget'>(SERVER_FORGET),
  serverRemoteLogin: makeInvoker<'serverRemoteLogin'>(SERVER_REMOTE_LOGIN),
  serverOpenRemoteLogin: makeInvoker<'serverOpenRemoteLogin'>(SERVER_REMOTE_LOGIN_OPEN),
  serverComputers: makeInvoker<'serverComputers'>(SERVER_COMPUTERS_LIST),
  serverRemoveComputer: makeInvoker<'serverRemoveComputer'>(SERVER_COMPUTERS_REMOVE),
  runtimeUpdateJoinedServer: makeInvoker<'runtimeUpdateJoinedServer'>(RUNTIME_UPDATE_JOINED_SERVER),
  runtimeE2eFault: makeInvoker<'runtimeE2eFault'>(RUNTIME_E2E_FAULT),

  // Menu
  showContextMenu: makeInvoker<'showContextMenu'>(MENU_SHOW_CONTEXT),
  getAppMenuBarItems: makeInvoker<'getAppMenuBarItems'>(MENU_GET_BAR_ITEMS),

  // Always-On Server REQ-011: the sleep offer and its Settings row
  answerSleepOffer: makeInvoker<'answerSleepOffer'>(SERVER_SLEEP_OFFER_ANSWER),
  getSleepSetting: makeInvoker<'getSleepSetting'>(SERVER_SLEEP_SETTING_GET),
  turnOffSleep: makeInvoker<'turnOffSleep'>(SERVER_SLEEP_SETTING_TURN_OFF),
  turnSleepBackOn: makeInvoker<'turnSleepBackOn'>(SERVER_SLEEP_SETTING_TURN_ON),
  pendingSleepOffer: makeInvoker<'pendingSleepOffer'>(SERVER_SLEEP_OFFER_PENDING),

  // Auto-updater
  getUpdateStatus: makeInvoker<'getUpdateStatus'>(UPDATE_GET_STATUS),
  quitAndInstallUpdate: makeInvoker<'quitAndInstallUpdate'>(UPDATE_QUIT_AND_INSTALL),

  // Analytics feedback
  submitFeedback: makeInvoker<'submitFeedback'>(ANALYTICS_FEEDBACK_SUBMIT),
  getPendingFeedback: makeInvoker<'getPendingFeedback'>(ANALYTICS_FEEDBACK_GET_PENDING),
  acknowledgeTelemetryNotice: makeInvoker<'acknowledgeTelemetryNotice'>(TELEMETRY_ACKNOWLEDGE_NOTICE),

  // Pi agent
  agentCreate: makeInvoker<'agentCreate'>(CODING_CREATE),
  agentPrompt: makeInvoker<'agentPrompt'>(CODING_PROMPT),
  agentSteer: makeInvoker<'agentSteer'>(CODING_STEER),
  agentSetThinkingLevel: makeInvoker<'agentSetThinkingLevel'>(CODING_SET_THINKING_LEVEL),
  agentCompact: makeInvoker<'agentCompact'>(CODING_COMPACT),
  agentSetAutoCompaction: makeInvoker<'agentSetAutoCompaction'>(CODING_SET_AUTO_COMPACTION),
  agentAbortRetry: makeInvoker<'agentAbortRetry'>(CODING_ABORT_RETRY),
  agentGetSessionStats: makeInvoker<'agentGetSessionStats'>(CODING_GET_SESSION_STATS),
  agentGetState: makeInvoker<'agentGetState'>(CODING_GET_STATE),
  agentFork: makeInvoker<'agentFork'>(CODING_FORK),
  agentTruncateHistory: makeInvoker<'agentTruncateHistory'>(CODING_TRUNCATE_HISTORY),
  agentGetForkMessages: makeInvoker<'agentGetForkMessages'>(CODING_GET_FORK_MESSAGES),
  agentListModels: makeInvoker<'agentListModels'>(CODING_LIST_MODELS),
  agentListSessions: makeInvoker<'agentListSessions'>(CODING_LIST_SESSIONS),
  agentSessionVersion: makeInvoker<'agentSessionVersion'>(CODING_SESSION_VERSION),
  agentLoadSessionMessages: makeInvoker<'agentLoadSessionMessages'>(CODING_LOAD_SESSION_MESSAGES),
  agentAppendVoiceEvent: makeInvoker<'agentAppendVoiceEvent'>(CODING_VOICE_EVENT),
  agentDeleteSession: makeInvoker<'agentDeleteSession'>(CODING_DELETE_SESSION),
  agentStop: makeInvoker<'agentStop'>(CODING_STOP),
  agentDispose: makeInvoker<'agentDispose'>(CODING_DISPOSE),
  agentSetHostPanel: makeInvoker<'agentSetHostPanel'>(CODING_SET_HOST_PANEL),
  agentSetModel: makeInvoker<'agentSetModel'>(CODING_SET_MODEL),
  agentGetCommands: makeInvoker<'agentGetCommands'>(CODING_GET_COMMANDS),
  authRetry: makeInvoker<'authRetry'>(AUTH_RETRY),
  settingsLaunchGpu: makeInvoker<'settingsLaunchGpu'>(SETTINGS_LAUNCH_GPU),
  workspaceConfigDismissCorrupt: makeInvoker<'workspaceConfigDismissCorrupt'>(WORKSPACE_CONFIG_DISMISS_CORRUPT),
  keyHealthStatus: makeInvoker<'keyHealthStatus'>(KEY_HEALTH_STATUS),
  installedFonts: makeInvoker<'installedFonts'>(INSTALLED_FONTS),
  agentCustomModelsListRemote: makeInvoker<'agentCustomModelsListRemote'>(CODING_CUSTOM_MODELS_LIST_REMOTE),
  agentCustomModelsGet: makeInvoker<'agentCustomModelsGet'>(CODING_CUSTOM_MODELS_GET),
  agentCustomModelsSave: makeInvoker<'agentCustomModelsSave'>(CODING_CUSTOM_MODELS_SAVE),
  agentCustomModelsDelete: makeInvoker<'agentCustomModelsDelete'>(CODING_CUSTOM_MODELS_DELETE),
  serveJoinedServer: makeInvoker<'serveJoinedServer'>(SERVE_JOINED_SERVER),
  servedSettingsGet: makeInvoker<'servedSettingsGet'>(SERVED_SETTINGS_GET),
  servedSettingsSet: makeInvoker<'servedSettingsSet'>(SERVED_SETTINGS_SET),
  servedSettingsOverride: makeInvoker<'servedSettingsOverride'>(SERVED_SETTINGS_OVERRIDE),
  servedSettingsFileRead: makeInvoker<'servedSettingsFileRead'>(SERVED_SETTINGS_FILE_READ),
  servedTrustGet: makeInvoker<'servedTrustGet'>(SERVED_TRUST_GET),
  servedIdentityGet: makeInvoker<'servedIdentityGet'>(SERVED_IDENTITY_GET),
  servedIdentitySet: makeInvoker<'servedIdentitySet'>(SERVED_IDENTITY_SET),
  servedListsGet: makeInvoker<'servedListsGet'>(SERVED_LISTS_GET),
  servedTrustSet: makeInvoker<'servedTrustSet'>(SERVED_TRUST_SET),
  servedSettingsFileWrite: makeInvoker<'servedSettingsFileWrite'>(SERVED_SETTINGS_FILE_WRITE),
  servedBrowserCall: makeInvoker<'servedBrowserCall'>(SERVED_BROWSER_CALL),
  servedBrowserHosted: makeInvoker<'servedBrowserHosted'>(SERVED_BROWSER_HOSTED),
  serveSignInState: makeInvoker<'serveSignInState'>(SERVE_SIGN_IN_STATE),
  serveSignIn: makeInvoker<'serveSignIn'>(SERVE_SIGN_IN),
  serveSignInAgain: makeInvoker<'serveSignInAgain'>(SERVE_SIGN_IN_AGAIN),
  serveUseKeyThere: makeInvoker<'serveUseKeyThere'>(SERVE_USE_KEY_THERE),
  serveSaveKeyThere: makeInvoker<'serveSaveKeyThere'>(SERVE_SAVE_KEY_THERE),

  skillsScopeRead: makeInvoker<'skillsScopeRead'>(SKILLS_SCOPE_READ),
  skillsScopeCheck: makeInvoker<'skillsScopeCheck'>(SKILLS_SCOPE_CHECK),
  skillsScopeChange: makeInvoker<'skillsScopeChange'>(SKILLS_SCOPE_CHANGE),
  skillsScopeCatalog: makeInvoker<'skillsScopeCatalog'>(SKILLS_SCOPE_CATALOG),
  skillsScopeFile: makeInvoker<'skillsScopeFile'>(SKILLS_SCOPE_FILE),
  // Cross-agent skills
  skillsGetIndex: makeInvoker<'skillsGetIndex'>(SKILLS_GET_INDEX),
  skillsRefresh: makeInvoker<'skillsRefresh'>(SKILLS_REFRESH),
  skillsGetPreview: makeInvoker<'skillsGetPreview'>(SKILLS_GET_PREVIEW),
  skillsReinstallCateCli: makeInvoker<'skillsReinstallCateCli'>(SKILLS_REINSTALL_CATE_CLI),
  skillsListSources: makeInvoker<'skillsListSources'>(SKILLS_LIST_SOURCES),
  skillsAddSource: makeInvoker<'skillsAddSource'>(SKILLS_ADD_SOURCE),
  skillsRemoveSource: makeInvoker<'skillsRemoveSource'>(SKILLS_REMOVE_SOURCE),
  skillsGetToken: makeInvoker<'skillsGetToken'>(SKILLS_GET_TOKEN),
  skillsSetToken: makeInvoker<'skillsSetToken'>(SKILLS_SET_TOKEN),

  // Extensions
  extensionList: makeInvoker<'extensionList'>(EXTENSION_LIST),
  extensionProxyUrl: makeInvoker<'extensionProxyUrl'>(EXTENSION_PROXY_URL),
  extensionLoadProgress: makeInvoker<'extensionLoadProgress'>(EXTENSION_LOAD_PROGRESS),
  extensionServerRestart: makeInvoker<'extensionServerRestart'>(EXTENSION_SERVER_RESTART),

  // Pi auth / providers
  authListProviders: makeInvoker<'authListProviders'>(AUTH_LIST_PROVIDERS),
  authStatus: makeInvoker<'authStatus'>(AUTH_STATUS),
  authVerify: makeInvoker<'authVerify'>(AUTH_VERIFY),
  authOAuthStart: makeInvoker<'authOAuthStart'>(AUTH_OAUTH_START),
  authOAuthPromptReply: makeInvoker<'authOAuthPromptReply'>(AUTH_OAUTH_PROMPT_REPLY),
  authOAuthCancel: makeInvoker<'authOAuthCancel'>(AUTH_OAUTH_CANCEL),
  keyCheckCancel: makeInvoker<'keyCheckCancel'>(KEY_CHECK_CANCEL),
  authSaveApiKey: makeInvoker<'authSaveApiKey'>(AUTH_SAVE_API_KEY),
  authDelete: makeInvoker<'authDelete'>(AUTH_DELETE),
} satisfies Partial<ElectronAPI>

contextBridge.exposeInMainWorld('electronAPI', {
  artifactView: (request: Parameters<ElectronAPI['artifactView']>[0]) => ipcRenderer.invoke(ARTIFACT_VIEW, request),
  artifactSetSize: (request: Parameters<ElectronAPI['artifactSetSize']>[0]) => ipcRenderer.invoke(ARTIFACT_SET_SIZE, request),
  artifactCopyText: (text: string) => ipcRenderer.invoke(ARTIFACT_COPY_TEXT, text),
  artifactList: (workspaceId: string) => ipcRenderer.invoke(ARTIFACT_LIST, workspaceId),
  artifactRename: (request: Parameters<ElectronAPI['artifactRename']>[0]) => ipcRenderer.invoke(ARTIFACT_RENAME, request),
  artifactRelocate: (request: Parameters<ElectronAPI['artifactRelocate']>[0]) => ipcRenderer.invoke(ARTIFACT_RELOCATE, request),
  artifactPickFolder: (request: Parameters<ElectronAPI['artifactPickFolder']>[0]) => ipcRenderer.invoke(ARTIFACT_PICK_FOLDER, request),
  artifactDelete: (request: Parameters<ElectronAPI['artifactDelete']>[0]) => ipcRenderer.invoke(ARTIFACT_DELETE, request),
  artifactExportHtml: (request: Parameters<ElectronAPI['artifactExportHtml']>[0]) => ipcRenderer.invoke(ARTIFACT_EXPORT_HTML, request),
  fileDownload: makeInvoker<'fileDownload'>(FILE_DOWNLOAD),
  fileDownloadCancel: makeInvoker<'fileDownloadCancel'>(FILE_DOWNLOAD_CANCEL),
  artifactSetCreatorChat: (request: Parameters<ElectronAPI['artifactSetCreatorChat']>[0]) => ipcRenderer.invoke(ARTIFACT_SET_CREATOR_CHAT, request),
  artifactSendChanges: (request: Parameters<ElectronAPI['artifactSendChanges']>[0]) => ipcRenderer.invoke(ARTIFACT_SEND_CHANGES, request),
  artifactUnsentState: (labels: string[]) => { ipcRenderer.send(ARTIFACT_UNSENT_STATE, labels) },
  artifactUnsentQuitDone: (proceed: boolean) => { ipcRenderer.send(ARTIFACT_UNSENT_QUIT_DONE, proceed) },
  onArtifactUnsentQuit: (callback: (request: { others: string[] }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, request?: { others?: unknown }) =>
      callback({ others: Array.isArray(request?.others) ? request!.others.filter((label): label is string => typeof label === 'string') : [] })
    ipcRenderer.on(ARTIFACT_UNSENT_QUIT, listener)
    return () => { ipcRenderer.removeListener(ARTIFACT_UNSENT_QUIT, listener) }
  },
  artifactUnsentSettleOthers: (action: 'send' | 'discard') => ipcRenderer.invoke(ARTIFACT_UNSENT_SETTLE_OTHERS, action),
  onArtifactUnsentSettle: (callback: (action: 'send' | 'discard') => Promise<string | null>) => {
    const listener = (_event: Electron.IpcRendererEvent, request: { id: number; action: 'send' | 'discard' }) => {
      void callback(request.action).catch(error => error instanceof Error ? error.message : String(error))
        .then(failed => ipcRenderer.send(ARTIFACT_UNSENT_SETTLE_DONE, { id: request.id, failed }))
    }
    ipcRenderer.on(ARTIFACT_UNSENT_SETTLE, listener)
    return () => { ipcRenderer.removeListener(ARTIFACT_UNSENT_SETTLE, listener) }
  },
  onArtifactSendKey: (callback: (payload: { webContentsId: number }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: { webContentsId: number }) => callback(payload)
    ipcRenderer.on(ARTIFACT_SEND_KEY, listener)
    return () => { ipcRenderer.removeListener(ARTIFACT_SEND_KEY, listener) }
  },
  onNavSidebarChanged: (callback: Parameters<ElectronAPI['onNavSidebarChanged']>[0]) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: Parameters<typeof callback>[0]) => callback(payload)
    ipcRenderer.on(NAV_SIDEBAR_CHANGED, listener)
    return () => { ipcRenderer.removeListener(NAV_SIDEBAR_CHANGED, listener) }
  },
  onArtifactChanged: (callback: Parameters<ElectronAPI['onArtifactChanged']>[0]) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: Parameters<typeof callback>[0]) => callback(payload)
    ipcRenderer.on(ARTIFACT_CHANGED, listener)
    return () => { ipcRenderer.removeListener(ARTIFACT_CHANGED, listener) }
  },
  onArtifactOpen: (callback: Parameters<ElectronAPI['onArtifactOpen']>[0]) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: Parameters<typeof callback>[0]) => callback(payload)
    ipcRenderer.on(ARTIFACT_OPENED, listener)
    return () => { ipcRenderer.removeListener(ARTIFACT_OPENED, listener) }
  },
  onMapState: (callback: Parameters<ElectronAPI['onMapState']>[0]) => {
    const listener = (_event: Electron.IpcRendererEvent, state: Parameters<typeof callback>[0]) => callback(state)
    ipcRenderer.on(MAP_STATE, listener)
    return () => { ipcRenderer.removeListener(MAP_STATE, listener) }
  },
  onMapOpen: (callback: Parameters<ElectronAPI['onMapOpen']>[0]) => {
    const listener = (_event: Electron.IpcRendererEvent, request: Parameters<typeof callback>[0]) => callback(request)
    ipcRenderer.on(MAP_OPENED, listener)
    return () => { ipcRenderer.removeListener(MAP_OPENED, listener) }
  },
  onBoardState: (callback: Parameters<ElectronAPI['onBoardState']>[0]) => {
    const listener = (_event: Electron.IpcRendererEvent, state: Parameters<typeof callback>[0]) => callback(state)
    ipcRenderer.on(BOARD_STATE, listener)
    return () => { ipcRenderer.removeListener(BOARD_STATE, listener) }
  },
  onProjectChatsChanged: (callback: (rootPath: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, rootPath: string) => callback(rootPath)
    ipcRenderer.on(PROJECT_CHATS_CHANGED, listener)
    return () => { ipcRenderer.removeListener(PROJECT_CHATS_CHANGED, listener) }
  },
  onBoardOpen: (callback: Parameters<ElectronAPI['onBoardOpen']>[0]) => {
    const listener = (_event: Electron.IpcRendererEvent, request: Parameters<typeof callback>[0]) => callback(request)
    ipcRenderer.on(BOARD_OPENED, listener)
    return () => { ipcRenderer.removeListener(BOARD_OPENED, listener) }
  },
  onTeamState: (callback: Parameters<ElectronAPI['onTeamState']>[0]) => {
    const listener = (_event: Electron.IpcRendererEvent, state: Parameters<typeof callback>[0]) => callback(state)
    ipcRenderer.on(TEAM_STATE, listener)
    return () => { ipcRenderer.removeListener(TEAM_STATE, listener) }
  },
  onLockState: (callback: Parameters<ElectronAPI['onLockState']>[0]) => {
    const listener = (_event: Electron.IpcRendererEvent, state: Parameters<typeof callback>[0]) => callback(state)
    ipcRenderer.on(LOCK_STATE, listener)
    return () => { ipcRenderer.removeListener(LOCK_STATE, listener) }
  },
  onNeedsYouDismissed: (callback: Parameters<ElectronAPI['onNeedsYouDismissed']>[0]) => {
    const listener = (_event: Electron.IpcRendererEvent, panelId: string) => callback(panelId)
    ipcRenderer.on(NEEDS_YOU_DISMISSED, listener)
    return () => { ipcRenderer.removeListener(NEEDS_YOU_DISMISSED, listener) }
  },
  onInterruptState: (callback: Parameters<ElectronAPI['onInterruptState']>[0]) => {
    const listener = (_event: Electron.IpcRendererEvent, state: Parameters<typeof callback>[0]) => callback(state)
    ipcRenderer.on(INTERRUPT_STATE, listener)
    return () => { ipcRenderer.removeListener(INTERRUPT_STATE, listener) }
  },
  ...invokeForwarders,
  isE2E: process.env.CATE_E2E === '1',
  isPerf: process.env.CATE_PERF === '1',
  isPerfVisible: process.env.CATE_PERF_VISIBLE === '1',
  /** Development-only pseudo-locale switch; read by src/shared/i18n. */
  i18nPseudo: process.env.CATE_I18N_PSEUDO === '1',

  /** Set this window's UI zoom factor (Cate chrome only — webview content keeps
   *  its own zoom). Applied per-renderer; each window calls this on mount and
   *  whenever the uiScale setting changes. */
  setUiScale(scale: number): void {
    const clamped = Math.min(2, Math.max(0.5, Number.isFinite(scale) ? scale : 1))
    webFrame.setZoomFactor(clamped)
  },
  // ---------------------------------------------------------------------------
  // Terminal
  // ---------------------------------------------------------------------------

  onTerminalData(callback: (terminalId: string, data: string) => void): () => void {
    return createIpcListener(TERMINAL_DATA, callback)
  },

  onTerminalExit(callback: (terminalId: string, exitCode: number, reason?: 'connectionClosed') => void): () => void {
    return createIpcListener(TERMINAL_EXIT, callback)
  },

  onTerminalPlaced(callback: (workspaceId: string, panelId: string | null) => void): () => void {
    return createIpcListener(TERMINAL_PLACED, callback)
  },

  // ---------------------------------------------------------------------------
  // Filesystem
  // ---------------------------------------------------------------------------

  onFsWatchEvent(
    callback: (event: { type: 'create' | 'update' | 'delete'; path: string }) => void,
  ): () => void {
    return createIpcListener(FS_WATCH_EVENT, callback)
  },

  // ---------------------------------------------------------------------------
  // Content search (ripgrep-backed Search view)
  // ---------------------------------------------------------------------------

  onSearchResult(callback: (batch: SearchResultBatch) => void): () => void {
    return createIpcListener(SEARCH_RESULT, callback)
  },

  onSearchDone(callback: (event: SearchDoneEvent) => void): () => void {
    return createIpcListener(SEARCH_DONE, callback)
  },

  // ---------------------------------------------------------------------------
  // Git
  // ---------------------------------------------------------------------------

  // ---------------------------------------------------------------------------
  // Shell / Process Monitor
  // ---------------------------------------------------------------------------

  onShellActivityUpdate(
    callback: (
      terminalId: string,
      activity: unknown,
      agentName: unknown,
      agentPresent: unknown,
    ) => void,
  ): () => void {
    return createIpcListener(SHELL_ACTIVITY_UPDATE, callback)
  },

  onShellPortsUpdate(callback: (terminalId: string, ports: number[]) => void): () => void {
    return createIpcListener(SHELL_PORTS_UPDATE, callback)
  },

  onShellAgentSessionUpdate(callback: (terminalId: string, session: unknown) => void): () => void {
    return createIpcListener(SHELL_AGENT_SESSION_UPDATE, callback)
  },

  onShellAgentHookEvent(callback: (terminalId: string, event: unknown) => void): () => void {
    return createIpcListener(SHELL_AGENT_HOOK_EVENT, callback)
  },

  onCodingAgentRunChanged(callback: (workspaceId: string, run: CodingAgentRun, status?: CodingAgentRunStatus) => void): () => void {
    return createIpcListener(CODING_AGENT_RUN_CHANGED, callback)
  },

  onCodingAgentWorktreeRemoved(callback: (workspaceId: string, worktree: { id: string; path: string }) => void): () => void {
    return createIpcListener(CODING_AGENT_WORKTREE_REMOVED, callback)
  },
  onCodingAgentServedWorktrees(callback: (workspaceId: string, worktrees: WorktreeMeta[]) => void): () => void {
    return createIpcListener(CODING_AGENT_SERVED_WORKTREES, callback)
  },

  shellReportAgentScreenState(terminalId: string, state: string): void {
    ipcRenderer.send(SHELL_AGENT_SCREEN_STATE, terminalId, state)
  },

  onAgentScreenStateUpdate(
    callback: (terminalId: string, state: string) => void,
  ): () => void {
    return createIpcListener(SHELL_AGENT_SCREEN_STATE, callback)
  },

  onShellCwdUpdate(callback: (terminalId: string, cwd: string) => void): () => void {
    return createIpcListener(SHELL_CWD_UPDATE, callback)
  },

  onGitBranchUpdate(
    callback: (workspaceId: string, branch: string, isDirty: boolean) => void,
  ): () => void {
    return createIpcListener(GIT_BRANCH_UPDATE, callback)
  },

  gitMonitorStart(workspaceId: string, rootPath: string): void {
    ipcRenderer.send(GIT_MONITOR_START, workspaceId, rootPath)
  },

  gitMonitorStop(workspaceId: string): void {
    ipcRenderer.send(GIT_MONITOR_STOP, workspaceId)
  },

  // ---------------------------------------------------------------------------
  // Settings
  // ---------------------------------------------------------------------------

  onSettingsReloaded(callback: (settings: AppSettings) => void): () => void {
    return createIpcListener(SETTINGS_RELOADED, callback)
  },

  // ---------------------------------------------------------------------------
  // Session
  // ---------------------------------------------------------------------------


  onSessionFlushSave(callback: (requestId?: number) => void): () => void {
    return createIpcListener(SESSION_FLUSH_SAVE, callback)
  },

  sessionFlushSaveDone(requestId?: number): void {
    ipcRenderer.send(SESSION_FLUSH_SAVE_DONE, requestId)
  },

  /** Push a partial boot snapshot to main (geometry, theme, etc.). Main
   *  debounces and writes `<userData>/boot.json` for the next cold launch.
   *  Not in the ElectronAPI interface yet, so hand-written rather than folded
   *  into the invokeForwarders table. */
  bootSnapshotWrite(partial: Record<string, unknown>): Promise<void> {
    return ipcRenderer.invoke(BOOT_SNAPSHOT_WRITE, partial)
  },

  // ---------------------------------------------------------------------------
  // App
  // ---------------------------------------------------------------------------

  onOpenPath(callback: (filePath: string) => void): () => void {
    return createIpcListener(APP_OPEN_PATH, callback)
  },

  // ---------------------------------------------------------------------------
  // Dialog
  // ---------------------------------------------------------------------------

  saveFileDialog(payload?: { defaultName?: string; defaultPath?: string }): Promise<string | null> {
    return ipcRenderer.invoke(DIALOG_SAVE_FILE, payload ?? {})
  },

  promptTerminalLinkOpen(url: string): Promise<'canvas' | 'external' | 'cancel'> {
    return ipcRenderer.invoke(DIALOG_TERMINAL_LINK_OPEN, { url })
  },

  // ---------------------------------------------------------------------------
  // Recent Projects
  // ---------------------------------------------------------------------------

  onNotifyAction(callback: (action: unknown) => void): () => void {
    return createIpcListener(NOTIFY_ACTION, callback)
  },

  // ---------------------------------------------------------------------------
  // Window management
  // ---------------------------------------------------------------------------

  /** Not in the ElectronAPI interface yet, so hand-written rather than folded
   *  into the invokeForwarders table. */
  windowSetTitle(title: string, workspace?: import('../shared/windowSwitcher').WindowWorkspaceLabel): Promise<void> {
    return ipcRenderer.invoke(WINDOW_SET_TITLE, title, workspace)
  },
  onWindowSwitcherView: (callback: (view: import('../shared/windowSwitcher').WindowSwitcherView | null) => void) => createIpcListener(WINDOW_SWITCHER_VIEW, callback),
  windowSwitcherChoice: (sessionId: number, targetId: number | null) => ipcRenderer.send(WINDOW_SWITCHER_CHOICE, sessionId, targetId),
  openWindowSwitcher: () => ipcRenderer.send(WINDOW_SWITCHER_OPEN),
  windowSwitcherRecording: (recording: boolean) => ipcRenderer.send(WINDOW_SWITCHER_RECORDING, recording),

  // ---------------------------------------------------------------------------
  // Panel transfer (cross-window)
  // ---------------------------------------------------------------------------

  onPanelReceive(callback: (snapshot: unknown) => void): () => void {
    return createIpcListener(PANEL_RECEIVE, callback)
  },

  // ---------------------------------------------------------------------------
  // Cross-window drag-and-drop
  // ---------------------------------------------------------------------------

  /** Synchronous check: is any Cate BrowserWindow currently in macOS
   *  native fullscreen? Uses the cached push value when available and
   *  falls back to a sync IPC for the authoritative answer. Drag handlers
   *  call this on every mousemove — that's fine at ~60 Hz. */
  isMainWindowFullscreen(): boolean {
    return fullscreenLiveCheck()
  },

  /** Is the calling window currently maximized? Uses the cached push value and
   *  falls back to a sync IPC for the authoritative answer. */
  isWindowMaximized(): boolean {
    return maximizedLiveCheck()
  },
  /** Subscribe to this window's maximize-state changes. Fires with the new
   *  boolean whenever the window is maximized or restored. */
  onWindowMaximizeChange(callback: (isMaximized: boolean) => void): () => void {
    const listener = (_event: Electron.IpcRendererEvent, value: boolean): void => {
      callback(Boolean(value))
    }
    ipcRenderer.on(WINDOW_MAXIMIZE_STATE, listener)
    return () => { ipcRenderer.removeListener(WINDOW_MAXIMIZE_STATE, listener) }
  },

  onDragEnd(callback: (dragId: string) => void): () => void {
    return createIpcListener(DRAG_END, callback)
  },

  /** Subscribe to native-fullscreen state changes. Fires with the new boolean
   *  whenever any Cate window enters or leaves macOS native fullscreen. */
  onFullscreenChange(callback: (isFullscreen: boolean) => void): () => void {
    const listener = (_event: Electron.IpcRendererEvent, value: boolean): void => {
      callback(Boolean(value))
    }
    ipcRenderer.on(WINDOW_FULLSCREEN_STATE, listener)
    return () => { ipcRenderer.removeListener(WINDOW_FULLSCREEN_STATE, listener) }
  },

  /** Subscribe to workspace.json external-edit state. Fires whenever a project's
   *  on-disk workspace file diverges from what Cate last wrote (edited
   *  externally) or comes back in sync after a reload. */
  onWorkspaceUpgraded(callback: (payload: { workspaceId: string; name?: string; findings?: import('../shared/workspaceDiagnostics').WorkspaceFinding[]; version?: number; unresolved?: number; recovery?: string; issues: string[] }) => void): () => void {
    return createIpcListener(WORKSPACE_UPGRADED, callback)
  },
  onWorkspaceExternalEdit(callback: (payload: { rootPath: string }) => void): () => void {
    return createIpcListener(WORKSPACE_EXTERNAL_EDIT, callback)
  },

  onServedSettingsChanged(callback: (event: { serverId: string }) => void): () => void {
    return createIpcListener(SERVED_SETTINGS_CHANGED, callback)
  },
  onSavedLayoutsChanged(callback: (event: { runtimeId?: string }) => void): () => void {
    return createIpcListener(SAVED_LAYOUTS_CHANGED, callback)
  },
  onProjectTrustChanged(callback: () => void): () => void {
    return createIpcListener(PROJECT_TRUST_CHANGED, callback)
  },
  onControlChanged(callback: (event: import('../shared/types').WorkspaceControlEvent) => void): () => void {
    return createIpcListener(CONTROL_CHANGED, callback)
  },
  onControlNudge(callback: (event: { workspaceId: string }) => void): () => void {
    return createIpcListener(CONTROL_NUDGE, callback)
  },
  onServedBrowserEvent(callback: (event: { panelId: string; kind: string; seq?: number; width?: number; height?: number; event?: unknown }, bin?: Uint8Array) => void): () => void {
    return createIpcListener(SERVED_BROWSER_EVENT, callback)
  },
  onFileDownloadState(callback: (state: import('../shared/types').FileDownloadState) => void): () => void {
    return createIpcListener(FILE_DOWNLOAD_STATE, callback)
  },
  onLayoutChanged(callback: (change: import('../shared/layoutIntents').LayoutChangeEvent) => void): () => void {
    return createIpcListener(LIVE_LAYOUT_CHANGED, callback)
  },

  // ---------------------------------------------------------------------------
  // Dock window management
  // ---------------------------------------------------------------------------

  onDockWindowInit(callback: (payload: unknown) => void): () => void {
    return createIpcListener(DOCK_WINDOW_INIT, callback)
  },

  onDockWindowFlushSync(callback: () => void): () => void {
    return createIpcListener(DOCK_WINDOW_FLUSH_SYNC, callback)
  },

  dockWindowFlushSyncDone(): void {
    ipcRenderer.send(DOCK_WINDOW_FLUSH_SYNC_DONE)
  },

  // ---------------------------------------------------------------------------
  // Cross-window panel discovery
  // ---------------------------------------------------------------------------

  onWindowPanelsChanged(callback: (panels: unknown[]) => void): () => void {
    return createIpcListener(WINDOW_PANELS_CHANGED, callback)
  },

  onRevealPanelInWindow(callback: Parameters<ElectronAPI['onRevealPanelInWindow']>[0]): () => void {
    return createIpcListener(REVEAL_PANEL_IN_WINDOW, callback)
  },

  onClosePanelInWindow(callback: (panelId: string) => void): () => void {
    return createIpcListener(CLOSE_PANEL_IN_WINDOW, callback)
  },

  reportWindowLoading(state: WindowLoading): void {
    ipcRenderer.send(WINDOW_LOADING_REPORT, state)
  },

  onOtherWindowsLoading(callback: (state: WindowLoading) => void): () => void {
    return createIpcListener(WINDOW_LOADING_OTHERS, callback)
  },

  onReloadPanelInWindow(callback: (panelId: string) => void): () => void {
    return createIpcListener(RELOAD_PANEL_IN_WINDOW, callback)
  },

  // ---------------------------------------------------------------------------
  // Cross-window drag coordination
  // ---------------------------------------------------------------------------

  onCrossWindowDragUpdate(callback: (screenPos: unknown, snapshot: unknown, dragId: unknown) => void): () => void {
    return createIpcListener(CROSS_WINDOW_DRAG_UPDATE, callback)
  },

  // ---------------------------------------------------------------------------
  // Workspace management (main process is source of truth)
  // ---------------------------------------------------------------------------

  onRuntimeStatus(callback: (event: unknown) => void): () => void {
    return createIpcListener(RUNTIME_STATUS, callback)
  },

  onServerSignInState(callback: (event: unknown) => void): () => void {
    return createIpcListener(SERVER_SIGN_IN_STATE, callback)
  },

  onServerWorkspacesClose(callback: (event: unknown) => void): () => void {
    return createIpcListener(SERVER_WORKSPACES_CLOSE, callback)
  },

  onWorkspaceChanged(callback: (workspaces: unknown[], originWindowId: number | null) => void): () => void {
    return createIpcListener(WORKSPACE_CHANGED, callback)
  },

  // ---------------------------------------------------------------------------
  // File drag-and-drop helpers
  // ---------------------------------------------------------------------------

  /** Get the absolute file path for a File object from an OS drag-and-drop. */
  getPathForFile(file: File): string {
    return webUtils.getPathForFile(file)
  },

  // ---------------------------------------------------------------------------
  // Menu actions (main -> renderer)
  // ---------------------------------------------------------------------------

  /** Pop the native submenu of top-level item `index` at window-relative (x, y)
   *  — directly below its label in the title bar. */
  popupAppMenu(index: number, x: number, y: number): Promise<void> {
    return ipcRenderer.invoke(MENU_POPUP_BAR_ITEM, { index, x, y })
  },

  onKeepRunningSetup(callback: () => void): () => void {
    return createIpcListener(MENU_KEEP_RUNNING_SETUP, callback)
  },
  keepRunningSetupWanted(): Promise<boolean> {
    return ipcRenderer.invoke(MENU_KEEP_RUNNING_SETUP_WANTED)
  },
  onMenuOpenSettings(callback: () => void): () => void {
    return createIpcListener(MENU_OPEN_SETTINGS, callback)
  },

  onMenuTriggerAction(callback: (action: string) => void): () => void {
    return createIpcListener(MENU_TRIGGER_ACTION, callback)
  },

  onMenuLoadLayout(callback: (name: string) => void): () => void {
    return createIpcListener(MENU_LOAD_LAYOUT, callback)
  },

  onBrowserShortcut(callback: (action: string) => void): () => void {
    return createIpcListener(BROWSER_SHORTCUT, callback)
  },
  onBrowserViewEvent(callback: (payload: import('../shared/electron-api').BrowserViewEvent) => void) {
    const listener = (_event: Electron.IpcRendererEvent, payload: unknown) => callback(payload as any)
    ipcRenderer.on(BROWSER_VIEW_EVENT, listener)
    return () => ipcRenderer.removeListener(BROWSER_VIEW_EVENT, listener)
  },

  onBrowserHistoryChanged(callback: () => void): () => void {
    return createIpcListener(BROWSER_HISTORY_CHANGED, callback)
  },

  onBrowserBookmarksChanged(callback: () => void): () => void {
    return createIpcListener(BROWSER_BOOKMARKS_CHANGED, callback)
  },

  // ---------------------------------------------------------------------------
  // Post-update changelog + feedback prompt
  // ---------------------------------------------------------------------------

  onUpdateStatus(callback: (status: UpdateStatus) => void): () => void {
    return createIpcListener(UPDATE_STATUS, callback)
  },

  onSleepOffer(callback: (requestId: number) => void): () => void {
    return createIpcListener(SERVER_SLEEP_OFFER_SHOW, callback)
  },

  onFeedbackPrompt(callback: (payload: { fromVersion: string; toVersion: string }) => void): () => void {
    return createIpcListener(ANALYTICS_FEEDBACK_PROMPT, callback)
  },

  dismissFeedback(method: string): void {
    ipcRenderer.send(ANALYTICS_FEEDBACK_DISMISS, method)
  },

  trackLinkClick(link: string): void {
    ipcRenderer.send(ANALYTICS_LINK_CLICK, link)
  },

  trackFeatureUsed(feature: string, props?: Record<string, string | number | boolean>): void {
    ipcRenderer.send(ANALYTICS_TRACK_USAGE, { feature, props })
  },

  openExternalUrl(url: string): void {
    ipcRenderer.send(OPEN_EXTERNAL_URL, url)
  },

  // ---------------------------------------------------------------------------
  // Pi agent
  // ---------------------------------------------------------------------------

  agentUiResponse(panelId: string, response: unknown): void {
    ipcRenderer.send(CODING_UI_RESPONSE, panelId, response)
  },

  onAgentFilesChanged(callback: (event: import('../shared/types').AgentFilesChangedEvent) => void): () => void {
    return createIpcListener(AGENT_FILES_CHANGED, callback)
  },

  onAgentEvent(callback: (envelope: unknown) => void): () => void {
    return createIpcListener(CODING_EVENT, callback)
  },

  // ---------------------------------------------------------------------------
  // Pi auth / providers
  // ---------------------------------------------------------------------------

  onAuthOAuthEvent(callback: (providerId: string, event: unknown) => void): () => void {
    return createIpcListener(AUTH_OAUTH_EVENT, callback)
  },

  onAuthChanged(callback: () => void): () => void {
    return createIpcListener(AUTH_CHANGED, callback)
  },

  onVoiceKeyStatusChanged(callback: (status: import('../shared/voice').SpeechKeyStatus) => void) {
    return createIpcListener(VOICE_KEY_STATUS_CHANGED, callback)
  },

  onVoiceWords(callback: (words: import('../shared/voice').SpeechWords) => void) {
    return createIpcListener(VOICE_WORDS, callback)
  },

  // ---------------------------------------------------------------------------
  // Extensions
  // ---------------------------------------------------------------------------

  /** Fired (broadcast) whenever the known/enabled extension set changes. */
  onExtensionsChanged(callback: Parameters<ElectronAPI['onExtensionsChanged']>[0]): () => void {
    return createIpcListener(EXTENSIONS_CHANGED, callback)
  },

  // Installed extensions and their items (Extensions stage 3)
  extensionInstalled: () => ipcRenderer.invoke(EXTENSION_INSTALLED),
  extensionTransfer: makeInvoker<'extensionTransfer'>(EXTENSION_TRANSFER),
  extensionRemove: (extensionId: string) => ipcRenderer.invoke(EXTENSION_REMOVE, extensionId),
  extensionEdit: (extensionId: string, edit: { name?: string; icon?: string | null; whenToUse?: string }) => ipcRenderer.invoke(EXTENSION_EDIT, { extensionId, edit }),
  extensionApprovals: () => ipcRenderer.invoke(EXTENSION_APPROVALS),
  extensionApprovalAnswer: (requestId: string, answer: 'install' | 'not-now', workspaceId?: string) => ipcRenderer.invoke(EXTENSION_APPROVAL_ANSWER, { requestId, answer, ...(workspaceId ? { workspaceId } : {}) }),
  extensionItem: (workspaceId: string, itemId: string) => ipcRenderer.invoke(EXTENSION_ITEM, { workspaceId, itemId }),
  extensionItems: (workspaceId: string, extensionId?: string) => ipcRenderer.invoke(EXTENSION_ITEMS, { workspaceId, extensionId }),
  extensionItemAction: (request: Parameters<ElectronAPI['extensionItemAction']>[0]) => ipcRenderer.invoke(EXTENSION_ITEM_ACTION, request),
  onSourceFix: (callback: Parameters<ElectronAPI['onSourceFix']>[0]) => createIpcListener(EXTENSION_SOURCE_FIX,callback),
  onSourceUndoNotice: (callback: Parameters<ElectronAPI['onSourceUndoNotice']>[0]) => createIpcListener(EXTENSION_SOURCE_UNDO,callback),
  onExtensionItemsChanged(callback: Parameters<ElectronAPI['onExtensionItemsChanged']>[0]): () => void {
    return createIpcListener(EXTENSION_ITEMS_CHANGED, callback)
  },
  extensionServedViews: (workspaceId: string) => ipcRenderer.invoke(EXTENSION_SERVED_VIEWS, { workspaceId }),
  onExtensionServedViewsChanged(callback: (payload: { workspaceId?: string; reset?: boolean }) => void): () => void {
    return createIpcListener(EXTENSION_SERVED_VIEWS_CHANGED, callback)
  },
  extensionPanelLog(entry: Parameters<ElectronAPI['extensionPanelLog']>[0]): void {
    ipcRenderer.send(EXTENSION_PANEL_LOG, entry)
  },
  extensionPanelReloadReply(reply: Parameters<ElectronAPI['extensionPanelReloadReply']>[0]): void {
    ipcRenderer.send(EXTENSION_PANEL_RELOAD_REPLY, reply)
  },
  onExtensionPanelReload(callback: Parameters<ElectronAPI['onExtensionPanelReload']>[0]): () => void {
    return createIpcListener(EXTENSION_PANEL_RELOAD, callback)
  },
  onExtensionOpenRequest(callback: Parameters<ElectronAPI['onExtensionOpenRequest']>[0]): () => void {
    return createIpcListener(EXTENSION_OPEN_REQUEST, callback)
  },
  onExtensionFrameTarget(callback: Parameters<ElectronAPI['onExtensionFrameTarget']>[0]): () => void {
    return createIpcListener(EXTENSION_FRAME_TARGET, callback)
  },
  extensionOpenReply(reply: Parameters<ElectronAPI['extensionOpenReply']>[0]): void {
    ipcRenderer.send(EXTENSION_OPEN_REPLY, reply)
  },
  extensionUpgradeFailures: (workspaceId: string) => ipcRenderer.invoke(EXTENSION_UPGRADE_FAILURES, workspaceId),
  extensionUpgradeNoticeShown(workspaceId: string, itemId: string): void {
    ipcRenderer.send(EXTENSION_UPGRADE_NOTICE_SHOWN, { workspaceId, itemId })
  },
  onExtensionUpgradeFailed(callback: Parameters<ElectronAPI['onExtensionUpgradeFailed']>[0]): () => void {
    return createIpcListener(EXTENSION_UPGRADE_FAILED, callback)
  },

  /** A server-backed extension panel unmounted — let main start the grace timer
   *  (fire-and-forget). */
  extensionPanelClosed(args: { extensionId: string; workspaceId: string; panelId: string; mountId?: string }): void {
    ipcRenderer.send(EXTENSION_PANEL_CLOSED, args)
  },

  /** Main forwards a state-mutating cateHost call (editor.openFile,
   *  canvas.createPanel, panel.setTitle) to the owning renderer, which acts and
   *  replies via cateHostActionReply. */
  onCateHostAction(
    callback: (payload: {
      requestId: string
      workspaceId: string
      panelId: string
      extensionId: string
      method: string
      args: unknown
    }) => void,
  ): () => void {
    return createIpcListener(CATE_HOST_FORWARD, callback)
  },

  applyPanelAction(token: string, panelId: string): Promise<boolean> {
    return ipcRenderer.invoke(APPLY_PANEL_ACTION, token, panelId)
  },

  /** Reply to a forwarded cateHost action (fire-and-forget). */
  cateValidatePanelClose(requestId: string, panelIds: string[]): Promise<{ ok: boolean; error?: string }> {
    return ipcRenderer.invoke(CATE_PANEL_CLOSE_VALIDATE, requestId, panelIds)
  },

  cateHostActionReply(payload: { requestId: string; ok: boolean; result?: unknown; error?: string }): void {
    ipcRenderer.send(CATE_HOST_FORWARD_REPLY, payload)
  },

})
import { INTERRUPT_OPEN_TOOL_FILE, INTERRUPT_SUGGESTED_FILES, INTERRUPT_VALIDATE_TOOL, INTERRUPT_DRAFT, INTERRUPT_STATE, INTERRUPT_RESPOND, INTERRUPT_CLEAR, NEEDS_YOU_DISMISS, NEEDS_YOU_DISMISSED, AGENT_CLEAR_QUESTION, LOCK_STATE, TEAM_STATE, TEAM_SPAWN_OPTIONS, TEAM_SPAWN, PANEL_TAKE_OVER, WORKER_PANEL_RESTORE } from '../shared/ipc-channels'

import { AGENT_SET_GOAL, PAUSE_SET, PAUSE_STATE } from '../shared/ipc-channels'
