import { createResearchGrants } from './browser/researchGrants'
import { remoteBrowserStoresOnDisk } from './browser/remoteStores'
import path from 'path'
// =============================================================================
// Settings store and session persistence.
//
// AppSettings live in settings.json (see ./settingsFile). The workspace/session
// state — recent projects, sidebar session, remote workspaces, saved layouts —
// lives in dedicated hand-editable JSON files (see ./workspaceStateStore).
// =============================================================================

import { SAVED_LAYOUTS_CHANGED, SETTINGS_LAUNCH_GPU } from '../shared/ipc-channels'
import { ipcMain, app, nativeTheme, session, BrowserWindow } from 'electron'
import log from './logger'
import { getActiveMainWindow, getWindowType, listWindows, mainWorkspaceOwner, windowFromEvent } from './windowRegistry'
import { onWorkspaceClosed } from './workspaceClosed'
import { isPlainObject } from './jsonUtils'
import { createJsonStateFile } from './jsonStateFile'
import {
  SETTINGS_GET,
  SETTINGS_SET,
  SETTINGS_GET_ALL,
  SETTINGS_RESET,
  SETTINGS_OPEN_IN_EDITOR,
  SETTINGS_RELOADED,
  BOOT_SNAPSHOT_WRITE,
  PROJECT_TRUST_GET,
  PROJECT_TRUST_SET,
  SIDEBAR_SESSION_GET,
  SIDEBAR_SESSION_SET,
  SESSION_FOLDERLESS_KEEP,
  SESSION_FOLDERLESS_TAKE,
  NAV_SIDEBAR_GET,
  NAV_SIDEBAR_SET,
  NAV_SIDEBAR_CHANGED,
  LAYOUT_SAVE,
  LAYOUT_LIST,
  MENU_SHORTCUTS_SHOWN,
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
} from '../shared/ipc-channels'
import type { AppSettings, SidebarSession, SessionSnapshot } from '../shared/types'

/** The main window's workspaces with no folder (SESSION_FOLDERLESS_KEEP). */
const keptFolderless = new Map<string, SessionSnapshot>()
onWorkspaceClosed(id => keptFolderless.delete(id))
import type { NavSidebarState } from '../shared/navSidebar'
import {
  BROWSER_PARTITION,
  RESEARCH_PARTITION,
  RESEARCH_CLEAR_STORAGES,
  type BrowserResearchClearReport,
} from '../shared/browserPartition'
import { broadcastToAll, broadcastToAllExcept } from './windowRegistry'
import {
  loadSettingsSync,
  getSetting as getSettingFromFile,
  getAllSettings,
  setSetting as setSettingInFile,
  resetSetting as resetSettingInFile,
  resetAllSettings,
  ensureSettingsFile,
  startWatching as startSettingsWatch,
} from './settingsFile'
import {
  getTrustedProjects,
  setProjectTrusted,
  getSidebarSession,
  setSidebarSession,
  getNavSidebar,
  setNavSidebar,
  saveLayout,
  listLayoutNames,
  loadLayout,
  deleteLayout,
  startWatchingWorkspaceState,
} from './workspaceStateStore'
import {
  recordBrowserVisit,
  getBrowserHistory,
  queryBrowserHistory,
  removeBrowserHistoryEntry,
  clearBrowserHistory,
  getBookmarks,
  addBookmark,
  removeBookmark,
  startWatchingBrowserState,
} from './browserStateStore'
import { grantFileAccess } from './ipc/pathValidation'
import { recordPersistentGrant } from './grantedPathStore'
import { bootSnapshotChange, computeThemeBootFields, type ThemeBootFields } from './themeBootCache'
import { refreshAboutWindowTheme } from './windows/aboutWindow'

const savedLayoutsListeners = new Set<() => void>()

/** This app's saved layouts, for the join channel's `savedLayouts` service
 *  (Always-On Server REQ-022 AC1): saved as from this app's own window, its
 *  Layouts menu refreshed, and every joined screen told. */
export const savedLayoutsHere = {
  list: (): string[] => listLayoutNames(),
  load: (name: string): unknown => loadLayout(name),
  // A screen's change: this app's own windows list again too.
  save(name: string, layout: unknown): void { void pushLayoutNamesToMenu(saveLayout(name, layout)); broadcastToAll(SAVED_LAYOUTS_CHANGED, {}) },
  delete(name: string): void { void pushLayoutNamesToMenu(deleteLayout(name)); broadcastToAll(SAVED_LAYOUTS_CHANGED, {}) },
  subscribe(listener: () => void): () => void {
    savedLayoutsListeners.add(listener)
    return () => { savedLayoutsListeners.delete(listener) }
  },
}

/** Push saved-layout names to the native Layouts menu. Imported lazily so the
 *  static module graph (and anything that pulls in ./store, e.g. terminal IPC)
 *  doesn't drag in ./menu → ./auto-updater at load time. */
async function pushLayoutNamesToMenu(names: string[]): Promise<void> {
  // Joined screens hear of every change of this app's saved layouts (REQ-022 AC1).
  for (const listener of savedLayoutsListeners) {
    try { listener() } catch (err) { log.warn('Saved layouts listener failed: %O', err) }
  }
  await showLayoutNamesInMenu(names)
}

async function showLayoutNamesInMenu(names: string[]): Promise<void> {
  try {
    const { setLayoutNames } = await import('./menu')
    setLayoutNames(names)
  } catch (err) {
    log.warn('Layout menu update failed: %O', err)
  }
}

/** A speech chain written from a window or a screen is the person's choice: from then on the
 *  first service set up never replaces it (Voice Models Plan §7, Decision 6). Main's own
 *  rewrite (`adoptFirstSpeechService`) goes through `setSettingsFromMain` and leaves it. */
function markSpeechChainChosen(key: keyof AppSettings): void {
  if (key === 'voiceSpeechChain' && !getSettingFromFile('voiceSpeechChainChosen')) setSettingInFile('voiceSpeechChainChosen', true)
}

/**
 * Apply the main-process side effects of a single settings change. Shared by
 * the renderer-driven SETTINGS_SET path and the external-file-edit watcher so a
 * value changed by hand-editing settings.json behaves exactly like one changed
 * through the UI (live file-exclusion refresh, Sentry toggle, etc.).
 *
 * The settingsStore projection is handled separately by `broadcastSettingsReloaded`
 * (the single SETTINGS_RELOADED funnel); this function only runs the per-key
 * native/daemon side effects.
 */
async function applySettingSideEffect(key: keyof AppSettings, value: unknown): Promise<void> {
  if (key === 'optimizationCapture') {
    const { configureOptimizationCapture } = await import('./journal/captureRuntime')
    await configureOptimizationCapture(getSettingFromFile('optimizationCapture'))
    const { rebuildApplicationMenu } = await import('./menu')
    rebuildApplicationMenu()
  }
  // The server switch (Always-On Server REQ-029): joined screens let go and the
  // keep-awake hold re-read at once (index.ts listens), and the app menu's
  // second quit shown or hidden.
  if (key === 'acceptConnections') {
    try {
      const { serveSwitchChanged } = await import('./serve/serveSwitch')
      serveSwitchChanged()
      const { rebuildApplicationMenu } = await import('./menu')
      rebuildApplicationMenu()
    } catch (err) {
      log.warn('Server switch change failed: %O', err)
    }
  }
  if (key === 'customShortcuts') {
    try {
      const { rebuildApplicationMenu } = await import('./menu')
      rebuildApplicationMenu()
    } catch (err) {
      log.warn('Native shortcut menu rebuild failed: %O', err)
    }
  }
  // Push the idle-suspend toggle to EVERY connected runtime daemon, each of
  // which gated its idle scanner once at launch — toggling otherwise needs a
  // reconnect. (POSIX-only inside the daemon; a win32 host ignores it.)
  if (key === 'autoSuspendIdleTerminals') {
    try {
      const { runtimes } = await import('./runtime/runtimeManager')
      for (const id of runtimes.connectedIds()) {
        runtimes.resolve(id).setIdleSuspend(value !== false).catch(() => {})
      }
    } catch (err) {
      log.warn('Runtime idle-suspend forward failed: %O', err)
    }
  }
  // Re-point the auto-updater channel when the beta opt-in flips, and re-check
  // immediately. Dynamic import keeps ./auto-updater (and electron-updater) out
  // of ./store's static graph — auto-updater imports ./store, so a static import
  // here would form a cycle.
  if (key === 'betaUpdatesEnabled') {
    try {
      const { setBetaUpdatesEnabled } = await import('./auto-updater')
      setBetaUpdatesEnabled(value !== false)
    } catch (err) {
      log.warn('Beta-updates live-toggle failed: %O', err)
    }
  }
}

// ---------------------------------------------------------------------------
// Synchronous settings access — settings live in settings.json, loaded
// synchronously at startup (see ./settingsFile) so the main process can read
// them before any window is constructed. These thin re-exports keep the
// historical `./store` import surface for existing callers.
// ---------------------------------------------------------------------------

/** Load settings.json synchronously. Safe to call once at startup. */
export function loadSettingsSyncFromDisk(): void {
  loadSettingsSync()
}

export function getSettingSync<K extends keyof AppSettings>(key: K): AppSettings[K] {
  return getSettingFromFile(key)
}

/** Persist a settings patch from the main process — updates settings.json
 *  (the source of truth) and runs each key's side effects. Used by main-driven
 *  flows like first-run telemetry consent. getSettingSync() reflects the change
 *  immediately since settingsFile holds the authoritative in-memory copy. */
export async function setSettingsFromMain(patch: Partial<AppSettings>): Promise<void> {
  let changed = false
  for (const [k, v] of Object.entries(patch)) {
    const key = k as keyof AppSettings
    if (setSettingInFile(key, v as never)) {
      await applySettingSideEffect(key, v)
      changed = true
    }
  }
  // Project main-driven changes (e.g. first-run telemetry consent) to every
  // window's settingsStore through the same funnel.
  if (changed) broadcastSettingsReloaded()
}

// ---------------------------------------------------------------------------
// Boot snapshot — minimal JSON read synchronously at launch so the main
// process can construct the BrowserWindow with saved bounds + theme color
// before the much larger settings / session JSON is parsed. Lives at
// `<userData>/boot.json`.
// ---------------------------------------------------------------------------

export interface BootSnapshot {
  geometry?: { x: number; y: number; width: number; height: number }
  theme?: string
  backgroundColor?: string
  // Desired native window appearance for the active theme. Drives
  // nativeTheme.themeSource so native chrome (menus, scrollbars, the window
  // backdrop) matches the theme's dark/light instead of the OS. 'system' tracks
  // the OS.
  appearance?: 'dark' | 'light' | 'system'
  lastWorkspaceId?: string
  /** The joined workspace in front when a theme was last shown (Always-On Server GAP-034). */
  front?: string
  /** Per joined workspace: the server's theme last shown for it, painted first at a cold start. */
  joinedThemes?: Record<string, ThemeBootFields>
}

// Backed by the shared jsonStateFile store, which gives boot.json everything the
// hand-rolled writer here used to lack: corrupt-file quarantine on load and a
// sync flush for will-quit (a geometry/theme write inside the debounce window
// used to be lost on quit). Sync load + debounced serialized atomic writes come
// with it. The in-memory copy is authoritative, so partial writes from the
// several sources (settings theme cache, windowFactory geometry, the renderer's
// BOOT_SNAPSHOT_WRITE) merge in memory instead of read-modify-writing the disk.
const bootFile = createJsonStateFile<BootSnapshot>({
  filename: 'boot.json',
  defaults: {},
  normalize: (parsed) => (isPlainObject(parsed) ? (parsed as BootSnapshot) : {}),
})

/** Read the boot snapshot synchronously. `{}` when absent/corrupt. */
export function readBootSnapshot(): BootSnapshot {
  return bootFile.get()
}

/** Merge `partial` into the current boot snapshot (debounced atomic write). */
export function writeBootSnapshot(partial: Partial<BootSnapshot>): void {
  bootFile.update((current) => ({ ...current, ...partial }))
}

/** Flush a pending debounced boot.json write synchronously (quit path). */
export function flushBootSnapshotSync(): void {
  bootFile.flushPendingWritesSync()
}

/**
 * Rebuild boot.json's theme cache (theme / backgroundColor / appearance) from
 * the authoritative settings, and apply the appearance to the live app. boot.json
 * is a pure cache of the active theme — rebuilding it in main whenever settings
 * change (UI write OR external file edit) keeps it fresh even when the renderer
 * never gets a chance to push (e.g. a hand-edit of activeThemeId), so the next
 * cold launch never flashes a stale color. Geometry / lastWorkspaceId in boot.json
 * are owned elsewhere and preserved by the merge in flushBootSnapshot.
 */
function rebuildBootThemeCache(): void {
  const fields = computeThemeBootFields(getAllSettings())
  writeBootSnapshot(fields)
  // Drive the app-wide native appearance immediately so live windows track the
  // theme's dark/light without waiting for the next launch (NSApplication.appearance
  // is global, so one assignment covers every window).
  try {
    nativeTheme.themeSource = fields.appearance
  } catch (err) {
    log.warn('Native appearance update failed: %O', err)
  }
  refreshAboutWindowTheme()
}

/**
 * The single funnel for propagating a settings change to every window. Broadcasts
 * the full settings as SETTINGS_RELOADED so each window's settingsStore is a pure
 * projection of the main file (no per-window drift), and rebuilds the boot theme
 * cache. Called by SETTINGS_SET, SETTINGS_RESET, and the external-edit watcher.
 */
function broadcastSettingsReloaded(): void {
  broadcastToAll(SETTINGS_RELOADED, getAllSettings())
  rebuildBootThemeCache()
  for (const listener of settingsListeners) {
    try { listener() } catch (err) { log.warn('Settings listener failed: %O', err) }
  }
}

const settingsListeners = new Set<() => void>()

/** Tells the settings listeners of a change kept outside settings.json (another platform's shortcuts). */
export function tellSettingsListeners(): void {
  for (const listener of settingsListeners) {
    try { listener() } catch (err) { log.warn('Settings listener failed: %O', err) }
  }
}

/** Told after every change of this app's settings, from a window, a joined
 *  screen or a hand edit (the joined screens' `settings` service, REQ-026). */
export function subscribeSettingsChanged(listener: () => void): () => void {
  settingsListeners.add(listener)
  return () => { settingsListeners.delete(listener) }
}

/** One setting changed from a joined screen (Always-On Server REQ-026 AC1):
 *  saved here with its side effects, as a change in a window is. False when
 *  the value is refused. */
export async function setSettingFromScreen(key: keyof AppSettings, value: unknown): Promise<boolean> {
  if (!setSettingInFile(key, value as never)) return false
  markSpeechChainChosen(key)
  await applySettingSideEffect(key, value)
  broadcastSettingsReloaded()
  return true
}


export function registerHandlers(): void {
  ipcMain.handle(SETTINGS_LAUNCH_GPU, () => app.commandLine.hasSwitch('disable-gpu-rasterization'))
  // Settings — backed by settings.json (see ./settingsFile). The file is the
  // source of truth; these handlers read/write it and fan out side effects.
  ipcMain.handle(SETTINGS_GET, async (_event, key: keyof AppSettings) => {
    return getSettingFromFile(key)
  })

  ipcMain.handle(
    SETTINGS_SET,
    async (_event, key: keyof AppSettings, value: unknown) => {
      if (!setSettingInFile(key, value as never)) return
      markSpeechChainChosen(key)
      await applySettingSideEffect(key, value)
      // Single funnel: project the new settings to every window's settingsStore
      // (so multi-window copies never drift) and refresh the boot theme cache.
      broadcastSettingsReloaded()
    },
  )

  ipcMain.handle(SETTINGS_GET_ALL, async () => {
    return getAllSettings()
  })

  ipcMain.handle(SETTINGS_RESET, async (_event, key?: keyof AppSettings) => {
    if (key) {
      resetSettingInFile(key)
      await applySettingSideEffect(key, getSettingFromFile(key))
    } else {
      resetAllSettings()
      await applySettingSideEffect('acceptConnections', getSettingFromFile('acceptConnections'))
    }
    broadcastSettingsReloaded()
  })

  // Grant the calling window read+write access to settings.json and return its
  // path so the renderer can open it in an editor panel (VS Code's "Open
  // Settings (JSON)"). The path is computed here in main — never supplied by the
  // renderer — so this does not widen the renderer's filesystem reach beyond
  // this one app-owned file. The grant is persisted so a restored editor panel
  // pointing at settings.json keeps working across launches.
  ipcMain.handle(SETTINGS_OPEN_IN_EDITOR, async (event) => {
    const filePath = await ensureSettingsFile()
    const win = windowFromEvent(event)
    if (!win) return filePath
    try {
      const safePath = await grantFileAccess(win.id, filePath)
      await recordPersistentGrant(safePath)
      // Grant every currently-open window too, so a panel dragged to another
      // window keeps access (mirrors the Save-As grant fan-out).
      for (const other of listWindows()) {
        if (other.id === win.id) continue
        try { await grantFileAccess(other.id, safePath) } catch { /* best effort */ }
      }
      return safePath
    } catch (err) {
      log.warn('[SETTINGS_OPEN_IN_EDITOR] grant failed: %O', err)
      return filePath
    }
  })

  // React to external edits of settings.json (user editing the file directly):
  // run the same per-key side effects as a UI change, then go through the single
  // funnel so renderers project the new settings and the boot cache refreshes —
  // exactly like a UI-driven change.
  startSettingsWatch((_next, changedKeys) => {
    for (const key of changedKeys) {
      void applySettingSideEffect(key, getSettingFromFile(key))
    }
    broadcastSettingsReloaded()
  })

  // Flush a pending debounced boot.json write before the process exits, so a
  // window move / theme change just before quit survives to the next launch.
  // Registered by boot.json's owner (like extension storage does) rather than
  // shutdown.ts's flush list; will-quit listeners all run synchronously before
  // the hard exit.
  app.on('will-quit', () => flushBootSnapshotSync())

  // Boot snapshot — renderer pushes geometry/theme/etc. updates here. The
  // write is debounced internally; this handler returns immediately.
  ipcMain.handle(BOOT_SNAPSHOT_WRITE, async (event, partial: Partial<BootSnapshot>) => {
    if (!partial || typeof partial !== 'object') return
    writeBootSnapshot(bootSnapshotChange(readBootSnapshot(), partial))
    // The boot snapshot only colors the *next* cold launch. Apply the same
    // background to the live window now so the OS-drawn chrome (native title
    // bar / traffic-light region, and the backdrop shown mid-resize) tracks
    // theme changes immediately — for built-in, new, and user-generated themes
    // alike — instead of lagging until the next relaunch. Scoped to the sender
    // so each window (main + detached panel/dock) updates its own chrome.
    if (typeof partial.backgroundColor === 'string') {
      try {
        windowFromEvent(event)?.setBackgroundColor(partial.backgroundColor)
      } catch (err) {
        log.warn('Live window background update failed: %O', err)
      }
    }
    // Drive the app-wide native appearance from the active theme so the macOS
    // native title bar (native-tabs mode) follows the theme's dark/light. It's
    // global (NSApplication.appearance), so one assignment covers every window.
    if (partial.appearance === 'dark' || partial.appearance === 'light' || partial.appearance === 'system') {
      try {
        nativeTheme.themeSource = partial.appearance
      } catch (err) {
        log.warn('Native appearance update failed: %O', err)
      }
    }
  })

  // Workspace/session state files (recent projects, sidebar, remote workspaces,
  // layouts) — watch the files for external edits, re-pushing the native Layouts
  // menu when layouts.json is hand-edited.
  startWatchingWorkspaceState((names) => { void pushLayoutNamesToMenu(names) })

  // Browser history/bookmarks files — watch for external hand-edits and
  // re-broadcast so open browser panels reflect the change immediately.
  startWatchingBrowserState(() => {
    broadcastToAll(BROWSER_HISTORY_CHANGED)
    broadcastToAll(BROWSER_BOOKMARKS_CHANGED)
  })

  // Workspace trust. Read as a whole list (the renderer caches it once at
  // startup); writes are one explicit user decision at a time.
  ipcMain.handle(PROJECT_TRUST_GET, async () => {
    return getTrustedProjects()
  })

  ipcMain.handle(PROJECT_TRUST_SET, async (_event, locator: string, trusted: boolean) => {
    setProjectTrusted(locator, trusted)
    if (trusted) await (await import('./workspaceManager')).resumeWorkspaceAfterTrust(locator)
    return getTrustedProjects()
  })

  // Sidebar session (workspace order + active workspace, keyed by root path)
  ipcMain.handle(SIDEBAR_SESSION_GET, async () => {
    return getSidebarSession()
  })

  ipcMain.handle(SIDEBAR_SESSION_SET, async (event, session: SidebarSession) => {
    if (windowFromEvent(event)?.id === getActiveMainWindow()?.id && session.selected) setSidebarSession(session)
  })

  // Workspaces with no folder have no file to save to: the main window's latest
  // ones are kept here, in memory only, and handed to the next main window, so
  // Quit and Keep Server Running then Open brings them back (REQ-009 AC7). A
  // full quit forgets them, as before.
  ipcMain.handle(SESSION_FOLDERLESS_KEEP, async (event, snapshots: unknown) => {
    const win = windowFromEvent(event)
    if (!win || getWindowType(win.id) !== 'main' || !Array.isArray(snapshots)) return
    for (const [id] of keptFolderless) {
      if (mainWorkspaceOwner(id) === win.id) keptFolderless.delete(id)
    }
    for (const snapshot of snapshots as SessionSnapshot[]) {
      if (snapshot?.workspaceId && !snapshot.rootPath && mainWorkspaceOwner(snapshot.workspaceId) === win.id) {
        keptFolderless.set(snapshot.workspaceId, snapshot)
      }
    }
  })
  ipcMain.handle(SESSION_FOLDERLESS_TAKE, async (event, options?: { includeUnowned?: boolean; workspaceId?: string }) => {
    const win = windowFromEvent(event)
    if (!win || getWindowType(win.id) !== 'main') return []
    return [...keptFolderless.values()].filter(snapshot => {
      if (!snapshot.workspaceId) return false
      if (options?.workspaceId && snapshot.workspaceId !== options.workspaceId) return false
      const owner = mainWorkspaceOwner(snapshot.workspaceId)
      return owner === win.id || (owner === undefined && options?.includeUnowned)
    })
  })

  // Left sidebar sections, width and hidden list; normalized on the way in.
  ipcMain.handle(NAV_SIDEBAR_GET, async () => getNavSidebar())
  ipcMain.handle(NAV_SIDEBAR_SET, async (event, nav: unknown) => {
    const before = getNavSidebar().hidden.join(',')
    setNavSidebar(nav as NavSidebarState)
    // Every window keeps its own copy and saves it whole: the others take this
    // one, so their next save does not put back what it just changed (a sort, a section).
    broadcastToAllExcept(windowFromEvent(event)?.id ?? -1, NAV_SIDEBAR_CHANGED, getNavSidebar())
    // The View menu ticks the shown sections.
    if (getNavSidebar().hidden.join(',') !== before) {
      try { (await import('./menu')).rebuildApplicationMenu() } catch (err) { log.warn('Menu rebuild failed: %O', err) }
    }
  })

  // Layouts
  // A joined workspace in front (`workspaceId`): its server's one list (REQ-022 AC1,
  // serve/joinedLayouts.ts); otherwise this computer's.
  const servedLayouts = async (workspaceId: unknown) => {
    if (typeof workspaceId !== 'string' || !workspaceId) return null
    const { savedLayoutsRoute } = await import('./serve/joinedLayouts')
    return savedLayoutsRoute(workspaceId)
  }
  ipcMain.handle(LAYOUT_SAVE, async (_event, name: string, layout: unknown, workspaceId?: unknown) => {
    const served = await servedLayouts(workspaceId)
    if (served) { await served.save(name, layout); return }
    const names = saveLayout(name, layout)
    void pushLayoutNamesToMenu(names)
  })

  ipcMain.handle(LAYOUT_LIST, async (event, workspaceId?: unknown) => {
    const served = await servedLayouts(workspaceId)
    const names = served ? await served.list() : listLayoutNames()
    // The native Layouts menu is one per app: it shows the list of the focused
    // window's front workspace, which asks whenever that changes.
    if (BrowserWindow.fromWebContents(event.sender)?.isFocused()) void showLayoutNamesInMenu(names)
    return names
  })

  // The native menu's shortcuts follow the focused window's front workspace (GAP-034).
  ipcMain.handle(MENU_SHORTCUTS_SHOWN, async (event, shortcuts?: unknown) => {
    if (!BrowserWindow.fromWebContents(event.sender)?.isFocused()) return
    const { setMenuShortcuts } = await import('./menu')
    setMenuShortcuts(shortcuts ?? null)
  })

  ipcMain.handle(LAYOUT_LOAD, async (_event, name: string, workspaceId?: unknown) => {
    const served = await servedLayouts(workspaceId)
    return served ? served.load(name) : loadLayout(name)
  })

  ipcMain.handle(LAYOUT_DELETE, async (_event, name: string, workspaceId?: unknown) => {
    const served = await servedLayouts(workspaceId)
    if (served) { await served.delete(name); return }
    const names = deleteLayout(name)
    void pushLayoutNamesToMenu(names)
  })

  // Seed the native Layouts menu with whatever is already saved.
  void pushLayoutNamesToMenu(listLayoutNames())

  // Browser history + bookmarks (global). Mutations broadcast a "changed" event
  // to every window so all browser panels (and detached windows) stay consistent.
  ipcMain.handle(BROWSER_HISTORY_RECORD, async (_event, url: string, title: string) => {
    recordBrowserVisit(url, title)
    broadcastToAll(BROWSER_HISTORY_CHANGED)
  })

  ipcMain.handle(BROWSER_HISTORY_GET, async () => {
    return getBrowserHistory()
  })

  ipcMain.handle(BROWSER_HISTORY_QUERY, async (_event, query: string, limit: number) => {
    return queryBrowserHistory(query, limit ?? 8)
  })

  ipcMain.handle(BROWSER_HISTORY_REMOVE, async (_event, url: string) => {
    removeBrowserHistoryEntry(url)
    broadcastToAll(BROWSER_HISTORY_CHANGED)
  })

  ipcMain.handle(BROWSER_HISTORY_CLEAR, async () => {
    clearBrowserHistory()
    broadcastToAll(BROWSER_HISTORY_CHANGED)
  })

  ipcMain.handle(BROWSER_BOOKMARKS_GET, async () => {
    return getBookmarks()
  })

  ipcMain.handle(BROWSER_BOOKMARKS_ADD, async (_event, url: string, title: string) => {
    addBookmark(url, title)
    broadcastToAll(BROWSER_BOOKMARKS_CHANGED)
  })

  ipcMain.handle(BROWSER_BOOKMARKS_REMOVE, async (_event, url: string) => {
    removeBookmark(url)
    broadcastToAll(BROWSER_BOOKMARKS_CHANGED)
  })

  const researchGrants = createResearchGrants(session.fromPartition(RESEARCH_PARTITION))
  ipcMain.handle(BROWSER_RESEARCH_GRANTS, () => researchGrants.list())
  ipcMain.handle(BROWSER_CLEAR_RESEARCH_SITE, (_event, args: { host: string }) => researchGrants.clearResearchSite(args.host))

  // Clear browsing data: wipe the shared browser session's cookies/cache/storage
  // (logs the user out of sites) plus the global history. Bookmarks are kept.
  // Remote servers' signed-in stores are cleared too (REQ-016).
  ipcMain.handle(BROWSER_CLEAR_DATA, async () => {
    const remote = remoteBrowserStoresOnDisk(path.join(app.getPath('userData'), 'Partitions'))
    for (const partition of [BROWSER_PARTITION, ...remote.signedIn]) {
      const ses = session.fromPartition(partition)
      try {
        await ses.clearStorageData()
        await ses.clearCache()
      } catch (err) {
        log.warn('[browser] clear data failed for %s: %O', partition, err)
      }
    }
    clearBrowserHistory()
    broadcastToAll(BROWSER_HISTORY_CHANGED)
  })

  // Clear the research jar and nothing else (REQ-030). Deliberately narrower
  // than BROWSER_CLEAR_DATA above: the authenticated jar's logins are the thing
  // the two-jar split exists to protect, and history is not jar-scoped, so
  // neither is touched. The partition name comes from the shared constant the
  // renderer opens the jar with — a second literal here could drift and wipe
  // the wrong session.
  ipcMain.handle(BROWSER_CLEAR_RESEARCH_DATA, async (): Promise<BrowserResearchClearReport> => {
    const ses = session.fromPartition(RESEARCH_PARTITION)
    let cookies = 0
    try {
      cookies = (await ses.cookies.get({})).length
      await ses.clearStorageData({ storages: [...RESEARCH_CLEAR_STORAGES] })
      await ses.clearCache()
    } catch (err) {
      log.warn('[browser] clear research data failed: %O', err)
    }
    // Remote servers' research stores too (REQ-016); the report stays about the local jar.
    for (const partition of remoteBrowserStoresOnDisk(path.join(app.getPath('userData'), 'Partitions')).research) {
      const remote = session.fromPartition(partition)
      try {
        await remote.clearStorageData({ storages: [...RESEARCH_CLEAR_STORAGES] })
        await remote.clearCache()
      } catch (err) {
        log.warn('[browser] clear research data failed for %s: %O', partition, err)
      }
    }
    return {
      partition: RESEARCH_PARTITION,
      cookies,
      cleared: [...RESEARCH_CLEAR_STORAGES, 'cache'],
    }
  })
}
