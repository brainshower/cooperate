import { BRAND } from '../../shared/brand'
import { app, BrowserWindow, nativeImage, nativeTheme } from 'electron'
import path from 'path'
import log from '../logger'
import { installRendererCrashRecovery } from './crashRecovery'
import { revealWindow } from './reveal'
import { readBootSnapshot, writeBootSnapshot } from '../store'
import { bootThemeFields } from '../themeBootCache'
import {
  registerWindow,
  getWindowType,
  getWindowWorkspaceId,
  getActiveMainWindow,
  mainWorkspaceOwner,
  listWindows,
  sendToWindow,
} from '../windowRegistry'
import { stopWatchersForWindow } from '../ipc/filesystem'
import { stopMonitorsForWindow } from '../ipc/git-monitor'
import { stopSearchesForWindow } from '../ipc/search'
import { clearFileGrantsForWindow, clearScopedWriteAllowancesForWindow, grantFileAccess } from '../ipc/pathValidation'
import {
  forwardFileGrant,
  forwardClearFileGrantsForWindow,
  forwardClearScopedWriteAllowancesForWindow,
} from '../runtime/runtimeManager'
import { listPersistentGrants } from '../grantedPathStore'
import { isQuitCommitted } from '../lifecycle/quitConfirm'
import { closeWindowsKeepRunning, closingToKeepRunning, decideLastMainWindowClose } from '../lifecycle/keepRunning'
import { launchChooserShowing, noteClosedAtChooser } from '../lifecycle/launchChooser'
import { flushWindowSessions } from '../lifecycle/flushWindowSessions'
import { keepAppWithoutWindows } from '../serve/serveState'
import { guardAttachedChatShutdown } from '../../agent/main/attachedChats'
import { codingManager } from '../../agent/main/codingManager'
import { holdCloseForUnsentChanges } from '../artifacts/artifactUnsentChanges'
import { rebuildApplicationMenu } from '../menu'
import { disableRendererSandbox } from '../featureFlags'
import { WINDOW_FULLSCREEN_STATE, WINDOW_MAXIMIZE_STATE, SESSION_FLUSH_SAVE } from '../../shared/ipc-channels'
import { IS_E2E } from './reveal'
import { expectRestore } from './windowRestored'
import type { CateWindowParams } from '../../shared/types'

// Window/taskbar icon for Windows and Linux (macOS takes its icon from the app
// bundle). build/ is not packaged, so the packaged app reads the copy
// electron-builder places in resources/ (see extraResources).
function windowIconPath(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'icon.png')
    : path.join(__dirname, '../../build/icon.png')
}

export function createWindow(params?: CateWindowParams): BrowserWindow {
  const iconPath = windowIconPath()
  const windowType = params?.type ?? 'main'
  const isDock = windowType === 'dock'

  // Dev preview override: CATE_FAKE_PLATFORM=win32|linux|darwin lets you see the
  // other platforms' window chrome from a Mac. It drives the native frame/traffic
  // lights below and is forwarded to the renderer (?platform=) so IS_MAC matches.
  const fakePlatform = process.env.CATE_FAKE_PLATFORM
  const effectivePlatform = fakePlatform || process.platform
  const isMacChrome = effectivePlatform === 'darwin'

  // Boot snapshot — used only for the main window. Lets us restore the user's
  // last window bounds + theme-matched background color synchronously, so the
  // first frame matches the final UI and there's no white flash.
  const bootSnap = windowType === 'main' ? readBootSnapshot() : null
  const snapGeom = bootSnap?.geometry
  // The server's theme last shown, when a joined workspace was in front (GAP-034).
  const bootTheme = bootSnap ? bootThemeFields(bootSnap) : null
  const snapBg = bootTheme?.backgroundColor
  // The exact background color used for both the native window backdrop and the
  // renderer's first-paint loading splash, so the splash matches the themed
  // window before the renderer's JS theme injection runs.
  const bgColor = snapBg ?? '#1f1e1c'

  // Apply the active theme's native appearance before the window exists so
  // native chrome (menus, scrollbars, the window backdrop) paints with the
  // right dark/light material on the first frame. themeSource is app-wide, so
  // we only need it once from the main window's snapshot; the renderer keeps it
  // in sync after.
  if (windowType === 'main' && bootTheme?.appearance) {
    try { nativeTheme.themeSource = bootTheme.appearance } catch { /* noop */ }
  }

  const win = new BrowserWindow({
    width: snapGeom?.width ?? (isDock ? 700 : 1200),
    height: snapGeom?.height ?? (isDock ? 500 : 800),
    x: snapGeom?.x,
    y: snapGeom?.y,
    show: false,
    minWidth: isDock ? 400 : 800,
    minHeight: isDock ? 300 : 600,
    title: BRAND.name,
    // macOS: hide the native title bar and draw a themed strip in its place (the
    // macOS native bar can't be tinted to a theme color — only dark/light — so we
    // always use `hiddenInset` and render TitlebarStrip).
    // Windows/Linux: go fully frameless and draw our own window controls in the
    // renderer (WindowControls), so the chrome matches the theme. `titleBarStyle`
    // is irrelevant once `frame:false`.
    titleBarStyle: isMacChrome ? 'hiddenInset' : 'default',
    // Center the traffic lights on the 36px chrome line shared by the dock tab
    // bar, the MacWindowChrome toggle, and the sidebar's top strip (y≈11 for a
    // 36px row). Dock and main windows use the same line so they read alike.
    trafficLightPosition: !isMacChrome
      ? undefined
      : isDock
        ? { x: 12, y: 11 }
        : windowType === 'main'
          ? { x: 10, y: 11 }
          : undefined,
    // macOS main windows keep a (hidden-inset) native frame; dock windows — and
    // every window on Windows/Linux — are frameless.
    frame: isMacChrome ? !isDock : false,
    backgroundColor: bgColor,
    icon: nativeImage.createFromPath(iconPath),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: !disableRendererSandbox(),
      webSecurity: true,
      webviewTag: true,
      // Under e2e the window is never shown (revealWindow is a no-op).
      // paintWhenInitiallyHidden makes the hidden renderer paint + fire
      // ready-to-show anyway; backgroundThrottling:false keeps its rAF/timers
      // running. (CSS animations are also disabled in e2eHarness.) Harmless
      // no-ops outside e2e.
      ...(IS_E2E ? { backgroundThrottling: false, paintWhenInitiallyHidden: true } : {}),
    },
  })

  // Capture ID before window is destroyed (win.id throws after 'closed')
  const windowId = win.id
  // Its renderer restores the session before it can answer an agent's command.
  if (windowType === 'main') expectRestore(win.webContents)
  let windowRevealed = false
  const revealOnce = (reason: string): void => {
    if (windowRevealed || win.isDestroyed()) return
    windowRevealed = true
    log.info('Revealing window type=%s id=%d via %s', windowType, windowId, reason)
    revealWindow(win)
  }

  // Prefer ready-to-show so the first frame is painted before the window
  // appears. did-finish-load is a safety net for startup paths where
  // ready-to-show never arrives and the hidden window would otherwise stay
  // invisible forever.
  win.once('ready-to-show', () => revealOnce('ready-to-show'))
  win.webContents.once('did-finish-load', () => revealOnce('did-finish-load'))

  // Persist main-window geometry to the boot snapshot so the next cold launch
  // restores bounds synchronously (no white flash). The store debounces, so
  // emitting on every move/resize is cheap.
  if (windowType === 'main') {
    const captureGeometry = (): void => {
      try {
        if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return
        const [x, y] = win.getPosition()
        const [width, height] = win.getSize()
        writeBootSnapshot({ geometry: { x, y, width, height } })
      } catch { /* noop */ }
    }
    win.on('move', captureGeometry)
    win.on('resize', captureGeometry)
  }

  // Track this window in the registry with its type
  registerWindow(win, windowType, params?.workspaceId)

  log.info('Creating window type=%s id=%d', windowType, windowId)

  // Recover from renderer crashes / hangs (OOM, GPU fault, native crash) that
  // React's ErrorBoundary can't see.
  installRendererCrashRecovery(win, windowType, windowId)

  // Re-arm grants for every persisted Save-As path so editors restored in
  // this window (any window type — main, dock) can read+save their
  // out-of-workspace files. We check the file still exists; missing entries
  // are pruned so the store doesn't grow unbounded with stale paths. The
  // returned promise gates loadURL below so the renderer's session-restore
  // pass cannot mount an out-of-workspace editor before its grant lands.
  const grantsReady = (async () => {
    try {
      const paths = await listPersistentGrants()
      for (const filePath of paths) {
        // Note: we do NOT prune missing files here. If the user deletes or
        // moves the file off-disk between sessions, the grant must survive
        // so that the editor restored with `filePath = …/missing.txt` can
        // still receive a Cmd+S that recreates the file at the previously
        // approved location. The grant only writes/reads to/from that
        // exact path; it does not widen access elsewhere.
        try {
          await grantFileAccess(windowId, filePath)
          // Mirror the grant into the owning runtime's authoritative map so a
          // restored out-of-root editor can read/save against the daemon.
          forwardFileGrant(filePath, windowId)
        } catch (err) {
          log.warn('[grants] Failed to grant %s to window %d: %s', filePath, windowId, err)
        }
      }
    } catch (err) {
      log.warn('[grants] Failed to apply persisted grants:', err)
    }
  })()

  if (windowType === 'main') {
    let closeSave: 'pending' | 'done' | undefined
    win.on('close', (event) => {
      // Closing the LAST main window IS quitting the app (`window-all-closed` →
      // app.quit()), so route it through the real quit sequence FIRST — while
      // this window and its renderer are still alive. app.quit() runs
      // 'before-quit', which both confirms with the user and flushes the session
      // (the renderer needs live PTYs to read terminal CWD/scrollback).
      //
      // Letting the window die first broke both of those: the confirmation had
      // no window left to attach to, so Cancel left a running app with zero
      // windows (indistinguishable from a quit) and the next 'activate' built a
      // fresh window (which read as a restart) — and the session flush found no
      // renderer and silently skipped, losing terminal CWD/scrollback.
      //
      // Once the attempt has cleared its gates, Electron closes the windows for
      // real and this gate stands aside. "New Window" allows several main
      // windows; closing a non-last one quits nothing, so it isn't gated.
      const isLastMainWindow = !listWindows().some(
        (other) =>
          other.id !== windowId && !other.isDestroyed() && getWindowType(other.id) === 'main',
      )
      //
      // While the app serves a joined screen or is in keep-running mode
      // (Always-On Server REQ-009 AC5), closing the last main window closes the
      // windows only: the session is saved first, then every window closes and
      // the app keeps running (keepRunning.ts).
      // The chooser at launch, closed without opening anything: CoOperate keeps
      // running with no window (Remote Works Like Local REQ-021 AC4).
      const closingLaunchChooser = isLastMainWindow && !isQuitCommitted() && launchChooserShowing(windowId)
      if (closingLaunchChooser) noteClosedAtChooser(windowId)
      if (isLastMainWindow && !closingLaunchChooser) {
        const action = decideLastMainWindowClose({
          quitCommitted: isQuitCommitted(),
          closingToKeepRunning: closingToKeepRunning(),
          keepAppWithoutWindows: keepAppWithoutWindows(),
        })
        if (action === 'quit') {
          event.preventDefault()
          app.quit()
          return
        }
        if (action === 'keep-running') {
          event.preventDefault()
          void closeWindowsKeepRunning()
          return
        }
      }
      const dockWindows = listWindows().filter(other => {
        if (getWindowType(other.id) !== 'dock') return false
        if (isLastMainWindow) return true
        const workspaceId = getWindowWorkspaceId(other.id)
        return workspaceId !== undefined && mainWorkspaceOwner(workspaceId) === windowId
      })
      if (!isQuitCommitted()) {
        const closingWindows = [windowId, ...dockWindows.map(other => other.id)]
        if (!guardAttachedChatShutdown(codingManager, event, win, { windowIds: closingWindows })) return
        if (!isLastMainWindow && !closingToKeepRunning() && closeSave !== 'done') {
          event.preventDefault()
          if (!closeSave) {
            closeSave = 'pending'
            void flushWindowSessions([windowId], dockWindows.map(other => other.id)).finally(() => {
              closeSave = 'done'
              if (!win.isDestroyed()) win.close()
            })
          }
          return
        }
        closeSave = undefined
        if (!guardAttachedChatShutdown(codingManager, event, win, { windowIds: [windowId], reserve: true })) return
      }

      // Close the outgoing window's docks after their layout has been saved.
      for (const other of dockWindows) {
        // close() lets <webview> children unload before Electron tears down the window.
        try { other.close() } catch { /* noop */ }
      }
    })
  }

  // A detached window closed by its own button takes its artifact viewers with
  // it: unsent changes there are asked about first (Artifacts REQ-030.1). A
  // committed quit has already asked.
  if (isDock) {
    win.on('close', (event) => {
      if (isQuitCommitted()) return
      if (!guardAttachedChatShutdown(codingManager, event, win, { windowIds: [windowId] })) return
      if (holdCloseForUnsentChanges(windowId, () => { if (!win.isDestroyed()) win.close() })) {
        event.preventDefault()
        return
      }
      guardAttachedChatShutdown(codingManager, event, win, { windowIds: [windowId], reserve: true })
    })
  }

  // Clean up window-owned resources on close
  win.on('closed', () => {
    log.debug('Window closed id=%d', windowId)
    stopWatchersForWindow(windowId)
    stopMonitorsForWindow(windowId)
    stopSearchesForWindow(windowId)
    clearScopedWriteAllowancesForWindow(windowId)
    clearFileGrantsForWindow(windowId)
    // Forward the clears to every registered runtime (the daemon keeps its own
    // grant maps; a window close has no locator, so fan out to all hosts).
    forwardClearScopedWriteAllowancesForWindow(windowId)
    forwardClearFileGrantsForWindow(windowId)
    // Rebuild menu to update the dock window list
    if (isDock) rebuildApplicationMenu()
    // Trigger immediate session save from main window when a child window closes
    // (not while every window closes to keep running: the session was saved just
    // before, and a save now would record the dock windows as gone).
    if (isDock && !closingToKeepRunning() && !isQuitCommitted()) {
      const ownerId = params?.workspaceId ? mainWorkspaceOwner(params.workspaceId) : undefined
      const targetId = ownerId ?? getActiveMainWindow()?.id
      if (targetId !== undefined) sendToWindow(targetId, SESSION_FLUSH_SAVE)
    }
  })

  // Rebuild menu when dock windows are created
  if (isDock) {
    win.webContents.once('did-finish-load', () => {
      rebuildApplicationMenu()
    })
  }

  // Push *this* window's own fullscreen state to *its own* renderer so each
  // window's chrome (the macOS window-control island / dock tab-bar dot
  // reservation) collapses only when that window itself is fullscreen — not
  // when some other window is. Consumers that genuinely need "is ANY window
  // fullscreen" (drag-to-detach refusal) use the sync `anyWindowFullscreen`
  // getter instead. The authoritative sync IPC handler is registered once
  // below; these pushes cover listeners that want live updates.
  const sendFullscreen = (value: boolean): void => {
    sendToWindow(win.id, WINDOW_FULLSCREEN_STATE, value)
  }
  win.on('enter-full-screen', () => sendFullscreen(true))
  win.on('leave-full-screen', () => sendFullscreen(false))
  // Fire at the *start* of the transition too so the renderer can hide the
  // chrome drag-region before macOS begins its slide animation, instead of
  // waiting for the post-animation enter/leave events.
  // macOS-only events; cast to sidestep missing type overloads.
  ;(win as unknown as { on: (e: string, fn: () => void) => void }).on('will-enter-full-screen', () => sendFullscreen(true))
  ;(win as unknown as { on: (e: string, fn: () => void) => void }).on('will-leave-full-screen', () => sendFullscreen(false))
  win.webContents.once('did-finish-load', () => sendFullscreen(win.isFullScreen()))

  // Push this window's own maximize state to its renderer so the custom window
  // controls (WindowControls, Windows/Linux) can swap the maximize/restore glyph.
  // Per-window (not broadcast): each window's maximize state is independent.
  const sendMaximizeState = (): void => {
    if (win.isDestroyed()) return
    sendToWindow(win.id, WINDOW_MAXIMIZE_STATE, win.isMaximized())
  }
  win.on('maximize', sendMaximizeState)
  win.on('unmaximize', sendMaximizeState)
  win.webContents.once('did-finish-load', sendMaximizeState)

  // Build query string from params
  const queryParts: string[] = []
  queryParts.push(`type=${encodeURIComponent(windowType)}`)
  // Pass the themed boot background so the renderer can paint its loading splash
  // to match the window backdrop on the first frame (main window only).
  if (windowType === 'main') queryParts.push(`bg=${encodeURIComponent(bgColor)}`)
  // …and the joined workspace's theme, which the window paints until it knows the workspace in front (GAP-034).
  if (windowType === 'main' && bootTheme?.joined && bootTheme.theme) queryParts.push(`bootTheme=${encodeURIComponent(bootTheme.theme)}`)
  if (params?.workspaceId) queryParts.push(`workspaceId=${encodeURIComponent(params.workspaceId)}`)
  // Forward the dev platform override so the renderer's IS_MAC matches the
  // native chrome chosen above.
  if (fakePlatform) queryParts.push(`platform=${encodeURIComponent(effectivePlatform)}`)
  const query = queryParts.length > 0 ? `?${queryParts.join('&')}` : ''

  // Defer loadURL until persisted grants are applied. Without this, the
  // renderer can begin session restore and mount an editor pointing at an
  // out-of-workspace path before grantFileAccess has populated the window's
  // grant set, causing fsReadFile to be rejected and the editor to mount
  // empty for a file we should have been able to read.
  void grantsReady.finally(() => {
    if (win.isDestroyed()) return
    if (process.env.ELECTRON_RENDERER_URL) {
      win.loadURL(`${process.env.ELECTRON_RENDERER_URL}${query}`)
    } else {
      win.loadFile(path.join(__dirname, '../renderer/index.html'), {
        search: query ? query.slice(1) : undefined,
      })
    }
  })

  return win
}
