import { showHostContextMenu } from '../lib/hostWindow'
import { showTransientNotice } from '../ui/transientNoticeStore'
import { terminalActorForPanel, loadTerminalActorForPanel } from '../lib/agent/terminalActor'
import { actorMenuColor, workspaceColorItems } from './workspaceColors'
import type { MouseEvent } from 'react'
import type { NativeContextMenuItem } from '../../shared/electron-api'
import { resolveAgentPanelOwnership, type AgentPanelTarget } from '../lib/agent/agentPanelOwnership'
export const resolveAgentPanelMenu = resolveAgentPanelOwnership
export type SidebarPanelMenuTarget = AgentPanelTarget
import { closePanelWithConfirm } from '../lib/closePanelWithConfirm'
import { movePanelToNewWindow } from '../lib/workspace/movePanelToNewWindow'
import { revealPanel } from '../lib/workspace/panelReveal'
import { t } from '../../shared/i18n'
import { canReloadPanel, reloadPanel } from '../panels/panelReload'
import { useAppStore } from '../stores/appStore'
import { useWindowPanelStore } from '../stores/windowPanelStore'

function canReload(target: SidebarPanelMenuTarget): boolean {
  if (target.location === 'none') return false
  if (target.location === 'detached') {
    return !!useWindowPanelStore.getState().panels.find(panel => panel.panelId === target.panelId)?.canReload
  }
  return canReloadPanel(useAppStore.getState().workspaces.find(workspace => workspace.id === target.workspaceId)?.panels[target.panelId])
}

export function sidebarPanelMenuItems(target: SidebarPanelMenuTarget, color = ''): NativeContextMenuItem[] {
  if (target.location === 'none') return [{ id: 'rename', label: t('workspace:panelMenu.rename') }]
  const reload: NativeContextMenuItem[] = canReload(target)
    ? [{ id: 'reload', label: t('workspace:panelMenu.reload') }, { type: 'separator' }] : []
  if (target.location === 'detached') return [
    { id: 'show', label: t('workspace:panelMenu.showInWindow') }, { type: 'separator' }, ...reload, { id: 'close', label: t('workspace:panelMenu.close') },
  ]
  const workspace = useAppStore.getState().workspaces.find(w => w.id === target.workspaceId)
  const canvas = workspace?.panels[target.panelId]?.type === 'canvas'
  const closed = canvas && workspace?.closedCanvasIds?.includes(target.panelId)
  const actorId = terminalActorForPanel(target.workspaceId, target.panelId)
  return [
    { id: 'show', label: t('workspace:panelMenu.show') }, { type: 'separator' },
    ...reload,
    { id: 'rename', label: t('workspace:panelMenu.rename') },
    ...(actorId ? [{ label: t('workspace:sidebar.nav.switcher.changeColor'), submenu: workspaceColorItems({ color }) }] : []),
    ...(!closed ? [{ id: 'move-window', label: t('workspace:panelMenu.moveToNewWindow') }] : []),
    { type: 'separator' },
    ...(!closed ? [{ id: 'close', label: t('workspace:panelMenu.close') }] : []),
    ...(canvas ? [{ id: 'delete-canvas', label: t('workspace:panelMenu.deleteCanvas') }] : []),
  ]
}

/** Both sidebar representations share the native menu and physical panel actions. */
export async function openSidebarPanelMenu(event: MouseEvent, target: SidebarPanelMenuTarget, rename: () => void): Promise<void> {
  const hostWin = event.currentTarget?.ownerDocument?.defaultView ?? window
  event.preventDefault(); event.stopPropagation()
  if (!window.electronAPI) return
  const actorId = target.location !== 'none' ? await loadTerminalActorForPanel(target.workspaceId,target.panelId) : undefined
  const color = actorId && target.location !== 'none' ? await actorMenuColor(target.workspaceId,actorId) : ''
  const action = await showHostContextMenu(hostWin, sidebarPanelMenuItems(target,color))
  if (action?.startsWith('color:') && target.location !== 'none') {
    const actorId = terminalActorForPanel(target.workspaceId, target.panelId)
    if (actorId) {
      const result = await window.electronAPI.actorSetColor(actorId, action.slice(6))
      if (!result.ok) { const text = result.message ?? t('workspace:sidebar.nav.chatMenu.colorFailed'); showTransientNotice({ state:'warning',lead:text,text }) }
    }
    return
  }
  if (action === 'rename' && target.location !== 'detached') { rename(); return }
  if (target.location === 'none') return
  if (target.location === 'detached') {
    if (action === 'show') await window.electronAPI.focusWindowPanel(target.panelId)
    if (action === 'reload') await window.electronAPI.reloadWindowPanel(target.panelId)
    if (action === 'close') await window.electronAPI.closeWindowPanel?.(target.panelId)
  } else {
    if (action === 'show') await revealPanel(target.workspaceId, target.panelId, { retry: true })
    if (action === 'reload') await reloadPanel(target.workspaceId, target.panelId)
    if (action === 'move-window') await movePanelToNewWindow(target.workspaceId, target.panelId)
    if (action === 'delete-canvas') await closePanelWithConfirm(target.workspaceId, target.panelId, { deleteCanvas: true })
    if (action === 'close') await closePanelWithConfirm(target.workspaceId, target.panelId)
  }
}
