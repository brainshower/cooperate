// Test Plan: extension-sources §4.5.1
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { PROJECT_DIR } from '../../shared/brandFolders'
import { readHistory } from '../extensionData/history'
import { localItemFs } from '../extensionData/itemFs'
import { readOnce } from './fileSafety'
import { withSourceHolds } from './hold'
import { swapper, tempBeside } from './safeWrite'
import { SourceChange, undoSourceChange, type SourceActionWorkspace } from './snapshots'

let w: SourceActionWorkspace, root: string, first: string, second: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'source-snapshots-'))
  first = join(root, 'contacts.xlsx')
  second = join(root, 'calls.csv')
  writeFileSync(first, Buffer.from([255, 0, 13]))
  writeFileSync(second, 'calls\r\n')
  w = {
    workspaceRoot: root, itemFolder: join(root, 'item'), itemId: 'itm_012345', by: { kind: 'user', through: 'crm' },
    bindings: { contacts: { entryId: 'reg_a', path: first }, calls: { entryId: 'reg_b', path: second } },
  }
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

async function write(values: Record<string, string>) {
  return withSourceHolds(Object.keys(values).map(source => w.bindings[source].path), async () => {
    const change = new SourceChange(w)
    await change.probe()
    for (const [source, value] of Object.entries(values)) {
      const path = w.bindings[source].path
      const tmp = tempBeside(path)
      const bytes = Buffer.from(value)
      writeFileSync(tmp, bytes)
      swapper(path, tmp, readOnce(path).fp, bytes).commit(change.beforeSwap(source))
    }
    const id = await change.finish()
    change.prune()
    return id
  })
}

test('T-U-077 restores a multi-file change byte-for-byte after restart with one id and item history', async () => {
  const before = [readFileSync(first), readFileSync(second)]
  const change = await write({ contacts: 'new contacts', calls: 'new calls' })
  expect(change).toMatch(/^ch_[a-f0-9]+$/)
  const dir = join(root, PROJECT_DIR, 'sources', 'snapshots')
  for (const [i, entry] of ['reg_a', 'reg_b'].entries()) {
    const files = readdirSync(join(dir, entry))
    expect(files).toHaveLength(1)
    expect(readFileSync(join(dir, entry, files[0]))).toStrictEqual(before[i])
  }
  const reopened = structuredClone(w)
  reopened.by = { kind: 'agent', id: 'demo', name: 'Example' }
  await expect(undoSourceChange(reopened, change)).resolves.toMatchObject({ ok: true, change })
  expect([readFileSync(first), readFileSync(second)]).toStrictEqual(before)
  const history = await readHistory(localItemFs(), w.itemFolder)
  expect(history.entries).toMatchObject([
    { by: w.by, change, sources: ['contacts', 'calls'] },
    { by: reopened.by, change, undo: true, sources: ['contacts', 'calls'] },
  ])
  expect(readdirSync(root).filter(name => name.endsWith('.tmp'))).toStrictEqual([])
})

test('T-U-078 refuses the entire undo on an outside edit, including while waiting for another writer', async () => {
  const change = await write({ contacts: 'new contacts', calls: 'new calls' })
  let releaseWriter!: () => void, holding!: () => void, waiting!: () => void
  const started = new Promise<void>(resolve => { holding = resolve })
  const finished = new Promise<void>(resolve => { releaseWriter = resolve })
  const queued = new Promise<void>(resolve => { waiting = resolve })
  const writer = withSourceHolds([second], async () => {
    holding()
    await finished
    writeFileSync(second, 'later edit')
  })
  await started
  const undo = undoSourceChange(w, change, { waiting })
  await queued
  releaseWriter()
  await writer
  await expect(undo).rejects.toMatchObject({ code: 'changed-since' })
  expect(readFileSync(first, 'utf8')).toBe('new contacts')
  expect(readFileSync(second, 'utf8')).toBe('later edit')
  expect((await readHistory(localItemFs(), w.itemFolder)).entries).toHaveLength(1)
})

test('T-U-078 retains twenty snapshots per file and refuses an expired change after restart', async () => {
  const ids: string[] = []
  for (let i = 0; i <= 20; i++) ids.push(await write({ contacts: String(i) }))
  expect(readdirSync(join(root, PROJECT_DIR, 'sources', 'snapshots', 'reg_a'))).toHaveLength(20)
  await expect(undoSourceChange(structuredClone(w), ids[0])).rejects.toMatchObject({ code: 'expired' })
  await undoSourceChange(w, ids[20])
  expect(readFileSync(first, 'utf8')).toBe('19')
})

test('T-U-078 rejects an undo for another item, a reconnected source or a revoked write grant', async () => {
  const change = await write({ contacts: 'committed' })
  await expect(undoSourceChange({ ...w, itemId: 'other' }, change)).rejects.toMatchObject({ code: 'expired' })
  w.bindings.contacts.access = 'read'
  await expect(undoSourceChange(w, change)).rejects.toMatchObject({ code: 'read-only' })
  w.bindings.contacts = { entryId: 'new', path: second }
  await expect(undoSourceChange(w, change)).rejects.toMatchObject({ code: 'source-missing' })
  expect(readFileSync(first, 'utf8')).toBe('committed')
  expect(readFileSync(second, 'utf8')).toBe('calls\r\n')
})

test('T-U-077 recovers a pending multi-file action when only its first swap landed', async () => {
  const before = [readFileSync(first), readFileSync(second)]
  const change = new SourceChange(w)
  for (const [source, path] of [['contacts', first], ['calls', second]]) {
    const original = readOnce(path)
    const bytes = Buffer.from('prepared data')
    const tmp = tempBeside(path)
    writeFileSync(tmp, bytes)
    const swap = swapper(path, tmp, original.fp, bytes)
    if (source === 'contacts') swap.commit(change.beforeSwap(source))
    else {
      // Process exit after its journal flush but before this source's rename.
      change.beforeSwap(source)(original.path, original, readOnce(tmp).fp)
      swap.discard()
    }
  }
  const [journal] = readdirSync(join(root, PROJECT_DIR, 'sources', 'changes'))
  await undoSourceChange(structuredClone(w), journal.replace('.json', ''))
  expect([readFileSync(first), readFileSync(second)]).toStrictEqual(before)
})

const TAGS = 'com.apple.metadata:_kMDItemUserTags'
const PLIST = Buffer.from('<?xml version="1.0"?><plist version="1.0"><array><string>Red\n6</string></array></plist>')

async function removeOutsideTrash(folder: string, name: string) {
  w.bindings.notes = { entryId: 'reg_n', path: folder, folder: true }
  const path = join(folder, name)
  return withSourceHolds([folder], async () => {
    const change = new SourceChange(w)
    await change.probe()
    change.beforeChild('notes')(path, readOnce(path), null)
    rmSync(path)
    return change.finish()
  })
}

test.runIf(process.platform === 'darwin')('undo of a removal outside the Trash restores the mode, tags and creation date', async () => {
  const folder = join(root, 'notes')
  mkdirSync(folder)
  const note = join(folder, 'trip.md')
  writeFileSync(note, '# Trip\n')
  chmodSync(note, 0o640)
  execFileSync('/usr/bin/xattr', ['-wx', TAGS, PLIST.toString('hex'), note])
  const past = new Date('2023-07-08T09:10:11.500Z')
  utimesSync(note, past, past)
  const created = statSync(note, { bigint: true }).birthtimeNs
  const change = await removeOutsideTrash(folder, 'trip.md')
  await expect(undoSourceChange(w, change)).resolves.toMatchObject({ ok: true })
  const stat = statSync(note, { bigint: true })
  expect(readFileSync(note, 'utf8')).toBe('# Trip\n')
  expect(Number(stat.mode) & 0o7777).toBe(0o640)
  expect(stat.birthtimeNs).toBe(created)
  const tag = execFileSync('/usr/bin/xattr', ['-px', TAGS, note], { encoding: 'utf8' }).replace(/\s/g, '')
  expect(Buffer.from(tag, 'hex')).toStrictEqual(PLIST)
  expect(readdirSync(folder)).toStrictEqual(['trip.md'])
})

test('undo never restores set-user-ID or sticky bits written into a working-snapshot journal by hand', async () => {
  const folder = join(root, 'notes')
  mkdirSync(folder)
  writeFileSync(join(folder, 'tool.md'), 'run me')
  const change = await removeOutsideTrash(folder, 'tool.md')
  const journalPath = join(root, PROJECT_DIR, 'sources', 'changes', change + '.json')
  const journal = JSON.parse(readFileSync(journalPath, 'utf8'))
  expect(journal.files[0].metadata.mode).toStrictEqual(expect.any(Number))
  journal.files[0].metadata.mode = 0o5755
  writeFileSync(journalPath, JSON.stringify(journal))
  await undoSourceChange(w, change)
  expect(statSync(join(folder, 'tool.md')).mode & 0o7777).toBe(0o755)
})

test('refuses an undo whose working-snapshot journal holds metadata of the wrong shape', async () => {
  const folder = join(root, 'notes')
  mkdirSync(folder)
  writeFileSync(join(folder, 'tool.md'), 'keep me out')
  const change = await removeOutsideTrash(folder, 'tool.md')
  const journalPath = join(root, PROJECT_DIR, 'sources', 'changes', change + '.json')
  const journal = JSON.parse(readFileSync(journalPath, 'utf8'))
  journal.files[0].metadata = { mode: 'rwx' }
  writeFileSync(journalPath, JSON.stringify(journal))
  await expect(undoSourceChange(w, change)).rejects.toMatchObject({ code: 'expired' })
  expect(readdirSync(folder)).toStrictEqual([])
})
