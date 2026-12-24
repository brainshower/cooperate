// Search by label (Artifacts REQ-027, INV-05): an artifact is found by its
// label and by nothing else. Nothing in its folder is read, indexed or
// returned, wherever the folder is.
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { rgPath } from '@vscode/ripgrep'
import { workspaceSearch, workspaceStatus, type WorkspaceSearchConfig } from './index'
import type { WorkspaceSearchArtifactSource, WorkspaceSearchOptions } from '../../shared/workspaceSearch'
import { writeBoard } from './boardMapFolders.test-support'
import { user, writeTranscript } from './chatTranscripts.test-support'
import { makeTestTemp } from '../../test/testTempFolder'

let root: string
let config: WorkspaceSearchConfig
beforeEach(async () => {
  root = await fs.realpath(makeTestTemp('artifact-search-'))
  config = { rgPath, exclusions: ['node_modules'], validate: async file => { const safe = await fs.realpath(file); if (safe !== root && !safe.startsWith(root + path.sep)) throw new Error('outside scope'); return safe } }
})
afterEach(async () => { vi.restoreAllMocks(); await fs.rm(root, { recursive: true, force: true }) })

const VENDOR: WorkspaceSearchArtifactSource = { id: 'art_1a2b3c', label: 'Vendor comparison', folder: '.cooperate/artifacts/vendor-comparison' }
const KEPT: WorkspaceSearchArtifactSource = { id: 'art_4d5e6f', label: 'Launch checklist', folder: 'artifacts/launch-checklist' }
const JSX = 'export const data = { supplier: "Northwind" }\nexport default () => <p>Northwind quote for the zebra launch</p>\n'

/** `artifacts` null: a search with no list from the main process. */
function search(query: string, artifacts: WorkspaceSearchArtifactSource[] | null = [VENDOR, KEPT], options: Partial<WorkspaceSearchOptions> = {}) {
  return workspaceSearch(root, { query, ...(artifacts ? { artifacts } : {}), ...options }, config)
}
async function put(file: string, text: string): Promise<void> { await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true }); await fs.writeFile(path.join(root, file), text) }
async function seed(): Promise<void> {
  await put('.cooperate/artifacts/vendor-comparison/artifact.jsx', JSX)
  await put('.cooperate/artifacts/vendor-comparison/changes.json', '{"note":"Northwind confirmed"}')
  await put('artifacts/launch-checklist/artifact.jsx', JSX)
  await put('artifacts/launch-checklist/changes.json', '{"note":"Northwind confirmed"}')
  await put('artifacts/README.md', 'Northwind notes beside the kept artifact.\n')
  await put('notes/vendors.md', 'The vendor list for the launch.\n')
}
const key = (id: string) => path.join(root, '.cooperate', 'artifacts', id)
const indexedPaths = (): string[] => {
  const db = new DatabaseSync(path.join(root, '.cooperate', 'workspace-search.sqlite'))
  try { return (db.prepare('SELECT path FROM section_rows UNION SELECT path FROM manifest').all() as unknown as { path: string }[]).map(row => row.path) } finally { db.close() }
}

test('T-I-011 a label match returns one artifact hit with the id and label and no section or snippet, in ranked and text modes', async () => {
  await seed()
  for (const mode of ['rank', 'literal', 'regex'] as const) {
    const result = await search('vendor', [VENDOR, KEPT], { mode })
    const hits = result.hits.filter(hit => hit.artifact)
    expect(hits, mode).toHaveLength(1)
    expect(hits[0], mode).toMatchObject({ section: '', sectionLabel: '', snippet: '', artifact: { id: 'art_1a2b3c', label: 'Vendor comparison' } })
    expect(hits[0].artifact, mode).toStrictEqual({ id: 'art_1a2b3c', label: 'Vendor comparison' })
    expect(hits[0].line, mode).toBeUndefined()
    expect(hits[0].item ?? hits[0].chat, mode).toBeUndefined()
    // The hit's own name in the index: never the artifact's folder or file.
    expect(hits[0].path, mode).toBe(key('art_1a2b3c'))
    expect(hits[0].path, mode).not.toContain('vendor-comparison')
    expect(result.kindCounts, mode).toStrictEqual({ file: 1, board: 0, map: 0, chat: 0, artifact: 1 })
  }
  expect((await search('vendor')).hits.find(hit => hit.artifact)?.score).toBeGreaterThan(0)
  expect((await search('vendor', [VENDOR, KEPT], { mode: 'literal' })).hits.find(hit => hit.artifact)?.score).toBeUndefined()
  // Whole words, case and patterns work on the label as on any text.
  expect((await search('COMPARISON', [VENDOR], { mode: 'literal' })).hits.filter(hit => hit.artifact)).toHaveLength(1)
  expect((await search('COMPARISON', [VENDOR], { mode: 'literal', matchCase: true })).hits.filter(hit => hit.artifact)).toHaveLength(0)
  expect((await search('compar', [VENDOR], { mode: 'literal', wholeWord: true })).hits.filter(hit => hit.artifact)).toHaveLength(0)
  expect((await search('^Launch', [VENDOR, KEPT], { mode: 'regex' })).hits.map(hit => hit.artifact?.id)).toStrictEqual(['art_4d5e6f'])
})

test('T-I-011 what is inside an artifact never matches, as an artifact or as a file, scratch or kept', async () => {
  await seed()
  for (const mode of ['rank', 'literal', 'regex'] as const) {
    for (const query of ['Northwind', 'zebra', 'confirmed', 'supplier']) {
      const result = await search(query, [VENDOR, KEPT], { mode })
      expect(result.hits.filter(hit => hit.artifact), `${mode} ${query}`).toStrictEqual([])
      expect(result.hits.map(hit => path.relative(root, hit.path)).filter(file => file !== 'artifacts/README.md'), `${mode} ${query}`).toStrictEqual([])
      expect(result.kindCounts?.artifact, `${mode} ${query}`).toBe(0)
    }
  }
  // Not even with ignore rules off, which searches hidden folders.
  const unignored = await search('Northwind', [VENDOR, KEPT], { mode: 'literal', respectIgnore: false })
  expect(unignored.hits.map(hit => path.relative(root, hit.path))).toStrictEqual(['artifacts/README.md'])
  // Nothing under either artifact folder is in the index at all.
  expect(indexedPaths().filter(file => file.includes('vendor-comparison') || file.includes('launch-checklist'))).toStrictEqual([])
})

test('T-I-011 a kept artifact appears only as the artifact: its files are not file results, by content or by name', async () => {
  await seed()
  const ranked = await search('launch')
  expect(ranked.hits.filter(hit => hit.artifact).map(hit => hit.artifact)).toStrictEqual([{ id: 'art_4d5e6f', label: 'Launch checklist' }])
  expect(ranked.hits.filter(hit => !hit.artifact).map(hit => path.relative(root, hit.path))).toStrictEqual(['notes/vendors.md'])
  for (const query of ['artifact.jsx', 'changes', 'launch-checklist']) {
    expect((await search(query, [VENDOR, KEPT], { mode: 'filename' })).hits, query).toStrictEqual([])
  }
  // A neighbour of the kept folder is an ordinary file.
  expect((await search('README', [VENDOR, KEPT], { mode: 'filename' })).hits.map(hit => path.relative(root, hit.path))).toStrictEqual(['artifacts/README.md'])
  expect((await search('beside', [VENDOR, KEPT])).hits.map(hit => path.relative(root, hit.path))).toStrictEqual(['artifacts/README.md'])
})

test('T-I-011 a folder that was searched as files stops being one when an artifact is kept there, and returns when it is deleted', async () => {
  await seed()
  // Before the artifact is registered there, its folder is ordinary files.
  expect((await search('zebra', [VENDOR])).hits.map(hit => path.relative(root, hit.path))).toStrictEqual(['artifacts/launch-checklist/artifact.jsx'])
  expect((await search('zebra', [VENDOR, KEPT])).hits).toStrictEqual([])
  expect(indexedPaths().filter(file => file.includes('launch-checklist'))).toStrictEqual([])
  // A status call passes no list: the folders known from the last search stay out.
  await workspaceStatus(root, config)
  expect(indexedPaths().filter(file => file.includes('launch-checklist'))).toStrictEqual([])
  // Deleted from the registry (its files left on disk): files again, and no artifact.
  const after = await search('zebra', [VENDOR])
  expect(after.hits.map(hit => path.relative(root, hit.path))).toStrictEqual(['artifacts/launch-checklist/artifact.jsx'])
  expect((await search('launch', [VENDOR])).hits.filter(hit => hit.artifact)).toStrictEqual([])
})

test('T-I-011 the kind filter counts artifacts and narrows to them', async () => {
  await seed()
  await writeBoard(root, '.cooperate/boards/q4', { id: 'brd_aaaaaa', name: 'Vendor board' }, [])
  const transcript = await writeTranscript(root, 'chat-vendor', [user('Which vendor is cheapest?', '2026-10-31T10:00:00.000Z', 'u1000001')])
  const sources = { itemFolders: [{ path: '.cooperate/boards/q4', kind: 'board' as const }], chats: [{ id: 'chat-vendor', title: 'Vendor questions', transcript }] }
  for (const mode of ['rank', 'literal'] as const) {
    const all = await search('vendor', [VENDOR, KEPT], { mode, ...sources, limit: 100 })
    expect(all.kindCounts, mode).toStrictEqual({ file: 1, board: 1, map: 0, chat: 1, artifact: 1 })
    const only = await search('vendor', [VENDOR, KEPT], { mode, ...sources, kinds: ['artifact'] })
    expect(only.hits.map(hit => hit.artifact?.id), mode).toStrictEqual(['art_1a2b3c'])
    // Counts are from before the filter, so the other chips keep their numbers.
    expect(only.kindCounts, mode).toStrictEqual({ file: 1, board: 1, map: 0, chat: 1, artifact: 1 })
    const none = await search('vendor', [VENDOR, KEPT], { mode, ...sources, kinds: ['file', 'board', 'chat'] })
    expect(none.hits.filter(hit => hit.artifact), mode).toStrictEqual([])
  }
})

test('T-I-011 artifacts follow the list the main process passes: renamed, deleted, none without a list', async () => {
  await seed()
  expect((await search('vendor')).hits.filter(hit => hit.artifact)).toHaveLength(1)
  // Renamed: the new label is found, the old one is not.
  const renamed = { ...VENDOR, label: 'Supplier shortlist' }
  expect((await search('shortlist', [renamed, KEPT])).hits.map(hit => hit.artifact)).toStrictEqual([{ id: 'art_1a2b3c', label: 'Supplier shortlist' }])
  expect((await search('comparison', [renamed, KEPT])).hits.filter(hit => hit.artifact)).toStrictEqual([])
  expect((await search('comparison', [renamed, KEPT], { mode: 'literal' })).hits.filter(hit => hit.artifact)).toStrictEqual([])
  // Deleted: gone from the results at the next search.
  expect((await search('shortlist', [KEPT])).hits).toStrictEqual([])
  expect((await search('launch', [])).hits.filter(hit => hit.artifact)).toStrictEqual([])
  // A caller's own search without a list (the main process always adds one) returns no artifact.
  for (const mode of ['rank', 'literal'] as const) {
    expect((await search('launch', [KEPT], { mode })).hits.filter(hit => hit.artifact), mode).toHaveLength(1)
    const bare = await search('launch', null, { mode })
    expect(bare.hits.filter(hit => hit.artifact), mode).toStrictEqual([])
    expect(bare.kindCounts?.artifact, mode).toBe(0)
  }
})

test('T-I-011 two artifacts with one label are two hits; a bad id, a missing label and a repeated id are dropped', async () => {
  await seed()
  const twin = { id: 'art_aaaaaa', label: 'Vendor comparison', folder: '.cooperate/artifacts/vendor-comparison-2' }
  const bad = [{ id: 'chat-1', label: 'Vendor notes' }, { id: 'art_zzzzzz', label: 'Vendor notes' }, { id: 'art_bbbbbb' }, null, { ...VENDOR, label: 'Vendor duplicate' }] as unknown as WorkspaceSearchArtifactSource[]
  for (const mode of ['rank', 'literal'] as const) {
    const result = await search('vendor', [VENDOR, twin, ...bad], { mode })
    expect(result.hits.filter(hit => hit.artifact).map(hit => hit.artifact!.id).sort(), mode).toStrictEqual(['art_1a2b3c', 'art_aaaaaa'])
    expect(result.hits.filter(hit => hit.artifact).every(hit => hit.artifact!.label === 'Vendor comparison'), mode).toBe(true)
    expect(result.kindCounts?.artifact, mode).toBe(2)
  }
})

test('T-I-011 include patterns name files, so they leave artifacts out; a folder outside the workspace hides nothing', async () => {
  await seed()
  expect((await search('vendor', [VENDOR, KEPT], { includes: ['**/*.md'] })).hits.filter(hit => hit.artifact)).toStrictEqual([])
  expect((await search('vendor', [VENDOR, KEPT], { mode: 'literal', includes: ['**/*.md'] })).hits.filter(hit => hit.artifact)).toStrictEqual([])
  // A registry entry pointing at the workspace itself or outside it must not blank the file results.
  const odd = [{ ...VENDOR, folder: '.' }, { ...KEPT, folder: '../elsewhere' }]
  expect((await search('zebra', odd)).hits.map(hit => path.relative(root, hit.path))).toStrictEqual(['artifacts/launch-checklist/artifact.jsx'])
})

test('T-I-011 artifact hits page with everything else', async () => {
  await seed()
  const labels = Array.from({ length: 5 }, (_, index) => ({ id: `art_00000${index}`, label: `Quarterly plan ${index}` }))
  const first = await search('quarterly', labels, { limit: 2 })
  expect(first.hits).toHaveLength(2)
  expect(first.cursor).toBe('2')
  const rest = await search('quarterly', labels, { limit: 10, cursor: first.cursor })
  expect([...first.hits, ...rest.hits].map(hit => hit.artifact?.id).sort()).toStrictEqual(labels.map(source => source.id))
  expect(rest.cursor).toBeUndefined()
  const text = await search('quarterly', labels, { mode: 'literal', limit: 3 })
  expect(text.hits.map(hit => hit.artifact?.label)).toStrictEqual(['Quarterly plan 0', 'Quarterly plan 1', 'Quarterly plan 2'])
  expect(text.cursor).toBe('3')
})

test('T-I-011 an artifact still shows, counts and returns alone when the file results fill the 2,000 limit', async () => {
  await seed()
  await Promise.all(Array.from({ length: 2_050 }, (_, index) => put(`bulk/vendor-${index}.md`, `vendor line ${index}\n`)))
  for (const mode of ['rank', 'literal'] as const) {
    const all = await search('vendor', [VENDOR, KEPT], { mode, limit: 1_000 })
    expect(all.kindCounts?.artifact, mode).toBe(1)
    expect(all.kindCounts!.file, mode).toBeGreaterThanOrEqual(1_000)
    const only = await search('vendor', [VENDOR, KEPT], { mode, kinds: ['artifact'] })
    expect(only.hits.map(hit => hit.artifact?.id), mode).toStrictEqual(['art_1a2b3c'])
  }
}, 60_000)

test('T-I-011 a status call before any search has heard of a kept folder indexes nothing in it; the registry names it', async () => {
  await seed()
  // The last search knew the artifact in .cooperate only; it has since been kept at reports/vendors.
  await search('vendor', [VENDOR])
  await put('reports/vendors/artifact.jsx', JSX)
  await put('reports/vendors/changes.json', '{"note":"Northwind confirmed"}')
  await put('.cooperate/artifacts/registry.json', JSON.stringify({ art_1a2b3c: { label: 'Vendor comparison', path: 'reports/vendors', kind: 'jsx' } }))
  await workspaceStatus(root, config)
  expect(indexedPaths().filter(file => file.includes(`reports${path.sep}vendors`))).toStrictEqual([])
  // A registry that cannot be read hides nothing else.
  await put('.cooperate/artifacts/registry.json', '{ not json')
  await put('reports/other.md', 'Northwind memo\n')
  await workspaceStatus(root, config)
  expect(indexedPaths().map(file => path.relative(root, file))).toContain(path.join('reports', 'other.md'))
})
