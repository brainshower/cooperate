// A remote terminal whose shell ended because the connection dropped (phase 23
// REQ-011; Test Plan §4.5.1, T-I-23.1.11; Build Spec C-6). The real panel over
// the real terminal lifecycle (registry, ended state, restart), with a fake
// xterm that records what is written into its buffer and a stubbed bridge:
// main's TERMINAL_EXIT with the reason 'connectionClosed' is what a drop sends.

// @vitest-environment jsdom

import React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const h = vi.hoisted(() => ({
  terminals: [] as Array<{ writes: string[]; cols: number; rows: number; emitData(data: string): void }>,
  exitListeners: [] as Array<(id: string, code: number, reason?: 'connectionClosed') => void>,
  dataListeners: [] as Array<(id: string, data: string) => void>,
  settings: { terminalFontSize: 13, terminalFontFamily: '', terminalScrollback: 1000, terminalCursorBlink: false, terminalScrollSpeed: 1, terminalContrast: 1, terminalOptionIsMeta: true },
}))

vi.mock('@xterm/xterm', () => {
  class FakeTerminal {
    writes: string[] = []
    cols = 80
    rows = 24
    options: Record<string, unknown> = { fontSize: 13 }
    element: HTMLElement | undefined
    buffer = { active: { type: 'normal', cursorX: 4, baseY: 0, cursorY: 0, viewportY: 0, getLine: () => undefined } }
    private onDataCb?: (data: string) => void
    private onUserInputCb?: () => void
    _core = { coreService: { onUserInput: (cb: () => void) => { this.onUserInputCb = cb; return { dispose: () => { this.onUserInputCb = undefined } } } } }
    parser = { registerOscHandler: () => ({ dispose() {} }) }
    constructor() { h.terminals.push(this) }
    write(s: string, done?: () => void) { this.writes.push(s); done?.() }
    loadAddon() {}
    registerLinkProvider() { return { dispose() {} } }
    onData(cb: (data: string) => void) { this.onDataCb = cb; return { dispose: () => { this.onDataCb = undefined } } }
    onBinary() { return { dispose() {} } }
    onResize() { return { dispose() {} } }
    attachCustomKeyEventHandler() {}
    emitData(data: string) { this.onUserInputCb?.(); this.onDataCb?.(data) }
    dispose() {}
  }
  return { Terminal: FakeTerminal }
})
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} dispose() {} } }))
vi.mock('@xterm/addon-search', () => ({ SearchAddon: class {} }))
vi.mock('@xterm/addon-serialize', () => ({ SerializeAddon: class { dispose() {} } }))
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }))
vi.mock('@xterm/addon-webgl', () => ({ WebglAddon: class { dispose() {} } }))
vi.mock('../lib/terminal/terminalFileLinkProvider', () => ({ createFileLinkProvider: () => ({}), resolveLinkRoot: () => undefined }))
vi.mock('../lib/workspace/session', () => ({ replayTerminalLog: async () => {} }))
vi.mock('../lib/takeOver', () => ({ takeOverPanel: async () => {} }))
vi.mock('../lib/agent/agentScreenDetector', () => ({ noteAgentInputSubmitted: () => {}, noteAgentPresence: () => {}, forgetAgentTracker: () => {} }))
vi.mock('../lib/logger', () => ({ default: { warn: () => {}, info: () => {}, error: () => {}, debug: () => {} } }))

// The registry: the REAL lifecycle and registry state (wired in beforeAll, so
// the mock doesn't import them itself); only the DOM side (attach, fit, scroll)
// is stubbed, since jsdom can't lay out an xterm.
const real = vi.hoisted(() => ({ api: {} as Record<string, unknown> }))
vi.mock('../lib/terminal/terminalRegistry', () => {
  const stub = () => {}
  const call = (name: string) => (...args: unknown[]) => (real.api[name] as (...a: unknown[]) => unknown)(...args)
  return {
    terminalRegistry: {
      getOrCreate: call('getOrCreate'),
      restartEnded: call('restartEnded'),
      dispose: call('dispose'),
      isEnded: call('isEnded'),
      subscribeEnded: call('subscribeEnded'),
      getEntry: call('getEntry'),
      getFailure: call('getFailure'),
      subscribeFailure: call('subscribeFailure'),
      isAlive: call('isAlive'),
      attach: stub,
      detach: stub,
      fit: stub,
      syncScrollBarWidth: stub,
      restoreScroll: stub,
      findNext: stub,
      findPrevious: stub,
      clearSearch: stub,
    },
  }
})

// A small real store so the panel re-renders when the workspace's phase changes.
const store = vi.hoisted(() => ({ api: null as unknown as { getState(): Record<string, unknown>; setState(p: Record<string, unknown>): void } }))
vi.mock('../stores/appStore', async () => {
  const { createStore } = await import('zustand/vanilla')
  const { useStore } = await import('zustand')
  const api = createStore<Record<string, unknown>>(() => ({ workspaces: [], retryRuntime: async () => {} }))
  store.api = api
  return {
    awaitWorkspaceSync: async () => {},
    useAppStore: Object.assign((sel: (s: Record<string, unknown>) => unknown) => useStore(api, sel), { getState: api.getState, setState: api.setState, subscribe: api.subscribe }),
  }
})
vi.mock('../stores/CanvasStoreContext', () => ({
  useOptionalCanvasStoreApi: () => null,
  useOptionalCanvasStoreContext: (_sel: unknown, fallback: unknown) => fallback,
}))
vi.mock('../stores/settingsStore', () => ({
  useSettingsStore: Object.assign((sel: (s: unknown) => unknown) => sel(h.settings), { getState: () => h.settings, subscribe: () => () => {} }),
}))
vi.mock('../stores/uiStore', () => ({
  useUIStore: Object.assign((sel: (s: unknown) => unknown) => sel({}), { getState: () => ({}) }),
}))
vi.mock('../lib/activePanel', () => ({
  useActivePanelStore: Object.assign((sel: (s: unknown) => unknown) => sel({ activePanelId: null }), { getState: () => ({ activePanelId: null }), subscribe: () => () => {} }),
  getActivePanelId: () => null,
  ownsCanvasNodeFocus: () => false,
  setActivePanel: () => {},
}))
vi.mock('./panelChrome', async importOriginal => ({ ...await importOriginal<typeof import('./panelChrome')>(), useClaimPanelCorner: () => null }))
vi.mock('../hooks/useMissingAgentHookNotice', () => ({ useMissingAgentHookNotice: () => null }))

import TerminalPanel from './TerminalPanel'

beforeAll(async () => {
  const LC = await import('../lib/terminal/terminalLifecycle')
  const RS = await import('../lib/terminal/registryState')
  Object.assign(real.api, {
    getOrCreate: LC.getOrCreate, restartEnded: LC.restartEnded, dispose: LC.dispose,
    isEnded: RS.isEnded, subscribeEnded: RS.subscribeEnded, getEntry: RS.getEntry,
    getFailure: RS.getFailure, subscribeFailure: RS.subscribeFailure, isAlive: RS.isAlive,
  })
})

const ROOT = 'cooperate-runtime://srv_1/fixture/remote-account/project'
const remoteWorkspace = (phase: string) => ({
  id: 'ws-r',
  name: 'Project',
  rootPath: ROOT,
  panels: { p1: { id: 'p1', type: 'terminal' } },
  connection: { kind: 'server', runtimeId: 'srv_1', host: 'laptop.local', user: 'fixture-user', remotePath: '/fixture/remote-account/project' },
  runtime: { phase, ...(phase === 'reconnecting' ? { droppedAt: Date.UTC(2026, 11, 4, 20, 6) } : {}) },
})
const localWorkspace = () => ({ id: 'ws-l', name: 'Local', rootPath: '/Users/me/project', panels: { p1: { id: 'p1', type: 'terminal' } } })

let ptyCounter = 0
const terminalCreate = vi.fn(async () => `rpty-${++ptyCounter}-srv_1`)
const terminalWrite = vi.fn(async () => {})

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  ;(globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} }
  window.matchMedia = (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia
  h.terminals.length = 0
  h.exitListeners.length = 0
  h.dataListeners.length = 0
  terminalCreate.mockClear()
  terminalWrite.mockClear()
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    writable: true,
    value: new Proxy({
      terminalCreate,
      terminalWrite,
      settingsGet: async () => '',
      onTerminalExit: (cb: (id: string, code: number, reason?: 'connectionClosed') => void) => {
        h.exitListeners.push(cb)
        return () => { const at = h.exitListeners.indexOf(cb); if (at >= 0) h.exitListeners.splice(at, 1) }
      },
      onTerminalData: (cb: (id: string, data: string) => void) => {
        h.dataListeners.push(cb)
        return () => { const at = h.dataListeners.indexOf(cb); if (at >= 0) h.dataListeners.splice(at, 1) }
      },
    } as Record<string, unknown>, { get: (target, key: string) => target[key] ?? (() => Promise.resolve(null)) }),
  })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  ;(real.api.dispose as (id: string) => void)('p1')
  container.remove()
})

async function mount(workspace: Record<string, unknown>) {
  store.api.setState({ workspaces: [workspace] })
  await act(async () => {
    root.render(<TerminalPanel panelId="p1" workspaceId={workspace.id as string} nodeId="n1" />)
  })
  await vi.waitFor(() => expect(terminalCreate).toHaveBeenCalled())
  await act(async () => {})
  return h.terminals[0]
}
async function exit(code: number, reason?: 'connectionClosed') {
  const ptyId = await terminalCreate.mock.results.at(-1)!.value
  await act(async () => { for (const cb of [...h.exitListeners]) cb(ptyId, code, reason) })
}
const bar = () => container.querySelector('[data-terminal-ended-bar]')
const startButton = () => bar()?.querySelector('button') as HTMLButtonElement | null | undefined

describe('TerminalPanel after a dropped connection', () => {
  it('T-I-23.1.11 shows the ended line and the bar with Start a new session, disabled while not connected; a click once connected starts a new session under "New session · <time>"', async () => {
    const terminal = await mount(remoteWorkspace('connected'))
    expect(bar()).toBeNull()

    // The connection drops: main ends the shell with the connection reason.
    store.api.setState({ workspaces: [remoteWorkspace('reconnecting')] })
    await exit(-1, 'connectionClosed')

    // The two lines: the separator in the buffer, the explanation in the bar.
    expect(terminal.writes.filter((w) => /Session ended · the connection to fixture-user@laptop\.local dropped at /.test(w))).toHaveLength(1)
    expect(bar()?.textContent).toContain('What was running here stopped when the connection dropped.')
    expect(startButton()?.textContent).toBe('Start a new session')
    expect(startButton()?.disabled).toBe(true)
    // Clicking a disabled button starts nothing.
    await act(async () => { startButton()!.click() })
    expect(terminalCreate).toHaveBeenCalledTimes(1)

    // Reconnected: still ended (nothing restarts on its own), now enabled.
    await act(async () => { store.api.setState({ workspaces: [remoteWorkspace('connected')] }) })
    expect(bar()).not.toBeNull()
    expect(terminalCreate).toHaveBeenCalledTimes(1)
    expect(startButton()?.disabled).toBe(false)

    await act(async () => {
      startButton()!.click()
      // The new shell starts over a few awaits (settings, create).
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(bar()).toBeNull()
    expect(terminalCreate).toHaveBeenCalledTimes(2)
    expect(terminalCreate).toHaveBeenLastCalledWith(expect.objectContaining({ cwd: ROOT, workspaceId: 'ws-r', panelId: 'p1' }))
    const endedAt = terminal.writes.findIndex((w) => w.includes('Session ended · '))
    const newAt = terminal.writes.findIndex((w) => /New session · \S/.test(w))
    expect(newAt).toBeGreaterThan(endedAt)
    // The same xterm: no second terminal was made.
    expect(h.terminals).toHaveLength(1)
  })

  it('T-I-23.1.11 typing into the ended terminal reaches no shell', async () => {
    const terminal = await mount(remoteWorkspace('connected'))
    await exit(-1, 'connectionClosed')
    terminal.emitData('echo hi\r')
    await act(async () => {})
    expect(terminalWrite).not.toHaveBeenCalled()
  })

  it('T-I-23.1.11 a local shell that exits shows "[Process exited with code N]" and no ended state', async () => {
    const terminal = await mount(localWorkspace())
    await exit(0)
    expect(bar()).toBeNull()
    expect(terminal.writes.some((w) => w.includes('[Process exited with code 0]'))).toBe(true)
    expect(terminal.writes.some((w) => w.includes('Session ended'))).toBe(false)
  })

  it('T-I-23.1.11 a remote shell that exits on its own also shows "[Process exited]", not the ended state', async () => {
    const terminal = await mount(remoteWorkspace('connected'))
    await exit(130)
    expect(bar()).toBeNull()
    expect(terminal.writes.some((w) => w.includes('[Process exited with code 130]'))).toBe(true)
  })
})
