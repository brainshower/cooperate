import { create } from 'zustand'
import { buildRelations, type Connection, type RelationResult, type ToolRelation } from '../lib/canvas/relations/relationModel'
import { pulseFrames } from '../canvas/relations/pulseFrames'
import { useActivePanelStore } from '../lib/activePanel'
import { useAppStore } from './appStore'
import { peekCanvasStoreForPanel } from './canvasStore'
import { useAgentOverviewStore } from './agentOverviewStore'
import { useChatsStore } from './chatsStore'
import { getActiveCanvasPanelId, getNodeDockLayout } from '../lib/workspace/canvasAccess'
import { getNodeDockStore } from '../panels/nodeDockRegistry'
import { switcherScale } from '../canvas/switcher/switcherScale'
export { PULSE_TRAVEL_MS, PULSE_FADE_MS, PULSE_LABEL_HOLD_MS, PULSE_CLOSE_MS, PULSE_RECENT_MS, type Pulse } from '../lib/canvas/relations/pulse'
import { PULSE_TRAVEL_MS, PULSE_FADE_MS, PULSE_CLOSE_MS, PULSE_RECENT_MS, type Pulse } from '../lib/canvas/relations/pulse'
/** The all-agents mode for one canvas (item 1). Null when the mode is off. */
export interface RelatedView {
  canvasPanelId: string
  workspaceId: string
  connections: Connection[]
  neverLit: Set<string>
  /** The Pi agents with a window on the canvas at the last recompute. */
  agents: Set<string>
  /** Every event id seen while the mode is on; only an unseen one pulses (A1 REQ-014 c1, c4). */
  seen: Set<string>
  pulses: Pulse[]
  toolRelations?: ToolRelation[]
  closing: boolean
}
type ActivityFields = Pick<RelatedView, 'connections' | 'neverLit' | 'agents' | 'seen' | 'pulses' | 'toolRelations'>
const EMPTY_ACTIVITY: ActivityFields = { connections: [], neverLit: new Set(), agents: new Set(), seen: new Set(), pulses: [] }

/**
 * A1 REQ-014 / REQ-015 as a step function. `next` is a fresh relation set (or null
 * for a timer tick). Every event id not seen before sends one pulse, or merges into
 * the pulse already on screen for that connection and direction. `baseline`
 * (turning on) marks the whole set seen and sends nothing; a Pi agent that enters
 * the set later has its own connections' events baselined the same way. An event
 * older than PULSE_RECENT_MS never pulses: only what is happening now does.
 */
export function advanceActivity(prev: ActivityFields, next: RelationResult | null, now: number, baseline: boolean): ActivityFields {
  let { connections, neverLit, agents, seen, pulses, toolRelations } = prev
  if (next) {
    connections = next.connections
    toolRelations = next.toolRelations
    neverLit = next.neverLit
    const entering = new Set([...next.agents].filter(id => !prev.agents.has(id)))
    agents = next.agents
    seen = new Set(prev.seen)
    pulses = [...prev.pulses]
    const owner = new Map(next.connections.map(c => [c.key, c.actorId]))
    for (const [key, list] of Object.entries(next.events)) {
      const quiet = baseline || entering.has(owner.get(key) ?? '')
      for (const event of list) {
        if (seen.has(event.id)) continue
        seen.add(event.id)
        if (quiet || (event.at !== undefined && now - event.at > PULSE_RECENT_MS)) continue
        // A1 REQ-015 c4: one pulse per connection and direction on screen; more events merge into it.
        // The connection key includes the agent, so pulses from different agents never merge.
        const index = pulses.findIndex(p => p.connectionKey === key && p.from === event.from && p.to === event.to && p.closingAt === undefined && p.expiresAt > now)
        if (index >= 0) {
          const pulse = pulses[index]
          const fadeFrom = Math.max(now, pulse.launchedAt + PULSE_TRAVEL_MS)
          pulses[index] = { ...pulse, count: pulse.count + 1, fadeFrom, expiresAt: fadeFrom + PULSE_FADE_MS }
        } else {
          pulses.push({ id: event.id, connectionKey: key, from: event.from, to: event.to, verb: event.verb, actorId: event.actorId, color: event.color, count: 1, launchedAt: now, fadeFrom: now + PULSE_TRAVEL_MS, expiresAt: now + PULSE_TRAVEL_MS + PULSE_FADE_MS })
        }
      }
    }
    // A1 REQ-015 c5: a pulse along a connection whose window closed fades out over 300 ms.
    const present = new Set(next.connections.map(c => c.key))
    pulses = pulses.map(p => p.closingAt === undefined && !present.has(p.connectionKey)
      ? { ...p, closingAt: now, expiresAt: Math.min(p.expiresAt, now + PULSE_CLOSE_MS) } : p)
  }
  pulses = pulses.filter(p => p.expiresAt > now)
  return { connections, neverLit, agents, seen, pulses, ...(toolRelations || prev.toolRelations ? { toolRelations: toolRelations ?? [] } : {}) }
}
const nextDeadline = (view: ActivityFields): number | null => view.pulses.length ? Math.min(...view.pulses.map(p => p.expiresAt)) : null
/** Item 6 (I-4): how long the hotkey's message stays, then how long it fades. */
export const NOTICE_MS = 1500
export const NOTICE_FADE_MS = 200
/** The short message after the hotkey, palette or menu changes the mode. */
export interface ActivityNotice { canvasPanelId: string; on: boolean; id: number }
interface ShowRelatedState {
  view: RelatedView | null
  notice: ActivityNotice | null
  /** Turn the mode on for this canvas (item 1). */
  open(canvasPanelId: string): void
  /** Turn the mode off, with a 150 ms fade. */
  close(): void
  toggle(canvasPanelId: string): void
}
// Subscriptions belong to the mode while it is on, never to persisted workspace state.
let closeTimer: ReturnType<typeof setTimeout> | null = null
let releaseView: (() => void) | null = null
let activityTimer: ReturnType<typeof setTimeout> | null = null
const clearActivityTimer = () => { if (activityTimer) { clearTimeout(activityTimer); activityTimer = null } }
export const useShowRelatedStore = create<ShowRelatedState>((set, get) => ({
  view: null,
  notice: null,
  open(canvasPanelId) {
    if (get().view && !get().view?.closing) return
    const canvas = peekCanvasStoreForPanel(canvasPanelId)
    const workspace = useAppStore.getState().workspaces.find(ws => ws.panels[canvasPanelId]?.type === 'canvas')
    if (!canvas || !workspace) return
    if (closeTimer) { clearTimeout(closeTimer); closeTimer = null }
    const workspaceId = workspace.id
    const derive = () => {
      const panels = useAppStore.getState().workspaces.find(ws => ws.id === workspaceId)?.panels ?? {}
      const chats = useChatsStore.getState().getChats(workspace.rootPath ?? '')
      // A chat with no host panel says nothing about where its agent is; keep main's panelId (GAP-015).
      const hosted = new Map(chats.filter(chat => chat.hostPanelId).map(chat => [chat.workerIdentity?.actorId ?? `cate-agent:${workspaceId}:cate-direct:${chat.id}`, chat.hostPanelId!]))
      return buildRelations({
        nodes: canvas.getState().nodes, panels,
        toolEvents: useAgentOverviewStore.getState().toolsByWorkspace[workspaceId],
        liveLayout: nodeId => getNodeDockLayout(canvasPanelId, nodeId),
        overviews: (useAgentOverviewStore.getState().workspaces[workspaceId] ?? []).map(overview => hosted.has(overview.actor.id)
          ? { ...overview, actor: { ...overview.actor, panelId: hosted.get(overview.actor.id) } } : overview),
      })
    }
    // Timed state changes (a fade finishing) need no new input, so the mode schedules its own next step.
    const schedule = () => {
      clearActivityTimer()
      const view = get().view
      const at = view && !view.closing && view.canvasPanelId === canvasPanelId ? nextDeadline(view) : null
      if (at === null) return
      activityTimer = setTimeout(() => {
        activityTimer = null
        const current = get().view
        if (!current || current.closing || current.canvasPanelId !== canvasPanelId) return
        set({ view: { ...current, ...advanceActivity(current, null, Date.now(), false) } })
        schedule()
      }, Math.max(0, at - Date.now()))
    }
    clearActivityTimer()
    set({ view: { canvasPanelId, workspaceId, ...advanceActivity(EMPTY_ACTIVITY, derive(), Date.now(), true), closing: false } })
    const recompute = () => {
      const view = get().view
      if (!view || view.closing || view.canvasPanelId !== canvasPanelId) return
      set({ view: { ...view, ...advanceActivity(view, derive(), Date.now(), false) } })
      schedule()
    }
    const dockListeners = new Map<string, { store: ReturnType<typeof getNodeDockStore>; release: () => void }>()
    const syncDocks = () => {
      const nodes = canvas.getState().nodes
      for (const [id, entry] of dockListeners) {
        if (!nodes[id] || getNodeDockStore(canvasPanelId, id) !== entry.store) { entry.release(); dockListeners.delete(id) }
      }
      for (const id of Object.keys(nodes)) {
        const store = getNodeDockStore(canvasPanelId, id)
        if (store && !dockListeners.has(id)) dockListeners.set(id, { store, release: store.subscribe((state, prev) => {
          if (state.zones.center.layout !== prev.zones.center.layout) recompute()
        }) })
      }
    }
    syncDocks()
    const releases = [
      useActivePanelStore.subscribe(() => { if (getActiveCanvasPanelId() !== canvasPanelId) get().close() }),
      canvas.subscribe((state, prev) => { if (state.nodes !== prev.nodes) { syncDocks(); recompute() } }),
      useAgentOverviewStore.subscribe((state, prev) => { if (state.workspaces[workspaceId] !== prev.workspaces[workspaceId] || state.toolsByWorkspace[workspaceId] !== prev.toolsByWorkspace[workspaceId]) recompute() }),
      useAppStore.subscribe((state, prev) => { if (state.selectedWorkspaceId !== prev.selectedWorkspaceId) get().close(); else if (state.workspaces !== prev.workspaces) recompute() }),
      useChatsStore.subscribe((state, prev) => { if (state.chatsByRoot !== prev.chatsByRoot) recompute() }),
    ]
    releaseView = () => { releases.forEach(release => release()); dockListeners.forEach(entry => entry.release()) }
  },
  close() {
    const view = get().view
    if (!view || view.closing) return
    const release = releaseView
    releaseView = null
    release?.()
    clearActivityTimer()
    set({ view: { ...view, closing: true } })
    closeTimer = setTimeout(() => { closeTimer = null; set({ view: null }) }, 150)
  },
  toggle(canvasPanelId) {
    if (get().view && !get().view?.closing) get().close()
    else get().open(canvasPanelId)
  },
}))

let noticeTimer: ReturnType<typeof setTimeout> | null = null
let noticeId = 0
/** Item 6 (I-4): say whether the mode is now on for this canvas. A new message
 *  replaces the last one and restarts its time. */
export function announceActivity(canvasPanelId: string): void {
  const view = useShowRelatedStore.getState().view
  const on = !!view && !view.closing && view.canvasPanelId === canvasPanelId
  const id = ++noticeId
  if (noticeTimer) clearTimeout(noticeTimer)
  useShowRelatedStore.setState({ notice: { canvasPanelId, on, id } })
  noticeTimer = setTimeout(() => {
    noticeTimer = null
    if (useShowRelatedStore.getState().notice?.id === id) useShowRelatedStore.setState({ notice: null })
  }, NOTICE_MS + NOTICE_FADE_MS)
}

/** Serializable diagnostics while the mode is on (Requirements §7.5). */
export function relationsSnapshot() {
  const view = useShowRelatedStore.getState().view
  if (!view || view.closing) return null
  const canvas = peekCanvasStoreForPanel(view.canvasPanelId)?.getState()
  return {
    canvasPanelId: view.canvasPanelId,
    scale: switcherScale(canvas?.containerSize ?? { width: 0, height: 0 }),
    connections: view.connections,
    // A1 §7.5: pulses on screen, with the route, crossings and current end points the overlay drew for each.
    pulses: view.pulses.map(pulse => {
      const frame = pulseFrames.get(pulse.id)
      return { id: pulse.id, connectionKey: pulse.connectionKey, from: pulse.from, to: pulse.to, verb: pulse.verb, actorId: pulse.actorId, color: pulse.color, count: pulse.count,
        ageMs: Date.now() - pulse.launchedAt, candidate: frame?.candidate ?? null, masked: frame?.masked ?? false, crossing: frame?.crossing ?? [], ends: frame?.ends ?? null, space: frame?.space ?? null }
    }),
  }
}

export function discardRelatedForCanvas(canvasPanelId: string): void {
  if (useShowRelatedStore.getState().view?.canvasPanelId !== canvasPanelId) return
  useShowRelatedStore.getState().close()
  if (closeTimer) { clearTimeout(closeTimer); closeTimer = null }
  useShowRelatedStore.setState({ view: null })
}
