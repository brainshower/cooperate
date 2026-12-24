import { describe, expect, it, test } from 'vitest'
import type { AgentOverview, ResourceEntry, SubAgentSummary } from '../../../../shared/agentOverview'
import type { CanvasNodeState, DockLayoutNode, PanelState } from '../../../../shared/types'
import { NEUTRAL_ACTOR_COLOR } from '../../../../shared/colors'
import { buildRelations, sameFile, VOICE_END, type RelationInput } from './relationModel'

const tabs = (...panelIds: string[]): DockLayoutNode => ({ type: 'tabs', id: panelIds.join(), panelIds, activeIndex: 0 })
const split = (...children: DockLayoutNode[]): DockLayoutNode => ({ type: 'split', id: 'split', direction: 'horizontal', children, ratios: children.map(() => 1 / children.length) })
const panel = (id: string, changes: Partial<PanelState> = {}): PanelState => ({ id, type: 'editor', title: id, isDirty: false, owner: null, creatorActorId: 'human:h', ...changes })
const agent = (id: string, changes: Partial<AgentOverview> = {}): AgentOverview => ({ actor: { id, name: id, host: 'pi', workspaceId: 'ws', panelId: id, color: `#${id}` }, status: 'working', goal: null, activity: null, activityKind: null, since: '', stalled: false, stats: { models: [], messages: { user: 0, agent: 0 }, toolCalls: 0, startedAt: '' }, subAgents: [], resources: [], files: [], ...changes })
const resource = (id: string, changes: Partial<ResourceEntry> = {}): ResourceEntry => ({ key: `panel:${id}`, panelId: id, type: 'editor', name: id, access: 'write', lastAt: '', open: true, history: [], ...changes })
const child = (overview: AgentOverview, changes: Partial<SubAgentSummary> = {}): SubAgentSummary => ({ actor: overview.actor, status: overview.status, goal: null, activity: null, activityKind: null, since: '', startedAt: '', stalled: false, windowOpen: true, canReopen: true, ...changes })
const at = (kind: 'read' | 'write' | 'edit' | 'delete' | 'rename' | 'close', time: string) => ({ kind, at: time, via: { tool: 'x' } })
function fixture(layouts: Record<string, DockLayoutNode>, overviews: AgentOverview[]): RelationInput {
  const nodes: Record<string, CanvasNodeState> = {}
  const panels: Record<string, PanelState> = {}
  for (const [id, dockLayout] of Object.entries(layouts)) {
    nodes[id] = { id, dockLayout, origin: { x: 0, y: 0 }, size: { width: 100, height: 100 }, zOrder: 0, creationIndex: 0 }
    const add = (l: DockLayoutNode): void => { if (l.type === 'tabs') l.panelIds.forEach(p => { panels[p] = panel(p) }); else l.children.forEach(add) }
    add(dockLayout)
  }
  return { nodes, panels, liveLayout: id => layouts[id] ?? null, overviews }
}
const keys = (input: RelationInput): string[] => buildRelations(input).connections.map(c => c.key).sort()

describe('window relation model', () => {
  it('connects artifact and extension instance activity to matching canvas windows', () => {
    const a = agent('a', { resources: [resource('', { key: 'artifact:art_1', panelId: undefined, history: [at('write', '2026-01-01T00:00:00Z')] }), resource('', { key: 'instance:item_1', panelId: undefined, access: 'read', history: [at('read', '2026-01-01T00:00:01Z')] })] })
    const input = fixture({ a: tabs('a'), art: tabs('art'), item: tabs('item'), other: tabs('other') }, [a])
    Object.assign(input.panels.art, { type: 'artifact', artifactId: 'art_1' })
    Object.assign(input.panels.item, { type: 'extension', extensionItemId: 'item_1' })
    Object.assign(input.panels.other, { type: 'extension', extensionItemId: 'item_2' })
    const result = buildRelations(input)
    expect(result.connections.map(c => [c.otherNodeId, c.verbs])).toStrictEqual([['art', ['wrote']], ['item', ['read']]])
    expect(result.events['a|a->item'][0]).toMatchObject({ from: 'item', to: 'a', verb: 'read' })
  })
  it('T-U-037 access counts exclude passive-only panels; passive pairs count both panels', () => {
    const a = agent('a', { resources: [resource('e')] })
    const input = fixture({ a: tabs('a'), w: tabs('e', 'f') }, [a])
    input.panels.e.owner = 'a'; input.panels.f.owner = 'a'
    expect(buildRelations(input).connections[0]).toMatchObject({ verbs: ['wrote'], count: 1 })
    a.resources = []
    expect(buildRelations(input).connections[0]).toMatchObject({ verbs: ['owns'], count: 2 })
  })
  it('A-U-02: every Pi agent with a window on the canvas has connections, in any tab; one on another canvas, absent or naming no panel has none', () => {
    const front = agent('front', { resources: [resource('e')] })
    const behind = agent('behind', { resources: [resource('e')] })
    const input = fixture({ A: tabs('front'), B: tabs('x', 'behind'), E: tabs('e') }, [front, behind])
    expect(keys(input)).toStrictEqual(['behind|B->E', 'front|A->E'])
    expect([...buildRelations(input).agents].sort()).toStrictEqual(['behind', 'front'])
    for (const panelId of ['elsewhere', undefined, '']) {
      const lost = agent('lost', { actor: { ...agent('lost').actor, panelId }, resources: [resource('e')] })
      expect(keys(fixture({ E: tabs('e') }, [lost]))).toStrictEqual([])
    }
  })
  it('A-U-03 (D-10): two chats in one Cate Agent panel, front and behind, are both agents from the same window with separate keys', () => {
    const a = agent('chatA', { actor: { ...agent('chatA').actor, panelId: 'chat' }, resources: [resource('ra'), resource('shared')] })
    const b = agent('chatB', { actor: { ...agent('chatB').actor, panelId: 'chat' }, resources: [resource('rb'), resource('shared')] })
    const input = fixture({ W: tabs('chat'), ra: tabs('ra'), rb: tabs('rb'), S: tabs('shared') }, [a, b])
    input.panels.chat.type = 'cateAgent'
    expect(keys(input)).toStrictEqual(['chatA|W->S', 'chatA|W->ra', 'chatB|W->S', 'chatB|W->rb'])
    const shared = buildRelations(input).connections.filter(c => c.otherNodeId === 'S')
    expect(shared.map(c => [c.actorId, c.agentNodeId])).toStrictEqual([['chatA', 'W'], ['chatB', 'W']])
  })
  it('T-U-023/T-U-033 / A-U-04: a Pi window split beside an editor: access to that editor is same-window and produces nothing; another window produces a connection', () => {
    const input = fixture({ a: split(tabs('actor'), tabs('editor')), b: tabs('other') }, [agent('actor', { resources: [resource('editor'), resource('other')] })])
    input.panels.editor.owner = 'actor'
    expect(keys(input)).toStrictEqual(['actor|a->b'])
  })
  it('anchors Attached Chat activity to its source window and only connects to other windows', () => {
    const attached = agent('chat', {
      actor: { ...agent('chat').actor, panelId: undefined, activityPanelId: 'subject' },
      resources: [
        resource('subject', { history: [at('write', 't1')] }),
        resource('other', { history: [at('write', 't2')] }),
      ],
    })
    const input = fixture({ source: tabs('subject'), target: tabs('other') }, [attached])
    const result = buildRelations(input)
    expect(result.connections.map(connection => connection.key)).toStrictEqual(['chat|source->target'])
    expect(result.events['chat|source->target']).toStrictEqual([expect.objectContaining({ from: 'source', to: 'target', verb: 'wrote' })])
  })
  it('T-U-024/T-U-027 / A-U-05: three levels of Pi agents each draw their own access, owns and opened; spawns link each pair; nothing links grandparent to grandchild', () => {
    const c = agent('c', { resources: [resource('rc')], files: [{ path: '/x', marker: 'read', writeDeleted: false, lastAt: '', history: [] }] })
    const b = agent('b', { subAgents: [child(c)], resources: [resource('rb')] })
    const a = agent('a', { subAgents: [child(b)], resources: [resource('ra')] })
    const input = fixture({ a: tabs('a'), b: tabs('b'), c: tabs('c'), ra: tabs('ra'), rb: tabs('rb'), rc: tabs('rc'), file: tabs('file'), owned: tabs('owned'), opened: tabs('opened') }, [a, b, c])
    input.panels.file.filePath = '/x'; input.panels.owned.owner = 'b'; input.panels.opened.creatorActorId = 'c'
    expect(keys(input)).toStrictEqual(['a|a->ra', 'b|b->owned', 'b|b->rb', 'c|c->file', 'c|c->opened', 'c|c->rc', 'spawn:a|a->b', 'spawn:b|b->c'])
    expect(buildRelations(input).connections.some(x => (x.agentNodeId === 'a' && x.otherNodeId === 'c') || (x.agentNodeId === 'c' && x.otherNodeId === 'a'))).toBe(false)
  })
  it('T-U-027 / A-U-11: a Pi parent with a terminal-hosted worker: the spawn exists with no events, and the worker is never an agent', () => {
    const worker = agent('worker', { actor: { ...agent('worker').actor, host: 'terminal', parentId: 'parent' }, resources: [resource('other', { history: [at('write', 't1')] })] })
    const parent = agent('parent', { subAgents: [child(worker)], resources: [resource('other')] })
    const input = fixture({ P: tabs('parent'), W: tabs('worker'), other: tabs('other') }, [parent, worker])
    input.panels.worker.type = 'terminal'
    const result = buildRelations(input)
    expect(result.connections.map(c => c.key).sort()).toStrictEqual(['parent|P->other', 'spawn:parent|P->W'])
    expect(result.events['spawn:parent|P->W']).toBeUndefined()
    expect(result.connections.some(c => c.actorId === 'worker')).toBe(false)
  })
  it('T-U-029 human owner and creator produce no connection', () => {
    const input = fixture({ a: tabs('human:matt'), home: tabs('resource') }, [agent('human:matt')])
    input.panels.resource.owner = 'human:matt'
    input.panels.resource.creatorActorId = 'human:matt'
    expect(keys(input)).toStrictEqual([])
  })
  it('T-U-026 / A-U-12: a sub-agent with no overview still gets its parent\'s spawn; a self-parented or cyclic overview does not throw', () => {
    const a = agent('a'); const b = agent('b'); const missing = agent('missing')
    a.subAgents = [child(b), child(missing)]; b.subAgents = [child(a)]
    expect(keys(fixture({ a: tabs('a'), b: tabs('b'), missing: tabs('missing') }, [a, b]))).toStrictEqual(['spawn:a|a->b', 'spawn:a|a->missing', 'spawn:b|b->a'])
    const self = agent('self'); self.subAgents = [child(self)]
    expect(() => buildRelations(fixture({ self: tabs('self') }, [self]))).not.toThrow()
    expect(keys(fixture({ self: tabs('self') }, [self]))).toStrictEqual([])
  })
  it('T-U-030/T-U-033 / B-U-01: unresolved, human and sentinel actors contribute nothing; a voice actor contributes connections ending at VOICE_END', () => {
    for (const [id, panelId] of [['missing', undefined], ['session', 'cate-direct:session'], ['outside', 'outside'], ['human:h', 'actor'], ['creator', 'actor'], ['voice:test', 'voice-session:test']] as const) {
      const a = agent(id, { actor: { ...agent(id).actor, panelId }, resources: [resource('home')] })
      expect(keys(fixture({ home: tabs('home'), a: tabs('actor') }, [a]))).toStrictEqual([])
    }
    // A human id or the sentinel stays out even when marked voice.
    for (const id of ['human:h', 'creator']) {
      const marked = agent(id, { actor: { ...agent(id).actor, panelId: undefined, voice: true }, resources: [resource('home')] })
      expect(keys(fixture({ home: tabs('home') }, [marked]))).toStrictEqual([])
    }
    const voice = agent('v', { actor: { ...agent('v').actor, panelId: undefined, voice: true }, resources: [resource('home')] })
    const result = buildRelations(fixture({ home: tabs('home') }, [voice]))
    expect(result.connections.map(c => [c.key, c.agentNodeId, c.otherNodeId])).toStrictEqual([[`v|${VOICE_END}->home`, VOICE_END, 'home']])
    expect([...result.agents]).toStrictEqual(['v'])
  })
  it('B-U-02: a voice write to an editor connects VOICE_END → editor with a wrote event in the voice colour; a read goes the other way', () => {
    const voice = agent('v', { actor: { ...agent('v').actor, panelId: undefined, voice: true, color: '#5aa86e' },
      resources: [resource('e', { access: 'write', history: [at('write', 't1')] }), resource('r', { access: 'read', history: [at('read', 't2')] })] })
    const result = buildRelations(fixture({ E: tabs('e'), R: tabs('r') }, [voice]))
    const wrote = result.connections.find(c => c.otherNodeId === 'E')!
    expect(wrote).toMatchObject({ agentNodeId: VOICE_END, actorId: 'v', verbs: ['wrote'], heads: { agent: false, other: true } })
    expect(result.events[wrote.key]).toStrictEqual([expect.objectContaining({ verb: 'wrote', from: VOICE_END, to: 'E', actorId: 'v', color: '#5aa86e' })])
    const read = result.connections.find(c => c.otherNodeId === 'R')!
    expect(result.events[read.key]).toStrictEqual([expect.objectContaining({ verb: 'read', from: 'R', to: VOICE_END, color: '#5aa86e' })])
  })
  it('B-U-03: a voice actor that spawns a Pi agent with a window: spawned VOICE_END → that window, and its return comes back', () => {
    const worker = agent('w', { status: 'idle' })
    const voice = agent('v', { actor: { ...agent('v').actor, panelId: undefined, voice: true }, status: 'waiting-on-sub-agents', subAgents: [child(worker, { returnEvent: { entryId: 'r1' } })] })
    const result = buildRelations(fixture({ W: tabs('w') }, [voice, worker]))
    const spawn = result.connections.find(c => c.kind === 'spawn')!
    expect(spawn).toMatchObject({ key: `spawn:v|${VOICE_END}->W`, agentNodeId: VOICE_END, otherNodeId: 'W', verbs: ['spawned', 'returned'] })
    expect(result.events[spawn.key].map(e => [e.verb, e.from, e.to, e.color])).toStrictEqual([['spawned', VOICE_END, 'W', '#v'], ['returned', 'W', VOICE_END, '#w']])
  })
  it('B-U-04: a voice actor touching a panel not on the canvas contributes nothing; a voice overview with no history contributes nothing', () => {
    const away = agent('v', { actor: { ...agent('v').actor, panelId: undefined, voice: true }, resources: [resource('elsewhere', { history: [at('write', 't1')] })] })
    expect(keys(fixture({ E: tabs('e') }, [away]))).toStrictEqual([])
    const empty = agent('v', { actor: { ...agent('v').actor, panelId: undefined, voice: true } })
    const result = buildRelations(fixture({ E: tabs('e') }, [empty]))
    expect(result.connections).toStrictEqual([])
    expect(result.events).toStrictEqual({})
  })
  it('T-U-031/T-U-032: board/map all windows, file identity and closed canvas resolution', () => {
    expect(sameFile('/x.md', 'cooperate-runtime://r1/x.md')).toBe(true)
    expect(sameFile('/x.md', '/y.md')).toBe(false)
    const input = fixture({ a: tabs('a'), b: tabs('b'), c: tabs('c'), d: tabs('d') }, [agent('a', { resources: [resource('absent'), resource('board', { key: 'board:B', panelId: undefined }), resource('map', { key: 'map:M', panelId: undefined }), resource('file', { panelId: undefined, filePath: '/x' })] })])
    input.panels.b.boardId = 'B'; input.panels.c.boardId = 'B'; input.panels.c.mapId = 'M'; input.panels.d.filePath = 'cooperate-runtime://r1/x'
    expect(keys(input)).toStrictEqual(['a|a->b', 'a|a->c', 'a|a->d'])
  })
  it.each([
    ['read', 'editor', [], ['read'], true, false], ['write', 'editor', [], ['wrote'], false, true],
    ['write', 'browser', ['read'], ['read', 'drove'], true, true], ['write', 'terminal', [], ['drove'], false, true],
    ['read', 'editor', ['edit', 'delete'], ['read', 'wrote'], true, true],
  ] as const)('T-U-034 %s on %s with history %j', (access, type, history, verbs, agentHead, otherHead) => {
    const input = fixture({ a: tabs('a'), b: tabs('b') }, [agent('a', { resources: [resource('b', { access, history: history.map(kind => ({ kind, at: '', via: { tool: 'test' } })) })] })])
    input.panels.b.type = type
    expect(buildRelations(input).connections[0]).toMatchObject({ verbs, heads: { agent: agentHead, other: otherHead } })
  })
  it('T-U-034 file edits and deleted markers count as wrote; an in-flight edit lights the connection', () => {
    for (const marker of ['edit', 'deleted'] as const) {
      const input = fixture({ a: tabs('a'), b: tabs('b') }, [agent('a', { files: [{ path: '/x', marker, live: marker, writeDeleted: true, lastAt: '', history: [{ kind: 'read', at: '', via: { tool: 'x' } }] }] })])
      input.panels.b.filePath = '/x'
      expect(buildRelations(input).connections[0]).toMatchObject({ verbs: ['read', 'wrote'], live: true })
    }
  })
  it('T-U-035/T-U-040: spawn heads and returned event/result', () => {
    const b = agent('b'); const a = agent('a', { status: 'waiting-on-sub-agents', subAgents: [child(b)] })
    const input = fixture({ a: tabs('a'), b: tabs('b') }, [a, b])
    expect(buildRelations(input).connections[0]).toMatchObject({ verbs: ['spawned'], heads: { agent: false, other: true }, live: true })
    for (const returned of [{ returnEvent: { entryId: 'r' } }, { result: { outcome: 'done' as const, summary: '' } }]) {
      a.subAgents = [child(b, { ...returned, status: 'closed' })]
      expect(buildRelations(input).connections[0]).toMatchObject({ verbs: ['spawned', 'returned'], heads: { agent: true, other: true }, live: false })
    }
  })
  it('T-U-036 access > owns > opened; passive connections never live', () => {
    const a = agent('a'); const input = fixture({ a: tabs('a'), b: tabs('b') }, [a])
    input.panels.b.owner = 'a'; input.panels.b.creatorActorId = 'a'
    expect(buildRelations(input).connections[0]).toMatchObject({ kind: 'owns', live: false })
    input.panels.b.owner = null; expect(buildRelations(input).connections[0].kind).toBe('opened')
    a.resources = [resource('b')]; expect(buildRelations(input).connections[0].kind).toBe('access')
  })
  it('T-U-037 / A-U-06: two agents touching one window give two connections with different keys; direction is stable whichever is listed first', () => {
    const a = agent('a', { resources: [resource('p'), resource('q'), resource('p')] })
    const c = agent('c', { resources: [resource('p', { access: 'read', live: 'read' })] })
    const input = fixture({ a: tabs('a'), b: split(tabs('p', 'q'), tabs('r')), c: tabs('c') }, [a, c])
    const forward = buildRelations(input).connections
    expect(forward.map(x => x.key)).toStrictEqual(['a|a->b', 'c|c->b'])
    expect(forward[0]).toMatchObject({ count: 2, verbs: ['wrote'], agentNodeId: 'a', otherNodeId: 'b' })
    expect(forward[1]).toMatchObject({ count: 1, verbs: ['read'], agentNodeId: 'c', otherNodeId: 'b', live: true })
    input.overviews = [c, a]
    expect(buildRelations(input).connections).toStrictEqual(forward)
  })
  it.each([
    ['resource read', { resources: [resource('r', { access: 'write', live: 'read' })] }],
    ['resource write', { resources: [resource('r', { access: 'read', live: 'write' })] }],
    ['file read', { files: [{ path: '/r', marker: 'write', live: 'read', writeDeleted: false, lastAt: '', history: [] }] }],
    ['file write', { files: [{ path: '/r', marker: 'read', live: 'write', writeDeleted: false, lastAt: '', history: [] }] }],
    ['file edit', { files: [{ path: '/r', marker: 'read', live: 'edit', writeDeleted: false, lastAt: '', history: [] }] }],
    ['file delete', { files: [{ path: '/r', marker: 'read', live: 'deleted', writeDeleted: true, lastAt: '', history: [] }] }],
  ] as const)('T-U-039 a %s in flight sets the connection live; none leaves it unset; heads carry no live state of their own (D-1)', (_name, changes) => {
    const a = agent('a', structuredClone(changes) as unknown as Partial<AgentOverview>)
    const input = fixture({ a: tabs('a'), r: tabs('r') }, [a])
    input.panels.r.filePath = '/r'
    const lit = buildRelations(input).connections[0]
    expect(lit.live).toBe(true)
    expect(Object.values(lit.heads).every(head => typeof head === 'boolean')).toBe(true)
    expect(lit).not.toHaveProperty('live.agent')
    for (const entry of [...a.resources, ...a.files]) entry.live = undefined
    expect(buildRelations(input).connections[0].live).toBe(false)
  })
  it.each([
    ['working', true], ['waiting-on-sub-agents', false], ['needs-input', false], ['idle', false], ['failed', false], ['closed', false],
  ] as const)('T-U-040 a spawn connection to a %s sub-agent is live = %s', (status, live) => {
    const b = agent('b', { status }); const a = agent('a', { subAgents: [child(b, { status })] })
    const input = fixture({ a: tabs('a'), b: tabs('b') }, [a, b])
    expect(buildRelations(input).connections[0]).toMatchObject({ kind: 'spawn', live })
    expect(buildRelations(input).neverLit.has('spawn:a|a->b')).toBe(false)
  })
  it('T-U-042 owns and opened never light; a terminal-hosted agent has no connections of its own; a terminal worker\'s spawn never lights', () => {
    const a = agent('a'); const input = fixture({ a: tabs('a'), b: tabs('b'), c: tabs('c'), d: tabs('d') }, [a])
    input.panels.b.owner = 'a'; input.panels.c.creatorActorId = 'a'
    const passive = buildRelations(input)
    expect(passive.connections.map(c => [c.kind, c.live])).toStrictEqual([['owns', false], ['opened', false]])
    expect([...passive.neverLit].sort()).toStrictEqual(['a|a->b', 'a|a->c'])
    // A terminal-hosted agent is never an agent here (D-1), so neither its access nor its spawns appear.
    const worker = agent('w', { status: 'working' })
    const term = agent('t', { actor: { ...agent('t').actor, host: 'terminal' }, resources: [resource('b', { live: 'write' })], subAgents: [child(worker, { status: 'working' })] })
    expect(buildRelations(fixture({ t: tabs('t'), w: tabs('w'), b: tabs('b') }, [term, worker])).connections).toStrictEqual([])
    // A Pi parent with a terminal-hosted worker: the worker's end records nothing, so it never lights.
    const termWorker = agent('w', { status: 'working', actor: { ...agent('w').actor, host: 'terminal' } })
    const piParent = agent('p', { subAgents: [child(termWorker, { status: 'working' })] })
    const mixed = buildRelations(fixture({ p: tabs('p'), w: tabs('w') }, [piParent, termWorker]))
    expect(mixed.connections.map(c => [c.key, c.live])).toStrictEqual([['spawn:p|p->w', false]])
    expect([...mixed.neverLit]).toStrictEqual(['spawn:p|p->w'])
    // The same pair with a Pi worker does light while it works.
    const piWorker = agent('w', { status: 'working' })
    const lit = buildRelations(fixture({ p: tabs('p'), w: tabs('w') }, [agent('p', { subAgents: [child(piWorker, { status: 'working' })] }), piWorker]))
    expect(lit.connections.map(c => [c.key, c.live])).toStrictEqual([['spawn:p|p->w', true]])
    expect(lit.neverLit.size).toBe(0)
  })
  it('T-U-042 a sub-agent with no overview of its own takes its host from the parent\'s summary', () => {
    const summary = (host: 'pi' | 'terminal') => child(agent('w', { actor: { ...agent('w').actor, host } }), { status: 'working' })
    const viaSummary = (host: 'pi' | 'terminal') => buildRelations(fixture({ p: tabs('p'), w: tabs('w') }, [agent('p', { subAgents: [summary(host)] })]))
    expect(viaSummary('terminal').connections.map(c => [c.key, c.live])).toStrictEqual([['spawn:p|p->w', false]])
    expect([...viaSummary('terminal').neverLit]).toStrictEqual(['spawn:p|p->w'])
    expect(viaSummary('pi').connections.map(c => [c.key, c.live])).toStrictEqual([['spawn:p|p->w', true]])
    expect(viaSummary('pi').neverLit.size).toBe(0)
  })
  it('REQ-011 resolution: files reach every editor/document; canvas moves recompute', () => {
    const input = fixture({ a: tabs('a'), b: tabs('editor'), c: tabs('document') }, [agent('a', { files: [{ path: '/x', marker: 'read', writeDeleted: false, lastAt: '', history: [] }] })])
    input.panels.editor.filePath = '/x'; input.panels.document.filePath = 'cooperate-runtime://remote/x'; input.panels.document.type = 'document'
    expect(keys(input)).toStrictEqual(['a|a->b', 'a|a->c'])
    input.liveLayout = id => id === 'a' ? tabs('a') : id === 'b' ? split(tabs('editor'), tabs('document')) : null
    expect(keys(input)).toStrictEqual(['a|a->b'])
    expect(buildRelations(input).connections[0].count).toBe(2)
    input.liveLayout = () => null
    expect(keys(input)).toStrictEqual([])
  })
  it('REQ-011: summary panelId survives an overview without it', () => {
    const grandchild = agent('grandchild', { resources: [resource('leafResource')] })
    const childOverview = agent('child', { actor: { ...agent('child').actor, panelId: undefined, parentId: 'parent' }, resources: [resource('childResource')], subAgents: [child(grandchild)] })
    const parent = agent('parent', { subAgents: [child(childOverview, { actor: { ...childOverview.actor, panelId: 'childPanel' } })] })
    const input = fixture({ parent: tabs('parent'), childWindow: tabs('childPanel'), grandchild: tabs('grandchild'), childResource: tabs('childResource'), leafResource: tabs('leafResource') }, [parent, childOverview, grandchild])
    expect(keys(input)).toStrictEqual(['child|childWindow->childResource', 'grandchild|grandchild->leafResource', 'spawn:child|childWindow->grandchild', 'spawn:parent|parent->childWindow'])
  })
  it('REQ-014: a returned sub-agent that resumes working still lights spawn', () => {
    const b = agent('b'); const a = agent('a', { subAgents: [child(b, { status: 'working', returnEvent: { entryId: 'oldReturn' } })] })
    const input = fixture({ a: tabs('a'), b: tabs('b') }, [a, b])
    expect(buildRelations(input).connections[0]).toMatchObject({ verbs: ['spawned', 'returned'], live: true })
  })
  it('T-U-052 (A1 REQ-014 c1-c3, c6): each access is one event the way information moved; spawn and return are one each; stable ids; never-lit kinds have none', () => {
    const b = agent('b'); const a = agent('a', {
      resources: [resource('e', { history: [at('write', 't3'), at('read', 't2'), at('close', 't1')] }), resource('w', { type: 'browser', history: [at('write', 't4')] })],
      subAgents: [child(b, { returnEvent: { entryId: 'r' } })] })
    const input = fixture({ a: tabs('a'), e: tabs('e'), w: tabs('w'), b: tabs('b') }, [a, b])
    input.panels.w.type = 'browser'
    const events = buildRelations(input).events
    expect(events['a|a->e']).toStrictEqual([
      { id: 'a|panel:e|t3|write', verb: 'wrote', from: 'a', to: 'e', actorId: 'a', color: '#a' },
      { id: 'a|panel:e|t2|read', verb: 'read', from: 'e', to: 'a', actorId: 'a', color: '#a' }])
    expect(events['a|a->w']).toStrictEqual([{ id: 'a|panel:w|t4|write', verb: 'drove', from: 'a', to: 'w', actorId: 'a', color: '#a' }])
    expect(events['spawn:a|a->b']).toStrictEqual([
      { id: 'spawn:a>b', verb: 'spawned', from: 'a', to: 'b', actorId: 'a', color: '#a' },
      { id: 'return:a>b', verb: 'returned', from: 'b', to: 'a', actorId: 'b', color: '#b' }])
    expect(buildRelations(input).events).toStrictEqual(events)
    a.resources = [resource('e', { history: [at('edit', 'e1'), at('delete', 'd1'), at('rename', 'n1')] })]
    expect(buildRelations(input).events['a|a->e'].map(e => e.verb)).toStrictEqual(['wrote', 'wrote', 'wrote'])
    // A terminal-hosted agent's connections never pulse, and owns never does.
    a.actor.host = 'terminal'
    expect(buildRelations(input).events['a|a->e']).toBeUndefined()
    a.actor.host = 'pi'; a.resources = []; input.panels.e.owner = 'a'
    expect(buildRelations(input).connections.find(c => c.key === 'a|a->e')?.kind).toBe('owns')
    expect(buildRelations(input).events['a|a->e']).toBeUndefined()
  })
  it('A-U-08: events carry the acting agent: read and write that agent, spawn the parent, return the sub-agent', () => {
    const b = agent('b', { resources: [resource('e', { history: [at('read', 'r1')] })] })
    const a = agent('a', { resources: [resource('e', { history: [at('write', 'w1')] })], subAgents: [child(b, { result: { outcome: 'done', summary: '' } })] })
    const events = Object.values(buildRelations(fixture({ a: tabs('a'), b: tabs('b'), e: tabs('e') }, [a, b])).events).flat()
    expect(events.map(e => [e.verb, e.actorId, e.color]).sort()).toStrictEqual([['read', 'b', '#b'], ['returned', 'b', '#b'], ['spawned', 'a', '#a'], ['wrote', 'a', '#a']])
  })
  it('A-U-09: an overview with no colour gives its events the neutral grey', () => {
    const a = agent('a', { actor: { ...agent('a').actor, color: '' }, resources: [resource('e', { history: [at('write', 'w1')] })] })
    const events = buildRelations(fixture({ a: tabs('a'), e: tabs('e') }, [a])).events['a|a->e']
    expect(events.map(e => e.color)).toStrictEqual([NEUTRAL_ACTOR_COLOR])
  })
  it('A-U-10: overviews with host terminal are never agents, even with a window on the canvas', () => {
    const t = agent('t', { actor: { ...agent('t').actor, host: 'terminal' }, resources: [resource('e', { history: [at('write', 'w1')] })] })
    const input = fixture({ t: tabs('t'), e: tabs('e') }, [t])
    input.panels.t.type = 'terminal'; input.panels.e.owner = 't'
    expect(buildRelations(input)).toStrictEqual({ agents: new Set(), connections: [], neverLit: new Set(), events: {} })
  })
  it('A-U-13: nothing depends on selection: the same input gives the same connections and events', () => {
    const b = agent('b'); const a = agent('a', { resources: [resource('e', { history: [at('write', 'w1')] })], subAgents: [child(b)] })
    const input = fixture({ a: tabs('a'), b: tabs('b'), e: tabs('e') }, [a, b])
    const first = buildRelations(input)
    for (const node of Object.values(input.nodes)) node.zOrder = 5
    expect(buildRelations(input)).toStrictEqual(first)
    expect(Object.keys(input)).toStrictEqual(['nodes', 'panels', 'liveLayout', 'overviews'])
  })
  it('A-U-37: events carry when they happened: an access its recorded time, a spawn its start; an unreadable time gives none', () => {
    const b = agent('b', { status: 'idle' })
    const a = agent('a', { resources: [resource('e', { history: [at('write', '2026-11-09T10:00:00.000Z'), at('read', 'not a time')] })], subAgents: [child(b, { startedAt: '2026-11-09T09:00:00.000Z' })] })
    const result = buildRelations(fixture({ a: tabs('a'), b: tabs('b'), E: tabs('e') }, [a, b]))
    const all = Object.values(result.events).flat()
    expect(all.find(e => e.verb === 'wrote')?.at).toBe(Date.parse('2026-11-09T10:00:00.000Z'))
    expect(all.find(e => e.verb === 'read')).not.toHaveProperty('at')
    expect(all.find(e => e.verb === 'spawned')?.at).toBe(Date.parse('2026-11-09T09:00:00.000Z'))
  })
})

test('T-U-21b.2.08 lights tool relations from terminals and preserves quiet terminal spawn links', () => {
  const terminal = agent('terminal')
  terminal.actor.host = 'terminal'
  const parent = agent('parent', { subAgents: [child(terminal)] })
  const input = fixture({ P: tabs('parent'), T: tabs('terminal') }, [parent, terminal])
  input.panels.terminal.type = 'terminal'
  input.toolEvents = [{
    id: 'call', at: 400, phase: 'start', actorId: 'terminal', callerKind: 'terminal', color: '#881100',
    workspaceId: 'ws', panelId: 'terminal', toolId: 'sample', service: 'Sample',
    action: 'read_sample', verbKind: 'read', via: 'script',
  }]

  const result = buildRelations(input)
  const tool = result.connections.find(connection => connection.kind === 'tool')!
  expect(tool).toMatchObject({ agentNodeId: 'T', otherNodeId: 'tool:sample:terminal', live: true })
  expect(result.neverLit.has(tool.key)).toBe(false)
  expect(result.neverLit.has('spawn:parent|P->T')).toBe(true)
})

test('T-U-21b.2.10 shows a script call from an embedded agent at the agent window', () => {
  const embedded = agent('embedded')
  const input = fixture({ A: tabs('embedded') }, [embedded])
  input.toolEvents = [{
    id: 'call', at: 400, phase: 'start', actorId: 'embedded', callerKind: 'agent', color: '#881100',
    workspaceId: 'ws', panelId: 'embedded-chat', toolId: 'sample', service: 'Sample',
    action: 'read_sample', verbKind: 'read', via: 'script',
  }]
  expect(buildRelations(input).connections.find(connection => connection.kind === 'tool')).toMatchObject({
    agentNodeId: 'A', otherNodeId: 'tool:sample:embedded', live: true,
  })
})
