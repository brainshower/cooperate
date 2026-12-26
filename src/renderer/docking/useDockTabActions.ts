import { closePanelWithConfirm } from '../lib/closePanelWithConfirm'
import { accelerator, creationAction } from '../lib/menuKeys'
import { shortcutLabel } from '../../shared/i18n/labels'
// =============================================================================
// useDockTabActions — tab click, context menu, rename, close, and the
// new-tab / split-with helpers used by both the +/split buttons and the
// context menus. Pure interaction layer for DockTabStack.
// =============================================================================

import React, { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { WindowTypeContext } from '../stores/WindowTypeContext'
import type { StoreApi } from 'zustand'
import type { DockTabStack as DockTabStackType, PanelState, PanelType } from '../../shared/types'
import { createTransferSnapshot } from '../lib/panelTransfer'
import { removePanelFromWindow } from '../lib/panels/removePanelFromWindow'
import { suspendPanelAutofocus } from '../lib/editor/editorFocus'
import { useOptionalCanvasStoreApi } from '../stores/CanvasStoreContext'
import { useAppStore } from '../stores/appStore'
import type { DockStore } from '../stores/dockStore'
import { getPanelDef } from '../panels/registry'
import { setActivePanel } from '../lib/activePanel'
import { useMultiNodeSelection } from '../canvas/useMultiNodeSelection'
import type { NativeContextMenuItem } from '../../shared/electron-api'
import { recordHumanPanelWrite } from '../lib/panelWriteHistory'
import { canDetachPanel } from '../lib/panels/canDetachPanel'
import { recordContextMenu } from '../lib/contextMenuDiagnostics'
import { panelItemFromTab, panelMenu, panelMenuItemsForTab } from '../panels/panelMenu'
import { t } from '../../shared/i18n'
import { createPathMenu, panelTitlePath } from '../lib/pathMenu'
import { shownText } from '../../shared/i18n/messageError'
import { ensureExtensionsStarted } from '../stores/extensionsStore'
import { extensionSubmenus, runExtensionCommand, workspaceMenuExtensions } from '../extensions/extensionCreateMenu'
import { canvasMoveMenu, moveToTabMenu, runCanvasMoveChoice, type CanvasMoveSource } from '../lib/workspace/canvasMove'
import { createBrowserTabBeside } from '../lib/workspace/panelStack'
import { currentAgentWindowGoal } from '../lib/agent/agentWindowTitle'
import { allowAttachedChatClose } from '../../agent/renderer/attachedChatLifetime'

export interface DockTabActionsParams {
  stack: DockTabStackType
  zone: 'left' | 'right' | 'bottom' | 'center'
  dockStoreApi: StoreApi<DockStore>
  workspaceId?: string
  getPanelProp?: (panelId: string) => PanelState | undefined
  onClosePanel?: (panelId: string) => void
  onPanelRemoved?: (panelId: string) => void
  onPanelRenamed?: (panelId: string, title: string) => void
  excludePanelTypes?: PanelType[]
  localOnly?: boolean
  canvasMove?: CanvasMoveSource
  moveWholeWindowFromTabBar?: boolean
  openAttachment?: (panelId: string) => void
  attachedSourceId?: string
}

export function useDockTabActions(params: DockTabActionsParams) {
  const {
    stack, zone, dockStoreApi, workspaceId, getPanelProp,
    onClosePanel, onPanelRemoved, onPanelRenamed, excludePanelTypes, localOnly, canvasMove, moveWholeWindowFromTabBar, openAttachment, attachedSourceId,
  } = params

  const canvasApi = useOptionalCanvasStoreApi()
  useEffect(() => { ensureExtensionsStarted() }, [])

  const setActiveTab = useCallback((stackId: string, index: number) => {
    dockStoreApi.getState().setActiveTab(stackId, index)
  }, [dockStoreApi])

  // Canvas-node mini-docks (localOnly) branch their context menus on whether
  // several nodes are selected at once: hide per-node split / new-tab and show
  // the bulk "Close All" instead. Side/main dock zones have no node selection,
  // so they always keep the full menu.
  const { isMultiSelected, closeSelection } = useMultiNodeSelection()
  const isMultiNodeSelection = useCallback(
    () => !!localOnly && isMultiSelected(),
    [localOnly, isMultiSelected],
  )
  // Close All shows for every dock zone, but on a canvas mini-dock only while a
  // multi-selection is active (where it closes the whole selection).
  const showCloseAll = useCallback(
    () => !localOnly || isMultiNodeSelection(),
    [localOnly, isMultiNodeSelection],
  )
  // While several nodes are selected, every node context menu (tab or tab-bar)
  // collapses to this single bulk menu — the gesture targets the whole
  // selection, not one tab/node. Returns true when it handled the event.
  const showMultiSelectionMenu = useCallback(async (): Promise<boolean> => {
    if (!isMultiNodeSelection()) return false
    if (!window.electronAPI) return true
    const id = await window.electronAPI.showContextMenu([
      { id: 'close-all', label: t('canvas:docking.selectionMenu.closeAll') },
    ])
    if (id === 'close-all') closeSelection()
    return true
  }, [isMultiNodeSelection, closeSelection])

  // --- Inline rename --------------------------------------------------------
  const [renameId, setRenameId] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [renameError, setRenameError] = useState<string>()
  const renamePendingRef = useRef(false)
  // Seed value the input opened with — committing it unchanged must not write:
  // renamePanelByUser sets titleUserOverridden, which would freeze a live
  // auto-title (agent name) the user never actually edited.
  const renameSeedRef = useRef('')
  const renameInputRef = useRef<HTMLInputElement | null>(null)
  useEffect(() => {
    if (renameId && renameInputRef.current) {
      renameInputRef.current.focus()
      renameInputRef.current.select()
    }
  }, [renameId])
  const commitRename = (panelId: string) => {
    if (renamePendingRef.current) return
    const trimmed = renameValue.trim()
    const wsId = workspaceId ?? useAppStore.getState().selectedWorkspaceId
    const panel = useAppStore.getState().workspaces.find(ws => ws.id === wsId)?.panels[panelId]
    if (trimmed === renameSeedRef.current || (!trimmed && panel?.type !== 'cateAgent')) { setRenameId(null); return }
    const complete = () => {
      if (wsId) recordHumanPanelWrite(wsId, panelId, 'rename')
      onPanelRenamed?.(panelId, trimmed)
      setRenameId(null)
      setRenameError(undefined)
    }
    try {
      const result = wsId ? useAppStore.getState().renamePanelByUser(wsId, panelId, trimmed) : undefined
      if (result && typeof result.then === 'function') {
        renamePendingRef.current = true
        void result.then(complete).catch(error => {
          setRenameError(shownText(error instanceof Error ? error.message : String(error)))
          renameInputRef.current?.focus()
        }).finally(() => { renamePendingRef.current = false })
      } else complete()
    } catch (error) { setRenameError(shownText(error instanceof Error ? error.message : String(error))) }
  }
  const beginRename = useCallback((panelId: string, currentTitle: string) => {
    if (canvasApi) suspendPanelAutofocus([canvasApi])
    setRenameError(undefined)
    renameSeedRef.current = currentTitle
    setRenameValue(currentTitle)
    setRenameId(panelId)
  }, [canvasApi])

  // A canvas window's tab stacks pass no workspace (CanvasNode renders them `localOnly`), so
  // the force-release item falls back to the selected workspace, as the hook's other actions do.
  const releaseWorkspaceId = useCallback(() => workspaceId ?? useAppStore.getState().selectedWorkspaceId, [workspaceId])
  const closeTabs = useCallback(async (panelIds: string[]) => {
    if (!onClosePanel || !panelIds.length) return
    if (!(await allowAttachedChatClose([{ workspaceId: releaseWorkspaceId(), panelIds }], true))) return
    panelIds.forEach(onClosePanel)
  }, [onClosePanel, releaseWorkspaceId])
  const getPanelLocal = useCallback(
    (panelId: string): PanelState | undefined => {
      if (getPanelProp) return getPanelProp(panelId)
      const wsId = useAppStore.getState().selectedWorkspaceId
      const ws = useAppStore.getState().workspaces.find((w) => w.id === wsId)
      return ws?.panels[panelId]
    },
    [getPanelProp],
  )

  // --- Move to new window ---------------------------------------------------
  const moveTabToNewWindow = useCallback(
    async (panelId: string) => {
      const panel = getPanelLocal(panelId)
      if (!panel || !canDetachPanel(panel.type)) return
      const wsId = workspaceId ?? useAppStore.getState().selectedWorkspaceId
      const sourceWs = useAppStore.getState().workspaces.find((w) => w.id === wsId)
      const snapshot = createTransferSnapshot(
        panel,
        { type: 'dock', zone, stackId: stack.id },
        { origin: { x: 100, y: 100 }, size: { width: 800, height: 600 } },
        {
          // A canvas tab carries its children; without this the new window
          // renders them as generic "Panel" stubs (mirrors the drag path).
          resolveChildPanel: (childId: string) => sourceWs?.panels[childId],
          workspaceRootPath: sourceWs?.rootPath || undefined,
          workspaceName: sourceWs?.name,
          worktrees: sourceWs?.worktrees,
        },
      )
      // Detach FIRST — only tear down the source once the new window actually
      // exists. dragDetach returns null when main refuses (e.g. macOS
      // fullscreen); doing the undock/release before that check would orphan the
      // panel (removed from the dock tree, xterm disposed) with nowhere to live.
      const winId = await window.electronAPI.dragDetach(snapshot, wsId)
      if (winId == null) return
      dockStoreApi.getState().undockPanel(panelId)
      onPanelRemoved?.(panelId)
      // Release its content (PTYs keep running, mid-transfer) and drop its
      // record (and a canvas's children) from this workspace so every system —
      // overview, command palette, session, counts — agrees it's no longer
      // here. The receive side re-adds it on drop-back.
      removePanelFromWindow(wsId, panelId, panel.type, 'transfer')
    },
    [getPanelLocal, zone, stack.id, dockStoreApi, onPanelRemoved, workspaceId],
  )

  // --- Create / add / split helpers ----------------------------------------
  const createPanelOfType = useCallback(
    (type: PanelType): string | null => {
      const wsId = workspaceId ?? useAppStore.getState().selectedWorkspaceId
      const placement: import('../stores/appStore').PanelPlacement = localOnly
        ? { target: 'none' }
        : { target: 'dock', zone }
      return getPanelDef(type).create({ workspaceId: wsId, placement })
    },
    [workspaceId, zone, localOnly],
  )

  const addTabOfType = useCallback(
    (type: PanelType) => {
      const wsId = workspaceId ?? useAppStore.getState().selectedWorkspaceId
      const activeId = stack.panelIds[stack.activeIndex]
      if (type === 'browser' && activeId && getPanelLocal(activeId)?.type === 'browser') {
        createBrowserTabBeside(wsId, activeId)
        return
      }
      const newId = createPanelOfType(type)
      if (!newId) return
      dockStoreApi.getState().dockPanel(newId, zone, {
        type: 'tab',
        stackId: stack.id,
      })
    },
    [createPanelOfType, dockStoreApi, getPanelLocal, workspaceId, zone, stack.id, stack.activeIndex, stack.panelIds],
  )

  const splitWithType = useCallback(
    (type: PanelType) => {
      const newId = createPanelOfType(type)
      if (!newId) return
      dockStoreApi.getState().dockPanel(newId, zone, {
        type: 'split',
        stackId: stack.id,
        edge: 'right',
      })
    },
    [createPanelOfType, dockStoreApi, zone, stack.id],
  )

  /** Move an existing tab into a new stack to the right of its own. */
  const moveTabToRightSplit = useCallback(
    (panelId: string) => {
      if (stack.panelIds.length < 2 || !stack.panelIds.includes(panelId)) return
      dockStoreApi.getState().dockPanel(panelId, zone, { type: 'split', stackId: stack.id, edge: 'right' })
    },
    [dockStoreApi, zone, stack.id, stack.panelIds],
  )

  // --- Tab context menu -----------------------------------------------------
  const routeToMain = useContext(WindowTypeContext) === 'dock'
  const handleTabContextMenu = useCallback(
    async (e: React.MouseEvent, panelId: string, path?: string) => {
      e.preventDefault()
      e.stopPropagation()
      if (!window.electronAPI) return
      const host = e.currentTarget?.ownerDocument.defaultView ?? window
      // Multi-selection: same bulk menu as the tab-bar (Close All).
      if (await showMultiSelectionMenu()) return
      const idx = stack.panelIds.indexOf(panelId)
      const hasOthers = stack.panelIds.length > 1
      const hasRight = idx >= 0 && idx < stack.panelIds.length - 1
      const panel = getPanelLocal(panelId)
      const locator = path ?? panelTitlePath(panel)
      const ws = releaseWorkspaceId()
      const root = useAppStore.getState().workspaces.find(workspace => workspace.id === ws)?.rootPath
      const pathMenu = locator ? createPathMenu({ locator, root, workspaceId: ws ?? undefined, host, routeToMain, isFolder: panel?.type === 'terminal' }) : null
      // A panel with a menu of its own (an artifact, an extension's item) puts
      // its items first. Its Rename renames the thing itself, so it replaces
      // the tab's; without one, such a panel offers no Rename at all.
      const own = panelMenuItemsForTab(panelId)
      const ownMenu = own.length > 0
      const moveSource = canvasMove
        ? { ...canvasMove, panelId }
        : !localOnly && !routeToMain && ws ? { kind: 'main-tab' as const, workspaceId: ws, panelId } : undefined
      const menu: NativeContextMenuItem[] = [
        ...(pathMenu ? [...pathMenu.items, { type: 'separator' }] as NativeContextMenuItem[] : []),
        ...(ownMenu ? [...own, { type: 'separator' }] as NativeContextMenuItem[] : []),
        ...(panel?.type === 'terminal'
          ? [
              { id: 'reset-terminal-rendering', label: t('canvas:docking.tabMenu.resetTerminalRendering') },
              { type: 'separator' },
            ] as NativeContextMenuItem[]
          : []),
        ...(ownMenu ? [] : [
          { id: 'rename', label: t('canvas:docking.tabMenu.rename') },
          { type: 'separator' },
        ] as NativeContextMenuItem[]),
        { id: 'close', label: t('canvas:docking.tabMenu.close'), accelerator: idx === stack.activeIndex ? accelerator('closePanel') : undefined },
        ...(panel?.type === 'canvas' && !routeToMain && !localOnly && !canvasMove
          ? [{ id: 'delete-canvas', label: t('workspace:panelMenu.deleteCanvas') }] : []),
        { id: 'close-others', label: t('canvas:docking.tabMenu.closeOthers'), enabled: hasOthers },
        { id: 'close-right', label: t('canvas:docking.tabMenu.closeRight'), enabled: hasRight },
        ...(showCloseAll()
          ? [{ id: 'close-all', label: t('canvas:docking.tabMenu.closeAll') } as NativeContextMenuItem]
          : []),
        { type: 'separator' },
        // An artifact viewer needs an artifact, so it has no blank Split Right.
        ...(localOnly
          ? openAttachment ? [{ id: 'attach-chat', label: t(attachedSourceId ? 'canvas:attachedChat.reopen' : 'canvas:attachedChat.open') } as NativeContextMenuItem] : []
          : panel?.type !== 'artifact' ? [{ id: 'split-right', label: t('canvas:docking.tabMenu.splitRight') } as NativeContextMenuItem] : []),
        // Artifacts REQ-009.4: move this tab (not a new panel) into a split.
        { id: 'move-to-right-split', label: t('canvas:docking.tabMenu.moveToRightSplit'), enabled: hasOthers },
        ...(!routeToMain && canvasMove ? moveToTabMenu({ ...canvasMove, panelId }) : []),
        ...canvasMoveMenu(moveSource),
        ...(panel && canDetachPanel(panel.type)
          ? [{ id: 'move-window', label: t('canvas:docking.tabMenu.moveToNewWindow') } as NativeContextMenuItem]
          : []),
        // REQ-045 criterion 5 — the human's force-release affordance. It lives
        // here, not on the canvas grab strip, because a panel that roots a tab
        // layout renders no grab strip at all (CanvasNode.tsx:693) and an
        // agent-opened browser panel always does (GAP-063).
        ...(panel?.owner && releaseWorkspaceId()
          ? [
              { type: 'separator' },
              { id: 'force-release', label: t('canvas:docking.tabMenu.forceReleaseClaim') },
            ] as NativeContextMenuItem[]
          : []),
      ]
      recordContextMenu(menu)
      const id = await window.electronAPI.showContextMenu(menu)
      if (runCanvasMoveChoice(moveSource, id)) return
      if (id?.startsWith('path:')) { await pathMenu?.run(id); return }
      const ownItem = id ? panelItemFromTab(id) : null
      if (ownItem) { await panelMenu(panelId)?.run(ownItem); return }
      switch (id) {
        case 'reset-terminal-rendering': {
          const { terminalRegistry } = await import('../lib/terminal/terminalRegistry')
          terminalRegistry.resetRendering(panelId)
          break
        }
        case 'rename':
          if (panel) beginRename(panelId, currentAgentWindowGoal(panelId) ?? panel.title)
          break
        case 'delete-canvas':
          if (ws) await closePanelWithConfirm(ws, panelId, { deleteCanvas: true })
          break
        case 'close':
          onClosePanel?.(panelId)
          break
        case 'close-others': {
          const others = stack.panelIds.filter((p) => p !== panelId)
          await closeTabs(others)
          break
        }
        case 'close-right': {
          const toClose = stack.panelIds.slice(idx + 1)
          await closeTabs(toClose)
          break
        }
        case 'close-all':
          // Multi-selection is handled by the early bulk menu above, so here
          // close-all only ever means "close this stack's tabs".
          await closeTabs(stack.panelIds.slice())
          break
        case 'split-right': {
          if (panel) splitWithType(panel.type)
          break
        }
        case 'attach-chat':
          openAttachment?.(panelId)
          break
        case 'move-to-right-split':
          moveTabToRightSplit(panelId)
          break
        case 'move-window':
          moveTabToNewWindow(panelId)
          break
        case 'force-release':
          { const ws = releaseWorkspaceId(); if (ws) await window.electronAPI.actorForceReleasePanel(ws, panelId) }
          break
      }
    },
    [routeToMain, stack.activeIndex, stack.panelIds, onClosePanel, closeTabs, getPanelLocal, moveTabToNewWindow, moveTabToRightSplit, splitWithType, showMultiSelectionMenu, showCloseAll, releaseWorkspaceId, beginRename, localOnly, canvasMove, openAttachment, attachedSourceId],
  )

  // Tab-bar (empty-area) context menu — split/new menus. Returns a handler
  // that uses the supplied "visible split items" list, computed by the caller
  // since it depends on excludePanelTypes.
  const excludeKey = (excludePanelTypes ?? []).join(',')
  const handleTabBarContextMenu = useCallback(
    async (e: React.MouseEvent, visibleSplitItems: { type: PanelType; label: string }[]) => {
      if (e.target !== e.currentTarget) return
      e.preventDefault()
      if (!window.electronAPI) return
      // Multi-selection: same bulk menu as the tab context menu (Close All).
      if (await showMultiSelectionMenu()) return
      // New tab ▸ also lists every ready extension's entries (REQ-051.3), after the panel types.
      const wsId = workspaceId ?? useAppStore.getState().selectedWorkspaceId
      const extensions = extensionSubmenus(workspaceMenuExtensions(wsId))
      // Build as groups so separators only appear between non-empty sections.
      const groups: NativeContextMenuItem[][] = [
        [{
          label: t('canvas:docking.barMenu.newTab'),
          submenu: [
            ...visibleSplitItems.map(m => {
              const action = creationAction(m.type)
              return { id: `new:${m.type}`, label: action ? shortcutLabel(action) : m.label, accelerator: accelerator(action) }
            }),
            ...(extensions.length > 0 && visibleSplitItems.length > 0 ? [{ type: 'separator' } as NativeContextMenuItem] : []),
            ...extensions,
          ],
        }],
        ...(!localOnly ? [[{
          label: t('canvas:docking.barMenu.splitWith'),
          submenu: visibleSplitItems.map((m) => ({ id: `split:${m.type}`, label: m.label })),
        }]] : []),
      ]
      const moveSource = moveWholeWindowFromTabBar ? canvasMove : undefined
      const move = [...(!routeToMain ? moveToTabMenu(moveSource) : []), ...canvasMoveMenu(moveSource)]
      if (move.length) groups.push(move)
      if (showCloseAll()) {
        groups.push([{ id: 'close-all', label: t('canvas:docking.barMenu.closeAll'), enabled: stack.panelIds.length > 0 }])
      }
      // REQ-045 criterion 5 — force-release is also offered here, on the empty
      // strip beside the tabs, not only on the tab itself. Right-clicking the
      // gap next to a tab is at least as common as hitting the pill, and the
      // affordance being unfindable is the whole of GAP-063. Targets the stack's
      // active panel, which is the one on screen.
      const barPanelId = stack.panelIds[stack.activeIndex]
      if (barPanelId && localOnly && openAttachment) {
        groups.push([{ id: 'attach-chat', label: t(attachedSourceId ? 'canvas:attachedChat.reopen' : 'canvas:attachedChat.open') }])
      }
      if (barPanelId && releaseWorkspaceId() && getPanelLocal(barPanelId)?.owner) {
        groups.push([{ id: 'force-release', label: t('canvas:docking.barMenu.forceReleaseClaim') }])
      }
      const menu = groups.flatMap((g, i) =>
        i === 0 ? g : [{ type: 'separator' } as NativeContextMenuItem, ...g],
      )
      const id = await window.electronAPI.showContextMenu(menu)
      if (!id) return
      if (runCanvasMoveChoice(moveSource, id)) return
      if (id === 'attach-chat' && barPanelId) {
        openAttachment?.(barPanelId)
        return
      }
      if (id === 'close-all') {
        // Multi-selection handled by the early bulk menu; here it's stack tabs.
        await closeTabs(stack.panelIds.slice())
        return
      }
      if (id === 'force-release') {
        const ws = releaseWorkspaceId()
        if (barPanelId && ws) await window.electronAPI.actorForceReleasePanel(ws, barPanelId)
        return
      }
      // An extension's entry: what it makes or opens becomes a tab of this stack.
      if (await runExtensionCommand(id, wsId, {
        placement: localOnly ? { target: 'none' } : { target: 'dock', zone },
        placed: (newId) => dockStoreApi.getState().dockPanel(newId, zone, { type: 'tab', stackId: stack.id }),
      })) return
      const [kind, type] = id.split(':') as [string, PanelType]
      if (kind === 'new') addTabOfType(type)
      else if (kind === 'split') splitWithType(type)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stack.panelIds, stack.activeIndex, stack.id, zone, localOnly, dockStoreApi, closeTabs, excludeKey, addTabOfType, splitWithType, showMultiSelectionMenu, showCloseAll, workspaceId, getPanelLocal, openAttachment, attachedSourceId, canvasMove, moveWholeWindowFromTabBar, routeToMain],
  )

  const handleTabClick = useCallback(
    (index: number) => {
      setActiveTab(stack.id, index)
      // Make the clicked tab the canonical active panel. The stack's pointer-
      // down capture already marked the OLD active tab; switching tabs must
      // re-point it so placement/routing follow the tab the user just selected.
      // mini-docks (localOnly) never touch the window-global active panel.
      const panelId = stack.panelIds[index]
      if (panelId && !localOnly) setActivePanel(panelId)
    },
    [stack.id, stack.panelIds, setActiveTab, localOnly],
  )

  return {
    // rename
    renameId,
    renameValue,
    renameInputRef,
    renameError,
    setRenameValue,
    setRenameId,
    commitRename,
    beginRename,
    // actions
    handleTabClick,
    handleTabContextMenu,
    handleTabBarContextMenu,
    moveTabToNewWindow,
    moveTabToRightSplit,
    addTabOfType,
    splitWithType,
    createPanelOfType,
    setActiveTab,
  }
}

// Keep useMemo'd accepts predicate available to consumers — used by the
// drop-zone registration in DockTabStack.
export function useAcceptsPanelType(excludePanelTypes: PanelType[] | undefined) {
  const excludeKey = (excludePanelTypes ?? []).join(',')
  return useMemo(() => {
    if (!excludePanelTypes || excludePanelTypes.length === 0) return undefined
    const set = new Set<PanelType>(excludePanelTypes)
    return (type: PanelType) => !set.has(type)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [excludeKey])
}
