// Behavioral tests for terminalLifecycle — the renderer-side spawn / adopt /
// release / dispose state machine behind every terminal panel. These drive the
// real module (real registryState maps, real terminalSettings/terminalInput)
// through its public functions, with the heavy collaborators (xterm, IPC
// bridge, zustand stores, session module) stubbed the same way
// terminalRegistry.test.ts does.

// @vitest-environment jsdom

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'

// ---------------------------------------------------------------------------
// Fakes / shared spies. Mock factories run lazily (on the first dynamic import
// in beforeAll), so referencing these module-level consts is safe.
// ---------------------------------------------------------------------------

interface FakeTerminalShape {
  writes: string[]
  disposeCount: number
  options: Record<string, unknown>
  cols: number
  rows: number
  emitData(data: string): void
}
const terminalInstances: FakeTerminalShape[] = []
const takeOverPanel = vi.fn(async () => {})
vi.mock('../takeOver', () => ({ takeOverPanel }))

vi.mock('@xterm/xterm', () => {
  class FakeTerminal {
    public writes: string[] = []
    public disposeCount = 0
    public options: Record<string, unknown>
    public buffer = { active: { baseY: 0, cursorY: 0, viewportY: 0, getLine: () => undefined } }
    public element: HTMLElement | undefined
    public cols = 80
    public rows = 24
    private humanCallback?: () => void
    public _core = { coreService: { onUserInput: (cb: () => void) => {
      this.humanCallback = cb
      return { dispose: () => { this.humanCallback = undefined } }
    } } }
    onBinary(): { dispose(): void } { return { dispose() {} } }
    private dataCallback?: (data: string) => void
    constructor(options: Record<string, unknown> = {}) {
      this.options = options
      terminalInstances.push(this as unknown as FakeTerminalShape)
    }
    loadAddon(): void {}
    open(container: HTMLElement): void {
      this.element = document.createElement('div')
      container.appendChild(this.element)
    }
    write(s: string, done?: () => void): void { this.writes.push(s); done?.() }
    public resets = 0
    reset(): void { this.resets++; this.writes = [] }
    onData(cb: (data: string) => void): { dispose: () => void } {
      this.dataCallback = cb
      return { dispose: () => { this.dataCallback = undefined } }
    }
    emitData(data: string): void { this.humanCallback?.(); this.dataCallback?.(data) }
    onResize(): { dispose: () => void } { return { dispose: () => {} } }
    onTitleChange(): { dispose: () => void } { return { dispose: () => {} } }
    hasSelection(): boolean { return false }
    attachCustomKeyEventHandler(): void {}
    registerLinkProvider(): { dispose: () => void } { return { dispose: () => {} } }
    refresh(): void {}
    focus(): void {}
    scrollToBottom(): void {}
    resize(c: number, r: number): void { this.cols = c; this.rows = r }
    dispose(): void { this.disposeCount++ }
  }
  return { Terminal: FakeTerminal }
})

vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class { proposeDimensions() { return { cols: 80, rows: 24 } } fit() {} dispose() {} },
}))
vi.mock('@xterm/addon-webgl', () => ({
  WebglAddon: class { onContextLoss() {} dispose() {} },
}))
vi.mock('@xterm/addon-search', () => ({
  SearchAddon: class { findNext() { return false } findPrevious() { return false } clearDecorations() {} },
}))
vi.mock('@xterm/addon-serialize', () => ({
  SerializeAddon: class { serialize() { return '' } dispose() {} },
}))
vi.mock('@xterm/addon-web-links', () => ({
  WebLinksAddon: class { dispose() {} },
}))

const statusRegisterTerminal = vi.fn()
const statusUnregisterTerminal = vi.fn()
const setPanelAgentSession = vi.fn()
vi.mock('../../stores/statusStore', () => ({
  useStatusStore: {
    getState: () => ({
      registerTerminal: statusRegisterTerminal,
      unregisterTerminal: statusUnregisterTerminal,
      workspaces: {},
    }),
  },
  setTerminalWorkspaceResolver: vi.fn(),
}))
vi.mock('../../stores/settingsStore', () => ({
  useSettingsStore: {
    getState: () => ({
      terminalFontFamily: '',
      terminalFontSize: 0,
      terminalScrollback: 2000,
      terminalCursorBlink: false,
      terminalScrollSpeed: 1.0,
      terminalContrast: 4.5,
      terminalOptionIsMeta: true,
    }),
    subscribe: () => () => {},
  },
}))
// Workspaces the store reports; the connection-drop tests seed a remote one.
let storeWorkspaces: unknown[] = []
// Store listeners, so a test can say the store changed (a connection coming back).
const storeListeners = new Set<() => void>()
function storeChanged(): void { for (const listener of [...storeListeners]) listener() }
vi.mock('../../stores/appStore', () => ({
  awaitWorkspaceSync: async () => {},
  useAppStore: {
    getState: () => ({ workspaces: storeWorkspaces, updatePanelTitleFromAgent: vi.fn(), setPanelAgentSession }),
    subscribe: (listener: () => void) => { storeListeners.add(listener); return () => { storeListeners.delete(listener) } },
  },
}))
const reportPanels = vi.fn(async () => {})
vi.mock('../workspace/windowPanelReport', () => ({ flushWindowPanelReport: reportPanels }))
const replayTerminalLog = vi.fn(async () => {})
vi.mock('../workspace/session', () => ({
  get replayTerminalLog() { return replayTerminalLog },
}))
vi.mock('./terminalUrlOpen', () => ({ openTerminalUrl: () => {} }))
vi.mock('./terminalFileLinkProvider', () => ({
  createFileLinkProvider: () => ({ provideLinks: (_y: number, cb: (l?: unknown[]) => void) => cb(undefined) }),
  resolveLinkRoot: () => undefined,
}))
const noteAgentInputSubmitted = vi.fn()
vi.mock('../agent/agentScreenDetector', () => ({
  noteAgentPresence: vi.fn(),
  forgetAgentTracker: vi.fn(),
  noteAgentInputSubmitted,
}))
const themeState = vi.hoisted(() => ({ active: { terminal: {}, app: {}, type: 'dark' } as unknown }))
vi.mock('../themeManager', () => ({
  getActiveTheme: () => themeState.active,
  subscribeTheme: () => () => {},
}))
vi.mock('../logger', () => ({
  default: { warn: () => {}, info: () => {}, error: () => {}, debug: () => {} },
}))

// ---------------------------------------------------------------------------
// IPC bridge spies. Data/exit listeners are captured so tests can inject
// synthetic PTY traffic; the returned disposers are spies so teardown can be
// asserted.
// ---------------------------------------------------------------------------

let ptyCounter = 0
const terminalCreate = vi.fn(async () => `pty-${++ptyCounter}`)
const terminalWrite = vi.fn()
const terminalResize = vi.fn()
const terminalKill = vi.fn(async () => undefined)
const panelTransferAck = vi.fn(async () => undefined)
const settingsGet = vi.fn(async () => '')
// The terminal already running for a panel, if any (main's TERMINAL_ATTACH).
const terminalAttach = vi.fn(async (_workspaceId: string, _panelId: string): Promise<{ ptyId: string; replay: string } | null> => null)

const dataListeners: Array<(id: string, data: string) => void> = []
const exitListeners: Array<(id: string, code: number, reason?: 'connectionClosed') => void> = []
const dataDisposers: Array<ReturnType<typeof vi.fn>> = []
const captureDataListener = (cb: (id: string, data: string) => void) => {
  dataListeners.push(cb)
  // Like the preload's: disposing takes the listener away.
  const disposer = vi.fn(() => { const at = dataListeners.indexOf(cb); if (at >= 0) dataListeners.splice(at, 1) })
  dataDisposers.push(disposer)
  return disposer
}
const captureExitListener = (cb: (id: string, code: number, reason?: 'connectionClosed') => void) => {
  exitListeners.push(cb)
  return () => { const at = exitListeners.indexOf(cb); if (at >= 0) exitListeners.splice(at, 1) }
}
const onTerminalData = vi.fn(captureDataListener)
const onTerminalExit = vi.fn(captureExitListener)

function fireData(ptyId: string, data: string): void {
  for (const cb of [...dataListeners]) cb(ptyId, data)
}
function fireExit(ptyId: string, code: number, reason?: 'connectionClosed'): void {
  for (const cb of [...exitListeners]) cb(ptyId, code, reason)
}

// ---------------------------------------------------------------------------
// Module handles — loaded dynamically AFTER mocks and consts exist.
// ---------------------------------------------------------------------------

let LC: typeof import('./terminalLifecycle')
let RS: typeof import('./registryState')

beforeAll(async () => {
  LC = await import('./terminalLifecycle')
  RS = await import('./registryState')
})

beforeEach(() => {
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    writable: true,
    value: {
      terminalCreate, terminalWrite, terminalResize, terminalKill,
      onTerminalData, onTerminalExit,
      settingsGet, panelTransferAck, terminalAttach,
    },
  })
  // Drain module-singleton state left by a prior test.
  for (const panelId of [...RS.registry.keys()]) LC.dispose(panelId)
  RS.pendingTerminalStarts.clear()
  RS.failures.clear()
  terminalInstances.length = 0
  dataListeners.length = 0
  exitListeners.length = 0
  dataDisposers.length = 0
  terminalCreate.mockClear()
  terminalCreate.mockImplementation(async () => `pty-${++ptyCounter}`)
  terminalWrite.mockClear()
  terminalResize.mockClear()
  terminalKill.mockClear()
  terminalKill.mockImplementation(async () => undefined)
  panelTransferAck.mockClear()
  panelTransferAck.mockImplementation(async () => undefined)
  terminalAttach.mockReset()
  terminalAttach.mockImplementation(async () => null)
  storeListeners.clear()
  settingsGet.mockClear()
  settingsGet.mockImplementation(async () => '')
  // restoreMocks: true wipes vi.fn implementations after each test — reinstall
  // the listener-capturing implementations.
  onTerminalData.mockClear()
  onTerminalData.mockImplementation(captureDataListener)
  onTerminalExit.mockClear()
  onTerminalExit.mockImplementation(captureExitListener)
  statusRegisterTerminal.mockClear()
  statusUnregisterTerminal.mockClear()
  setPanelAgentSession.mockClear()
  replayTerminalLog.mockClear()
  replayTerminalLog.mockImplementation(async () => {})
  noteAgentInputSubmitted.mockClear()
  storeWorkspaces = []
})

// ===========================================================================
// Spawn happy path
// ===========================================================================
describe('spawn → wire → dispose happy path', () => {
  it('waits for main to know the panel before the shell can issue a board or map command', async () => {
    let acknowledge!: () => void
    reportPanels.mockImplementationOnce(() => new Promise<void>(resolve => { acknowledge = resolve }))
    const started = LC.getOrCreate('panel-route', { workspaceId: 'ws-1' })
    await vi.waitFor(() => expect(acknowledge).toBeDefined())
    expect(terminalCreate).not.toHaveBeenCalled()
    acknowledge()
    await started
    expect(terminalCreate).toHaveBeenCalledTimes(1)
    LC.dispose('panel-route')
  })

  it('spawns one PTY, registers identity, routes data, and dispose tears it all down exactly once', async () => {
    terminalCreate.mockResolvedValueOnce('pty-happy')

    const entry = await LC.getOrCreate('panel-happy', { workspaceId: 'ws-1' })

    // One PTY spawn, standard 80x24 defaults (real fit happens on attach).
    expect(terminalCreate).toHaveBeenCalledTimes(1)
    expect(terminalCreate).toHaveBeenCalledWith(
      expect.objectContaining({ cols: 80, rows: 24, workspaceId: 'ws-1', panelId: 'panel-happy' }),
    )

    // Registry + identity bimap populated, entry alive.
    expect(RS.has('panel-happy')).toBe(true)
    expect(entry.ptyId).toBe('pty-happy')
    expect(RS.ptyIdForPanel('panel-happy')).toBe('pty-happy')
    expect(RS.panelIdForPty('pty-happy')).toBe('panel-happy')
    expect(entry.alive).toBe(true)

    // Renderer status is registered; main owns process monitoring automatically.
    expect(statusRegisterTerminal).toHaveBeenCalledWith('pty-happy', 'ws-1')

    // PTY data is routed into THIS xterm only when the ptyId matches.
    const fake = terminalInstances[0]
    fireData('pty-happy', 'hello from pty')
    fireData('pty-other', 'not for us')
    expect(fake.writes).toContain('hello from pty')
    expect(fake.writes).not.toContain('not for us')

    // Dispose: kills the PTY, unregisters everywhere, removes the entry,
    // disposes the xterm exactly once, and removes the IPC data listener.
    LC.dispose('panel-happy')
    expect(terminalKill).toHaveBeenCalledTimes(1)
    expect(terminalKill).toHaveBeenCalledWith('pty-happy')
    expect(statusUnregisterTerminal).toHaveBeenCalledWith('pty-happy', 'ws-1')
    expect(RS.has('panel-happy')).toBe(false)
    expect(RS.panelIdForPty('pty-happy')).toBeNull()
    expect(fake.disposeCount).toBe(1)
    expect(dataDisposers[0]).toHaveBeenCalledTimes(1)
  })

  it('reports a submitted terminal line to the agent status coordinator', async () => {
    terminalCreate.mockResolvedValueOnce('pty-input')
    await LC.getOrCreate('panel-input', { workspaceId: 'ws-1' })

    terminalInstances[0].emitData('\r')
    await Promise.resolve()

    expect(noteAgentInputSubmitted).toHaveBeenCalledWith('pty-input')
    expect(terminalWrite).toHaveBeenCalledWith('pty-input', '\r', true)
  })

  it('returns the same in-flight entry for concurrent getOrCreate calls and spawns once', async () => {
    const [a, b] = await Promise.all([
      LC.getOrCreate('panel-race', { workspaceId: 'ws-1' }),
      LC.getOrCreate('panel-race', { workspaceId: 'ws-1' }),
    ])
    expect(a).toBe(b)
    expect(terminalCreate).toHaveBeenCalledTimes(1)
    LC.dispose('panel-race')
  })

  it('terminates the PTY without disposing the xterm kept by a stopped panel', async () => {
    terminalCreate.mockResolvedValueOnce('pty-stopped')
    const entry = await LC.getOrCreate('panel-stopped', { workspaceId: 'ws-1' })
    const fake = terminalInstances[0]

    LC.terminate('panel-stopped')

    expect(terminalKill).toHaveBeenCalledTimes(1)
    expect(terminalKill).toHaveBeenCalledWith('pty-stopped')
    expect(statusUnregisterTerminal).toHaveBeenCalledWith('pty-stopped', 'ws-1')
    expect(RS.has('panel-stopped')).toBe(true)
    expect(RS.ptyIdForPanel('panel-stopped')).toBeNull()
    expect(RS.panelIdForPty('pty-stopped')).toBeNull()
    expect(entry.alive).toBe(false)
    expect(fake.disposeCount).toBe(0)
    expect(dataDisposers[0]).not.toHaveBeenCalled()

    // Closing the panel still performs the final renderer teardown without
    // trying to kill or unregister the already-terminated PTY again.
    LC.dispose('panel-stopped')
    expect(fake.disposeCount).toBe(1)
    expect(dataDisposers[0]).toHaveBeenCalledTimes(1)
    expect(terminalKill).toHaveBeenCalledTimes(1)
    expect(statusUnregisterTerminal).toHaveBeenCalledTimes(1)
  })

  it('writes initialInput into the terminal after spawn', async () => {
    await LC.getOrCreate('panel-input', { workspaceId: 'ws-1', initialInput: 'npm test\r' })
    expect(terminalInstances[0].writes).toContain('npm test\r')
    LC.dispose('panel-input')
  })

  it('writes a restored agent resume command once and retains its stamp until the agent reports', async () => {
    terminalCreate.mockResolvedValueOnce('pty-agent-restore')

    const first = await LC.getOrCreate('panel-agent-restore', {
      workspaceId: 'ws-1',
      resumeCommand: 'codex resume session-1',
    })
    const reused = await LC.getOrCreate('panel-agent-restore', {
      workspaceId: 'ws-1',
      resumeCommand: 'codex resume session-1',
    })

    expect(reused).toBe(first)
    expect(terminalWrite).toHaveBeenCalledTimes(1)
    expect(terminalWrite).toHaveBeenCalledWith('pty-agent-restore', 'codex resume session-1\r')
    expect(setPanelAgentSession).not.toHaveBeenCalled()
    LC.dispose('panel-agent-restore')
  })

  it('uses the session-restore cwd and replays the scrollback log for restored terminals', async () => {
    LC.setPendingRestore('panel-restored', '/tmp/restored-project', 'old-pty')

    await LC.getOrCreate('panel-restored', { workspaceId: 'ws-1' })

    expect(terminalCreate).toHaveBeenCalledWith(
      expect.objectContaining({ cwd: '/tmp/restored-project' }),
    )
    expect(replayTerminalLog).toHaveBeenCalledWith('panel-restored')
    LC.dispose('panel-restored')
  })

  it('marks the entry dead (not removed) and prints the exit line when the PTY exits on its own', async () => {
    terminalCreate.mockResolvedValueOnce('pty-exits')
    const entry = await LC.getOrCreate('panel-exits', { workspaceId: 'ws-1' })

    fireExit('pty-exits', 137)

    // Membership != liveness: the entry lingers so the buffer stays readable.
    expect(RS.has('panel-exits')).toBe(true)
    expect(entry.alive).toBe(false)
    const exitLine = terminalInstances[0].writes.find((w) => w.includes('Process exited with code 137'))
    expect(exitLine).toBeTruthy()
    LC.dispose('panel-exits')
  })

  it('prints the instant-exit hint when a fresh PTY exits 0 immediately with no output (#401)', async () => {
    terminalCreate.mockResolvedValueOnce('pty-instant')
    await LC.getOrCreate('panel-instant', { workspaceId: 'ws-1' })

    fireExit('pty-instant', 0)

    const hint = terminalInstances[0].writes.find((w) => w.includes('exited immediately'))
    expect(hint).toBeTruthy()
    LC.dispose('panel-instant')
  })

  it('does NOT print the instant-exit hint when the shell produced output before exiting 0', async () => {
    terminalCreate.mockResolvedValueOnce('pty-had-output')
    await LC.getOrCreate('panel-had-output', { workspaceId: 'ws-1' })

    fireData('pty-had-output', 'welcome\r\n$ ')
    fireExit('pty-had-output', 0)

    const hint = terminalInstances[0].writes.find((w) => w.includes('exited immediately'))
    expect(hint).toBeFalsy()
    LC.dispose('panel-had-output')
  })

  it('does NOT print the instant-exit hint for a non-zero exit code', async () => {
    terminalCreate.mockResolvedValueOnce('pty-nonzero')
    await LC.getOrCreate('panel-nonzero', { workspaceId: 'ws-1' })

    fireExit('pty-nonzero', 1)

    const hint = terminalInstances[0].writes.find((w) => w.includes('exited immediately'))
    expect(hint).toBeFalsy()
    LC.dispose('panel-nonzero')
  })
})

// ===========================================================================
// Adopt path (cross-window transfer): reconnect to an existing PTY
// ===========================================================================
describe('adopt path — pending transfer reconnects without spawning', () => {
  it('adopts the existing ptyId, wires listeners, and defers scrollback + ack', async () => {
    LC.setPendingTransfer('panel-adopt', 'pty-transferred', 'CAPTURED-SCROLLBACK')

    const entry = await LC.getOrCreate('panel-adopt', { workspaceId: 'ws-2' })

    // No new PTY — the live one is adopted.
    expect(terminalCreate).not.toHaveBeenCalled()
    expect(entry.ptyId).toBe('pty-transferred')
    expect(RS.panelIdForPty('pty-transferred')).toBe('panel-adopt')
    expect(RS.pendingTerminalStarts.has('panel-adopt')).toBe(false) // consumed

    // Listeners are wired to the EXISTING pty immediately.
    fireData('pty-transferred', 'live output')
    expect(terminalInstances[0].writes).toContain('live output')

    // Scrollback + ack are deferred until attach()/finalizeReconnect — writing
    // them now would land in an unopened 80x24 buffer.
    expect(entry.pendingReconnect).toStrictEqual({ ptyId: 'pty-transferred', scrollback: 'CAPTURED-SCROLLBACK' })
    expect(terminalInstances[0].writes).not.toContain('CAPTURED-SCROLLBACK')
    expect(panelTransferAck).not.toHaveBeenCalled()

    LC.dispose('panel-adopt')
  })

  it('finalizeReconnect nudges winsize, writes scrollback, acks once, then settles size', async () => {
    vi.useFakeTimers()
    try {
      LC.setPendingTransfer('panel-fin', 'pty-fin', 'SB')
      const entry = await LC.getOrCreate('panel-fin', { workspaceId: 'ws-2' })

      LC.finalizeReconnect('panel-fin')

      // SIGWINCH nudge: one COLUMN short of the fitted size (80x24 fake
      // default). Cols, not rows — a rows change makes Ink TUIs leak a
      // duplicate frame into scrollback when their frame fills the viewport.
      expect(terminalResize).toHaveBeenCalledWith('pty-fin', 79, 24)
      expect(terminalInstances[0].writes).toContain('SB')
      expect(panelTransferAck).toHaveBeenCalledTimes(1)
      expect(panelTransferAck).toHaveBeenCalledWith('pty-fin')
      expect(entry.pendingReconnect).toBeUndefined()

      // 150ms later it settles to the real fitted size.
      vi.advanceTimersByTime(150)
      expect(terminalResize).toHaveBeenLastCalledWith('pty-fin', 80, 24)

      // Idempotent: a second finalize is a no-op (no double ack / rewrite).
      LC.finalizeReconnect('panel-fin')
      expect(panelTransferAck).toHaveBeenCalledTimes(1)
      expect(terminalInstances[0].writes.filter((w) => w === 'SB')).toHaveLength(1)

      LC.dispose('panel-fin')
    } finally {
      vi.useRealTimers()
    }
  })

  it('skips the settle resize if the panel was disposed during the 150ms window', async () => {
    vi.useFakeTimers()
    try {
      LC.setPendingTransfer('panel-gone', 'pty-gone', undefined)
      await LC.getOrCreate('panel-gone', { workspaceId: 'ws-2' })
      LC.finalizeReconnect('panel-gone')
      terminalResize.mockClear()

      LC.dispose('panel-gone')
      vi.advanceTimersByTime(200)

      expect(terminalResize).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
})

// ===========================================================================
// Release (transfer source) + double-release
// ===========================================================================
describe('release — transfer source lets go without killing the PTY', () => {
  it('removes the entry and identity but never kills the PTY; xterm disposed exactly once', async () => {
    terminalCreate.mockResolvedValueOnce('pty-keep')
    await LC.getOrCreate('panel-rel', { workspaceId: 'ws-1' })

    LC.release('panel-rel')

    expect(RS.has('panel-rel')).toBe(false)
    expect(RS.panelIdForPty('pty-keep')).toBeNull()
    expect(terminalKill).not.toHaveBeenCalled()          // PTY lives on in main
    expect(terminalInstances[0].disposeCount).toBe(1)    // local xterm torn down
    expect(dataDisposers[0]).toHaveBeenCalledTimes(1)    // IPC listener removed
  })

  it('double-release is a safe no-op (no double-dispose, no throw)', async () => {
    await LC.getOrCreate('panel-rel2', { workspaceId: 'ws-1' })

    LC.release('panel-rel2')
    expect(() => LC.release('panel-rel2')).not.toThrow()

    expect(terminalInstances[0].disposeCount).toBe(1)
    expect(dataDisposers[0]).toHaveBeenCalledTimes(1)
  })

  it('double-dispose is a safe no-op (PTY killed exactly once)', async () => {
    terminalCreate.mockResolvedValueOnce('pty-d2')
    await LC.getOrCreate('panel-d2', { workspaceId: 'ws-1' })

    LC.dispose('panel-d2')
    expect(() => LC.dispose('panel-d2')).not.toThrow()

    expect(terminalKill).toHaveBeenCalledTimes(1)
    expect(terminalInstances[0].disposeCount).toBe(1)
  })

  it('release clears a pending transfer so it cannot hijack a later fresh mount', async () => {
    await LC.getOrCreate('panel-hijack', { workspaceId: 'ws-1' })
    LC.setPendingTransfer('panel-hijack', 'pty-stale', 'old-sb')

    LC.release('panel-hijack')
    expect(RS.pendingTerminalStarts.has('panel-hijack')).toBe(false)

    // A later fresh mount spawns a NEW pty instead of adopting the stale one.
    terminalCreate.mockResolvedValueOnce('pty-fresh-again')
    const entry = await LC.getOrCreate('panel-hijack', { workspaceId: 'ws-1' })
    expect(entry.ptyId).toBe('pty-fresh-again')
    LC.dispose('panel-hijack')
  })
})

// ===========================================================================
// Remount armed but the panel never remounts
// ===========================================================================
describe('remount armed but never completed', () => {
  it('dispose clears a transfer that never mounted', async () => {
    // Arm: source window released, transfer deposited in this window... and
    // then the receiving panel never mounts (e.g. drop aborted mid-flight).
    LC.setPendingTransfer('panel-never', 'pty-orphan', 'sb')

    // Nothing in the lifecycle module ever expires this entry.
    expect(RS.pendingTerminalStarts.get('panel-never')).toStrictEqual({ kind: 'transfer', ptyId: 'pty-orphan', scrollback: 'sb' })

    // Closing an unmounted destination must cancel the staged transfer so a
    // later panel with the same id starts fresh.
    LC.dispose('panel-never')
    expect(RS.pendingTerminalStarts.has('panel-never')).toBe(false)

    const entry = await LC.getOrCreate('panel-never', { workspaceId: 'ws-1' })
    expect(entry.ptyId).not.toBe('pty-orphan')
    LC.dispose('panel-never')
  })

  it('an adopted-but-never-attached terminal is fully reclaimed by dispose, though the transfer is never acked', async () => {
    LC.setPendingTransfer('panel-noattach', 'pty-noattach', 'sb')
    const entry = await LC.getOrCreate('panel-noattach', { workspaceId: 'ws-2' })
    expect(entry.pendingReconnect).toBeTruthy()

    // The panel unmounts before attach() ever ran finalizeReconnect.
    LC.dispose('panel-noattach')

    // dispose() kills the adopted PTY, so main-side state is reclaimed; the
    // ack is never sent, which is moot since the PTY is dead. No registry leak.
    expect(terminalKill).toHaveBeenCalledWith('pty-noattach')
    expect(panelTransferAck).not.toHaveBeenCalled()
    expect(RS.has('panel-noattach')).toBe(false)
    expect(RS.panelIdForPty('pty-noattach')).toBeNull()
  })
})

// ===========================================================================
// Spawn failure / IPC error path
// ===========================================================================
describe('spawn failure', () => {
  it('records the failure, notifies, and removes the zombie entry so retry can rebuild', async () => {
    const notified: string[] = []
    const unsub = RS.subscribeFailure((id) => notified.push(id))
    terminalCreate.mockRejectedValueOnce(new Error('spawn failed: no shell'))

    await LC.getOrCreate('panel-fail', { workspaceId: 'ws-1' })

    // No zombie: the half-built entry is gone, the xterm disposed.
    expect(RS.has('panel-fail')).toBe(false)
    expect(terminalInstances[0].disposeCount).toBe(1)
    // Failure recorded + observers notified.
    expect(RS.getFailure('panel-fail')).toMatch(/spawn failed/i)
    expect(notified).toContain('panel-fail')

    // Retry: a fresh getOrCreate clears the failure and spawns for real.
    notified.length = 0
    terminalCreate.mockResolvedValueOnce('pty-retry-ok')
    const entry = await LC.getOrCreate('panel-fail', { workspaceId: 'ws-1' })
    expect(entry.ptyId).toBe('pty-retry-ok')
    expect(RS.getFailure('panel-fail')).toBeNull()
    expect(notified).toContain('panel-fail') // re-render notification on retry
    expect(RS.has('panel-fail')).toBe(true)

    LC.dispose('panel-fail')
    unsub()
  })

  it('kills a PTY that finishes spawning after the panel was already disposed', async () => {
    let resolveSpawn: (id: string) => void = () => {}
    terminalCreate.mockImplementationOnce(
      () => new Promise<string>((resolve) => { resolveSpawn = resolve }),
    )

    const pending = LC.getOrCreate('panel-late', { workspaceId: 'ws-1' })
    expect(RS.has('panel-late')).toBe(true) // entry registered synchronously

    // Panel torn down while the IPC spawn is still in flight. ptyId is still ''
    // so dispose cannot kill anything yet.
    LC.dispose('panel-late')
    expect(terminalKill).not.toHaveBeenCalled()

    // Wait until getOrCreate has progressed past its earlier awaits and the
    // (deferred) spawn IPC is actually in flight, then let it land — the
    // orphan PTY must be killed, not leaked.
    await vi.waitFor(() => expect(terminalCreate).toHaveBeenCalled())
    resolveSpawn('pty-late')
    await pending

    expect(terminalKill).toHaveBeenCalledWith('pty-late')
    expect(RS.has('panel-late')).toBe(false)
    expect(RS.panelIdForPty('pty-late')).toBeNull()
  })

  it('kills a PTY that finishes spawning after its mission was stopped', async () => {
    let resolveSpawn: (id: string) => void = () => {}
    terminalCreate.mockImplementationOnce(
      () => new Promise<string>((resolve) => { resolveSpawn = resolve }),
    )

    const pending = LC.getOrCreate('panel-late-stop', { workspaceId: 'ws-1' })
    const entry = RS.registry.get('panel-late-stop')!
    LC.terminate('panel-late-stop')

    await vi.waitFor(() => expect(terminalCreate).toHaveBeenCalled())
    resolveSpawn('pty-late-stop')
    await pending

    expect(terminalKill).toHaveBeenCalledWith('pty-late-stop')
    expect(RS.has('panel-late-stop')).toBe(true)
    expect(RS.panelIdForPty('pty-late-stop')).toBeNull()
    expect(entry.alive).toBe(false)
    expect(terminalInstances[0].disposeCount).toBe(0)
  })
})

// ===========================================================================
// Workspace boundaries
// ===========================================================================
describe('workspace boundaries', () => {
  it('remounting a panelId under a different workspace kills the old PTY and spawns fresh', async () => {
    terminalCreate.mockResolvedValueOnce('pty-ws-a')
    await LC.getOrCreate('panel-move', { workspaceId: 'ws-A' })

    terminalCreate.mockResolvedValueOnce('pty-ws-b')
    const entry = await LC.getOrCreate('panel-move', { workspaceId: 'ws-B' })

    expect(terminalKill).toHaveBeenCalledWith('pty-ws-a') // old one torn down
    expect(entry.ptyId).toBe('pty-ws-b')
    expect(RS.workspaceIdForPanel('panel-move')).toBe('ws-B')
    expect(RS.panelIdForPty('pty-ws-a')).toBeNull()
    LC.dispose('panel-move')
  })

  it('disposeWorkspace tears down only that workspace\'s terminals', async () => {
    terminalCreate.mockResolvedValueOnce('pty-w1a')
    await LC.getOrCreate('panel-w1a', { workspaceId: 'ws-1' })
    terminalCreate.mockResolvedValueOnce('pty-w1b')
    await LC.getOrCreate('panel-w1b', { workspaceId: 'ws-1' })
    terminalCreate.mockResolvedValueOnce('pty-w2')
    await LC.getOrCreate('panel-w2', { workspaceId: 'ws-2' })

    LC.disposeWorkspace('ws-1')

    expect(RS.has('panel-w1a')).toBe(false)
    expect(RS.has('panel-w1b')).toBe(false)
    expect(RS.has('panel-w2')).toBe(true)
    expect(terminalKill).toHaveBeenCalledWith('pty-w1a')
    expect(terminalKill).toHaveBeenCalledWith('pty-w1b')
    expect(terminalKill).not.toHaveBeenCalledWith('pty-w2')

    LC.dispose('panel-w2')
  })
})

// ===========================================================================
// A session ended by a dropped connection (phase 23 REQ-011, REQ-012; Build
// Spec C-6). Main sends TERMINAL_EXIT with the reason 'connectionClosed'.
// ===========================================================================
describe('connection drop: ended state and a new session in the same xterm', () => {
  const remoteWorkspace = (droppedAt?: number) => ({
    id: 'ws-r',
    name: 'Remote',
    panels: {},
    connection: { kind: 'server', runtimeId: 'srv_1', host: 'laptop.local', user: 'alex', remotePath: '/fixture/remote-account/p' },
    runtime: { phase: 'reconnecting', ...(droppedAt !== undefined ? { droppedAt } : {}) },
  })

  async function endedTerminal(panelId: string) {
    storeWorkspaces = [remoteWorkspace(Date.UTC(2026, 11, 4, 20, 6))]
    terminalCreate.mockResolvedValueOnce(`${panelId}-old`)
    const entry = await LC.getOrCreate(panelId, { workspaceId: 'ws-r', cwd: 'cooperate-runtime://srv_1/fixture/remote-account/p', initialInput: 'echo start\r' })
    const fake = terminalInstances[0]
    fireData(`${panelId}-old`, 'MARKER-BEFORE-DROP')
    fireExit(`${panelId}-old`, -1, 'connectionClosed')
    return { entry, fake }
  }

  it('T-U-23.1.25 restart into an ended entry keeps the xterm and its buffer, starts a new pty with the current cols/rows, re-registers it and marks it alive', async () => {
    const { entry, fake } = await endedTerminal('panel-drop')

    // Ended: not alive, says so once, and typing reaches no shell.
    expect(entry.alive).toBe(false)
    expect(RS.isEnded('panel-drop')).toBe(true)
    const endedLines = fake.writes.filter((w) => /Session ended · the connection to alex@laptop\.local dropped at /.test(w))
    expect(endedLines).toHaveLength(1)
    expect(fake.writes.some((w) => w.includes('Process exited'))).toBe(false)
    fake.emitData('ls\r')
    await Promise.resolve()
    expect(terminalWrite).not.toHaveBeenCalled()

    // The panel was resized while ended: the new shell gets that size.
    ;(fake as unknown as { resize(c: number, r: number): void }).resize(120, 33)
    terminalCreate.mockClear()
    terminalCreate.mockResolvedValueOnce('panel-drop-new')
    expect(await LC.restartEnded('panel-drop')).toBe(true)

    // Same xterm, never disposed; its old text is still in it.
    expect(terminalInstances).toHaveLength(1)
    expect(fake.disposeCount).toBe(0)
    expect(RS.getEntry('panel-drop')).toBe(entry)
    expect(fake.writes).toContain('MARKER-BEFORE-DROP')
    // A plain shell in the same folder at the current size: no start-up input again.
    expect(terminalCreate).toHaveBeenCalledTimes(1)
    expect(terminalCreate).toHaveBeenCalledWith(expect.objectContaining({
      cols: 120, rows: 33, cwd: 'cooperate-runtime://srv_1/fixture/remote-account/p', workspaceId: 'ws-r', panelId: 'panel-drop',
    }))
    expect(fake.writes.filter((w) => w === 'echo start\r')).toHaveLength(1)
    // The separator comes after the ended line.
    const endedAt = fake.writes.findIndex((w) => w.includes('Session ended · '))
    const newAt = fake.writes.findIndex((w) => w.includes('New session · '))
    expect(newAt).toBeGreaterThan(endedAt)
    // Re-registered and alive.
    expect(entry.alive).toBe(true)
    expect(RS.isEnded('panel-drop')).toBe(false)
    expect(RS.ptyIdForPanel('panel-drop')).toBe('panel-drop-new')
    expect(RS.panelIdForPty('panel-drop-new')).toBe('panel-drop')
    expect(RS.panelIdForPty('panel-drop-old')).toBeNull()
    expect(statusUnregisterTerminal).toHaveBeenCalledWith('panel-drop-old', 'ws-r')
    expect(statusRegisterTerminal).toHaveBeenLastCalledWith('panel-drop-new', 'ws-r')
    // The new shell's output and the person's typing go to the new pty only.
    fireData('panel-drop-old', 'STALE')
    fireData('panel-drop-new', 'NEW-PROMPT$ ')
    expect(fake.writes).not.toContain('STALE')
    expect(fake.writes).toContain('NEW-PROMPT$ ')
    fake.emitData('pwd\r')
    await Promise.resolve()
    expect(terminalWrite).toHaveBeenCalledWith('panel-drop-new', 'pwd\r', true)
    expect(terminalWrite).not.toHaveBeenCalledWith('panel-drop-old', expect.anything())
    LC.dispose('panel-drop')
  })

  it('T-U-23.1.25 the ended and new-session lines are in the theme\'s muted text colour (truecolour), centred, in both CoOperate themes', async () => {
    const { cooperateLight } = await import('../../../shared/themes/cooperateLight')
    const { cooperateDark } = await import('../../../shared/themes/cooperateDark')
    // --text-muted: #64748b in cooperate-light, #94a3b8 in cooperate-dark.
    for (const [theme, rgb] of [[cooperateLight, '100;116;139'], [cooperateDark, '148;163;184']] as const) {
      themeState.active = theme
      terminalInstances.length = 0
      const panelId = `panel-colour-${theme.id}`
      const { fake } = await endedTerminal(panelId)
      terminalCreate.mockResolvedValueOnce(`${panelId}-new`)
      expect(await LC.restartEnded(panelId)).toBe(true)
      for (const label of ['Session ended · ', 'New session · ']) {
        const write = fake.writes.find((w) => w.includes(label))!
        const line = new RegExp(`\\x1b\\[38;2;${rgb}m(─+) (.+?) (─+)\\x1b\\[39m`).exec(write)
        expect(line, `${label} in ${theme.id}`).not.toBeNull()
        // No dim; centred: the rules either side differ by at most one, and fill the columns.
        expect(write).not.toContain('\x1b[2m')
        expect(Math.abs(line![1].length - line![3].length)).toBeLessThanOrEqual(1)
        expect(line![1].length + line![2].length + line![3].length + 2).toBe(fake.cols)
      }
      LC.dispose(panelId)
    }
    themeState.active = { terminal: {}, app: {}, type: 'dark' }
  })

  it('T-U-23.1.25 a normal exit still writes [Process exited with code N] and is not ended; restart refuses it', async () => {
    storeWorkspaces = [remoteWorkspace()]
    terminalCreate.mockResolvedValueOnce('pty-normal')
    const entry = await LC.getOrCreate('panel-normal', { workspaceId: 'ws-r' })
    fireExit('pty-normal', 3)
    expect(entry.alive).toBe(false)
    expect(RS.isEnded('panel-normal')).toBe(false)
    expect(terminalInstances[0].writes.some((w) => w.includes('[Process exited with code 3]'))).toBe(true)
    expect(terminalInstances[0].writes.some((w) => w.includes('Session ended'))).toBe(false)
    terminalCreate.mockClear()
    expect(await LC.restartEnded('panel-normal')).toBe(false)
    expect(terminalCreate).not.toHaveBeenCalled()
    LC.dispose('panel-normal')
  })

  it('T-U-23.1.25 a second click while the shell starts starts nothing more; a failed start leaves it ended with its text', async () => {
    const { entry, fake } = await endedTerminal('panel-twice')
    terminalCreate.mockClear()
    let fail!: (err: Error) => void
    terminalCreate.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject }))
    const first = LC.restartEnded('panel-twice')
    expect(await LC.restartEnded('panel-twice')).toBe(false)
    await vi.waitFor(() => expect(terminalCreate).toHaveBeenCalledTimes(1))
    fail(new Error('connection is closed'))
    expect(await first).toBe(false)
    expect(RS.isEnded('panel-twice')).toBe(true)
    expect(entry.alive).toBe(false)
    expect(RS.getEntry('panel-twice')).toBe(entry)
    expect(fake.disposeCount).toBe(0)
    expect(fake.writes).toContain('MARKER-BEFORE-DROP')
    LC.dispose('panel-twice')
  })

  it('T-U-23.1.25 a panel closed while the new shell starts kills that shell', async () => {
    await endedTerminal('panel-gone')
    let resolve!: (id: string) => void
    terminalCreate.mockImplementationOnce(() => new Promise((r) => { resolve = r }))
    const restarting = LC.restartEnded('panel-gone')
    await vi.waitFor(() => expect(terminalCreate).toHaveBeenCalledTimes(2))
    LC.dispose('panel-gone')
    terminalKill.mockClear()
    resolve('pty-orphan')
    expect(await restarting).toBe(false)
    expect(terminalKill).toHaveBeenCalledWith('pty-orphan')
  })
})


// Phase 23 sub-phase 2 (Always-On Server), REQ-008 AC2: a screen shows a terminal
// that already runs (started by a window since closed, another screen or the
// agent with no window) with its recent output, then live. Test Plan §4.2.3.
describe('T-U-23.2.10 a running terminal shown again: replay, then live', () => {
  it('T-U-23.2.10 a restored panel whose terminal still runs shows it: the replay first, no new shell, no local log replayed, then live output and input', async () => {
    LC.setPendingRestore('panel-running', '/srv/project')
    terminalAttach.mockImplementationOnce(async () => ({ ptyId: 'pty-running', replay: 'line one\r\nline two\r\n' }))
    const entry = await LC.getOrCreate('panel-running', { workspaceId: 'ws-1' })
    const fake = terminalInstances[0]
    expect(terminalAttach).toHaveBeenCalledWith('ws-1', 'panel-running')
    expect(terminalCreate).not.toHaveBeenCalled()
    expect(replayTerminalLog).not.toHaveBeenCalledWith('panel-running')
    expect(fake.writes).toStrictEqual(['line one\r\nline two\r\n'])
    expect(entry.alive).toBe(true)
    expect(RS.ptyIdForPanel('panel-running')).toBe('pty-running')
    expect(RS.pendingTerminalStarts.has('panel-running')).toBe(false)
    // This screen's size goes to the terminal.
    expect(terminalResize).toHaveBeenCalledWith('pty-running', 80, 24)
    fireData('pty-running', 'line three')
    expect(fake.writes).toStrictEqual(['line one\r\nline two\r\n', 'line three'])
    fake.emitData('ls\r')
    await Promise.resolve()
    expect(terminalWrite).toHaveBeenCalledWith('pty-running', 'ls\r', true)
    LC.dispose('panel-running')
  })

  it('T-U-23.2.10 a restored panel with nothing running starts a shell as before', async () => {
    LC.setPendingRestore('panel-none-running', '/srv/project')
    await LC.getOrCreate('panel-none-running', { workspaceId: 'ws-1' })
    expect(terminalAttach).toHaveBeenCalledWith('ws-1', 'panel-none-running')
    expect(terminalCreate).toHaveBeenCalledWith(expect.objectContaining({ cwd: '/srv/project', panelId: 'panel-none-running' }))
    LC.dispose('panel-none-running')
  })

  it('T-U-23.2.10 a new panel never asks: only a restored one can have a terminal running', async () => {
    await LC.getOrCreate('panel-fresh', { workspaceId: 'ws-1' })
    expect(terminalAttach).not.toHaveBeenCalled()
    expect(terminalCreate).toHaveBeenCalledTimes(1)
    LC.dispose('panel-fresh')
  })

  it('T-U-23.2.10 asking fails (connection gone, an older server): a new shell starts as before', async () => {
    LC.setPendingRestore('panel-ask-fails')
    terminalAttach.mockImplementationOnce(async () => { throw new Error('gone') })
    const entry = await LC.getOrCreate('panel-ask-fails', { workspaceId: 'ws-1' })
    expect(terminalCreate).toHaveBeenCalledTimes(1)
    expect(entry.alive).toBe(true)
    LC.dispose('panel-ask-fails')
  })

  // A rebuild of the same layout (a second restore on rejoin) lets go of the
  // xterm and shows the panel again: the running terminal must not be stopped.
  async function shownRunning(panelId: string, ptyId: string) {
    LC.setPendingRestore(panelId)
    terminalAttach.mockImplementationOnce(async () => ({ ptyId, replay: 'one\r\n' }))
    await LC.getOrCreate(panelId, { workspaceId: 'ws-1' })
    expect(RS.ptyIdForPanel(panelId)).toBe(ptyId)
  }

  it('T-U-23.2.10 a panel let go of for a rebuild and shown again keeps its running terminal: no stop, the same terminal, no new shell', async () => {
    await shownRunning('panel-rebuilt', 'pty-server')
    LC.releaseForRestore('panel-rebuilt')
    expect(terminalKill).not.toHaveBeenCalled()
    LC.setPendingRestore('panel-rebuilt')
    terminalAttach.mockImplementationOnce(async () => ({ ptyId: 'pty-server', replay: 'one\r\ntwo\r\n' }))
    await LC.getOrCreate('panel-rebuilt', { workspaceId: 'ws-1' })
    expect(terminalKill).not.toHaveBeenCalled()
    expect(terminalCreate).not.toHaveBeenCalled()
    expect(RS.ptyIdForPanel('panel-rebuilt')).toBe('pty-server')
    expect(RS.releasedForRestore.has('panel-rebuilt')).toBe(false)
    // Its output arrives once, in the new xterm only.
    const shown = terminalInstances[1]
    fireData('pty-server', 'live')
    expect(shown.writes.filter((w) => w === 'live')).toHaveLength(1)
    expect(terminalInstances[0].writes).not.toContain('live')
    LC.dispose('panel-rebuilt')
    expect(terminalKill).toHaveBeenCalledWith('pty-server')
  })

  it('T-U-23.2.10 a panel let go of for a rebuild whose terminal can\'t be shown again stops it before its new shell starts', async () => {
    await shownRunning('panel-gone', 'pty-old')
    LC.releaseForRestore('panel-gone')
    LC.setPendingRestore('panel-gone')
    await LC.getOrCreate('panel-gone', { workspaceId: 'ws-1' })
    expect(terminalKill).toHaveBeenCalledWith('pty-old')
    expect(terminalCreate).toHaveBeenCalledTimes(1)
    LC.dispose('panel-gone')
  })

  it('T-U-23.2.10 a panel let go of for a rebuild, then closed before it shows again, stops its terminal once', async () => {
    await shownRunning('panel-closed', 'pty-closed')
    LC.releaseForRestore('panel-closed')
    LC.dispose('panel-closed')
    LC.dispose('panel-closed')
    expect(terminalKill).toHaveBeenCalledTimes(1)
    expect(terminalKill).toHaveBeenCalledWith('pty-closed')
  })

  const droppedWorkspace = (phase: string) => ({
    id: 'ws-r', name: 'Remote', panels: {},
    connection: { kind: 'server', runtimeId: 'srv_1', host: 'laptop.local', user: 'alex', remotePath: '/fixture/remote-account/p' },
    runtime: { phase, droppedAt: Date.UTC(2026, 11, 4, 20, 6) },
  })

  async function dropped(panelId: string) {
    storeWorkspaces = [droppedWorkspace('reconnecting')]
    terminalCreate.mockResolvedValueOnce(`${panelId}-pty`)
    const entry = await LC.getOrCreate(panelId, { workspaceId: 'ws-r', cwd: 'cooperate-runtime://srv_1/fixture/remote-account/p' })
    const fake = terminalInstances[0] as FakeTerminalShape & { resets: number }
    fireData(`${panelId}-pty`, 'BEFORE-DROP')
    fireExit(`${panelId}-pty`, -1, 'connectionClosed')
    expect(RS.isEnded(panelId)).toBe(true)
    return { entry, fake }
  }

  it('T-U-23.2.10 a terminal ended by a dropped connection shows the same terminal again once the connection is back: cleared, the server\'s replay, then live', async () => {
    const { entry, fake } = await dropped('panel-rejoin')
    terminalAttach.mockImplementationOnce(async () => ({ ptyId: 'panel-rejoin-pty', replay: 'BEFORE-DROP\r\nWHILE-AWAY\r\n' }))
    // Still reconnecting: nothing is asked yet.
    storeChanged()
    expect(terminalAttach).not.toHaveBeenCalled()
    storeWorkspaces = [droppedWorkspace('connected')]
    storeChanged()
    await vi.waitFor(() => expect(RS.isEnded('panel-rejoin')).toBe(false))
    expect(terminalAttach).toHaveBeenCalledTimes(1)
    expect(fake.resets).toBe(1)
    // Only the server's text: the ended line went with the clear, nothing is doubled.
    expect(fake.writes).toStrictEqual(['BEFORE-DROP\r\nWHILE-AWAY\r\n'])
    expect(entry.alive).toBe(true)
    fireData('panel-rejoin-pty', 'LIVE')
    expect(fake.writes).toContain('LIVE')
    // Later store changes ask nothing more.
    storeChanged()
    expect(terminalAttach).toHaveBeenCalledTimes(1)
    LC.dispose('panel-rejoin')
  })

  it('T-U-23.2.10 the terminal is gone on the server, or the person already started a new session: it stays as it is', async () => {
    const gone = await dropped('panel-gone')
    storeWorkspaces = [droppedWorkspace('connected')]
    storeChanged()
    await vi.waitFor(() => expect(terminalAttach).toHaveBeenCalledTimes(1))
    await Promise.resolve()
    expect(RS.isEnded('panel-gone')).toBe(true)
    expect(gone.fake.resets).toBe(0)
    expect(gone.fake.writes).toContain('BEFORE-DROP')
    LC.dispose('panel-gone')

    terminalInstances.length = 0
    terminalAttach.mockClear()
    const restarted = await dropped('panel-restarted')
    terminalCreate.mockResolvedValueOnce('panel-restarted-new')
    expect(await LC.restartEnded('panel-restarted')).toBe(true)
    storeWorkspaces = [droppedWorkspace('connected')]
    storeChanged()
    await Promise.resolve()
    expect(terminalAttach).not.toHaveBeenCalled()
    expect(restarted.fake.resets).toBe(0)
    LC.dispose('panel-restarted')
  })
})

// A server quitting ends the shells a joined screen started there before the
// connection closes: they arrive as plain exits (code -1). Once the connection
// has dropped and is back, the panel follows the terminal the server runs for
// it then (a restart that restored its session).
describe('T-U-23.3.27 a joined terminal that exited follows the server\'s terminal for its panel after a rejoin', () => {
  const joinedWorkspace = (phase: string) => ({
    id: 'ws-j', name: 'Joined', panels: {},
    connection: { kind: 'server', runtimeId: 'srv_2', host: 'mini.local', user: 'alex', remotePath: '/fixture/local-account/p' },
    runtime: { phase },
  })

  async function exited(panelId: string, code: number) {
    storeWorkspaces = [joinedWorkspace('connected')]
    terminalCreate.mockResolvedValueOnce(`${panelId}-old`)
    const entry = await LC.getOrCreate(panelId, { workspaceId: 'ws-j', cwd: 'cooperate-runtime://srv_2/fixture/local-account/p' })
    const fake = terminalInstances[0] as FakeTerminalShape & { resets: number }
    fireData(`${panelId}-old`, 'BEFORE-QUIT')
    fireExit(`${panelId}-old`, code)
    expect(fake.writes.join('')).toContain(`[Process exited with code ${code}]`)
    return { entry, fake }
  }

  /** The connection drops (the server quit), then is back (it started again and the screen rejoined). */
  function dropAndRejoin(): void {
    storeWorkspaces = [joinedWorkspace('notRunning')]
    storeChanged()
    storeWorkspaces = [joinedWorkspace('connected')]
    storeChanged()
  }

  it('T-U-23.3.27 after the drop and rejoin the panel shows the server\'s restored terminal: cleared, its replay, then live output and input reach it, none the old one', async () => {
    const { entry, fake } = await exited('panel-follow', -1)
    terminalAttach.mockImplementationOnce(async () => ({ ptyId: 'pty-restored', replay: 'restored prompt % ' }))
    // Still connected (the quit's exits come before the close): nothing is asked.
    storeChanged()
    expect(terminalAttach).not.toHaveBeenCalled()
    dropAndRejoin()
    await vi.waitFor(() => expect(entry.alive).toBe(true))
    expect(terminalAttach).toHaveBeenCalledTimes(1)
    expect(terminalAttach).toHaveBeenCalledWith('ws-j', 'panel-follow')
    expect(fake.resets).toBe(1)
    // Only the server's text: the old exit line went with the clear.
    expect(fake.writes).toStrictEqual(['restored prompt % '])
    expect(RS.ptyIdForPanel('panel-follow')).toBe('pty-restored')
    expect(RS.isEnded('panel-follow')).toBe(false)
    expect(statusUnregisterTerminal).toHaveBeenCalledWith('panel-follow-old', 'ws-j')
    fireData('pty-restored', 'LIVE')
    fireData('panel-follow-old', 'STALE')
    expect(fake.writes).toStrictEqual(['restored prompt % ', 'LIVE'])
    terminalWrite.mockClear()
    fake.emitData('ls\r')
    await Promise.resolve()
    expect(terminalWrite).toHaveBeenCalledTimes(1)
    expect(terminalWrite).toHaveBeenCalledWith('pty-restored', 'ls\r', true)
    // Later drops ask nothing more of it.
    dropAndRejoin()
    expect(terminalAttach).toHaveBeenCalledTimes(1)
    LC.dispose('panel-follow')
  })

  it('T-U-23.3.27 the server runs nothing for the panel after the rejoin: a shell ended (-1) just before the drop shows the ended state with its New session, at the time it ended; typing reaches nothing', async () => {
    const endedAt = Date.UTC(2026, 11, 12, 21, 5)
    const now = vi.spyOn(Date, 'now').mockReturnValue(endedAt)
    const { entry, fake } = await exited('panel-not-restored', -1)
    // The connection closes two seconds later (the server's quit).
    now.mockReturnValue(endedAt + 2_000)
    dropAndRejoin()
    now.mockRestore()
    await vi.waitFor(() => expect(RS.isEnded('panel-not-restored')).toBe(true))
    expect(entry.ended?.at).toBe(endedAt)
    expect(entry.alive).toBe(false)
    expect(fake.resets).toBe(0)
    expect(fake.writes.join('')).toContain('BEFORE-QUIT')
    expect(fake.writes.join('')).toContain('Session ended')
    terminalWrite.mockClear()
    fake.emitData('ls\r')
    await Promise.resolve()
    expect(terminalWrite).not.toHaveBeenCalled()
    // Its New session starts a shell on the server, as for a dropped connection.
    terminalCreate.mockResolvedValueOnce('panel-not-restored-new')
    expect(await LC.restartEnded('panel-not-restored')).toBe(true)
    expect(RS.ptyIdForPanel('panel-not-restored')).toBe('panel-not-restored-new')
    LC.dispose('panel-not-restored')
  })

  it('T-U-23.3.27 a shell that exited on its own, with nothing on the server for the panel, keeps its exit line and is not ended', async () => {
    const { entry, fake } = await exited('panel-own-exit', 130)
    dropAndRejoin()
    await vi.waitFor(() => expect(terminalAttach).toHaveBeenCalledTimes(1))
    await Promise.resolve()
    expect(RS.isEnded('panel-own-exit')).toBe(false)
    expect(entry.alive).toBe(false)
    expect(fake.resets).toBe(0)
    expect(fake.writes.join('')).toContain('[Process exited with code 130]')
    LC.dispose('panel-own-exit')
  })

  it('T-U-23.3.27 a shell ended (-1) long before an unrelated drop, with nothing on the server for the panel, keeps its exit line and is not ended', async () => {
    const endedAt = Date.UTC(2026, 11, 12, 21, 5)
    const now = vi.spyOn(Date, 'now').mockReturnValue(endedAt)
    const { entry, fake } = await exited('panel-stopped-earlier', -1)
    now.mockReturnValue(endedAt + 60_000)
    dropAndRejoin()
    now.mockRestore()
    await vi.waitFor(() => expect(terminalAttach).toHaveBeenCalledTimes(1))
    await Promise.resolve()
    expect(RS.isEnded('panel-stopped-earlier')).toBe(false)
    expect(entry.alive).toBe(false)
    expect(fake.writes.join('')).toContain('[Process exited with code -1]')
    expect(fake.writes.join('')).not.toContain('Session ended')
    LC.dispose('panel-stopped-earlier')
  })

  it('T-U-23.3.27 asking fails (the connection went again): a shell that was ended shows the ended state, the xterm kept', async () => {
    const { entry, fake } = await exited('panel-ask-fails', -1)
    terminalAttach.mockImplementationOnce(async () => { throw new Error('gone') })
    dropAndRejoin()
    await vi.waitFor(() => expect(RS.isEnded('panel-ask-fails')).toBe(true))
    expect(entry.alive).toBe(false)
    expect(fake.resets).toBe(0)
    LC.dispose('panel-ask-fails')
  })

  it('T-U-23.3.27 a panel closed before the rejoin asks nothing', async () => {
    await exited('panel-closed-first', -1)
    LC.dispose('panel-closed-first')
    dropAndRejoin()
    await Promise.resolve()
    expect(terminalAttach).not.toHaveBeenCalled()
  })

  it('T-U-23.3.27 a terminal of a local workspace that exits asks nothing when the store changes', async () => {
    storeWorkspaces = [{ id: 'ws-local', name: 'Local', panels: {} }]
    terminalCreate.mockResolvedValueOnce('pty-local')
    await LC.getOrCreate('panel-local', { workspaceId: 'ws-local' })
    fireExit('pty-local', -1)
    storeChanged()
    await Promise.resolve()
    expect(terminalAttach).not.toHaveBeenCalled()
    LC.dispose('panel-local')
  })
})

// Always-On Server Fixes REQ-022 (two-Mac round, 2026-12-12). Test Plan §4.1:
// always-on-server-fixes
// A screen that rejoins (by itself, every 10 s) before the restarted server has restored its
// terminals finds none for a panel; when the server then places one there, the panel follows it.
describe('T-U-23.3.30 a joined panel showing no terminal follows one the server places there later', () => {
  const joinedWorkspace = (id: string, phase: string) => ({
    id, name: 'Joined', panels: {},
    connection: { kind: 'server', runtimeId: `srv_${id}`, host: 'mini.local', user: 'alex', remotePath: '/fixture/local-account/p' },
    runtime: { phase },
  })
  let placedListeners: Array<(workspaceId: string, panelId: string | null) => void>
  const firePlaced = (workspaceId: string, panelId: string | null) => { for (const cb of [...placedListeners]) cb(workspaceId, panelId) }

  beforeEach(() => {
    placedListeners = []
    ;(window.electronAPI as unknown as Record<string, unknown>).onTerminalPlaced = vi.fn((cb: (workspaceId: string, panelId: string | null) => void) => {
      placedListeners.push(cb)
      return () => {}
    })
  })

  /** A terminal of joined workspace `ws` that the server's quit ended (a dropped connection). */
  async function endedByQuit(panelId: string, ws = 'ws-j') {
    storeWorkspaces = [joinedWorkspace(ws, 'connected')]
    terminalCreate.mockResolvedValueOnce(`${panelId}-old`)
    const entry = await LC.getOrCreate(panelId, { workspaceId: ws, cwd: `cooperate-runtime://srv_${ws}/fixture/local-account/p` })
    const fake = terminalInstances[terminalInstances.length - 1] as FakeTerminalShape & { resets: number }
    fireData(`${panelId}-old`, 'BEFORE-QUIT')
    storeWorkspaces = [joinedWorkspace(ws, 'notRunning')]
    fireExit(`${panelId}-old`, -1, 'connectionClosed')
    return { entry, fake }
  }

  it('T-U-23.3.30 the server quit: the dropped-connection state, not an exit line; rejoined too early, none there, it stays ended; the server then starts one for the panel and the panel shows it, cleared, replay then live', async () => {
    const { entry, fake } = await endedByQuit('panel-early')
    expect(RS.isEnded('panel-early')).toBe(true)
    expect(fake.writes.join('')).toContain('Session ended')
    expect(fake.writes.join('')).not.toContain('[Process exited')
    // Rejoined before the server restored it: nothing there yet.
    storeWorkspaces = [joinedWorkspace('ws-j', 'connected')]
    storeChanged()
    await vi.waitFor(() => expect(terminalAttach).toHaveBeenCalledTimes(1))
    await Promise.resolve()
    expect(RS.isEnded('panel-early')).toBe(true)
    // The server's window restores its session: a terminal placed in this panel.
    terminalAttach.mockImplementationOnce(async () => ({ ptyId: 'pty-restored', replay: 'restored prompt % ' }))
    firePlaced('ws-j', 'panel-early')
    await vi.waitFor(() => expect(entry.alive).toBe(true))
    expect(terminalAttach).toHaveBeenLastCalledWith('ws-j', 'panel-early')
    expect(RS.isEnded('panel-early')).toBe(false)
    expect(fake.resets).toBe(1)
    expect(fake.writes).toStrictEqual(['restored prompt % '])
    expect(RS.ptyIdForPanel('panel-early')).toBe('pty-restored')
    fireData('pty-restored', 'LIVE')
    expect(fake.writes).toStrictEqual(['restored prompt % ', 'LIVE'])
    terminalWrite.mockClear()
    fake.emitData('ls\r')
    await Promise.resolve()
    expect(terminalWrite).toHaveBeenCalledWith('pty-restored', 'ls\r', true)
    // Showing a terminal now, a later placement elsewhere asks nothing more of it.
    firePlaced('ws-j', null)
    expect(terminalAttach).toHaveBeenCalledTimes(2)
    LC.dispose('panel-early')
  })

  it('T-U-23.3.30 the notices starting (no panel named) has each panel of that workspace showing none ask once; a live one, another workspace\'s, and one starting a New session ask nothing', async () => {
    const quiet = await endedByQuit('panel-a')
    await endedByQuit('panel-b')
    storeWorkspaces = [joinedWorkspace('ws-j', 'connected'), joinedWorkspace('ws-other', 'connected')]
    storeChanged()
    await vi.waitFor(() => expect(terminalAttach).toHaveBeenCalledTimes(2))
    await Promise.resolve()
    terminalAttach.mockClear()
    terminalCreate.mockResolvedValueOnce('pty-live')
    await LC.getOrCreate('panel-live', { workspaceId: 'ws-j' })
    // A New session starting in panel-b: left alone while it starts.
    let started!: (id: string) => void
    terminalCreate.mockImplementationOnce(() => new Promise<string>(resolve => { started = resolve }))
    const restarting = LC.restartEnded('panel-b')
    // panel-a, panel-b, panel-live, then the New session's.
    await vi.waitFor(() => expect(terminalCreate).toHaveBeenCalledTimes(4))
    firePlaced('ws-other', null)
    expect(terminalAttach).not.toHaveBeenCalled()
    firePlaced('ws-j', null)
    expect(terminalAttach.mock.calls).toStrictEqual([['ws-j', 'panel-a']])
    await Promise.resolve()
    expect(RS.isEnded('panel-a')).toBe(true)
    expect(quiet.entry.alive).toBe(false)
    started('pty-new-session')
    expect(await restarting).toBe(true)
    for (const id of ['panel-a', 'panel-b', 'panel-live']) LC.dispose(id)
  })

  it('T-U-23.3.30 while the workspace isn\'t connected, a placement asks nothing', async () => {
    await endedByQuit('panel-down')
    firePlaced('ws-j', 'panel-down')
    expect(terminalAttach).not.toHaveBeenCalled()
    LC.dispose('panel-down')
  })
})
