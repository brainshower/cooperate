// The only popup gate for app windows: a main window may open the Navigator,
// as a blank page for an active request.
import { describe, it, expect, vi, test } from 'vitest'

vi.mock('electron', () => {
  const electron = {
    app: { on: vi.fn() },
    BrowserWindow: { fromWebContents: vi.fn() },
    ipcMain: { handle: vi.fn(), on: vi.fn() },
    screen: { on: vi.fn(), getAllDisplays: vi.fn(() => []), getDisplayMatching: vi.fn(() => ({ id: 1 })) },
  }
  return { ...electron, default: electron }
})
const registry = vi.hoisted(() => ({ types: new Map<number, string>() }))
vi.mock('../windowRegistry', () => ({
  getActiveMainWindow: vi.fn(), getWindowType: (id: number) => registry.types.get(id), listWindows: vi.fn(() => []),
  onMainWindowFocused: vi.fn(), onWindowRegistered: vi.fn(), registerWindow: vi.fn(), sendToWindow: vi.fn(),
  setWindowOwner: vi.fn(), windowFromEvent: vi.fn(),
}))
vi.mock('../perf/perfMonitor', () => ({ PERF_ENABLED: false, countIpc: () => {} }))
vi.mock('../jsonStateFile', () => ({
  createJsonStateFile: ({ defaults }: { defaults: unknown }) => ({ load: () => defaults, set: vi.fn() }),
}))

const { BrowserWindow, ipcMain } = await import('electron')
const { navigatorOpenGeneration, navigatorWindowOptions, installAppWindowOpenHandler, installNavigator } = await import('./navigatorWindow')
const { getActiveMainWindow, sendToWindow, windowFromEvent } = await import('../windowRegistry')
const { expectRestore, restored } = await import('./windowRestored')
const { NAVIGATOR_SELECT_WORKSPACE, WORKSPACE_SELECT } = await import('../../shared/ipc-channels')

const NAME = 'cate-navigator-1'
const BLANK = 'about:blank'

test('sends a workspace picked in the old Follow view to the new main window after restore', async () => {
  const source = { id: 7, webContents: { mainFrame: {} } } as unknown as import('electron').BrowserWindow
  const target = { id: 8, webContents: { id: 80, once: vi.fn() } } as unknown as import('electron').BrowserWindow
  registry.types.set(source.id, 'main')
  vi.mocked(windowFromEvent).mockReturnValue(source)
  vi.mocked(getActiveMainWindow).mockReturnValue(target)
  const navigator = installNavigator()
  navigator.setPoppedOut(true)
  navigator.setFollow(true)
  const select = vi.mocked(ipcMain.handle).mock.calls.find(([channel]) => channel === NAVIGATOR_SELECT_WORKSPACE)![1]
  const event = { senderFrame: source.webContents.mainFrame } as import('electron').IpcMainInvokeEvent

  expectRestore(target.webContents)
  const selecting = select(event, 'saved-workspace')
  expect(sendToWindow).not.toHaveBeenCalledWith(target.id, WORKSPACE_SELECT, 'saved-workspace')
  restored(target.webContents.id)
  await selecting
  expect(sendToWindow).toHaveBeenCalledWith(target.id, WORKSPACE_SELECT, 'saved-workspace')
  expect(sendToWindow).not.toHaveBeenCalledWith(source.id, WORKSPACE_SELECT, 'saved-workspace')

  navigator.setFollow(false)
  await select(event, 'another-workspace')
  expect(sendToWindow).toHaveBeenCalledWith(source.id, WORKSPACE_SELECT, 'another-workspace')
  registry.types.delete(source.id)
  vi.mocked(windowFromEvent).mockReset()
  vi.mocked(getActiveMainWindow).mockReset()
})

test('recognizes the generation of a main window Navigator popup', () => {
  expect(navigatorOpenGeneration('main', { url: BLANK, frameName: NAME })).toBe(1)
})

test('keeps the Navigator window hidden at first, with its own framed chrome', () => {
  expect(navigatorWindowOptions(true)).toMatchObject({
    show: false, minWidth: 240, minHeight: 320, titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 12, y: 11 },
  })
  expect(navigatorWindowOptions(false)).toMatchObject({ titleBarStyle: 'default', trafficLightPosition: undefined })
})

describe('navigatorOpenGeneration: exceptions (every other popup is denied)', () => {
  const denied: Array<[string, string | undefined, string, string]> = [
    ['another frame name', 'main', BLANK, 'other'],
    ['an empty frame name', 'main', BLANK, ''],
    ['a name that only starts the same', 'main', BLANK, 'cate-navigator-2-extra'],
    ['a name in another case', 'main', BLANK, 'Cate-Navigator'],
    ['an https page', 'main', 'https://example.com', NAME],
    ['about:blank with a fragment', 'main', 'about:blank#x', NAME],
    ['about:blank with a query', 'main', 'about:blank?x', NAME],
    ['a file page', 'main', 'file:///etc/passwd', NAME],
    ['an empty url', 'main', '', NAME],
    ['a dock window opener', 'dock', BLANK, NAME],
    ['a Navigator opener', 'navigator', BLANK, NAME],
    ['an unknown opener', undefined, BLANK, NAME],
    ['an unregistered opener type', 'settings', BLANK, NAME],
  ]
  it.each(denied)('denies %s', (_label, opener, url, frameName) => {
    expect(navigatorOpenGeneration(opener, { url, frameName })).toBeUndefined()
  })
})

describe('installAppWindowOpenHandler', () => {
  function contentsFor(openerId: number | null) {
    let handler: ((details: { url: string; frameName: string }) => unknown) | null = null
    const contents = { setWindowOpenHandler: vi.fn(h => { handler = h }), on: vi.fn() }
    vi.mocked(BrowserWindow.fromWebContents).mockReturnValue(openerId === null ? null : ({ id: openerId, webContents: contents } as never))
    installAppWindowOpenHandler(contents as never)
    return (details: { url: string; frameName: string }) => handler!(details) as { action: string }
  }

  it('denies requests with no matching pending view, even from a main window', () => {
    registry.types.set(1, 'main')
    registry.types.set(2, 'dock')
    expect(contentsFor(1)({ url: BLANK, frameName: NAME }).action).toBe('deny')
    expect(contentsFor(2)({ url: BLANK, frameName: NAME }).action).toBe('deny')
  })

  it('denies when the opener window is gone', () => {
    expect(contentsFor(null)({ url: BLANK, frameName: NAME }).action).toBe('deny')
  })
})
