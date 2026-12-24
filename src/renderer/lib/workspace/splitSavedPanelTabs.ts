import type { CanvasNodeState, Chat, DockLayoutNode, DockStateSnapshot, DockZoneState, PanelState, SessionSnapshot, DetachedDockWindowSnapshot } from '../../../shared/types'
import { ALL_ZONES } from '../../../shared/types'
import { useChatsStore } from '../../stores/chatsStore'
import { generateId } from '../../stores/canvas/helpers'
import log from '../logger'
import { splitMultiChatPanel } from './splitMultiChatPanels'
import { splitMultiPageBrowser } from './splitMultiPageBrowsers'

type CanvasNodes = Record<string, CanvasNodeState>
type SplitPanel = { panels: PanelState[]; selected: string; chats?: Chat[] }

export function splitSavedPanelTabs(
  panels: Record<string, PanelState>,
  dockState: DockStateSnapshot | undefined,
  canvases: Record<string, CanvasNodes>,
  chats: readonly Chat[],
) {
  const nextPanels = { ...panels }
  const chatsById = new Map(chats.map(chat => [chat.id, chat]))
  const migrated = new Map<string, Chat>()
  const placed = new Set<string>()
  const reserved = new Set([...Object.keys(panels), ...chats.flatMap(chat => chat.hostPanelId ? [chat.hostPanelId] : [])])
  const allocate = (): string => {
    let id = generateId()
    while (reserved.has(id)) id = generateId()
    reserved.add(id)
    return id
  }

  function splitLayout(layout: DockLayoutNode | null): DockLayoutNode | null {
    if (!layout) return layout
    if (layout.type === 'split') {
      const children = layout.children.map(child => splitLayout(child)!)
      return children.every((child, i) => child === layout.children[i]) ? layout : { ...layout, children }
    }
    let selected = layout.panelIds[layout.activeIndex]
    let changed = false
    const panelIds = layout.panelIds.flatMap(id => {
      const panel = panels[id]
      if (!panel || placed.has(id)) return [id]
      placed.add(id)
      const group: SplitPanel | undefined = panel.type === 'browser'
        ? splitMultiPageBrowser(panel, allocate)
        : panel.type === 'cateAgent'
          ? splitMultiChatPanel(panel, chats.filter(chat => chat.hostPanelId === id || !panels[chat.hostPanelId ?? '']), chat => chat.splitFromPanelId === id && chat.hostPanelId ? chat.hostPanelId : allocate())
          : undefined
      if (!group) return [id]
      changed = true
      if (selected === id) selected = group.selected
      for (const record of group.panels) nextPanels[record.id] = record
      for (const chat of group.chats ?? []) {
        if (chat !== chatsById.get(chat.id)) migrated.set(chat.id, chat)
      }
      return group.panels.map(record => record.id)
    })
    return changed ? { ...layout, panelIds, activeIndex: Math.max(0, panelIds.indexOf(selected)) } : layout
  }

  let zones = dockState?.zones
  if (zones) {
    for (const name of ALL_ZONES) {
      const zone: DockZoneState = zones[name]
      const layout = splitLayout(zone.layout)
      if (layout !== zone.layout) zones = { ...zones, [name]: { ...zone, layout } }
    }
  }
  let nextCanvases = canvases
  for (const [canvasId, nodes] of Object.entries(canvases)) {
    let nextNodes = nodes
    for (const [id, node] of Object.entries(nodes)) {
      const layout = splitLayout(node.dockLayout ?? null)
      if (layout && layout !== node.dockLayout) nextNodes = { ...nextNodes, [id]: { ...node, dockLayout: layout } }
    }
    if (nextNodes !== nodes) nextCanvases = { ...nextCanvases, [canvasId]: nextNodes }
  }

  return {
    panels: zones === dockState?.zones && canvases === nextCanvases ? panels : nextPanels,
    dockState: dockState && zones !== dockState.zones ? { ...dockState, zones: zones! } : dockState,
    canvases: nextCanvases,
    chats: migrated.size ? chats.map(chat => migrated.get(chat.id) ?? chat) : chats,
  }
}

async function migrate(rootPath: string | undefined, panels: Record<string, PanelState>, dockState: DockStateSnapshot | undefined, canvases: Record<string, CanvasNodes>) {
  const store = useChatsStore.getState()
  if (rootPath && Object.values(panels).some(panel => panel.type === 'cateAgent')) {
    await store.loadChats(rootPath).catch(error => log.warn('[session] could not load chats to migrate their window tabs:', error))
  }
  const chats = rootPath ? useChatsStore.getState().getChats(rootPath) : []
  const result = splitSavedPanelTabs(panels, dockState, canvases, chats)
  if (rootPath && chats !== result.chats) {
    await useChatsStore.getState().restoreChatHosts(rootPath, result.chats)
  }
  return result
}

export async function splitWorkspaceTabs(snapshot: SessionSnapshot): Promise<SessionSnapshot> {
  if (!snapshot.panels) return snapshot
  try {
    const canvases = Object.fromEntries(Object.entries(snapshot.canvases ?? {}).map(([id, canvas]) => [id, canvas.canvasNodes]))
    const split = await migrate(snapshot.rootPath ?? undefined, snapshot.panels, snapshot.dockState, canvases)
    if (split.panels === snapshot.panels) return snapshot
    return { ...snapshot, panels: split.panels, dockState: split.dockState, canvases: snapshot.canvases && Object.fromEntries(
      Object.entries(snapshot.canvases).map(([id, canvas]) => [id, { ...canvas, canvasNodes: split.canvases[id] }]),
    ) }
  } catch (error) {
    log.warn('[session] could not split saved window tabs:', error)
    return snapshot
  }
}

export async function splitDetachedTabs(snapshot: DetachedDockWindowSnapshot, rootPath?: string): Promise<DetachedDockWindowSnapshot> {
  try {
    const canvases = Object.fromEntries(Object.entries(snapshot.canvasStates).map(([id, canvas]) => [id, canvas.nodes]))
    const split = await migrate(rootPath, snapshot.panels, snapshot.dockState, canvases)
    if (split.panels === snapshot.panels) return snapshot
    return { ...snapshot, panels: split.panels, dockState: split.dockState ?? snapshot.dockState, canvasStates: Object.fromEntries(
      Object.entries(snapshot.canvasStates).map(([id, canvas]) => [id, { ...canvas, nodes: split.canvases[id] }]),
    ) }
  } catch (error) {
    log.warn('[session] could not split tabs of a detached window:', error)
    return snapshot
  }
}
