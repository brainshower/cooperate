// =============================================================================
// useCateHostActionResponder — renderer half of the extension reverse API,
// rendered. Main forwards a guest's state-mutating cate.* call here; this hook
// executes it against the app store and replies. We drive each Kitchen Sink
// action (editor.openFile, canvas.createPanel, panel.setTitle) through the
// captured CATE_HOST_ACTION callback and assert it reuses the SAME panel-open
// path the file explorer uses — including resolving an extension's relative
// path to an absolute one (the "blank panel" regression).
// =============================================================================

import React from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react'
import { FLUSH_WINDOW_PANEL_REPORT } from '../../shared/ipc-channels'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ROOT = '/Users/dev/repo'
const WS = 'ws-1'
// A REMOTE workspace: the store holds a locator URI as rootPath, but
// cate.workspace.get hands the extension the BARE path (/srv/proj). An absolute
// path the extension echoes back must resolve against the bare form.
const REMOTE_WS = 'ws-remote'
const REMOTE_ROOT_BARE = '/srv/proj'
const REMOTE_ROOT_LOCATOR = `cooperate-runtime://srv_a1${REMOTE_ROOT_BARE}`

const h = vi.hoisted(() => ({
  createWorkerPanel: vi.fn(async () => ({ panelId: 'worker-panel', sessionId: 'cate-direct:worker-chat' })),
  openFileAsPanel: vi.fn(() => 'new-editor-id'),
  revealPanel: vi.fn(async () => true),
  closePanelWithConfirm: vi.fn(async () => true),
  createExtensionPanel: vi.fn(() => 'new-ext-id'),
  updatePanelTitle: vi.fn(),
  editorCreate: vi.fn(() => 'reg-editor-id'),
  browserCreate: vi.fn(() => 'reg-browser-id'),
  placementForBackgroundPanel: vi.fn(),
  setPendingReveal: vi.fn(),
  initializePanelCreatorActorId: vi.fn(),
  updatePanelName: vi.fn(),
  activePanelId: null as string | null,
  createMap: vi.fn(() => 'new-map-panel'),
  flushWindowPanelReport: vi.fn<() => Promise<void>>(),
}))

vi.mock('../lib/agent/teamWorkerPanel', () => ({ createWorkerPanel: h.createWorkerPanel }))

const terminalDriver = vi.hoisted(() => ({
  handleTerminalMethod: vi.fn(async () => ({ ok: true as const, result: { panelId: 't1', alt: false, text: 'x' } })),
}))
vi.mock('../lib/terminal/terminalDriver', () => ({ handleTerminalMethod: terminalDriver.handleTerminalMethod }))
const browserDriver = vi.hoisted(() => ({
  handleBrowserMethod: vi.fn(async () => ({ ok: true as const, result: { clicked: true } })),
}))
vi.mock('../lib/browser/browserDriver', () => ({ handleBrowserMethod: browserDriver.handleBrowserMethod }))

vi.mock('../lib/fs/fileRouting', async importOriginal => ({ ...await importOriginal<typeof import('../lib/fs/fileRouting')>(), openFileAsPanel: h.openFileAsPanel }))
vi.mock('../lib/workspace/panelReveal', () => ({ revealPanel: h.revealPanel }))
vi.mock('../lib/workspace/fitShownPanel', () => ({ fitShownPanel: vi.fn() }))
vi.mock('../lib/workspace/windowPanelSync', () => ({ flushWindowPanelReport: h.flushWindowPanelReport }))
vi.mock('../lib/workspace/canvasAccess', () => ({ placementForBackgroundPanel: h.placementForBackgroundPanel }))
vi.mock('../lib/closePanelWithConfirm', () => ({ closePanelWithConfirm: h.closePanelWithConfirm }))
vi.mock('../lib/editor/editorReveal', () => ({ setPendingReveal: h.setPendingReveal }))
const outline = vi.hoisted(() => ({ toggleEditorOutline: vi.fn() }))
vi.mock('../lib/editor/toggleEditorOutline', () => ({ toggleEditorOutline: outline.toggleEditorOutline }))
const panelLink = vi.hoisted(() => ({ open: vi.fn(async (_workspaceId: string, _href: unknown): Promise<unknown> => ({ ok: true, panelId: 'browser-9' })) }))
vi.mock('../lib/editor/openPanelLink', () => ({ openPanelLink: panelLink.open }))
vi.mock('../lib/activePanel', () => ({ getActivePanelId: () => h.activePanelId }))
vi.mock('../workspaceSearch/pinnedPlacement', () => ({ showTargetPlacement: () => undefined }))
vi.mock('../shared/resourceReveal', () => ({ requestResourceRevealConfirmed: vi.fn(async () => true) }))
vi.mock('../lib/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../panels/registry', () => ({
  PANEL_REGISTRY: {
    editor: { create: h.editorCreate },
    browser: { create: h.browserCreate },
    extension: { create: vi.fn() },
  },
}))
vi.mock('../stores/appStore', () => ({
  useAppStore: {
    getState: () => ({
      // `host-panel` lives in THIS window's store; a detached panel would be
      // absent (drives the panel.setTitle not-in-window reply).
      workspaces: [
        {
          id: WS,
          rootPath: ROOT,
          panels: {
            'host-panel': { id: 'host-panel', type: 'terminal', title: 'Term' },
            'ed-1': { id: 'ed-1', type: 'editor', title: 'a.ts', filePath: `${ROOT}/src/a.ts` },
            'br-1': {
              id: 'br-1',
              type: 'browser',
              title: 'Docs',
              tabs: [{ id: 'br-1-tab', url: 'https://docs.example/', title: '' }],
              activeTabId: 'br-1-tab',
            },
            'map-1': { id: 'map-1', type: 'map', title: 'Launch map', mapId: 'map_launch' },
            'br-2': {
              id: 'br-2',
              type: 'browser',
              title: 'New Tab',
              tabs: [{ id: 'br-2-tab', url: 'cooperate://newtab', title: '' }],
              activeTabId: 'br-2-tab',
            },
          },
        },
        { id: REMOTE_WS, rootPath: REMOTE_ROOT_LOCATOR, panels: {} },
      ],
      createExtensionPanel: h.createExtensionPanel,
      createMap: h.createMap,
      updatePanelTitle: h.updatePanelTitle,
      initializePanelCreatorActorId: h.initializePanelCreatorActorId,
      updatePanelName: h.updatePanelName,
    }),
  },
}))

import { useCateHostActionResponder } from './useExtensionHostActionResponder'
import { terminalRegistry } from '../lib/terminal/terminalRegistry'

// Capture the action callback main would invoke, and the replies the hook sends.
let actionCb: ((payload: unknown) => unknown) | null = null
const replies: Array<{ requestId: string; ok: boolean; result?: unknown; error?: string }> = []

// openFile stats its target before opening; default to "exists, is a file".
const fsStat = vi.fn(async (_path: string, _workspaceId?: string) => ({ isDirectory: false, isFile: true }))

function installElectronAPI(): void {
  ;(window as unknown as { electronAPI: unknown }).electronAPI = {
    onCateHostAction: (cb: (payload: unknown) => unknown) => {
      actionCb = cb
      return () => { actionCb = null }
    },
    cateHostActionReply: (payload: { requestId: string; ok: boolean; result?: unknown; error?: string }) => {
      replies.push(payload)
    },
    fsStat,
  }
}

function Harness(): React.ReactElement | null {
  useCateHostActionResponder()
  return null
}

let container: HTMLDivElement
let root: Root

/** Fire one forwarded action and wait for the hook's async handler + reply. */
async function fire(method: string, args: unknown, extra?: Partial<{
  panelId: string
  extensionId: string
  workspaceId: string
  actor: { id: string; displayName: string; kind: 'agent' | 'human'; color: string }
}>): Promise<void> {
  await act(async () => {
    await actionCb!({
      requestId: `req-${method}`,
      workspaceId: extra?.workspaceId ?? WS,
      panelId: extra?.panelId ?? 'host-panel',
      extensionId: extra?.extensionId ?? 'cate.kitchensink',
      method,
      args,
      ...(extra?.actor ? { actor: extra.actor } : {}),
    })
  })
}

const BACKGROUND_PLACEMENT = { target: 'canvas', canvasPanelId: 'canvas-1', focus: false }

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.clearAllMocks()
  fsStat.mockResolvedValue({ isDirectory: false, isFile: true })
  h.placementForBackgroundPanel.mockReturnValue(BACKGROUND_PLACEMENT)
  h.activePanelId = null
  actionCb = null
  replies.length = 0
  installElectronAPI()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => { root.render(<Harness />) })
})

afterEach(async () => {
  act(() => { root.unmount() })
  container.remove()
  try {
    // Finish panel pulses and layout writes before jsdom tears down the window.
    await vi.runOnlyPendingTimersAsync()
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})

describe('useCateHostActionResponder', () => {
  it('replies to a panel discovery refresh after the report is acknowledged', async () => {
    let acknowledge!: () => void
    h.flushWindowPanelReport.mockReturnValueOnce(new Promise<void>(resolve => { acknowledge = resolve }))
    const response = fire(FLUSH_WINDOW_PANEL_REPORT, {})
    expect(h.flushWindowPanelReport).toHaveBeenCalledOnce()
    expect(replies).toStrictEqual([])
    acknowledge()
    await response
    expect(replies).toStrictEqual([{ requestId: `req-${FLUSH_WINDOW_PANEL_REPORT}`, ok: true, result: { ok: true } }])
  })

  it('T-U-3.2.19 passes the host action actor triple to the browser driver', async () => {
    const actor = { id: 'agent:a', displayName: 'Agent A', kind: 'agent' as const, color: '#d05c5c' }
    await fire('cate.browser.click', { panelId: 'br-1', ref: '@s1e1' }, { actor })
    expect(browserDriver.handleBrowserMethod).toHaveBeenCalledWith(
      WS,
      'cate.browser.click',
      { panelId: 'br-1', ref: '@s1e1' },
      actor,
    )
  })

  it('subscribes once mounted', () => {
    expect(actionCb).toBeTypeOf('function')
  })

  it('shows terminal text only when the terminal search finds it', async () => {
    const find = vi.spyOn(terminalRegistry, 'findNext').mockReturnValueOnce(true).mockReturnValueOnce(false)
    await fire('cate.show', { kind: 'terminal', panelId: 'term-1', itemId: 'needle' })
    expect(replies.at(-1)).toMatchObject({ ok: true, result: { panelShown: true, targetShown: true } })
    await fire('cate.show', { kind: 'terminal', panelId: 'term-1', itemId: 'missing' })
    expect(replies.at(-1)).toMatchObject({ ok: true, result: { panelShown: true, targetShown: false } })
    expect(find).toHaveBeenCalledWith('term-1', 'needle')
    find.mockRestore()
  })

  it('shows a map in the window this renderer already has open for it, even before main knows of that window', async () => {
    ;(window as unknown as { electronAPI: Record<string, unknown> }).electronAPI.mapState = vi.fn(async () => ({ maps: { map_launch: { nodes: [{ id: 'nod_1' }] } } }))
    h.createMap.mockClear()
    // Main passed no panelId: it has not heard of map-1 yet.
    await fire('cate.show', { kind: 'map', id: 'map_launch', itemId: 'nod_1' })
    expect(h.createMap).not.toHaveBeenCalled()
    expect(h.revealPanel).toHaveBeenCalledWith(WS, 'map-1', { retry: true })
    expect(replies.at(-1)).toMatchObject({ ok: true, result: { panelId: 'map-1', panelShown: true, targetShown: true } })
  })

  it('opens a file with background placement and does not reveal/focus it', async () => {
    await fire('cate.editor.openFile', { path: 'package.json' })

    expect(h.openFileAsPanel).toHaveBeenCalledWith(WS, `${ROOT}/package.json`, undefined, BACKGROUND_PLACEMENT)
    expect(h.placementForBackgroundPanel).toHaveBeenCalled()
    expect(h.revealPanel).not.toHaveBeenCalled()
    expect(replies).toContainEqual({ requestId: 'req-cate.editor.openFile', ok: true, result: { panelId: 'new-editor-id', filePath: `${ROOT}/package.json`, type: 'editor', created: true } })
  })

  it('records the opening agent as the creator of a panel it opens a file into', async () => {
    await fire('cate.editor.openFile', { path: 'report.pdf', creatorActorId: 'pi:opener' })
    expect(h.openFileAsPanel).toHaveBeenCalledTimes(1)
    expect(h.initializePanelCreatorActorId).toHaveBeenCalledWith(WS, 'new-editor-id', 'pi:opener')
  })

  it('keeps the creator of an open panel an agent only reveals', async () => {
    await fire('cate.editor.openFile', { path: 'src/a.ts', creatorActorId: 'pi:opener' })
    expect(h.openFileAsPanel).not.toHaveBeenCalled()
    expect(h.initializePanelCreatorActorId).not.toHaveBeenCalled()
    expect(replies).toContainEqual({ requestId: 'req-cate.editor.openFile', ok: true, result: { panelId: 'ed-1', filePath: `${ROOT}/src/a.ts`, type: 'editor' } })
  })

  it('records no creator for an open with no calling agent', async () => {
    await fire('cate.editor.openFile', { path: 'package.json' })
    expect(h.openFileAsPanel).toHaveBeenCalledTimes(1)
    expect(h.initializePanelCreatorActorId).not.toHaveBeenCalled()
  })

  it('reuses an open editor without focusing or creating another panel', async () => {
    await fire('cate.editor.openFile', { path: 'src/a.ts', line: 9, column: 2 })
    expect(h.openFileAsPanel).not.toHaveBeenCalled()
    expect(h.revealPanel).not.toHaveBeenCalled()
    expect(h.setPendingReveal).toHaveBeenCalledWith('ed-1', { line: 9, column: 2, focus: false })
    expect(replies).toContainEqual({ requestId: 'req-cate.editor.openFile', ok: true, result: { panelId: 'ed-1', filePath: `${ROOT}/src/a.ts`, type: 'editor' } })
  })

  it('honors an optional { line } via a one-shot editor reveal (the search/link path)', async () => {
    await fire('cate.editor.openFile', { path: 'src/app.ts', line: 42, column: 7 })
    expect(h.setPendingReveal).toHaveBeenCalledWith('new-editor-id', { line: 42, column: 7 })
  })

  it('T-U-036: PDF page is passed through the host action into document creation', async () => {
    await fire('cate.editor.openFile', { path: 'report.pdf', page: 3 })
    expect(h.openFileAsPanel).toHaveBeenCalledWith(WS, `${ROOT}/report.pdf`, undefined, BACKGROUND_PLACEMENT, 3)
    expect(replies).toContainEqual({ requestId: 'req-cate.editor.openFile', ok: true, result: { panelId: 'new-editor-id', filePath: `${ROOT}/report.pdf`, type: 'document', created: true } })
    expect(h.setPendingReveal).not.toHaveBeenCalled()
  })

  it('opens Markdown rendered with its outline for --preview --outline', async () => {
    outline.toggleEditorOutline.mockClear()
    await fire('cate.editor.openFile', { path: 'docs/report.md', preview: true, outline: true })
    expect(h.openFileAsPanel).toHaveBeenCalledWith(WS, `${ROOT}/docs/report.md`, undefined, BACKGROUND_PLACEMENT, undefined, { markdownPreview: true })
    expect(outline.toggleEditorOutline).toHaveBeenCalledWith(WS, 'new-editor-id')
  })

  it('ignores --preview for non-Markdown files and opens no outline unless asked', async () => {
    outline.toggleEditorOutline.mockClear()
    await fire('cate.editor.openFile', { path: 'src/app.ts', preview: true })
    expect(h.openFileAsPanel).toHaveBeenCalledWith(WS, `${ROOT}/src/app.ts`, undefined, BACKGROUND_PLACEMENT)
    expect(outline.toggleEditorOutline).not.toHaveBeenCalled()
  })

  it('does not set a reveal when no line is given', async () => {
    await fire('cate.editor.openFile', { path: 'src/app.ts' })
    expect(h.setPendingReveal).not.toHaveBeenCalled()
  })

  it('uses unpinned background canvas placement when no canvas is active', async () => {
    h.placementForBackgroundPanel.mockReturnValue({ target: 'canvas', focus: false })
    await fire('cate.editor.openFile', { path: 'package.json' })
    expect(h.openFileAsPanel).toHaveBeenCalledWith(WS, `${ROOT}/package.json`, undefined, { target: 'canvas', focus: false })
  })

  it('rejects openFile for a nonexistent path instead of opening an empty panel', async () => {
    fsStat.mockRejectedValueOnce(new Error('ENOENT'))
    await fire('cate.editor.openFile', { path: 'missing-file.txt' })
    expect(h.openFileAsPanel).not.toHaveBeenCalled()
    expect(replies).toContainEqual({ requestId: 'req-cate.editor.openFile', ok: false, error: 'file-not-found' })
  })

  it('rejects openFile for a directory', async () => {
    fsStat.mockResolvedValueOnce({ isDirectory: true, isFile: false })
    await fire('cate.editor.openFile', { path: 'src' })
    expect(h.openFileAsPanel).not.toHaveBeenCalled()
    expect(replies).toContainEqual({ requestId: 'req-cate.editor.openFile', ok: false, error: 'path is a directory' })
  })

  it('rejects an absolute openFile path that escapes the workspace root', async () => {
    await fire('cate.editor.openFile', { path: '/etc/hosts' })
    expect(h.openFileAsPanel).not.toHaveBeenCalled()
    expect(replies).toContainEqual({ requestId: 'req-cate.editor.openFile', ok: false, error: 'path outside workspace' })
  })

  it('rejects a relative openFile path that traverses out of the workspace root', async () => {
    await fire('cate.editor.openFile', { path: '../../etc/passwd' })
    expect(h.openFileAsPanel).not.toHaveBeenCalled()
    expect(replies).toContainEqual({ requestId: 'req-cate.editor.openFile', ok: false, error: 'path outside workspace' })
  })

  it('allows an absolute openFile path that is inside the workspace root', async () => {
    await fire('cate.editor.openFile', { path: `${ROOT}/src/app.ts` })
    expect(h.openFileAsPanel).toHaveBeenCalledWith(WS, `${ROOT}/src/app.ts`, undefined, BACKGROUND_PLACEMENT)
  })

  it('accepts an absolute path inside a REMOTE workspace (locator rootPath) and re-attaches the scheme', async () => {
    // Regression: for a remote workspace the store's rootPath is a locator URI,
    // but workspace.get gives the extension the BARE path. An absolute path the
    // extension echoes back (/srv/proj/src/app.ts) must clear the containment
    // check against the bare root — not be rejected as "outside workspace" — and
    // must reach the open path re-encoded as a locator so it routes to the runtime.
    await fire('cate.editor.openFile', { path: `${REMOTE_ROOT_BARE}/src/app.ts` }, { workspaceId: REMOTE_WS })
    expect(h.openFileAsPanel).toHaveBeenCalledWith(
      REMOTE_WS,
      `${REMOTE_ROOT_LOCATOR}/src/app.ts`,
      undefined,
      BACKGROUND_PLACEMENT,
    )
    expect(replies).toContainEqual({ requestId: 'req-cate.editor.openFile', ok: true, result: { panelId: 'new-editor-id', filePath: `${REMOTE_ROOT_LOCATOR}/src/app.ts`, type: 'editor', created: true } })
  })

  it('rejects openFile with no path', async () => {
    await fire('cate.editor.openFile', {})
    expect(h.openFileAsPanel).not.toHaveBeenCalled()
    expect(replies).toContainEqual({ requestId: 'req-cate.editor.openFile', ok: false, error: 'path required' })
  })

  it('REQ-029 routes worker panel allocation to its managed-chat factory', async () => {
    await fire('cate.team.createWorkerPanel', { creatorActorId: 'lead', name: 'Worker' })
    expect(h.createWorkerPanel).toHaveBeenCalledWith(WS, { creatorActorId: 'lead', name: 'Worker' })
    expect(replies).toContainEqual({ requestId: 'req-cate.team.createWorkerPanel', ok: true, result: { panelId: 'worker-panel', sessionId: 'cate-direct:worker-chat' } })
  })

  it('creates an extension panel via canvas.createPanel(extension)', async () => {
    await fire('cate.canvas.createPanel', { type: 'extension', extensionPanelId: 'main' })

    expect(h.createExtensionPanel).toHaveBeenCalledWith(WS, 'cate.kitchensink', 'main', undefined, BACKGROUND_PLACEMENT)
    expect(h.revealPanel).not.toHaveBeenCalled()
    expect(replies).toContainEqual({ requestId: 'req-cate.canvas.createPanel', ok: true, result: { panelId: 'new-ext-id' } })
  })

  it('honors an explicit { position } by placing on the canvas at that point', async () => {
    await fire('cate.canvas.createPanel', { type: 'extension', extensionPanelId: 'main', position: { x: 120, y: 80 } })
    expect(h.createExtensionPanel).toHaveBeenCalledWith(WS, 'cate.kitchensink', 'main', undefined, {
      ...BACKGROUND_PLACEMENT,
      position: { x: 120, y: 80 },
    })
  })

  it('rejects a createPanel(extension) with no extensionPanelId', async () => {
    await fire('cate.canvas.createPanel', { type: 'extension' })
    expect(h.createExtensionPanel).not.toHaveBeenCalled()
    expect(replies).toContainEqual({ requestId: 'req-cate.canvas.createPanel', ok: false, error: 'extensionPanelId required' })
  })

  it('resolves a relative filePath when createPanel spawns a non-extension type', async () => {
    await fire('cate.canvas.createPanel', { type: 'editor', filePath: 'src/index.ts' })
    expect(h.editorCreate).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: WS, placement: BACKGROUND_PLACEMENT, filePath: `${ROOT}/src/index.ts` }),
    )
  })

  // REQ-027 / REQ-028 — every route through this responder is a cate.* call, so
  // a browser panel created here is agent-opened and belongs in the research
  // jar. Supports T-U-034 (resolution) and T-E-014 (no CLI verb picks a jar) at
  // the point where the origin is actually known.
  it('createPanel(browser) is agent-opened, so it takes the research jar', async () => {
    await fire('cate.canvas.createPanel', { type: 'browser', url: 'https://example.test' })
    expect(h.browserCreate).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: WS, url: 'https://example.test', jar: 'research' }),
    )
  })

  it('createPanel(browser) ignores a caller-supplied jar', async () => {
    // The smuggling attempt: an agent naming the authenticated jar in its args.
    // The responder must hard-code the jar rather than read it.
    await fire('cate.canvas.createPanel', { type: 'browser', jar: 'authenticated', browserJar: 'authenticated' })
    expect(h.browserCreate).toHaveBeenCalledWith(expect.objectContaining({ jar: 'research' }))
  })

  it('createPanel with a name gives the new panel that registered name; without one it names nothing', async () => {
    await fire('cate.canvas.createPanel', { type: 'browser', url: 'https://example.test', name: ' research ' })
    expect(h.updatePanelName).toHaveBeenCalledWith(WS, 'reg-browser-id', 'research')
    expect(replies).toContainEqual({ requestId: 'req-cate.canvas.createPanel', ok: true, result: { panelId: 'reg-browser-id', panelName: 'research' } })
    h.updatePanelName.mockClear()
    await fire('cate.canvas.createPanel', { type: 'browser', url: 'https://example.test' })
    expect(h.updatePanelName).not.toHaveBeenCalled()
  })

  it('rejects an unknown panel type', async () => {
    await fire('cate.canvas.createPanel', { type: 'bogus' })
    expect(replies).toContainEqual({ requestId: 'req-cate.canvas.createPanel', ok: false, error: 'unknown panel type' })
  })

  it('retitles the host panel via panel.setTitle', async () => {
    await fire('cate.panel.setTitle', { title: 'Renamed' }, { panelId: 'host-panel' })
    expect(h.updatePanelTitle).toHaveBeenCalledWith(WS, 'host-panel', 'Renamed')
    expect(replies).toContainEqual({ requestId: 'req-cate.panel.setTitle', ok: true })
  })

  it('rejects panel.setTitle for a panel not in this window (e.g. detached), instead of a silent no-op', async () => {
    // A panel detached into another window was removed from THIS window's store,
    // so updatePanelTitle would no-op. The responder must report the failure
    // rather than reply ok:true (a silent lie to the extension).
    await fire('cate.panel.setTitle', { title: 'Renamed' }, { panelId: 'detached-panel' })
    expect(h.updatePanelTitle).not.toHaveBeenCalled()
    expect(replies).toContainEqual({ requestId: 'req-cate.panel.setTitle', ok: false, error: 'panel-not-in-window' })
  })

  it('replies unsupported for an unknown method', async () => {
    await fire('cate.unknown.method', {})
    expect(replies).toContainEqual({ requestId: 'req-cate.unknown.method', ok: false, error: 'unsupported' })
  })

  it('panel.list enumerates this window panels: focus, bare filePath, browser url', async () => {
    h.activePanelId = 'ed-1'
    await fire('cate.panel.list', {})
    expect(replies).toContainEqual({
      requestId: 'req-cate.panel.list',
      ok: true,
      result: [
        { panelId: 'host-panel', type: 'terminal', title: 'Term', focused: false, foregroundApp: null },
        { panelId: 'ed-1', type: 'editor', title: 'a.ts', focused: true, filePath: `${ROOT}/src/a.ts` },
        { panelId: 'br-1', type: 'browser', title: 'Docs', focused: false, url: 'https://docs.example/' },
        { panelId: 'map-1', type: 'map', title: 'Launch map', focused: false },
        // Start-page urls normalize to '' — the caller sees "no real page yet".
        { panelId: 'br-2', type: 'browser', title: 'New Tab', focused: false, url: '' },
      ],
    })
  })

  it('panel.focus reveals the panel; an absent one is rejected', async () => {
    await fire('cate.panel.focus', { panelId: 'ed-1' })
    expect(h.revealPanel).toHaveBeenCalledWith(WS, 'ed-1')
    expect(replies).toContainEqual({ requestId: 'req-cate.panel.focus', ok: true })

    await fire('cate.panel.focus', { panelId: 'detached-panel' })
    expect(replies).toContainEqual({ requestId: 'req-cate.panel.focus', ok: false, error: 'panel-not-in-window' })
  })

  it('panel.focus reports failure when the panel record cannot be revealed', async () => {
    h.revealPanel.mockResolvedValueOnce(false)
    await fire('cate.panel.focus', { panelId: 'ed-1' })
    expect(replies).toContainEqual({ requestId: 'req-cate.panel.focus', ok: false, error: 'panel-not-revealable' })
  })

  it('panel.close closes through the confirmation path without revealing it', async () => {
    await fire('cate.panel.close', { panelId: 'ed-1' })
    expect(h.closePanelWithConfirm).toHaveBeenCalledWith(WS, 'ed-1', { actor: 'agent' })
    expect(h.revealPanel).not.toHaveBeenCalled()
    expect(replies).toContainEqual({ requestId: 'req-cate.panel.close', ok: true })
  })

  it('delegates cate.terminal.* to the terminal driver and relays its result', async () => {
    await fire('cate.terminal.read', { panelId: 't1' })
    expect(terminalDriver.handleTerminalMethod).toHaveBeenCalledWith(WS, 'cate.terminal.read', { panelId: 't1' })
    expect(replies).toContainEqual({
      requestId: 'req-cate.terminal.read',
      ok: true,
      result: { panelId: 't1', alt: false, text: 'x' },
    })
  })

  it('relays a terminal-driver error verbatim', async () => {
    terminalDriver.handleTerminalMethod.mockResolvedValueOnce({ ok: false, error: 'no-terminal-focused' } as never)
    await fire('cate.terminal.read', {})
    expect(replies).toContainEqual({ requestId: 'req-cate.terminal.read', ok: false, error: 'no-terminal-focused' })
  })

})

describe('useCateHostActionResponder — decks (PPTX Presentations REQ-014)', () => {
  it.each(['deck.pptx', 'decks/Brand.POTX', `${ROOT}/old.ppt`])('T-I-010 cate.editor.openFile on %s replies pptx/use-pdf, opens no panel and makes no shell call', async (path) => {
    const shellOpenPath = vi.fn(async () => {})
    const shellShowInFolder = vi.fn()
    Object.assign((window as unknown as { electronAPI: object }).electronAPI, { shellOpenPath, shellShowInFolder })
    await fire('cate.editor.openFile', { path })
    const reply = replies.find(r => r.requestId === 'req-cate.editor.openFile')!
    expect(reply.ok).toBe(false)
    expect(reply.error).toMatch(/^pptx\/use-pdf: /)
    expect(reply.error).toContain('pptx_pdf')
    expect(h.openFileAsPanel).not.toHaveBeenCalled()
    expect(h.editorCreate).not.toHaveBeenCalled()
    expect(h.revealPanel).not.toHaveBeenCalled()
    expect(fsStat).not.toHaveBeenCalled()
    expect(shellOpenPath).not.toHaveBeenCalled()
    expect(shellShowInFolder).not.toHaveBeenCalled()
  })

  it('T-I-010 a PDF saved from a deck still opens as a panel', async () => {
    await fire('cate.editor.openFile', { path: 'deck.pdf' })
    expect(h.openFileAsPanel).toHaveBeenCalledWith(WS, `${ROOT}/deck.pdf`, undefined, BACKGROUND_PLACEMENT)
    expect(replies.find(r => r.requestId === 'req-cate.editor.openFile')?.ok).toBe(true)
  })
})

// Panel Links (panel-links §4.1)
describe('useCateHostActionResponder — cate.links.open', () => {
  it('T-U-019 opens the link in this window\'s workspace and replies with the answer', async () => {
    await fire('cate.links.open', { href: 'https://acme.com' })
    expect(panelLink.open).toHaveBeenCalledWith(WS, 'https://acme.com', 'host-panel')
    expect(replies).toStrictEqual([{ requestId: 'req-cate.links.open', ok: true, result: { ok: true, panelId: 'browser-9' } }])
  })

  it('T-U-019 a refusal is still a reply, not an error', async () => {
    panelLink.open.mockResolvedValueOnce({ ok: false, code: 'not-found' })
    await fire('cate.links.open', { href: 'docs/gone.md' }, { workspaceId: REMOTE_WS })
    expect(panelLink.open).toHaveBeenCalledWith(REMOTE_WS, 'docs/gone.md', 'host-panel')
    expect(replies).toStrictEqual([{ requestId: 'req-cate.links.open', ok: true, result: { ok: false, code: 'not-found' } }])
  })

  it('T-U-019 an opener that throws is answered as a failed action, which main turns into not-opened', async () => {
    panelLink.open.mockRejectedValueOnce(new Error('store unavailable'))
    await fire('cate.links.open', { href: 'https://acme.com' })
    expect(replies).toStrictEqual([{ requestId: 'req-cate.links.open', ok: false, error: 'store unavailable' }])
  })
})
