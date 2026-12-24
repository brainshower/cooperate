import type { ToolCallEvent } from '../../../../shared/externalTools/types'
import type { AccessEvent, AgentOverview, AgentRef, SubAgentSummary } from '../../../../shared/agentOverview'
import type { CanvasNodeId, CanvasNodeState, DockLayoutNode, PanelState } from '../../../../shared/types'
import { actorColor } from '../../../../shared/colors'
import { collectPanelIds } from '../../../../shared/collectPanelIds'
import { parseLocator } from '../../../../shared/runtimeLocator'

export type RelationVerb = 'read' | 'wrote' | 'drove' | 'spawned' | 'returned' | 'owns' | 'opened'
export interface Connection {
  /** One per (agent, agent window, other window): two agents, or two chats in one
   *  window, never share a connection. */
  key: string
  kind: 'access' | 'spawn' | 'owns' | 'opened' | 'tool'
  /** The agent whose relation this is; for a spawn, the parent. */
  actorId: string
  agentNodeId: CanvasNodeId
  otherNodeId: CanvasNodeId
  heads: { agent: boolean; other: boolean }
  verbs: RelationVerb[]
  count: number
  /** Activity in flight now (REQ-014). */
  live: boolean
}
/** One discrete piece of activity along a connection, which sends one comet pulse
 *  (Amendment A1, REQ-014). `from` is where information came from, `to` where it went. */
export interface RelationEvent {
  /** Stable across pushes: `${actorId}|${entryKey}|${at}|${kind}`, `spawn:${parent}>${child}` or `return:${parent}>${child}`. */
  id: string
  verb: 'read' | 'wrote' | 'drove' | 'spawned' | 'returned'
  from: CanvasNodeId
  to: CanvasNodeId
  /** The agent that acted: the reader or writer; for a spawn the parent; for a return the sub-agent. */
  actorId: string
  color: string
  /** When it happened (ms), when known: an access's recorded time, or a spawn's start. */
  at?: number
}
export interface RelationInput {
  nodes: Record<CanvasNodeId, CanvasNodeState>
  liveLayout: (nodeId: CanvasNodeId) => DockLayoutNode | null
  panels: Record<string, PanelState>
  overviews: AgentOverview[]
  toolEvents?: readonly ToolCallEvent[]
}

/** Workspace inputs already select the runtime; file identity is the decoded path. */
export function sameFile(a: string, b: string): boolean {
  return parseLocator(a).path === parseLocator(b).path
}

/** The end of a voice conversation's connections and pulses: the voice point on
 *  the Voice sidebar (item 3, V-2), not a canvas window. */
export const VOICE_END = 'voice' as CanvasNodeId
export const isVoiceEnd = (id: CanvasNodeId): boolean => id === VOICE_END

export const toolEnd = (toolId: string, actorId: string) => `tool:${toolId}:${actorId}` as CanvasNodeId

export interface ToolRelation {
  end: CanvasNodeId
  source: CanvasNodeId
  events: ToolCallEvent[]
}

const timeOf = (iso: string | undefined): { at?: number } => {
  const at = iso ? Date.parse(iso) : NaN
  return Number.isFinite(at) ? { at } : {}
}
const isActor = (id: string): boolean => !id.startsWith('human:') && id !== 'creator'
const isWrite = (kind: string): boolean => ['write', 'edit', 'deleted', 'delete', 'rename'].includes(kind)

export interface RelationResult {
  /** Ids of the Pi agents with a window on the canvas, so a newcomer's past work can be baselined. */
  agents: Set<string>
  connections: Connection[]
  /** Keys of connections that never light (REQ-014 c4): owns, opened, and every
   *  connection with a terminal-hosted agent at either end, which records no activity. */
  neverLit: Set<string>
  /** Connection key → the events behind it (A1 REQ-014). Never-lit connections have none. */
  events: Record<string, RelationEvent[]>
  toolRelations?: ToolRelation[]
}

/** Each workspace panel docked in a canvas node, to that node's id, read from each
 *  node's live dock layout. A panel in the tab area has no entry. */
export function panelNodeMap(input: Pick<RelationInput, 'nodes' | 'liveLayout' | 'panels'>): Map<string, CanvasNodeId> {
  const panelNodes = new Map<string, CanvasNodeId>()
  for (const id of Object.keys(input.nodes)) {
    for (const panelId of collectPanelIds(input.liveLayout(id))) {
      if (input.panels[panelId]) panelNodes.set(panelId, id)
    }
  }
  return panelNodes
}

/** Pure relation projection for every Pi agent with a window on the canvas, and
 *  every active voice conversation (whose end is `VOICE_END`). The
 *  caller supplies current workspace and canvas state; selection plays no part. */
export function buildRelations(input: RelationInput): RelationResult {
  const panelNodes = panelNodeMap(input)
  const refs = new Map<string, AgentRef>()
  for (const overview of input.overviews) {
    for (const sub of overview.subAgents) refs.set(sub.actor.id, sub.actor)
  }
  for (const overview of input.overviews) {
    const actor = overview.actor
    refs.set(actor.id, { ...actor, panelId: actor.panelId ?? refs.get(actor.id)?.panelId })
  }
  const agentNode = (id: string): CanvasNodeId | undefined => {
    if (!isActor(id)) return undefined
    // V-1: an active voice conversation is an agent whose end is the voice point.
    if (refs.get(id)?.voice) return VOICE_END
    const panelId = refs.get(id)?.activityPanelId ?? refs.get(id)?.panelId
    return panelId ? panelNodes.get(panelId) : undefined
  }
  const colorOf = (id: string): string => actorColor(refs.get(id))
  // D-1, D-10: every Pi agent whose window (any tab of it) is on this canvas, and every active voice conversation (V-1).
  const agents = input.overviews.filter(o => refs.get(o.actor.id)?.host === 'pi' && !!agentNode(o.actor.id))
  interface Pair { connection: Connection; accessPanels: Set<string>; passivePanels: Set<string>; events: Map<string, RelationEvent>; read: boolean; write: boolean; driven: boolean; passive: 'owns' | 'opened' }
  const pairs = new Map<string, Pair>()
  const spawnConnections = new Map<string, Connection>()
  const spawnEvents = new Map<string, RelationEvent[]>()
  const quietSpawns = new Set<string>()
  const add = (actorId: string, panelId: string, kind: 'access' | 'owns' | 'opened', kinds: string[] = [], live?: string, entry?: string, history: AccessEvent[] = []): void => {
    const agentNodeId = agentNode(actorId)
    const otherNodeId = panelNodes.get(panelId)
    if (!agentNodeId || !otherNodeId || agentNodeId === otherNodeId) return
    const key = `${actorId}|${agentNodeId}->${otherNodeId}`
    let pair = pairs.get(key)
    if (!pair) {
      pair = { connection: { key, kind, actorId, agentNodeId, otherNodeId, heads: { agent: false, other: false }, verbs: [], count: 0, live: false }, accessPanels: new Set(), passivePanels: new Set(), events: new Map(), read: false, write: false, driven: false, passive: kind === 'access' ? 'opened' : kind }
      pairs.set(key, pair)
    }
    (kind === 'access' ? pair.accessPanels : pair.passivePanels).add(panelId)
    if (kind === 'access') {
      // A1 REQ-014 c1: each recorded access is one event, travelling the way information moved.
      const drives = ['browser', 'terminal'].includes(input.panels[panelId].type)
      const color = colorOf(actorId)
      for (const event of history) {
        if (event.kind === 'close') continue
        const read = event.kind === 'read'
        const id = `${actorId}|${entry ?? panelId}|${event.at}|${event.kind}`
        pair.events.set(id, { id, verb: read ? 'read' : drives ? 'drove' : 'wrote', from: read ? otherNodeId : agentNodeId, to: read ? agentNodeId : otherNodeId, actorId, color, ...timeOf(event.at) })
      }
      pair.read ||= kinds.includes('read')
      pair.write ||= kinds.some(isWrite)
      pair.driven ||= kinds.some(isWrite) && drives
      pair.connection.live ||= !!live
    } else if (kind === 'owns') pair.passive = 'owns'
  }
  const spawn = (parentId: string, sub: Pick<SubAgentSummary, 'actor' | 'status' | 'returnEvent' | 'result' | 'startedAt'>): void => {
    const agentNodeId = agentNode(parentId); const otherNodeId = agentNode(sub.actor.id)
    if (!agentNodeId || !otherNodeId || agentNodeId === otherNodeId) return
    const returned = !!(sub.returnEvent || sub.result)
    const key = `spawn:${parentId}|${agentNodeId}->${otherNodeId}`
    const previous = spawnConnections.get(key)
    const hasReturned = returned || !!previous?.heads.agent
    // A terminal-hosted agent at either end records no activity, so the spawn never lights (REQ-014 c4, GAP-024).
    // refs holds every sub-agent's summary actor (overridden by its own overview's), so a
    // worker known only from its parent's summary still has its host here (GAP-039).
    const pi = refs.get(parentId)?.host === 'pi' && refs.get(sub.actor.id)?.host === 'pi'
    // Lit only while the sub-agent works (REQ-014 c2).
    const live = sub.status === 'working' && pi
    if (pi) quietSpawns.delete(key); else if (!previous || quietSpawns.has(key)) quietSpawns.add(key)
    spawnConnections.set(key, { key, kind: 'spawn', actorId: parentId, agentNodeId, otherNodeId, heads: { agent: hasReturned, other: true }, verbs: hasReturned ? ['spawned', 'returned'] : ['spawned'], count: 1, live: live || !!previous?.live })
    // A1 REQ-014 c2, c3: a spawn is one event parent → child, in the parent's colour; its return one event back, in the child's.
    if (!pi) return
    const pair = `${parentId}>${sub.actor.id}`
    const list = spawnEvents.get(key) ?? []
    list.push({ id: `spawn:${pair}`, verb: 'spawned', from: agentNodeId, to: otherNodeId, actorId: parentId, color: colorOf(parentId), ...timeOf(sub.startedAt) })
    if (returned) list.push({ id: `return:${pair}`, verb: 'returned', from: otherNodeId, to: agentNodeId, actorId: sub.actor.id, color: colorOf(sub.actor.id) })
    spawnEvents.set(key, list)
  }
  const filePanels = (path: string): string[] => [...panelNodes.keys()].filter(id => {
    const p = input.panels[id]
    return (p.type === 'editor' || p.type === 'document') && !!p.filePath && sameFile(path, p.filePath)
  })
  // REQ-009 c2, for each agent alone: its own access, owns, opened and spawns.
  for (const overview of agents) {
    const actorId = overview.actor.id
    for (const entry of overview.resources) {
      const resolved = new Set<string>()
      if (entry.key.startsWith('panel:')) {
        const id = entry.panelId ?? entry.key.slice(6)
        if (panelNodes.has(id)) resolved.add(id)
      } else if (entry.key.startsWith('board:') || entry.key.startsWith('map:')) {
        const board = entry.key.startsWith('board:'); const id = entry.key.slice(board ? 6 : 4)
        for (const panelId of panelNodes.keys()) if ((board ? input.panels[panelId].boardId : input.panels[panelId].mapId) === id) resolved.add(panelId)
      }
      else if (entry.key.startsWith('artifact:') || entry.key.startsWith('instance:')) {
        const artifact = entry.key.startsWith('artifact:'); const id = entry.key.slice(9)
        for (const panelId of panelNodes.keys()) if ((artifact ? input.panels[panelId].artifactId : input.panels[panelId].extensionItemId) === id) resolved.add(panelId)
      }
      if (entry.filePath) filePanels(entry.filePath).forEach(id => resolved.add(id))
      for (const id of resolved) add(actorId, id, 'access', [entry.access, ...entry.history.map(h => h.kind)], entry.live, entry.key, entry.history)
    }
    for (const entry of overview.files) for (const id of filePanels(entry.path)) add(actorId, id, 'access', [entry.marker, ...entry.history.map(h => h.kind)], entry.live, `file:${entry.path}`, entry.history)
    for (const id of panelNodes.keys()) {
      const panel = input.panels[id]
      if (panel.owner === actorId) add(actorId, id, 'owns')
      if (panel.creatorActorId === actorId) add(actorId, id, 'opened')
    }
    for (const sub of overview.subAgents) spawn(actorId, sub)
  }
  const neverLit = new Set<string>(quietSpawns)
  const events: Record<string, RelationEvent[]> = {}
  const connections = [...pairs.values()].map(pair => {
    const c = pair.connection
    if (pair.events.size) events[c.key] = [...pair.events.values()]
    c.count = pair.read || pair.write ? pair.accessPanels.size : pair.passivePanels.size
    if (pair.read || pair.write) {
      c.kind = 'access'
      c.heads = { agent: pair.read, other: pair.write }
      c.verbs = [...(pair.read ? ['read' as const] : []), ...(pair.write ? [pair.driven ? 'drove' as const : 'wrote' as const] : [])]
    } else {
      c.kind = pair.passive; c.verbs = [pair.passive]
      c.heads.other = true
    }
    if (c.kind !== 'access') { neverLit.add(c.key); c.live = false }
    return c
  }).concat([...spawnConnections.values()]).sort((a, b) => a.key.localeCompare(b.key))
  for (const [key, list] of spawnEvents) events[key] = list
  // A1 REQ-014 c6: what never lit never pulses.
  for (const key of neverLit) delete events[key]
  const tools = new Map<string, ToolRelation>()
  for (const event of input.toolEvents ?? []) {
    const actor = refs.get(event.actorId)
    const panelId = actor?.activityPanelId ?? actor?.panelId ?? event.panelId
    const source = panelNodes.get(panelId)
    if (!source || refs.get(event.actorId)?.voice) continue
    const end = toolEnd(event.toolId, event.actorId)
    let relation = tools.get(end)
    if (!relation) tools.set(end, relation = { end, source, events: [] })
    relation.events.push(event)
  }
  for (const relation of tools.values()) {
    const key = `${relation.source}->${relation.end}`
    const last = relation.events.at(-1)!
    connections.push({ key, kind: 'tool', actorId: last.actorId, agentNodeId: relation.source, otherNodeId: relation.end,
      heads: { agent: true, other: true }, verbs: [], count: new Set(relation.events.map(event => event.id)).size,
      live: !['end', 'failed'].includes(last.phase) })
  }
  return { agents: new Set(agents.map(o => o.actor.id)), connections, neverLit, events,
    ...(tools.size ? { toolRelations: [...tools.values()] } : {}) }
}
