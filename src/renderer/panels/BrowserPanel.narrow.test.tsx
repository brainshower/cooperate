// Narrow Panels, Browser: the two-row toolbar and settings that fill (Build Spec REQ-008, REQ-009).
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock('../lib/portalRegistry', () => ({ portalRegistry: { register: vi.fn(), unregister: vi.fn(), registerController: vi.fn(), unregisterController: vi.fn() } }))
vi.mock('./StartPage', () => ({ StartPage: () => <div>Start page</div> }))

import BrowserPanel, { BROWSER_OCCLUDER_SELECTOR, isBrowserToolbarNarrow } from './BrowserPanel'
import { installInnerWidth } from '../shared/innerWidth.test-support'
import { useAppStore } from '../stores/appStore'
import { useBrowserStore } from '../stores/browserStore'
import { useSettingsStore } from '../stores/settingsStore'
import { createCanvasStore } from '../stores/canvasStore'
import { CanvasStoreProvider } from '../stores/CanvasStoreContext'
import { BROWSER_NEW_TAB_URL } from '../../shared/types'
import type { BrowserViewEvent } from '../../shared/electron-api'

const PAGE = 'https://page.example'
const initial = [useAppStore.getState(), useBrowserStore.getState(), useSettingsStore.getState()] as const
let host: HTMLDivElement, root: Root, inner: ReturnType<typeof installInnerWidth>
let emit: (event: Partial<BrowserViewEvent>) => void, shortcut: (action: string) => void
const setBounds = vi.fn(), command = vi.fn(), create = vi.fn()

const settle = () => act(async () => { for (let i = 0; i < 3; i++) { await new Promise(done => setTimeout(done, 0)); await new Promise(done => requestAnimationFrame(() => done(null))) } })
async function mount(url = PAGE, canvas = createCanvasStore()) {
  canvas.setState({ selection: ['node-1'], selectionActive: true })
  await act(async () => { root.render(<CanvasStoreProvider store={canvas}><BrowserPanel panelId="browser-1" workspaceId="ws-1" nodeId="node-1" tabs={[{ id: 'tab-1', url, title: 'Page' }]} activeTabId="tab-1" creatorActorId="human:test" /></CanvasStoreProvider>) })
  await settle()
  const placeholder = $('[data-browser-native-view]')
  if (placeholder) vi.spyOn(placeholder, 'getBoundingClientRect').mockReturnValue({ x: 20, y: 20, left: 20, top: 20, right: 620, bottom: 420, width: 600, height: 400, toJSON: () => ({}) })
  await relayout()
  return canvas
}
const relayout = async () => { act(() => { window.dispatchEvent(new Event('resize')) }); await settle() }
const pageVisible = () => (setBounds.mock.calls.at(-1)?.[2] as { visible: boolean }).visible
const $ = <T extends HTMLElement = HTMLElement>(selector: string) => host.querySelector<T>(selector)!
const toolbar = () => $('[data-browser-toolbar]')
const column = () => toolbar().parentElement!
const gear = () => $<HTMLButtonElement>('[aria-label="Browser settings"]')
const sheet = () => $('[data-settings-sheet]')
const close = () => $<HTMLButtonElement>('[aria-label="Close browser settings"]')
const address = () => $<HTMLInputElement>('[data-browser-toolbar] input')
const oneRow = () => toolbar().classList.contains('h-[36px]')
const fills = () => sheet().classList.contains('inset-0')
const labels = () => [...toolbar().querySelectorAll('button, input')].filter(element => !element.closest('[data-browser-occluder]')).map(element => element.tagName === 'INPUT' ? 'address' : element.hasAttribute('data-browser-jar') ? 'session' : element.getAttribute('aria-label'))
const click = (element: Element) => act(async () => { element.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
const escape = (target: Element) => act(() => { target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
async function openSettings() { act(() => gear().focus()); await click(gear()); await relayout() }

beforeEach(() => {
  vi.clearAllMocks()
  inner = installInnerWidth(); inner.set(358)
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  useAppStore.setState({ updatePanelTitle: vi.fn(), updateBrowserActiveTabUrl: vi.fn(), updatePanelTabs: vi.fn() })
  useBrowserStore.setState({ bookmarks: [{ url: 'https://saved.example', title: 'Saved' }], recordVisit: vi.fn(), toggleBookmark: vi.fn(), querySuggestions: () => [{ url: 'https://seen.example', title: 'Seen', visitedAt: 1 }] } as never)
  useSettingsStore.setState({ browserHomepage: 'https://home.example', browserSearchEngine: 'google', browserProxyUrl: '', browserNewTabBehavior: 'startPage', setSetting: vi.fn() })
  const state = { webContentsId: 41, url: PAGE, title: 'Page', loading: false, canGoBack: true, canGoForward: true }
  create.mockResolvedValue(state)
  command.mockImplementation(async (_panel, _id, request: { op: string }) => request.op === 'getState' ? state : request.op === 'capturePage' ? null : undefined)
  window.electronAPI = {
    interruptRespond: vi.fn(), onBrowserShortcut: (callback: typeof shortcut) => { shortcut = callback; return vi.fn() },
    // Subscribed once for the whole file (nativeBrowserView).
    onBrowserViewEvent: (callback: typeof emit) => { emit = callback; return vi.fn() },
    browserViewCreate: create, browserViewCommand: command, browserViewDestroy: vi.fn(async () => undefined), browserViewSetBounds: setBounds,
    panelHumanWrite: vi.fn(), panelTakeOver: vi.fn(async () => ({ ok: true })), browserSetProxy: vi.fn(async () => undefined), browserControl: vi.fn(async () => ({ ok: true })),
    browserCredentialSuggestions: vi.fn(async () => ({ suggestions: [] })), webviewScreenshot: vi.fn(async () => null), showContextMenu: vi.fn(async () => null),
  } as never
})
afterEach(() => {
  act(() => root.unmount()); host.remove(); inner.restore(); vi.restoreAllMocks()
  useAppStore.setState(initial[0], true); useBrowserStore.setState(initial[1], true); useSettingsStore.setState(initial[2], true)
})

test('T-U-111 the toolbar takes two rows under 478 inside, with the same buttons and the address last', async () => {
  expect([0, 1, 477, 478, 612].map(isBrowserToolbarNarrow)).toStrictEqual([false, true, true, false, false])
  await mount()
  inner.set(478)
  expect(oneRow()).toBe(true)
  const wide = labels()
  expect(wide).toStrictEqual(['Back', 'Forward', 'Reload', 'Find in page', 'session', 'address', 'Bookmark this page', 'Screenshot', 'Browser settings'])
  inner.set(477)
  expect(oneRow()).toBe(false)
  expect(labels()).toStrictEqual([...wide.filter(label => label !== 'address'), 'address'])
})

test('T-U-111 the start page keeps its open arrow and gear in the first row', async () => {
  await mount(BROWSER_NEW_TAB_URL)
  expect(labels().slice(-4)).toStrictEqual(['session', 'Open address', 'Browser settings', 'address'])
})

test('T-U-111 crossing while typing keeps the address, its focus and the suggestions', async () => {
  inner.set(600)
  await mount()
  const input = address()
  await act(async () => { input.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'half typed'); input.dispatchEvent(new Event('input', { bubbles: true })) })
  input.setSelectionRange(2, 5)
  for (const width of [400, 600, 358]) {
    inner.set(width)
    await act(async () => { await new Promise(done => setTimeout(done, 150)) })
    expect(address()).toBe(input)
    expect(input.value).toBe('half typed')
    expect(document.activeElement).toBe(input)
    expect([input.selectionStart, input.selectionEnd]).toStrictEqual([2, 5])
    expect(host.querySelector('[data-browser-occluder]')?.textContent).toContain('Seen')
  }
})

test('T-U-112 narrow settings fill, hide the page and take focus; Escape and Close bring the page back and focus the gear', async () => {
  await mount()
  const page = $('[data-browser-native-view]')
  expect(pageVisible()).toBe(true)
  for (const leave of [() => escape(document.activeElement!), () => click(close())]) {
    await openSettings()
    expect(fills()).toBe(true)
    expect(column().hasAttribute('inert')).toBe(true)
    expect(document.activeElement).toBe(close())
    expect(pageVisible()).toBe(false)
    expect(host.querySelector('[data-browser-not-fully-visible]')).toBeNull()
    expect(sheet().matches(BROWSER_OCCLUDER_SELECTOR)).toBe(false)
    await leave()
    await relayout()
    expect(sheet()).toBeNull()
    expect(column().hasAttribute('inert')).toBe(false)
    expect(document.activeElement).toBe(gear())
    expect(pageVisible()).toBe(true)
  }
  expect($('[data-browser-native-view]')).toBe(page)
  expect(create).toHaveBeenCalledTimes(1)
  expect(command.mock.calls.filter(([, , request]) => ['loadURL', 'reload'].includes(request.op)).length).toBeLessThanOrEqual(1)
})

test('T-U-112 settings left open switch both ways at 612, and stay the same sheet', async () => {
  inner.set(612)
  await mount()
  await openSettings()
  const element = sheet()
  for (const [width, filled] of [[612, false], [611, true], [612, false], [358, true]] as const) {
    inner.set(width); await relayout()
    expect(sheet()).toBe(element)
    expect(fills()).toBe(filled)
    expect(element.style.width).toBe(filled ? '' : '330px')
    expect(column().hasAttribute('inert')).toBe(filled)
    expect(pageVisible()).toBe(!filled)
    expect(element.matches(BROWSER_OCCLUDER_SELECTOR)).toBe(false)
  }
})

test('T-U-112 while settings cover the page, Find and the address are left alone and the panel taking focus goes to settings', async () => {
  const canvas = await mount()
  await openSettings()
  await act(async () => shortcut('find'))
  await act(async () => shortcut('focusUrl'))
  expect(host.querySelector('[data-browser-find]')).toBeNull()
  expect(document.activeElement).toBe(close())
  act(() => { (document.activeElement as HTMLElement).blur(); canvas.setState({ selection: [], selectionActive: false }) })
  command.mockClear()
  act(() => canvas.setState({ selection: ['node-1'], selectionActive: true }))
  await settle()
  expect(document.activeElement).toBe(close())
  expect(command.mock.calls.some(([, , request]) => request.op === 'focus')).toBe(false)
})

test('T-U-113 a bookmark closes filled settings and opens its page; beside the page they stay', async () => {
  await mount()
  await openSettings()
  await click($('[title="https://saved.example"]'))
  await settle()
  expect(sheet()).toBeNull()
  expect(command).toHaveBeenCalledWith('browser-1', 41, expect.objectContaining({ op: 'loadURL', url: expect.stringContaining('saved.example') }))
  inner.set(800)
  await openSettings()
  await click($('[title="https://saved.example"]'))
  await settle()
  expect(sheet()).not.toBeNull()
})

test('T-U-112 a covered Browser taking canvas focus leaves a text field elsewhere alone, and focuses its own settings from another panel\'s', async () => {
  const canvas = await mount()
  await openSettings()
  const other = document.createElement('div')
  other.innerHTML = '<textarea></textarea><aside data-settings-sheet><button></button></aside>'
  host.after(other)
  try {
    for (const [selector, kept] of [['textarea', true], ['button', false]] as const) {
      const element = other.querySelector<HTMLElement>(selector)!
      act(() => { element.focus(); canvas.setState({ selection: [], selectionActive: false }) })
      act(() => canvas.setState({ selection: ['node-1'], selectionActive: true }))
      await settle()
      expect(document.activeElement).toBe(kept ? element : close())
    }
  } finally { other.remove() }
})

test('T-U-112 covered in the same step that narrows the toolbar, the address hands its focus to settings', async () => {
  inner.set(800)
  await mount()
  await openSettings()
  act(() => address().focus())
  inner.set(358)
  await settle()
  expect(document.activeElement).toBe(close())
  expect(labels().indexOf('address')).toBeLessThan(labels().indexOf('Browser settings'))
})

test('T-U-112 a click on an empty part of filled settings keeps Escape working', async () => {
  await mount()
  await openSettings()
  expect(sheet().tabIndex).toBe(-1)
  act(() => sheet().focus())
  escape(document.activeElement!)
  expect(sheet()).toBeNull()
})

test.each([
  ['a load error', { type: 'did-fail-load', errorCode: -105, errorDescription: 'ERR_NAME_NOT_RESOLVED', isMainFrame: true }, 'ERR_NAME_NOT_RESOLVED'],
  ['a crash', { type: 'render-process-gone', reason: 'crashed' }, 'Reload'],
] as const)('T-U-113 closing settings keeps the page hidden for %s', async (_name, event, message) => {
  await mount()
  await openSettings()
  act(() => emit({ panelId: 'browser-1', webContentsId: 41, ...event } as Partial<BrowserViewEvent>))
  escape(close())
  await relayout()
  expect(sheet()).toBeNull()
  expect(host.textContent).toContain(message)
  expect(pageVisible()).toBe(false)
})
