import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import fs from 'fs/promises'
import fsSync from 'fs'
import path from 'path'
import { ArtifactError, createArtifactStore, hashText, moveFolder, type ArtifactStore } from './artifactStore'
import { BRAND } from '../../shared/brand'
import { makeTestTemp, testTempFolder } from '../../test/testTempFolder'
const TEST_PROJECT_DIR = BRAND.pinned.projectDirName

let workspace: string
let store: ArtifactStore
let now = Date.parse('2026-11-11T10:00:00Z')
const clock = () => now
const quiet = { error: () => undefined, warn: () => undefined }

async function open(options: Partial<Parameters<typeof createArtifactStore>[0]> = {}) {
  const next = createArtifactStore({ workspacePath: workspace, clock, logger: quiet, ...options })
  next.load()
  return next
}
async function codeOf(promise: Promise<unknown>): Promise<string | undefined> {
  try { await promise; return undefined } catch (error) { return error instanceof ArtifactError ? error.code : `unexpected ${String(error)}` }
}

beforeEach(async () => {
  workspace = makeTestTemp('artifacts-')
  now = Date.parse('2026-11-11T10:00:00Z')
  store = await open()
})
afterEach(async () => {
  await store.close()
  await fs.rm(workspace, { recursive: true, force: true })
})

describe('creating artifacts', () => {
  it('T-U-025 slugs the label into a folder, adds -2 / -3 on collisions, and writes the kind’s file', async () => {
    const first = await store.create({ label: 'Vendor comparison', creatorChat: null })
    const second = await store.create({ label: 'Vendor comparison', creatorChat: null })
    const third = await store.create({ label: 'Vendor comparison', kind: 'html', creatorChat: null })
    expect([first, second, third].map(created => created.record.path)).toStrictEqual([
      `${TEST_PROJECT_DIR}/artifacts/vendor-comparison`, `${TEST_PROJECT_DIR}/artifacts/vendor-comparison-2`, `${TEST_PROJECT_DIR}/artifacts/vendor-comparison-3`])
    expect(fsSync.existsSync(path.join(workspace, `${TEST_PROJECT_DIR}/artifacts/vendor-comparison/artifact.jsx`))).toBe(true)
    expect(fsSync.existsSync(path.join(workspace, `${TEST_PROJECT_DIR}/artifacts/vendor-comparison-3/artifact.html`))).toBe(true)
    expect(store.summary(first.id, false).file).toBe(`${TEST_PROJECT_DIR}/artifacts/vendor-comparison/artifact.jsx`)
  })

  it('T-U-025 uses a given folder name and skips one that already exists on disk', async () => {
    await fs.mkdir(path.join(workspace, `${TEST_PROJECT_DIR}/artifacts/tips`), { recursive: true })
    const created = await store.create({ label: 'Tip calculator', folder: 'tips', creatorChat: null })
    expect(created.record.path).toBe(`${TEST_PROJECT_DIR}/artifacts/tips-2`)
  })

  it('T-U-026 refuses an empty or blank label and a folder with other characters', async () => {
    await expect(codeOf(store.create({ label: '', creatorChat: null }))).resolves.toBe('invalid-label')
    await expect(codeOf(store.create({ label: '   \t', creatorChat: null }))).resolves.toBe('invalid-label')
    await expect(codeOf(store.create({ label: 'Ok', folder: 'Bad Folder', creatorChat: null }))).resolves.toBe('invalid-folder')
    await expect(codeOf(store.create({ label: 'Ok', folder: '../escape', creatorChat: null }))).resolves.toBe('invalid-folder')
    await expect(codeOf(store.create({ label: 'Ok', kind: 'tsx' as never, creatorChat: null }))).resolves.toBe('invalid-kind')
    expect(store.ids()).toStrictEqual([])
  })

  it('T-U-026 an unwritable .cooperate gives write-failed and registers nothing', async () => {
    // A file where the artifacts folder should be makes every folder write fail.
    await fs.mkdir(path.join(workspace, TEST_PROJECT_DIR), { recursive: true })
    await fs.writeFile(path.join(workspace, `${TEST_PROJECT_DIR}/artifacts`), 'not a folder')
    await store.close()
    store = await open()
    await expect(codeOf(store.create({ label: 'Chart', creatorChat: null }))).resolves.toBe('write-failed')
    expect(store.ids()).toStrictEqual([])
  })

  it('T-U-027 two creates with one label at once get different folders', async () => {
    const [a, b] = await Promise.all([store.create({ label: 'Same', creatorChat: 'actor-a' }), store.create({ label: 'Same', creatorChat: 'actor-b' })])
    expect(a.record.path).not.toBe(b.record.path)
    expect(a.id).not.toBe(b.id)
    expect(store.ids()).toHaveLength(2)
  })

  it('persists large sizes and clamps dimensions below the viewer minimum', async () => {
    const big = await store.create({ label: 'Big', size: { width: 9000, height: 100 }, creatorChat: null })
    expect(big.record.size).toStrictEqual({ width: 9000, height: 280 })
    await store.setSize(big.id, { width: 2100, height: 1500 })
    await store.close()
    store = await open()
    expect(store.get(big.id).size).toStrictEqual({ width: 2100, height: 1500 })
  })
})

describe('the registry', () => {
  it('T-U-043 writes every field on create with an id like art_ and six hex digits', async () => {
    const { id } = await store.create({ label: 'Launch checklist', creatorChat: 'pi-actor-1' })
    expect(id).toMatch(/^art_[0-9a-f]{6}$/)
    const saved = JSON.parse(await fs.readFile(path.join(workspace, `${TEST_PROJECT_DIR}/artifacts/registry.json`), 'utf8'))
    expect(saved[id]).toMatchObject({ label: 'Launch checklist', path: `${TEST_PROJECT_DIR}/artifacts/launch-checklist`, kind: 'jsx',
      creatorChat: 'pi-actor-1', readyHash: null, readyAt: null, size: null })
    expect(typeof saved[id].createdAt).toBe('string')
    expect(saved[id].updatedAt).toBe(saved[id].createdAt)
  })

  it('T-U-043 updatedAt follows file changes and not renames', async () => {
    const { id, record } = await store.create({ label: 'Chart', creatorChat: null })
    const file = store.filePath(id)
    // Whole seconds avoid Linux utimes floating-point rounding a millisecond
    // below the requested time; this case tests updates, not FS precision.
    const later = new Date(Math.ceil(Date.parse(record.updatedAt) / 1000) * 1000 + 60_000)
    await fs.writeFile(file, 'export default () => <p>v2</p>')
    await fs.utimes(file, later, later)
    expect(store.get(id).updatedAt).toBe(later.toISOString())
    await store.rename(id, 'Renamed chart')
    expect(store.get(id).updatedAt).toBe(later.toISOString())
    expect(store.get(id).label).toBe('Renamed chart')
  })

  it('T-U-043 updatedAt does not change when the artifact is kept in the workspace', async () => {
    const { id, record } = await store.create({ label: 'Chart', creatorChat: null })
    const later = new Date(Date.parse(record.updatedAt) + 60_000)
    await fs.utimes(store.filePath(id), later, later)
    const before = store.get(id).updatedAt
    now += 3_600_000
    await store.relocate(id, 'artifacts/chart')
    expect(store.get(id).updatedAt).toBe(before)
    expect(store.get(id).createdAt).toBe(record.createdAt)
  })

  it('T-U-044 a folder deleted by hand is listed as missing', async () => {
    const { id, record } = await store.create({ label: 'Gone', creatorChat: null })
    await fs.rm(path.join(workspace, record.path), { recursive: true })
    expect(store.summary(id, false).missing).toBe(true)
    expect(store.isMissing(id)).toBe(true)
  })

  it('T-U-044 a corrupt registry is quarantined and an empty registry used', async () => {
    await store.create({ label: 'Kept', creatorChat: null })
    await store.close()
    const file = path.join(workspace, `${TEST_PROJECT_DIR}/artifacts/registry.json`)
    await fs.writeFile(file, '{ not json')
    store = await open()
    expect(store.ids()).toStrictEqual([])
    const names = await fs.readdir(path.dirname(file))
    expect(names.some(name => name.startsWith('registry.json') && name !== 'registry.json')).toBe(true)
  })

  it('T-U-044 folders under .cooperate/artifacts are not adopted without an entry', async () => {
    await fs.mkdir(path.join(workspace, `${TEST_PROJECT_DIR}/artifacts/stray`), { recursive: true })
    await fs.writeFile(path.join(workspace, `${TEST_PROJECT_DIR}/artifacts/stray/artifact.jsx`), 'export default () => null')
    await store.close()
    store = await open()
    expect(store.ids()).toStrictEqual([])
  })

  it('drops entries with a bad id or shape when loading', async () => {
    const dir = path.join(workspace, `${TEST_PROJECT_DIR}/artifacts`)
    await fs.mkdir(dir, { recursive: true })
    const good = { label: 'Ok', path: `${TEST_PROJECT_DIR}/artifacts/ok`, kind: 'jsx', creatorChat: null, createdAt: 'a', updatedAt: 'a', readyHash: null, readyAt: null, size: null }
    await fs.writeFile(path.join(dir, 'registry.json'), JSON.stringify({ art_abc123: good, art_xyz: good, art_def456: { ...good, kind: 'svg' } }))
    await store.close()
    store = await open()
    expect(store.ids()).toStrictEqual(['art_abc123'])
  })

  it('resolves an artifact by id or folder name, and fails with not-found otherwise', async () => {
    const { id } = await store.create({ label: 'Tip calculator', creatorChat: null })
    expect(store.resolve(id)).toBe(id)
    expect(store.resolve('tip-calculator')).toBe(id)
    expect(() => store.resolve('nope')).toThrow(ArtifactError)
    expect(() => store.resolve('')).toThrow(/No artifact/)
  })

  it('T-U-025 a new artifact never takes a folder name a kept artifact still uses, so the name keeps addressing one artifact', async () => {
    const kept = await store.create({ label: 'Chart', creatorChat: null })
    await store.relocate(kept.id, 'artifacts/chart')
    const next = await store.create({ label: 'Chart', creatorChat: null })
    expect(next.record.path).toBe(`${TEST_PROJECT_DIR}/artifacts/chart-2`)
    expect(store.resolve('chart')).toBe(kept.id)
    expect(store.resolve('chart-2')).toBe(next.id)
    expect(store.resolve('artifacts/chart')).toBe(kept.id)
  })

  it('T-U-031 a folder name two artifacts share is refused, naming both ids; the full path still resolves', async () => {
    const kept = await store.create({ label: 'Chart', creatorChat: null })
    const other = await store.create({ label: 'Other', creatorChat: null })
    // A registry written before names were kept unique.
    await store.close()
    const file = path.join(workspace, `${TEST_PROJECT_DIR}/artifacts/registry.json`)
    const saved = JSON.parse(await fs.readFile(file, 'utf8'))
    saved[kept.id].path = 'artifacts/chart'
    saved[other.id].path = `${TEST_PROJECT_DIR}/artifacts/chart`
    await fs.writeFile(file, JSON.stringify(saved))
    store = await open()
    expect(() => store.resolve('chart')).toThrow(/More than one artifact/)
    expect(() => store.resolve('chart')).toThrow(new RegExp(`${kept.id}.*${other.id}|${other.id}.*${kept.id}`))
    expect(store.resolve('artifacts/chart')).toBe(kept.id)
    expect(store.resolve(`${TEST_PROJECT_DIR}/artifacts/chart`)).toBe(other.id)
  })
})

describe('ready versions', () => {
  it('T-U-012 writes without show leave the ready version unchanged; show sets it to the current file', async () => {
    const { id } = await store.create({ label: 'Chart', creatorChat: null })
    await fs.writeFile(store.filePath(id), 'A')
    await store.markReady(id)
    expect((await store.readyText(id))?.text).toBe('A')
    for (const text of ['B', 'C', 'D']) await fs.writeFile(store.filePath(id), text)
    expect((await store.readyText(id))?.text).toBe('A')
    expect(store.get(id).readyHash).toBe(hashText('A'))
    await store.markReady(id)
    expect((await store.readyText(id))?.text).toBe('D')
  })

  it('T-U-012 an artifact with no ready version has no ready text (writing state)', async () => {
    const { id } = await store.create({ label: 'Chart', creatorChat: null })
    await expect(store.readyText(id)).resolves.toBeNull()
    expect(store.summary(id, false).ready).toBe(false)
  })

  it('T-U-013 the end-of-turn path marks the latest file ready only when it changed', async () => {
    const { id } = await store.create({ label: 'Chart', creatorChat: null })
    await fs.writeFile(store.filePath(id), 'first')
    await expect(store.markReadyIfChanged(id)).resolves.toBe(true)
    await expect(store.markReadyIfChanged(id)).resolves.toBe(false)
    await fs.writeFile(store.filePath(id), 'second')
    await expect(store.markReadyIfChanged(id)).resolves.toBe(true)
    expect((await store.readyText(id))?.text).toBe('second')
  })

  it('T-U-014 the ready version survives a store reload, and later unready writes are not shown', async () => {
    const { id } = await store.create({ label: 'Chart', creatorChat: null })
    await fs.writeFile(store.filePath(id), 'ready one')
    await store.markReady(id)
    await fs.writeFile(store.filePath(id), 'half written')
    await store.close()
    store = await open()
    expect((await store.readyText(id))?.text).toBe('ready one')
  })

  it('markReady on a missing file fails with not-found', async () => {
    const { id, record } = await store.create({ label: 'Chart', creatorChat: null })
    await fs.rm(path.join(workspace, record.path), { recursive: true })
    await expect(codeOf(store.markReady(id))).resolves.toBe('not-found')
    await expect(store.markReadyIfChanged(id)).resolves.toBe(false)
  })

  it('notifies subscribers when an artifact changes', async () => {
    const seen: string[] = []
    store.subscribe(id => seen.push(id))
    const { id } = await store.create({ label: 'Chart', creatorChat: null })
    await store.markReady(id)
    await store.rename(id, 'New')
    expect(seen).toStrictEqual([id, id, id])
  })

  it('finds an artifact by its file path', async () => {
    const { id } = await store.create({ label: 'Chart', creatorChat: null })
    expect(store.findByFile(store.filePath(id))).toBe(id)
    expect(store.findByFile(path.join(workspace, 'other.jsx'))).toBeUndefined()
  })
})

describe('renaming (REQ-019)', () => {
  it('T-U-045 renaming one under .cooperate/artifacts changes the label only: the folder, the file and updatedAt stay', async () => {
    const { id, record } = await store.create({ label: 'Vendor comparison', creatorChat: 'chat-1' })
    await fs.writeFile(store.filePath(id), 'export default () => <p>v1</p>')
    await store.markReady(id)
    const before = { ...store.get(id) }
    const stat = await fs.stat(store.filePath(id))
    now += 60_000
    const renamed = await store.rename(id, '  Supplier comparison  ')
    expect(renamed.label).toBe('Supplier comparison')
    expect(store.get(id)).toStrictEqual({ ...before, label: 'Supplier comparison' })
    expect(store.get(id).path).toBe(record.path)
    await expect(fs.readFile(store.filePath(id), 'utf8')).resolves.toBe('export default () => <p>v1</p>')
    expect((await fs.stat(store.filePath(id))).mtimeMs).toBe(stat.mtimeMs)
    await expect(fs.readdir(path.join(workspace, `${TEST_PROJECT_DIR}/artifacts`))).resolves.toContain('vendor-comparison')
    // The folder name still addresses it; the label is free to repeat.
    expect(store.resolve('vendor-comparison')).toBe(id)
  })

  it('T-U-045 an empty, blank or over-long label is refused and the old label stays', async () => {
    const { id } = await store.create({ label: 'Vendor comparison', creatorChat: null })
    const seen: string[] = []
    store.subscribe(changed => seen.push(changed))
    for (const label of ['', '   ', '\t\n', 'x'.repeat(201), undefined as unknown as string]) {
      await expect(codeOf(store.rename(id, label)), JSON.stringify(label)).resolves.toBe('invalid-label')
    }
    expect(store.get(id).label).toBe('Vendor comparison')
    expect(seen).toStrictEqual([])
  })

  it('a kept artifact\'s folder follows its new label, beside where it was; the id, the file and updatedAt stay', async () => {
    const { id } = await store.create({ label: 'Vendor comparison', creatorChat: null })
    await fs.writeFile(store.filePath(id), 'export default () => <p>v1</p>')
    await store.relocate(id, 'docs/vendor-comparison')
    const before = store.get(id).updatedAt
    const seen: string[] = []
    store.subscribe(changed => seen.push(changed))
    now += 60_000
    const renamed = await store.rename(id, 'Supplier comparison')
    expect(renamed).toMatchObject({ label: 'Supplier comparison', path: 'docs/supplier-comparison' })
    expect(store.get(id)).toMatchObject({ label: 'Supplier comparison', path: 'docs/supplier-comparison', updatedAt: before })
    expect(fsSync.existsSync(path.join(workspace, 'docs/vendor-comparison'))).toBe(false)
    await expect(fs.readFile(store.filePath(id), 'utf8')).resolves.toBe('export default () => <p>v1</p>')
    expect(store.summary(id, false).missing).toBeUndefined()
    expect(seen.length).toBeGreaterThan(0)
  })

  it('a kept artifact\'s new folder name is made safe for a folder, numbered past a name taken, and not changed when it already fits', async () => {
    const { id } = await store.create({ label: 'Chart', creatorChat: null })
    await store.relocate(id, 'docs/chart')
    await fs.mkdir(path.join(workspace, 'docs/q3-revenue-2026'), { recursive: true })
    await fs.writeFile(path.join(workspace, 'docs/q3-revenue-2026/notes.md'), 'mine')
    expect((await store.rename(id, 'Q3 Revenue: 2026!')).path).toBe('docs/q3-revenue-2026-2')
    await expect(fs.readFile(path.join(workspace, 'docs/q3-revenue-2026/notes.md'), 'utf8')).resolves.toBe('mine')
    expect((await store.rename(id, 'q3 revenue 2026')).path).toBe('docs/q3-revenue-2026-2')
    expect((await store.rename(id, 'Café ☕')).path).toBe('docs/cafe')
    expect((await store.rename(id, '★★★')).path).toBe('docs/artifact')
  })

  it('when a kept artifact\'s folder can\'t be moved, the new label stands and the artifact stays where it was', async () => {
    let failing = false
    await store.close()
    store = await open({ moveFolder: async (from, to) => { if (failing) throw Object.assign(new Error('busy'), { code: 'EBUSY' }); await moveFolder(from, to) } })
    const { id } = await store.create({ label: 'Chart', creatorChat: null })
    await store.relocate(id, 'docs/chart')
    failing = true
    const renamed = await store.rename(id, 'Revenue')
    expect(renamed).toMatchObject({ label: 'Revenue', path: 'docs/chart' })
    expect(store.get(id)).toMatchObject({ label: 'Revenue', path: 'docs/chart' })
    expect(fsSync.existsSync(store.filePath(id))).toBe(true)
    expect(fsSync.existsSync(path.join(workspace, 'docs/revenue'))).toBe(false)
  })

  it('T-U-045 renaming an artifact that was deleted fails with not-found', async () => {
    const { id } = await store.create({ label: 'Gone', creatorChat: null })
    await store.remove(id)
    await expect(codeOf(store.rename(id, 'Still here?'))).resolves.toBe('not-found')
  })
})

describe('keep in workspace and move (REQ-020)', () => {
  async function made(label = 'Vendor comparison') {
    const created = await store.create({ label, creatorChat: 'chat-1' })
    await fs.writeFile(store.filePath(created.id), 'export default () => <p>kept</p>')
    await fs.writeFile(path.join(workspace, created.record.path, 'changes.json'), '{"note":"x"}')
    await store.markReady(created.id)
    return created
  }

  it('T-U-046 moves the folder to a folder that does not exist, updates the path, keeps the id and the file', async () => {
    const { id, record } = await made()
    expect(store.summary(id, false).kept).toBe(false)
    const before = { ...store.get(id) }
    now += 60_000
    const seen: Array<[string, boolean | undefined]> = []
    store.subscribe((changed, removed) => seen.push([changed, removed]))
    const moved = await store.relocate(id, path.join(workspace, 'artifacts', 'vendor-comparison'))
    expect(moved.path).toBe('artifacts/vendor-comparison')
    expect(store.ids()).toStrictEqual([id])
    // Only the path changed: the label, the creator chat, the ready version and updatedAt are as they were.
    expect(store.get(id)).toStrictEqual({ ...before, path: 'artifacts/vendor-comparison' })
    expect(store.get(id).updatedAt).toBe(before.updatedAt)
    expect(store.get(id).creatorChat).toBe('chat-1')
    await expect(fs.readFile(path.join(workspace, 'artifacts/vendor-comparison/artifact.jsx'), 'utf8')).resolves.toBe('export default () => <p>kept</p>')
    await expect(fs.readFile(path.join(workspace, 'artifacts/vendor-comparison/changes.json'), 'utf8')).resolves.toBe('{"note":"x"}')
    expect(fsSync.existsSync(path.join(workspace, record.path))).toBe(false)
    expect(store.summary(id, false)).toMatchObject({ kept: true, folder: 'artifacts/vendor-comparison', file: 'artifacts/vendor-comparison/artifact.jsx' })
    expect(store.summary(id, false).missing).toBeUndefined()
    expect(store.isKept(id)).toBe(true)
    expect(seen).toStrictEqual([[id, undefined]])
    // Everything that reads the artifact keeps working from the new place.
    expect((await store.readyText(id))?.text).toBe('export default () => <p>kept</p>')
    expect(store.findByFile(path.join(workspace, 'artifacts/vendor-comparison/artifact.jsx'))).toBe(id)
    expect(store.resolve('vendor-comparison')).toBe(id)
    await fs.writeFile(store.filePath(id), 'edited where it is kept')
    await expect(store.markReadyIfChanged(id)).resolves.toBe(true)
    expect((await store.readyText(id))?.text).toBe('edited where it is kept')
  })

  it('T-U-046 moves into an existing empty folder, given as a workspace-relative path', async () => {
    const { id } = await made()
    await fs.mkdir(path.join(workspace, 'docs/reports'), { recursive: true })
    // Finder leaves this behind in a folder made in the picker; the folder still counts as empty.
    await fs.writeFile(path.join(workspace, 'docs/reports/.DS_Store'), '')
    expect((await store.relocate(id, 'docs/reports')).path).toBe('docs/reports')
    expect((await fs.readdir(path.join(workspace, 'docs/reports'))).sort()).toStrictEqual(['artifact.jsx', 'changes.json'])
  })

  it('T-U-046 a kept artifact can be moved again, and survives a reload', async () => {
    const { id } = await made()
    await store.relocate(id, 'artifacts/one')
    await store.relocate(id, 'artifacts/two')
    expect(fsSync.existsSync(path.join(workspace, 'artifacts/one'))).toBe(false)
    await store.close()
    store = await open()
    expect(store.get(id).path).toBe('artifacts/two')
    expect(store.summary(id, false).kept).toBe(true)
    await expect(store.currentText(id)).resolves.toBe('export default () => <p>kept</p>')
  })

  it('T-U-047 refuses a folder outside the workspace, the workspace root, a non-empty folder, a file and anything inside .cooperate', async () => {
    const { id, record } = await made()
    const outside = await fs.mkdtemp(path.join(testTempFolder(), 'artifacts-outside-'))
    await fs.mkdir(path.join(workspace, 'src'), { recursive: true })
    await fs.writeFile(path.join(workspace, 'src/index.ts'), 'x')
    await fs.writeFile(path.join(workspace, 'a-file'), 'x')
    await fs.symlink(outside, path.join(workspace, 'link-out'))
    await fs.symlink(path.join(workspace, 'a-file'), path.join(workspace, 'link-to-file'))
    await fs.mkdir(path.join(workspace, 'empty-dir'))
    await fs.symlink(path.join(workspace, 'empty-dir'), path.join(workspace, 'link-to-folder'))
    try {
      const refused: Array<[string, string]> = [
        [outside, 'outside-workspace'], [path.join(outside, 'new'), 'outside-workspace'], ['../elsewhere', 'outside-workspace'],
        // Through a symlink that leads out of the workspace.
        ['link-out/new', 'outside-workspace'],
        [workspace, 'workspace-root'], ['.', 'workspace-root'],
        ['src', 'not-empty'],
        // A file, or a link to one, is not a folder; a link to an (empty) folder is still refused.
        ['a-file', 'not-a-folder'], ['link-to-file', 'not-a-folder'], ['link-to-folder', 'not-empty'],
        [TEST_PROJECT_DIR, 'inside-cate'], [`${TEST_PROJECT_DIR}/artifacts/other`, 'inside-cate'], [`${TEST_PROJECT_DIR}/boards/x`, 'inside-cate'],
        [record.path, 'inside-cate'],
        ['', 'bad-args'], ['   ', 'bad-args'],
      ]
      for (const [destination, code] of refused) await expect(codeOf(store.relocate(id, destination)), destination).resolves.toBe(code)
      await expect(codeOf(store.relocate('art_ffffff', 'artifacts/x'))).resolves.toBe('not-found')
      // Nothing changed.
      expect(store.get(id).path).toBe(record.path)
      await expect(store.currentText(id)).resolves.toBe('export default () => <p>kept</p>')
      await expect(fs.readdir(outside)).resolves.toStrictEqual([])
      await expect(fs.readdir(path.join(workspace, 'src'))).resolves.toStrictEqual(['index.ts'])
    } finally { await fs.rm(outside, { recursive: true, force: true }) }
  })

  it('T-U-046 a workspace opened through a symlink accepts a picked folder that comes back as its real path', async () => {
    const { id } = await made()
    const real = await fs.realpath(workspace)
    const linked = path.join(await fs.mkdtemp(path.join(testTempFolder(), 'artifacts-link-')), 'workspace')
    await fs.symlink(real, linked)
    await store.close()
    store = await open({ workspacePath: linked })
    try {
      expect((await store.relocate(id, path.join(real, 'artifacts', 'x'))).path).toBe('artifacts/x')
      await expect(store.currentText(id)).resolves.toBe('export default () => <p>kept</p>')
      // The path as written (through the link) is accepted too, and the link still cannot lead out.
      expect((await store.relocate(id, path.join(linked, 'artifacts', 'y'))).path).toBe('artifacts/y')
      expect(store.summary(id, false)).toMatchObject({ kept: true, folder: 'artifacts/y' })
    } finally { await fs.rm(path.dirname(linked), { recursive: true, force: true }) }
  })

  it('T-U-047 a folder that holds, or sits inside, another artifact’s folder is refused', async () => {
    const first = await made('First')
    const second = await made('Second')
    // First is kept in artifacts/ itself; Second may not go inside it.
    await store.relocate(first.id, 'artifacts')
    await expect(codeOf(store.relocate(second.id, 'artifacts/second'))).resolves.toBe('other-artifact')
    await expect(codeOf(store.relocate(second.id, 'artifacts'))).resolves.toBe('other-artifact')
    // The other way round: Second kept at docs/second; First may not move to docs, which holds it.
    await store.relocate(first.id, 'elsewhere/first')
    await store.relocate(second.id, 'docs/second')
    await expect(codeOf(store.relocate(first.id, 'docs'))).resolves.toBe('other-artifact')
    await expect(codeOf(store.relocate(first.id, 'docs/second/inner'))).resolves.toBe('other-artifact')
    expect(store.get(first.id).path).toBe('elsewhere/first')
    expect(store.get(second.id).path).toBe('docs/second')
    // Side by side is fine.
    expect((await store.relocate(first.id, 'docs/first')).path).toBe('docs/first')
  })

  it('T-U-047 across volumes, a copy that completed is kept even when removing the source fails half-way', async () => {
    await store.close()
    const exdev = async () => { throw Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' }) }
    // The source clean-up removes changes.json, then fails with artifact.jsx still there.
    const rm = async (target: string) => { await fs.rm(path.join(target, 'changes.json')); throw new Error('EBUSY: resource busy') }
    const warned: unknown[] = []
    store = await open({ moveFolder: (from, to) => moveFolder(from, to, { rename: exdev, cp: fs.cp, rm }, { warn: (...args: unknown[]) => warned.push(args) }) })
    const { id } = await made()
    expect((await store.relocate(id, 'artifacts/vendor')).path).toBe('artifacts/vendor')
    expect((await fs.readdir(path.join(workspace, 'artifacts/vendor'))).sort()).toStrictEqual(['artifact.jsx', 'changes.json'])
    await expect(fs.readFile(path.join(workspace, 'artifacts/vendor/changes.json'), 'utf8')).resolves.toBe('{"note":"x"}')
    await expect(store.currentText(id)).resolves.toBe('export default () => <p>kept</p>')
    expect(warned).toHaveLength(1)
    // A leftover of the old folder does not take the name from the next artifact made like it.
    expect((await store.create({ label: 'Vendor comparison', creatorChat: null })).record.path).toBe(`${TEST_PROJECT_DIR}/artifacts/vendor-comparison-2`)
  })

  it('T-U-047 across volumes, a copy that fails part-way is rolled back and the source is untouched', async () => {
    await store.close()
    const exdev = async () => { throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' }) }
    const cp = async (from: string, to: string) => { await fs.mkdir(to, { recursive: true }); await fs.copyFile(path.join(from, 'artifact.jsx'), path.join(to, 'artifact.jsx')); throw new Error('ENOSPC: no space left on device') }
    store = await open({ moveFolder: (from, to) => moveFolder(from, to, { rename: exdev, cp, rm: fs.rm }, quiet) })
    const { id, record } = await made()
    await expect(store.relocate(id, 'artifacts/vendor')).rejects.toMatchObject({ code: 'move-failed' })
    expect(store.get(id).path).toBe(record.path)
    expect((await fs.readdir(path.join(workspace, record.path))).sort()).toStrictEqual(['artifact.jsx', 'changes.json'])
    expect(fsSync.existsSync(path.join(workspace, 'artifacts/vendor'))).toBe(false)
  })

  it('T-U-047 a kept artifact cannot move to where it is or into its own folder', async () => {
    const { id } = await made()
    await store.relocate(id, 'artifacts/vendor')
    await expect(codeOf(store.relocate(id, 'artifacts/vendor'))).resolves.toBe('same-folder')
    await expect(codeOf(store.relocate(id, 'artifacts/vendor/inner'))).resolves.toBe('inside-itself')
    expect(store.get(id).path).toBe('artifacts/vendor')
  })

  it('T-U-047 an artifact whose folder is gone cannot be kept', async () => {
    const { id, record } = await made()
    await fs.rm(path.join(workspace, record.path), { recursive: true })
    await expect(codeOf(store.relocate(id, 'artifacts/x'))).resolves.toBe('not-found')
    expect(fsSync.existsSync(path.join(workspace, 'artifacts/x'))).toBe(false)
  })

  it('T-U-047 a move that fails half-way is rolled back: the artifact stays where it was and nothing is left behind', async () => {
    await store.close()
    // Copies one file to the destination, then fails (a disk filling up on another volume).
    store = await open({ moveFolder: async (from, to) => {
      await fs.mkdir(to, { recursive: true })
      await fs.copyFile(path.join(from, 'artifact.jsx'), path.join(to, 'artifact.jsx'))
      throw new Error('ENOSPC: no space left on device')
    } })
    const { id, record } = await made()
    const seen: string[] = []
    store.subscribe(changed => seen.push(changed))
    await expect(store.relocate(id, 'artifacts/vendor')).rejects.toMatchObject({ code: 'move-failed', message: expect.stringContaining('no space left') })
    expect(store.get(id).path).toBe(record.path)
    expect((await fs.readdir(path.join(workspace, record.path))).sort()).toStrictEqual(['artifact.jsx', 'changes.json'])
    expect(fsSync.existsSync(path.join(workspace, 'artifacts/vendor'))).toBe(false)
    expect(store.summary(id, false).kept).toBe(false)
    expect(seen).toStrictEqual([])
    // An empty folder the user picked is still there, and still empty.
    await fs.mkdir(path.join(workspace, 'picked'))
    await expect(store.relocate(id, 'picked')).rejects.toMatchObject({ code: 'move-failed' })
    await expect(fs.readdir(path.join(workspace, 'picked'))).resolves.toStrictEqual([])
  })

  it('T-U-047 a move that fails after the folder landed is moved back', async () => {
    await store.close()
    let fail = false
    store = await open({ moveFolder: async (from, to) => { await fs.rename(from, to); if (fail && !to.includes(TEST_PROJECT_DIR)) { fail = false; throw new Error('late failure') } } })
    const { id, record } = await made()
    fail = true
    await expect(store.relocate(id, 'artifacts/vendor')).rejects.toMatchObject({ code: 'move-failed' })
    expect(store.get(id).path).toBe(record.path)
    await expect(store.currentText(id)).resolves.toBe('export default () => <p>kept</p>')
    expect(fsSync.existsSync(path.join(workspace, 'artifacts/vendor'))).toBe(false)
  })
})

describe('deleting (REQ-021)', () => {
  it('T-U-048 delete removes the folder, the registry entry and the ready copy, and says it was removed', async () => {
    const keep = await store.create({ label: 'Stays', creatorChat: null })
    const { id, record } = await store.create({ label: 'Vendor comparison', creatorChat: 'chat-1' })
    await fs.writeFile(store.filePath(id), 'export default () => null')
    await store.markReady(id)
    const ready = path.join(workspace, `${TEST_PROJECT_DIR}/artifacts/.ready`, `${id}.jsx`)
    expect(fsSync.existsSync(ready)).toBe(true)
    const seen: Array<[string, boolean | undefined]> = []
    store.subscribe((changed, removed) => seen.push([changed, removed]))
    await store.remove(id)
    expect(fsSync.existsSync(path.join(workspace, record.path))).toBe(false)
    expect(fsSync.existsSync(ready)).toBe(false)
    expect(store.ids()).toStrictEqual([keep.id])
    expect(store.has(id)).toBe(false)
    expect(seen).toStrictEqual([[id, true]])
    expect(() => store.resolve('vendor-comparison')).toThrow(ArtifactError)
    // The other artifact is untouched, and the entry stays gone after a reload.
    expect(fsSync.existsSync(store.filePath(keep.id))).toBe(true)
    await store.close()
    store = await open()
    expect(store.ids()).toStrictEqual([keep.id])
  })

  it('T-U-048 delete removes a kept artifact from its workspace folder and leaves its neighbours', async () => {
    const { id } = await store.create({ label: 'Kept', creatorChat: null })
    await fs.mkdir(path.join(workspace, 'artifacts'), { recursive: true })
    await fs.writeFile(path.join(workspace, 'artifacts/README.md'), 'mine')
    await store.relocate(id, 'artifacts/kept')
    await store.remove(id)
    await expect(fs.readdir(path.join(workspace, 'artifacts'))).resolves.toStrictEqual(['README.md'])
    expect(store.ids()).toStrictEqual([])
  })

  it('T-U-048 a folder already gone still removes the entry', async () => {
    const { id, record } = await store.create({ label: 'Gone', creatorChat: null })
    await fs.rm(path.join(workspace, record.path), { recursive: true })
    await store.remove(id)
    expect(store.ids()).toStrictEqual([])
  })

  it('T-U-048 a symlink inside the folder is removed, not followed', async () => {
    const outside = await fs.mkdtemp(path.join(testTempFolder(), 'artifacts-outside-'))
    try {
      await fs.writeFile(path.join(outside, 'precious.txt'), 'keep me')
      await fs.mkdir(path.join(outside, 'dir'))
      await fs.writeFile(path.join(outside, 'dir/also.txt'), 'keep me too')
      const { id, record } = await store.create({ label: 'Linked', creatorChat: null })
      await fs.symlink(path.join(outside, 'dir'), path.join(workspace, record.path, 'linked-dir'))
      await fs.symlink(path.join(outside, 'precious.txt'), path.join(workspace, record.path, 'linked-file'))
      await store.remove(id)
      expect(fsSync.existsSync(path.join(workspace, record.path))).toBe(false)
      await expect(fs.readFile(path.join(outside, 'precious.txt'), 'utf8')).resolves.toBe('keep me')
      await expect(fs.readFile(path.join(outside, 'dir/also.txt'), 'utf8')).resolves.toBe('keep me too')
    } finally { await fs.rm(outside, { recursive: true, force: true }) }
  })

  it('T-U-048 a folder that is itself a symlink loses the link only', async () => {
    const outside = await fs.mkdtemp(path.join(testTempFolder(), 'artifacts-outside-'))
    try {
      const { id, record } = await store.create({ label: 'Linked', creatorChat: null })
      const folder = path.join(workspace, record.path)
      await fs.rename(folder, path.join(outside, 'real'))
      await fs.symlink(path.join(outside, 'real'), folder)
      await store.remove(id)
      expect(fsSync.existsSync(folder)).toBe(false)
      expect(fsSync.existsSync(path.join(outside, 'real/artifact.jsx'))).toBe(true)
      expect(store.ids()).toStrictEqual([])
    } finally { await fs.rm(outside, { recursive: true, force: true }) }
  })

  it('T-U-048 two entries on one linked scratch folder: neither delete takes the link from the other', async () => {
    const outside = await fs.mkdtemp(path.join(testTempFolder(), 'artifacts-outside-'))
    try {
      const first = await store.create({ label: 'First', creatorChat: null })
      const second = await store.create({ label: 'Second', creatorChat: null })
      const folder = path.join(workspace, first.record.path)
      await fs.rename(folder, path.join(outside, 'real'))
      await fs.symlink(path.join(outside, 'real'), folder)
      // A registry edited by hand, or merged: the second entry names the first one's folder.
      await store.close()
      const file = path.join(workspace, `${TEST_PROJECT_DIR}/artifacts/registry.json`)
      const saved = JSON.parse(await fs.readFile(file, 'utf8'))
      saved[second.id].path = first.record.path
      await fs.writeFile(file, JSON.stringify(saved))
      store = await open()
      for (const id of [first.id, second.id]) await expect(store.remove(id)).rejects.toMatchObject({ code: 'delete-failed' })
      expect(store.has(first.id)).toBe(true)
      expect(store.has(second.id)).toBe(true)
      expect((await fs.lstat(folder)).isSymbolicLink()).toBe(true)
      expect(fsSync.existsSync(path.join(outside, 'real/artifact.jsx'))).toBe(true)
    } finally { await fs.rm(outside, { recursive: true, force: true }) }
  })

  it('T-U-048 an entry edited to point at the workspace, .cooperate or outside is never deleted from disk; the delete fails and the entry stays', async () => {
    const outside = await fs.mkdtemp(path.join(testTempFolder(), 'artifacts-outside-'))
    try {
      await fs.writeFile(path.join(outside, 'artifact.jsx'), 'precious')
      await fs.symlink(outside, path.join(workspace, 'link-out'))
      await fs.mkdir(path.join(workspace, 'link-out', 'deep'))
      await fs.writeFile(path.join(workspace, 'link-out', 'deep', 'artifact.jsx'), 'precious')
      // Folders that are not the artifact's: source code, git's own, another board store, the ready copies.
      await fs.mkdir(path.join(workspace, 'src'))
      await fs.writeFile(path.join(workspace, 'src/index.ts'), 'code')
      await fs.mkdir(path.join(workspace, '.git/objects'), { recursive: true })
      await fs.writeFile(path.join(workspace, '.git/HEAD'), 'ref: refs/heads/main')
      await fs.mkdir(path.join(workspace, `${TEST_PROJECT_DIR}/boards`), { recursive: true })
      await fs.writeFile(path.join(workspace, `${TEST_PROJECT_DIR}/boards/board.json`), '{}')
      const { id } = await store.create({ label: 'Edited', creatorChat: null })
      await store.markReady(id)
      const file = path.join(workspace, `${TEST_PROJECT_DIR}/artifacts/registry.json`)
      for (const bad of ['.', TEST_PROJECT_DIR, `${TEST_PROJECT_DIR}/artifacts`, '..', 'link-out/deep', '.git', '.git/objects', `${TEST_PROJECT_DIR}/boards`, `${TEST_PROJECT_DIR}/artifacts/.ready`]) {
        await store.close()
        const saved = JSON.parse(await fs.readFile(file, 'utf8'))
        saved[id].path = bad
        await fs.writeFile(file, JSON.stringify(saved))
        store = await open()
        await expect(store.remove(id), bad).rejects.toMatchObject({ code: 'delete-failed' })
        expect(store.has(id), bad).toBe(true)
      }
      expect(fsSync.existsSync(path.join(workspace, `${TEST_PROJECT_DIR}/artifacts/registry.json`))).toBe(true)
      await expect(fs.readFile(path.join(outside, 'deep', 'artifact.jsx'), 'utf8')).resolves.toBe('precious')
      await expect(fs.readFile(path.join(workspace, 'src/index.ts'), 'utf8')).resolves.toBe('code')
      expect(fsSync.existsSync(path.join(workspace, '.git/HEAD'))).toBe(true)
      expect(fsSync.existsSync(path.join(workspace, '.git/objects'))).toBe(true)
      expect(fsSync.existsSync(path.join(workspace, `${TEST_PROJECT_DIR}/boards/board.json`))).toBe(true)
      expect(fsSync.existsSync(path.join(workspace, `${TEST_PROJECT_DIR}/artifacts/.ready/${id}.jsx`))).toBe(true)
      // An entry edited to name a source folder: the entry goes, the folder is never touched.
      await store.close()
      const saved = JSON.parse(await fs.readFile(file, 'utf8'))
      saved[id].path = 'src'
      await fs.writeFile(file, JSON.stringify(saved))
      store = await open()
      await expect(store.remove(id)).resolves.toStrictEqual({ folderLeft: true })
      expect(store.has(id)).toBe(false)
      await expect(fs.readdir(path.join(workspace, 'src'))).resolves.toStrictEqual(['index.ts'])
    } finally { await fs.rm(outside, { recursive: true, force: true }) }
  })

  it('T-U-048 delete never removes another artifact’s folder, whatever the registry says', async () => {
    const outer = await store.create({ label: 'Outer', creatorChat: null })
    const inner = await store.create({ label: 'Inner', creatorChat: null })
    const twin = await store.create({ label: 'Twin', creatorChat: null })
    // A registry written before nesting was refused: Outer kept in artifacts/, Inner in artifacts/inner.
    await fs.mkdir(path.join(workspace, 'artifacts/inner'), { recursive: true })
    await fs.writeFile(path.join(workspace, 'artifacts/artifact.jsx'), 'outer')
    await fs.writeFile(path.join(workspace, 'artifacts/inner/artifact.jsx'), 'inner')
    await fs.writeFile(path.join(workspace, 'artifacts/inner/changes.json'), '{}')
    await store.close()
    const file = path.join(workspace, `${TEST_PROJECT_DIR}/artifacts/registry.json`)
    const saved = JSON.parse(await fs.readFile(file, 'utf8'))
    saved[outer.id].path = 'artifacts'
    saved[inner.id].path = 'artifacts/inner'
    await fs.writeFile(file, JSON.stringify(saved))
    store = await open()
    await expect(store.remove(outer.id)).rejects.toMatchObject({ code: 'delete-failed' })
    expect(store.has(outer.id)).toBe(true)
    await expect(fs.readFile(path.join(workspace, 'artifacts/inner/artifact.jsx'), 'utf8')).resolves.toBe('inner')
    expect(fsSync.existsSync(path.join(workspace, 'artifacts/inner/changes.json'))).toBe(true)
    // Two entries naming one folder: deleting one never takes the other's folder.
    saved[twin.id].path = 'artifacts/inner'
    await store.close()
    await fs.writeFile(file, JSON.stringify(saved))
    store = await open()
    await expect(store.remove(twin.id)).rejects.toMatchObject({ code: 'delete-failed' })
    expect(fsSync.existsSync(path.join(workspace, 'artifacts/inner/artifact.jsx'))).toBe(true)
    // With Twin back on its own folder, the inner one deletes alone, and its neighbour stays.
    saved[twin.id].path = twin.record.path
    await store.close()
    await fs.writeFile(file, JSON.stringify(saved))
    store = await open()
    await store.remove(inner.id)
    expect(fsSync.existsSync(path.join(workspace, 'artifacts/artifact.jsx'))).toBe(true)
    expect(fsSync.existsSync(path.join(workspace, 'artifacts/inner'))).toBe(false)
  })

  /** Rewrite registry paths by hand, as an edit, a merge or a file tool could. */
  async function repoint(paths: Record<string, string>) {
    await store.close()
    const file = path.join(workspace, `${TEST_PROJECT_DIR}/artifacts/registry.json`)
    const saved = JSON.parse(await fs.readFile(file, 'utf8'))
    for (const [id, next] of Object.entries(paths)) saved[id].path = next
    await fs.writeFile(file, JSON.stringify(saved))
    store = await open()
  }
  /** Whether the temp volume answers to a name in other letter case (macOS and Windows by default). */
  const ignoresCase = () => fsSync.existsSync(path.join(path.dirname(workspace), path.basename(workspace).toUpperCase())) && path.basename(workspace).toUpperCase() !== path.basename(workspace)

  it('T-U-048 a registry path that differs from another artifact’s folder only in letter case never deletes that folder', async ctx => {
    if (!ignoresCase()) return ctx.skip()
    const outer = await store.create({ label: 'Outer', creatorChat: null })
    const inner = await store.create({ label: 'Inner', creatorChat: null })
    const twin = await store.create({ label: 'Twin', creatorChat: null })
    await fs.mkdir(path.join(workspace, 'docs/b'), { recursive: true })
    await fs.writeFile(path.join(workspace, 'docs/artifact.jsx'), 'outer')
    await fs.writeFile(path.join(workspace, 'docs/b/artifact.jsx'), 'inner')
    await fs.writeFile(path.join(workspace, 'docs/b/changes.json'), '{}')
    const innerFiles = () => [fsSync.existsSync(path.join(workspace, 'docs/b/artifact.jsx')), fsSync.existsSync(path.join(workspace, 'docs/b/changes.json'))]
    // The same folder as Inner's parent, spelled in other case.
    await repoint({ [outer.id]: 'Docs', [inner.id]: 'docs/b' })
    await expect(store.remove(outer.id), 'Docs against docs/b').rejects.toMatchObject({ code: 'delete-failed' })
    expect(store.has(outer.id)).toBe(true)
    expect(innerFiles()).toStrictEqual([true, true])
    // Inner's own folder, spelled in other case.
    await repoint({ [outer.id]: 'docs/B' })
    await expect(store.remove(outer.id), 'docs/B against docs/b').rejects.toMatchObject({ code: 'delete-failed' })
    expect(innerFiles()).toStrictEqual([true, true])
    await repoint({ [outer.id]: 'DOCS/B' })
    await expect(store.remove(outer.id), 'DOCS/B against docs/b').rejects.toMatchObject({ code: 'delete-failed' })
    expect(innerFiles()).toStrictEqual([true, true])
    // A scratch twin: .cooperate/artifacts/TWIN is Twin's own folder to the disk.
    await repoint({ [outer.id]: twin.record.path.replace(/[^/]+$/, name => name.toUpperCase()) })
    await expect(store.remove(outer.id), 'a scratch twin').rejects.toMatchObject({ code: 'delete-failed' })
    expect(fsSync.existsSync(store.filePath(twin.id))).toBe(true)
    expect(store.ids()).toHaveLength(3)
  })

  it('T-U-048 .git, .cooperate and the workspace spelled in other letter case are still never deleted', async ctx => {
    if (!ignoresCase()) return ctx.skip()
    await fs.mkdir(path.join(workspace, '.git/objects'), { recursive: true })
    await fs.writeFile(path.join(workspace, '.git/objects/artifact.jsx'), 'not an artifact')
    await fs.mkdir(path.join(workspace, `${TEST_PROJECT_DIR}/boards`), { recursive: true })
    await fs.writeFile(path.join(workspace, `${TEST_PROJECT_DIR}/boards/artifact.jsx`), 'not an artifact')
    const { id } = await store.create({ label: 'Edited', creatorChat: null })
    await fs.writeFile(store.filePath(id), 'export default () => null')
    await store.markReady(id)
    for (const bad of ['.GIT/objects', '.Git/Objects', '.COOPERATE/boards', '.CoOperate/Artifacts', '.COOPERATE/ARTIFACTS/.READY']) {
      await repoint({ [id]: bad })
      await expect(store.remove(id), bad).rejects.toMatchObject({ code: 'delete-failed' })
      expect(store.has(id), bad).toBe(true)
    }
    expect(fsSync.existsSync(path.join(workspace, '.git/objects/artifact.jsx'))).toBe(true)
    expect(fsSync.existsSync(path.join(workspace, `${TEST_PROJECT_DIR}/boards/artifact.jsx`))).toBe(true)
    expect(fsSync.existsSync(path.join(workspace, `${TEST_PROJECT_DIR}/artifacts/registry.json`))).toBe(true)
    expect(fsSync.existsSync(path.join(workspace, `${TEST_PROJECT_DIR}/artifacts/.ready/${id}.jsx`))).toBe(true)
  })

  it('T-U-048 an artifact whose registry path spells its own folder in other letter case is still deleted, and only it', async ctx => {
    if (!ignoresCase()) return ctx.skip()
    const own = await store.create({ label: 'Own Folder', creatorChat: null })
    const neighbour = await store.create({ label: 'Neighbour', creatorChat: null })
    const kept = await store.create({ label: 'Kept', creatorChat: null })
    await store.relocate(kept.id, 'docs/kept')
    await repoint({ [own.id]: own.record.path.replace(/[^/]+$/, name => name.toUpperCase()), [kept.id]: 'Docs/KEPT' })
    await expect(store.remove(own.id)).resolves.toStrictEqual({ folderLeft: false })
    expect(fsSync.existsSync(path.join(workspace, own.record.path))).toBe(false)
    await expect(store.remove(kept.id)).resolves.toStrictEqual({ folderLeft: false })
    expect(fsSync.existsSync(path.join(workspace, 'docs/kept'))).toBe(false)
    expect(fsSync.existsSync(path.join(workspace, 'docs'))).toBe(true)
    expect(fsSync.existsSync(store.filePath(neighbour.id))).toBe(true)
    expect(store.ids()).toStrictEqual([neighbour.id])
  })

  it('T-U-048 a path that names a file directly under .cooperate/artifacts/ is never deleted', async () => {
    const { id, record } = await store.create({ label: 'Edited', creatorChat: null })
    await fs.writeFile(path.join(workspace, `${TEST_PROJECT_DIR}/artifacts/notes.md`), 'kept by hand')
    await fs.writeFile(path.join(workspace, `${TEST_PROJECT_DIR}/artifacts/registry.backup.json`), '{}')
    for (const bad of [`${TEST_PROJECT_DIR}/artifacts/notes.md`, `${TEST_PROJECT_DIR}/artifacts/registry.json`, `${TEST_PROJECT_DIR}/artifacts/registry.backup.json`]) {
      await repoint({ [id]: bad })
      await expect(store.remove(id), bad).rejects.toMatchObject({ code: 'delete-failed' })
      expect(store.has(id), bad).toBe(true)
    }
    await expect(fs.readFile(path.join(workspace, `${TEST_PROJECT_DIR}/artifacts/notes.md`), 'utf8')).resolves.toBe('kept by hand')
    expect(fsSync.existsSync(path.join(workspace, `${TEST_PROJECT_DIR}/artifacts/registry.backup.json`))).toBe(true)
    expect(JSON.parse(await fs.readFile(path.join(workspace, `${TEST_PROJECT_DIR}/artifacts/registry.json`), 'utf8'))[id]).toBeTruthy()
    // Back on its own folder, it deletes as usual.
    await repoint({ [id]: record.path })
    await expect(store.remove(id)).resolves.toStrictEqual({ folderLeft: false })
    expect(fsSync.existsSync(path.join(workspace, record.path))).toBe(false)
    expect(fsSync.existsSync(path.join(workspace, `${TEST_PROJECT_DIR}/artifacts/notes.md`))).toBe(true)
  })

  it('T-U-048 a scratch folder whose file was deleted by hand is still removed; a kept one loses its entry and keeps its folder as it is', async () => {
    const scratch = await store.create({ label: 'Scratch', creatorChat: null })
    await fs.rm(store.filePath(scratch.id))
    await fs.writeFile(path.join(workspace, scratch.record.path, 'changes.json'), '{}')
    await expect(store.remove(scratch.id)).resolves.toStrictEqual({ folderLeft: false })
    expect(fsSync.existsSync(path.join(workspace, scratch.record.path))).toBe(false)
    const kept = await store.create({ label: 'Kept', creatorChat: null })
    await store.relocate(kept.id, 'notes')
    await fs.rm(store.filePath(kept.id))
    await fs.writeFile(path.join(workspace, 'notes/mine.md'), 'mine')
    const seen: Array<[string, boolean | undefined]> = []
    store.subscribe((changed, removed) => seen.push([changed, removed]))
    await expect(store.remove(kept.id)).resolves.toStrictEqual({ folderLeft: true })
    expect(store.has(kept.id)).toBe(false)
    expect(seen).toStrictEqual([[kept.id, true]])
    await expect(fs.readdir(path.join(workspace, 'notes'))).resolves.toStrictEqual(['mine.md'])
    await expect(fs.readFile(path.join(workspace, 'notes/mine.md'), 'utf8')).resolves.toBe('mine')
    // A kept folder that still holds its file is removed as before.
    const whole = await store.create({ label: 'Whole', creatorChat: null })
    await store.relocate(whole.id, 'whole')
    await expect(store.remove(whole.id)).resolves.toStrictEqual({ folderLeft: false })
    expect(fsSync.existsSync(path.join(workspace, 'whole'))).toBe(false)
  })

  it('T-U-048 a delete that fails keeps the entry and says why', async () => {
    const { id, record } = await store.create({ label: 'Locked', creatorChat: null })
    const parent = path.join(workspace, `${TEST_PROJECT_DIR}/artifacts`)
    const seen: string[] = []
    store.subscribe(changed => seen.push(changed))
    await fs.chmod(parent, 0o555)
    try {
      await expect(store.remove(id)).rejects.toMatchObject({ code: 'delete-failed', message: expect.stringContaining('Could not delete the artifact') })
    } finally { await fs.chmod(parent, 0o755) }
    expect(store.has(id)).toBe(true)
    expect(fsSync.existsSync(path.join(workspace, record.path))).toBe(true)
    expect(seen).toStrictEqual([])
  })

  it('T-U-048 deleting an unknown artifact fails with not-found', async () => {
    await expect(codeOf(store.remove('art_ffffff'))).resolves.toBe('not-found')
  })
})

describe('the creator chat (REQ-024)', () => {
  it('a new chat can take an artifact over, and nothing else about it changes', async () => {
    const { id } = await store.create({ label: 'Chart', creatorChat: 'chat-old' })
    const before = store.get(id)
    const seen: string[] = []
    store.subscribe(changed => seen.push(changed))
    expect((await store.setCreatorChat(id, 'chat-new')).creatorChat).toBe('chat-new')
    expect(store.get(id)).toStrictEqual({ ...before, creatorChat: 'chat-new' })
    // Setting the same chat again writes and announces nothing.
    await store.setCreatorChat(id, 'chat-new')
    expect(seen).toStrictEqual([id])
    await expect(codeOf(store.setCreatorChat('art_ffffff', 'chat-new'))).resolves.toBe('not-found')
  })
})
