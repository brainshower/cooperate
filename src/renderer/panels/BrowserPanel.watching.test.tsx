// A local browser panel's page on a watching screen (Always-On Server Fixes REQ-012 AC3,
// REQ-013 AC5, final: Matt's ruling, 2026-12-11; Test Plan T-I-23.3.22). The panel tells
// its page when the screen watches, with the wheel gap, so the page's preload refuses the
// wheel once per gesture as well as presses and keys (src/preload/guestWatching.test.ts).
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi, test } from 'vitest'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock('../lib/portalRegistry', () => ({ portalRegistry: { register: vi.fn(), unregister: vi.fn(), registerController: vi.fn(), unregisterController: vi.fn() } }))
vi.mock('./StartPage', () => ({ StartPage: () => <div>Start page</div> }))

import BrowserPanel from './BrowserPanel'
import { useAppStore } from '../stores/appStore'
import { useSettingsStore } from '../stores/settingsStore'
import { createCanvasStore } from '../stores/canvasStore'
import { CanvasStoreProvider } from '../stores/CanvasStoreContext'
import { installWorkspaceControl, resetWorkspaceControlForTests, useControlStore, WHEEL_GESTURE_GAP_MS } from '../lib/workspace/workspaceControl'

const ROOT = '/tmp/made-up-folder'
const PAGE = 'https://page.example'
const initial = [useAppStore.getState(), useSettingsStore.getState()] as const
let host: HTMLDivElement, root: Root, stopControl = () => {}
const command = vi.fn(), create = vi.fn()

const settle = () => act(async () => { for (let i = 0; i < 3; i++) { await new Promise(done => setTimeout(done, 0)); await new Promise(done => requestAnimationFrame(() => done(null))) } })
const told = () => command.mock.calls.map(call => call[2] as { op: string; state?: { watching: boolean; wheelGap?: number } })
  .filter(request => request.op === 'setWatching').map(request => request.state!)

beforeEach(() => {
  vi.clearAllMocks()
  resetWorkspaceControlForTests()
  // This window's workspace, as the main window's shell installs it.
  stopControl = installWorkspaceControl(() => 'ws-1')
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  useAppStore.setState({
    workspaces: [{ id: 'ws-1', name: 'Made-up', color: '', rootPath: ROOT, panels: {} } as never], selectedWorkspaceId: 'ws-1',
    updatePanelTitle: vi.fn(), updateBrowserActiveTabUrl: vi.fn(), updatePanelTabs: vi.fn(),
  })
  useSettingsStore.setState({ browserHomepage: 'https://home.example', browserSearchEngine: 'google', browserProxyUrl: '', browserNewTabBehavior: 'startPage', setSetting: vi.fn() })
  const state = { webContentsId: 41, url: PAGE, title: 'Page', loading: false, canGoBack: false, canGoForward: false }
  create.mockResolvedValue(state)
  command.mockImplementation(async (_panel, _id, request: { op: string }) => request.op === 'getState' ? state : request.op === 'capturePage' ? null : undefined)
  window.electronAPI = {
    interruptRespond: vi.fn(), onBrowserShortcut: () => vi.fn(), onBrowserViewEvent: () => vi.fn(),
    browserViewCreate: create, browserViewCommand: command, browserViewDestroy: vi.fn(async () => undefined), browserViewSetBounds: vi.fn(),
    panelHumanWrite: vi.fn(), panelTakeOver: vi.fn(async () => ({ ok: true })), browserSetProxy: vi.fn(async () => undefined), browserControl: vi.fn(async () => ({ ok: true })),
    browserCredentialSuggestions: vi.fn(async () => ({ suggestions: [] })), webviewScreenshot: vi.fn(async () => null), showContextMenu: vi.fn(async () => null),
  } as never
})
afterEach(() => {
  act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); stopControl()
  useAppStore.setState(initial[0], true); useSettingsStore.setState(initial[1], true)
  resetWorkspaceControlForTests()
})

test('T-I-23.3.22 watching, a local browser panel tells its page so, with the wheel gap; in control again, not watching', async () => {
  await act(async () => { root.render(<CanvasStoreProvider store={createCanvasStore()}><BrowserPanel panelId="browser-1" workspaceId="ws-1" nodeId="node-1" tabs={[{ id: 'tab-1', url: PAGE, title: 'Page' }]} activeTabId="tab-1" creatorActorId="human:test" /></CanvasStoreProvider>) })
  await settle()
  expect(create).toHaveBeenCalled()
  act(() => { useControlStore.getState().set(ROOT, { inControl: false, holderName: 'Server Copy', lost: false }) })
  await settle()
  expect(told().at(-1)).toMatchObject({ watching: true, wheelGap: WHEEL_GESTURE_GAP_MS })
  act(() => { useControlStore.getState().set(ROOT, { inControl: true, holderName: null, lost: false }) })
  await settle()
  expect(told().at(-1)).toMatchObject({ watching: false })
})

test('T-I-23.2.53 taking control replaces the hosted picture with the native page, including after a second handoff', async () => {
  Object.assign(window.electronAPI, {
    servedBrowserHosted: async () => true,
    onServedBrowserEvent: vi.fn(),
    servedBrowserCall: vi.fn(async () => ({ ok: true, value: { contentsId: 41 } })),
  })
  const control = async (inControl: boolean) => {
    act(() => useControlStore.getState().set(ROOT, { inControl, holderName: inControl ? null : 'Laptop', lost: false }))
    await settle()
  }
  await control(false)
  await act(async () => { root.render(<CanvasStoreProvider store={createCanvasStore()}><BrowserPanel panelId="browser-1" workspaceId="ws-1" nodeId="node-1" tabs={[{ id: 'tab-1', url: PAGE, title: 'Page' }]} activeTabId="tab-1" creatorActorId="human:test" /></CanvasStoreProvider>) })
  await settle()
  for (let cycle = 0; cycle < 2; cycle++) {
    expect(host.querySelector('[data-browser-picture]')).toBeTruthy()
    await control(true)
    expect(host.querySelector('[data-browser-native-view]')).toBeTruthy()
    expect(host.querySelector('[data-browser-picture-box]')).toBeNull()
    expect(command.mock.calls.some(call => call[2].op === 'loadURL')).toBe(false)
    await control(false)
    expect(host.querySelector('[data-browser-native-view]')).toBeNull()
  }
})

test('T-U-23.2.37 a hosted local browser uses native rendering only while the server controls it', async () => {
  const { browserUsesPicture, browserNativeZoomFactor } = await import('./BrowserPanel')
  expect(browserUsesPicture(false, true, true)).toBe(false)
  expect(browserUsesPicture(false, true, false)).toBe(true)
  expect(browserUsesPicture(true, false, true)).toBe(true)
  expect(browserUsesPicture(false, false, false)).toBe(false)
  expect(browserNativeZoomFactor(1, 0.75, 0.3)).toBeCloseTo(0.225)
  expect(browserNativeZoomFactor(1, 0.75, 1)).toBe(0.75)
})
