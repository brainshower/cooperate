// Test Plan: extension-sources §4.1.4, extension-sources §4.1.9
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { NOTES_MANIFEST } from '../../shared/__fixtures__/declarations'
import { closeWorkspaces, done, knownExtension, openWorkspace, USER } from '../extensionData/testWorkspace'
import { PROJECT_DIR } from '../../shared/brandFolders'
import { readOnce } from './fileSafety'
import { SourceRegistry } from './registry'

let root: string
let workspace: string
let path: string
const owner = { extensionId: 'crm', itemId: 'clients', sourceId: 'contacts' }
const another = { extensionId: 'directory', itemId: 'people', sourceId: 'staff' }
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'registry-'))
  workspace = join(root, 'workspace')
  path = join(root, 'outside', 'people.csv')
  mkdirSync(join(root, 'outside'))
  writeFileSync(path, 'id,name\n1,Ann\n')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

test('T-U-011 shares a persisted entry across extensions, items and symlinked paths', () => {
  const first = new SourceRegistry(workspace)
  const id = first.connect(path, owner).id
  const alias = join(root, 'alias.csv')
  symlinkSync(path, alias)
  expect(first.connect(alias, another).id).toBe(id)
  const reopened = new SourceRegistry(workspace)
  expect(reopened.list()).toMatchObject([{ id, owners: [owner, another] }])
  const renamed = join(root, 'renamed.csv')
  renameSync(path, renamed)
  expect(reopened.connect(renamed, another).id).toBe(id)
  reopened.disconnect(owner)
  expect(first.list()).toMatchObject([{ id, owners: [another] }])
  reopened.disconnect(another)
  expect(first.list()).toStrictEqual([])
  expect(readFileSync(renamed, 'utf8')).toContain('1,Ann')
})

test.each(['{', '[{}]'])('T-U-012 recovers a corrupt registry without touching the source (%s)', corrupt => {
  const registry = new SourceRegistry(workspace)
  registry.connect(path, owner)
  const original = readFileSync(path)
  writeFileSync(join(workspace, PROJECT_DIR, 'sources', 'registry.json'), corrupt)
  expect(registry.list()).toStrictEqual([])
  expect(new SourceRegistry(workspace).list()).toStrictEqual([])
  expect(readFileSync(path)).toStrictEqual(original)
  expect(readdirSync(join(root, 'outside'))).toStrictEqual(['people.csv'])
})

test('retains the last writer on ordinary reads and updates identity after atomic replacement', () => {
  const registry = new SourceRegistry(workspace)
  const entry = registry.connect(path, owner)
  writeFileSync(path + '.replacement', 'id,name\n1,Anne\n')
  renameSync(path + '.replacement', path)
  const observed = readOnce(path)
  expect(registry.observe(entry.id, observed, true)).toMatchObject({ id: entry.id, lastWriter: 'app', fingerprint: observed.fp })
  expect(observed.fileId).not.toStrictEqual(entry.fileId)
  expect(registry.observe(entry.id, readOnce(path)).lastWriter).toBe('app')
  writeFileSync(path, 'id,name\n1,Ann\n')
  expect(registry.observe(entry.id, readOnce(path)).lastWriter).toBe('outside')
})

afterEach(closeWorkspaces)

async function removedExtensionFixture(ids: string[]) {
  const code = join(root, 'code')
  mkdirSync(join(code, 'sources'), { recursive: true })
  const contract = JSON.stringify({ format: 'csv', identifier: 'id', fields: { id: { column: 'id', type: 'text' }, name: { column: 'name', type: 'text' } } })
  writeFileSync(join(code, 'contract.json'), contract)
  writeFileSync(join(code, 'sources', 'people.side-fields.json'), JSON.stringify({ identifier: 'id', fields: { notes: { type: 'text', meaning: 'Private notes' } } }))
  const extensions = ids.map(id => {
    const ext = knownExtension({ ...NOTES_MANIFEST, id })
    ext.declaration.sources = { people: { kind: 'spreadsheet', title: 'People', meaning: 'People', formats: ['csv'], access: 'read-write', contract: 'contract.json' } }
    ext.readSourceContract = async () => contract
    ext.installedCodeFolder = async () => code
    return ext
  })
  const realFile = realpathSync(path)
  const w = await openWorkspace(extensions, { approvedSourcePaths: async () => [realFile] })
  const items: string[] = []
  for (const ext of extensions) {
    const item = done(await w.items.run(USER, 'new', { extension: ext.id, name: ext.id })).item.id
    items.push(item)
    await w.items.connectSource(item, 'people', realFile, 'read-write')
  }
  return { w, items, registry: new SourceRegistry(w.dir) }
}

test('T-U-027 removes the last registry owner and retains the source and extension side data across restart', async () => {
  const { w, items: [item], registry } = await removedExtensionFixture(['crm'])
  const side = w.path(PROJECT_DIR, 'extensions', 'crm', item, 'side', 'people.json')
  const privateData = JSON.stringify({ version: 1, rows: [{id: '1', fields: {notes: 'Private'}}] })
  writeFileSync(side, privateData)
  const original = readFileSync(path)
  expect(registry.list()).toHaveLength(1)
  w.extensions.remove('crm')
  await w.items.upgradeExtension('crm')
  await w.reopen()
  expect(registry.list()).toStrictEqual([])
  expect(readFileSync(side, 'utf8')).toBe(privateData)
  expect(readFileSync(path)).toStrictEqual(original)
  expect(readdirSync(join(root, 'outside'))).toStrictEqual(['people.csv'])
})

test('T-U-028 removes only the departing extension from a shared registry entry', async () => {
  const { w, items, registry } = await removedExtensionFixture(['crm','directory'])
  const [entry] = registry.list()
  expect(entry.owners).toHaveLength(2)
  const original = readFileSync(path)
  w.extensions.remove('crm')
  await w.items.upgradeExtension('crm')
  expect(registry.list()).toMatchObject([{ id: entry.id, owners: [{ extensionId: 'directory', itemId: items[1], sourceId: 'people' }] }])
  expect((await w.items.sourceContext(items[1])).bindings.people).toMatchObject({ entryId: entry.id, tested: true })
  expect(readFileSync(path)).toStrictEqual(original)
})

test('marks every source of an item tested, even when a binding names another entry for one of them', () => {
  const second = join(root, 'outside', 'orders.csv')
  writeFileSync(second, 'id,total\n1,10\n')
  const registry = new SourceRegistry(workspace)
  const people = registry.connect(path, { ...owner, sourceId: 'people' })
  const orders = registry.connect(second, { ...owner, sourceId: 'orders' })
  // `people` is bound to a file other than this entry's, so only `orders` is tested.
  registry.markExamples(owner.itemId, 3, { people: { entryId: 'src_elsewhere' }, orders: { entryId: orders.id } })
  const tested = (id: string) => new SourceRegistry(workspace).list().find(row => row.id === id)!.owners[0].testedVersion
  expect(tested(people.id)).toBeUndefined()
  expect(tested(orders.id)).toBe(3)
})

const registryFile = () => join(workspace, PROJECT_DIR, 'sources', 'registry.json')

test('sets aside only an entry that is not valid, keeping a copy of the whole file and the other entries', () => {
  const registry = new SourceRegistry(workspace)
  const kept = registry.connect(path, owner)
  const saved = JSON.parse(readFileSync(registryFile(), 'utf8'))
  writeFileSync(registryFile(), JSON.stringify([...saved, { id: 'broken entry', path: 'relative' }, { ...saved[0], owners: [another] }]))
  expect(registry.list()).toMatchObject([{ id: kept.id, owners: [owner] }])
  const aside = readdirSync(join(workspace, PROJECT_DIR, 'sources')).filter(name => name.startsWith('registry.json.corrupt-'))
  expect(aside).toHaveLength(1)
  expect(readFileSync(join(workspace, PROJECT_DIR, 'sources', aside[0]), 'utf8')).toContain('broken entry')
  expect(new SourceRegistry(workspace).list()).toMatchObject([{ id: kept.id }])
})

test('sees what another window or another CoOperate wrote, and hands out copies of what it holds', () => {
  const first = new SourceRegistry(workspace), second = new SourceRegistry(workspace)
  expect(first.list()).toStrictEqual([])
  const entry = first.connect(path, owner)
  expect(second.list()).toMatchObject([{ id: entry.id, owners: [owner] }])
  // Another process replaces the file, as its atomic write does.
  const replaced = first.list()
  replaced[0].owners.push(another)
  writeFileSync(registryFile() + '.other', JSON.stringify(replaced))
  renameSync(registryFile() + '.other', registryFile())
  expect(first.list()[0].owners).toStrictEqual([owner, another])
  // An edit in place, keeping the file and its size, is seen too.
  const text = readFileSync(registryFile(), 'utf8')
  writeFileSync(registryFile(), text.replace('"outside"', '"app"    '))
  expect(first.list()[0].lastWriter).toBe('app')
  const copy = first.list()
  copy[0].owners = []
  expect(first.list()[0].owners).toHaveLength(2)
})

test('writes nothing when an observation or a test mark changes nothing, and forgets an item in one write', () => {
  const second = join(root, 'outside', 'orders.csv')
  writeFileSync(second, 'id,total\n1,10\n')
  const registry = new SourceRegistry(workspace)
  const people = registry.connect(path, owner)
  registry.connect(second, { ...owner, sourceId: 'orders' })
  registry.connect(second, another)
  const inode = () => statSync(registryFile()).ino
  const before = inode()
  registry.observe(people.id, readOnce(path))
  registry.markExamples('nobody', 1)
  expect(inode()).toBe(before)
  registry.disconnectItem(owner.itemId)
  expect(inode()).not.toBe(before)
  expect(registry.list()).toMatchObject([{ path: realpathSync(second), owners: [another] }])
})
