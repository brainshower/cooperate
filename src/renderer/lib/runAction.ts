import { arrange, fitSection } from '../canvas/sectionCommands'
import { announceActivity, useShowRelatedStore } from '../stores/showRelatedStore'
import { refuseWhileWatching } from './workspace/workspaceControl'
import { folderToOpen } from './workspace/keepFolder'
import { passesWhileWatching } from '../../shared/watchingShortcuts'
import { lastPointer, requestQuickChat } from './quickChatShortcut'
import { focusedLeafPanel } from '../context/contributors/canvas'
import { isTextSurfaceFocused } from '../shared/PanelKeys'
import { getMarkdownPreviewToggle } from './editor/activeEditorRegistry'
import { toggleEditorOutline } from './editor/toggleEditorOutline'
import { getActiveCanvasPanelId, getCanvasOpsById, getNodeDockLayout, placementBesideTab, placementForActivePanel } from './workspace/canvasAccess'
import { resolvePanelById, resolvePanelLocation } from './workspace/panelReveal'
import { buildExtensionStartKey, startBuildExtension } from '../../agent/renderer/buildExtensionStart'
import { isVoiceAction } from '../../shared/shortcutPlatform'
import { runVoiceAction } from '../voice/voiceRuntime'
// =============================================================================
// runAction — the single source of truth for menu / shortcut / command-palette
// actions. Both the global keyboard handler (useShortcuts) and the Cmd+K command
// palette dispatch through here, so the two can never drift: a "New Terminal"
// fired from ⌘T and from the palette take the exact same path — including the
// context-aware placement (drop onto the focused canvas, or tab into the focused
// dock stack) and the ensure-folder prompt.
// =============================================================================

import { stepScale } from './scale'
import { useSettingsStore } from '../stores/settingsStore'
import type { StoreApi } from 'zustand'
import {
  useAppStore,
  getActiveCanvasOps,
  type PanelPlacement,
} from '../stores/appStore'
import { useUIStore } from '../stores/uiStore'
import { resetNavLayout, setNavSectionShown, toggleFilesSection } from '../nav/navActions'
import { useNavStore } from '../nav/navStore'
import { t } from '../../shared/i18n'
import { shownText } from '../../shared/i18n/messageError'
import { failureText } from '../shared/operationError'
import { open as openWorkspaceSearch } from '../workspaceSearch/entryPoint'
import type { MenuActionId, ShortcutAction } from '../../shared/types'
import type { CanvasStore } from '../stores/canvasStore'
import { focusedNodeId as focusedNodeIdOf } from '../stores/canvas/selectionModel'
import { provideAppStoreForHistory } from '../stores/canvas/historySlice'
import { inheritedWorktreeFromSelection } from './inheritWorktree'
import log from './logger'
import { findStackContainingPanel } from '../stores/dockTreeUtils'
import { closePanelWithConfirm } from './closePanelWithConfirm'
import { getActivePanelId, setActivePanel } from './activePanel'
import { zoomBrowser } from './browserZoom'
import { getWorkspaceDockStore } from './workspace/dockRegistry'
import { activeDockPanelId } from '../../shared/collectPanelIds'
import { seedAgentPanelWithWorktreeChat } from '../../agent/renderer/seedWorktreeChat'
import { runContextAction } from '../context/actions'
import { claimCanvasKeyboard, releaseKeyboardToCanvas } from './canvas/releaseToCanvas'
import { openSwitcher } from '../canvas/switcher/switcherStore'
import { activateHoverZoomTarget, clearHoverZoomTarget } from './canvas/hoverZoomTarget'
import { zoomToPointer } from './canvas/zoomToPointer'
import { cycleActiveTab } from './canvas/tabCycling'
import { navigateCanvas, newWorkspaceWindow } from './workspace/workspaceViews'
import { openNewWorkspaceStep, openWorkspaceChooser } from '../chooser/chooserStore'

/**
 * Ensures the workspace has a rootPath before proceeding.
 * If no rootPath is set, opens the folder dialog first.
 * Returns the workspaceId if ready, or null if the folder didn't open.
 */
export async function ensureWorkspaceFolder(workspaceId: string): Promise<string | null> {
  const ws = useAppStore.getState().getWorkspace(workspaceId)
  if (ws?.rootPath) return workspaceId

  const folderPath = await window.electronAPI.openFolderDialog()
  if (!folderPath) return null

  // Awaited, and its answer respected: the user can still decline to trust the
  // folder they just picked. The caller must not then create a panel in a
  // workspace that never got a root — it would land in $HOME.
  const opened = await useAppStore.getState().setWorkspaceRootPath(workspaceId, folderPath)
  return opened ? workspaceId : null
}

/** Where an action came from. The switcher (Phase 13) opens only for a
 *  keyboard press (no `source`, or a guest forward); a `'menu'` or
 *  `'palette'` pick commits as a quick tap instead (REQ-020.4). */
export interface RunActionOrigin {
  fromGuest?: boolean
  dictationTargetId?: string
  source?: import('../voice/voiceRuntime').VoiceKeySource | 'palette'
}

/** Beside the active panel, taking focus: a split next to its tab, next to its
 *  node on a canvas, or on the active canvas itself. */
function placementBesideActivePanel(workspaceId: string): PanelPlacement | undefined {
  const activeId = getActivePanelId()
  const active = placementForActivePanel()
  // An active canvas takes the chat itself.
  if (!activeId || active?.target === 'canvas') return active
  const location = resolvePanelLocation(workspaceId, activeId)
  if (location?.kind === 'canvas') return { target: 'canvas', canvasPanelId: location.canvasPanelId, placementGroupId: activeId }
  if (active?.target !== 'dock') return active
  return placementBesideTab(workspaceId, activeId) ?? active
}

// Clicking into a window makes its leaf active. Resolve its owner before
// consulting selection, which a background canvas can retain independently.
function canvasForWindowAction(workspaceId: string, activeId: string | null): string | null {
  if (!activeId) return null
  if (resolvePanelById(activeId)?.type === 'canvas') return activeId
  const location = resolvePanelLocation(workspaceId, activeId)
  return location?.kind === 'canvas' ? location.canvasPanelId : null
}

function closeTarget(workspaceId: string): { panelId: string; canvasId?: string } | null {
  const activeId = getActivePanelId()
  if (!activeId) return null
  const panel = resolvePanelById(activeId)
  if (!panel) return null
  const location = getWorkspaceDockStore(workspaceId)?.getState().getPanelLocation(activeId)
  if (panel.type !== 'canvas' && location?.type === 'dock') return { panelId: activeId }

  const canvasId = canvasForWindowAction(workspaceId, activeId)
  if (!canvasId) return null
  const canvas = getCanvasOpsById(canvasId)?.storeApi.getState()
  // Release to Canvas keeps one selection even though it drops keyboard focus.
  if (panel.type === 'canvas' && location?.type === 'dock' && !canvas?.selection.length) return { panelId: activeId }
  if (!canvas || canvas.selection.length !== 1) return null
  const nodeId = canvas.selection[0]
  const layout = getNodeDockLayout(canvasId, nodeId)
  // A split has several visible tabs. Only trust a remembered pane if it
  // belongs to this selection and is still visible in its stack.
  const stack = findStackContainingPanel(layout, activeId)
  const panelId = activeDockPanelId(stack ?? layout)
  return panelId ? { panelId, canvasId } : null
}

/** A dock tab owns its own keys. On the canvas a single selection also
 * qualifies, even before Enter transfers keyboard focus to its active tab. */
export function documentActionTarget(action: 'markdownPreview' | 'toggleOutline') {
  const activeId = getActivePanelId()
  if (!activeId) return
  let panel = resolvePanelById(activeId)
  if (panel?.type === 'canvas') {
    const canvas = getCanvasOpsById(activeId)?.storeApi.getState()
    if (canvas?.selection.length !== 1) return
    const leaf = activeDockPanelId(getNodeDockLayout(activeId, canvas.selection[0]))
    panel = leaf ? resolvePanelById(leaf) : undefined
  }
  if (panel?.type !== 'editor' || panel.diffMode) return
  if (action === 'markdownPreview' && !/\.mdx?$/i.test(panel.filePath ?? '')) return
  return panel
}

/**
 * Run a shortcut/menu/command-palette action. Re-reads store state at call time
 * so it's safe to invoke at any moment. `canvasStoreApi` is the fallback canvas
 * store used when no active canvas can be resolved (single-canvas / detached
 * windows) — pass the value from `useCanvasStoreApi()`.
 */
export async function runAction(
  action: MenuActionId,
  canvasStoreApi?: StoreApi<CanvasStore>,
  origin?: RunActionOrigin,
): Promise<void> {
  // Resolve the *active* canvas store at call time rather than binding to a
  // store captured on mount. The visible canvas is a per-panel store;
  // getActiveCanvasOps derives it from the canonical active panel, falling back
  // to the passed store for single-canvas / detached windows.
  const resolvedCanvas = () => getActiveCanvasOps()?.storeApi ?? canvasStoreApi
  const canvasStore = () => resolvedCanvas()?.getState()
  if (action !== 'zoomToSelection') {
    const canvas = resolvedCanvas()
    if (canvas) clearHoverZoomTarget(canvas)
  }
  const appStore = useAppStore.getState
  const selectedWorkspaceId = appStore().selectedWorkspaceId

  // Always-On Server REQ-020 AC2, Fixes REQ-014: while another screen is in
  // control, an action that isn't on the declared "changes nothing" list does
  // nothing here and the control strip flashes.
  if (!passesWhileWatching(action) && refuseWhileWatching(selectedWorkspaceId)) return

  if (action === 'closeWorkspace' || action === 'newWorkspaceWindow' || action === 'nextCanvas' || action === 'previousCanvas') {
    const type = new URLSearchParams(window.location.search).get('type')
    if (type && type !== 'main') {
      await window.electronAPI.runActionInMain(action)
      return
    }
  }
  if (action === 'workspaceConfiguration') {
    if (selectedWorkspaceId) useUIStore.getState().openSettings({ screen: 'workspace', workspaceId: selectedWorkspaceId })
    return
  }

  if (action === 'markdownPreview' || action === 'toggleOutline') {
    const panel = documentActionTarget(action)
    if (!selectedWorkspaceId || !panel) return
    if (action === 'toggleOutline') {
      toggleEditorOutline(selectedWorkspaceId, panel.id)
    } else {
      const toggle = getMarkdownPreviewToggle(selectedWorkspaceId, panel.id)
      if (toggle) toggle()
      else appStore().setPanelMarkdownPreview(selectedWorkspaceId, panel.id, !panel.markdownPreview)
    }
    return
  }

  // Agent UI Redesign REQ-037 AC5: ask the focused window's title bar for a quick chat.
  if (action === 'quickChat') {
    requestQuickChat({ activePanelId: getActivePanelId, panelType: id => resolvePanelById(id)?.type, focusedLeaf: focusedLeafPanel }, lastPointer())
    return
  }

  if (isVoiceAction(action)) {
    await runVoiceAction(action, origin?.fromGuest, origin?.source === 'palette' ? 'renderer' : origin?.source, origin?.dictationTargetId)
    return
  }

  // The chooser (Remote Works Like Local REQ-033): over the main window, which
  // holds it; a detached window hands the action to its main window.
  if (action === 'newWorkspace' || action === 'openWorkspace') {
    const windowType = new URLSearchParams(window.location.search).get('type')
    if (windowType && windowType !== 'main') {
      await window.electronAPI.runActionInMain(action)
      return
    }
    if (action === 'newWorkspace') openNewWorkspaceStep()
    else openWorkspaceChooser()
    return
  }
  if (action === 'reloadWorkspace') {
    // Reload-from-disk is a workspace/main-level operation: it tears down panels,
    // re-reads .cooperate/, and closes+recreates the workspace's detached windows. A
    // detached window's per-window store doesn't own the real workspace, so
    // running it here would just destroy this window. Route it to the main
    // window, which owns the workspace + session.
    const windowType = new URLSearchParams(window.location.search).get('type')
    if (windowType && windowType !== 'main') {
      await window.electronAPI.runActionInMain('reloadWorkspace')
      return
    }
    const { reloadActiveWorkspaceFromDisk } = await import('./workspace/session')
    await reloadActiveWorkspaceFromDisk()
    return
  }
  if (action === 'manageLayouts') {
    useUIStore.getState().setShowLayoutsDialog(true)
    return
  }
  // View menu → Sidebar Sections: show or hide a section, or reset the layout.
  if (action === 'navSectionFiles' || action === 'navSectionChanges' || action === 'navSectionWindows' || action === 'navSectionArtifacts') {
    const section = action === 'navSectionFiles' ? 'files' : action === 'navSectionChanges' ? 'changes' : action === 'navSectionWindows' ? 'windows' : 'artifacts'
    setNavSectionShown(section, useNavStore.getState().nav.hidden.includes(section))
    return
  }
  if (action === 'resetSidebarLayout') { resetNavLayout(); return }
  if (action === 'newMap' || action === 'newBoard' || action === 'openMap' || action === 'openBoard') {
    // Capture placement before folder pickers or tool dialogs move focus.
    const placement = placementForActivePanel()
    const wsId = await ensureWorkspaceFolder(selectedWorkspaceId)
    if (!wsId) return
    try {
      if (action === 'newMap' || action === 'newBoard') {
        useUIStore.getState().setToolCreation({ tool: action === 'newMap' ? 'map' : 'board', workspaceId: wsId, placement })
      } else if (action === 'openMap') {
        const where = await folderToOpen(wsId)
        if (!where) return
        const result = await window.electronAPI.mapOpen({ workspaceId: wsId, ...where })
        if (result && 'mapId' in result) appStore().createMap(wsId, result.mapId, undefined, placement)
        else if (result && 'message' in result) throw new Error(failureText(result, t('boards:map.operationFailed')))
      } else {
        const where = await folderToOpen(wsId)
        if (!where) return
        const result = await window.electronAPI.boardOpen({ workspaceId: wsId, ...where })
        if (result) appStore().createKanban(wsId, result.boardId, undefined, placement)
      }
    } catch (reason) {
      useUIStore.getState().setToolCreationError(shownText(reason instanceof Error ? reason.message : String(reason)))
    }
    return
  }

  // Extensions REQ-004.6: a new chat beside the active panel, in Build an
  // extension mode, with focus in its composer. Nothing is sent.
  if (action === 'buildExtension') {
    const placement = placementBesideActivePanel(selectedWorkspaceId)
    const wsId = await ensureWorkspaceFolder(selectedWorkspaceId)
    if (!wsId) return
    const panelId = appStore().createCateAgent(wsId, undefined, placement)
    if (panelId) startBuildExtension(buildExtensionStartKey(wsId, panelId))
    return
  }

  // Context Service: the capture must read the selection in the key event's
  // own task (INV-11), so these run before anything below could await.
  if (action === 'contextReadout' || action === 'contextCopy' || action === 'contextFlag') {
    await runContextAction(action)
    return
  }

  // Explicit creation hands off the keyboard. Never release a different
  // field the user moved to while a folder picker was pending.
  async function workspaceForKeyboardHandoff() {
    const field = isTextSurfaceFocused() ? document.activeElement as HTMLElement : null
    const workspaceId = await ensureWorkspaceFolder(selectedWorkspaceId)
    if (workspaceId && field && field === document.activeElement) field.blur()
    return workspaceId
  }

  switch (action as ShortcutAction) {
    case 'newTerminal': {
      const placement = placementForActivePanel()
      const wsId = await workspaceForKeyboardHandoff()
      if (wsId) {
        // Inherit the selected terminal/agent's worktree so ⌘T from inside a
        // worktree opens the new terminal in that same worktree.
        const canvas = canvasStore()
        const wt = canvas ? inheritedWorktreeFromSelection(canvas, appStore().getWorkspace(wsId)?.panels) : {}
        const panelId = appStore().createTerminal(wsId, undefined, undefined, placement, wt.cwd)
        if (panelId && wt.worktreeId) appStore().setPanelWorktreeId(wsId, panelId, wt.worktreeId)
      }
      break
    }
    case 'newBrowser': {
      const placement = placementForActivePanel()
      const wsId = await workspaceForKeyboardHandoff()
      if (wsId) appStore().createBrowser(wsId, undefined, undefined, placement)
      break
    }
    case 'newEditor': {
      const placement = placementForActivePanel()
      const wsId = await workspaceForKeyboardHandoff()
      if (wsId) appStore().createEditor(wsId, undefined, undefined, placement)
      break
    }
    case 'newAgent': {
      const placement = placementForActivePanel()
      const wsId = await ensureWorkspaceFolder(selectedWorkspaceId)
      if (wsId) {
        // Same worktree inheritance as newTerminal, but the target belongs to
        // the new agent's first chat rather than its panel record.
        const canvas = canvasStore()
        const wt = canvas ? inheritedWorktreeFromSelection(canvas, appStore().getWorkspace(wsId)?.panels) : {}
        const panelId = appStore().createCateAgent(wsId, undefined, placement)
        const rootPath = appStore().getWorkspace(wsId)?.rootPath
        if (panelId && rootPath && wt.worktreeId) {
          await seedAgentPanelWithWorktreeChat(wsId, rootPath, panelId, wt.worktreeId)
        }
      }
      break
    }
    case 'newCanvas': {
      const placement = placementForActivePanel()
      const wsId = await ensureWorkspaceFolder(selectedWorkspaceId)
      if (wsId) appStore().createCanvas(wsId, undefined, placement)
      break
    }
    case 'closePanel': {
      const target = closeTarget(selectedWorkspaceId)
      if (!target) break
      const { panelId, canvasId } = target
      try {
        const closed = await closePanelWithConfirm(selectedWorkspaceId, panelId)
        // Closing clears the active leaf. Keep the next shortcut on this canvas
        // unless another panel took focus while confirmation was pending.
        if (closed && canvasId && !getActivePanelId() && appStore().selectedWorkspaceId === selectedWorkspaceId
          && getCanvasOpsById(canvasId)) setActivePanel(canvasId)
      } catch (error) {
        log.error('Failed to close panel', panelId, error)
        throw error
      }
      break
    }
    case 'toggleSidebar':
      useUIStore.getState().toggleSidebar()
      break
    case 'toggleFileExplorer':
      toggleFilesSection()
      break
    case 'toggleSearch': {
      openWorkspaceSearch()
      break
    }
    case 'toggleMinimap':
      useUIStore.getState().toggleMinimapOpen()
      break
    case 'commandPalette':
      useUIStore.getState().setShowCommandPalette(true)
      break
    case 'switchWorkspaceWindow':
      window.electronAPI.openWindowSwitcher()
      break
    case 'shortcutHelp':
      useUIStore.getState().setShowShortcutHelp(!useUIStore.getState().showShortcutHelp)
      break
    case 'closeWorkspace':
      if (selectedWorkspaceId) await window.electronAPI.workspaceView({ kind: 'close' })
      break
    case 'newWorkspaceWindow':
      if (selectedWorkspaceId) await newWorkspaceWindow(selectedWorkspaceId)
      break
    case 'nextCanvas':
      if (selectedWorkspaceId) await navigateCanvas(selectedWorkspaceId, 1)
      break
    case 'previousCanvas':
      if (selectedWorkspaceId) await navigateCanvas(selectedWorkspaceId, -1)
      break
    case 'interfaceBigger':
    case 'interfaceSmaller':
    case 'interfaceReset': {
      const settings = useSettingsStore.getState()
      settings.setSetting('uiScale', action === 'interfaceReset' ? 1 : stepScale(settings.uiScale,action === 'interfaceBigger' ? 1 : -1))
      break
    }
    case 'zoomIn':
    case 'zoomOut':
    case 'zoomReset': {
      const activeId = getActivePanelId()
      const workspace = appStore().workspaces.find(ws => ws.id === selectedWorkspaceId)
      const panel = activeId ? workspace?.panels[activeId] : undefined
      const dock = workspace ? getWorkspaceDockStore(workspace.id)?.getState() : undefined
      const location = activeId ? dock?.getPanelLocation(activeId) : undefined
      if (panel?.type === 'browser') {
        zoomBrowser(panel.id, action === 'zoomReset' ? 'zoomReset' : action === 'zoomIn' ? 'zoomIn' : 'zoomOut')
      } else if (panel && location?.type === 'dock' && panel.type !== 'canvas') {
        appStore().setPanelZoom(workspace!.id, panel.id, action === 'zoomReset' ? 1 : (panel.zoom ?? 1) + (action === 'zoomIn' ? .1 : -.1))
      } else {
        const canvas = canvasStore()
        if (canvas) canvas.animateZoomTo(action === 'zoomReset' ? 1 : canvas.zoomLevel + (action === 'zoomIn' ? .1 : -.1))
      }
      break
    }
    // Phase 13 REQ-018 / REQ-020: Ctrl+Tab opens the MRU switcher (or steps
    // it while open); from the menu or the palette it commits as a quick tap.
    case 'focusNext':
    case 'focusPrevious': {
      const result = openSwitcher(action === 'focusNext' ? 'next' : 'previous', {
        quickTap: origin?.source === 'menu' || origin?.source === 'palette',
      })
      if (result !== 'ignored') claimCanvasKeyboard()
      break
    }
    case 'saveFile':
      window.dispatchEvent(new CustomEvent('save-file'))
      break
    case 'zoomToFit': {
      // Keep the selection while returning keyboard navigation to the canvas.
      const canvas = canvasStore()
      if (!canvas) break
      const hadNodes = Object.keys(canvas.nodes).length > 0
      canvas.zoomToFit(true)
      if (hadNodes) releaseKeyboardToCanvas(canvas)
      break
    }
    // Phase 13 REQ-025: cycle the innermost tab strip of the active panel.
    case 'nextTab':
      cycleActiveTab('next')
      break
    case 'previousTab':
      cycleActiveTab('previous')
      break
    case 'showRelated': {
      const canvasPanelId = getActiveCanvasPanelId()
      if (!canvasPanelId) break
      useShowRelatedStore.getState().toggle(canvasPanelId)
      // Item 6 (I-4): the hotkey, palette and menu say what they did.
      announceActivity(canvasPanelId)
      break
    }
    case 'releaseToCanvas': {
      // Phase 13 REQ-010: only when a window is active; otherwise nothing changes.
      const canvasId = canvasForWindowAction(selectedWorkspaceId, getActivePanelId())
      if (!canvasId) break
      const canvas = getCanvasOpsById(canvasId)?.storeApi.getState()
      if (!canvas || !focusedNodeIdOf(canvas)) break
      releaseKeyboardToCanvas(canvas, canvasId)
      break
    }
    case 'zoomToSelection': {
      const canvas = resolvedCanvas()
      if (canvas) {
        activateHoverZoomTarget(canvas)
        canvas.getState().zoomToSelection()
      }
      break
    }
    case 'zoomToPointer':
      await zoomToPointer()
      break
    case 'fitToContents': {
      const api = resolvedCanvas()
      if (!api) break
      const { selection, zoomSectionId } = api.getState()
      if (zoomSectionId || selection.length !== 1) {
        fitSection(api)
        break
      }
      const nodeId = CSS.escape(selection[0])
      document.querySelector<HTMLButtonElement>(`[data-node-id="${nodeId}"] button[data-shortcut-action="fitToContents"]`)?.click()
      break
    }
    case 'toggleTool': {
      const ui = useUIStore.getState()
      ui.setActiveTool(ui.activeTool === 'hand' ? 'select' : 'hand')
      break
    }
    case 'navigateUp':
      canvasStore()?.navigateSelect('up')
      break
    case 'navigateDown':
      canvasStore()?.navigateSelect('down')
      break
    case 'navigateLeft':
      canvasStore()?.navigateSelect('left')
      break
    case 'navigateRight':
      canvasStore()?.navigateSelect('right')
      break
    case 'panUp':
      canvasStore()?.panViewport('up')
      break
    case 'panDown':
      canvasStore()?.panViewport('down')
      break
    case 'panLeft':
      canvasStore()?.panViewport('left')
      break
    case 'panRight':
      canvasStore()?.panViewport('right')
      break
    case 'tidyUp':
    case 'autoLayout': {
      const api = resolvedCanvas()
      if (api) arrange(api, action === 'autoLayout' ? 'grid' : 'tidy')
      break
    }
    case 'undo':
      canvasStore()?.undo()
      break
    case 'redo':
      canvasStore()?.redo()
      break
    case 'deleteNode': {
      const canvas = canvasStore()
      const focusedId = canvas ? focusedNodeIdOf(canvas) : null
      if (focusedId && canvas?.nodes[focusedId]) {
        const node = canvas.nodes[focusedId]
        const panelId = activeDockPanelId(node.dockLayout)
        if (panelId) {
          // Snapshot the record before the close so the history entry can
          // carry it — Cmd+Z then restores the panel, not a ghost node.
          const record = appStore().workspaces
            .find((w) => w.id === selectedWorkspaceId)?.panels[panelId]
          provideAppStoreForHistory(useAppStore)
          canvas.beginHistoryTransaction()
          let closed = false
          try {
            closed = await closePanelWithConfirm(selectedWorkspaceId, panelId)
          } finally {
            canvas.commitHistoryTransaction(
              closed && record ? { workspaceId: selectedWorkspaceId, panels: [record] } : undefined,
            )
          }
        }
      }
      break
    }
  }
}
