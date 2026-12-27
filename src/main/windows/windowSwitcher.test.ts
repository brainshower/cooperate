// Window switcher — focus, input and workspace selection
// Test Plan: hotkey-review §4.1
// NO-TRACE: Original workspace switcher tests.
import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, test, vi } from 'vitest'
import { WORKSPACE_SELECT, WINDOW_SWITCHER_CHOICE, WINDOW_SWITCHER_OPEN, WINDOW_SWITCHER_RECORDING, WINDOW_SWITCHER_VIEW } from '../../shared/ipc-channels'
import { storedShortcut } from '../../shared/types'
import type { WindowSwitcherView } from '../../shared/windowSwitcher'

const electron = vi.hoisted(() => ({
  app: { on: vi.fn() },
  ipcMain: { on: vi.fn() },
  BrowserWindow: { fromWebContents: vi.fn() },
}))
const registry = vi.hoisted(() => ({
  focusWindow: vi.fn(),
  getActiveMainWindow: vi.fn(),
  getFocusedWindow: vi.fn(),
  getWindow: vi.fn(),
  getWindowType: vi.fn(),
  listWindows: vi.fn(),
  onMainWindowFocused: vi.fn(),
  onWindowClosed: vi.fn(),
  onWindowRegistered: vi.fn(),
  sendToWindow: vi.fn(),
  windowForRenderer: vi.fn(),
  windowFromEvent: vi.fn(),
}))
const settings = vi.hoisted(() => ({ getSetting: vi.fn() }))
vi.mock('electron', () => electron)
vi.mock('../windowRegistry', () => registry)
vi.mock('../settingsFile', () => settings)
vi.mock('./reveal', () => ({ IS_E2E: false }))

import { handleWindowSwitcherInput, installWindowSwitcher, openWindowSwitcherFromMenu, setWindowSwitcherLabel, windowSwitcherRows } from './windowSwitcher'

function makeWindow(id: number, type: 'main' | 'dock' | 'navigator') {
  return {
    id, type, webContents: Object.assign(new EventEmitter(), { mainFrame: {}, setIgnoreMenuShortcuts: vi.fn() }),
    isFocused: () => focused?.id === id,
    isVisible: () => true,
    isMinimized: () => false,
  }
}
type TestWindow = ReturnType<typeof makeWindow>
const windows = new Map<number, TestWindow>()
let focused: TestWindow | undefined
let activeMain: TestWindow | undefined
let a: TestWindow
let b: TestWindow

function add(id: number, type: TestWindow['type'] = 'main'): TestWindow {
  const win = makeWindow(id, type)
  windows.set(id, win)
  registry.onWindowRegistered.mock.calls[0][0](win, type)
  return win
}

function focus(win: TestWindow) {
  focused = win
  if (win.type === 'main') {
    activeMain = win
    registry.onMainWindowFocused.mock.calls[0][0](win.id)
  }
}

function remove(win: TestWindow) {
  registry.onWindowClosed.mock.calls[0][0](win.id)
  windows.delete(win.id)
}

function ipc(channel: string, win: TestWindow, ...args: unknown[]) {
  const handler = electron.ipcMain.on.mock.calls.find(([name]) => name === channel)?.[1]
  handler({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, ...args)
}

function input(win: TestWindow, type: 'keyDown' | 'keyUp', key: string, overrides = {}) {
  const event = { preventDefault: vi.fn() }
  win.webContents.emit('before-input-event', event, {
    type, key, code: '', meta: false, control: false, alt: false, shift: false, ...overrides,
  })
  return event.preventDefault
}

const mac = process.platform === 'darwin'
const held = { control: true, meta: mac, alt: !mac }
const press = (win = a) => input(win, 'keyDown', mac ? '`' : 'w', { ...held, code: mac ? 'Backquote' : 'KeyW' })
const release = (win = a) => input(win, 'keyUp', 'Control')
const show = () => vi.advanceTimersByTime(150)
const view = (): WindowSwitcherView | null | undefined => registry.sendToWindow.mock.calls.at(-1)?.[2]

const members = vi.fn((_windowId: number): import('../../shared/types').WorkspaceInfo[] => [])
beforeEach(() => {
  members.mockReset()
  vi.useFakeTimers()
  installWindowSwitcher(members)
  registry.getWindow.mockImplementation(id => windows.get(id))
  registry.getWindowType.mockImplementation(id => windows.get(id)?.type)
  registry.getActiveMainWindow.mockImplementation(() => activeMain)
  registry.getFocusedWindow.mockImplementation(() => focused)
  registry.listWindows.mockImplementation(() => [...windows.values()])
  registry.windowFromEvent.mockImplementation(({ sender }) => electron.BrowserWindow.fromWebContents(sender))
  electron.BrowserWindow.fromWebContents.mockImplementation(contents => [...windows.values()].find(win => win.webContents === contents))
  settings.getSetting.mockReturnValue(undefined)
  registry.sendToWindow.mockClear()
  registry.focusWindow.mockClear()
  a = add(1)
  b = add(2)
  focus(b)
  focus(a)
})
afterEach(() => {
  for (const win of windows.values()) remove(win)
  vi.useRealTimers()
})

describe('Cooperate window switcher', () => {
  it('selects any held workspace in its own window, including before first activation', () => {
    members.mockImplementation(id => (id === a.id ? ['Product', 'Website'] : ['Other', 'Research'])
      .map(name => ({ id: name, name, color: '', rootPath: '/' + name })))
    setWindowSwitcherLabel(a.id, { workspaceId: 'Product' })
    setWindowSwitcherLabel(b.id, { workspaceId: 'Other' })
    openWindowSwitcherFromMenu()
    expect(view()?.rows.map(row => [row.windowId, row.name])).toEqual([[1, 'Product'], [1, 'Website'], [2, 'Other'], [2, 'Research']])
    ipc(WINDOW_SWITCHER_CHOICE, a, view()!.sessionId, view()!.rows[1].id)
    expect(registry.sendToWindow).toHaveBeenLastCalledWith(a.id, WORKSPACE_SELECT, 'Website')
    expect(registry.focusWindow).not.toHaveBeenCalled()
    openWindowSwitcherFromMenu()
    ipc(WINDOW_SWITCHER_CHOICE, a, view()!.sessionId, view()!.rows[3].id)
    expect(registry.sendToWindow).toHaveBeenLastCalledWith(b.id, WORKSPACE_SELECT, 'Research')
    expect(registry.focusWindow).toHaveBeenCalledWith(b)
  })

  it('opens the explicit picker only for the requesting window’s main frame', () => {
    const handler = electron.ipcMain.on.mock.calls.find(([name]) => name === WINDOW_SWITCHER_OPEN)![1]
    handler({ sender: a.webContents, senderFrame: {} })
    expect(registry.sendToWindow).not.toHaveBeenCalled()
    ipc(WINDOW_SWITCHER_OPEN, b)
    expect(registry.sendToWindow).toHaveBeenCalledWith(b.id, WINDOW_SWITCHER_VIEW, expect.any(Object))
    expect(view()?.rows.find(row => row.id === view()?.highlightedId)?.windowId).toBe(a.id)
  })

  it('quickly switches to the last-used main window without showing the picker', () => {
    add(3, 'navigator')
    add(4, 'dock')
    expect(press()).not.toHaveBeenCalled()
    expect(a.webContents.setIgnoreMenuShortcuts).toHaveBeenLastCalledWith(true)
    input(a, 'keyUp', mac ? 'Meta' : 'Alt', { control: true })
    expect(registry.focusWindow).not.toHaveBeenCalled()
    release()
    expect(a.webContents.setIgnoreMenuShortcuts).toHaveBeenLastCalledWith(false)
    expect(registry.focusWindow).toHaveBeenCalledWith(b)
    show()
    expect(registry.sendToWindow).not.toHaveBeenCalled()
  })

  it('shows the sole workspace after a hold and dismisses on release without activating a window', () => {
    remove(b)
    add(3, 'navigator')
    setWindowSwitcherLabel(a.id, { name: 'Release Planning', folder: '/Projects/planning' })
    press()
    expect(view()).toBeUndefined()
    show()
    expect(view()).toMatchObject({ currentId: a.id, highlightedId: a.id, showHints: false })
    expect(view()?.rows).toEqual([{ id: a.id, windowId: a.id, name: 'Release Planning' }])
    release()
    expect(view()).toBeNull()
    expect(registry.focusWindow).not.toHaveBeenCalled()
  })

  it('keeps the sole workspace selected after an arrow and closes on Enter', () => {
    remove(b)
    press()
    show()
    input(a, 'keyDown', 'ArrowDown', held)
    release()
    expect(view()).toMatchObject({ highlightedId: a.id, showHints: true })
    input(a, 'keyDown', 'Enter')
    expect(view()).toBeNull()
    expect(registry.focusWindow).not.toHaveBeenCalled()
  })

  it('opens the sole workspace from the Window menu and dismisses when its row is clicked', () => {
    remove(b)
    openWindowSwitcherFromMenu()
    expect(view()).toMatchObject({ currentId: a.id, highlightedId: a.id, rows: [expect.objectContaining({ id: a.id })] })
    ipc(WINDOW_SWITCHER_CHOICE, a, view()!.sessionId, a.id)
    expect(view()).toBeNull()
    expect(registry.focusWindow).not.toHaveBeenCalled()
  })

  it('does not open or activate the only main window on a quick tap from the Navigator', () => {
    remove(b)
    const navigator = add(3, 'navigator')
    focus(navigator)
    registry.windowForRenderer.mockReturnValue(a)
    press(navigator)
    release(navigator)
    show()
    expect(registry.sendToWindow).not.toHaveBeenCalled()
    expect(registry.focusWindow).not.toHaveBeenCalled()
  })

  it('cycles by focus order and excludes auxiliary windows', () => {
    const c = add(3)
    add(4, 'navigator')
    press()
    show()
    expect(registry.sendToWindow).toHaveBeenLastCalledWith(1, WINDOW_SWITCHER_VIEW, expect.objectContaining({
      rows: [expect.objectContaining({ id: 1 }), expect.objectContaining({ id: 2 }), expect.objectContaining({ id: 3 })],
      highlightedId: 2, showHints: false,
    }))
    press()
    expect(view()).toMatchObject({ highlightedId: c.id, showHints: false })
    release()
    expect(registry.focusWindow).toHaveBeenCalledWith(c)
  })

  it('keeps the arrow selection open on release and commits on Enter', () => {
    const c = add(3)
    press()
    show()
    input(a, 'keyDown', 'ArrowDown', held)
    expect(view()).toMatchObject({ highlightedId: c.id, showHints: true })
    release()
    expect(registry.focusWindow).not.toHaveBeenCalled()
    expect(view()).toMatchObject({ highlightedId: c.id, showHints: true })
    input(a, 'keyDown', 'Enter')
    expect(registry.focusWindow).toHaveBeenCalledWith(c)
    expect(view()).toBeNull()
  })

  it('ignores stale or foreign click messages and closes when its highlighted target closes', () => {
    press()
    show()
    const id = view()!.sessionId
    ipc(WINDOW_SWITCHER_CHOICE, b, id, b.id)
    ipc(WINDOW_SWITCHER_CHOICE, a, id + 1, b.id)
    expect(registry.focusWindow).not.toHaveBeenCalled()
    remove(b)
    expect(view()).toBeNull()
  })

  it('cancels with Escape, even while the starting modifiers are held', () => {
    press()
    show()
    input(a, 'keyDown', 'ArrowUp', held)
    input(a, 'keyDown', 'Escape', held)
    release()
    expect(view()).toBeNull()
    expect(registry.focusWindow).not.toHaveBeenCalled()
  })

  it('can select a minimized main window from input routed by an embedded browser', () => {
    b.isVisible = () => false
    b.isMinimized = () => true
    const event = { preventDefault: vi.fn() } as unknown as Electron.Event
    const host = a.webContents as unknown as Electron.WebContents
    const key = mac ? '`' : 'w'
    const code = mac ? 'Backquote' : 'KeyW'
    expect(handleWindowSwitcherInput(event, { type: 'keyDown', key, code, ...held } as Electron.Input, host)).toBe(true)
    release()
    expect(registry.focusWindow).toHaveBeenCalledWith(b)
  })

  it('lets the recorder handle the chord and resolves the new binding immediately', () => {
    ipc(WINDOW_SWITCHER_RECORDING, a, true)
    expect(press()).not.toHaveBeenCalled()
    expect(a.webContents.setIgnoreMenuShortcuts).not.toHaveBeenCalled()
    ipc(WINDOW_SWITCHER_RECORDING, a, false)
    settings.getSetting.mockReturnValue({
      switchWorkspaceWindow: { ...storedShortcut('h', { control: true, option: true }), platform: process.platform },
    })
    expect(press()).not.toHaveBeenCalled()
    expect(a.webContents.setIgnoreMenuShortcuts).not.toHaveBeenCalled()
    expect(input(a, 'keyDown', 'h', { control: true, alt: true })).not.toHaveBeenCalled()
    expect(a.webContents.setIgnoreMenuShortcuts).toHaveBeenLastCalledWith(true)
    release()
    expect(registry.focusWindow).toHaveBeenCalledWith(b)
  })

  it('opens from a Navigator on its owner and accepts a choice from that owner', () => {
    const navigator = add(3, 'navigator')
    focus(navigator)
    registry.windowForRenderer.mockReturnValue(a)
    openWindowSwitcherFromMenu()
    expect(registry.sendToWindow).toHaveBeenLastCalledWith(a.id, WINDOW_SWITCHER_VIEW, expect.objectContaining({ currentId: a.id }))
    ipc(WINDOW_SWITCHER_CHOICE, a, view()!.sessionId, b.id)
    expect(registry.focusWindow).toHaveBeenCalledWith(b)
  })

  it('uses folder details only for duplicate names and a stable id if the paths repeat', () => {
    const labels = new Map([
      [1, { name: 'Cooperate', folder: '/Projects/cooperate' }],
      [2, { name: 'Cooperate', folder: '/Worktrees/cooperate' }],
      [3, { name: 'Cooperate', folder: '/Projects/cooperate' }],
      [4, { folder: 'C:\\Work\\Research' }],
    ])
    expect(windowSwitcherRows([3, 1, 2, 4, 5], labels, 'Untitled workspace')).toEqual([
      { id: 3, name: 'Cooperate', folder: '/Projects/cooperate', number: 3 },
      { id: 1, name: 'Cooperate', folder: '/Projects/cooperate', number: 1 },
      { id: 2, name: 'Cooperate', folder: '/Worktrees/cooperate' },
      { id: 4, name: 'Research' }, { id: 5, name: 'Untitled workspace' },
    ])
    setWindowSwitcherLabel(b.id, { name: 'Actual name' })
    openWindowSwitcherFromMenu()
    expect(view()?.rows.find(row => row.id === b.id)?.name).toBe('Actual name')
  })
})

describe('Linux terminal menu routing', () => {
  function report(active: boolean) {
    electron.ipcMain.on.mock.calls.find(([name]) => name === 'menu:terminalFocus')?.[1](
      { sender: a.webContents, senderFrame: a.webContents.mainFrame }, active,
    )
  }
  beforeEach(() => {
    vi.stubGlobal('location', { search: '?platform=linux' })
    report(true)
  })
  afterEach(() => vi.unstubAllGlobals())

  // Requirement: REQ-005 AC5. Plain control letters including quit shall bypass the menu in a terminal.
  it.each(['s', 'w', 't', 'q'])('T-U-27A.5.03 Ctrl+%s bypasses the menu while shifted keys remain available', key => {
    expect(input(a, 'keyDown', key, { control: true })).not.toHaveBeenCalled()
    expect(a.webContents.setIgnoreMenuShortcuts).toHaveBeenLastCalledWith(true)
    input(a, 'keyDown', 'F', { control: true, shift: true })
    expect(a.webContents.setIgnoreMenuShortcuts).toHaveBeenLastCalledWith(false)
  })

  // Requirement: REQ-005 AC7. Leaving a terminal shall restore plain control letters to the menu.
  it.each(['s', 'w', 't', 'q'])('T-U-27A.5.04 Ctrl+%s returns to the menu after blur', key => {
    input(a, 'keyDown', key, { control: true })
    expect(a.webContents.setIgnoreMenuShortcuts).toHaveBeenLastCalledWith(true)
    report(false)
    input(a, 'keyDown', key, { control: true })
    expect(a.webContents.setIgnoreMenuShortcuts).toHaveBeenLastCalledWith(false)
  })

  // Requirement: REQ-005 AC8. Only minus among the zoom and settings chords shall bypass the menu.
  it.each(['0', '=', ','])('T-U-27A.5.05 Ctrl+%s reaches the menu after shell undo', key => {
    input(a, 'keyDown', '-', { control: true })
    expect(a.webContents.setIgnoreMenuShortcuts).toHaveBeenLastCalledWith(true)
    input(a, 'keyDown', key, { control: true })
    expect(a.webContents.setIgnoreMenuShortcuts).toHaveBeenLastCalledWith(false)
  })
})

function pressInPage() {
  const preventDefault = vi.fn<() => void>()
  const guest = makeWindow(3, 'main').webContents
  handleWindowSwitcherInput({ preventDefault } as unknown as Electron.Event,
    { type: 'keyDown', key: mac ? '`' : 'w', code: mac ? 'Backquote' : 'KeyW', ...held } as Electron.Input,
    a.webContents as unknown as Electron.WebContents, guest as unknown as Electron.WebContents)
  return preventDefault
}

// Requirement: REQ-008 AC1. One guest press and its menu delivery shall open only one picker.
test('T-U-27A.8.01 menu delivery cannot reopen a held switcher', () => {
  pressInPage()
  show()
  const first = view()?.sessionId
  expect(first).toBeDefined()
  openWindowSwitcherFromMenu()
  expect(view()?.sessionId).toBe(first)
})

// Requirement: REQ-008 AC3. A second guest press shall advance in the same picker.
test('T-U-27A.8.02 a second press from a page advances one row', () => {
  pressInPage()
  show()
  const first = view()!
  pressInPage()
  expect(view()?.sessionId).toBe(first.sessionId)
  expect(view()?.highlightedId).toBe(first.rows.find(row => row.id !== first.highlightedId)?.id)
})

// Requirement: REQ-008 AC1. Guest input shall open the switcher and prevent the page keydown.
test('T-I-27A.8.01 consumes the page key and shows the picker', () => {
  const prevented = pressInPage()
  show()
  expect(prevented).toHaveBeenCalledExactlyOnceWith()
  expect(view()?.rows).toHaveLength(2)
})

// Requirement: REQ-008 AC4. The unbound switcher shall leave the guest key untouched.
test('T-I-27A.8.02 an unbound switcher leaves the page key alone', () => {
  settings.getSetting.mockReturnValue({ switchWorkspaceWindow: { ...storedShortcut(''), platform: process.platform } })
  expect(pressInPage()).not.toHaveBeenCalled()
  show()
  expect(registry.sendToWindow).not.toHaveBeenCalled()
})

// Requirement: REQ-006 AC4. Mac line editing shall take precedence over a rebound native switcher.
test.each([['ArrowLeft', '←'], ['ArrowRight', '→']])('T-I-27A.6.05 Mac terminal keeps %s even when it opens the switcher elsewhere', (code, key) => {
  vi.stubGlobal('location', { search: '?platform=darwin' })
  try {
    settings.getSetting.mockReturnValue({ switchWorkspaceWindow: { ...storedShortcut(key, { command: true }), platform: 'darwin' } })
    ipc('menu:terminalFocus', a, true)
    expect(input(a, 'keyDown', code, { meta: true, code })).not.toHaveBeenCalled()
    show()
    expect(registry.sendToWindow).not.toHaveBeenCalled()
    expect(a.webContents.setIgnoreMenuShortcuts).toHaveBeenLastCalledWith(true)
    ipc('menu:terminalFocus', a, false)
    input(a, 'keyDown', code, { meta: true, code })
    show()
    expect(view()?.rows).toHaveLength(2)
  } finally {
    vi.unstubAllGlobals()
  }
})

// Requirement: REQ-014 Sibling views shall identify their own active canvas.
it('T-U-23.4.305 switcher distinguishes sibling views by active tab', () => {
  members.mockImplementation(() => [{ id: 'alpha', name: 'Alpha', rootPath: '/alpha', color: '' }])
  setWindowSwitcherLabel(a.id, { workspaceId: 'alpha', tab: 'Planning' })
  setWindowSwitcherLabel(b.id, { workspaceId: 'alpha', tab: 'Research' })
  press()
  show()
  expect(view()?.rows.map(row => row.name)).toStrictEqual(['Alpha · Planning', 'Alpha · Research'])
})
