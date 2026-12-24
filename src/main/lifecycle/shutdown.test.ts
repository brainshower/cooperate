import { describe, it, expect, vi, beforeEach, test } from 'vitest'

// runHardExit takes its collaborators as arguments, but shutdown.ts imports the
// whole main process graph (electron + native-backed siblings) at module load.
// Stub every top-level import so the module evaluates in a plain node test env;
// none of these are exercised by the function under test.
//
// The quit confirmation itself lives in ./quitConfirm — see quitConfirm.test.ts
// for decideQuitPrompt and the guard's Cancel/Quit behavior.
const prepareOverview = vi.hoisted(() => vi.fn(async () => 'complete'))
vi.mock('../agents/agentOverviewRuntime', () => ({ prepareOverviewForQuit: prepareOverview }))
const updatePending = vi.hoisted(() => ({ value: false }))
const historyFlush = vi.hoisted(() => vi.fn())
const lifecycleHandlers = vi.hoisted(() => new Map<string, (...args: any[]) => void>())
const quitState = vi.hoisted(() => ({ committed: true, gate: 'proceed', mainWindow: null as null | { id: number; isDestroyed: () => boolean } }))
const quitCall = vi.hoisted(() => vi.fn())
const cleanupSessions = vi.hoisted(() => vi.fn(async () => 'complete'))
const markVoice = vi.hoisted(() => vi.fn())
const warn = vi.hoisted(() => vi.fn())
const runtimeDispose = vi.hoisted(() => vi.fn(async () => {}))
const ipcListeners = vi.hoisted(() => new Map<string, (id?: number) => void>())
const sentSaves = vi.hoisted(() => new Map<number, number>())
const otherWindows = vi.hoisted(() => [] as Array<{ id: number; isDestroyed: () => boolean }>)
const resetQuit = vi.hoisted(() => vi.fn())
const blocker = vi.hoisted(() => {
  const started = new Set<number>()
  return { started, start: vi.fn(() => { started.add(1); return 1 }), stop: vi.fn((id: number) => { started.delete(id) }), isStarted: (id: number) => started.has(id) }
})
vi.mock('./quitConfirm', () => ({ isQuitCommitted: () => quitState.committed, guardQuit: () => quitState.gate, markQuitCommitted: () => { quitState.committed = true }, resetQuitAttempt: resetQuit }))
vi.mock('../agents/agentHistoryRuntime', () => ({ flushAgentHistory: historyFlush }))
vi.mock('electron', () => {
  const e = {
    app: { on: (name: string, fn: (...args: any[]) => void) => lifecycleHandlers.set(name, fn), quit: quitCall },
    BrowserWindow: {},
    ipcMain: {
      on: (name: string, fn: (event: { id: number }, request: number | undefined) => void) => {
        ipcListeners.set(name, (id = 1) => fn({ id }, sentSaves.get(id)))
      },
      removeListener: (name: string) => ipcListeners.delete(name),
    },
    dialog: {},
    powerSaveBlocker: blocker,
  }
  return { ...e, default: e }
})
vi.mock('../logger', () => ({ default: { info: () => {}, warn, error: () => {} } }))
vi.mock('../windows/windowFactory', () => ({ createWindow: () => {} }))
vi.mock('./openPath', () => ({ setMainWindowReady: () => {}, flushPendingOpenPaths: () => {} }))
vi.mock('../windowRegistry', () => ({
  getActiveMainWindow: () => quitState.mainWindow,
  sendToWindow: (id: number, _channel: string, requestId: number) => sentSaves.set(id, requestId),
  windowFromEvent: (event: { id: number }) => event,
  getWindowType: () => 'main',
  getWindow: () => ({ webContents: { isLoadingMainFrame: () => false } }),
  listDockWindowIds: () => [],
  listWindows: () => quitState.mainWindow ? [quitState.mainWindow, ...otherWindows] : [],
}))
vi.mock('../windowPanels', () => ({ getWindowPanels: () => [] }))
vi.mock('../dockWindowFlush', () => ({ flushDockWindowsBeforeQuit: () => Promise.resolve() }))
vi.mock('../ipc/terminal', () => ({ flushAllLoggers: () => {}, killAllTerminals: () => {} }))
vi.mock('../ipc/shell', () => ({ getRunningTerminals: () => [] }))
vi.mock('../settingsFile', () => ({ getSetting: () => false, flushPendingWritesSync: () => {} }))
vi.mock('../projectWorkspaceStore', () => ({ saveProjectStateSync: () => {} }))
vi.mock('../workspaceStateStore', () => ({ flushWorkspaceStateSync: () => {} }))
vi.mock('../browserStateStore', () => ({ flushBrowserStateSync: () => {} }))
const jarFlush = vi.hoisted(() => vi.fn(async (_timeoutMs: number) => {}))
vi.mock('../browserSessionFlush', () => ({ flushBrowserSessions: jarFlush }))
vi.mock('../uiStateStore', () => ({ flushUIStateSync: () => {} }))
vi.mock('../projectLock', () => ({ releaseAllProjectLocks: () => {} }))
vi.mock('../runtime/runtimeManager', () => ({ runtimes: { disposeAll: runtimeDispose } }))
vi.mock('../../agent/main/codingManager', () => ({ codingManager: { disposeAllForQuit: cleanupSessions, markVoiceInterruptedAtQuit: markVoice } }))
vi.mock('../extensions/ExtensionServerManager', () => ({
  extensionServerManager: { disposeAll: () => Promise.resolve() },
}))
vi.mock('../extensions/storage', () => ({ flushAllPendingWritesSync: () => {} }))
vi.mock('../auto-updater', () => ({ isUpdatePendingInstall: () => updatePending.value }))
vi.mock('../actorStore', () => ({ actorStore: { flushSync: () => {} } }))
vi.mock('../extensions/workspaceHostApi', () => ({ workspaceCateApi: { disposeAll: () => {} } }))
vi.mock('../maps/mapService', () => ({ closeAllWorkspaceMaps: () => Promise.resolve() }))
const sourceWrites = vi.hoisted(() => ({ finish: vi.fn(async () => {}), underWay: 0 }))
vi.mock('../sources/writesAtQuit', () => ({ finishSourceWritesForQuit: sourceWrites.finish, sourceWritesUnderWay: () => sourceWrites.underWay }))

const gates = vi.hoisted(() => ({ chat: true }))
vi.mock('../../agent/main/attachedChats', () => ({
  closeAttachedChatsAtQuit: () => Promise.resolve(),
  guardAttachedChatShutdown: (_m: unknown, event: { preventDefault(): void }) => { if (!gates.chat) event.preventDefault(); return gates.chat },
}))

const { runHardExit, registerLifecycleHandlers } = await import('./shutdown')
const serveState = await import('../serve/serveState')
const unsentChanges = await import('../artifacts/artifactUnsentChanges')

describe('coding session quit cleanup', () => {
  beforeEach(() => {
    quitState.committed = false
    prepareOverview.mockReset().mockResolvedValue('complete')
    quitState.gate = 'proceed'
    quitState.mainWindow = { id: 1, isDestroyed: () => false }
    quitCall.mockClear()
    cleanupSessions.mockReset().mockResolvedValue('complete')
    markVoice.mockReset()
    warn.mockClear()
    runtimeDispose.mockClear()
    ipcListeners.clear()
    sentSaves.clear()
    otherWindows.length = 0
    jarFlush.mockReset().mockResolvedValue(undefined)
    sourceWrites.finish.mockReset().mockResolvedValue(undefined)
    sourceWrites.underWay = 0
  })

  // Matt: "wait, then quit". A source write under way finishes before anything is torn down.
  for (const withWindow of [true, false]) it(`waits for the source writes under way before anything is torn down${withWindow ? '' : ', with no main window too'}`, async () => {
    if (!withWindow) quitState.mainWindow = null
    let written!: () => void
    sourceWrites.finish.mockReturnValue(new Promise<void>(resolve => { written = resolve }))
    sourceWrites.underWay = 1
    registerLifecycleHandlers()
    lifecycleHandlers.get('before-quit')!({ preventDefault: vi.fn() })
    // No new write starts from the moment the quit is past its confirmations.
    expect(sourceWrites.finish).toHaveBeenCalledOnce()
    if (withWindow) {
      await vi.waitFor(() => expect(ipcListeners.has('session:flushSaveDone')).toBe(true))
      ipcListeners.get('session:flushSaveDone')!()
    }
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(prepareOverview).not.toHaveBeenCalled()
    expect(cleanupSessions).not.toHaveBeenCalled()
    expect(quitCall).not.toHaveBeenCalled()
    written()
    await vi.waitFor(() => expect(quitCall).toHaveBeenCalledOnce())
    expect(sourceWrites.finish.mock.invocationCallOrder[0]).toBeLessThan(prepareOverview.mock.invocationCallOrder[0])
    expect(cleanupSessions).toHaveBeenCalledOnce()
  })

  it('a quit that is cancelled at its confirmation leaves source writes free to start', () => {
    quitState.gate = 'deferred'
    registerLifecycleHandlers()
    lifecycleHandlers.get('before-quit')!({ preventDefault: vi.fn() })
    expect(sourceWrites.finish).not.toHaveBeenCalled()
  })

  it('drains overview history before session disposal and quit', async () => {
    let drained!: (result: string) => void
    prepareOverview.mockReturnValue(new Promise(resolve => { drained = resolve }))
    registerLifecycleHandlers()
    lifecycleHandlers.get('before-quit')!({ preventDefault: vi.fn() })
    await vi.waitFor(() => expect(ipcListeners.has('session:flushSaveDone')).toBe(true))
    ipcListeners.get('session:flushSaveDone')!()
    // Once the source writes under way have finished (none here).
    await vi.waitFor(() => expect(prepareOverview).toHaveBeenCalledExactlyOnceWith(800))
    expect(cleanupSessions).not.toHaveBeenCalled()
    expect(runtimeDispose).not.toHaveBeenCalled()
    expect(quitCall).not.toHaveBeenCalled()
    drained('complete')
    await vi.waitFor(() => expect(quitCall).toHaveBeenCalledOnce())
    expect(cleanupSessions).toHaveBeenCalledOnce()
  })

  it('continues through update-install quit after the overview drain times out', async () => {
    updatePending.value = true
    prepareOverview.mockResolvedValue('timeout')
    try {
      registerLifecycleHandlers()
      lifecycleHandlers.get('before-quit')!({ preventDefault: vi.fn() })
      await vi.waitFor(() => expect(ipcListeners.has('session:flushSaveDone')).toBe(true))
      ipcListeners.get('session:flushSaveDone')!()
      await vi.waitFor(() => expect(quitCall).toHaveBeenCalledOnce())
      expect(prepareOverview).toHaveBeenCalledOnce()
      expect(cleanupSessions).toHaveBeenCalledOnce()
      const preventDefault = vi.fn()
      lifecycleHandlers.get('will-quit')!({ preventDefault })
      expect(preventDefault).not.toHaveBeenCalled()
      expect(runtimeDispose).toHaveBeenCalledOnce()
      expect(prepareOverview.mock.invocationCallOrder[0]).toBeLessThan(cleanupSessions.mock.invocationCallOrder[0])
      expect(cleanupSessions.mock.invocationCallOrder[0]).toBeLessThan(runtimeDispose.mock.invocationCallOrder[0])
    } finally { updatePending.value = false }
  })

  it('waits for session cleanup after save acknowledgment before quitting', async () => {
    let finish!: (result: 'complete') => void
    cleanupSessions.mockReturnValue(new Promise(resolve => { finish = resolve }))
    registerLifecycleHandlers()
    lifecycleHandlers.get('before-quit')!({ preventDefault: vi.fn() })
    await vi.waitFor(() => expect(ipcListeners.has('session:flushSaveDone')).toBe(true))
    ipcListeners.get('session:flushSaveDone')!()
    await vi.waitFor(() => expect(cleanupSessions).toHaveBeenCalledOnce())
    expect(quitCall).not.toHaveBeenCalled()
    lifecycleHandlers.get('before-quit')!({ preventDefault: vi.fn() })
    expect(cleanupSessions).toHaveBeenCalledOnce()
    finish('complete')
    await vi.waitFor(() => expect(quitCall).toHaveBeenCalledOnce())
    expect(runtimeDispose).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
  })

  it('waits for the session save of every main window', async () => {
    otherWindows.push({ id: 2, isDestroyed: () => false })
    registerLifecycleHandlers()
    lifecycleHandlers.get('before-quit')!({ preventDefault: vi.fn() })
    await vi.waitFor(() => expect([...sentSaves.keys()]).toStrictEqual([1, 2]))
    ipcListeners.get('session:flushSaveDone')!()
    expect(cleanupSessions).not.toHaveBeenCalled()
    ipcListeners.get('session:flushSaveDone')!(2)
    await vi.waitFor(() => expect(quitCall).toHaveBeenCalledOnce())
  })

  it('writes both browser jars to disk before quitting, bounded by the cleanup timeout', async () => {
    let written!: () => void
    jarFlush.mockReturnValue(new Promise<void>(resolve => { written = resolve }))
    registerLifecycleHandlers()
    lifecycleHandlers.get('before-quit')!({ preventDefault: vi.fn() })
    await vi.waitFor(() => expect(ipcListeners.has('session:flushSaveDone')).toBe(true))
    ipcListeners.get('session:flushSaveDone')!()
    await vi.waitFor(() => expect(jarFlush).toHaveBeenCalledExactlyOnceWith(800))
    await vi.waitFor(() => expect(cleanupSessions).toHaveBeenCalledOnce())
    expect(quitCall).not.toHaveBeenCalled()
    written()
    await vi.waitFor(() => expect(quitCall).toHaveBeenCalledOnce())
  })

  it('logs one timeout warning and still quits', async () => {
    cleanupSessions.mockResolvedValue('timeout')
    registerLifecycleHandlers()
    lifecycleHandlers.get('before-quit')!({ preventDefault: vi.fn() })
    await vi.waitFor(() => expect(ipcListeners.size).toBeGreaterThan(0))
    ipcListeners.values().next().value!()
    await vi.waitFor(() => expect(quitCall).toHaveBeenCalledOnce())
    expect(warn).toHaveBeenCalledOnce()
    expect(String(warn.mock.calls[0][0])).toContain('cleanup timed out')
  })

  it('runs cleanup when there is no main window', async () => {
    quitState.mainWindow = null
    registerLifecycleHandlers()
    lifecycleHandlers.get('before-quit')!({ preventDefault: vi.fn() })
    await vi.waitFor(() => expect(quitCall).toHaveBeenCalledOnce())
    expect(cleanupSessions).toHaveBeenCalledOnce()
    expect(prepareOverview).toHaveBeenCalledExactlyOnceWith(800)
  })

  it('does not dispose sessions when the quit gate is cancelled', () => {
    quitState.gate = 'deferred'
    registerLifecycleHandlers()
    lifecycleHandlers.get('before-quit')!({ preventDefault: vi.fn() })
    expect(cleanupSessions).not.toHaveBeenCalled()
    expect(prepareOverview).not.toHaveBeenCalled()
    expect(markVoice).not.toHaveBeenCalled()
    expect(quitCall).not.toHaveBeenCalled()
  })

  it('records working voice conversations before any session is disposed (Voice REQ-031 c2)', async () => {
    const order: string[] = []
    markVoice.mockImplementation(() => { order.push('mark') })
    cleanupSessions.mockImplementation(async () => { order.push('dispose'); return 'complete' })
    registerLifecycleHandlers()
    lifecycleHandlers.get('before-quit')!({ preventDefault: vi.fn() })
    await vi.waitFor(() => expect(ipcListeners.has('session:flushSaveDone')).toBe(true))
    ipcListeners.get('session:flushSaveDone')!()
    await vi.waitFor(() => expect(quitCall).toHaveBeenCalledOnce())
    expect(order).toStrictEqual(['mark', 'dispose'])
  })

  it('T-U-097 waits for the voice quit marker\'s queued write before quitting', async () => {
    let written!: () => void
    markVoice.mockReturnValue(new Promise<void>(resolve => { written = resolve }))
    registerLifecycleHandlers()
    lifecycleHandlers.get('before-quit')!({ preventDefault: vi.fn() })
    await vi.waitFor(() => expect(ipcListeners.has('session:flushSaveDone')).toBe(true))
    ipcListeners.get('session:flushSaveDone')!()
    await new Promise(resolve => setTimeout(resolve, 20))
    await vi.waitFor(() => expect(cleanupSessions).toHaveBeenCalledOnce())
    expect(quitCall).not.toHaveBeenCalled()
    written()
    await vi.waitFor(() => expect(quitCall).toHaveBeenCalledOnce())
  })

  // A chats write queue that never drains must not hang quit; the
  // marker wait is bounded by the same 800 ms as session disposal.
  it('T-U-097 still quits by 800 ms when the voice quit marker\'s write never settles', async () => {
    vi.useFakeTimers()
    try {
      markVoice.mockReturnValue(new Promise<void>(() => {}))
      registerLifecycleHandlers()
      lifecycleHandlers.get('before-quit')!({ preventDefault: vi.fn() })
      await vi.advanceTimersByTimeAsync(0)
      expect(ipcListeners.has('session:flushSaveDone')).toBe(true)
      ipcListeners.get('session:flushSaveDone')!()
      await vi.advanceTimersByTimeAsync(0)
      expect(markVoice).toHaveBeenCalledOnce()
      expect(cleanupSessions).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(799)
      expect(quitCall).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(quitCall).toHaveBeenCalledOnce()
      expect(quitState.committed).toBe(true)
    } finally { vi.useRealTimers() }
  })
})

describe('runHardExit', () => {
  it('prevents natural teardown, awaits dispose, then exits — in that order', async () => {
    const order: string[] = []
    const preventDefault = vi.fn(() => order.push('preventDefault'))
    const disposeAll = vi.fn(
      () =>
        new Promise<void>((resolve) =>
          setTimeout(() => {
            order.push('disposed')
            resolve()
          }, 5),
        ),
    )
    const exit = vi.fn(() => order.push('exit'))

    await runHardExit({ preventDefault }, { disposeAll, exit, timeoutMs: 1000 })

    expect(preventDefault).toHaveBeenCalledOnce()
    expect(disposeAll).toHaveBeenCalledOnce()
    expect(exit).toHaveBeenCalledWith(0)
    // preventDefault must run before dispose is even started, and exit only after
    // dispose settles.
    expect(order).toStrictEqual(['preventDefault', 'disposed', 'exit'])
  })

  it('still exits when dispose exceeds the timeout (never hangs quit)', async () => {
    const preventDefault = vi.fn()
    // A dispose that never settles — the timeout must win and exit anyway.
    const disposeAll = vi.fn(() => new Promise<void>(() => {}))
    const exit = vi.fn()

    await runHardExit({ preventDefault }, { disposeAll, exit, timeoutMs: 1 })

    expect(preventDefault).toHaveBeenCalledOnce()
    expect(exit).toHaveBeenCalledWith(0)
  })

  it('exits even if dispose rejects', async () => {
    const preventDefault = vi.fn()
    const disposeAll = vi.fn(() => Promise.reject(new Error('boom')))
    const exit = vi.fn()

    await runHardExit({ preventDefault }, { disposeAll, exit, timeoutMs: 1000 })

    expect(exit).toHaveBeenCalledWith(0)
  })
})

test('T-U-043 committed before-quit flushes pending agent history before exit', () => {
  registerLifecycleHandlers()
  lifecycleHandlers.get('before-quit')!({ preventDefault: vi.fn() })
  expect(historyFlush).toHaveBeenCalledOnce()
})
test('T-U-043 will-quit flushes pending agent history before the hard exit', async () => {
  const reallyExit = vi.spyOn(process as unknown as { reallyExit(code: number): void }, 'reallyExit').mockImplementation(() => {})
  try {
    historyFlush.mockClear()
    registerLifecycleHandlers()
    lifecycleHandlers.get('will-quit')!({ preventDefault: vi.fn() })
    // Await the pending hard exit before any assertion: a failed assertion
    // first would restore the real reallyExit while runHardExit is still
    // pending and kill the vitest worker instead of reporting the failure.
    await vi.waitFor(() => expect(reallyExit).toHaveBeenCalledWith(0))
    expect(historyFlush).toHaveBeenCalledOnce()
    expect(historyFlush.mock.invocationCallOrder[0]).toBeLessThan(reallyExit.mock.invocationCallOrder[0])
  } finally { reallyExit.mockRestore() }
})

// Artifacts REQ-030.4 (T-U-061, the quit half): viewers holding unsent changes are
// settled before anything is saved or torn down, and a Cancel keeps the app running.
describe('unsent artifact changes at quit', () => {
  const ask = vi.fn()
  beforeEach(async () => {
    const unsent = await import('../artifacts/artifactUnsentChanges')
    unsent.resetUnsentChanges()
    unsent.setUnsentQuitWindows({ isAlive: () => true, ask, settle: async () => null })
    ask.mockClear(); quitCall.mockClear(); resetQuit.mockClear(); ipcListeners.clear()
    quitState.committed = false; quitState.gate = 'proceed'; quitState.mainWindow = { id: 1, isDestroyed: () => false }
  })

  it('T-U-061 a window with unsent changes is asked before the session is saved; Send or Discard there lets the quit run again', async () => {
    const unsent = await import('../artifacts/artifactUnsentChanges')
    unsent.noteUnsentChanges(1, ['Launch checklist'])
    registerLifecycleHandlers()
    const preventDefault = vi.fn()
    lifecycleHandlers.get('before-quit')!({ preventDefault })
    expect(preventDefault).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(ask).toHaveBeenCalledExactlyOnceWith(1, []))
    expect(ipcListeners.has('session:flushSaveDone')).toBe(false)
    expect(quitCall).not.toHaveBeenCalled()
    unsent.noteUnsentQuitAnswer(1, true)
    await vi.waitFor(() => expect(quitCall).toHaveBeenCalledOnce())
    expect(resetQuit).not.toHaveBeenCalled()
    // The quit that follows finds nothing unsent and goes on to save the session.
    lifecycleHandlers.get('before-quit')!({ preventDefault: vi.fn() })
    await vi.waitFor(() => expect(ipcListeners.has('session:flushSaveDone')).toBe(true))
    expect(ask).toHaveBeenCalledOnce()
  })

  it('T-U-061 Cancel keeps the app running and forgets the quit attempt', async () => {
    const unsent = await import('../artifacts/artifactUnsentChanges')
    unsent.noteUnsentChanges(1, ['Launch checklist'])
    registerLifecycleHandlers()
    lifecycleHandlers.get('before-quit')!({ preventDefault: vi.fn() })
    await vi.waitFor(() => expect(ask).toHaveBeenCalledOnce())
    unsent.noteUnsentQuitAnswer(1, false)
    await vi.waitFor(() => expect(resetQuit).toHaveBeenCalledOnce())
    expect(quitCall).not.toHaveBeenCalled()
    expect(ipcListeners.has('session:flushSaveDone')).toBe(false)
  })

  it('T-U-061 with nothing unsent the quit is not held', async () => {
    registerLifecycleHandlers()
    lifecycleHandlers.get('before-quit')!({ preventDefault: vi.fn() })
    await vi.waitFor(() => expect(ipcListeners.has('session:flushSaveDone')).toBe(true))
    expect(ask).not.toHaveBeenCalled()
  })

  it('T-U-061 the terminal and warn-before-quit confirmation comes first', async () => {
    const unsent = await import('../artifacts/artifactUnsentChanges')
    unsent.noteUnsentChanges(1, ['Launch checklist'])
    quitState.gate = 'deferred'
    registerLifecycleHandlers()
    lifecycleHandlers.get('before-quit')!({ preventDefault: vi.fn() })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(ask).not.toHaveBeenCalled()
  })
})

// Always-On Server REQ-009 AC5 (T-U-23.2.11, the wiring): window-all-closed quits as
// today unless the app serves a joined screen or is in keep-running mode.
describe('closing every window', () => {
  it('quits when the app neither serves nor keeps running, and keeps it otherwise', async () => {
    const serveState = await import('../serve/serveState')
const unsentChanges = await import('../artifacts/artifactUnsentChanges')
    serveState.resetServeStateForTests()
    registerLifecycleHandlers()
    quitCall.mockClear()
    lifecycleHandlers.get('window-all-closed')!()
    expect(quitCall).toHaveBeenCalledOnce()
    quitCall.mockClear()
    serveState.setServedScreenCount(1)
    lifecycleHandlers.get('window-all-closed')!()
    serveState.setServedScreenCount(0)
    serveState.enterKeepRunningMode()
    lifecycleHandlers.get('window-all-closed')!()
    expect(quitCall).not.toHaveBeenCalled()
    serveState.resetServeStateForTests()
  })
})

// Always-On Server REQ-010 AC2 (T-U-23.2.12, the wiring): the default quit releases
// the hold on the machine before anything else in will-quit.
test('T-U-23.2.12 will-quit releases the keep-awake hold at once', async () => {
  const reallyExit = vi.spyOn(process as unknown as { reallyExit(code: number): void }, 'reallyExit').mockImplementation(() => {})
  try {
    const { appKeepAwake } = await import('../serve/keepAwake')
    appKeepAwake().hold()
    expect(appKeepAwake().holding()).toBe(true)
    registerLifecycleHandlers()
    lifecycleHandlers.get('will-quit')!({ preventDefault: vi.fn() })
    expect(appKeepAwake().holding()).toBe(false)
    expect(blocker.stop).toHaveBeenCalledWith(1)
    // The hard exit may already have run in an earlier test (it runs once per
    // module); when it runs here it ends within its 800 ms bound, and must reach
    // the stubbed exit before the real one is restored.
    await new Promise(resolve => setTimeout(resolve, 1000))
  } finally { reallyExit.mockRestore() }
})

// T-I-23.2.31 — an update a joining computer asked for, stopped by this app's own
// quit gate (Always-On Server REQ-005 AC7): the gate holds, and which one is kept
// for the joining computer's next ask. Any other quit stopped by a gate records nothing.
describe('T-I-23.2.31 an update\'s restart stopped by a quit gate', () => {
  beforeEach(() => {
    serveState.resetServeStateForTests()
    gates.chat = true
    unsentChanges.resetUnsentChanges()
    unsentChanges.setUnsentQuitWindows({ isAlive: () => true, ask: () => {}, settle: async () => null })
    quitState.committed = false
    quitState.gate = 'proceed'
    quitCall.mockClear()
    cleanupSessions.mockClear()
  })

  it('a chat open in a window, mid-answer: the quit stops and the chat gate is recorded', () => {
    serveState.selfUpdateStarting()
    gates.chat = false
    registerLifecycleHandlers()
    lifecycleHandlers.get('before-quit')!({ preventDefault: vi.fn() })
    expect(serveState.lastUpdateBlocked()).toBe('chat')
    expect(cleanupSessions).not.toHaveBeenCalled()
    expect(quitCall).not.toHaveBeenCalled()
  })

  it('an extension viewer with unsent changes: the quit waits on it and the extension gate is recorded', () => {
    serveState.selfUpdateStarting()
    unsentChanges.noteUnsentChanges(1, ['Launch checklist'])
    registerLifecycleHandlers()
    lifecycleHandlers.get('before-quit')!({ preventDefault: vi.fn() })
    expect(serveState.lastUpdateBlocked()).toBe('extension')
    expect(cleanupSessions).not.toHaveBeenCalled()
    unsentChanges.resetUnsentChanges()
  })

  it('a quit the person started, stopped the same way, records nothing; a new update clears the last gate', () => {
    gates.chat = false
    registerLifecycleHandlers()
    lifecycleHandlers.get('before-quit')!({ preventDefault: vi.fn() })
    expect(serveState.lastUpdateBlocked()).toBeNull()
    serveState.selfUpdateStarting()
    lifecycleHandlers.get('before-quit')!({ preventDefault: vi.fn() })
    expect(serveState.lastUpdateBlocked()).toBe('chat')
    serveState.selfUpdateStarting()
    expect(serveState.lastUpdateBlocked()).toBeNull()
  })
})
