import { expect, test, vi } from 'vitest'
import { createAgentHistory } from './agentHistory'
import { isOverviewInternalFile } from './agentFileExclusions'

test('removes saved panel-list reads while preserving genuine activity and older writes', () => {
  const list = { kind: 'read' as const, at: '2026-11-03', via: { tool: 'cate.panel.list' } }
  const read = { kind: 'read' as const, at: '2026-11-02', via: { tool: 'cate.browser.read' } }
  const row = (key: string, access: 'read' | 'write', history: typeof list[]) => ({ key, type: 'browser', name: key, access, lastAt: '2026-11-03', open: true, history })
  const saved = { files: [], resources: [row('only-list', 'read', [list]), row('mixed', 'read', [list, read]), row('old-write', 'write', [list]), row('mixed-write', 'write', [list, read])] }
  const restored = createAgentHistory(() => saved).get('worker')
  expect(restored.resources.map(entry => entry.key)).toStrictEqual(['old-write', 'mixed', 'mixed-write'])
  expect(restored.resources.find(entry => entry.key === 'mixed')).toMatchObject({ access: 'read', lastAt: read.at, history: [read] })
  expect(restored.resources.find(entry => entry.key === 'old-write')).toMatchObject({ access: 'write', history: [] })
  expect(restored.resources.find(entry => entry.key === 'mixed-write')).toMatchObject({ access: 'write', lastAt: read.at, history: [read] })
  expect(saved.resources[0].history).toStrictEqual([list])
})

test('matches Cate and agent metadata folders without hiding similarly named project files', () => {
  for (const folder of ['.cooperate', '.agents', '.claude', '.codex', '.cursor', '.grok', '.opencode', '.pi']) {
    expect(isOverviewInternalFile(`/work/${folder}/settings.json`)).toBe(true)
    expect(isOverviewInternalFile(`/work/src/${folder}/nested/file.md`)).toBe(true)
    expect(isOverviewInternalFile(`C:\\work\\${folder}\\settings.json`)).toBe(true)
  }
  expect(isOverviewInternalFile('/work/.cooperate/workspace.json')).toBe(true)
  expect(isOverviewInternalFile('/work/session.jsonl.events.jsonl')).toBe(true)
  for (const file of ['/work/AGENTS.md', '/work/.mcp.json', '/work/.category/file.md', '/work/.codex-notes/file.md', '/work/src/events.jsonl', '/work/src/app.events.jsonl']) {
    expect(isOverviewInternalFile(file)).toBe(false)
  }
})

test('omits internal files from new and restored history, including rename boundaries', () => {
  const saved = createAgentHistory()
  saved.file('a', '/work/.cooperate/workspace.json', 'edit', true, { tool: 'edit' })()
  saved.file('a', '/work/.claude/settings.json', 'read', true, { tool: 'read' })()
  saved.file('a', '/work/visible.md', 'read', true, { tool: 'read' })()
  expect(saved.get('a').files.map(file => file.path)).toStrictEqual(['/work/visible.md'])

  const restored = createAgentHistory(() => ({ resources: [], files: [
    { path: '/work/.cooperate/workspace.json', marker: 'edit', writeDeleted: false, lastAt: '', history: [] },
    { path: '/work/.pi/settings.json', marker: 'read', writeDeleted: false, lastAt: '', history: [] },
    { path: '/work/visible.md', marker: 'read', writeDeleted: false, lastAt: '', history: [], renamedFrom: '/work/.cooperate/old.md' },
  ] }))
  expect(restored.get('a').files).toStrictEqual([expect.objectContaining({ path: '/work/visible.md' })])
  expect(restored.get('a').files[0]).not.toHaveProperty('renamedFrom')

  saved.rename('a', '/work/visible.md', '/work/.codex/visible.md', { tool: 'bash' })
  expect(saved.get('a').files).toStrictEqual([])
  saved.rename('a', '/work/.codex/visible.md', '/work/returned.md', { tool: 'bash' })
  expect(saved.get('a').files).toStrictEqual([expect.objectContaining({ path: '/work/returned.md' })])
  expect(saved.get('a').files[0]).not.toHaveProperty('renamedFrom')
})
test('keeps creation markers through edits, deletion and rename, with bounded access history', () => {
  const store = createAgentHistory()
  store.file('a', '/new', 'write', false, { tool: 'write' })()
  store.file('a', '/new', 'edit', true, { tool: 'edit' })()
  expect(store.get('a').files[0]).toMatchObject({ marker: 'write', writeDeleted: false })
  store.rename('a', '/new', '/renamed', { tool: 'bash', detail: 'mv /new /renamed' })
  store.file('a', '/renamed', 'delete', true, { tool: 'bash' })()
  expect(store.get('a').files).toStrictEqual([expect.objectContaining({ path: '/renamed', renamedFrom: '/new', marker: 'write', writeDeleted: true })])
  for (let n = 0; n < 8; n++) store.file('a', '/old', 'edit', true, { tool: 'edit' })()
  expect(store.get('a').files.find(file => file.path === '/old')).toMatchObject({ marker: 'edit', history: expect.any(Array) })
  expect(store.get('a').files.find(file => file.path === '/old')?.history).toHaveLength(5)
})
test('handles concurrent resource access, keeps write precedence and clears live on restoration', () => {
  const store = createAgentHistory()
  const target = { key: 'panel:p', panelId: 'p', type: 'browser', name: 'Browser', open: true }
  const read = store.resource('a', target, 'read', { tool: 'snapshot' })
  const write = store.resource('a', target, 'write', { tool: 'click' })
  expect(store.get('a').resources[0].live).toBe('write')
  write(); expect(store.get('a').resources[0].live).toBe('read')
  const restored = createAgentHistory(() => store.get('a'))
  expect(restored.get('a').resources[0]).toMatchObject({ access: 'write' })
  expect(restored.get('a').resources[0].live).toBeUndefined()
  read(); expect(store.get('a').resources[0].live).toBeUndefined()
  store.closePanel('p')
  expect(store.get('a').resources[0]).toMatchObject({ open: false, closedAt: expect.any(String) })
})
test('cancels only a refused overlapping resource call, preserving another live call', () => {
  const store = createAgentHistory()
  const target = { key: 'panel:p', panelId: 'p', type: 'editor', name: 'Draft', open: true }
  const refused = store.resource('a', target, 'write', { tool: 'setTitle' })
  const allowed = store.resource('a', target, 'read', { tool: 'get' })
  refused.cancel()
  expect(store.get('a').resources[0]).toMatchObject({ access: 'read', live: 'read', history: [expect.objectContaining({ via: { tool: 'get' } })] })
  allowed()
  expect(store.get('a').resources[0].live).toBeUndefined()
  expect(store.get('a').resources[0].history).toHaveLength(1)
})

test('T-U-113 keeps five newest bounded resource accesses and records an attributed close', () => {
  const store = createAgentHistory()
  const target = { key: 'panel:browser', panelId: 'browser', type: 'browser', name: 'Source', open: true }
  for (let n = 0; n < 7; n++) store.resource('actor', target, n === 3 ? 'write' : 'read', { tool: `command-${n}`, detail: 'x'.repeat(90) })()
  store.closePanel('browser', { tool: 'panel_close' })
  const entry = store.get('actor').resources[0]
  expect(entry).toMatchObject({ access: 'write', open: false, closedAt: expect.any(String), lastAt: expect.any(String) })
  expect(entry.history).toHaveLength(5)
  expect(entry.history.map(event => event.via.tool)).toStrictEqual(['panel_close', 'command-6', 'command-5', 'command-4', 'command-3'])
  expect(entry.history[1].via.detail).toBe('x'.repeat(60))
})

test('T-U-043 T-U-100 file identity survives history save and reload', () => {
  let disk = { resources: [], files: [] } as ReturnType<ReturnType<typeof createAgentHistory>['get']>
  const store = createAgentHistory(() => disk, (_id, value) => { disk = JSON.parse(JSON.stringify(value)) })
  store.resource('a', { key: 'panel:editor', type: 'editor', name: 'Custom title', filePath: '/repo/a.md', open: true }, 'read', { tool: 'cate.editor.openFile' })()
  const restored = createAgentHistory(() => disk).get('a')
  expect(restored.resources[0]).toMatchObject({ filePath: '/repo/a.md', name: 'Custom title' })
})

test.each(['board', 'map'])('reconciles %s identity to the surviving panel without a closed label', kind => {
  const store = createAgentHistory()
  store.resource('a', { key: `${kind}:one`, panelId: 'gone', type: kind === 'board' ? 'kanban' : 'map', name: 'Plan', open: true }, 'read', { tool: 'read' })()
  store.closePanel('gone')
  store.reconcileResources('a', [{ panelId: 'survivor', [kind === 'board' ? 'boardId' : 'mapId']: 'one' }])
  expect(store.get('a').resources[0]).toMatchObject({ open: true, panelId: 'survivor' })
  expect(store.get('a').resources[0].closedAt).toBeUndefined()
  store.reconcileResources('a', [])
  expect(store.get('a').resources[0].open).toBe(false)
})

test('persists unique skills per actor, newest first, and ignores older replay', () => {
  const disk = new Map<string, ReturnType<ReturnType<typeof createAgentHistory>['get']>>()
  const store = createAgentHistory(id => disk.get(id) ?? { resources: [], files: [] }, (id, value) => disk.set(id, structuredClone(value)))
  expect(store.get('lead').skills).toStrictEqual([])
  store.skill('lead', { name: 'Research', path: '/skills/research/SKILL.md', lastAt: '2026-10-08T10:00:00.000Z' })
  store.skill('lead', { name: 'Write', path: '/skills/write/SKILL.md', lastAt: '2026-10-08T11:00:00.000Z' })
  store.skill('lead', { name: 'Research', path: '/skills/research/SKILL.md', lastAt: '2026-10-08T12:00:00.000Z' })
  store.skill('lead', { name: 'Old name', path: '/skills/research/SKILL.md', lastAt: '2026-10-08T09:00:00.000Z' })
  expect(store.get('worker').skills).toStrictEqual([])
  const restored = createAgentHistory(id => disk.get(id)!).get('lead')
  expect(restored.skills?.map(skill => skill.name)).toStrictEqual(['Research', 'Write'])
  expect(restored.skills?.[0].lastAt).toBe('2026-10-08T12:00:00.000Z')
})

// Requirement (draft): When an agent uses several files within one millisecond, the agent history shall list the
// last one used first.
// NO-TRACE: Regression for equal timestamps listing the oldest file first.
test('lists the last file used first when several share a timestamp', () => {
  vi.useFakeTimers()
  try {
    const history = createAgentHistory()
    for (const file of ['/one.md', '/two.md', '/three.md', '/one.md']) history.file('a', file, 'read', true, { tool: 'read' })
    expect(history.get('a').files.map(file => file.path)).toStrictEqual(['/one.md', '/three.md', '/two.md'])
  } finally { vi.useRealTimers() }
})
