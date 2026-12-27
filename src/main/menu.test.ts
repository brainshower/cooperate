// Application menus — labels, accelerators and dispatch
// NO-TRACE: Additional compatibility checks predate the phased case IDs.
// T-U-040 (REQ-022 AC3, REQ-023 AC5) — menu accelerators for the context
// actions per platform, and the hidden menu items that carry them.
import { shortcutLabel } from "../shared/i18n/labels"
// Test Plans: hotkey-review §4, context-service §4.1.22, voice-interface §4.2.1, always-on-server §4.2.4, always-on-server §4.7.1, optimization-capture §4.5.1, canvas-keyboard-navigation §4.1.7, window-relations §4.1.2, cooperate-rename §4.3.4, remote-works-like-local §4.5.13
import { describe, expect, it, vi, test } from 'vitest'

const appEvents = vi.hoisted(() => {
  const handlers: Record<string, () => void> = {}
  return { handlers, on: (event: string, handler: () => void) => { handlers[event] = handler } }
})
vi.mock('electron', () => ({
  BrowserWindow: {},
  webContents: { getFocusedWebContents: vi.fn<typeof webContents.getFocusedWebContents>() },
  Menu: { buildFromTemplate: vi.fn(() => ({ items: [] })), setApplicationMenu: vi.fn() },
  shell: { openExternal: vi.fn() },
  app: { name: 'Cate', on: appEvents.on },
}))
vi.mock('./auto-updater', () => ({ checkForUpdatesManually: vi.fn() }))
const notices = vi.hoisted(() => ({ openThirdPartyNotices: vi.fn(async () => {}) }))
vi.mock('./thirdPartyNotices', () => notices)
vi.mock('./windowRegistry', () => ({ getActiveMainWindow: vi.fn(), getFocusedWindow: vi.fn(), sendToWindow: vi.fn(), windowForRenderer: vi.fn() }))
vi.mock('./settingsFile', () => ({ getSetting: vi.fn(() => ({})) }))
const pdfPages = vi.hoisted(() => ({ routePdfPagesZoom: vi.fn(() => false) }))
vi.mock('./windows/pdfPagesWindow', () => pdfPages)
vi.mock('./workspaceStateStore', () => ({ getNavSidebar: vi.fn(() => ({ width: 280, hidden: ['changes'], byRoot: {}, navigator: { two: { stack: {} }, side: {} } })) }))
import { getFocusedWindow, sendToWindow, windowForRenderer } from './windowRegistry'
import { MENU_TRIGGER_ACTION } from '../shared/ipc-channels'
import { Menu, webContents } from 'electron'
import { getSetting } from './settingsFile'
import { buildApplicationMenu, setMenuListsArtifacts, setNewMainWindowFn, takeKeepRunningSetup } from './menu'
import { resetServeSwitchForTests, setServeSwitchReader } from './serve/serveSwitch'
import { noteServedCaptureRead, resetServedFlagKeyForTests } from './journal/servedFlagKey'

import { storedShortcut } from '../shared/types'
import { resolveShortcuts } from '../shared/shortcutPlatform'
import { contextMenuItems, menuShortcuts, setMenuShortcuts, shortcutAccelerator } from './menu'

describe(shortcutAccelerator, () => {
  it('T-U-040 gives Cmd+Ctrl+E on darwin, Ctrl+Alt+E on linux and none on win32 — never CmdOrCtrl+Ctrl', () => {
    const darwin = resolveShortcuts({}, 'darwin')
    const linux = resolveShortcuts({}, 'linux')
    const win32 = resolveShortcuts({}, 'win32')
    expect(shortcutAccelerator(darwin.contextReadout, 'darwin')).toBe('Cmd+Ctrl+E')
    expect(shortcutAccelerator(darwin.contextCopy, 'darwin')).toBe('Cmd+Ctrl+C')
    expect(shortcutAccelerator(linux.contextReadout, 'linux')).toBe('Ctrl+Alt+E')
    expect(shortcutAccelerator(linux.contextCopy, 'linux')).toBe('Ctrl+Alt+C')
    expect(shortcutAccelerator(win32.contextReadout, 'win32')).toBeUndefined()
    expect(shortcutAccelerator(win32.contextCopy, 'win32')).toBeUndefined()
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      const resolved = resolveShortcuts({}, platform)
      for (const action of ['contextReadout', 'contextCopy'] as const) {
        expect(shortcutAccelerator(resolved[action], platform) ?? '').not.toContain('CmdOrCtrl')
      }
    }
  })

  it('keeps the primary-modifier meaning of existing bindings on every platform', () => {
    expect(shortcutAccelerator(storedShortcut('t', { command: true }), 'darwin')).toBe('Cmd+T')
    expect(shortcutAccelerator(storedShortcut('t', { command: true }), 'linux')).toBe('Ctrl+T')
    expect(shortcutAccelerator(storedShortcut('t', { command: true }), 'win32')).toBe('Ctrl+T')
    expect(shortcutAccelerator(storedShortcut('\t', { control: true, shift: true }), 'darwin')).toBe('Ctrl+Shift+Tab')
    expect(shortcutAccelerator(storedShortcut('→', { command: true, option: true }), 'linux')).toBe('Ctrl+Alt+Right')
  })
})

describe(contextMenuItems, () => {
  it('T-U-040 builds one hidden item per context action carrying the resolved accelerator, or none when unbound', () => {
    const darwin = contextMenuItems({}, 'darwin')
    expect(darwin.map((item) => [item.label, item.accelerator, item.visible, item.acceleratorWorksWhenHidden])).toStrictEqual([
      ['Show Context Capture', 'Cmd+Ctrl+E', false, true],
      ['Copy Context Reference', 'Cmd+Ctrl+C', false, true],
      ['New Voice Conversation', 'Cmd+Ctrl+V', false, true],
      ['Continue Voice Conversation', 'Cmd+Ctrl+Shift+V', false, true],
      ['Dictate', 'Cmd+Ctrl+A', false, true],
    ])
    expect(darwin.every((item) => typeof item.click === 'function')).toBe(true)
    const win32 = contextMenuItems({}, 'win32')
    expect(win32.every((item) => !('accelerator' in item))).toBe(true)
    // A rebinding is picked up on the next build.
    const rebound = contextMenuItems({ contextReadout: { ...storedShortcut('k', { control: true, option: true }), platform: 'linux' } }, 'linux')
    expect(rebound[0].accelerator).toBe('Ctrl+Alt+K')
    expect(rebound[1].accelerator).toBe('Ctrl+Alt+C')
  })
})

test('T-U-043 hidden voice accelerators follow rebinding and disabling', () => {
  const items = contextMenuItems({ voiceContinue: {...storedShortcut('j', {control:true,option:true}), platform:'linux'}, dictate:{...storedShortcut(''),platform:'linux'} }, 'linux')
  expect(items.find(i => i.label === 'New Voice Conversation')?.accelerator).toBe('Ctrl+Alt+V')
  expect(items.find(i => i.label === 'Continue Voice Conversation')?.accelerator).toBe('Ctrl+Alt+J')
  expect(items.find(i => i.label === 'Dictate')?.accelerator).toBeUndefined()
})

test('T-I-23.2.26 while a window with a joined workspace in front is focused, the menu\'s accelerators are the server\'s shortcuts; then this computer\'s again (GAP-034)', () => {
  ;(getSetting as unknown as { mockReturnValue: (v: unknown) => void }).mockReturnValue({})
  const builds = (Menu.buildFromTemplate as unknown as { mock: { calls: unknown[] } }).mock.calls.length
  const servers = { contextReadout: { ...storedShortcut('k', { control: true, option: true }), platform: 'linux' } }
  setMenuShortcuts(servers)
  expect(menuShortcuts()).toStrictEqual(servers)
  expect(contextMenuItems(undefined, 'linux')[0].accelerator).toBe('Ctrl+Alt+K')
  // The menu was built again with them.
  expect((Menu.buildFromTemplate as unknown as { mock: { calls: unknown[] } })).toHaveBeenCalledTimes(builds + 1)
  // The same again builds nothing.
  setMenuShortcuts({ ...servers })
  expect((Menu.buildFromTemplate as unknown as { mock: { calls: unknown[] } })).toHaveBeenCalledTimes(builds + 1)
  setMenuShortcuts(null)
  expect(menuShortcuts()).toStrictEqual({})
  expect(contextMenuItems(undefined, 'linux')[0].accelerator).not.toBe('Ctrl+Alt+K')
})

test('T-I-24.1.17 the hidden flag accelerator is present while the focused window\'s joined server has capture on, and the menu is rebuilt as that changes', () => {
  ;(getSetting as unknown as { mockReturnValue: (v: unknown) => void }).mockReturnValue({})
  resetServedFlagKeyForTests()
  const builds = () => (Menu.buildFromTemplate as unknown as { mock: { calls: unknown[] } }).mock.calls.length
  const flagItem = () => contextMenuItems(undefined, 'linux').find(item => item.label === 'Flag This Moment')
  vi.mocked(getFocusedWindow).mockReturnValue({ id: 1, webContents: { id: 9 } } as never)
  buildApplicationMenu()
  expect(flagItem()).toBeUndefined()
  const before = builds()
  noteServedCaptureRead(9, { settings: { enabled: true }, status: 'recording' })
  expect(builds()).toBe(before + 1)
  expect(flagItem()?.accelerator).toBe('Ctrl+Alt+Shift+E')
  // A repeated read that changes nothing builds nothing.
  noteServedCaptureRead(9, { settings: { enabled: true }, status: 'recording' })
  expect(builds()).toBe(before + 1)
  // Focus moves to a window whose front workspace is this computer's.
  vi.mocked(getFocusedWindow).mockReturnValue({ id: 2, webContents: { id: 10 } } as never)
  const focus = appEvents.handlers['browser-window-focus']
  expect(focus).toBeTypeOf('function')
  focus()
  expect(builds()).toBe(before + 2)
  expect(flagItem()).toBeUndefined()
  vi.mocked(getFocusedWindow).mockReturnValue({ id: 1, webContents: { id: 9 } } as never)
  focus()
  expect(flagItem()).toBeDefined()
  noteServedCaptureRead(9, { settings: { enabled: false }, status: 'off' })
  expect(flagItem()).toBeUndefined()
  expect(builds()).toBe(before + 4)
  // This computer's capture on: listed whatever the server says.
  ;(getSetting as unknown as { mockReturnValue: (v: unknown) => void }).mockReturnValue({ enabled: true })
  expect(flagItem()).toBeDefined()
  ;(getSetting as unknown as { mockReturnValue: (v: unknown) => void }).mockReturnValue({})
  resetServedFlagKeyForTests()
})

// ---------------------------------------------------------------------------
// Phase 13 REQ-007 — View and Go menus
// ---------------------------------------------------------------------------

type Item = Electron.MenuItemConstructorOptions
function lastTemplate(): Item[] {
  const calls = (Menu.buildFromTemplate as unknown as { mock: { calls: Item[][][] } }).mock.calls
  return calls[calls.length - 1][0]
}
function submenuOf(label: string): Item[] {
  const top = lastTemplate().find((item) => item.label === label)
  return (top?.submenu ?? []) as Item[]
}
const visibleLabels = (items: Item[]) => items.filter((item) => item.visible !== false && item.type !== 'separator').map((item) => item.label)

describe('Phase 13 menus', () => {
  it('T-U-016 the View template has the zoom and Interface size items in order, Zoom to Focused Window dispatching zoomToSelection', () => {
    ;(getSetting as unknown as { mockReturnValue: (v: unknown) => void }).mockReturnValue({})
    buildApplicationMenu()
    const view = submenuOf('View')
    const labels = visibleLabels(view)
    const start = labels.indexOf('Zoom In')
    expect(start).toBeGreaterThan(-1)
    expect(labels.slice(start, start + 8)).toStrictEqual([
      'Zoom In', 'Zoom Out', 'Zoom to 100%',
      'Bigger Interface', 'Smaller Interface', 'Interface Size 100%',
      'Zoom to Fit All Windows', 'Zoom to Focused Window',
    ])
    // Separators set the Interface size items apart from the zoom items around them.
    const shown = view.filter((item) => item.visible !== false)
      .map((item) => item.type === 'separator' ? '—' : item.label)
    const from = shown.indexOf('Zoom In')
    expect(shown.slice(from, from + 10)).toStrictEqual([
      'Zoom In', 'Zoom Out', 'Zoom to 100%', '—',
      'Bigger Interface', 'Smaller Interface', 'Interface Size 100%', '—',
      'Zoom to Fit All Windows', 'Zoom to Focused Window',
    ])
    const focused = view.find((item) => item.label === 'Zoom to Focused Window')!
    expect(focused.accelerator).toBe(process.platform === 'darwin' ? 'Cmd+2' : 'Ctrl+2')
    vi.mocked(getFocusedWindow).mockReturnValue({ id: 1 } as never)
    vi.mocked(sendToWindow).mockClear()
    ;(focused.click as () => void)()
    expect(sendToWindow).toHaveBeenCalledExactlyOnceWith(1, MENU_TRIGGER_ACTION, 'zoomToSelection')
  })

  it('T-U-017 Go menu labels come from the definitions; Next Panel / Previous Panel are gone; Next Tab, Previous Tab and Back to the Canvas are present', () => {
    ;(getSetting as unknown as { mockReturnValue: (v: unknown) => void }).mockReturnValue({})
    buildApplicationMenu()
    const go = submenuOf('Go')
    expect(visibleLabels(go)).toStrictEqual([
      'Next Window', 'Previous Window', 'Next Tab', 'Previous Tab', 'Back to the Canvas',
      'Previous Canvas', 'Next Canvas',
    ])
    expect(visibleLabels(go)).not.toContain('Next Panel')
    expect(visibleLabels(go)).not.toContain('Previous Panel')
    const byLabel = (label: string) => go.find((item) => item.label === label)!
    if (process.platform === 'darwin') {
      expect(byLabel('Next Tab').accelerator).toBe('Cmd+Shift+]')
      expect(byLabel('Previous Tab').accelerator).toBe('Cmd+Shift+[')
      expect(byLabel('Back to the Canvas').accelerator).toBe('Cmd+Esc')
      expect(byLabel('Next Window').accelerator).toBe('Ctrl+Tab')
    }
    // The separator sits between Release to Canvas and the workspace items.
    const sep = go.findIndex((item) => item.type === 'separator')
    expect(go[sep - 1].label).toBe('Back to the Canvas')
  })

  it('T-U-018 rebuilding with an override for nextTab shows the overridden accelerator', () => {
    ;(getSetting as unknown as { mockReturnValue: (v: unknown) => void }).mockReturnValue({
      nextTab: { ...storedShortcut('n', { command: true, option: true }), platform: process.platform === 'darwin' ? 'darwin' : process.platform === 'win32' ? 'win32' : 'linux' },
    })
    buildApplicationMenu()
    const next = submenuOf('Go').find((item) => item.label === 'Next Tab')!
    expect(next.accelerator).toBe(process.platform === 'darwin' ? 'Cmd+Alt+N' : 'Ctrl+Alt+N')
    ;(getSetting as unknown as { mockReturnValue: (v: unknown) => void }).mockReturnValue({})
  })
})


test('T-U-007 / A-U-26 Show Agent Activity is a visible View item, once, after Show or Hide Minimap, with a resolved accelerator and single dispatch', () => {
  vi.mocked(getSetting).mockReturnValue({} as never)
  buildApplicationMenu()
  const labels = submenuOf('View').filter(item => item.visible !== false).map(item => item.label)
  expect(labels.filter(label => label === 'Show Agent Activity')).toHaveLength(1)
  expect(labels[labels.indexOf('Show or Hide Minimap') + 1]).toBe('Show Agent Activity')
  const item = submenuOf('View').find(item => item.label === 'Show Agent Activity')!
  expect(item).toBeDefined()
  expect(item.visible).not.toBe(false)
  expect(item.accelerator).toBe(process.platform === 'darwin' ? 'Cmd+Ctrl+R' : process.platform === 'linux' ? 'Ctrl+Alt+R' : undefined)
  vi.mocked(getFocusedWindow).mockReturnValue({ id: 1 } as never)
  vi.mocked(sendToWindow).mockClear()
  ;(item.click as () => void)()
  expect(sendToWindow).toHaveBeenCalledExactlyOnceWith(1, MENU_TRIGGER_ACTION, 'showRelated')
})

describe('View → Sidebar Sections (Navigation Consolidation: Hiding and restoring sections)', () => {
  it('ticks the shown sections, and each item and Reset layout dispatches its action', () => {
    ;(getSetting as unknown as { mockReturnValue: (v: unknown) => void }).mockReturnValue({})
    buildApplicationMenu()
    const sections = submenuOf('View').find((item) => item.label === 'Sidebar Sections')!
    const items = (sections.submenu ?? []) as Item[]
    expect(visibleLabels(items)).toStrictEqual(['Files', 'Changes', 'Windows', 'Reset layout'])
    expect(items.filter((item) => item.type === 'checkbox').map((item) => [item.label, item.checked]))
      .toStrictEqual([['Files', true], ['Changes', false], ['Windows', true]])
    vi.mocked(getFocusedWindow).mockReturnValue({ id: 3 } as never)
    vi.mocked(sendToWindow).mockClear()
    for (const label of ['Files', 'Changes', 'Windows', 'Reset layout']) (items.find((item) => item.label === label)!.click as () => void)()
    expect(vi.mocked(sendToWindow).mock.calls.map((call) => call[2]))
      .toStrictEqual(['navSectionFiles', 'navSectionChanges', 'navSectionWindows', 'resetSidebarLayout'])
  })

  it('T-U-052 lists Artifacts once a workspace has artifacts, ticked unless hidden, and it shows or hides the section', () => {
    const sections = () => ((submenuOf('View').find((item) => item.label === 'Sidebar Sections')!.submenu ?? []) as Item[])
    buildApplicationMenu()
    expect(visibleLabels(sections())).not.toContain('Artifacts')
    setMenuListsArtifacts(true)
    expect(visibleLabels(sections())).toStrictEqual(['Files', 'Changes', 'Windows', 'Artifacts', 'Reset layout'])
    expect(sections().find((item) => item.label === 'Artifacts')).toMatchObject({ type: 'checkbox', checked: true })
    vi.mocked(getFocusedWindow).mockReturnValue({ id: 3 } as never)
    vi.mocked(sendToWindow).mockClear()
    ;(sections().find((item) => item.label === 'Artifacts')!.click as () => void)()
    expect(sendToWindow).toHaveBeenCalledExactlyOnceWith(3, MENU_TRIGGER_ACTION, 'navSectionArtifacts')
    // The last artifact goes: the section is absent, and so is its menu item.
    setMenuListsArtifacts(false)
    expect(visibleLabels(sections())).not.toContain('Artifacts')
  })
})


describe('Force Reload', () => {
  it.each(['main', 'navigator', 'dock'])('reloads the renderer for a focused %s window', type => {
    buildApplicationMenu()
    const item = submenuOf('View').find(item => item.label === 'Force Reload')!
    expect(item.role).toBeUndefined()
    expect(item.accelerator).toBe('CmdOrCtrl+Shift+R')
    const reloadIgnoringCache = vi.fn()
    const focusedReload = vi.fn()
    const focused = { id: 10, webContents: { reloadIgnoringCache: focusedReload } }
    const renderer = type === 'navigator' ? { id: 11, webContents: { reloadIgnoringCache } } : focused
    vi.mocked(getFocusedWindow).mockReturnValue(focused as never)
    vi.mocked(windowForRenderer).mockReturnValue(renderer as never)
    ;(item.click as () => void)()
    expect(windowForRenderer).toHaveBeenLastCalledWith(focused)
    expect(type === 'navigator' ? reloadIgnoringCache : focusedReload).toHaveBeenCalledOnce()
    if (type === 'navigator') expect(focusedReload).not.toHaveBeenCalled()
  })

  it('does nothing without a focused window or a live renderer', () => {
    buildApplicationMenu()
    const item = submenuOf('View').find(item => item.label === 'Force Reload')!
    vi.mocked(getFocusedWindow).mockReturnValue(undefined)
    vi.mocked(windowForRenderer).mockClear()
    expect(() => (item.click as () => void)()).not.toThrow()
    expect(windowForRenderer).not.toHaveBeenCalled()
    vi.mocked(getFocusedWindow).mockReturnValue({ id: 10 } as never)
    vi.mocked(windowForRenderer).mockReturnValue(undefined)
    expect(() => (item.click as () => void)()).not.toThrow()
  })
})

test('phase17 T-U-013 the application menu names Global settings', () => {
  buildApplicationMenu()
  const labels = lastTemplate().flatMap(item => Array.isArray(item.submenu) ? item.submenu.map(child => child.label) : [])
  expect(labels).toContain('Global Settings…')
  expect(labels).not.toContain('Settings…')
})

const INTERFACE_ITEMS = [
  ['Bigger Interface', 'interfaceBigger', '='],
  ['Smaller Interface', 'interfaceSmaller', '-'],
  ['Interface Size 100%', 'interfaceReset', '0'],
] as const

test.each(['darwin', 'linux', 'win32'] as const)(
  'phase17 T-U-050 the View menu has the Interface size items with %s accelerators from shortcut definitions',
  platform => {
    const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { configurable: true, value: platform })
    try {
      const modifiers = platform === 'darwin' ? 'Cmd+Alt+' : 'Ctrl+Shift+'
      const defaults = resolveShortcuts({}, platform)
      buildApplicationMenu()
      const view = submenuOf('View')
      vi.mocked(getFocusedWindow).mockReturnValue({ id: 7 } as never)
      for (const [label, action, key] of INTERFACE_ITEMS) {
        const item = view.find(entry => entry.label === label)
        expect(item, label).toBeDefined()
        expect(item!.visible, label).not.toBe(false)
        expect(item!.accelerator, label).toBe(modifiers + key)
        expect(item!.accelerator, label).toBe(shortcutAccelerator(defaults[action], platform))
        vi.mocked(sendToWindow).mockClear()
        ;(item!.click as () => void)()
        expect(sendToWindow).toHaveBeenCalledWith(7, MENU_TRIGGER_ACTION, action)
      }
    } finally {
      Object.defineProperty(process, 'platform', realPlatform)
    }
  },
)

describe('PDF page window zoom (PDF Thumbnails REQ-012 AC4)', () => {
  it('T-U-016 (PDF Thumbnails) Zoom In / Zoom Out from the menu go to a focused page window instead of MENU_TRIGGER_ACTION; with any other window focused they dispatch as before', () => {
    ;(getSetting as unknown as { mockReturnValue: (v: unknown) => void }).mockReturnValue({})
    buildApplicationMenu()
    const view = submenuOf('View')
    const zoomIn = view.find((item) => item.label === 'Zoom In' && item.visible !== false)!
    const zoomOut = view.find((item) => item.label === 'Zoom Out')!
    const pagesWindow = { id: 10 }
    vi.mocked(getFocusedWindow).mockReturnValue(pagesWindow as never)
    vi.mocked(sendToWindow).mockClear()
    pdfPages.routePdfPagesZoom.mockReturnValue(true)
    ;(zoomIn.click as () => void)()
    ;(zoomOut.click as () => void)()
    expect(pdfPages.routePdfPagesZoom.mock.calls).toStrictEqual([[pagesWindow, 'zoomIn'], [pagesWindow, 'zoomOut']])
    expect(sendToWindow).not.toHaveBeenCalled()
    // Not a page window: the router declines and the action reaches the window as before.
    pdfPages.routePdfPagesZoom.mockReturnValue(false)
    vi.mocked(getFocusedWindow).mockReturnValue({ id: 1 } as never)
    ;(zoomIn.click as () => void)()
    expect(sendToWindow).toHaveBeenCalledExactlyOnceWith(1, MENU_TRIGGER_ACTION, 'zoomIn')
  })
})


// Phase 20 (CoOperate Rename), REQ-021. Test Plan: cooperate-rename
test('T-U-20.1.41 Help → Documentation and Report Issue open the fork\'s pages, and nothing names the upstream project', async () => {
  const { shell } = await import('electron')
  buildApplicationMenu()
  const help = lastTemplate().find(item => item.role === 'help')!
  const items = help.submenu as Item[]
  const click = (label: string) => {
    const item = items.find(entry => entry.label?.endsWith(label))
    expect(item, label).toBeDefined()
    vi.mocked(shell.openExternal).mockClear()
    ;(item!.click as () => void)()
    return vi.mocked(shell.openExternal).mock.calls.map(call => call[0])
  }
  expect(click(' Documentation')).toStrictEqual(['https://github.com/brainshower/cooperate'])
  expect(click('Report Issue...')).toStrictEqual(['https://github.com/brainshower/cooperate/issues'])
  expect(items.filter(item => item.label?.startsWith('Check for Updates'))).toStrictEqual([])
})

// License Notices Brief (public repository project 4): Matt's decision of 2026-12-22 puts the notices file in the Help menu.
test('Help → Third-Party Licenses sits right after Report Issue and opens the notices file that ships with the app', () => {
  buildApplicationMenu()
  const items = lastTemplate().find(item => item.role === 'help')!.submenu as Item[]
  const at = items.findIndex(item => item.label === 'Third-Party Licenses')

  expect(at).toBe(items.findIndex(item => item.label === 'Report Issue...') + 1)
  ;(items[at].click as () => void)()
  expect(notices.openThirdPartyNotices).toHaveBeenCalledOnce()
})

// Requirement: REQ-009: The keep-running command shall explain setup when connections are off.
test('T-I-23.2.55 keeps the command before Quit and checks the current switch when clicked', () => {
  vi.mocked(getFocusedWindow).mockReturnValue({ id: 2 } as Electron.BrowserWindow)
  vi.mocked(sendToWindow).mockClear()
  let on = false
  try {
    setServeSwitchReader(() => on)
    const menuEnd = () => {
      buildApplicationMenu()
      return (lastTemplate()[0].submenu as Item[]).slice(-2)
    }
    const [setup, quit] = menuEnd()
    expect(setup.id).toBe('quit-keep-running')
    expect(setup.enabled).not.toBe(false)
    expect(quit.role).toBe('quit')
    on = true
    const [command, last] = menuEnd()
    expect(command.id).toBe(setup.id)
    expect(last.role).toBe('quit')

    // The menu was built with connections on. Switch them off before selecting it.
    on = false
    command.click!({} as Electron.MenuItem, undefined, {} as Electron.KeyboardEvent)
    expect(sendToWindow).toHaveBeenCalledExactlyOnceWith(2, 'menu:keepRunningSetup')
  } finally {
    resetServeSwitchForTests()
  }
})

// Covers: T-I-23.2.55
// Requirement: REQ-009: When connections are off and no window is open, the keep-running command shall open one window that explains setup once.
test('opens a window for the setup explanation when none is open', () => {
  vi.mocked(getFocusedWindow).mockReturnValue(undefined)
  vi.mocked(sendToWindow).mockClear()
  const open = vi.fn<() => Electron.BrowserWindow>(() => ({ id: 7 }) as Electron.BrowserWindow)
  setNewMainWindowFn(open)
  setServeSwitchReader(() => false)
  try {
    buildApplicationMenu()
    const command = (lastTemplate()[0].submenu as Item[]).find(item => item.id === 'quit-keep-running')!
    command.click!({} as Electron.MenuItem, undefined, {} as Electron.KeyboardEvent)

    expect(open).toHaveBeenCalledOnce()
    expect(takeKeepRunningSetup(2)).toBe(false)
    expect(takeKeepRunningSetup(7)).toBe(true)
    expect(takeKeepRunningSetup(7)).toBe(false)
  } finally {
    resetServeSwitchForTests()
  }
})

describe('T-U-23.4.28 the File and Window menus (Remote Works Like Local REQ-033 AC1, AC2; Build Spec C-47)', () => {
  it('File starts with New Workspace… (⌘N) and Open Workspace… (⌘O) then Close Workspace and a separator; New Window, Open Folder and New File are gone from File and Window; New Document stays', () => {
    ;(getSetting as unknown as { mockReturnValue: (v: unknown) => void }).mockReturnValue({})
    buildApplicationMenu()
    const file = submenuOf('File')
    const primary = process.platform === 'darwin' ? 'Cmd' : 'Ctrl'
    expect(file.slice(0, 4).map(item => item.type === 'separator' ? '—' : [item.label, item.accelerator])).toStrictEqual([
      ['New Workspace…', `${primary}+N`],
      ['Open Workspace…', `${primary}+O`],
      ['Close Workspace', undefined],
      '—',
    ])
    const labels = [...visibleLabels(file), ...visibleLabels(submenuOf('Window'))]
    for (const gone of ['New Window', 'Open Folder…', 'Open Folder', 'New File']) expect(labels).not.toContain(gone)
    expect(labels).toContain('New Document')
    expect(file.find(item => item.label === 'New Document')?.accelerator).toBe(`${primary}+Shift+E`)
    // No accelerator anywhere in the menu is the old New Window key.
    expect(lastTemplate().flatMap(item => Array.isArray(item.submenu) ? item.submenu : []).map(item => item.accelerator)).not.toContain('CmdOrCtrl+Shift+N')
  })

  it('each sends its action to the focused window; with none focused, to the main window; with no window at all, a new one is made (it starts at the chooser)', async () => {
    buildApplicationMenu()
    const file = submenuOf('File')
    const click = (label: string) => (file.find(item => item.label === label)!.click as () => void)()
    vi.mocked(sendToWindow).mockClear()
    vi.mocked(getFocusedWindow).mockReturnValue({ id: 4 } as never)
    click('New Workspace…')
    click('Open Workspace…')
    expect(vi.mocked(sendToWindow).mock.calls).toStrictEqual([[4, MENU_TRIGGER_ACTION, 'newWorkspace'], [4, MENU_TRIGGER_ACTION, 'openWorkspace']])
    const { getActiveMainWindow } = await import('./windowRegistry')
    vi.mocked(sendToWindow).mockClear()
    vi.mocked(getFocusedWindow).mockReturnValue(undefined)
    vi.mocked(getActiveMainWindow).mockReturnValue({ id: 2 } as never)
    click('Open Workspace…')
    expect(sendToWindow).toHaveBeenCalledExactlyOnceWith(2, MENU_TRIGGER_ACTION, 'openWorkspace')
    const { setNewMainWindowFn } = await import('./menu')
    const made = vi.fn(() => ({ id: 9 }) as never)
    setNewMainWindowFn(made)
    vi.mocked(getActiveMainWindow).mockReturnValue(undefined)
    vi.mocked(sendToWindow).mockClear()
    click('New Workspace…')
    expect(made).toHaveBeenCalledOnce()
    expect(sendToWindow).not.toHaveBeenCalled()
  })

  it('a rebound New Workspace changes the File menu\'s accelerator (C-48)', () => {
    ;(getSetting as unknown as { mockReturnValue: (v: unknown) => void }).mockReturnValue({ newWorkspace: { ...storedShortcut('n', { command: true, option: true }), platform: process.platform } })
    buildApplicationMenu()
    const primary = process.platform === 'darwin' ? 'Cmd' : 'Ctrl'
    expect(submenuOf('File').find(item => item.label === 'New Workspace…')?.accelerator).toBe(`${primary}+Alt+N`)
    ;(getSetting as unknown as { mockReturnValue: (v: unknown) => void }).mockReturnValue({})
  })
})

// Requirement: REQ-010 AC2. Paste and Match Style shall leave Ctrl+Shift+V free on Linux and keep its Mac key.
test('T-U-27A.10.02 Paste and Match Style remains clickable without the Linux role accelerator', () => {
  const original = Object.getOwnPropertyDescriptor(process, 'platform')!
  try {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
    buildApplicationMenu()
    const edit = submenuOf('Edit')
    expect(edit.map(item => item.role)).not.toContain('pasteAndMatchStyle')
    const paste = edit.find(item => item.label === 'Paste and Match Style')!
    expect(paste.accelerator).toBeUndefined()
    const pasteAndMatchStyle = vi.fn<() => void>()
    vi.mocked(webContents.getFocusedWebContents, { partial: true }).mockReturnValueOnce({ pasteAndMatchStyle })
    paste.click!({} as Electron.MenuItem, undefined, {} as Electron.KeyboardEvent)
    expect(pasteAndMatchStyle).toHaveBeenCalledExactlyOnceWith()
    Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
    buildApplicationMenu()
    expect(submenuOf('Edit').find(item => item.role === 'pasteAndMatchStyle')?.accelerator).toBe('Cmd+Alt+Shift+V')
  } finally {
    Object.defineProperty(process, 'platform', original)
  }
})

describe('Mac plus aliases', () => {
  const hidden = () => submenuOf('View').filter(item => !item.visible && item.accelerator?.includes('Shift+='))
  const original = Object.getOwnPropertyDescriptor(process, 'platform')!

  // Requirement: REQ-009 AC3. The hidden Shift plus Zoom In entry shall exist only on Mac.
  it('T-U-27A.9.01 Shift plus is free of hidden zoom aliases on Linux', () => {
    try {
      Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
      buildApplicationMenu()
      expect(hidden()).toContainEqual(expect.objectContaining({ accelerator: 'CmdOrCtrl+Shift+=', visible: false }))
      Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
      buildApplicationMenu()
      expect(hidden().filter(item => item.visible === false)).toStrictEqual([])
    } finally {
      Object.defineProperty(process, 'platform', original)
    }
  })

  // Requirement: REQ-009 AC4. A saved shortcut shall displace the hidden Shift plus alias.
  it('T-U-27A.9.02 a saved canvas binding owns shifted plus', () => {
    try {
      Object.defineProperty(process, 'platform', { configurable: true, value: 'darwin' })
      setMenuShortcuts({ newCanvas: storedShortcut('=', { command: true, shift: true }) })
      expect(hidden().map(item => item.accelerator)).not.toContain('CmdOrCtrl+Shift+=')
    } finally {
      Object.defineProperty(process, 'platform', original)
      setMenuShortcuts(null)
    }
  })
})

// Requirement: REQ-004 AC4. A saved shortcut shall update the active menu immediately.
test('T-I-27A.4.01 changes the visible zoom accelerator without relaunching', () => {
  try {
    setMenuShortcuts({ zoomIn: storedShortcut('j', { control: true }) })
    expect(submenuOf('View').find(item => item.label === 'Zoom In' && item.visible !== false)?.accelerator).toBe('Ctrl+J')
  } finally {
    setMenuShortcuts(null)
  }
})

// Requirement: REQ-008 AC2. The Window menu shall show the current switcher key and drop it when unbound.
test('T-U-27A.8.03 workspace switcher menu key follows the current binding', () => {
  const item = () => submenuOf('Window').find(row => row.label?.startsWith('Switch Workspace Across'))!
  const platform = process.platform
  try {
    buildApplicationMenu()
    expect(item().accelerator).toBe(platform === 'darwin' ? 'Cmd+Ctrl+`' : 'Ctrl+Alt+W')
    setMenuShortcuts({ switchWorkspaceWindow: { ...storedShortcut('j', { control: true }), platform } })
    expect(item().accelerator).toBe('Ctrl+J')
    setMenuShortcuts({ switchWorkspaceWindow: { ...storedShortcut(''), platform } })
    expect(item().accelerator).toBeUndefined()
    expect(item().click).toBeTypeOf('function')
  } finally {
    setMenuShortcuts(null)
  }
})

// Requirement: REQ-011 AC4. Application menus shall use the new command names.
test('T-U-27B.1.05 displays canonical application, search and window names', () => {
  buildApplicationMenu()
  const items = lastTemplate().flatMap(item => Array.isArray(item.submenu) ? item.submenu : [])
  expect(visibleLabels(items)).toEqual(expect.arrayContaining([
    'Global Settings…', 'Search Inside Files', 'Close CoOperate Window', 'Find Command, Setting, or File',
  ]))
})

// Requirement: REQ-013 AC3. Browser accelerators shall display without registering shortcuts.
test('T-U-27B.3.04 keeps browser navigation keys available to editors', () => {
  const primary = process.platform === 'darwin' ? 'Cmd' : 'Ctrl'
  buildApplicationMenu()
  expect(submenuOf('Browser').filter(item => item.label).map(item => [item.label, item.accelerator, item.registerAccelerator]))
    .toStrictEqual([['Reload', primary + '+R', false], ['Force Reload', primary + '+Shift+R', false],
      ['Back', primary + '+[', false], ['Forward', primary + '+]', false], ['Focus Address Bar', primary + '+L', false]])
})

// Requirement: REQ-013 AC3. Each application command shall display its resolved accelerator.
test.each(['darwin', 'linux'] as const)('T-U-27B.3.05 application menus use current %s bindings', platform => {
  const previous = menuShortcuts()
  vi.stubGlobal('location', { search: '?platform=' + platform })
  try {
    const overrides = { newTerminal: storedShortcut('j', { command: true }), zoomOut: storedShortcut('') }
    setMenuShortcuts(overrides)
    buildApplicationMenu()
    const keys = resolveShortcuts(overrides, platform)
    const actions = [
      'newWorkspace', 'openWorkspace', 'newEditor', 'newTerminal', 'newBrowser', 'newAgent', 'newCanvas', 'saveFile', 'closePanel',
      'undo', 'redo', 'toggleSearch', 'commandPalette', 'toggleSidebar', 'toggleFileExplorer', 'toggleMinimap', 'showRelated',
      'zoomIn', 'zoomOut', 'zoomReset', 'interfaceBigger', 'interfaceSmaller', 'interfaceReset', 'zoomToFit', 'zoomToSelection',
      'focusNext', 'focusPrevious', 'nextTab', 'previousTab', 'releaseToCanvas', 'previousCanvas', 'nextCanvas',
      'switchWorkspaceWindow', 'shortcutHelp',
    ] as const
    const special: Partial<Record<keyof typeof keys, string>> = {
      newWorkspace: 'New Workspace…', openWorkspace: 'Open Workspace…', saveFile: 'Save',
      toggleSearch: 'Search Inside Files', commandPalette: 'Find Command, Setting, or File',
    }
    const items = lastTemplate().flatMap(item => Array.isArray(item.submenu) ? item.submenu : [])
    const labels = actions.map(action => special[action] ?? shortcutLabel(action))
    expect(labels.map(label => items.find(item => item.label === label && item.visible !== false)?.accelerator ?? null))
      .toStrictEqual(actions.map(action => shortcutAccelerator(keys[action], platform) ?? null))
    expect(items.map(item => item.label)).toStrictEqual(expect.arrayContaining(labels))
  } finally {
    vi.unstubAllGlobals()
    setMenuShortcuts(previous)
  }
})

// Requirement: REQ-022 AC2. Help shall lead with Keyboard Shortcuts and dispatch it to the active window.
test('T-U-27D.1.01 Help begins with the bound Keyboard Shortcuts command', () => {
  vi.mocked(getSetting).mockReturnValue({} as never)
  buildApplicationMenu()
  const [item] = submenuOf('Help')
  expect(item.label).toBe('Keyboard Shortcuts')
  expect(item.accelerator).toBe(process.platform === 'darwin' ? 'Cmd+Shift+H' : 'Ctrl+Shift+H')
  vi.mocked(getFocusedWindow).mockReturnValue({ id: 1 } as never)
  vi.mocked(sendToWindow).mockClear()
  ;(item.click as () => void)()
  expect(sendToWindow).toHaveBeenCalledExactlyOnceWith(1, MENU_TRIGGER_ACTION, 'shortcutHelp')
})
