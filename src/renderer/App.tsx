import { FlagNoteBoxHost } from './context/flag/FlagNoteBox'
import { DictationHost } from './voice/dictation/DictationHost'
import { installVoiceConversations } from '../agent/renderer/voice/voiceConversations'
import { installMruHooks } from './lib/canvas/mruHooks'
// =============================================================================
// App — Main application component wiring all systems together.
// Ported from MainWindowView.swift
// =============================================================================

import React, { useEffect, useRef, useState, useCallback } from 'react'
import { installLiveLayout } from './lib/workspace/liveLayout'
import { installWorkspaceControl } from './lib/workspace/workspaceControl'
import { installUnsavedReports } from './lib/workspace/unsavedReports'
import log from './lib/logger'
import { useUIStore } from './stores/uiStore'
import { awaitWorkspaceSync, useAppStore, useSelectedWorkspace, setupWorkspaceSync, setupRuntimeStatusSync, getWorkspaceCanvasStore } from './stores/appStore'
import { CanvasStoreProvider } from './stores/CanvasStoreContext'
import { DockStoreProvider } from './stores/DockStoreContext'
import { getOrCreateWorkspaceDockStore } from './lib/workspace/dockRegistry'
import { useStore } from 'zustand'
import { useSettingsStore } from './stores/settingsStore'
import { useUIStateStore } from './stores/uiStateStore'
import { useWorkspaceTrustStore, ensureProjectTrusted } from './stores/workspaceTrustStore'
import { WorkspaceTrustDialog } from './dialogs/WorkspaceTrustDialog'
import { useBrowserStore } from './stores/browserStore'
import { workspaceDisplayName } from './lib/fs/displayPath'
import { useFileDropTracker, FileDropOverlay } from './drag/fileDropTarget'
import { useProcessMonitor } from './hooks/useProcessMonitor'
import { useCateHostActionResponder } from './hooks/useExtensionHostActionResponder'
import { RightSidebar } from './sidebar/Sidebar'
import { NavigatorHost } from './nav/NavigatorHost'
import { WindowSwitcher } from './shells/WindowSwitcher'
import { useNavigatorStore } from './nav/navigatorStore'
import { NavSidebar } from './nav/NavSidebar'
import { PanelHost } from './panels/PanelHost'
import { RuntimeLockOverlay } from './ui/RuntimeLockOverlay'
import WindowChrome, { SettingsHost } from './shells/WindowChrome'
import { KeepRunningSetup } from './shells/KeepRunningSetup'
import { PostUpdateFeedbackDialog } from './dialogs/PostUpdateFeedbackDialog'
import { UpdateReadyDialog } from './dialogs/UpdateReadyDialog'
import { SleepOfferHost } from './dialogs/SleepOffer'
import { WelcomeDialog } from './dialogs/WelcomeDialog'
import { OnboardingTour } from './onboarding/OnboardingTour'
import PerfHud from './ui/PerfHud'
import { trackLoad } from './lib/loading/loadQueue'
import { frontTabs, installViewClose } from './lib/workspace/workspaceViews'
import { loadSession, restoreMultiWorkspaceSession, restoreDetachedWindows, setupAutoSave } from './lib/workspace/session'
import { openStartFolder } from './lib/workspace/launchStart'
import { openPlanInEmptyWindow } from './lib/workspace/openWorkspaces'
import { reportWindowWorkspaces } from './lib/workspace/windowWorkspacesReport'
import { ChooserHost } from './chooser/ChooserSurface'
import { showLaunchChooser } from './chooser/chooserStore'
import type { MultiWorkspaceSession } from '../shared/types'
import { createDockStore } from './stores/dockStore'
import MainWindowShell from './shells/MainWindowShell'
import DockWindowShell from './shells/DockWindowShell'
import TitlebarStrip from './shells/TitlebarStrip'
import MacWindowChrome from './shells/MacWindowChrome'
import { WindowTypeContext } from './stores/WindowTypeContext'
import { setupCrossWindowDragListeners } from './drag'
import { createRemoteDropHandler } from './drag/crossWindow'
import { hydrateReceivedPanel } from './lib/panelTransfer'
import { useWindowRuntime } from './lib/hooks/useWindowRuntime'
import { closePanelWithConfirm } from './lib/closePanelWithConfirm'
import pkg from '../../package.json'
import { BRAND } from '../shared/brand'
import { t } from '../shared/i18n'
import { untaggedError } from '../shared/i18n/messageError'
import { isDefaultWorkspaceName } from '../shared/defaultTitles'
import { BrandWordmark } from './ui/BrandLogo'
import { panelRowLabel } from './lib/panelTitle'
import { SearchOverlayHost } from './workspaceSearch/SearchOverlayHost'
import { ContextReadoutHost } from './context/ContextReadoutHost'
import { showTransientNotice } from './ui/transientNoticeStore'
import { TransientNoticeHost } from './ui/TransientNotice'
import { UpgradeFailedNoticeHost } from './extensions/UpgradeFailedNotice'
import { UnsentChangesHost } from './artifacts/UnsentChangesDialog'
import { ownMainWorkspace } from './lib/workspace/mainWorkspaceOwnership'
import { WorkspaceFolderPickerHost } from './nav/WorkspaceFolderPicker'

// -----------------------------------------------------------------------------
// App
// -----------------------------------------------------------------------------

// -----------------------------------------------------------------------------
// Query param parsing for window type routing
// -----------------------------------------------------------------------------

function getWindowParams(): { type: string; workspaceId?: string } {
  const params = new URLSearchParams(window.location.search)
  return {
    type: params.get('type') ?? 'main',
    workspaceId: params.get('workspaceId') ?? undefined,
  }
}

// Themed background passed by main from the boot snapshot (the same color as the
// native window backdrop). Lets the loading splash paint in the theme color on
// the very first frame, before the renderer's JS theme injection runs.
const BOOT_BG = new URLSearchParams(window.location.search).get('bg') ?? undefined

// -----------------------------------------------------------------------------
// App — routes to the correct shell based on window type
// -----------------------------------------------------------------------------

export default function App() {
  const windowParams = getWindowParams()

  // E2E test harness — every renderer window needs it so Playwright can inspect
  // a panel after a real cross-window transfer.
  useEffect(() => {
    if (window.electronAPI?.isE2E) {
      import('./lib/e2eHarness').then((m) => m.installE2EHarness())
    }
  }, [])

  // Control (Always-On Server REQ-020): while another screen is in control of
  // this window's workspace, input aimed at it changes nothing and the strip says so.
  useEffect(() => installWorkspaceControl(() => (windowParams.type === 'dock' && windowParams.workspaceId) || useAppStore.getState().selectedWorkspaceId), [windowParams.type, windowParams.workspaceId])
  // This window's unsaved editors, so the screen in control asks before closing one (REQ-017, GAP-039).
  useEffect(() => installUnsavedReports(), [])

  // Dock windows get a full docking shell with splits/tabs
  if (windowParams.type === 'dock') {
    return (
      <WindowTypeContext.Provider value="dock">
        <DockWindowShell workspaceId={windowParams.workspaceId} />
      </WindowTypeContext.Provider>
    )
  }

  return (
    <WindowTypeContext.Provider value="main">
      <MainApp />
    </WindowTypeContext.Provider>
  )
}

// -----------------------------------------------------------------------------
// MainApp — the full main window application
// -----------------------------------------------------------------------------

function MainApp() {
  const [initializing, setInitializing] = useState(true)
  const initializedRef = useRef(false)
  // Guards against stacking reload-confirm dialogs when the detector re-fires.
  const reloadPromptOpenRef = useRef(false)

  // Track the active file-drag drop target (canvas / dock / agent) for the
  // single shared drop indicator (<FileDropOverlay/> below).
  useFileDropTracker()

  // Voice mode lives in the main window's Voice view; a detached dock window
  // has none (Voice Interface §3.2 item 8).
  useEffect(() => installVoiceConversations(), [])
  // Phase 13: keep each canvas's switcher MRU in step with activations.
  useEffect(() => installMruHooks(), [])


  // Store state
  const currentWorkspace = useSelectedWorkspace()
  const selectedWorkspaceId = useAppStore((s) => s.selectedWorkspaceId)
  const bootDockStoreRef = useRef<ReturnType<typeof createDockStore> | null>(null)
  if (!bootDockStoreRef.current) bootDockStoreRef.current = createDockStore()
  // Reload epoch for the active workspace — part of the shell key so a from-disk
  // rebuild remounts the shell (and respawns terminals) cleanly.
  const reloadEpoch = useAppStore((s) => (selectedWorkspaceId ? s.reloadEpochs[selectedWorkspaceId] ?? 0 : 0))
  // The active workspace's OWN dock + canvas stores. The shell is keyed by
  // selectedWorkspaceId so it remounts on switch and reads these — no shared
  // store is ever swapped, so content can't bleed across workspaces. These
  // re-resolve whenever MainApp re-renders (selection or `currentWorkspace`
  // panel changes), so a freshly-created center canvas is picked up.
  const activeDockStore = selectedWorkspaceId
    ? getOrCreateWorkspaceDockStore(selectedWorkspaceId)
    : bootDockStoreRef.current
  const [activeTab, setActiveTab] = useState<string>()
  useEffect(installViewClose, [])
  useEffect(() => {
    if (!selectedWorkspaceId || !window.electronAPI.workspaceView) return
    let last: string | undefined
    const report = () => {
      const panels = frontTabs(activeDockStore.getState().zones.center.layout)
      const key = JSON.stringify(panels)
      if (key === last) return
      last = key
      setActiveTab(panels[0])
      void window.electronAPI.workspaceView({ kind: 'visible', panels })
    }
    report()
    return activeDockStore.subscribe(report)
  }, [activeDockStore, selectedWorkspaceId])
  const activeCanvasStore = getWorkspaceCanvasStore(selectedWorkspaceId)
  const navigatorPoppedOut = useNavigatorStore((s) => s.status.poppedOut)

  // Shared window runtime — theme/scale, settings load, keyboard shortcuts,
  // agent-screen detector, Cmd+, settings toggle, and the external-file-drop
  // guard. Every window type mounts this; main-only behavior stays below.
  useWindowRuntime(activeCanvasStore ?? undefined)

  // Load global browser history + bookmarks and subscribe to change broadcasts,
  // so every browser panel shares one consistent history/bookmarks store.
  useEffect(() => {
    void useBrowserStore.getState().init()
  }, [])

  // Main-only: terminal/agent activity → status bar + worktree sync.
  useProcessMonitor(selectedWorkspaceId)

  // Extension reverse-API: execute cate.* host actions forwarded from extension
  // webviews (open file / create panel / set title). Mounted once here.
  useCateHostActionResponder()

  // Sync the OS window title to the active workspace name. On macOS this is
  // what each native tab in the title bar displays, so the user can tell
  // workspaces apart at a glance.
  const tab = activeTab ? currentWorkspace?.panels[activeTab]?.title : undefined
  const workspaceName = currentWorkspace?.name
  const workspaceNameIsDefault = currentWorkspace?.nameIsDefault
  const workspaceFolder = currentWorkspace?.rootPath
  useEffect(() => {
    const name = isDefaultWorkspaceName({ name: workspaceName, nameIsDefault: workspaceNameIsDefault }) ? undefined : workspaceName?.trim()
    // Treat the default workspace placeholder as no real name, so the title
    // is just the app name until the user actually renames the workspace.
    const title = name ? t('common:windowTitle.workspace', { name }) : BRAND.name
    window.electronAPI?.windowSetTitle(title, { workspaceId: selectedWorkspaceId, name, tab, folder: workspaceFolder }).catch(() => { /* noop */ })
  }, [selectedWorkspaceId, workspaceName, workspaceNameIsDefault, workspaceFolder, tab, t])

  // A workspace whose layout a model holds (Always-On Server REQ-019): changes
  // made on another screen show here as they happen, with no reload prompt.
  useEffect(() => installLiveLayout(), [])

  useEffect(() => window.electronAPI.onWorkspaceUpgraded?.(({ workspaceId, name, version, recovery, unresolved, findings }) => {
    const upgrade = version && (unresolved ? t('main:workspaceFormat.unresolved', { version, unresolved }) : t('main:workspaceFormat.upgraded', { version }))
    const lead = findings?.length ? t('main:workspaceFormat.attention', { name, count: findings.length }) : upgrade || t('main:workspaceFormat.check')
    const what = [findings?.length && upgrade, findings?.length === 1 && findings[0].title, recovery && t('main:workspaceFormat.backup', { recovery })].filter(Boolean).join(' · ') || undefined
    showTransientNotice({ state: unresolved || findings?.length ? 'warning' : 'success', lead, what,
      text: [lead, what].filter(Boolean).join(' · '), holdMs: 6000,
      action: findings?.length ? { label: t('main:workspaceFormat.reviewIssues'), run: () =>
        useUIStore.getState().openSettings({ screen: 'workspace', workspaceId, section: 'about', anchor: 'workspace-description' }) } : undefined })
  }), [])

  // When the active workspace's workspace.json is detected to have changed on
  // disk (edited externally while Cate was running), prompt to reload the
  // canvas. The detector (main's autosave guard) fires once per change via
  // WORKSPACE_EXTERNAL_EDIT.
  useEffect(() => {
    return window.electronAPI.onWorkspaceExternalEdit?.(async ({ rootPath }) => {
      if (reloadPromptOpenRef.current) return
      const app = useAppStore.getState()
      const active = app.workspaces.find((w) => w.id === app.selectedWorkspaceId)
      // Only prompt for the workspace whose canvas is currently shown.
      if (!active?.rootPath || active.rootPath !== rootPath) return

      reloadPromptOpenRef.current = true
      try {
        const choice = await window.electronAPI.confirmReloadWorkspace?.({ name: active.name })
        if (choice === 'reload') {
          const { reloadActiveWorkspaceFromDisk } = await import('./lib/workspace/session')
          await reloadActiveWorkspaceFromDisk()
        } else {
          // Declined — resume normal saving so the current canvas overwrites the
          // external edit (the file was held steady only while the prompt was up).
          await window.electronAPI.dismissWorkspaceExternalEdit?.(rootPath)
        }
      } finally {
        reloadPromptOpenRef.current = false
      }
    })
  }, [])

  // ---------------------------------------------------------------------------
  // Initialization — load settings, create first terminal
  // ---------------------------------------------------------------------------
  useEffect(() => {
    if (initializedRef.current) return
    initializedRef.current = true
    let ready = false
    let pendingSelection: string | undefined
    window.electronAPI.onWorkspaceSelect?.(id => {
      if (ready) void useAppStore.getState().selectWorkspace(id)
      else pendingSelection = id
    })

    const init = async () => {
      log.info('Initializing main window...')
      // Loading until the separate windows are back, too.
      const startingUp = trackLoad()
      // Hear every remote status from the start: the restore below awaits
      // connects whose statuses would otherwise go by unheard (phase 23 REQ-002).
      setupRuntimeStatusSync()

      await useSettingsStore.getState().loadSettings()
      await useUIStateStore.getState().loadUIState()
      log.info('Settings loaded')

      // Workspace trust must be mirrored BEFORE any project is opened: the gate
      // in sessionLoad fails closed, so loading first would re-ask about every
      // project the user has already trusted.
      await useWorkspaceTrustStore.getState().hydrate()

      // The sidebar layout lives solely in settingsStore now; components read it
      // via useSidebarLayout, so there's no uiStore copy to re-seed here.

      // Try to restore previous session — only the core (active workspace).
      // Detached panel/dock windows are recreated afterwards so the main
      // window can paint without waiting on their IPC round-trips.
      //
      // This can block on the user: loadSession asks about any project it would
      // reopen that isn't trusted yet, and the boot splash below is
      // pointer-events-none so <WorkspaceTrustDialog/> is usable over it. Waiting
      // is the point — we must not paint a workspace we haven't decided to open.
      let restoredSession: MultiWorkspaceSession | null = null
      let restored = false
      const windowSession = await window.electronAPI.workspaceWindowSession?.()
      const restoreAll = windowSession?.restoreAll ?? true
      const owned = windowSession?.owned ?? []
      // A window started with none open shows the chooser (Remote Works Like Local
      // REQ-021); one the chooser opened holds its part of the choice (REQ-025).
      const atChooser = windowSession?.start === 'chooser'
      const plan = windowSession?.plan
      let session = atChooser || plan ? null : restoreAll ? await loadSession() : owned.length ? await loadSession(owned) : null
      for (const workspace of owned) ownMainWorkspace(workspace.id)
      // Workspaces with no folder that an earlier window of this run had (the
      // app kept running with no window; REQ-009 AC7): back after the others.
      const folderless = atChooser || plan ? [] : await window.electronAPI.sessionTakeFolderless?.({ includeUnowned: restoreAll }).catch(() => []) ?? []
      if (folderless.length) {
        session = session
          ? { ...session, workspaces: [...session.workspaces, ...folderless.filter(kept => !session!.workspaces.some(ws => ws.workspaceId === kept.workspaceId))] }
          : { version: 2, selectedWorkspaceIndex: 0, workspaces: folderless }
      }
      if (windowSession?.view) {
        session = { version: 2, workspaces: [windowSession.view], selectedWorkspaceIndex: 0 }
      }
      // Direct restore (including a server that kept running) bypasses the picker.
      // Give each remaining root its own normal open and detached-window restore.
      if (session && session.workspaces.length > 1) {
        const selected = session.workspaces[session.selectedWorkspaceIndex ?? 0] ?? session.workspaces[0]
        const others = session.workspaces.filter(ws => ws !== selected)
        const entries = others.flatMap(ws => ws.rootPath ? [{ kind: 'history' as const, rootPath: ws.rootPath }] : [])
        if (entries.length) {
          const { openChosen } = await import('./chooser/ChooserSurface')
          await openChosen({ entries, target: 'new-window' })
        }
        for (const ws of others) {
          if (!ws.rootPath && ws.workspaceId) await window.electronAPI.workspaceView({ kind: 'restoreFolderless', workspaceId: ws.workspaceId })
        }
        session = { ...session, workspaces: [selected], selectedWorkspaceIndex: 0,
          dockWindows: session.dockWindows?.filter(dock => dock.workspaceId === selected.workspaceId) }
      }
      if (plan) {
        restoredSession = await openPlanInEmptyWindow(plan).catch((err) => { log.warn('[chooser] could not open the window\'s workspaces: %O', err); return null })
        restored = !!restoredSession
      } else if (session) {
        restoredSession = session
        await restoreMultiWorkspaceSession(restoredSession, { deferUnselected: windowSession?.restoreAll === true })
        restored = true
      }

      if (owned.length) {
        const app = useAppStore.getState()
        const restoredIds = new Set(app.workspaces.map(workspace => workspace.id))
        for (const workspace of owned) {
          if (!restoredIds.has(workspace.id)) {
            app.addWorkspace(workspace.name, workspace.rootPath, workspace.id, workspace.connection, workspace.nameIsDefault)
          }
        }
      }

      if (restored) {
        log.info('Session restored (%d workspaces)', useAppStore.getState().workspaces.length)
      }

      if (!useAppStore.getState().selectedWorkspaceId && windowSession?.start === 'folder') {
        // A test copy with nothing to reopen opens its start folder (REQ-020 AC1).
        await openStartFolder()
      }
      // Nothing open in this window: the chooser, never an untitled workspace
      // (REQ-021 AC3, AC6; REQ-033 AC6).
      const showChooser = !useAppStore.getState().selectedWorkspaceId

      // Ensure the selected workspace's center dock zone has a canvas panel.
      const wsId = useAppStore.getState().selectedWorkspaceId
      if (wsId) useAppStore.getState().ensureCenterCanvas(wsId)

      await awaitWorkspaceSync()
      setupWorkspaceSync()
      const infos = await window.electronAPI.workspaceList?.()
      if (infos) useAppStore.getState().mergeWorkspaceInfos(infos)
      ready = true
      if (pendingSelection) void useAppStore.getState().selectWorkspace(pendingSelection)

      // Paint the UI now — everything below this point is non-critical and
      // runs in the background so the first colorful frame lands ASAP.
      setInitializing(false)
      if (showChooser) showLaunchChooser()
      // Which workspaces this window has, for the sessions (REQ-025).
      reportWindowWorkspaces()
      // The session is in the stores: commands forwarded to this window can be answered.
      void window.electronAPI.windowSessionRestored?.()

      // Defer detached window restore + auto-save until after the first
      // paint so the user sees the app immediately.
      const defer = (fn: () => void) => {
        const ric = (window as unknown as { requestIdleCallback?: (cb: () => void) => void }).requestIdleCallback
        if (ric) ric(fn)
        else setTimeout(fn, 0)
      }
      defer(async () => {
        // Recreate detached windows BEFORE autosave starts. Otherwise the first
        // autosave can run while the restored windows haven't yet synced their
        // state back to main, list zero detached windows, and overwrite
        // session.json — dropping them on the next restart. Each restored window
        // syncs as soon as it's ready (DockWindowShell), so by the time this
        // resolves main can list them.
        if (restoredSession) {
          await restoreDetachedWindows(restoredSession).catch((err) => log.warn('[session] detached restore failed:', err))
        }
        startingUp()
        setupAutoSave()
        log.info('Background init complete')
      })
    }
    init().catch(() => {
      setInitializing(false)
      void window.electronAPI.windowSessionRestored?.()
    })
  }, [])

  // ---------------------------------------------------------------------------
  // Clean orphan tabs without replacing an intentionally empty centre.
  // ---------------------------------------------------------------------------
  const centerLayout = useStore(activeDockStore, (s) => s.zones.center.layout)

  useEffect(() => {
    if (!initializing && !centerLayout && selectedWorkspaceId) {
      const dock = getOrCreateWorkspaceDockStore(selectedWorkspaceId)
      if (!dock.getState().zones.center.layout) useAppStore.getState().ensureCenterCanvas(selectedWorkspaceId, 'live')
    }
  }, [centerLayout, initializing, selectedWorkspaceId])

  useEffect(() => window.electronAPI.onRevealFromDock?.(async (workspaceId, locator) => {
    const app = useAppStore.getState()
    if (!app.workspaces.some(workspace => workspace.id === workspaceId)) return
    if (app.selectedWorkspaceId !== workspaceId) await app.selectWorkspace(workspaceId)
    if (useAppStore.getState().selectedWorkspaceId === workspaceId) useUIStore.getState().revealInFileTree(locator)
  }), [])

  // ---------------------------------------------------------------------------
  // OS-forwarded folder opens — dock drop / "Open With CoOperate". The main
  // process forwards only folders (lifecycle/openPath.ts): a stat from here
  // would be refused, as no open workspace covers a folder opened this way.
  // ---------------------------------------------------------------------------
  useEffect(() => {
    return window.electronAPI.onOpenPath(async (filePath) => {
      try {
        const app = useAppStore.getState()
        // No readable folder name: the workspace takes the default placeholder.
        const folderName = workspaceDisplayName(filePath) || undefined
        // If the only workspace is the untouched default (no root, empty
        // panels), reuse it rather than stacking a second empty workspace.
        const existing = app.workspaces.find((w) => w.rootPath === filePath)
        if (existing) {
          app.selectWorkspace(existing.id)
          return
        }
        // Trust gate — this path creates the workspace directly rather than
        // going through setWorkspaceRootPath, so it asks for itself.
        if (!(await ensureProjectTrusted(filePath))) return
        if (app.selectedWorkspaceId) {
          await window.electronAPI.workspacesOpen({ entries: [{ kind: 'history', rootPath: filePath }], target: 'new-window' })
          return
        }
        const wsId = app.addWorkspace(folderName, filePath)
        await awaitWorkspaceSync()
        const registered = useAppStore.getState().getWorkspace(wsId)
        if (!registered?.rootPath) return
        await app.selectWorkspace(wsId)
      } catch (err) {
        log.warn('onOpenPath failed:', untaggedError(err))
      }
    })
  }, [])

  // ---------------------------------------------------------------------------
  // Cross-window drag support — accept panels dragged from dock windows
  // ---------------------------------------------------------------------------
  useEffect(() => {
    return setupCrossWindowDragListeners(
      createRemoteDropHandler({
        addPanelStep: (snapshot) => {
          const wsId = useAppStore.getState().selectedWorkspaceId
          // Deposit PTY hand-off + hydrate canvas children before the panel mounts.
          hydrateReceivedPanel(wsId, snapshot)
          useAppStore.getState().addPanel(wsId, snapshot.panel)
        },
      }),
    )
  }, [])

  // ---------------------------------------------------------------------------
  // Dock zone panel helpers
  // ---------------------------------------------------------------------------
  const getPanelTitle = useCallback(
    (panelId: string) => {
      if (!currentWorkspace) return t('canvas:app.panelTitleFallback')
      const panel = currentWorkspace.panels[panelId]
      return panel ? panelRowLabel(panel) : t('canvas:app.panelTitleFallback')
    },
    [currentWorkspace],
  )

  const handleDockClosePanel = useCallback(
    async (panelId: string) => {
      // The dock tab and sidebar row share the same close behavior.
      await closePanelWithConfirm(selectedWorkspaceId, panelId)
    },
    [selectedWorkspaceId],
  )

  // ---------------------------------------------------------------------------
  // Render panel content (used both in dock zones and inside canvas nodes)
  // ---------------------------------------------------------------------------
  /** Render a panel for use inside a dock zone (no canvas node wrapper) */
  const renderDockPanel = useCallback(
    (panelId: string) => {
      if (!currentWorkspace) return null
      return <PanelHost panelId={panelId} panels={currentWorkspace.panels} workspaceId={selectedWorkspaceId} />
    },
    [currentWorkspace, selectedWorkspaceId],
  )

  // Pre-workspace render (boot, before any workspace exists). The trust dialog
  // has to be mounted here too: at launch the first thing that happens is the
  // trust question, and at that point there is no workspace yet. A workspace
  // with no canvas (tabs only) still gets the full window below.
  // The Navigator host stays mounted through both screens below (a workspace
  // switch can briefly pass through the boot screen while trust is asked), and
  // the canvas context is always there (empty without a canvas), so neither a
  // switch nor closing the last canvas rebuilds the window.
  const screen = !currentWorkspace ? (
    <div className="h-screen w-screen bg-canvas-bg">
      <WorkspaceTrustDialog />
      <SettingsHost />
    </div>
  ) : (
    <div className="h-screen w-screen flex flex-col bg-canvas-bg">
      <TitlebarStrip />
      {/* macOS window-control island — floats over the top-left corner (traffic
          lights + sidebar toggle); no dead header row above the canvas. */}
      <MacWindowChrome />
      <div className="relative flex-1 min-h-0 min-w-0">
      {/* Layout row: left sidebar | shell | right sidebar. The sidebars are real
          flex items that push the shell rather than overlaying it; their own
          outer width (collapsing to 0 when empty) drives the layout. Kept in its
          own row so the overlay/modal layer below never participates in flex. */}
      <div className="absolute inset-0 flex flex-row">
      {!navigatorPoppedOut && <div data-app-sidebar="left" className="flex-shrink-0 h-full"><NavSidebar /></div>}

      {/* Main window shell — fills the space between the two sidebars.

          Wrapped in the active workspace's dock store and KEYED by the
          workspace id so the whole dock/canvas subtree remounts on switch and
          reads that workspace's own stores — full per-workspace isolation. */}
      <div className="relative flex-1 min-h-0 min-w-0">
      <DockStoreProvider store={activeDockStore}>
      <MainWindowShell
        key={`${selectedWorkspaceId}:${reloadEpoch}`}
        renderPanel={renderDockPanel}
        getPanelTitle={getPanelTitle}
        onClosePanel={handleDockClosePanel}
      />
      </DockStoreProvider>

      {/* Runtime lock: covers the canvas area when the selected remote
          workspace's runtime is down. Sits inside the shell wrapper so it
          never covers the sidebars. Renders nothing for local/healthy ws. */}
      <RuntimeLockOverlay />
      </div>

      {/* Right sidebar — real flex item, pushes the shell from the right. */}
      <div data-app-sidebar="right" className="flex-shrink-0 h-full"><RightSidebar /></div>
      </div>

      {/* Single shared file-drag drop indicator (canvas / dock / agent) */}
      <FileDropOverlay />

      {/* Shared overlay chrome (command palette + settings + skills +
          saved-layouts dialogs + drag overlay) — rendered for every window. */}
      <WindowChrome />

      <SearchOverlayHost workspaceId={selectedWorkspaceId} />
      <ContextReadoutHost workspaceId={selectedWorkspaceId} />
      <TransientNoticeHost />
      <WorkspaceFolderPickerHost />
      <FlagNoteBoxHost />
      <UpgradeFailedNoticeHost workspaceId={selectedWorkspaceId} />
      <UnsentChangesHost />
      <DictationHost />

      {/* Main-only modal overlays */}
      <WorkspaceTrustDialog />
      <WelcomeDialog />
      <OnboardingTour />
      <PostUpdateFeedbackDialog />
      <UpdateReadyDialog />
      <SleepOfferHost />
      <PerfHud />

      {initializing && (
        <div
          className="fixed inset-0 z-[9999] flex flex-col items-center justify-center bg-surface-4 select-none pointer-events-none"
          style={{ backgroundColor: BOOT_BG }}
        >
          <BrandWordmark className="h-14 text-muted" />
          <div className="mt-3 text-[11px] text-muted tracking-wide">{t('canvas:boot.version', { version: pkg.version })}</div>
        </div>
      )}
      </div>
    </div>
  )
  return (
    <>
      <CanvasStoreProvider store={activeCanvasStore}>{screen}</CanvasStoreProvider>
      <ChooserHost />
      <KeepRunningSetup />
      <NavigatorHost ready={!initializing} />
      <WindowSwitcher />
    </>
  )
}
