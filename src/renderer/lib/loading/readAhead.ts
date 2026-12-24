// Reads the content of windows that are open but not mounted: hidden canvases and tabs of the workspace in use, and
// windows out of view on a canvas that is showing. Content only, one window at a time, when its turn comes
// (loadQueue): no agent, terminal, page or extension starts. What is next is decided when the turn comes, so a canvas
// that was selected or closed meanwhile is simply no longer in the way.
import log from '../logger'
import { useAppStore } from '../../stores/appStore'
import { useChatsStore, isPanelChat } from '../../stores/chatsStore'
import { useCodingStore } from '../../../agent/renderer/codingStore'
import { directAgentKey } from '../../../agent/renderer/directChatSession'
import { peekCanvasStoreForPanel } from '../../stores/canvasStore'
import { subscribeToBoardState, useBoardStore } from '../../kanban/boardStore'
import { subscribeToMapState, useMapStore } from '../../map/mapStore'
import { getCachedModel } from '../editor/modelCache'
import { getWorkspaceDockStore } from '../workspace/dockRegistry'
import { collectPanelIds } from '../../../shared/collectPanelIds'
import { isLocalLocator } from '../../../shared/runtimeLocator'
import type { ResourceLoadLifecycle } from '../../shared/resourceRequest'
import type { DockLayoutNode, PanelState } from '../../../shared/types'
import { whenItsTurn, type WaitingTier } from './loadQueue'
import { keepReadAheadFor, readChatAhead, readFileAhead } from './readAheadStore'

interface Candidate { panelId: string; tier: WaitingTier }

/** The windows of a workspace that aren't showing, in the order their content loads. */
export function unshownPanels(workspaceId: string): Candidate[] {
  const panels = useAppStore.getState().workspaces.find(workspace => workspace.id === workspaceId)?.panels ?? {}
  const zones = getWorkspaceDockStore(workspaceId)?.getState().zones
  if (!zones) return []
  const open: Candidate[] = [], hidden: Candidate[] = []
  const add = (panelId: string, tier: WaitingTier) => { (tier === 'open' ? open : hidden).push({ panelId, tier }) }
  const addCanvas = (canvasId: string, tier: WaitingTier) => {
    for (const node of Object.values(peekCanvasStoreForPanel(canvasId)?.getState().nodes ?? {})) {
      for (const panelId of collectPanelIds(node.dockLayout)) add(panelId, tier)
    }
  }
  const walk = (layout: DockLayoutNode | null | undefined, visible: boolean) => {
    if (!layout) return
    if (layout.type === 'split') { for (const child of layout.children) walk(child, visible); return }
    layout.panelIds.forEach((panelId, index) => {
      const tier = visible && index === layout.activeIndex ? 'open' : 'hidden'
      if (panels[panelId]?.type === 'canvas') addCanvas(panelId, tier)
      else if (tier === 'hidden') add(panelId, tier)
    })
  }
  for (const zone of [zones.center, zones.left, zones.right, zones.bottom]) walk(zone.layout, zone.visible || zone.position === 'center')
  const mounted = new Set([...document.querySelectorAll('[data-panel-host]')].map(host => host.getAttribute('data-panel-host')))
  return [...open, ...hidden].filter(({ panelId }) => panels[panelId] && !mounted.has(panelId))
}

const isOpen = (panelId: string) => useAppStore.getState().workspaces.some(workspace => workspace.panels[panelId])

/** One fetch into a store a workspace's panels share. */
const fetchOnce = (subscribe: (workspaceId: string, lifecycle: ResourceLoadLifecycle) => () => void, workspaceId: string) =>
  new Promise<void>((resolve, reject) => {
    let stop = () => {}
    const done = (settle: () => void) => { queueMicrotask(() => stop()); settle() }
    stop = subscribe(workspaceId, { onReady: () => done(resolve), onError: error => done(() => reject(error instanceof Error ? error : new Error(String(error)))) })
  })

/** Read what this panel shows. Nothing for a panel whose content is a running thing. */
export async function readPanelAhead(workspaceId: string, panel: PanelState): Promise<void> {
  const rootPath = useAppStore.getState().workspaces.find(workspace => workspace.id === workspaceId)?.rootPath ?? ''
  const stillWanted = () => isOpen(panel.id)
  if (panel.type === 'cateAgent') {
    await useChatsStore.getState().loadChats(rootPath)
    const chat = useChatsStore.getState().getChats(rootPath).find(candidate => isPanelChat(candidate, panel.id))
    if (!chat?.sessionFile) return
    const shown = useCodingStore.getState().panels[directAgentKey(chat.id)]
    if (shown?.transcriptLoaded || shown?.sessionReady) return
    await readChatAhead(panel.id, chat.sessionFile, workspaceId, { remote: !isLocalLocator(rootPath), stillWanted })
  } else if (panel.type === 'kanban' && panel.boardId) {
    if (!useBoardStore.getState().workspaces[workspaceId]) await fetchOnce(subscribeToBoardState, workspaceId)
  } else if (panel.type === 'map' && panel.mapId) {
    if (!useMapStore.getState().workspaces[workspaceId]) await fetchOnce(subscribeToMapState, workspaceId)
  } else if (panel.type === 'document' && panel.filePath && (panel.documentType === 'pdf' || panel.documentType === 'docx' || panel.documentType === 'image')) {
    await readFileAhead(panel.id, panel.filePath, workspaceId, 'bytes', stillWanted)
  } else if (panel.type === 'editor' && panel.filePath && !panel.diffMode && !getCachedModel(panel.filePath)) {
    await readFileAhead(panel.id, panel.filePath, workspaceId, 'text', stillWanted)
  }
}

/** Keep reading ahead, in this window, until stopped. */
export function startReadAhead(): () => void {
  /** The panels read, or tried, while not showing. One that failed says so when it is shown. */
  const done = new Set<string>()
  let leave: (() => void) | undefined
  let stopped = false
  const workspace = () => {
    const { selectedWorkspaceId, workspaces } = useAppStore.getState()
    return getWorkspaceDockStore(selectedWorkspaceId) ? selectedWorkspaceId : workspaces.find(candidate => getWorkspaceDockStore(candidate.id))?.id
  }
  const next = () => {
    const workspaceId = workspace()
    const candidate = workspaceId ? unshownPanels(workspaceId).find(({ panelId }) => !done.has(panelId)) : undefined
    return candidate && { ...candidate, workspaceId: workspaceId! }
  }
  const arm = () => {
    leave?.()
    leave = undefined
    const waiting = stopped ? undefined : next()
    if (waiting) leave = whenItsTurn(waiting.tier, run)
  }
  const run = async () => {
    leave = undefined
    const candidate = next()
    try {
      if (!candidate) return
      done.add(candidate.panelId)
      const panel = useAppStore.getState().workspaces.find(({ id }) => id === candidate.workspaceId)?.panels[candidate.panelId]
      if (panel) await readPanelAhead(candidate.workspaceId, panel)
    } catch (error) {
      log.debug('[read ahead] %O', error)
    } finally { queueMicrotask(arm) }
  }
  let settle: ReturnType<typeof setTimeout> | undefined
  const stopWatching = useAppStore.subscribe((state, previous) => {
    if (state.selectedWorkspaceId === previous.selectedWorkspaceId && openPanels(state) === openPanels(previous)) return
    keepReadAheadFor(isOpen)
    clearTimeout(settle)
    settle = setTimeout(arm, 500)
  })
  arm()
  return () => { stopped = true; clearTimeout(settle); leave?.(); stopWatching() }
}

/** Which panels are open, as one value that changes only when that does. */
function openPanels({ workspaces }: ReturnType<typeof useAppStore.getState>): string {
  return workspaces.map(workspace => Object.keys(workspace.panels).join()).join(';')
}
