import { afterEach, beforeEach, expect, vi, test } from 'vitest'
vi.mock('../lib/terminal/terminalRegistry', () => ({ terminalRegistry: { release: vi.fn(), entries: () => [] } }))
import { useAppStore } from './appStore'
import { getOrCreateCanvasStoreForPanel, releaseCanvasStoreForPanel } from './canvasStore'
import { useAgentOverviewStore } from './agentOverviewStore'
import { useCateAgentStore } from '../../agent/renderer/agentChatStore'
import { useChatsStore } from './chatsStore'
import { getOrCreateNodeDockStore, unregisterNodeDockStore } from '../panels/nodeDockRegistry'
import { useActivePanelStore } from '../lib/activePanel'
import { PULSE_CLOSE_MS, PULSE_FADE_MS, PULSE_RECENT_MS, PULSE_TRAVEL_MS, useShowRelatedStore } from './showRelatedStore'
import type { AgentOverview } from '../../shared/agentOverview'
import type { PanelState } from '../../shared/types'
import { VOICE_END } from '../lib/canvas/relations/relationModel'

let canvas: ReturnType<typeof getOrCreateCanvasStoreForPanel>
const panel = (id: string, type: PanelState['type'] = 'editor'): PanelState => ({ id, type, title: id, isDirty: false, owner: null, creatorActorId: 'human:test' })
function overview(id = 'a', resource = 'resource', panelId: string | null = 'agent'): AgentOverview {
  return { actor: { id, name: id, host: 'pi', workspaceId: 'ws', panelId: panelId ?? undefined, color: `#${id}` }, status: 'idle', goal: null, activity: null, activityKind: null, since: '', stalled: false,
    stats: { models: [], messages: { user: 0, agent: 0 }, toolCalls: 0, startedAt: '' }, subAgents: [], files: [],
    resources: [{ key: `panel:${resource}`, panelId: resource, type: 'editor', name: resource, access: 'read', open: true, lastAt: '', history: [] }] }
}
const keys = () => useShowRelatedStore.getState().view?.connections.map(c => c.key)
const node = (id: string, x: number, y = 0) => ({ id, origin: { x, y }, size: { width: 400, height: 300 }, zOrder: 0, creationIndex: 0, dockLayout: { type: 'tabs' as const, id: `tabs-${id}`, panelIds: [id], activeIndex: 0 } })
beforeEach(() => {
  vi.useFakeTimers()
  useActivePanelStore.setState({ activePanelId: 'canvas' })
  vi.stubGlobal('window', Object.assign(new EventTarget(), { electronAPI: {} }))
  canvas = getOrCreateCanvasStoreForPanel('canvas')
  const panels = { canvas: panel('canvas', 'canvas'), agent: panel('agent', 'terminal'), resource: panel('resource'), other: panel('other'), blank: panel('blank') }
  useAppStore.setState({ selectedWorkspaceId: 'ws', workspaces: [{ id: 'ws', name: 'Test', color: '', rootPath: '/test', panels } as never] })
  const nodes = Object.fromEntries(['agent', 'resource', 'other'].map((id, i) => [id, { ...node(id, i * 500), zOrder: i, creationIndex: i }]))
  canvas.setState({ nodes, selection: ['agent'], selectionActive: false })
  useAgentOverviewStore.getState().put('ws', [overview()])
  useCateAgentStore.setState({ activeChatByPanel: {} })
  useChatsStore.setState({ chatsByRoot: {} })
})
afterEach(() => {
  useShowRelatedStore.getState().close(); vi.advanceTimersByTime(150)
  unregisterNodeDockStore('canvas', 'agent')
  releaseCanvasStoreForPanel('canvas')
  vi.runOnlyPendingTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
const pulses = () => useShowRelatedStore.getState().view!.pulses
const connection = (key: string) => useShowRelatedStore.getState().view?.connections.find(c => c.key === key)
/** The agent's one resource with these accesses in its history (newest first, as main records them). */
function accessed(...events: Array<['read' | 'write' | 'edit' | 'close', string]>): AgentOverview {
  const o = overview()
  o.resources[0].history = events.map(([kind, at]) => ({ kind, at, via: { tool: 'read' } }))
  return o
}
function withSubAgent(changes: Partial<AgentOverview['subAgents'][number]> = {}): AgentOverview[] {
  const child = { ...overview('b'), actor: { ...overview('b').actor, panelId: 'other', parentId: 'a' }, resources: [] }
  const parent = { ...overview(), resources: [], subAgents: [{ actor: child.actor, status: 'idle' as const, goal: null, activity: null, activityKind: null, since: '', startedAt: '', stalled: false, windowOpen: true, canReopen: false, ...changes }] }
  return [parent, child]
}

test('T-U-012 / A-U-01 turning on, and off, changes no selection, active panel, keyboard focus, z-order, geometry or camera', () => {
  const input = Object.assign(new EventTarget(), { focus: vi.fn() })
  vi.stubGlobal('document', { activeElement: input })
  const before = canvas.getState()
  const appBefore = useAppStore.getState()
  const activeBefore = useActivePanelStore.getState()
  useShowRelatedStore.getState().open('canvas')
  expect(useShowRelatedStore.getState().view).toMatchObject({ canvasPanelId: 'canvas', closing: false })
  expect(canvas.getState()).toBe(before)
  expect(useAppStore.getState()).toBe(appBefore)
  expect(useActivePanelStore.getState()).toBe(activeBefore)
  useShowRelatedStore.getState().toggle('canvas'); vi.advanceTimersByTime(150)
  expect(useShowRelatedStore.getState().view).toBeNull()
  expect(canvas.getState()).toBe(before)
  expect(useActivePanelStore.getState()).toBe(activeBefore)
  expect(document.activeElement).toBe(input)
  expect(input.focus).not.toHaveBeenCalled()
})
test('T-U-038 creatorActorId changes recompute', () => {
  useAgentOverviewStore.getState().put('ws', [{ ...overview(), resources: [] }])
  useShowRelatedStore.getState().open('canvas')
  expect(keys()).toStrictEqual([])
  const ws = useAppStore.getState().workspaces[0]
  useAppStore.setState({ workspaces: [{ ...ws, panels: { ...ws.panels, resource: { ...ws.panels.resource, creatorActorId: 'a' } } }] })
  expect(useShowRelatedStore.getState().view?.connections[0].verbs).toStrictEqual(['opened'])
})
test('T-U-038 window add and removal update the relation set', () => {
  const resourceNode = canvas.getState().nodes.resource
  canvas.setState(({ nodes: { resource: _resource, ...nodes } }) => ({ nodes }))
  useShowRelatedStore.getState().open('canvas')
  expect(keys()).toStrictEqual([])
  canvas.setState(s => ({ nodes: { ...s.nodes, resource: resourceNode } }))
  expect(keys()).toStrictEqual(['a|agent->resource'])
  canvas.setState(({ nodes: { resource: _resource, ...nodes } }) => ({ nodes }))
  expect(keys()).toStrictEqual([])
})
test('T-U-038 hosted chat identity change recomputes without an overview push', () => {
  const ws = useAppStore.getState().workspaces[0]
  useAppStore.setState({ workspaces: [{ ...ws, panels: { ...ws.panels, agent: panel('agent', 'cateAgent') } }] })
  useAgentOverviewStore.getState().put('ws', [overview('worker', 'resource', null)])
  useShowRelatedStore.getState().open('canvas')
  expect(keys()).toStrictEqual([])
  useChatsStore.setState({ chatsByRoot: { '/test': [{ id: 'A', hostPanelId: 'agent', workerIdentity: { actorId: 'worker' } } as never] } })
  expect(keys()).toStrictEqual(['worker|agent->resource'])
})
test('T-U-038 overview pushes, owner changes and live tab changes recompute; listeners release exactly once', () => {
  const dock = getOrCreateNodeDockStore('canvas', 'agent', canvas.getState().nodes.agent.dockLayout)
  useShowRelatedStore.getState().open('canvas')
  useAgentOverviewStore.getState().put('ws', [overview('a', 'other')])
  expect(keys()).toStrictEqual(['a|agent->other'])
  const ws = useAppStore.getState().workspaces[0]
  useAppStore.setState({ workspaces: [{ ...ws, panels: { ...ws.panels, resource: { ...ws.panels.resource, owner: 'a' } } }] })
  expect(keys()).toContain('a|agent->resource')
  // The agent's tab leaves its window: the window no longer holds an agent.
  dock.setState(s => ({ zones: { ...s.zones, center: { ...s.zones.center, layout: { type: 'tabs', id: 'tabs-agent', panelIds: ['blank'], activeIndex: 0 } } } }))
  expect(keys()).toStrictEqual([])
  useShowRelatedStore.getState().close(); vi.advanceTimersByTime(150)
  useShowRelatedStore.getState().close(); vi.advanceTimersByTime(150)
  useAgentOverviewStore.getState().put('ws', [overview()])
  expect(useShowRelatedStore.getState().view).toBeNull()
})
test('T-U-038 background hosted chat added to a window resolves its resource without changing active chat', () => {
  const ws = useAppStore.getState().workspaces[0]
  useAppStore.setState({ workspaces: [{ ...ws, panels: { ...ws.panels, agent: panel('agent', 'cateAgent') } }] })
  useCateAgentStore.getState().setPanelActiveChat('agent', 'A')
  useAgentOverviewStore.getState().put('ws', [overview('cate-agent:ws:cate-direct:B', 'resource', null)])
  useShowRelatedStore.getState().open('canvas')
  expect(keys()).toStrictEqual([])
  useChatsStore.setState({ chatsByRoot: { '/test': [{ id: 'B', hostPanelId: 'agent' } as never] } })
  expect(keys()).toStrictEqual(['cate-agent:ws:cate-direct:B|agent->resource'])
  expect(useCateAgentStore.getState().activeChatByPanel.agent).toBe('A')
})
test('T-U-038 a hosted chat with no host panel keeps the panelId main reported', () => {
  useAgentOverviewStore.getState().put('ws', [overview('cate-agent:ws:cate-direct:A')])
  useChatsStore.setState({ chatsByRoot: { '/test': [{ id: 'A' } as never] } })
  useShowRelatedStore.getState().open('canvas')
  expect(keys()).toStrictEqual(['cate-agent:ws:cate-direct:A|agent->resource'])
})
test('T-U-015 / A-U-14 turning on, relations forming, windows moving and turning off never move the camera, with agents off screen', () => {
  const animateCameraTo = vi.fn(), animateZoomTo = vi.fn(), animateViewportTo = vi.fn()
  canvas.setState(s => ({ animateCameraTo, animateZoomTo, animateViewportTo, containerSize: { width: 1200, height: 760 }, zoomLevel: 1, viewportOffset: { x: 0, y: 0 },
    nodes: { ...s.nodes, agent: { ...s.nodes.agent, origin: { x: 9000, y: 9000 } }, resource: { ...s.nodes.resource, origin: { x: -9000, y: 0 } } } }))
  useShowRelatedStore.getState().open('canvas')
  canvas.setState(s => ({ nodes: { ...s.nodes, other: { ...s.nodes.other, origin: { x: 8000, y: 0 } } } }))
  useAgentOverviewStore.getState().put('ws', [accessed(['write', 'w1'])])
  expect(pulses()).toHaveLength(1)
  useShowRelatedStore.getState().close(); vi.advanceTimersByTime(150)
  for (const move of [animateCameraTo, animateZoomTo, animateViewportTo]) expect(move).not.toHaveBeenCalled()
  expect(canvas.getState()).toMatchObject({ zoomLevel: 1, viewportOffset: { x: 0, y: 0 } })
})
test('T-U-018 the mode stays on when a Pi window or another window closes; a workspace switch or a change of canvas turns it off', () => {
  for (const reason of ['workspace', 'canvas'] as const) {
    useShowRelatedStore.getState().open('canvas')
    canvas.setState(({ nodes: { resource: _removed, agent: _agent, ...nodes } }) => ({ nodes }))
    expect(useShowRelatedStore.getState().view?.closing).toBe(false)
    if (reason === 'workspace') useAppStore.setState({ selectedWorkspaceId: 'other' })
    if (reason === 'canvas') { getOrCreateCanvasStoreForPanel('second'); useActivePanelStore.setState({ activePanelId: 'second' }) }
    expect(useShowRelatedStore.getState().view?.closing).toBe(true)
    vi.advanceTimersByTime(150)
    expect(useShowRelatedStore.getState().view).toBeNull()
    releaseCanvasStoreForPanel('second')
    useAppStore.setState({ selectedWorkspaceId: 'ws' }); useActivePanelStore.setState({ activePanelId: 'canvas' })
  }
})
test('T-U-019 closing releases every store subscription once and adds no window listeners', () => {
  const stores = [canvas, useAgentOverviewStore, useAppStore, useActivePanelStore, useChatsStore]
  const releases: ReturnType<typeof vi.fn>[] = []
  const spies = stores.map(store => {
    const subscribe = store.subscribe.bind(store)
    return vi.spyOn(store, 'subscribe').mockImplementation(((listener: never) => {
      const off = vi.fn(subscribe(listener)); releases.push(off); return off
    }) as never)
  })
  const added = vi.spyOn(window, 'addEventListener')
  useShowRelatedStore.getState().open('canvas')
  expect(releases.length).toBeGreaterThanOrEqual(5)
  expect(added).not.toHaveBeenCalled()
  useShowRelatedStore.getState().close()
  vi.advanceTimersByTime(150)
  expect(releases.every(off => off.mock.calls.length === 1)).toBe(true)
  spies.forEach(spy => spy.mockRestore())
})
test('T-U-019 the closing fade keeps the view for exactly 150 ms (REQ-006 c7)', () => {
  useShowRelatedStore.getState().open('canvas')
  useShowRelatedStore.getState().close()
  vi.advanceTimersByTime(149)
  expect(useShowRelatedStore.getState().view?.closing).toBe(true)
  vi.advanceTimersByTime(1)
  expect(useShowRelatedStore.getState().view).toBeNull()
})
test('T-U-053 a returnEvent appearing while on sends one returned pulse child → parent, once, in the child\'s colour', () => {
  useAgentOverviewStore.getState().put('ws', withSubAgent())
  useShowRelatedStore.getState().open('canvas')
  expect(pulses()).toStrictEqual([])
  useAgentOverviewStore.getState().put('ws', withSubAgent({ returnEvent: { entryId: 'r1' } }))
  expect(connection('spawn:a|agent->other')).toMatchObject({ verbs: ['spawned', 'returned'], heads: { agent: true, other: true } })
  expect(pulses()).toMatchObject([{ connectionKey: 'spawn:a|agent->other', verb: 'returned', from: 'other', to: 'agent', count: 1, actorId: 'b', color: '#b' }])
  useAgentOverviewStore.getState().put('ws', withSubAgent({ returnEvent: { entryId: 'r1' }, goal: 'unchanged relation' }))
  expect(pulses()).toHaveLength(1)
  expect(pulses()[0].count).toBe(1)
})
test('T-U-053 nothing pulses on turning on; a spawn forming while on sends spawned parent → child; passive relations and relations without new history never pulse', () => {
  useAgentOverviewStore.getState().put('ws', [accessed(['read', '2026-11-02T10:00:00Z'])])
  useShowRelatedStore.getState().open('canvas')
  expect(pulses()).toStrictEqual([])
  const [parent, child] = withSubAgent({ status: 'working' })
  useAgentOverviewStore.getState().put('ws', [{ ...parent, resources: accessed(['read', '2026-11-02T10:00:00Z']).resources }, child])
  expect(pulses()).toMatchObject([{ connectionKey: 'spawn:a|agent->other', verb: 'spawned', from: 'agent', to: 'other' }])
  useAgentOverviewStore.getState().put('ws', [{ ...parent, goal: 'still working', resources: accessed(['read', '2026-11-02T10:00:00Z']).resources }, child])
  expect(pulses()).toHaveLength(1)
  const ws = useAppStore.getState().workspaces[0]
  useAppStore.setState({ workspaces: [{ ...ws, panels: { ...ws.panels, blank: { ...ws.panels.blank, owner: 'a' } } }] })
  canvas.setState(s => ({ nodes: { ...s.nodes, blank: node('blank', 0, 900) } }))
  expect(connection('a|agent->blank')?.kind).toBe('owns')
  expect(pulses().map(p => p.connectionKey)).toStrictEqual(['spawn:a|agent->other'])
})
test('T-U-053 a live call that stays in flight sends nothing after its event; a tab moved between windows sends nothing', () => {
  useShowRelatedStore.getState().open('canvas')
  const o = accessed(['read', new Date().toISOString()])
  o.resources[0].live = 'read'
  useAgentOverviewStore.getState().put('ws', [o])
  expect(pulses()).toHaveLength(1)
  useAgentOverviewStore.getState().put('ws', [{ ...o, goal: 'still reading' }])
  vi.advanceTimersByTime(1000)
  useAgentOverviewStore.getState().put('ws', [{ ...o, goal: 'still reading, later' }])
  expect(pulses()).toHaveLength(1)
  expect(pulses()[0].count).toBe(1)
  canvas.setState(s => ({ nodes: { ...s.nodes, other: { ...s.nodes.other, dockLayout: { type: 'tabs' as const, id: 'tabs-other', panelIds: ['other', 'resource'], activeIndex: 1 } }, resource: { ...s.nodes.resource, dockLayout: { type: 'tabs' as const, id: 'tabs-resource', panelIds: ['blank'], activeIndex: 0 } } } }))
  expect(pulses()).toHaveLength(1)
})
test('T-U-052 / T-U-054 / A-U-07 each access kind pulses its own way with the agent\'s id and colour; repeats from one agent merge; another agent\'s does not; 900 ms travel, gone at 3400 ms', () => {
  useShowRelatedStore.getState().open('canvas')
  const t0 = Date.now()
  useAgentOverviewStore.getState().put('ws', [accessed(['read', 'r1'])])
  expect(pulses()).toMatchObject([{ verb: 'read', from: 'resource', to: 'agent', actorId: 'a', color: '#a', count: 1, launchedAt: t0, fadeFrom: t0 + PULSE_TRAVEL_MS, expiresAt: t0 + PULSE_TRAVEL_MS + PULSE_FADE_MS }])
  vi.advanceTimersByTime(100); useAgentOverviewStore.getState().put('ws', [accessed(['read', 'r2'], ['read', 'r1'])])
  vi.advanceTimersByTime(100); useAgentOverviewStore.getState().put('ws', [accessed(['write', 'w1'], ['read', 'r2'], ['read', 'r1'])])
  vi.advanceTimersByTime(100); useAgentOverviewStore.getState().put('ws', [accessed(['read', 'r3'], ['write', 'w1'], ['read', 'r2'], ['read', 'r1'])])
  expect(pulses().map(p => [p.verb, p.from, p.to, p.count])).toStrictEqual([['read', 'resource', 'agent', 3], ['wrote', 'agent', 'resource', 1]])
  expect(pulses()[0].fadeFrom).toBe(t0 + PULSE_TRAVEL_MS)
  vi.advanceTimersByTime(1500)
  const later = () => accessed(['read', 'r4'], ['read', 'r3'], ['write', 'w1'], ['read', 'r2'], ['read', 'r1'])
  useAgentOverviewStore.getState().put('ws', [later()])
  expect(pulses()[0]).toMatchObject({ count: 4, fadeFrom: t0 + 1800, expiresAt: t0 + 1800 + PULSE_FADE_MS })
  // The same verb from another agent in the same window, on the same window pair: its own pulse.
  // (It joins the set first: an agent's existing work on joining is not new.)
  useAgentOverviewStore.getState().put('ws', [later(), overview('c')])
  const other = { ...overview('c'), resources: [{ ...overview('c').resources[0], history: [{ kind: 'read' as const, at: 'c1', via: { tool: 'read' } }] }] }
  useAgentOverviewStore.getState().put('ws', [later(), other])
  expect(pulses().filter(p => p.verb === 'read').map(p => [p.actorId, p.color, p.count])).toStrictEqual([['a', '#a', 4], ['c', '#c', 1]])
  useAgentOverviewStore.getState().put('ws', [accessed(['close', 'c1'], ['read', 'r4'], ['read', 'r3'], ['write', 'w1'], ['read', 'r2'], ['read', 'r1']), other])
  expect(pulses()).toHaveLength(3)
  vi.advanceTimersByTime(t0 + 200 + PULSE_TRAVEL_MS + PULSE_FADE_MS - Date.now())
  expect(pulses().map(p => p.verb)).toStrictEqual(['read', 'read'])
  vi.advanceTimersByTime(t0 + 1800 + PULSE_TRAVEL_MS + PULSE_FADE_MS - Date.now())
  expect(pulses()).toStrictEqual([])
})
test('T-U-054 / A-U-15 a window closing fades its pulse over 300 ms; reopening sends no pulse', () => {
  useShowRelatedStore.getState().open('canvas')
  useAgentOverviewStore.getState().put('ws', [accessed(['write', 'w1'])])
  expect(pulses()).toHaveLength(1)
  vi.advanceTimersByTime(400)
  const resourceNode = canvas.getState().nodes.resource
  canvas.setState(({ nodes: { resource: _closed, ...nodes } }) => ({ nodes }))
  expect(pulses()[0]).toMatchObject({ closingAt: Date.now(), expiresAt: Date.now() + PULSE_CLOSE_MS })
  vi.advanceTimersByTime(PULSE_CLOSE_MS - 1)
  expect(pulses()).toHaveLength(1)
  vi.advanceTimersByTime(1)
  expect(pulses()).toStrictEqual([])
  canvas.setState(s => ({ nodes: { ...s.nodes, resource: resourceNode } }))
  expect(keys()).toStrictEqual(['a|agent->resource'])
  expect(pulses()).toStrictEqual([])
})
test('A-U-16 toggle turns on with an empty selection, off again, and on again; each turn-on baselines', () => {
  canvas.setState({ selection: [] })
  useAgentOverviewStore.getState().put('ws', [accessed(['write', 'w1'])])
  useShowRelatedStore.getState().toggle('canvas')
  expect(useShowRelatedStore.getState().view).toMatchObject({ closing: false, pulses: [] })
  expect(keys()).toStrictEqual(['a|agent->resource'])
  useShowRelatedStore.getState().toggle('canvas')
  expect(useShowRelatedStore.getState().view?.closing).toBe(true)
  vi.advanceTimersByTime(150)
  expect(useShowRelatedStore.getState().view).toBeNull()
  // Work done while off is not new when the mode comes back on.
  useAgentOverviewStore.getState().put('ws', [accessed(['write', 'w2'], ['write', 'w1'])])
  useShowRelatedStore.getState().toggle('canvas')
  expect(pulses()).toStrictEqual([])
  useAgentOverviewStore.getState().put('ws', [accessed(['write', 'w3'], ['write', 'w2'], ['write', 'w1'])])
  expect(pulses()).toHaveLength(1)
  // Toggling again during the closing fade turns it back on.
  useShowRelatedStore.getState().toggle('canvas')
  useShowRelatedStore.getState().toggle('canvas')
  expect(useShowRelatedStore.getState().view).toMatchObject({ closing: false, pulses: [] })
})
test('A-U-17 a Pi window that opens while on, with history and existing sub-agents, sends no pulse; its next write sends one', () => {
  canvas.setState(({ nodes: { agent: _agent, ...nodes } }) => ({ nodes }))
  const [parent, child] = withSubAgent({ returnEvent: { entryId: 'r1' } })
  const history = accessed(['write', 'w1'], ['read', 'r1']).resources
  useAgentOverviewStore.getState().put('ws', [{ ...parent, resources: history }, child])
  useShowRelatedStore.getState().open('canvas')
  expect(keys()).toStrictEqual([])
  canvas.setState(s => ({ nodes: { ...s.nodes, agent: node('agent', 0) } }))
  expect(keys()).toStrictEqual(['a|agent->resource', 'spawn:a|agent->other'])
  expect(pulses()).toStrictEqual([])
  useAgentOverviewStore.getState().put('ws', [{ ...parent, resources: accessed(['write', 'w2'], ['write', 'w1'], ['read', 'r1']).resources }, child])
  expect(pulses()).toMatchObject([{ verb: 'wrote', actorId: 'a', from: 'agent', to: 'resource', count: 1 }])
})
test('A-U-18 a new sub-agent appearing under an agent already in the set sends one spawned pulse in the parent\'s colour', () => {
  useAgentOverviewStore.getState().put('ws', [{ ...overview(), resources: [] }])
  useShowRelatedStore.getState().open('canvas')
  useAgentOverviewStore.getState().put('ws', withSubAgent({ status: 'working' }))
  expect(pulses()).toStrictEqual([expect.objectContaining({ verb: 'spawned', from: 'agent', to: 'other', actorId: 'a', color: '#a', count: 1 })])
  useAgentOverviewStore.getState().put('ws', withSubAgent({ status: 'working', goal: 'again' }))
  expect(pulses()).toHaveLength(1)
})
test('A-U-19 two chats in one window writing to the same editor within 300 ms give two pulses, each count 1', () => {
  const chat = (id: string, at: string) => ({ ...overview(id), resources: [{ ...overview(id).resources[0], history: [{ kind: 'write' as const, at, via: { tool: 'write' } }] }] })
  useAgentOverviewStore.getState().put('ws', [{ ...overview('one'), resources: [] }, { ...overview('two'), resources: [] }])
  useShowRelatedStore.getState().open('canvas')
  useAgentOverviewStore.getState().put('ws', [chat('one', 'w1'), { ...overview('two'), resources: [] }])
  vi.advanceTimersByTime(200)
  useAgentOverviewStore.getState().put('ws', [chat('one', 'w1'), chat('two', 'w2')])
  expect(pulses().map(p => [p.actorId, p.from, p.to, p.count])).toStrictEqual([['one', 'agent', 'resource', 1], ['two', 'agent', 'resource', 1]])
})
test('B-U-08 turning on baselines voice events; a new voice write sends one pulse from the voice point; an ended voice conversation sends none', () => {
  const voice = (active: boolean, ...events: Array<['read' | 'write', string]>): AgentOverview => {
    const o = overview('v', 'resource', null)
    o.actor = { ...o.actor, ...(active ? { voice: true as const } : {}) }
    o.resources[0].history = events.map(([kind, at]) => ({ kind, at, via: { tool: 'write' } }))
    return o
  }
  useAgentOverviewStore.getState().put('ws', [voice(true, ['write', 'w1'])])
  useShowRelatedStore.getState().open('canvas')
  expect(keys()).toStrictEqual([`v|${VOICE_END}->resource`])
  expect(pulses()).toStrictEqual([])
  useAgentOverviewStore.getState().put('ws', [voice(true, ['write', 'w2'], ['write', 'w1'])])
  expect(pulses()).toMatchObject([{ verb: 'wrote', from: VOICE_END, to: 'resource', actorId: 'v', color: '#v', count: 1 }])
  vi.advanceTimersByTime(PULSE_TRAVEL_MS + PULSE_FADE_MS)
  expect(pulses()).toStrictEqual([])
  // The conversation ends: main drops its voice flag, and it has no window.
  useAgentOverviewStore.getState().put('ws', [voice(false, ['write', 'w3'], ['write', 'w2'], ['write', 'w1'])])
  expect(keys()).toStrictEqual([])
  expect(pulses()).toStrictEqual([])
})
test('A-U-36 a window that opens while on, on work done before, sends no pulse; work from the last moments still does; a later write pulses', () => {
  const iso = (ms: number) => new Date(ms).toISOString()
  canvas.setState(({ nodes: { resource: _closed, ...nodes } }) => ({ nodes }))
  useShowRelatedStore.getState().open('canvas')
  const old = iso(Date.now() - 60_000)
  useAgentOverviewStore.getState().put('ws', [accessed(['write', old])])
  expect(keys()).toStrictEqual([])
  // The window opens a minute after the write: nothing pulses.
  canvas.setState(s => ({ nodes: { ...s.nodes, resource: node('resource', 500) } }))
  expect(keys()).toStrictEqual(['a|agent->resource'])
  expect(pulses()).toStrictEqual([])
  // A write as it happens pulses.
  const now = iso(Date.now())
  useAgentOverviewStore.getState().put('ws', [accessed(['write', now], ['write', old])])
  expect(pulses()).toMatchObject([{ verb: 'wrote', count: 1 }])
  // Just past the limit is old; just inside it is not.
  vi.advanceTimersByTime(PULSE_TRAVEL_MS + PULSE_FADE_MS)
  const edge = Date.now()
  useAgentOverviewStore.getState().put('ws', [accessed(['read', iso(edge - PULSE_RECENT_MS - 1)], ['write', now], ['write', old])])
  expect(pulses()).toStrictEqual([])
  useAgentOverviewStore.getState().put('ws', [accessed(['read', iso(edge - PULSE_RECENT_MS + 1)], ['read', iso(edge - PULSE_RECENT_MS - 1)], ['write', now], ['write', old])])
  expect(pulses()).toMatchObject([{ verb: 'read', count: 1 }])
})
