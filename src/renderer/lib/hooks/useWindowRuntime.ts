// =============================================================================
// useWindowRuntime — the shared "app shell runtime" every Cate window mounts.
//
// Each renderer window (main, detached dock, detached panel) is a separate JS
// context, so the stores and module state the behaviors below touch are already
// per-window. This hook is the single place those window-agnostic behaviors are
// wired, so a new window type gains them for free by calling it once — instead of
// every shell hand-wiring shortcuts, the agent detector, the settings-open
// listener, and the drop guard (which is how detached windows fell behind the
// main window in the first place).
//
// Genuinely main-only behavior (session init, process monitor, sidebars, OS
// title sync, "Open With Cate", dock-back receiver, perf/E2E) stays in App.tsx's
// MainApp and is intentionally NOT moved here.
// =============================================================================

import { useEffect } from 'react'
import { useShortcuts } from '../../hooks/useShortcuts'
import { useSwitcherKeys } from '../../canvas/switcher/useSwitcherKeys'
import { useThemeAndScaleHydration } from './useThemeAndScaleHydration'
import { useSettingsStore } from '../../stores/settingsStore'
import { useUIStateStore } from '../../stores/uiStateStore'
import { useUIStore } from '../../stores/uiStore'
import { useAppStore } from '../../stores/appStore'
import { gitStatusStore } from '../../stores/gitStatusStore'
import { reloadPanel } from '../../panels/panelReload'
import { useWindowPanelStore } from '../../stores/windowPanelStore'
import {
  startAgentScreenDetector,
  stopAgentScreenDetector,
  applyRemoteAgentScreenState,
  noteAgentHookEvent,
} from '../agent/agentScreenDetector'
import { isExternalFileDrag } from '../fs/importExternalEntries'
import { revealPanel } from '../workspace/panelReveal'
import { selectAgentChat } from '../agent/selectAgentChat'
import { useChatsStore } from '../../stores/chatsStore'
import { closePanelWithConfirm } from '../closePanelWithConfirm'
import { setupWindowPanelSync } from '../workspace/windowPanelSync'
import { followCodingAgentRuns } from '../workspace/codingAgentRunCopies'
import { followServedWorktrees } from '../workspace/servedWorktrees'
import { installMenuShortcutsFollower } from '../menuShortcutsFollower'
import { listenForExtensionReloads } from '../../extensions/extensionPanelReload'
import { useOwnedTerminalTelemetry } from '../../hooks/useProcessMonitor'
import type { AgentState } from '../../../shared/types'
import type { StoreApi } from 'zustand'
import type { CanvasStore } from '../../stores/canvasStore'
import { noteInput, onLoadingChange, setOtherWindows } from '../loading/loadQueue'
import { startReadAhead } from '../loading/readAhead'
import { setHumanPanelCreatorActorId } from '../../stores/appStore/panelSlice'
import { installServedSettings } from '../settings/servedSettings'
import { installSavedLayoutsFollower } from '../layouts'

export function useWindowRuntime(canvasStore?: StoreApi<CanvasStore>): void {
  // Appearance: hydrate settings + UI state, then apply theme + scale on change.
  // The main App loads these inside its awaited init effect; calling them here
  // too is idempotent (the stores no-op a redundant load), so every window mounts
  // the same way.
  useEffect(() => {
    useSettingsStore.getState().loadSettings()
    useUIStateStore.getState().loadUIState()
    // The server's settings while a joined workspace is in front (REQ-026), and its
    // saved layouts (REQ-022 AC1).
    const stopSettings = installServedSettings()
    const stopLayouts = installSavedLayoutsFollower()
    // The native menu's shortcuts: the server's while a joined workspace is in front (GAP-034).
    const stopMenuShortcuts = installMenuShortcutsFollower()
    return () => { stopSettings(); stopLayouts(); stopMenuShortcuts() }
  }, [])
  useEffect(() => {
    const actorSelfId = window.electronAPI?.actorSelfId
    if (!actorSelfId) return
    void actorSelfId().then((humanActorId) => {
      if (!humanActorId) return
      setHumanPanelCreatorActorId(humanActorId)
      const state = useAppStore.getState()
      for (const workspace of state.workspaces) {
        for (const panel of Object.values(workspace.panels)) {
          state.initializePanelCreatorActorId(workspace.id, panel.id, humanActorId)
        }
      }
    })
  }, [])
  useThemeAndScaleHydration()

  // What this window loads, and when: told to the other windows, and held back while they or the user are busy.
  useEffect(() => {
    onLoadingChange(state => window.electronAPI?.reportWindowLoading?.(state))
    const offOthers = window.electronAPI?.onOtherWindowsLoading?.(setOtherWindows)
    const inputs = ['pointerdown', 'keydown', 'wheel'] as const
    for (const input of inputs) window.addEventListener(input, noteInput, { capture: true, passive: true })
    const stopReadAhead = startReadAhead()
    return () => {
      stopReadAhead()
      for (const input of inputs) window.removeEventListener(input, noteInput, { capture: true })
      offOthers?.()
    }
  }, [])

  // Keyboard shortcuts + native-menu dispatch (MENU_TRIGGER_ACTION etc.). All of
  // its canvas/active-panel resolution is per-window, so it acts on the in-window
  // canvas and panels.
  useShortcuts(canvasStore)
  // Phase 13: the Ctrl+Tab switcher's keys and modifier release, while open.
  useSwitcherKeys()

  // Owner-routed terminal telemetry (agent presence/name, ports, cwd). Main
  // sends these only to each terminal's owning window, so every window must
  // listen for its OWN terminals — otherwise a detached terminal never learns
  // its agent presence and the detector can't flip it to `running` (hook
  // events alone aren't enough; resolveAgentState gates running on presence).
  useOwnedTerminalTelemetry()

  // Agent activity coordinator: derives running/"needs input" state from agent
  // hook events and reports it via IPC. Hook events arrive only in the
  // terminal's OWNING window
  // (SHELL_AGENT_HOOK_EVENT), so every window feeds its own; the screen-state
  // broadcast below mirrors the result so other windows' sidebars agree.
  // Without starting it here, detached terminals never report agent state.
  useEffect(() => {
    startAgentScreenDetector()
    const offRemote = window.electronAPI?.onAgentScreenStateUpdate?.(
      (terminalId: string, state: AgentState) => {
        applyRemoteAgentScreenState(terminalId, state)
      },
    )
    const offHook = window.electronAPI?.onShellAgentHookEvent?.((_terminalId, event) => {
      noteAgentHookEvent(event)
    })
    // Coding-agent runs: each run's copy on its panel (codingAgentRunCopies.ts).
    const offRuns = followCodingAgentRuns()
    // A joined server's worktrees, its ids (servedWorktrees.ts, GAP-039).
    const offServedWorktrees = followServedWorktrees()
    const offWorktree = window.electronAPI?.onCodingAgentWorktreeRemoved?.((workspaceId, worktree) => {
      const store = useAppStore.getState()
      const ws = store.workspaces.find(candidate => candidate.id === workspaceId)
      if (!ws) return
      store.removeWorktree(workspaceId, worktree.id)
      store.removeAdditionalRoot(workspaceId, worktree.path)
      if (ws.rootPath) gitStatusStore.refresh(ws.rootPath)
    })
    return () => {
      stopAgentScreenDetector()
      offRemote?.()
      offHook?.()
      offRuns()
      offServedWorktrees()
      offWorktree?.()
    }
  }, [])

  // Cmd+, / Settings menu item → toggle the (already-mounted) SettingsDialog.
  useEffect(() => {
    return window.electronAPI.onMenuOpenSettings?.(() => {
      const ui = useUIStore.getState()
      if (ui.showSettings && ui.settingsTarget?.screen !== 'workspace') ui.closeSettings()
      else ui.openSettings()
    })
  }, [])

  // Swallow stray EXTERNAL (OS) file drops on the window background so Chromium
  // doesn't navigate to the file:// URL. Inner drop targets (file explorer, dock,
  // agent) call stopPropagation, so those never reach this capture-phase listener.
  // A window-level listener (vs a React root handler) covers every window's chrome
  // uniformly, including the detached shells.
  useEffect(() => {
    const onDragOver = (e: DragEvent): void => {
      if (!e.dataTransfer || !isExternalFileDrag(e as unknown as React.DragEvent)) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'none'
    }
    const onDrop = (e: DragEvent): void => {
      if (!e.dataTransfer || !isExternalFileDrag(e as unknown as React.DragEvent)) return
      e.preventDefault()
    }
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('drop', onDrop)
    }
  }, [])

  // Cross-window panel union: every window subscribes so its overview + command
  // palette can list panels that live in OTHER windows, AND reports its own panels
  // (setupWindowPanelSync) so other windows can discover them — one symmetric path
  // for every window type.
  useEffect(() => {
    const stopReloads = listenForExtensionReloads()
    const stopReporting = setupWindowPanelSync()
    const unsubscribe = window.electronAPI.onWindowPanelsChanged?.((panels) => {
      useWindowPanelStore.getState().setPanels(panels)
    })
    return () => {
      stopReporting()
      stopReloads?.()
      unsubscribe?.()
    }
  }, [])

  // Cross-window reveal: main asks the window that owns a panel to bring it
  // forward (see focusWindowPanel). The panel may belong to a workspace other
  // than the active one (a main window hosts many), so resolve its real workspace
  // before revealing — revealPanel switches to it if needed.
  useEffect(() => {
    return window.electronAPI.onRevealPanelInWindow?.((panelId, chatId, target) => {
      const app = useAppStore.getState()
      const owner = app.workspaces.find((w) => panelId in w.panels)
      const wsId = owner?.id ?? app.selectedWorkspaceId
      void (async () => {
        if (chatId && owner) {
          await useChatsStore.getState().loadChats(owner.rootPath)
          selectAgentChat(wsId, panelId, chatId)
        }
        await revealPanel(wsId, panelId, { retry: true, ...(target ? { target } : {}) })
      })().catch(() => {})
    })
  }, [])

  // Cross-window close: another window's overview asked to close a panel this
  // window owns. Runs the same confirm gates as any local close affordance.
  useEffect(() => {
    return window.electronAPI.onClosePanelInWindow?.((panelId: string) => {
      const app = useAppStore.getState()
      const owner = app.workspaces.find((w) => panelId in w.panels)
      if (!owner) return
      void closePanelWithConfirm(owner.id, panelId)
    })
  }, [])

  // Cross-window reload: another window's overview asked to reload a panel this
  // window owns, as the panel's own Reload would.
  useEffect(() => {
    return window.electronAPI.onReloadPanelInWindow?.((panelId: string) => {
      const owner = useAppStore.getState().workspaces.find((w) => panelId in w.panels)
      if (owner) void reloadPanel(owner.id, panelId)
    })
  }, [])
}
