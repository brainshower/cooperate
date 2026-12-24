import { beforeEach, expect, it, vi } from 'vitest'
import type { Actor, WindowPanelInfo } from '../../shared/types'
const fixture = vi.hoisted(() => ({ panels: [] as WindowPanelInfo[], rootPath: '/work' }))
vi.mock('../workspaceManager', () => ({ getWorkspaceInfo: () => ({ rootPath: fixture.rootPath }) }))
vi.mock('../logger', () => ({ default: { warn: vi.fn() } }))
vi.mock('../windowPanels', () => ({ getWindowPanels: () => fixture.panels }))
vi.mock('./agentHistoryRuntime', async () => {
  const { createAgentHistory } = await import('./agentHistory')
  return { agentHistory: createAgentHistory() }
})
import { agentHistory } from './agentHistoryRuntime'
import { createResourceRecording } from './agentResourceRecording'
import { createAgentHistory } from './agentHistory'
let next = 0
const actor = () => ({ id: `pi-${++next}`, host: 'pi' } as Actor)
beforeEach(() => { vi.restoreAllMocks(); fixture.panels = [{ panelId: 'p', workspaceId: 'ws', type: 'terminal', title: 'Shell' } as WindowPanelInfo] })
it('T-U-113 records typed text and navigation host instead of the panel title', () => {
  for (const [method, args, detail] of [
    ['cate.terminal.press', { key: 'Enter' }, 'Enter'],
    ['cate.terminal.type', { text: '😀'.repeat(80) }, '😀'.repeat(60)],
    ['cate.browser.navigate', { url: 'https://example.com/private?q=secret' }, 'example.com'],
  ] as const) {
    const a = actor(); const tap = createResourceRecording(a, 'ws', method, args)
    tap.startPanel('p'); tap.finish({ ok: true })
    expect(agentHistory.get(a.id).resources[0].history[0].via).toStrictEqual({ tool: method, detail })
  }
})
it('T-U-036 bookkeeping failures at start and finish never escape the passive tap', () => {
  const a = actor(); const tap = createResourceRecording(a, 'ws', 'cate.terminal.type', { text: 'hello' })
  vi.spyOn(agentHistory, 'resource').mockImplementation(() => { throw Error('disk failure') })
  expect(() => tap.startPanel('p')).not.toThrow()
  expect(() => tap.finish({ panelId: 'p' })).not.toThrow()
  vi.mocked(agentHistory.resource).mockReturnValue(Object.assign(() => { throw Error('finish failure') }, { cancel: () => {} }))
  const finishing = createResourceRecording(a, 'ws', 'cate.terminal.type', {})
  finishing.startPanel('p')
  expect(() => finishing.finish({ ok: true })).not.toThrow()
  const read = createResourceRecording(a, 'ws', 'cate.workspace.read', {})
  expect(() => read.finish({ sourcePath: 'not a locator' })).not.toThrow()
})
it('T-U-035 T-U-036 a throwing finisher does not strand the remaining live markers', () => {
  fixture.panels.push({ panelId: 'q', workspaceId: 'ws', type: 'terminal', title: 'Other' } as WindowPanelInfo)
  const second = Object.assign(vi.fn(), { cancel: vi.fn() })
  vi.spyOn(agentHistory, 'resource').mockReturnValueOnce(Object.assign(() => { throw Error('first failure') }, { cancel: () => {} })).mockReturnValueOnce(second)
  const tap = createResourceRecording(actor(), 'ws', 'cate.terminal.type', { text: 'x' })
  tap.startPanel('p'); tap.startPanel('q')
  expect(() => tap.finish({ ok: true })).not.toThrow()
  expect(second).toHaveBeenCalledOnce()
})
it('T-U-030 T-U-031 keys panels and shared board/map surfaces by stable identity', () => {
  const a = actor()
  fixture.panels.push({ panelId: 'b1', workspaceId: 'ws', boardId: 'board', title: 'Board', type: 'kanban' } as WindowPanelInfo,
    { panelId: 'b2', workspaceId: 'ws', boardId: 'board', title: 'Board', type: 'kanban' } as WindowPanelInfo)
  for (const name of ['Board', 'Renamed']) {
    const tap = createResourceRecording(a, 'ws', 'cate.board.show', {})
    tap.startSurface('board', { id: 'board', name }); tap.finish({})
  }
  const map = createResourceRecording(a, 'ws', 'cate.map.show', {})
  map.startSurface('map', { id: 'map', name: 'Map' }); map.finish({})
  expect(agentHistory.get(a.id).resources).toHaveLength(2)
  expect(agentHistory.get(a.id).resources).toStrictEqual(expect.arrayContaining([
    expect.objectContaining({ key: 'board:board', panelId: 'b1', name: 'Renamed', history: [expect.anything(), expect.anything()] }),
    expect.objectContaining({ key: 'map:map', open: false }),
  ]))
})
it('T-U-034 T-U-035 tracks overlapping live reads/writes without treating panel.list as a read', () => {
  const a = actor()
  const read = createResourceRecording(a, 'ws', 'cate.terminal.read', {})
  const write = createResourceRecording(a, 'ws', 'cate.terminal.type', { text: 'pwd' })
  read.startPanel('p'); write.startPanel('p')
  expect(agentHistory.get(a.id).resources[0]).toMatchObject({ access: 'write', live: 'write' })
  write.finish({}); expect(agentHistory.get(a.id).resources[0].live).toBe('read')
  read.finish({}); expect(agentHistory.get(a.id).resources[0].live).toBeUndefined()
  // The marker stays `write` once any write occurred, through later reads.
  for (let n = 0; n < 2; n++) { const later = createResourceRecording(a, 'ws', 'cate.terminal.read', {}); later.startPanel('p'); later.finish({}) }
  expect(agentHistory.get(a.id).resources[0]).toMatchObject({ key: 'panel:p', access: 'write', history: [expect.objectContaining({ kind: 'read' }), expect.objectContaining({ kind: 'read' }), expect.anything(), expect.anything()] })
  fixture.panels.push({ panelId: 'second', workspaceId: 'ws', type: 'browser', title: 'Second' } as WindowPanelInfo)
  const list = createResourceRecording(a, 'ws', 'cate.panel.list', {})
  list.finish(fixture.panels)
  expect(agentHistory.get(a.id).resources.map(r => r.key)).toStrictEqual(['panel:p'])
  expect(agentHistory.get(a.id).resources.every(r => !r.live)).toBe(true)
  const failed = createResourceRecording(a, 'ws', 'cate.terminal.read', {})
  failed.startPanel('p'); failed.finish({ ok: false, code: 'execution-failed' })
  expect(agentHistory.get(a.id).resources.find(r => r.key === 'panel:p')?.history).toHaveLength(4)
  const close = createResourceRecording(a, 'ws', 'cate.panel.close', {})
  close.startPanel('p'); fixture.panels = fixture.panels.filter(p => p.panelId !== 'p'); close.finish({ ok: true })
  expect(agentHistory.get(a.id).resources.find(r => r.key === 'panel:p')).toMatchObject({ open: false, closedAt: expect.any(String) })
})
it('T-U-036 excludes terminal callers and cancels refused or paused calls', () => {
  for (const code of ['paused', 'scope-denied', 'no-claim', 'disabled']) {
    const a = actor(); const tap = createResourceRecording(a, 'ws', 'cate.terminal.type', {})
    tap.startPanel('p'); tap.finish({ code })
    expect(agentHistory.get(a.id).resources).toStrictEqual([])
  }
  const a = { ...actor(), host: 'terminal' as const }
  const tap = createResourceRecording(a, 'ws', 'cate.panel.list', {})
  tap.startPanel('p'); tap.finish(fixture.panels)
  expect(agentHistory.get(a.id).resources).toStrictEqual([])
})
it('does not record discovery or failed access for either a parent or a worker', () => {
  fixture.panels.push({ panelId: 'other', workspaceId: 'ws', type: 'browser', title: 'Other' } as WindowPanelInfo)
  for (const a of [actor(), { ...actor(), parentActorId: 'parent' }]) {
    createResourceRecording(a, 'ws', 'cate.panel.list', {}).finish(fixture.panels)
    const failed = createResourceRecording(a, 'ws', 'cate.browser.readCommand', { command: ['snapshot', '-i'] })
    failed.startPanel('other'); failed.finish({ ok: false, code: 'execution-failed' })
    expect(agentHistory.get(a.id).resources).toStrictEqual([])
    const read = createResourceRecording(a, 'ws', 'cate.browser.readCommand', { command: ['snapshot', '-i'] })
    read.startPanel('other'); read.finish({ ok: true })
    expect(agentHistory.get(a.id).resources).toStrictEqual([expect.objectContaining({ key: 'panel:other', access: 'read', history: [expect.objectContaining({ via: { tool: 'cate.browser.readCommand' } })] })])
  }
})
it('T-U-050 serialized overview excludes page, card and file bodies recorded through the tap', async () => {
  const { createAgentOverviewService } = await import('./agentOverview')
  const { createAgentActivity } = await import('./agentActivity')
  const a = { ...actor(), kind: 'agent' as const, workspaceId: 'ws', displayName: 'Reader', createdAt: '2026-01-01' }
  const page = createResourceRecording(a, 'ws', 'cate.browser.read', {})
  page.startPanel('p'); page.finish({ text: 'SECRET_PAGE_BODY' })
  const card = createResourceRecording(a, 'ws', 'cate.board.readCard', {})
  card.startSurface('board', { id: 'b', name: 'Board' }); card.finish({ description: 'SECRET_CARD_BODY' })
  const file = createResourceRecording(a, 'ws', 'cate.workspace.read', {})
  file.finish({ sourcePath: '/work/a.md', content: 'SECRET_FILE_BODY' })
  const service = createAgentOverviewService({ actors: () => [a], activity: createAgentActivity(), lifecycle: () => 'settled', paused: () => false, interrupts: () => [], panel: () => ({ open: true }), history: a => agentHistory.get(a.id) })
  const overview = service.get(a.id)
  expect(overview.resources).toHaveLength(2); expect(overview.files).toHaveLength(1)
  expect(JSON.stringify(overview)).not.toMatch(/SECRET_(PAGE|CARD|FILE)_BODY/)
})

it('T-U-035 sorts distinct resources by their most recent access time', () => {
  vi.useFakeTimers()
  try {
    const a = actor()
    fixture.panels.push({ panelId: 'q', workspaceId: 'ws', type: 'browser', title: 'Other' } as WindowPanelInfo)
    for (const id of ['p', 'q', 'p']) {
      vi.advanceTimersByTime(100)
      const tap = createResourceRecording(a, 'ws', 'cate.terminal.read', {})
      tap.startPanel(id); tap.finish({})
    }
    expect(agentHistory.get(a.id).resources.map(r => r.key)).toStrictEqual(['panel:p', 'panel:q'])
    expect(agentHistory.get(a.id).resources[0].lastAt > agentHistory.get(a.id).resources[1].lastAt).toBe(true)
  } finally { vi.useRealTimers() }
})

it('T-U-037 T-U-038 cate.workspace.read records a read marker; cate.workspace.search adds nothing', () => {
  const a = actor()
  const search = createResourceRecording(a, 'ws', 'cate.workspace.search', { query: 'plan' })
  search.finish({ hits: [{ path: '/work/hit.md', metadata: { sourcePath: '/work/hit.md', format: 'md' } }], stats: { failures: [] } })
  expect(agentHistory.get(a.id)).toMatchObject({ files: [], resources: [] })
  const read = createResourceRecording(a, 'ws', 'cate.workspace.read', { path: 'a.md' })
  read.finish({ sourcePath: '/work/a.md', content: 'body' })
  expect(agentHistory.get(a.id).files).toStrictEqual([expect.objectContaining({ path: '/work/a.md', marker: 'read', live: undefined,
    history: [expect.objectContaining({ kind: 'read', via: { tool: 'cate.workspace.read' } })] })])
})

it('T-U-12.1.W4.01 workspace_outline records the document like a read; a search result is never recorded, even with a top-level path', () => {
  const a = actor()
  const search = createResourceRecording(a, 'ws', 'cate.workspace.search', { query: 'penalty' })
  search.finish({ hits: [{ path: '/work/contract.pdf', section: 'p2' }], sourcePath: '/work/contract.pdf', metadata: { sourcePath: '/work/contract.pdf' }, stats: { failures: [] } })
  expect(agentHistory.get(a.id)).toMatchObject({ files: [], resources: [] })
  const outline = createResourceRecording(a, 'ws', 'cate.workspace.outline', { path: 'contract.pdf' })
  outline.finish({ sections: [{ section: 'p1', label: 'p. 1', kind: 'page' }], metadata: { sourcePath: '/work/contract.pdf', format: 'pdf' } })
  expect(agentHistory.get(a.id).files).toStrictEqual([expect.objectContaining({ path: '/work/contract.pdf', marker: 'read',
    history: [expect.objectContaining({ kind: 'read', via: { tool: 'cate.workspace.outline' } })] })])
  const read = createResourceRecording(a, 'ws', 'cate.workspace.read', { path: 'contract.pdf', section: 'p2' })
  read.finish({ sourcePath: '/work/contract.pdf', format: 'pdf', text: 'Late payment', sections: [] })
  expect(agentHistory.get(a.id).files).toHaveLength(1)
  expect(agentHistory.get(a.id).files[0].history.map(entry => entry.via?.tool)).toStrictEqual(expect.arrayContaining(['cate.workspace.outline', 'cate.workspace.read']))
  const refused = createResourceRecording(a, 'ws', 'cate.workspace.outline', { path: 'other.pdf' })
  refused.finish({ error: 'Workspace read is disabled', method: 'cate.workspace.outline' })
  expect(agentHistory.get(a.id).files).toHaveLength(1)
})

it('T-U-078 records the actual editor/document file independently of its title', () => {
  for (const type of ['editor', 'document'] as const) {
    fixture.panels = [{ panelId: 'file', workspaceId: 'ws', type, title: 'Custom title', filePath: '/repo/docs/fees.md' } as WindowPanelInfo]
    const a = actor()
    const tap = createResourceRecording(a, 'ws', 'cate.editor.openFile', {})
    tap.finish({ panelId: 'file' })
    expect(agentHistory.get(a.id).resources[0]).toMatchObject({ filePath: '/repo/docs/fees.md', name: 'Custom title' })
  }
})

it('T-U-078 panel-addressed boards and maps retain their stable surface identity after close', () => {
  for (const [type, field, kind] of [['kanban', 'boardId', 'board'], ['map', 'mapId', 'map']] as const) {
    fixture.panels = [{ panelId: 'surface', workspaceId: 'ws', ownerWindowId: 1, ownerWindowType: 'main', type, title: 'Plan', [field]: 'stable' } as WindowPanelInfo]
    const a = actor()
    const tap = createResourceRecording(a, 'ws', 'cate.panel.close', {})
    tap.startPanel('surface'); fixture.panels = []; tap.finish({ ok: true })
    expect(agentHistory.get(a.id).resources[0]).toMatchObject({ key: `${kind}:stable`, panelId: 'surface', open: false, closedAt: expect.any(String) })
  }
})

it('retains the remote runtime after a bare-path panel report replaces the initial locator', () => {
  fixture.rootPath = 'cooperate-runtime://ssh-box/work'
  try {
    const a = actor()
    fixture.panels = [{ panelId: 'ed', workspaceId: 'ws', type: 'editor', title: 'alpha', filePath: 'cooperate-runtime://ssh-box/work/alpha.md' } as WindowPanelInfo]
    const first = createResourceRecording(a, 'ws', 'cate.editor.read', {})
    first.startPanel('ed'); first.finish({})
    fixture.panels[0].filePath = '/work/alpha.md'
    const next = createResourceRecording(a, 'ws', 'cate.editor.read', {})
    next.startPanel('ed'); next.finish({})
    expect(agentHistory.get(a.id).resources[0].filePath).toBe('cooperate-runtime://ssh-box/work/alpha.md')
  } finally { fixture.rootPath = '/work' }
})

it('T-U-041: creating, opening and showing an artifact records artifact:<id> with its label, newest first', () => {
  const a = actor()
  for (const [method, artifact] of [['cate.artifact.create', { id: 'art_1a2b3c', name: 'Vendor comparison' }], ['cate.artifact.create', { id: 'art_4d5e6f', name: 'Launch checklist' }],
    ['cate.artifact.show', { id: 'art_1a2b3c', name: 'Vendor comparison' }], ['cate.artifact.open', { id: 'art_1a2b3c', name: 'Vendor comparison' }]] as const) {
    const tap = createResourceRecording(a, 'ws', method, { artifact: artifact.id })
    tap.startSurface('artifact', artifact); tap.finish({ ok: true, id: artifact.id })
  }
  const resources = agentHistory.get(a.id).resources
  expect(resources).toHaveLength(2)
  expect(resources.find(entry => entry.key === 'art_1a2b3c')).toBeUndefined()
  const vendor = resources.find(entry => entry.key === 'artifact:art_1a2b3c')!
  expect(vendor).toMatchObject({ type: 'artifact', name: 'Vendor comparison', access: 'write', open: false })
  expect(vendor.panelId).toBeUndefined()
  expect(vendor.live).toBeUndefined()
  expect(vendor.history.map(event => event.via)).toStrictEqual([
    { tool: 'cate.artifact.open', detail: 'Vendor comparison' }, { tool: 'cate.artifact.show', detail: 'Vendor comparison' }, { tool: 'cate.artifact.create', detail: 'Vendor comparison' }])
  expect(resources.find(entry => entry.key === 'artifact:art_4d5e6f')).toMatchObject({ type: 'artifact', name: 'Launch checklist', open: false })
  expect(resources.map(entry => entry.lastAt)).toStrictEqual([...resources.map(entry => entry.lastAt)].sort().reverse())
})
it('T-U-041: an artifact open in a viewer is recorded with its panel, under the same key when addressed by panel', () => {
  const a = actor()
  fixture.panels.push({ panelId: 'viewer', workspaceId: 'ws', type: 'artifact', artifactId: 'art_1a2b3c', title: 'Vendor comparison' } as WindowPanelInfo,
    { panelId: 'elsewhere', workspaceId: 'other-ws', type: 'artifact', artifactId: 'art_4d5e6f', title: 'Other' } as WindowPanelInfo)
  const tap = createResourceRecording(a, 'ws', 'cate.artifact.open', { artifact: 'art_1a2b3c' })
  tap.startSurface('artifact', { id: 'art_1a2b3c', name: 'Vendor comparison' }); tap.finish({ ok: true })
  const other = createResourceRecording(a, 'ws', 'cate.artifact.open', { artifact: 'art_4d5e6f' })
  other.startSurface('artifact', { id: 'art_4d5e6f', name: 'Other' }); other.finish({ ok: true })
  const list = createResourceRecording(a, 'ws', 'cate.panel.list', {})
  list.finish([fixture.panels[1]])
  const resources = agentHistory.get(a.id).resources
  expect(resources.filter(entry => entry.key.includes('art_1a2b3c'))).toStrictEqual([expect.objectContaining({ key: 'artifact:art_1a2b3c', panelId: 'viewer', open: true, type: 'artifact' })])
  // A viewer in another workspace is not this artifact's panel.
  expect(resources.find(entry => entry.key === 'artifact:art_4d5e6f')).toMatchObject({ open: false })
})
it('T-U-041: a refused artifact call records nothing, and a terminal caller is not recorded', () => {
  const a = actor()
  const refused = createResourceRecording(a, 'ws', 'cate.artifact.open', { artifact: 'art_1a2b3c' })
  refused.startSurface('artifact', { id: 'art_1a2b3c', name: 'Vendor comparison' }); refused.finish({ ok: false, code: 'paused' })
  expect(agentHistory.get(a.id).resources).toStrictEqual([])
  const terminal = { id: 'terminal-1', host: 'claude-code' } as unknown as Actor
  const tap = createResourceRecording(terminal, 'ws', 'cate.artifact.create', {})
  expect(tap.enabled).toBe(false)
  tap.startSurface('artifact', { id: 'art_1a2b3c', name: 'Vendor comparison' }); tap.finish({ ok: true })
  expect(agentHistory.get(terminal.id).resources).toStrictEqual([])
})
it('T-U-041: after a restart the artifact rows reconcile: open or closed by its viewer, renamed with the artifact, gone once deleted', () => {
  const a = actor()
  for (const artifact of [{ id: 'art_1a2b3c', name: 'Vendor comparison' }, { id: 'art_4d5e6f', name: 'Launch checklist' }]) {
    const tap = createResourceRecording(a, 'ws', 'cate.artifact.create', {})
    tap.startSurface('artifact', artifact); tap.finish({ ok: true })
  }
  const saved = structuredClone(agentHistory.get(a.id))
  // What a new session loads from disk.
  const restored = createAgentHistory(() => saved)
  const row = (id: string) => restored.get(a.id).resources.find(entry => entry.key === `artifact:${id}`)!
  const labels: Record<string, string | null> = { art_1a2b3c: 'Supplier comparison', art_4d5e6f: 'Launch checklist' }
  const label = (id: string) => labels[id] ?? null
  restored.reconcileResources(a.id, [{ panelId: 'new-viewer', artifactId: 'art_1a2b3c' }, { panelId: 'board', boardId: 'art_4d5e6f' }], label)
  expect(row('art_1a2b3c')).toMatchObject({ name: 'Supplier comparison', open: true, panelId: 'new-viewer' })
  expect(row('art_1a2b3c').closedAt).toBeUndefined()
  expect(row('art_4d5e6f')).toMatchObject({ name: 'Launch checklist', open: false })
  expect(row('art_4d5e6f').gone).toBeUndefined()
  // The viewer closes; the other artifact is deleted.
  labels.art_4d5e6f = null
  restored.reconcileResources(a.id, [], label)
  expect(row('art_1a2b3c')).toMatchObject({ name: 'Supplier comparison', open: false })
  expect(typeof row('art_1a2b3c').closedAt).toBe('string')
  expect(row('art_4d5e6f')).toMatchObject({ name: 'Launch checklist', gone: true, open: false })
  // Until the registry has loaded, rows keep what they were recorded with.
  restored.reconcileResources(a.id, [{ panelId: 'new-viewer', artifactId: 'art_1a2b3c' }])
  expect(row('art_1a2b3c')).toMatchObject({ name: 'Supplier comparison', open: true })
  expect(row('art_4d5e6f').gone).toBe(true)
})
it('T-U-041: reconciling artifact rows saves only when something changed, and leaves board, map and panel rows alone', () => {
  const save = vi.fn()
  const history = createAgentHistory(() => ({ files: [], resources: [
    { key: 'artifact:art_1a2b3c', type: 'artifact', name: 'Vendor comparison', access: 'write', lastAt: '2026-11-11T10:00:00.000Z', open: false, history: [] },
    { key: 'board:b1', type: 'kanban', name: 'Board', access: 'write', lastAt: '2026-11-11T09:00:00.000Z', open: false, history: [] },
    { key: 'panel:p9', panelId: 'p9', type: 'terminal', name: 'Shell', access: 'read', lastAt: '2026-11-11T08:00:00.000Z', open: false, history: [] },
  ] }), save)
  const label = (id: string) => id === 'art_1a2b3c' ? 'Vendor comparison' : null
  history.reconcileResources('x', [], label)
  expect(save).not.toHaveBeenCalled()
  history.reconcileResources('x', [{ panelId: 'b', boardId: 'b1' }], () => 'Renamed')
  expect(save).toHaveBeenCalledTimes(1)
  expect(history.get('x').resources.map(entry => [entry.key, entry.name, entry.open, entry.gone])).toStrictEqual([
    ['artifact:art_1a2b3c', 'Renamed', false, undefined], ['board:b1', 'Board', true, undefined], ['panel:p9', 'Shell', false, undefined]])
})

it('records instance access by identity and cancels refused data commands', () => {
  const a = actor()
  fixture.panels.push({ panelId: 'item-panel', workspaceId: 'ws', type: 'extension', extensionItemId: 'item-1', title: 'Notes' } as WindowPanelInfo)
  const read = createResourceRecording(a, 'ws', 'cate.data.show', { item: 'item-1' })
  read.startSurface('instance', { id: 'item-1', name: 'Notes' })
  expect(agentHistory.get(a.id).resources[0]).toMatchObject({ key: 'instance:item-1', panelId: 'item-panel', live: 'read' })
  read.finish({ ok: true })
  const refused = createResourceRecording(a, 'ws', 'cate.data.edit', { item: 'item-1' })
  refused.startSurface('instance', { id: 'item-1', name: 'Notes' }); refused.finish({ ok: false, code: 'read-only' })
  expect(agentHistory.get(a.id).resources[0]).toMatchObject({ access: 'read', history: [expect.objectContaining({ kind: 'read' })] })
})
