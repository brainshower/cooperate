import { stopOptimizationCapture } from '../journal/captureRuntime'
import { externalToolHost } from '../externalTools/toolHost'
import { prepareOverviewForQuit } from '../agents/agentOverviewRuntime'
import { flushAgentHistory } from '../agents/agentHistoryRuntime'
import { closeAllWorkspaceMaps } from '../maps/mapService'
import { app } from 'electron'
import log from '../logger'
import { openMainWindow } from './mainWindowOpen'
import { registerSecondInstance } from './singleInstance'
import { startedWindowless } from '../serve/startServer'
import { decideAllWindowsClosed, endKeepRunningClose, keepRunningOffered, quitKeepRunning } from './keepRunning'
import { servingAllowed } from '../serve/serveSwitch'
import { keepAppWithoutWindows, selfUpdateBlocked } from '../serve/serveState'
import { releaseAppKeepAwake } from '../serve/keepAwake'
import { getActiveMainWindow, getWindowType, listDockWindowIds, listWindows } from '../windowRegistry'
import { flushWindowSessions } from './flushWindowSessions'
import { sessionEnding } from './sessionEnding'
import { takeClosedAtChooser } from './launchChooser'
import { flushAllLoggers, killAllTerminals } from '../ipc/terminal'
import { guardQuit, isQuitCommitted, markQuitCommitted, resetQuitAttempt } from './quitConfirm'
import { settleUnsentChangesBeforeQuit, windowsWithUnsentChanges } from '../artifacts/artifactUnsentChanges'
import { saveProjectStateSync } from '../projectWorkspaceStore'
import { flushPendingWritesSync as flushSettingsPendingWritesSync } from '../settingsFile'
import { flushWorkspaceStateSync } from '../workspaceStateStore'
import { flushServerWorkspaces } from '../serve/serverWorkspacesWiring'
import { flushWorkspaceHistory } from '../workspaceHistoryWiring'
import { flushWorkspaceChooser } from '../workspaceChooserIpc'
import { flushBrowserStateSync } from '../browserStateStore'
import { flushBrowserSessions } from '../browserSessionFlush'
import { flushUIStateSync } from '../uiStateStore'
import { releaseAllProjectLocks } from '../projectLock'
import { runtimes } from '../runtime/runtimeManager'
import { extensionServerManager } from '../extensions/ExtensionServerManager'
import { workspaceCateApi } from '../extensions/workspaceHostApi'
import { discardUnfinishedSourceCopies } from '../sources/safeWrite'
import { finishSourceWritesForQuit, sourceWritesUnderWay } from '../sources/writesAtQuit'
import { flushAllPendingWritesSync as flushExtensionStoragesSync } from '../extensions/storage'
import { isUpdatePendingInstall } from '../auto-updater'
import { actorStore } from '../actorStore'
import { codingManager } from '../../agent/main/codingManager'
import { closeAttachedChatsAtQuit, guardAttachedChatShutdown } from '../../agent/main/attachedChats'


// ---------------------------------------------------------------------------
// Quit coordination — the renderer needs live PTYs to capture terminal CWD
// and scrollback, so we defer PTY teardown until the renderer confirms the
// session save is complete. Flow:
//   1. before-quit: confirm with the user (quitConfirm), flush loggers, send
//      SESSION_FLUSH_SAVE to the renderer, defer quit
//   2. renderer saves session (async — needs live PTYs for CWD/scrollback)
//   3. renderer sends SESSION_FLUSH_SAVE_DONE
//   4. main process marks the quit committed and re-triggers app.quit()
//   5. before-quit fires again (isQuitCommitted() — falls through)
//   6. will-quit: sync fallback save, kill PTYs, _exit(0)
//
// EVERY quit route lands here with its windows still alive: Cmd+Q and menu-Quit
// arrive directly, and closing the last main window is turned into an app.quit()
// by windowFactory's 'close' gate rather than destroying itself first. That
// ordering is what gives step 1 a window to attach the prompt to and step 2 a
// live renderer to save from.
// ---------------------------------------------------------------------------

// Bound the await of extension-server / runtime teardown on will-quit before the
// hard reallyExit(). Long enough for a clean local SIGTERM, short enough that an
// unresponsive remote socket can't stall quit (the daemon reaps orphans anyway).
const EXIT_DISPOSE_TIMEOUT_MS = 800
const SESSION_DISPOSE_TIMEOUT_MS = 800
const OVERVIEW_DISPOSE_TIMEOUT_MS = 800

// Re-entrancy guard for the hard-exit path: once we've prevented Electron's
// natural teardown and kicked off the bounded dispose, a second will-quit fire
// must not start dispose again (it would double-SIGTERM children and re-arm the
// exit timer). Set once, checked in the handler.
let hardExitStarted = false

/**
 * Prevent Electron's natural quit teardown, run a bounded async dispose of the
 * extension servers + runtimes, then hard-exit via `exit(0)`. Extracted from the
 * will-quit handler so it is unit-testable.
 *
 * `event.preventDefault()` is REQUIRED here: without it Electron proceeds with
 * node::FreeEnvironment → CleanupHandles → uv_run synchronously after the handler
 * returns, which drains node-pty's ThreadSafeFunction callbacks in a torn-down
 * context and SIGABRTs the process — and it also races (and can truncate) the
 * awaited SIGTERM to the extension-server children below. So we take over the
 * quit: prevent the natural path, await the dispose (bounded), then reallyExit.
 *
 * `exit(0)` ALWAYS runs — on a clean dispose AND on timeout — so quit can never
 * hang on an unresponsive runtime/remote socket.
 */
export async function runHardExit(
  event: { preventDefault: () => void },
  deps: {
    disposeAll: () => Promise<unknown>
    exit: (code: number) => void
    timeoutMs: number
  },
): Promise<void> {
  event.preventDefault()
  try {
    await Promise.race([
      deps.disposeAll(),
      new Promise((resolve) => setTimeout(resolve, deps.timeoutMs)),
    ])
  } catch {
    /* best-effort — exit regardless */
  }
  deps.exit(0)
}

/**
 * Wire the app-lifecycle event handlers: window-all-closed, activate, and the
 * before-quit / will-quit / quit teardown sequence. Called once from the index
 * bootstrap.
 */
export function registerLifecycleHandlers(): void {
  let sessionFlushStarted = false
  app.on('window-all-closed', () => {
    endKeepRunningClose()
    // Serving a joined screen or in keep-running mode, the app outlives its
    // windows (Always-On Server REQ-009 AC5); otherwise it quits, as today.
    // The chooser at launch closed without opening anything (Remote Works Like Local REQ-021 AC4).
    const chooserClosed = takeClosedAtChooser()
    if (chooserClosed || decideAllWindowsClosed({ keepAppWithoutWindows: keepAppWithoutWindows() }) === 'keep') {
      log.info('All windows closed; the app keeps running')
      return
    }
    log.info('All windows closed, quitting')
    app.quit()
  })

  // A Dock click with no window open opens it, with everything in it (REQ-002 AC2).
  app.on('activate', () => {
    if (listWindows().length === 0) openMainWindow('activate')
  })
  // A second launch on this profile hands over here and exits (REQ-002 AC3).
  registerSecondInstance(app, openMainWindow, startedWindowless)

  app.on('before-quit', (event) => {
    flushAgentHistory()
    if (isQuitCommitted()) {
      // Second pass — renderer already saved, let quit proceed to will-quit
      log.info('before-quit: session already flushed, proceeding')
      return
    }
    if (sessionFlushStarted) {
      event.preventDefault()
      return
    }
    const dialogParent = getActiveMainWindow() ?? listWindows()[0]
    if (!guardAttachedChatShutdown(codingManager, event, dialogParent)) {
      // An update's restart stopped here is reported to the joining computer (REQ-005 AC7).
      selfUpdateBlocked('chat')
      resetQuitAttempt()
      return
    }

    // First gate: warn before tearing down terminals that are still running a
    // foreground process (dev server, editor, agent, …) — and, when the user has
    // enabled "Warn before quit", confirm a plain quit too. Mirrors the
    // per-terminal close confirmation. Deferred async, so the quit is prevented
    // and re-triggered once the user confirms.
    //
    // Every quit route reaches this gate with its windows alive (see the flow
    // note at the top), so the prompt always has a window to sheet onto and a
    // Cancel always leaves a fully intact app.
    //
    // Note: updates install on a NORMAL quit (electron-updater autoInstallOnAppQuit),
    // so there's no special update case here — the user is quitting deliberately and
    // the normal terminal-confirmation applies. will-quit handles the install hook.
    // With a window open the confirm also offers Quit and Keep Server Running
    // (Build Spec C-8); with none (the menu-bar item's Quit) it keeps two buttons.
    const gate = guardQuit(event, getActiveMainWindow() ?? listWindows()[0], () => {
      app.quit() // re-trigger quit; the guard now passes
    }, keepRunningOffered({ servingOn: servingAllowed(), windowsOpen: listWindows().length > 0 }) ? () => { void quitKeepRunning() } : undefined)
    if (gate === 'deferred') return

    // Second gate (Artifacts REQ-030.4): viewers holding changes the user has not
    // sent ask once, in their own window, before anything is saved or torn down.
    // Send and Discard both empty the list, so the re-triggered quit passes.
    if (windowsWithUnsentChanges().length > 0) {
      event.preventDefault()
      selfUpdateBlocked('extension')
      void settleUnsentChangesBeforeQuit(getActiveMainWindow()?.id).catch(() => true).then(proceed => {
        if (proceed) app.quit()
        else resetQuitAttempt()
      })
      return
    }

    if (!guardAttachedChatShutdown(codingManager, event, dialogParent, { reserve: true })) {
      selfUpdateBlocked('chat')
      resetQuitAttempt()
      return
    }
    log.info('Before quit, flushing loggers and requesting session save')
    sessionFlushStarted = true
    // The windows are still open: the session they make is saved (Remote Works Like Local REQ-025).
    sessionEnding('quit')
    // The quit is past its confirmations and can no longer be cancelled: from here no source write
    // starts, and the quit waits for the ones under way (finishQuit).
    const sourceWrites = finishSourceWritesForQuit()
    flushAllLoggers()
    const mainIds = listWindows().filter(win => getWindowType(win.id) === 'main').map(win => win.id)

    // Keep runtimes alive until every coding session has attempted its final
    // stats snapshot. A timeout still permits quit, with one explicit warning.
    const finishQuit = () => {
      // Matt: "wait, then quit". A write under way finishes, with its landed check and its
      // journal, before anything is torn down; no timer of its own (a stuck write worker is
      // stopped on its own timeout and its swaps are put back).
      if (sourceWritesUnderWay()) log.info('Before quit, waiting for %d source write(s) to finish', sourceWritesUnderWay())
      void sourceWrites.then(() => prepareOverviewForQuit(OVERVIEW_DISPOSE_TIMEOUT_MS)).then(() => {
        // Voice REQ-031 c2: the quit has passed every gate, and the sessions are
        // still alive, so record the voice conversations that are working now.
        // Disposing them first would leave none to record.
        // The marker's write goes through the chats write queue (GAP-036); the
        // quit waits for it, bounded by the same timeout as the disposal.
        const marked = Promise.resolve(codingManager.markVoiceInterruptedAtQuit())
        const disposed = codingManager.disposeAllForQuit(SESSION_DISPOSE_TIMEOUT_MS)
          .then(async result => {
            if (result === 'timeout') log.warn('Coding session cleanup timed out before quit')
            else await Promise.race([
              closeAttachedChatsAtQuit(codingManager),
              new Promise<void>(resolve => setTimeout(resolve, SESSION_DISPOSE_TIMEOUT_MS)),
            ])
          })
          .catch(error => log.warn('Coding session cleanup failed before quit: %O', error))
        const markBound = new Promise<void>(resolve => setTimeout(resolve, SESSION_DISPOSE_TIMEOUT_MS))
        // Logins made shortly before the quit are still only in memory; the hard
        // exit at will-quit would drop them.
        const jars = flushBrowserSessions(SESSION_DISPOSE_TIMEOUT_MS)
        return Promise.all([Promise.race([marked.catch(() => undefined), markBound]), disposed, jars])
      }).catch(error => log.warn('Pre-quit cleanup failed: %O', error)).then(async () => {
        let deadline: NodeJS.Timeout | undefined
        try {
          await Promise.race([stopOptimizationCapture(), new Promise<void>(resolve => { deadline = setTimeout(resolve, SESSION_DISPOSE_TIMEOUT_MS) })])
        } finally {
          clearTimeout(deadline)
        }
      }).finally(() => {
        markQuitCommitted()
        app.quit()
      })
    }

    event.preventDefault()
    void flushWindowSessions(mainIds, listDockWindowIds()).finally(finishQuit)
  })

  app.on('will-quit', (event) => {
    // Nothing keeps the machine awake once the default quit is under way
    // (Always-On Server REQ-010 AC2, INV-08).
    releaseAppKeepAwake()
    // Last-resort synchronous save from cached session data.
    // The renderer flush above should have completed, but this ensures
    // we write something if it didn't.
    log.info('will-quit: sync project state save fallback')
    saveProjectStateSync()
    // Flush any pending debounced settings.json write so a just-changed setting
    // survives the quit (the async writer wouldn't fire before process exit).
    flushSettingsPendingWritesSync()
    // Same for the workspace-state files (recent projects, sidebar, remote
    // workspaces, layouts) — flush their debounced writes before the process exits.
    flushWorkspaceStateSync()
    // And the server's list of its workspaces (Remote Works Like Local REQ-008).
    flushServerWorkspaces()
    // And the history and the sessions (REQ-024, REQ-025).
    flushWorkspaceHistory()
    flushWorkspaceChooser()
    // Same for the global browser history/bookmarks files.
    flushBrowserStateSync()
    // And the ui-state.json file (minimap placement).
    flushUIStateSync()
    actorStore.flushSync()
    flushAgentHistory()
    // And every live extension storage: a panel/server set() within the debounce
    // window resolved its promise but hadn't hit disk yet — persist it now.
    flushExtensionStoragesSync()
    discardUnfinishedSourceCopies()
    // Drop per-project locks so a co-running instance can take over immediately
    // (a crash skips this; the next instance reclaims the stale lock by pid).
    releaseAllProjectLocks()
    // Kill all PTYs now — AFTER session save so the renderer had access to live
    // PTY data (CWD, scrollback) during the flush triggered in before-quit.
    // Must happen while the JS environment is still alive. If we let them die
    // during Environment::CleanupHandles, node-pty's ThreadSafeFunction exit
    // callback throws into a torn-down context and SIGABRTs the process.
    killAllTerminals()
    // An update has been downloaded and is queued to install on quit. DO NOT
    // reallyExit — electron-updater's install-on-quit hook runs on the 'quit'
    // event (which fires AFTER will-quit), so reallyExit (libc exit()) would kill
    // the process first and the update would never apply. Let the natural quit
    // path run; the installer takes over the process shortly. (Stop the extension
    // servers + runtimes first, fire-and-forget — the daemon kills its children
    // on transport close anyway, and we must not block the install handoff.)
    if (isUpdatePendingInstall()) {
      workspaceCateApi.disposeAll()
      void extensionServerManager.disposeAll()
      void closeAllWorkspaceMaps()
      void externalToolHost.dispose()
      void runtimes.disposeAll()
      log.info('will-quit: update staged, yielding to electron-updater install-on-quit')
      return
    }
    // Stop any server-backed extension servers + runtimes BEFORE the hard exit,
    // AWAITED and bounded. We MUST preventDefault first (see runHardExit): letting
    // Electron continue its natural teardown after this synchronous handler returns
    // both SIGABRTs via node-pty's ThreadSafeFunction and races/truncates the
    // awaited SIGTERM to the server children (an earlier `void`-before-reallyExit
    // version leaked them for exactly that reason). The daemon also reaps on
    // transport close + on its next startup (reapOrphanServers), so this is the
    // clean primary path, not the only safety net. reallyExit(0) always runs (on
    // clean dispose AND on timeout) so quit can't hang.
    if (hardExitStarted) {
      // Re-entrant will-quit fire — keep preventing natural teardown, but the
      // dispose + exit is already in flight; don't start it twice.
      event.preventDefault()
      return
    }
    hardExitStarted = true
    void runHardExit(event, {
      disposeAll: () => {
        // Sync teardown of the first-party CATE_API listeners (tunnel.stopListen
        // is fire-and-forget + reverse.dispose closes the http server), then the
        // bounded async server/runtime dispose.
        workspaceCateApi.disposeAll()
        return Promise.allSettled([extensionServerManager.disposeAll(), closeAllWorkspaceMaps(), runtimes.disposeAll(), externalToolHost.dispose()])
      },
      // process.reallyExit is Node's binding to libc exit() — it skips the 'exit'
      // event and the cleanup path app.exit/process.exit would run, bypassing
      // node::FreeEnvironment → CleanupHandles → uv_run (which drains pending
      // ThreadSafeFunction callbacks and can SIGABRT after node-pty teardown).
      // All important cleanup (session save, logger flush, watcher disposal,
      // process group kills) is already done synchronously above.
      exit: (code) => (process as unknown as { reallyExit(code: number): never }).reallyExit(code),
      timeoutMs: EXIT_DISPOSE_TIMEOUT_MS,
    })
  })

  // Field-diagnostic trace for the install handoff. When an update is staged we
  // return early from will-quit (above) so electron-updater's install-on-quit hook
  // can run on the 'quit' event. Logging here confirms the quit event actually
  // fired — the missing signal behind past "downloaded but never installed"
  // reports. (No-op when no update is staged.)
  app.on('quit', () => {
    if (isUpdatePendingInstall()) {
      log.info('quit: event fired with update staged — electron-updater install-on-quit should now run')
    }
  })
}
