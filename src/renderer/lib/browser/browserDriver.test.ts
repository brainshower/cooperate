import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  webview: {
    getWebContentsId: vi.fn(() => 99),
    getURL: vi.fn(() => 'https://example.test/'),
    getTitle: vi.fn(() => 'Example'),
    isLoading: vi.fn(() => false),
    canGoBack: vi.fn(() => false),
    canGoForward: vi.fn(() => false),
    loadURL: vi.fn(),
    reload: vi.fn(),
    goBack: vi.fn(),
    goForward: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  },
  extractReadable: vi.fn(),
  browserControl: vi.fn(),
  browserViewCommand: vi.fn(),
  emitAgentCursor: vi.fn(),
  emitBrowserContentChanged: vi.fn(),
  portalWebview: null as null | Record<string, unknown>,
  controller: null as null | { setViewport?: ReturnType<typeof vi.fn> },
  stack: vi.fn(),
  createBrowserTabBeside: vi.fn(),
  closePanelWithConfirm: vi.fn(),
  resolvePanelLocation: vi.fn(),
  getWorkspaceCanvasPanelId: vi.fn(),
  resizeNode: vi.fn(),
  createBrowser: vi.fn(() => 'browser-new'),
  initializePanelCreatorActorId: vi.fn(),
  updatePanelName: vi.fn(),
  updateBrowserActiveTabUrl: vi.fn(),
}))

vi.mock('../../stores/appStore', () => ({
  useAppStore: {
    getState: () => ({
      workspaces: [{
        id: 'workspace-1',
        panels: {
          'browser-1': { id: 'browser-1', type: 'browser', title: 'First' },
          'browser-2': { id: 'browser-2', type: 'browser', title: 'Second', tabs: [{ id: 'page', url: 'https://second.example', title: 'Page Two' }], activeTabId: 'page' },
          'outside': { id: 'outside', type: 'browser' },
          'editor': { id: 'editor', type: 'editor' },
        },
      }],
      createBrowser: h.createBrowser,
      initializePanelCreatorActorId: h.initializePanelCreatorActorId,
      updatePanelName: h.updatePanelName,
      updateBrowserActiveTabUrl: h.updateBrowserActiveTabUrl,
    }),
  },
}))
vi.mock('../workspace/panelStack', () => ({ panelStack: h.stack, createBrowserTabBeside: h.createBrowserTabBeside }))
vi.mock('../closePanelWithConfirm', () => ({ closePanelWithConfirm: h.closePanelWithConfirm }))
vi.mock('../activePanel', () => ({ getActivePanelId: () => 'browser-1' }))
vi.mock('../portalRegistry', () => ({
  portalRegistry: {
    get: () => h.portalWebview,
    getController: () => h.controller,
  },
}))
vi.mock('../workspace/canvasAccess', () => ({
  placementForBackgroundPanel: () => undefined,
  getWorkspaceCanvasPanelId: h.getWorkspaceCanvasPanelId,
  resolvePanelLocation: h.resolvePanelLocation,
  getCanvasOpsById: () => ({
    storeApi: {
      getState: () => ({
        nodeForPanel: () => 'node-1',
        resizeNode: h.resizeNode,
      }),
    },
  }),
}))
vi.mock('./agentCursor', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./agentCursor')>()
  return {
    ...actual,
    emitAgentCursor: (panelId: string, event: import('./agentCursor').AgentCursorEvent) => {
      h.emitAgentCursor(panelId, event)
      actual.emitAgentCursor(panelId, event)
    },
    emitBrowserContentChanged: h.emitBrowserContentChanged,
  }
})

vi.mock('./extraction/extract', () => ({ extractReadable: h.extractReadable }))

import { handleBrowserMethod } from './browserDriver'
import { subscribeAgentCursor } from './agentCursor'
import { PAGE_LOAD_WAIT_MS } from '../../../shared/browserPageSearch'

const ACTOR = {
  id: 'agent:codex:phase-3-2',
  displayName: 'Codex',
  kind: 'agent' as const,
  color: '#d05c5c',
}

describe('browserDriver agent-browser boundary', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    h.portalWebview = h.webview
    h.controller = null
    Object.assign(globalThis, {
      window: {
        electronAPI: { browserControl: h.browserControl, browserViewCommand: h.browserViewCommand },
      },
    })
  })

  it('T-U-2.2.10 missing browser target never falls back to an arbitrary panel', async () => {
    await expect(handleBrowserMethod('workspace-1', 'cate.browser.snapshot', {}))
      .resolves.toStrictEqual({ ok: false, error: 'panel-required; current claims: (none)' })
    expect(h.browserControl).not.toHaveBeenCalled()
  })

  it('forwards page observation to the single main-process engine', async () => {
    const snapshot = { snapshotId: 's1', refs: [], snapshot: '- document' }
    h.browserControl.mockResolvedValue({ result: snapshot })

    await expect(handleBrowserMethod('workspace-1', 'cate.browser.snapshot', { panelId: 'browser-1', selector: 'main' }))
      .resolves.toStrictEqual({ ok: true, result: snapshot })

    expect(h.browserControl).toHaveBeenCalledWith({
      op: 'agentBrowser',
      webContentsId: 99,
      method: 'snapshot',
      args: { selector: 'main' },
    })
    expect('executeJavaScript' in h.webview).toBe(false)
  })

  it('forwards native command argv and shows activity before acting', async () => {
    h.browserControl.mockResolvedValue({ result: { clicked: true } })

    await expect(handleBrowserMethod('workspace-1', 'cate.browser.command', {
      panelId: 'browser-1',
      command: ['click', '@s1e4'],
    })).resolves.toStrictEqual({ ok: true, result: { clicked: true } })

    expect(h.emitAgentCursor).toHaveBeenCalledWith('browser-1', {
      kind: 'move',
      label: 'click @s1e4',
    })
    expect(h.browserControl).toHaveBeenCalledWith({
      op: 'agentBrowser',
      webContentsId: 99,
      method: 'command',
      args: { command: ['click', '@s1e4'] },
    })
    expect(h.emitBrowserContentChanged).toHaveBeenCalledWith('browser-1')
  })

  it('T-U-3.2.05 stamps the actor on the pre-action cursor emit', async () => {
    h.browserControl.mockResolvedValue({ result: { clicked: true } })

    await handleBrowserMethod(
      'workspace-1',
      'cate.browser.click',
      { panelId: 'browser-1', ref: '@s1e1' },
      ACTOR,
    )

    expect(h.emitAgentCursor).toHaveBeenNthCalledWith(1, 'browser-1', {
      kind: 'move',
      label: 'click',
      actor: ACTOR,
    })
  })

  it('T-U-3.2.06 stamps the actor on the response cursor emit', async () => {
    const cursor = { kind: 'click', x: 50, y: 30, label: 'click' }
    h.browserControl.mockResolvedValue({ result: { clicked: true }, cursor })

    await handleBrowserMethod(
      'workspace-1',
      'cate.browser.click',
      { panelId: 'browser-1', ref: '@s1e1' },
      ACTOR,
    )

    expect(h.emitAgentCursor).toHaveBeenNthCalledWith(2, 'browser-1', { ...cursor, actor: ACTOR })
  })

  it('T-U-3.2.07 stamps one click pre-action and response cursor with the same triple', async () => {
    h.browserControl.mockResolvedValue({
      result: { clicked: true },
      cursor: { kind: 'click', x: 50, y: 30, label: 'click' },
    })

    await handleBrowserMethod(
      'workspace-1',
      'cate.browser.click',
      { panelId: 'browser-1', ref: '@s1e1' },
      ACTOR,
    )

    expect(h.emitAgentCursor.mock.calls.map((call) => call[1].actor)).toStrictEqual([ACTOR, ACTOR])
  })

  it('T-U-3.2.08 adds the actor in the renderer without widening the service cursor', async () => {
    const serviceCursor = { kind: 'click', x: 50, y: 30, label: 'click' }
    h.browserControl.mockResolvedValue({ result: { clicked: true }, cursor: serviceCursor })

    await handleBrowserMethod(
      'workspace-1',
      'cate.browser.click',
      { panelId: 'browser-1', ref: '@s1e1' },
      ACTOR,
    )

    expect(serviceCursor).not.toHaveProperty('actor')
    expect(h.emitAgentCursor).toHaveBeenNthCalledWith(2, 'browser-1', { ...serviceCursor, actor: ACTOR })
  })

  it('T-U-3.2.09 keeps read commands cursor-free with or without an actor', async () => {
    h.browserControl.mockResolvedValue({ result: { snapshot: 'page' } })
    const args = { panelId: 'browser-1', command: ['read'] }

    await handleBrowserMethod('workspace-1', 'cate.browser.command', args)
    await handleBrowserMethod('workspace-1', 'cate.browser.command', args, ACTOR)

    expect(h.emitAgentCursor).not.toHaveBeenCalled()
  })

  it('T-U-3.2.11 preserves an actor-less outcome and emits no actor key', async () => {
    const outcome = { clicked: true }
    h.browserControl.mockResolvedValue({ result: outcome })

    await expect(handleBrowserMethod(
      'workspace-1',
      'cate.browser.click',
      { panelId: 'browser-1', ref: '@s1e1' },
    )).resolves.toStrictEqual({ ok: true, result: outcome })

    expect(h.emitAgentCursor).toHaveBeenCalledWith('browser-1', { kind: 'move', label: 'click' })
    expect(h.emitAgentCursor.mock.calls[0][1]).not.toHaveProperty('actor')
  })

  it('T-U-3.3.23 keeps the browser outcome unchanged when an overlay subscriber throws', async () => {
    const outcome = { clicked: true }
    h.browserControl.mockResolvedValue({ result: outcome, cursor: { kind: 'click', x: 50, y: 30, label: 'click' } })
    const unsubscribe = subscribeAgentCursor('browser-1', () => { throw new Error('broken overlay') })
    await expect(handleBrowserMethod('workspace-1', 'cate.browser.click', { panelId: 'browser-1', ref: '@s1e1' }, ACTOR))
      .resolves.toStrictEqual({ ok: true, result: outcome })
    unsubscribe()
  })

  it('shows activity before the action and applies engine geometry afterward', async () => {
    h.browserControl.mockResolvedValue({
      result: { clicked: '@e1' },
      cursor: {
        kind: 'click',
        x: 50,
        y: 30,
        rect: [10, 10, 80, 40],
        label: 'click',
      },
    })

    await expect(handleBrowserMethod('workspace-1', 'cate.browser.click', { panelId: 'browser-1', ref: '@s1e1' }))
      .resolves.toStrictEqual({ ok: true, result: { clicked: '@e1' } })

    expect(h.emitAgentCursor).toHaveBeenNthCalledWith(1, 'browser-1', {
      kind: 'move',
      label: 'click',
    })
    expect(h.emitAgentCursor).toHaveBeenNthCalledWith(2, 'browser-1', {
      kind: 'click',
      x: 50,
      y: 30,
      rect: [10, 10, 80, 40],
      label: 'click',
    })
  })

  it('keeps panel-local navigation out of the automation daemon', async () => {
    await expect(handleBrowserMethod('workspace-1', 'cate.browser.current', { panelId: 'browser-1' }))
      .resolves.toStrictEqual({
        ok: true,
        result: {
          panelId: 'browser-1',
          url: 'https://example.test/',
          title: 'Example',
          loading: false,
          canGoBack: false,
          canGoForward: false,
        },
      })
    expect(h.browserControl).not.toHaveBeenCalled()
  })

  it('opens a URL beside the addressed browser and returns the new panel ID', async () => {
    h.createBrowserTabBeside.mockReturnValueOnce('browser-new')
    await expect(handleBrowserMethod('workspace-1', 'cate.browser.open', {
      panelId: 'browser-1', url: 'https://example.test/', newTab: true,
    })).resolves.toStrictEqual({ ok: true, result: { panelId: 'browser-new', tabId: 'browser-new', url: 'https://example.test/' } })
    expect(h.createBrowserTabBeside).toHaveBeenCalledWith('workspace-1', 'browser-1', 'https://example.test/', undefined)
    expect(h.webview.loadURL).not.toHaveBeenCalled()
  })

  it('T-U-2.5.01 new-panel open applies creator identity and name at creation', async () => {
    let onNavigate: ((event: { url?: string }) => void) | undefined
    h.webview.addEventListener.mockImplementation((type: string, listener: (event: { url?: string }) => void) => {
      if (type === 'did-navigate') onNavigate = listener
    })
    h.webview.loadURL.mockImplementation(() => {
      queueMicrotask(() => onNavigate?.({ url: 'https://example.test/' }))
    })
    await expect(handleBrowserMethod('workspace-1', 'cate.browser.open', {
      url: 'https://example.test/',
      newPanel: true,
      creatorActorId: 'agent:codex:a',
      name: 'Research',
    })).resolves.toMatchObject({ ok: true, result: { panelId: 'browser-new' } })

    expect(h.createBrowser).toHaveBeenCalledWith(
      'workspace-1',
      'https://example.test/',
      undefined,
      undefined,
      undefined,
      'research',
    )
    expect(h.initializePanelCreatorActorId)
      .toHaveBeenCalledWith('workspace-1', 'browser-new', 'agent:codex:a')
    expect(h.updatePanelName).toHaveBeenCalledWith('workspace-1', 'browser-new', 'Research')
  })

  it('uses a canvas placement with the requested dimensions before a panel is created', async () => {
    h.getWorkspaceCanvasPanelId.mockReturnValueOnce('canvas-1')
    let onNavigate: ((event: { url: string }) => void) | undefined
    h.webview.addEventListener.mockImplementation((type: string, listener: typeof onNavigate) => {
      if (type === 'did-navigate') onNavigate = listener
    })
    h.webview.loadURL.mockImplementationOnce(() => onNavigate?.({ url: 'https://example.test/' }))
    const size = { width: 1280, height: 800 }
    await expect(handleBrowserMethod('workspace-1', 'cate.browser.open', {
      url: 'https://example.test/', newPanel: true, size,
    })).resolves.toMatchObject({ ok: true })
    expect(h.createBrowser).toHaveBeenCalledWith('workspace-1', 'https://example.test/', undefined,
      expect.objectContaining({ target: 'canvas', focus: false, canvasPanelId: 'canvas-1', size }), undefined, 'research')
    expect(h.resizeNode).not.toHaveBeenCalled()
  })

  it('refuses an exact-sized browser when the workspace has no canvas', async () => {
    h.getWorkspaceCanvasPanelId.mockReturnValueOnce(null)
    await expect(handleBrowserMethod('workspace-1', 'cate.browser.open', {
      url: 'https://example.test/', newPanel: true, size: { width: 1280, height: 800 },
    })).resolves.toStrictEqual({ ok: false, error: 'browser-size-requires-canvas' })
    expect(h.createBrowser).not.toHaveBeenCalled()
  })

  it('waits for a new tab to navigate and finish loading before returning', async () => {
    let url = 'about:blank'
    let loading = true
    const listeners = new Map<string, Set<(event: { url?: string }) => void>>()
    const replacement = {
      ...h.webview,
      getWebContentsId: vi.fn(() => 100),
      getURL: vi.fn(() => url),
      isLoading: vi.fn(() => loading),
      addEventListener: vi.fn((type: string, listener: (event: { url?: string }) => void) => {
        const set = listeners.get(type) ?? new Set()
        set.add(listener)
        listeners.set(type, set)
      }),
      removeEventListener: vi.fn((type: string, listener: (event: { url?: string }) => void) => {
        listeners.get(type)?.delete(listener)
      }),
    }
    h.createBrowserTabBeside.mockImplementationOnce(() => {
      h.portalWebview = replacement
      return 'browser-new'
    })

    let settled = false
    const opened = handleBrowserMethod('workspace-1', 'cate.browser.open', {
      panelId: 'browser-1',
      url: 'https://slow.example/',
      newTab: true,
    }).then((result) => {
      settled = true
      return result
    })
    await vi.waitFor(() => expect(replacement.addEventListener).toHaveBeenCalled())
    expect(settled).toBe(false)

    url = 'https://slow.example/'
    for (const listener of listeners.get('did-navigate') ?? []) listener({ url })
    await Promise.resolve()
    expect(settled).toBe(false)

    loading = false
    for (const listener of listeners.get('did-stop-loading') ?? []) listener({})
    await expect(opened).resolves.toStrictEqual({
      ok: true,
      result: { panelId: 'browser-new', tabId: 'browser-new', url: 'https://slow.example/' },
    })
  })

  it('T-U-015 lists browser window tabs, creates a sibling, and selects by ID or prefix', async () => {
    const select = vi.fn(() => true)
    h.stack.mockReturnValue({ stack: { panelIds: ['browser-1', 'editor', 'browser-2'], activeIndex: 2 }, select })
    const dispatch = (name: string, args: Record<string, unknown> = {}) =>
      handleBrowserMethod('workspace-1', `cate.browser.${name}`, { panelId: 'browser-1', ...args })
    await expect(dispatch('tabs')).resolves.toStrictEqual({
      ok: true, result: { panelId: 'browser-1', tabs: [
        { id: 'browser-1', url: '', title: 'First', active: false },
        { id: 'browser-2', url: 'https://second.example', title: 'Page Two', active: true },
      ] },
    })
    h.createBrowserTabBeside.mockReturnValueOnce('browser-new')
    await expect(dispatch('tabNew')).resolves.toMatchObject({ ok: true, result: { panelId: 'browser-new', tabId: 'browser-new' } })
    await expect(dispatch('tabSelect', { tabId: 'browser-2' })).resolves.toMatchObject({ ok: true })
    await expect(dispatch('tabSelect', { tabId: 'browser-' })).resolves.toStrictEqual({ ok: false, error: 'ambiguous-tab' })
    h.stack.mockReturnValue({ stack: { panelIds: ['browser-1', 'outside'], activeIndex: 0 }, select })
    await expect(dispatch('tabSelect', { tabId: 'out' })).resolves.toStrictEqual({ ok: true, result: { tabId: 'outside' } })
    expect(select).toHaveBeenNthCalledWith(1, 'browser-2')
    expect(select).toHaveBeenNthCalledWith(2, 'outside')
  })

  it('T-U-016 refuses unrelated and non-browser IDs and closes the last panel normally', async () => {
    const select = vi.fn(() => true)
    h.stack.mockReturnValue({ stack: { panelIds: ['browser-1'], activeIndex: 0 }, select })
    const dispatch = (name: string, args: Record<string, unknown> = {}) =>
      handleBrowserMethod('workspace-1', `cate.browser.${name}`, { panelId: 'browser-1', ...args })
    await expect(dispatch('tabSelect', { tabId: 'outside' })).resolves.toStrictEqual({ ok: false, error: 'no-such-tab' })
    await expect(dispatch('tabs', { panelId: 'editor' })).resolves.toStrictEqual({ ok: false, error: 'panel-not-in-window' })
    expect(select).not.toHaveBeenCalled()
    h.closePanelWithConfirm.mockResolvedValueOnce(true)
    await expect(dispatch('tabClose', { tabId: 'browser-1' })).resolves.toStrictEqual({ ok: true, result: { tabId: 'browser-1' } })
    expect(h.closePanelWithConfirm).toHaveBeenCalledWith('workspace-1', 'browser-1', { actor: 'agent' })
  })

  it('returns the new tab ID when its off-screen guest has yet to mount', async () => {
    h.portalWebview = null
    h.createBrowserTabBeside.mockReturnValueOnce('browser-new')
    vi.useFakeTimers()
    try {
      const opened = handleBrowserMethod('workspace-1', 'cate.browser.tabNew', { panelId: 'browser-1', url: 'https://second.example' })
      await vi.advanceTimersByTimeAsync(8_001)
      await expect(opened).resolves.toMatchObject({ ok: true, result: { panelId: 'browser-new' } })
    } finally {
      vi.useRealTimers()
    }
  })

  it('sets responsive viewport presets through the mounted panel controller', async () => {
    const setViewport = vi.fn()
    h.controller = { setViewport }

    await expect(handleBrowserMethod('workspace-1', 'cate.browser.viewport', {
      panelId: 'browser-1',
      preset: 'mobile',
      width: 390,
      height: 844,
    })).resolves.toStrictEqual({
      ok: true,
      result: { preset: 'mobile', width: 390, height: 844 },
    })

    expect(setViewport).toHaveBeenCalledWith({ preset: 'mobile', width: 390, height: 844 })
    expect(h.browserControl).not.toHaveBeenCalled()
  })

  it('resizes the browser canvas node without changing its page viewport', async () => {
    h.resolvePanelLocation.mockReturnValue({ kind: 'canvas', canvasPanelId: 'canvas-1' })

    await expect(handleBrowserMethod('workspace-1', 'cate.browser.resize', {
      panelId: 'browser-1',
      width: 640,
      height: 480,
    })).resolves.toStrictEqual({
      ok: true,
      result: { panelId: 'browser-1', width: 640, height: 480 },
    })

    expect(h.resizeNode).toHaveBeenCalledWith('node-1', { width: 640, height: 480 })
    expect(h.browserControl).not.toHaveBeenCalled()
  })
  it('reads a cached section without capturing the full page and preserves stale errors', async () => {
    const section = { empty: false, markdown: 'Only pricing', chars: 12, estimatedTokens: 3 }
    h.browserViewCommand.mockResolvedValueOnce(section)
    expect(await handleBrowserMethod('workspace-1', 'cate.browser.readCommand', { panelId: 'browser-1', command: ['read', '--section', 'snap:h:pricing'] })).toStrictEqual({ ok: true, result: section })
    expect(h.browserControl).not.toHaveBeenCalled()
    expect(h.browserViewCommand).toHaveBeenCalledWith('browser-1', 99, { op: 'pageSearch', action: { type: 'read', section: 'snap:h:pricing' } })
    h.browserViewCommand.mockResolvedValueOnce({ error: 'stale-section: Search again.' })
    expect(await handleBrowserMethod('workspace-1', 'cate.browser.readCommand', { panelId: 'browser-1', command: ['read', '--section', 'old'] })).toStrictEqual({ ok: false, error: 'stale-section: Search again.' })
  })
  it('searches an existing snapshot without invoking native agent-browser or capturing DOM', async () => {
    const result = { panelId: 'browser-1', url: 'https://example.test/', hits: [] }
    h.browserViewCommand.mockResolvedValueOnce({ loaded: true, waitedMs: 0 }).mockResolvedValueOnce({ snapshot: 'snap', cached: true }).mockResolvedValueOnce(result)
    expect(await handleBrowserMethod('workspace-1', 'cate.browser.search', { panelId: 'browser-1', query: 'pricing' })).toStrictEqual({ ok: true, result })
    expect(h.browserControl).not.toHaveBeenCalled()
    expect(h.browserViewCommand).toHaveBeenLastCalledWith('browser-1', 99, { op: 'pageSearch', action: { type: 'query', snapshot: 'snap', query: 'pricing', limit: 5 } })
  })

  it('coalesces initial captures and uses the existing extraction path before querying', async () => {
    const extraction = { empty: false, markdown: '# Pricing\nSeats $10.', chars: 20, estimatedTokens: 5 }
    h.extractReadable.mockReturnValue(extraction)
    let resolveCapture!: (value: unknown) => void
    h.browserControl.mockImplementationOnce(() => new Promise(resolve => { resolveCapture = resolve }))
    h.browserViewCommand.mockImplementation(async (_panel, _guest, command) => {
      if (command.action.type === 'settle') return { loaded: true, waitedMs: 0 }
      if (command.action.type === 'begin') return { snapshot: 'initial', cached: false }
      if (command.action.type === 'commit') return { ok: true }
      return { panelId: 'browser-1', url: h.webview.getURL(), hits: [] }
    })
    const first = handleBrowserMethod('workspace-1', 'cate.browser.search', { panelId: 'browser-1', query: 'pricing' })
    const second = handleBrowserMethod('workspace-1', 'cate.browser.search', { panelId: 'browser-1', query: 'seat' })
    await vi.waitFor(() => expect(h.browserControl).toHaveBeenCalledTimes(1))
    resolveCapture({ html: '<main>Pricing</main>', url: h.webview.getURL() })
    expect((await Promise.all([first, second])).every(result => result.ok)).toBe(true)
    expect(h.extractReadable).toHaveBeenCalledWith({ html: '<main>Pricing</main>', url: h.webview.getURL(), selector: undefined, challengeHint: undefined })
    expect(h.browserViewCommand.mock.calls.filter(call => call[2].action.type === 'commit')).toHaveLength(1)
  })

  it('a search first waits for the page, up to the stated limit, and a page still loading is page-loading', async () => {
    h.browserViewCommand.mockResolvedValueOnce({ loaded: false, waitedMs: PAGE_LOAD_WAIT_MS })
    expect(await handleBrowserMethod('workspace-1', 'cate.browser.search', { panelId: 'browser-1', query: 'pricing' })).toStrictEqual({ ok: false, error: 'page-loading' })
    expect(h.browserViewCommand).toHaveBeenCalledTimes(1)
    expect(h.browserViewCommand).toHaveBeenCalledWith('browser-1', 99, { op: 'pageSearch', action: { type: 'settle', waitMs: PAGE_LOAD_WAIT_MS } })
    expect(PAGE_LOAD_WAIT_MS).toBe(10_000)
  })

  it('T-I-25.1.26 uses the extracted guest instead of another panel or a later URL', async () => {
    const page = { url: 'https://orbit.test/first?x=2', title: 'First orbit' }
    h.browserControl.mockResolvedValue({ html: '<main>Violet</main>', ...page })
    h.extractReadable.mockReturnValue({ empty: false, markdown: 'Violet' })
    expect(await handleBrowserMethod('workspace-1','cate.browser.readCommand',{ panelId:'browser-2', command:['read'] }))
      .toMatchObject({ ok:true, result:page })
    h.browserControl.mockResolvedValue({ error:'guest-dom-unavailable', ...page })
    expect(await handleBrowserMethod('workspace-1','cate.browser.readCommand',{ panelId:'browser-2', command:['read'] }))
      .toStrictEqual({ ok:false, error:'guest-dom-unavailable' })
  })

  it('a read of a page still loading after the limit reads what is there and says the page was still loading', async () => {
    const extraction = { empty: false, markdown: '# Pricing', chars: 9, estimatedTokens: 3 }
    h.browserViewCommand.mockResolvedValueOnce({ loaded: false, waitedMs: PAGE_LOAD_WAIT_MS })
    h.browserControl.mockResolvedValue({ html: '<main>Pricing</main>', url: h.webview.getURL() })
    h.extractReadable.mockReturnValue(extraction)
    expect(await handleBrowserMethod('workspace-1', 'cate.browser.readCommand', { panelId: 'browser-1', command: ['read'] }))
      .toStrictEqual({ ok: true, result: { ...extraction, url:h.webview.getURL(), title:h.webview.getTitle(), stillLoading: true } })
  })

  it('a read of a page that finished loading carries no still-loading mark', async () => {
    const extraction = { empty: false, markdown: '# Pricing', chars: 9, estimatedTokens: 3 }
    h.browserViewCommand.mockResolvedValueOnce({ loaded: true, waitedMs: 120 })
    h.browserControl.mockResolvedValue({ html: '<main>Pricing</main>', url: h.webview.getURL() })
    h.extractReadable.mockReturnValue(extraction)
    expect(await handleBrowserMethod('workspace-1', 'cate.browser.readCommand', { panelId: 'browser-1', command: ['read'] }))
      .toStrictEqual({ ok: true, result: { ...extraction, url:h.webview.getURL(), title:h.webview.getTitle() } })
  })

  it('passes a main-frame challenge hint into direct extraction', async () => {
    const blocked = { empty: true, reason: 'bot-challenge' }
    h.browserControl.mockResolvedValue({ html: '<main>Checking</main>', url: h.webview.getURL(), challengeHint: 'cloudflare' })
    h.extractReadable.mockReturnValue(blocked)

    expect(await handleBrowserMethod('workspace-1', 'cate.browser.readCommand', { panelId: 'browser-1', command: ['read'] }))
      .toStrictEqual({ ok: true, result: blocked })
    expect(h.extractReadable).toHaveBeenCalledWith({
      html: '<main>Checking</main>',
      url: h.webview.getURL(),
      selector: undefined,
      challengeHint: 'cloudflare',
    })
  })

})
