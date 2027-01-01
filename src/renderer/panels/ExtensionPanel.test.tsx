// =============================================================================
// ExtensionPanel — resolves its proxy URL for the OWNING workspace. Regression:
// the panel used to read workspaceId from window.location.search, which is empty
// in the main window, so every reverse-API call (and the server's COOPERATE_API
// session) resolved no workspace — storage returned `no-storage`, openFile /
// createPanel targeted nothing, and the page reported "no workspace selected".
// The workspaceId MUST come from the panel prop renderPanelComponent supplies.
// =============================================================================

import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../lib/portalRegistry', () => ({ portalRegistry: { register: vi.fn(), unregister: vi.fn() } }))

import ExtensionPanel, { readDroppedFiles, clampText, guestScrollbarCss, consoleLogLevel } from './ExtensionPanel'
import { useExtensionsStore } from '../stores/extensionsStore'
import { useAppStore } from '../stores/appStore'
import { applyTheme, getActiveTheme } from '../lib/themeManager'
import { extensionPanelTheme } from '../../shared/extensionPanelTheme'
import { CATE_HOST_EVENT } from '../../shared/ipc-channels'
import type { ExtensionView } from '../../shared/extensionData'

const proxyUrl = vi.fn(async (_args: { extensionId: string; workspaceId: string; panelId: string }) => ({
  url: 'http://127.0.0.1:9/ext/tok/?x',
  preloadPath: '/p/extensionHost.js',
}))
const panelClosed = vi.fn()
const panelLog = vi.fn()

/** An extension from before the agent built them: no item, never says ready. */
const kitchenSink: ExtensionView = {
  id: 'cate.kitchensink', name: 'Kitchen Sink', icon: null, version: 1, state: 'ready', origin: 'legacy', removed: false, whenToUse: '', howTo: null,
  serverBacked: false, access: [], buildChat: null, buildWorkspace: null, declared: { name: 'Kitchen Sink', icon: null, whenToUse: '' }, itemKinds: [], recordKinds: [],
}

let guestFocus: ((event: { webContentsId: number }) => void) | null = null
let container: HTMLDivElement
let root: Root

function mount(props: { workspaceId: string }): void {
  ;(window as unknown as { electronAPI: unknown }).electronAPI = {
    extensionProxyUrl: proxyUrl,
    extensionPanelClosed: panelClosed,
    extensionServerRestart: vi.fn(async () => undefined),
    extensionPanelLog: panelLog,
    onExtensionPanelReload: vi.fn(() => () => {}),
    // The panel ensures the extension registry is loaded (for the files.drop scope).
    extensionList: vi.fn(async () => []),
    extensionInstalled: vi.fn(async () => [kitchenSink]),
    extensionApprovals: vi.fn(async () => []),
    onExtensionsChanged: vi.fn(),
    onContextGuestFocus: vi.fn((callback: (event: { webContentsId: number }) => void) => { guestFocus = callback; return () => {} }),
  }
  act(() => {
    useExtensionsStore.setState({ entries: [], installed: [kitchenSink], approvals: [], installedLoaded: true })
    useAppStore.setState({ workspaces: [] } as never)
  })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => {
    root.render(
      <ExtensionPanel
        panelId="panel-1"
        workspaceId={props.workspaceId}
        extensionId="cate.kitchensink"
        extensionPanelId="main"
      />,
    )
  })
}

/** The panel's webview, with the methods Electron gives it. */
function guestPage() {
  const webview = container.querySelector('webview') as HTMLElement & { send: ReturnType<typeof vi.fn>; insertCSS: ReturnType<typeof vi.fn>; removeInsertedCSS: ReturnType<typeof vi.fn> }
  if (!webview.send) {
    webview.send = vi.fn()
    webview.insertCSS = vi.fn(async (_css: string) => 'css-key')
    webview.removeInsertedCSS = vi.fn(async (_key: string) => undefined)
  }
  return webview
}
const emit = (type: string, fields: Record<string, unknown> = {}) => act(() => { guestPage().dispatchEvent(Object.assign(new Event(type), fields)) })

beforeEach(() => {
  vi.clearAllMocks()
  // Simulate the real main window: a query string that does NOT carry workspaceId.
  window.history.replaceState({}, '', '/index.html?window=main')
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
})

describe('ExtensionPanel', () => {
  it('resolves the proxy URL with the prop workspaceId, not the (empty) URL param', async () => {
    mount({ workspaceId: 'ws-real-123' })
    // Let the resolve effect's promise settle.
    await act(async () => { await Promise.resolve() })

    expect(proxyUrl).toHaveBeenCalledTimes(1)
    expect(proxyUrl).toHaveBeenCalledWith({
      extensionId: 'cate.kitchensink',
      workspaceId: 'ws-real-123',
      panelId: 'panel-1',
      mountId: expect.any(String),
    })
    // Guard the exact regression: never the empty string the URL param would give.
    expect(proxyUrl.mock.calls[0][0].workspaceId).not.toBe('')
  })

  it('reports the panel closed for the same workspace on unmount', async () => {
    mount({ workspaceId: 'ws-real-123' })
    await act(async () => { await Promise.resolve() })
    act(() => { root.unmount() })
    // The close names the mount that opened it, so main lets go of that mount's hold only (GAP-062).
    expect(panelClosed).toHaveBeenCalledWith({
      extensionId: 'cate.kitchensink',
      workspaceId: 'ws-real-123',
      panelId: 'panel-1',
      mountId: (proxyUrl.mock.calls[0][0] as { mountId?: string }).mountId,
    })
    // Re-mount a throwaway so afterEach's unmount has a live root.
    mount({ workspaceId: 'ws-real-123' })
  })

  it('injects the app scrollbar CSS into the guest at dom-ready', async () => {
    mount({ workspaceId: 'ws-real-123' })
    await act(async () => { await Promise.resolve() })

    const webview = container.querySelector('webview') as HTMLElement & { insertCSS?: unknown }
    expect(webview).toBeTruthy()
    const insertCSS = vi.fn(async (_css: string) => 'css-key')
    webview.insertCSS = insertCSS
    act(() => { webview.dispatchEvent(new Event('dom-ready')) })

    expect(insertCSS).toHaveBeenCalledTimes(1)
    expect(insertCSS.mock.calls[0][0]).toContain('::-webkit-scrollbar')
  })

  it('sets the preload for a proxied guest', async () => {
    mount({ workspaceId: 'ws-real-123' })
    await act(async () => { await Promise.resolve() })
    const webview = container.querySelector('webview') as HTMLElement
    expect(webview.getAttribute('preload')).toBe('file:///p/extensionHost.js')
  })
})

describe('the broken state (REQ-018.1)', () => {
  it('T-I-001: an extension whose files are missing shows the broken state with that error, and no page', async () => {
    proxyUrl.mockResolvedValue({ error: 'The extension\'s files are missing', messageRef: { key: 'extensions:states.broken.filesMissing' } } as never)
    mount({ workspaceId: 'ws-other' })
    await act(async () => { await Promise.resolve() })
    expect(container.querySelector('webview')).toBeNull()
    const broken = container.querySelector('[data-extension-state="broken"]')!
    expect(broken.textContent).toContain('This extension didn\'t load')
    expect(broken.querySelector('[data-extension-error]')).toBeNull()
    act(() => { (broken.querySelector('button[aria-expanded]') as HTMLButtonElement).click() })
    expect(broken.querySelector('[data-extension-error]')!.textContent).toBe('The extension\'s files are missing')
  })

  it('T-I-001: a page that failed for another reason says that reason, not that files are missing', async () => {
    mount({ workspaceId: 'ws-other' })
    await act(async () => { await Promise.resolve() })
    // It is loaded again once by itself, and fails again.
    for (let load = 0; load < 2; load++) {
      emit('did-fail-load', { errorCode: -102, errorDescription: 'ERR_CONNECTION_REFUSED', validatedURL: 'http://127.0.0.1:9/ext/tok/', isMainFrame: true })
      await act(async () => { await Promise.resolve() })
    }
    const broken = container.querySelector('[data-extension-state="broken"]')!
    act(() => { (broken.querySelector('button[aria-expanded]') as HTMLButtonElement).click() })
    expect(broken.querySelector('[data-extension-error]')!.textContent).toBe('The extension\'s page failed to load: ERR_CONNECTION_REFUSED')
  })
})

describe('what the panel records (REQ-027.1)', () => {
  const entry = (fields: Record<string, unknown>) => ({ extensionId: 'cate.kitchensink', workspaceId: 'ws-real-123', panelId: 'panel-1', ...fields })
  async function open() { mount({ workspaceId: 'ws-real-123' }); await act(async () => { await Promise.resolve() }) }

  it('T-U-073: console warnings and errors are recorded with panel, level, message, file and line', async () => {
    await open()
    emit('console-message', { level: 2, message: 'Slow render', line: 12, sourceId: 'http://127.0.0.1:9/ext/tok/board.js' })
    emit('console-message', { level: 3, message: 'note is undefined', line: 40, sourceId: 'http://127.0.0.1:9/ext/tok/board.js' })
    expect(panelLog.mock.calls.map(call => call[0])).toStrictEqual([
      entry({ level: 'warning', message: 'Slow render', file: 'board.js', line: 12 }),
      entry({ level: 'error', message: 'note is undefined', file: 'board.js', line: 40 }),
    ])
  })

  it('T-U-073: a file is named by its path in the extension, never by the panel\'s address; a file from elsewhere keeps its address', async () => {
    await open()
    emit('console-message', { level: 3, message: 'nested', line: 3, sourceId: 'http://127.0.0.1:9/ext/tok/parts/My%20Chart.jsx?v=2' })
    emit('console-message', { level: 3, message: 'the page itself', line: 1, sourceId: 'http://127.0.0.1:9/ext/tok/?x' })
    emit('console-message', { level: 3, message: 'elsewhere', line: 7, sourceId: 'https://cdn.example.com/lib.js' })
    emit('console-message', { level: 3, message: 'another route', line: 9, sourceId: 'http://127.0.0.1:9/ext/other/board.js' })
    emit('console-message', { level: 3, message: 'no source' })
    const recorded = panelLog.mock.calls.map(call => call[0])
    expect(recorded).toStrictEqual([
      entry({ level: 'error', message: 'nested', file: 'parts/My Chart.jsx', line: 3 }),
      entry({ level: 'error', message: 'the page itself', line: 1 }),
      entry({ level: 'error', message: 'elsewhere', file: 'https://cdn.example.com/lib.js', line: 7 }),
      entry({ level: 'error', message: 'another route', file: 'http://127.0.0.1:9/ext/other/board.js', line: 9 }),
      entry({ level: 'error', message: 'no source' }),
    ])
    expect(JSON.stringify(recorded.slice(0, 2))).not.toContain('tok')
  })

  it('T-U-073: the level is read as a number or as a word; logs and debug lines are not recorded', async () => {
    await open()
    emit('console-message', { level: 0, message: 'verbose' })
    emit('console-message', { level: 1, message: 'info' })
    emit('console-message', { level: 'info', message: 'info' })
    expect(panelLog).not.toHaveBeenCalled()
    emit('console-message', { level: 'error', message: 'boom' })
    expect(panelLog).toHaveBeenCalledWith(entry({ level: 'error', message: 'boom' }))
    expect([consoleLogLevel(2), consoleLogLevel('warning'), consoleLogLevel(3), consoleLogLevel(1), consoleLogLevel(undefined)]).toStrictEqual(['warning', 'warning', 'error', null, null])
  })

  it('T-U-073: a failed load is recorded with the address it failed on, for sub-frames too; an aborted one is not', async () => {
    await open()
    emit('did-fail-load', { errorCode: -3, errorDescription: 'ERR_ABORTED', validatedURL: 'http://127.0.0.1:9/ext/tok/', isMainFrame: true })
    expect(panelLog).not.toHaveBeenCalled()
    emit('did-fail-load', { errorCode: -6, errorDescription: 'ERR_FILE_NOT_FOUND', validatedURL: 'http://127.0.0.1:9/ext/tok/frame.html', isMainFrame: false })
    expect(panelLog).toHaveBeenCalledWith(entry({ level: 'load', message: 'ERR_FILE_NOT_FOUND', file: 'frame.html' }))
  })

  it('T-U-073: a crash and a hang are recorded', async () => {
    await open()
    emit('unresponsive')
    expect(panelLog).toHaveBeenLastCalledWith(entry({ level: 'unresponsive', message: 'The panel stopped responding' }))
    emit('render-process-gone', { details: { reason: 'oom' } })
    expect(panelLog).toHaveBeenLastCalledWith(entry({ level: 'crash', message: 'oom' }))
    expect(panelLog).toHaveBeenCalledTimes(2)
  })

  it('T-U-073: a log the bridge cannot take does not break the panel', async () => {
    await open()
    panelLog.mockImplementationOnce(() => { throw new Error('closed') })
    emit('console-message', { level: 3, message: 'boom' })
    expect(container.querySelector('webview')).toBeTruthy()
  })
})

describe('a theme switch (REQ-020)', () => {
  it('T-U-061: reaches the open panel as an event, with new scrollbar rules, without reloading it', async () => {
    mount({ workspaceId: 'ws-real-123' })
    await act(async () => { await Promise.resolve() })
    const page = guestPage()
    emit('dom-ready')
    await act(async () => { await Promise.resolve() })
    page.insertCSS.mockClear()
    await act(async () => { applyTheme('cooperate-light'); await Promise.resolve(); await Promise.resolve() })
    expect(page.send).toHaveBeenCalledWith(CATE_HOST_EVENT, { panelId: 'panel-1', topic: 'theme.change', payload: extensionPanelTheme(getActiveTheme()) })
    expect(getActiveTheme().id).toBe('cooperate-light')
    expect(page.removeInsertedCSS).toHaveBeenCalledWith('css-key')
    expect(page.insertCSS).toHaveBeenCalledTimes(1)
    expect(container.querySelector('webview')).toBe(page)
    expect(proxyUrl).toHaveBeenCalledTimes(1)
    act(() => applyTheme('cooperate-dark'))
    expect(page.send.mock.calls.filter(([channel]) => channel === CATE_HOST_EVENT)).toHaveLength(2)
  })

  it('a page of this computer that never says it is ready isn\'t covered while it goes on loading', async () => {
    vi.useFakeTimers()
    mount({ workspaceId: 'ws-real-123' })
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
    expect(container.querySelector('webview')).toBeTruthy()
    expect(container.querySelector('[data-testid="extension-loading"]')).toBeNull()
    vi.useRealTimers()
  })

  it('while the page loads, the panel is the surface colour, and after a second says what it loads', async () => {
    vi.useFakeTimers()
    let finish: (value: { url: string; preloadPath: string }) => void = () => {}
    proxyUrl.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    mount({ workspaceId: 'ws-real-123' })
    const loading = container.querySelector('[data-extension-loading]')!
    expect(loading.className).toContain('bg-surface-0')
    expect(loading.textContent).toBe('')
    await act(async () => { await vi.advanceTimersByTimeAsync(1_500) })
    expect(container.querySelector('[data-testid="extension-loading"]')!.textContent).toContain('Loading Kitchen Sink…')
    vi.useRealTimers()
    await act(async () => { finish({ url: 'http://127.0.0.1:9/ext/tok/?x', preloadPath: '/p/extensionHost.js' }) })
    expect(container.querySelector('webview')).toBeTruthy()
  })
})

describe('guestScrollbarCss', () => {
  it('bakes the host theme thumb colors into the injected rules', () => {
    document.documentElement.style.setProperty('--scrollbar-thumb', 'rgba(1,2,3,0.5)')
    document.documentElement.style.setProperty('--scrollbar-thumb-hover', 'rgba(4,5,6,0.7)')
    const css = guestScrollbarCss()
    expect(css).toContain('::-webkit-scrollbar-thumb{background:rgba(1,2,3,0.5);border-radius:3px}')
    expect(css).toContain(':hover{background:rgba(4,5,6,0.7)}')
    document.documentElement.style.removeProperty('--scrollbar-thumb')
    document.documentElement.style.removeProperty('--scrollbar-thumb-hover')
  })

  it('falls back to the dark defaults when the vars are unset', () => {
    const css = guestScrollbarCss()
    expect(css).toContain('rgba(255,255,255,0.15)')
    expect(css).toContain('rgba(255,255,255,0.25)')
  })
})

// A minimal DataTransfer stand-in: jsdom doesn't construct one with files.
function fakeDataTransfer(opts: { files?: File[]; data?: Record<string, string> }): DataTransfer {
  const data = opts.data ?? {}
  return {
    files: opts.files ?? [],
    getData: (type: string) => data[type] ?? '',
  } as unknown as DataTransfer
}

describe('clampText — byte-aware drop cap', () => {
  const MAX_DROP_BYTES = 32 * 1024 * 1024

  it('leaves an ASCII string under the byte budget untouched', () => {
    const out = clampText('hello')
    expect(out.truncated).toBe(false)
    expect(out.text).toBe('hello')
  })

  it('clamps multi-byte (3-byte) text to the BYTE budget, not the code-unit length', () => {
    // 'あ' is one UTF-16 code unit but 3 UTF-8 bytes. Pick a length whose
    // code-unit count stays under the cap while the UTF-8 size exceeds it — the
    // old text.length check let this whole ~36MB payload through.
    const charCount = Math.ceil(MAX_DROP_BYTES / 2) // ~16.7M chars < cap (code units)
    const text = 'あ'.repeat(charCount)
    expect(text.length).toBeLessThan(MAX_DROP_BYTES) // UTF-16 length passes old check
    expect(new TextEncoder().encode(text).length).toBeGreaterThan(MAX_DROP_BYTES)

    const out = clampText(text)
    expect(out.truncated).toBe(true)
    const outBytes = new TextEncoder().encode(out.text).length
    expect(outBytes).toBeLessThanOrEqual(MAX_DROP_BYTES)
    // Cut on a char boundary: no replacement char / split sequence at the end.
    expect(out.text.endsWith('あ')).toBe(true)
  })
})

describe('readDroppedFiles', () => {
  it('reads OS File drops in-renderer (no IPC, resolves path via getPathForFile)', async () => {
    const fsReadFile = vi.fn()
    const getPathForFile = vi.fn(() => '/Users/me/.claude/projects/x/sess.jsonl')
    ;(window as unknown as { electronAPI: unknown }).electronAPI = { fsReadFile, getPathForFile }

    const file = new File(['{"type":"session"}\n'], 'sess.jsonl', { type: 'application/json' })
    const out = await readDroppedFiles(fakeDataTransfer({ files: [file] }), 'ws-1')

    expect(out).toStrictEqual([
      {
        name: 'sess.jsonl',
        path: '/Users/me/.claude/projects/x/sess.jsonl',
        text: '{"type":"session"}\n',
        size: file.size,
        truncated: false,
      },
    ])
    // OS files are read client-side; fsReadFile must NOT be called.
    expect(fsReadFile).not.toHaveBeenCalled()
  })

  it('reads Cate file-explorer paths over IPC (application/cate-files)', async () => {
    const fsReadFile = vi.fn(async (p: string) => `content-of:${p}`)
    ;(window as unknown as { electronAPI: unknown }).electronAPI = { fsReadFile, getPathForFile: vi.fn() }

    const dt = fakeDataTransfer({
      data: { 'application/cate-files': JSON.stringify(['/ws/.cooperate/a.jsonl', '/ws/.cooperate/b.jsonl']) },
    })
    const out = await readDroppedFiles(dt, 'ws-7')

    expect(fsReadFile).toHaveBeenCalledWith('/ws/.cooperate/a.jsonl', 'ws-7')
    expect(out.map((f) => f.name)).toStrictEqual(['a.jsonl', 'b.jsonl'])
    expect(out[0].text).toBe('content-of:/ws/.cooperate/a.jsonl')
  })

  it('falls back to the single application/cate-file path', async () => {
    const fsReadFile = vi.fn(async () => 'x')
    ;(window as unknown as { electronAPI: unknown }).electronAPI = { fsReadFile, getPathForFile: vi.fn() }
    const dt = fakeDataTransfer({ data: { 'application/cate-file': '/ws/only.jsonl' } })
    const out = await readDroppedFiles(dt, 'ws-1')
    expect(out).toHaveLength(1)
    expect(out[0].path).toBe('/ws/only.jsonl')
  })

  it('skips files whose IPC read is denied (outside the workspace)', async () => {
    const fsReadFile = vi.fn(async () => { throw new Error('Access denied') })
    ;(window as unknown as { electronAPI: unknown }).electronAPI = { fsReadFile, getPathForFile: vi.fn() }
    const dt = fakeDataTransfer({ data: { 'application/cate-file': '/etc/passwd' } })
    const out = await readDroppedFiles(dt, 'ws-1')
    expect(out).toStrictEqual([])
  })
})
