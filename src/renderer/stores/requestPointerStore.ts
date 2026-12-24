import { create } from 'zustand'
import { advanceRequestPointers, requestPointers } from '../lib/canvas/relations/requestPointers'
import { pulseFrames } from '../canvas/relations/pulseFrames'
import { useInterruptStore } from '../interrupts/interruptStore'
import { chatFor } from '../interrupts/interruptSurface'
import { getNodeDockLayout } from '../lib/workspace/canvasAccess'
import { getNodeDockStore } from '../panels/nodeDockRegistry'
import { useAppStore } from './appStore'
import { peekCanvasStoreForPanel } from './canvasStore'
import { useChatsStore } from './chatsStore'
import type { Pulse } from './showRelatedStore'

/** Pointers from an asking agent's window to the window it asked for, per canvas.
 *  Kept whether or not Show Agent Activity is on. */
interface RequestPointerState { byCanvas: Record<string, Pulse[]> }
export const useRequestPointerStore = create<RequestPointerState>(() => ({ byCanvas: {} }))

const attached = new Map<string, () => void>()
const EMPTY: Pulse[] = []
export const canvasRequestPointers = (state: RequestPointerState, canvasPanelId: string): Pulse[] => state.byCanvas[canvasPanelId] ?? EMPTY

/** Follow one mounted canvas. Returns its release; a second attach replaces the first. */
export function attachRequestPointers(canvasPanelId: string, workspaceId: string): () => void {
  attached.get(canvasPanelId)?.()
  const canvas = peekCanvasStoreForPanel(canvasPanelId)
  if (!canvas) return () => {}
  let timer: ReturnType<typeof setTimeout> | null = null
  const put = (pulses: Pulse[]) => {
    const byCanvas = useRequestPointerStore.getState().byCanvas
    if (byCanvas[canvasPanelId] === pulses || (!pulses.length && !byCanvas[canvasPanelId]?.length)) return
    useRequestPointerStore.setState({ byCanvas: { ...byCanvas, [canvasPanelId]: pulses } })
  }
  const current = () => canvasRequestPointers(useRequestPointerStore.getState(), canvasPanelId)
  const schedule = () => {
    if (timer) { clearTimeout(timer); timer = null }
    const ends = current().map(pulse => pulse.expiresAt).filter(Number.isFinite)
    if (!ends.length) return
    timer = setTimeout(() => { timer = null; put(advanceRequestPointers(current(), null, Date.now())); schedule() }, Math.max(0, Math.min(...ends) - Date.now()))
  }
  const recompute = () => {
    const { pending, resolvedIds } = useInterruptStore.getState()
    const panels = useAppStore.getState().workspaces.find(ws => ws.id === workspaceId)?.panels ?? {}
    const next = requestPointers({ workspaceId, pending, resolvedIds, panels, nodes: canvas.getState().nodes,
      liveLayout: nodeId => getNodeDockLayout(canvasPanelId, nodeId), askerHost: record => chatFor(record)?.chat.hostPanelId })
    const prev = current()
    const advanced = advanceRequestPointers(prev, next, Date.now())
    put(advanced.length === prev.length && advanced.every((pulse, i) => pulse === prev[i]) ? prev : advanced)
    schedule()
  }
  // A window moved into or out of a node changes that node's dock layout only.
  const docks = new Map<string, { store: ReturnType<typeof getNodeDockStore>; release: () => void }>()
  const syncDocks = () => {
    const nodes = canvas.getState().nodes
    for (const [id, entry] of docks) if (!nodes[id] || getNodeDockStore(canvasPanelId, id) !== entry.store) { entry.release(); docks.delete(id) }
    for (const id of Object.keys(nodes)) {
      const store = getNodeDockStore(canvasPanelId, id)
      if (store && !docks.has(id)) docks.set(id, { store, release: store.subscribe((state, prev) => { if (state.zones.center.layout !== prev.zones.center.layout) recompute() }) })
    }
  }
  syncDocks()
  const releases = [
    useInterruptStore.subscribe((state, prev) => { if (state.pending !== prev.pending || state.resolvedIds !== prev.resolvedIds) recompute() }),
    canvas.subscribe((state, prev) => { if (state.nodes !== prev.nodes) { syncDocks(); recompute() } }),
    useAppStore.subscribe((state, prev) => { if (state.workspaces !== prev.workspaces) recompute() }),
    useChatsStore.subscribe((state, prev) => { if (state.chatsByRoot !== prev.chatsByRoot) recompute() }),
  ]
  recompute()
  const release = () => {
    if (attached.get(canvasPanelId) !== release) return
    attached.delete(canvasPanelId)
    releases.forEach(stop => stop()); docks.forEach(entry => entry.release()); docks.clear()
    if (timer) { clearTimeout(timer); timer = null }
    const { [canvasPanelId]: _gone, ...rest } = useRequestPointerStore.getState().byCanvas
    useRequestPointerStore.setState({ byCanvas: rest })
  }
  attached.set(canvasPanelId, release)
  return release
}

/** Serializable diagnostics: the pointers on each canvas and where the overlay drew them. */
export function requestPointerSnapshot() {
  return Object.fromEntries(Object.entries(useRequestPointerStore.getState().byCanvas).map(([canvasPanelId, pulses]) => [canvasPanelId,
    pulses.map(pulse => ({ id: pulse.id, from: pulse.from, to: pulse.to, actorId: pulse.actorId, color: pulse.color, held: !Number.isFinite(pulse.expiresAt),
      closing: pulse.closingAt !== undefined, ageMs: Date.now() - pulse.launchedAt, ends: pulseFrames.get(pulse.id)?.ends ?? null }))]))
}
