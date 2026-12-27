import { shortcutAccelerator } from '../shared/shortcutPlatform'
// =============================================================================
// Application menu — standard macOS menu bar
// =============================================================================

import { BRAND } from '../shared/brand'
import { t } from '../shared/i18n'
import { shortcutLabel } from '../shared/i18n/labels'
import { BrowserWindow, Menu, shell, app, webContents } from 'electron'
import { MENU_KEEP_RUNNING_SETUP, MENU_OPEN_SETTINGS, MENU_TRIGGER_ACTION, MENU_LOAD_LAYOUT, BROWSER_SHORTCUT } from '../shared/ipc-channels'
import {
  detectShortcutPlatform,
  resolveShortcuts,
  type MenuActionId,
  type BrowserShortcutAction,
  type ShortcutAction,
  type ShortcutPlatform,
  storedShortcut,
} from '../shared/types'
import { checkForUpdatesManually } from './auto-updater'
import { getActiveMainWindow, getFocusedWindow, sendToWindow, windowForRenderer } from './windowRegistry'
import { revealWindow } from './windows/reveal'
import { showAboutWindow } from './windows/aboutWindow'
import { openThirdPartyNotices } from './thirdPartyNotices'
import { getSetting } from './settingsFile'
import { flagKeyEnabled, onServedCaptureChange } from './journal/servedFlagKey'
import { FORWARDED_ACTIONS } from '../shared/shortcutPlatform'
import { getNavSidebar } from './workspaceStateStore'
import { routePdfPagesZoom } from './windows/pdfPagesWindow'
import { RELEASE_SERVICES_ENABLED } from '../shared/localBuild'
import { openWindowSwitcherFromMenu } from './windows/windowSwitcher'
import { quitKeepRunning } from './lifecycle/keepRunning'
import { servingAllowed } from './serve/serveSwitch'
import { FIXED_MENU_KEYS, type FixedMenuKey } from '../shared/watchingShortcuts'

/** The accelerator of one of the menu's fixed keys, from the declared list that also
 *  says whether it works on a watching screen (Always-On Server Fixes REQ-014 AC4). */
export function fixedAccelerator(name: FixedMenuKey): string {
  const { shortcut } = FIXED_MENU_KEYS[name]
  const parts: string[] = []
  if (shortcut.command) parts.push('CmdOrCtrl')
  if (shortcut.option) parts.push('Alt')
  if (shortcut.shift) parts.push('Shift')
  return [...parts, shortcut.key.length === 1 ? shortcut.key.toUpperCase() : shortcut.key].join('+')
}

export { shortcutAccelerator } from '../shared/shortcutPlatform'

// The shortcuts the menu shows: a joined server's while a window with a joined
// workspace in front is focused (Always-On Server REQ-026 AC4, GAP-034), else
// this computer's. The menu is one per app on macOS, so it follows focus.
let shownShortcuts: unknown = null

/** The shortcuts the menu's accelerators come from now. */
export function menuShortcuts(): unknown {
  return shownShortcuts ?? getSetting('customShortcuts')
}

/** The focused window's front workspace's shortcuts (a joined server's), or null
 *  for this computer's; the menu is built again when they change. */
export function setMenuShortcuts(shortcuts: unknown): void {
  const next = shortcuts && typeof shortcuts === 'object' ? shortcuts : null
  if (JSON.stringify(next) === JSON.stringify(shownShortcuts)) return
  shownShortcuts = next
  buildApplicationMenu()
}

function actionMeta(action: ShortcutAction): { label: string; accelerator?: string } {
  return {
    label: shortcutLabel(action),
    accelerator: shortcutAccelerator(resolveShortcuts(menuShortcuts())[action]),
  }
}

function macPlusAliases(): Electron.MenuItemConstructorOptions[] {
  if (detectShortcutPlatform() !== 'darwin') return []
  const resolved = resolveShortcuts(menuShortcuts(), 'darwin')
  const items: Electron.MenuItemConstructorOptions[] = []
  for (const action of ['zoomIn', 'interfaceBigger'] as const) {
    const option = action === 'interfaceBigger'
    const binding = resolved[action]
    if (binding.key !== '=' || !binding.command || binding.control || binding.shift || binding.option !== option) continue
    if (Object.values(resolved).some(key => key.key === '=' && key.command && !key.control && key.shift && key.option === option)) continue
    const accelerators = option ? ['Cmd+Alt+Shift+='] : ['CmdOrCtrl+Shift+=', 'CmdOrCtrl+Plus']
    for (const accelerator of accelerators) {
      items.push({ label: shortcutLabel(action), accelerator, click: dispatch(action), visible: false, acceleratorWorksWhenHidden: true })
    }
  }
  return items
}

/** Context Service (REQ-023 AC5): one hidden item per context action, so the
 *  resolved binding sits in the application's key-equivalent table. It fires
 *  only when no catcher above it prevented the key. Unbound → no accelerator. */
export function contextMenuItems(
  raw: unknown = menuShortcuts(),
  platform: ShortcutPlatform = detectShortcutPlatform(),
): Electron.MenuItemConstructorOptions[] {
  const resolved = resolveShortcuts(raw, platform)
  // The flag key works when this computer's capture or the focused window's joined server's is on (REQ-037 AC10).
  builtFlagKey = flagKeyEnabled(getFocusedWindow()?.webContents?.id)
  return FORWARDED_ACTIONS.filter(action => action !== 'contextFlag' || builtFlagKey).map((action) => {
    const accelerator = shortcutAccelerator(resolved[action], platform)
    return {
      label: shortcutLabel(action),
      ...(accelerator ? { accelerator } : {}),
      click: dispatch(action),
      visible: false,
      acceleratorWorksWhenHidden: true,
    }
  })
}

/** Dispatch a renderer-side menu action to the focused window. Items in the
 *  template use this as their click handler — the renderer's useShortcuts hook
 *  listens for MENU_TRIGGER_ACTION and runs the matching action through the
 *  same code path as the keyboard shortcut. Dock windows DO have a container,
 *  so they receive MENU_TRIGGER_ACTION and place the panel locally via the same
 *  renderer placement path as the keyboard shortcut. */
function dispatch(action: MenuActionId): () => void {
  return (): void => {
    const win = getFocusedWindow()
    if (!win) return
    // PDF Thumbnails REQ-012 AC4: in a focused page window, ⌘+ / ⌘− step its grid; they never zoom the main window.
    if (routePdfPagesZoom(win, action)) return
    sendToWindow(win.id, MENU_TRIGGER_ACTION, action)
  }
}

/** Dispatch a browser navigation action to the focused window's BrowserPanel.
 *  These items carry no accelerator: the keys (Cmd+R/[/]/L) are handled
 *  panel-locally so they never steal Monaco's Cmd+[ / Cmd+] / Cmd+L. */
function dispatchBrowser(action: BrowserShortcutAction): () => void {
  return (): void => {
    const win = getFocusedWindow()
    if (win) sendToWindow(win.id, BROWSER_SHORTCUT, action)
  }
}

/** Tell the focused renderer to load a named saved layout (replacing the workspace). */
function dispatchLoadLayout(name: string): () => void {
  return (): void => {
    const win = getFocusedWindow()
    if (win) sendToWindow(win.id, MENU_LOAD_LAYOUT, name)
  }
}

// Saved-layout names, kept in sync by store.ts so the Layouts menu can list
// them. Mutating it triggers a menu rebuild.
let layoutNames: string[] = []
export function setLayoutNames(names: string[]): void {
  layoutNames = names
  buildApplicationMenu()
}

// Injected from main/index.ts to avoid a circular import. New Workspace… and
// Open Workspace… with no window open make one: it starts at the chooser.
let newMainWindowFn: (() => BrowserWindow) | null = null
export function setNewMainWindowFn(fn: () => BrowserWindow): void {
  newMainWindowFn = fn
}

/** The chooser's ways in (C-47): to the focused window, else the main window
 *  last used; with no window at all, a new one, which starts at the chooser. */
function dispatchOrOpen(action: 'newWorkspace' | 'openWorkspace'): () => void {
  return (): void => {
    const win = getFocusedWindow() ?? getActiveMainWindow()
    if (win) { sendToWindow(win.id, MENU_TRIGGER_ACTION, action); return }
    newMainWindowFn?.()
  }
}

// Whether an open workspace has artifacts: the Artifacts section is absent
// until one does (REQ-025.1), so the Sidebar Sections list names it only then.
let artifactsSectionListed = false
export function setMenuListsArtifacts(listed: boolean): void {
  if (artifactsSectionListed === listed) return
  artifactsSectionListed = listed
  buildApplicationMenu()
}
const SECTION_ACTIONS = { files: 'navSectionFiles', changes: 'navSectionChanges', windows: 'navSectionWindows', artifacts: 'navSectionArtifacts' } as const

/** Rebuild the application menu (call when panel windows open/close). */
export function rebuildApplicationMenu(): void {
  buildApplicationMenu()
}

// The live application menu, kept so the frameless Windows/Linux title bar can
// render its top-level labels and pop the matching native submenus. Reassigned
// on every buildApplicationMenu() so dynamic submenus (layout names, open panel
// windows) stay current without the renderer re-fetching anything.
let currentMenu: Electron.Menu | null = null

/** Ordered top-level menu labels (App, File, Edit, …) for the custom menu bar.
 *  Empty until the first buildApplicationMenu(). */
export function getMenuBarLabels(): string[] {
  if (!currentMenu) return []
  return currentMenu.items.map((item) => item.label)
}

/** Pop the native submenu of top-level item `index` for `win`, anchored at the
 *  window-relative point (x, y) — directly below its label in the title bar.
 *  Always reads the live menu, so dynamic submenus are fresh. */
export function popupMenuBarItem(index: number, win: BrowserWindow, x: number, y: number): void {
  const item = currentMenu?.items[index]
  if (item?.submenu) item.submenu.popup({ window: win, x, y })
}

let builtFlagKey = false
let followingFlagKey = false

/** Builds the menu again when the focused window's flag key turns on or off: its server's
 *  capture read changes, or focus moves to a window whose front workspace differs. */
function followFlagKey(): void {
  if (followingFlagKey) return
  followingFlagKey = true
  const refresh = (): void => {
    if (flagKeyEnabled(getFocusedWindow()?.webContents?.id) !== builtFlagKey) buildApplicationMenu()
  }
  onServedCaptureChange(refresh)
  app.on?.('browser-window-focus', refresh)
}

let workspaceAvailable = false
export function setWorkspaceMenuEnabled(enabled: boolean): void {
  workspaceAvailable = enabled
  const menu = Menu.getApplicationMenu()
  for (const id of ['close-workspace', 'new-workspace-window']) {
    const item = menu?.getMenuItemById(id)
    if (item) item.enabled = enabled
  }
}

function handleKeepRunningMenu(): void {
  if (servingAllowed()) {
    void quitKeepRunning()
    return
  }
  const win = getFocusedWindow() ?? getActiveMainWindow()
  if (win) sendToWindow(win.id, MENU_KEEP_RUNNING_SETUP)
  else setupWindowId = newMainWindowFn?.().id
}

// The window opened to explain setup. It asks once its dialogs are ready: a message
// sent while it loads could arrive before anything listens.
let setupWindowId: number | undefined
export function takeKeepRunningSetup(windowId: number): boolean {
  if (setupWindowId !== windowId) return false
  setupWindowId = undefined
  return true
}

export function buildApplicationMenu(): void {
  followFlagKey()
  // Hidden sections are app-wide (sidebar.json); the View menu shows them ticked.
  let navHidden: readonly string[] = []
  try { navHidden = getNavSidebar().hidden } catch { /* not loaded yet */ }
  const template: Electron.MenuItemConstructorOptions[] = [
    // App menu
    {
      id: 'app',
      label: app.name,
      submenu: [
        {
          id: 'about',
          label: t('main:aboutWindow.title', { appName: app.name }),
          click: () => showAboutWindow(getFocusedWindow() ?? getActiveMainWindow() ?? undefined),
        },
        // A local build has no update feed (see shared/localBuild.ts).
        ...(RELEASE_SERVICES_ENABLED
          ? [{
              label: t('main:menu.app.checkForUpdates'),
              click: (): void => {
                checkForUpdatesManually()
              },
            }]
          : []),
        { type: 'separator' },
        {
          label: t('main:menu.app.preferences'),
          accelerator: fixedAccelerator('openSettings'),
          click: (): void => {
            const win = getFocusedWindow()
            if (win) sendToWindow(win.id, MENU_OPEN_SETTINGS)
          },
        },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        // The keep-running option (Always-On Server REQ-009, Build Spec C-7): closes the
        // windows; the app and its work keep running. No shortcut on purpose.
        { id: 'quit-keep-running', label: t('main:menu.app.quitKeepRunning'), click: handleKeepRunningMenu },
        { role: 'quit' },
      ],
    },
    // File menu
    {
      id: 'file',
      label: t('main:menu.file.title'),
      submenu: [
        // The ways in (Remote Works Like Local REQ-033, Build Spec C-47): the chooser's
        // New workspace step and its list, in the focused window.
        { id: 'new-workspace', ...actionMeta('newWorkspace'), label: t('main:menu.file.newWorkspace'), click: dispatchOrOpen('newWorkspace') },
        { id: 'open-workspace', ...actionMeta('openWorkspace'), label: t('main:menu.file.openWorkspace'), click: dispatchOrOpen('openWorkspace') },
        { id: 'close-workspace', enabled: workspaceAvailable, ...actionMeta('closeWorkspace'), click: dispatch('closeWorkspace') },
        { type: 'separator' },
        { ...actionMeta('newEditor'), click: dispatch('newEditor') },
        { ...actionMeta('newTerminal'), click: dispatch('newTerminal') },
        { ...actionMeta('newBrowser'), click: dispatch('newBrowser') },
        { ...actionMeta('newAgent'), click: dispatch('newAgent') },
        { ...actionMeta('newCanvas'), click: dispatch('newCanvas') },
        { type: 'separator' },
        { label: t('main:menu.file.reloadWorkspace'), click: dispatch('reloadWorkspace') },
        { type: 'separator' },
        { ...actionMeta('saveFile'), label: t('main:menu.file.save'), click: dispatch('saveFile') },
        { type: 'separator' },
        { ...actionMeta('closePanel'), click: dispatch('closePanel') },
        { role: 'close', label: t('main:menu.file.closeWindow'), accelerator: fixedAccelerator('closeWindow') },
      ],
    },
    // Edit menu
    {
      id: 'edit',
      label: t('main:menu.edit.title'),
      submenu: [
        { ...actionMeta('undo'), click: dispatch('undo') },
        { ...actionMeta('redo'), click: dispatch('redo') },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        // Electron's Linux role claims Ctrl+Shift+V even without an explicit accelerator.
        detectShortcutPlatform() === 'linux'
          ? { label: t('main:menu.edit.pasteAndMatchStyle'), click: () => webContents.getFocusedWebContents()?.pasteAndMatchStyle() }
          : { role: 'pasteAndMatchStyle', accelerator: detectShortcutPlatform() === 'darwin' ? 'Cmd+Alt+Shift+V' : undefined },
        { role: 'delete' },
        { role: 'selectAll' },
        { type: 'separator' },
        { ...actionMeta('toggleSearch'), label: t('main:menu.edit.findInFiles'), click: dispatch('toggleSearch') },
      ],
    },
    // View menu
    {
      id: 'view',
      label: t('main:menu.view.title'),
      submenu: [
        { ...actionMeta('commandPalette'), label: t('main:menu.view.commandPalette'), click: dispatch('commandPalette') },
        // VS Code-style aliases for the same unified palette (fuzzy file search +
        // commands). Hidden so they don't clutter the menu but still bind the key.
        { label: t('main:menu.view.goToFile'), accelerator: fixedAccelerator('goToFile'), click: dispatch('commandPalette'), visible: false, acceleratorWorksWhenHidden: true },
        { label: t('main:menu.view.showAllCommands'), accelerator: fixedAccelerator('showAllCommands'), click: dispatch('commandPalette'), visible: false, acceleratorWorksWhenHidden: true },
        { type: 'separator' },
        { ...actionMeta('toggleSidebar'), click: dispatch('toggleSidebar') },
        { ...actionMeta('toggleFileExplorer'), click: dispatch('toggleFileExplorer') },
        {
          label: t('main:menu.view.sidebarSections'),
          submenu: [
            ...([...(['files', 'changes', 'windows'] as const), ...(artifactsSectionListed ? ['artifacts' as const] : [])]).map((section) => ({
              label: t(`workspace:sidebar.nav.sections.${section}`),
              type: 'checkbox' as const,
              checked: !navHidden.includes(section),
              click: dispatch(SECTION_ACTIONS[section]),
            })),
            { type: 'separator' as const },
            { label: t('workspace:sidebar.nav.resetLayout'), click: dispatch('resetSidebarLayout') },
          ],
        },
        { ...actionMeta('toggleMinimap'), click: dispatch('toggleMinimap') },
        { ...actionMeta('showRelated'), click: dispatch('showRelated') },
        { type: 'separator' },
        { ...actionMeta('zoomIn'), click: dispatch('zoomIn') },
        { ...actionMeta('zoomOut'), click: dispatch('zoomOut') },
        { ...actionMeta('zoomReset'), click: dispatch('zoomReset') },
        { type: 'separator' },
        { ...actionMeta('interfaceBigger'), click: dispatch('interfaceBigger') },
        ...macPlusAliases(),
        { ...actionMeta('interfaceSmaller'), click: dispatch('interfaceSmaller') },
        { ...actionMeta('interfaceReset'), click: dispatch('interfaceReset') },
        { type: 'separator' },
        { ...actionMeta('zoomToFit'), click: dispatch('zoomToFit') },
        { ...actionMeta('zoomToSelection'), click: dispatch('zoomToSelection') },
        // Context Service — hidden; the accelerator is the resolved per-platform
        // binding, rebuilt whenever customShortcuts changes (store.ts).
        ...contextMenuItems(),
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { type: 'separator' },
        {
          label: t('main:menu.view.forceReload'),
          accelerator: fixedAccelerator('reloadWindow'),
          click: () => {
            const focused = getFocusedWindow()
            if (focused) windowForRenderer(focused)?.webContents.reloadIgnoringCache()
          },
        },
        { role: 'toggleDevTools' },
      ],
    },
    // Go menu
    {
      id: 'go',
      label: t('main:menu.go.title'),
      submenu: [
        // Phase 13 (REQ-007): labels come from the definitions; a menu pick
        // behaves as a quick tap of the switcher (the renderer sees source:'menu').
        { ...actionMeta('focusNext'), click: dispatch('focusNext') },
        { ...actionMeta('focusPrevious'), click: dispatch('focusPrevious') },
        { ...actionMeta('nextTab'), click: dispatch('nextTab') },
        { ...actionMeta('previousTab'), click: dispatch('previousTab') },
        { ...actionMeta('releaseToCanvas'), click: dispatch('releaseToCanvas') },
        { type: 'separator' },
        { ...actionMeta('previousCanvas'), click: dispatch('previousCanvas') },
        { ...actionMeta('nextCanvas'), click: dispatch('nextCanvas') },
      ],
    },
    // Layouts menu — save / manage / load named canvas layouts. The list is
    // populated from store.ts via setLayoutNames().
    {
      id: 'layouts',
      label: t('main:menu.layouts.title'),
      submenu: [
        { label: t('main:menu.layouts.saveCurrentCanvas'), click: dispatch('manageLayouts') },
        { label: t('main:menu.layouts.manage'), click: dispatch('manageLayouts') },
        ...(layoutNames.length > 0
          ? [
              { type: 'separator' as const },
              ...layoutNames.map((name) => ({ label: name, click: dispatchLoadLayout(name) })),
            ]
          : []),
      ],
    },
    // Browser accelerators are display-only. The
    // keys are handled panel-locally so they don't collide with Monaco.
    {
      id: 'browser',
      label: t('main:menu.browser.title'),
      submenu: [
        { label: t('main:menu.browser.reload'), accelerator: shortcutAccelerator(storedShortcut('r', { command: true })), registerAccelerator: false, click: dispatchBrowser('reload') },
        { label: t('main:menu.browser.forceReload'), accelerator: shortcutAccelerator(storedShortcut('r', { command: true, shift: true })), registerAccelerator: false, click: dispatchBrowser('reloadHard') },
        { type: 'separator' },
        { label: t('main:menu.browser.back'), accelerator: shortcutAccelerator(storedShortcut('[', { command: true })), registerAccelerator: false, click: dispatchBrowser('back') },
        { label: t('main:menu.browser.forward'), accelerator: shortcutAccelerator(storedShortcut(']', { command: true })), registerAccelerator: false, click: dispatchBrowser('forward') },
        { type: 'separator' },
        { label: t('main:menu.browser.focusAddressBar'), accelerator: shortcutAccelerator(storedShortcut('l', { command: true })), registerAccelerator: false, click: dispatchBrowser('focusUrl') },
      ],
    },
    // Window menu
    {
      id: 'window',
      label: t('main:menu.window.title'),
      submenu: [
        { id: 'new-workspace-window', enabled: workspaceAvailable, ...actionMeta('newWorkspaceWindow'), click: dispatch('newWorkspaceWindow') },
        { ...actionMeta('switchWorkspaceWindow'), label: t('main:menu.window.switchWorkspaceWindow'), click: openWindowSwitcherFromMenu },
        { type: 'separator' },
        { role: 'minimize' },
        { role: 'zoom' },
        { type: 'separator' },
        {
          label: t('main:menu.window.mainWindow'),
          click: (): void => {
            const win = getActiveMainWindow()
            if (win) revealWindow(win, { focus: true })
          },
        },
      ],
    },
    // Help menu
    {
      id: 'help',
      label: t('main:menu.help.title'),
      role: 'help',
      submenu: [
        { ...actionMeta('shortcutHelp'), click: dispatch('shortcutHelp') },
        { type: 'separator' },
        {
          label: t('main:menu.documentation'),
          click: (): void => {
            shell.openExternal(BRAND.links.repo)
          },
        },
        {
          label: t('main:menu.help.reportIssue'),
          click: (): void => {
            shell.openExternal(BRAND.links.issues)
          },
        },
        {
          // The notices file that ships with the app, opened locally (never online).
          label: t('main:menu.help.thirdPartyLicenses'),
          click: (): void => {
            void openThirdPartyNotices()
          },
        },
        { type: 'separator' },
        ...(RELEASE_SERVICES_ENABLED
          ? [{
              label: t('main:menu.help.checkForUpdates'),
              click: (): void => {
                checkForUpdatesManually()
              },
            }]
          : []),
        { role: 'toggleDevTools' },
      ],
    },
  ]

  const menu = Menu.buildFromTemplate(template)
  Menu.setApplicationMenu(menu)
  currentMenu = menu
}
