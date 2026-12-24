import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, test } from 'vitest'
import { BRAND } from '../../shared/brand'
import { PROJECT_DIR } from '../../shared/brandFolders'
import { t } from '../../shared/i18n'
import { interruptedChangeText } from '../../shared/interruptedChangeText'
import { readHistory } from '../extensionData/history'
import { localItemFs } from '../extensionData/itemFs'
import { canWrite, readOnce } from './fileSafety'
import { withSourceHolds } from './hold'
import { discardUnfinishedSourceCopies, placeNew, removeLeftoverCopies, swapper, tempBeside } from './safeWrite'
import { interruptedSourceChanges, recoverInterruptedChange, SourceChange, undoSourceChange, type SourceActionWorkspace } from './snapshots'

// A crash is simulated by doing the steps of one write (§7.4) up to a point and then doing
// nothing more: no catch, no finish, no clean-up, as when the process ends there.
const STEPS = ['probe', 'record contacts', 'swap contacts', 'record calls', 'swap calls'] as const
type Step = typeof STEPS[number]

let w: SourceActionWorkspace, root: string, first: string, second: string
const UUID = '0b6f1c2e-3d4a-4b5c-8d6e-7f8091a2b3c4'
const changes = () => join(root, PROJECT_DIR, 'sources', 'changes')
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'interrupted-writes-')))
  first = join(root, 'contacts.xlsx')
  second = join(root, 'calls.csv')
  writeFileSync(first, 'contacts before')
  writeFileSync(second, 'calls before')
  w = {
    workspaceRoot: root, itemFolder: join(root, 'item'), itemId: 'itm_012345', by: { kind: 'user', through: 'crm' },
    bindings: { contacts: { entryId: 'reg_a', path: first, tested: true }, calls: { entryId: 'reg_b', path: second, tested: true } },
  }
})
afterEach(() => {
  discardUnfinishedSourceCopies()
  rmSync(root, { recursive: true, force: true })
})

async function writeUntil(stop: Step | 'finish') {
  const change = new SourceChange(w)
  await change.probe()
  if (stop === 'probe') return
  for (const [source, path] of [['contacts', first], ['calls', second]] as const) {
    const original = readOnce(path)
    const bytes = Buffer.from(source + ' after')
    if (stop === `record ${source}`) {
      // The copy is written and the journal flushed; the process ends before the rename,
      // so the copy stays and nothing in memory remembers it.
      const copy = join(root, `.${source === 'contacts' ? 'contacts.xlsx' : 'calls.csv'}.${UUID}.tmp`)
      writeFileSync(copy, bytes)
      change.beforeSwap(source)(original.path, original, readOnce(copy).fp)
      return
    }
    const tmp = tempBeside(path)
    writeFileSync(tmp, bytes)
    swapper(path, tmp, original.fp, bytes).commit(change.beforeSwap(source))
    if (stop === `swap ${source}`) return
  }
  return change.finish()
}

function pending() { return interruptedSourceChanges(root) }

async function recoverAll(workspace = structuredClone(w)) {
  const outcomes = []
  for (const { change } of pending()) outcomes.push(await recoverInterruptedChange(workspace, change))
  removeLeftoverCopies(first)
  removeLeftoverCopies(second)
  return outcomes
}

test.each(STEPS)('puts every source back after a crash just after "%s", and leaves nothing beside the files', async step => {
  await writeUntil(step)
  const outcomes = await recoverAll()
  expect(readFileSync(first, 'utf8')).toBe('contacts before')
  expect(readFileSync(second, 'utf8')).toBe('calls before')
  expect(outcomes.every(outcome => !outcome?.leftChanged.length && !outcome?.notice)).toBe(true)
  expect(readdirSync(root).filter(name => name !== 'item' && name !== PROJECT_DIR).sort()).toStrictEqual(['calls.csv', 'contacts.xlsx'])
  expect(existsSync(changes()) ? readdirSync(changes()) : []).toStrictEqual([])
  expect((await readHistory(localItemFs(), w.itemFolder)).entries).toStrictEqual([])
  expect(() => canWrite(first)).not.toThrow()
})

test('names what it put back after a crash between two swaps', async () => {
  await writeUntil('swap contacts')
  const [outcome] = await recoverAll()
  expect(outcome).toMatchObject({ putBack: ['contacts'], leftChanged: [] })
  // Everything was put back: nothing for the band to say.
  expect(outcome?.notice).toBeUndefined()
})

test('leaves a finished change alone, still undoable, and only clears the copies', async () => {
  const change = await writeUntil('finish')
  const copy = join(root, `.contacts.xlsx.${UUID}.tmp`)
  writeFileSync(copy, 'left by a crash in a later write')
  expect(pending()).toStrictEqual([])
  await recoverAll()
  expect(existsSync(copy)).toBe(false)
  expect(readFileSync(first, 'utf8')).toBe('contacts after')
  await undoSourceChange(w, change!)
  expect(readFileSync(first, 'utf8')).toBe('contacts before')
})

test('leaves a file edited since the crash as it is, records the change in history and says so plainly', async () => {
  await writeUntil('swap calls')
  writeFileSync(second, 'calls edited in another app')
  const [{ change }] = pending()
  const [outcome] = await recoverAll()
  expect(readFileSync(first, 'utf8')).toBe('contacts before')
  expect(readFileSync(second, 'utf8')).toBe('calls edited in another app')
  expect(outcome).toMatchObject({ change, putBack: ['contacts'], leftChanged: ['calls'] })
  expect(outcome?.notice).toStrictEqual({ change, files: ['calls.csv'], putBack: true })
  expect(interruptedChangeText(t, [outcome!.notice!])).toBe(
    `${BRAND.name} stopped before it finished a change. calls.csv changed since then, so it was left as it is. Everything else was put back.`)
  expect((await readHistory(localItemFs(), w.itemFolder)).entries).toMatchObject([{ change, by: w.by, sources: ['calls'] }])
  // The change is no longer pending, so it isn't looked at again on the next start.
  expect(pending()).toStrictEqual([])
  expect(JSON.parse(readFileSync(join(changes(), change + '.json'), 'utf8'))).toMatchObject({ state: 'complete', files: [{ entry: 'reg_b' }] })
  await expect(undoSourceChange(w, change)).rejects.toMatchObject({ code: 'changed-since' })
})

/** An Undo of both files, stopped after the first was put back. */
async function undoUntilFirst() {
  const change = (await writeUntil('finish'))!
  const journal = join(changes(), change + '.json')
  const saved = JSON.parse(readFileSync(journal, 'utf8'))
  let first = true
  await undoSourceChange({ ...w, sourceWritten: () => {
    // As the process that ended here leaves it: the marked journal, and one file of the two.
    if (!first) return
    first = false
    saved.marked = readFileSync(journal, 'utf8')
  } }, change)
  writeFileSync(journal, saved.marked)
  writeFileSync(second, 'calls after')
  return change
}

test('T-U-077 finishes an Undo a crash cut off, once, and logs it as undone by whoever asked', async () => {
  w.by = { kind: 'agent', id: 'a1', name: 'Helper' }
  const change = await undoUntilFirst()
  const entries = async () => (await readHistory(localItemFs(), w.itemFolder)).entries
  const logged = (await entries()).length
  expect(pending()).toStrictEqual([{ change, item: w.itemId, ownRecords: false }])
  const [outcome] = await recoverAll({ ...structuredClone(w), by: { kind: 'user' } })
  expect(outcome).toStrictEqual({ change, putBack: ['calls'], leftChanged: [] })
  expect([readFileSync(first, 'utf8'), readFileSync(second, 'utf8')]).toStrictEqual(['contacts before', 'calls before'])
  expect((await entries()).slice(logged)).toMatchObject([{ by: w.by, change, undo: true, sources: ['contacts', 'calls'] }])
  expect(pending()).toStrictEqual([])
  await expect(undoSourceChange(w, change)).rejects.toMatchObject({ code: 'expired' })
})

test('T-U-078 leaves a file edited since an Undo was cut off as it is, and names it', async () => {
  const change = await undoUntilFirst()
  writeFileSync(second, 'calls edited in another app')
  const [outcome] = await recoverAll()
  expect(outcome).toMatchObject({ leftChanged: ['calls'], notice: { files: ['calls.csv'], putBack: true } })
  expect([readFileSync(first, 'utf8'), readFileSync(second, 'utf8')]).toStrictEqual(['contacts before', 'calls edited in another app'])
  expect(pending()).toStrictEqual([])
  await expect(undoSourceChange(w, change)).rejects.toMatchObject({ code: 'changed-since' })
})

test('T-U-077 an Undo asked for again finishes one that stopped half way; any other change still refuses a file that was put back', async () => {
  const change = await undoUntilFirst()
  await undoSourceChange(w, change)
  expect([readFileSync(first, 'utf8'), readFileSync(second, 'utf8')]).toStrictEqual(['contacts before', 'calls before'])
  const next = (await writeUntil('finish'))!
  writeFileSync(first, 'contacts before')
  await expect(undoSourceChange(w, next)).rejects.toMatchObject({ code: 'changed-since' })
  expect(readFileSync(second, 'utf8')).toBe('calls after')
})

test('names every file edited since the crash in one sentence for the band', async () => {
  await writeUntil('swap calls')
  writeFileSync(first, 'contacts edited in another app')
  writeFileSync(second, 'calls edited in another app')
  const [{ change }] = pending()
  const [outcome] = await recoverAll()
  expect(readFileSync(first, 'utf8')).toBe('contacts edited in another app')
  expect(outcome?.notice).toStrictEqual({ change, files: ['contacts.xlsx', 'calls.csv'], putBack: false })
  expect(interruptedChangeText(t, [outcome!.notice!])).toBe(
    `${BRAND.name} stopped before it finished a change. contacts.xlsx and calls.csv changed since then, so they were left as they are.`)
})

test('leaves a source that is no longer connected untouched and names it by the file the item still records', async () => {
  await writeUntil('swap calls')
  const reopened = structuredClone(w)
  delete reopened.bindings.calls
  reopened.missingNames = { calls: 'calls.csv' }
  reopened.sourceTitles = { calls: 'Calls', contacts: 'Contacts' }
  const [outcome] = await recoverAll(reopened)
  expect(outcome).toMatchObject({ putBack: ['contacts'], leftChanged: ['calls'], notice: { files: ['calls.csv'] } })
  expect(readFileSync(second, 'utf8')).toBe('calls after')
})

test('names a disconnected source by its declared title when the item no longer records its file, never by its id', async () => {
  await writeUntil('swap calls')
  const reopened = structuredClone(w)
  delete reopened.bindings.calls
  reopened.sourceTitles = { calls: 'Calls', contacts: 'Contacts' }
  const [outcome] = await recoverAll(reopened)
  expect(outcome?.notice?.files).toStrictEqual(['Calls'])
})

test('names a disconnected source with neither a recorded file nor a title in plain words, not by its id', async () => {
  await writeUntil('swap calls')
  const reopened = structuredClone(w)
  delete reopened.bindings.calls
  const [outcome] = await recoverAll(reopened)
  expect(outcome?.notice?.files).toStrictEqual([t('extensions:bands.interruptedSource')])
  expect(outcome?.notice?.files).not.toContain('calls')
})

test('ignores a damaged journal and one for a different item', async () => {
  await writeUntil('swap contacts')
  const [{ change }] = pending()
  mkdirSync(changes(), { recursive: true })
  writeFileSync(join(changes(), 'ch_00000000000000ff.json'), '{not json')
  await expect(recoverInterruptedChange({ ...w, itemId: 'other' }, change)).resolves.toBeUndefined()
  expect(readFileSync(first, 'utf8')).toBe('contacts after')
  expect(pending().map(p => p.change)).toStrictEqual([change])
})

test('waits for a write in progress in this process instead of undoing it', async () => {
  let release!: () => void, started!: () => void
  const holding = new Promise<void>(resolve => { started = resolve })
  const done = new Promise<void>(resolve => { release = resolve })
  let live!: string
  const writer = withSourceHolds([first], async () => {
    const change = new SourceChange(w)
    const original = readOnce(first)
    const tmp = tempBeside(first)
    writeFileSync(tmp, 'live write')
    swapper(first, tmp, original.fp, Buffer.from('live write')).commit(change.beforeSwap('contacts'))
    live = tempBeside(second)
    writeFileSync(live, 'a copy still in use')
    started()
    await done
    await change.finish()
  })
  await holding
  const [{ change }] = pending()
  const recovery = recoverInterruptedChange(structuredClone(w), change)
  removeLeftoverCopies(second)
  expect(existsSync(live)).toBe(true)
  release()
  await writer
  await expect(recovery).resolves.toBeUndefined()
  expect(readFileSync(first, 'utf8')).toBe('live write')
})

test('removes only its own temporary copies, never other hidden files', () => {
  const own = [`.contacts.xlsx.${UUID}.tmp`, `.contacts.xlsx.${UUID}.tmp.xlsx`]
  const others = ['.contacts.xlsx.backup', `.contacts.xlsx.${UUID}.bak`, `.other.xlsx.${UUID}.tmp`, '.contacts.xlsx.not-a-uuid.tmp', `contacts.xlsx.${UUID}.tmp`]
  for (const name of [...own, ...others]) writeFileSync(join(root, name), 'x')
  mkdirSync(join(root, `.contacts.xlsx.${UUID.replace('0b', '0c')}.tmp`))
  removeLeftoverCopies(first)
  expect(readdirSync(root).filter(name => name.includes('contacts.xlsx.')).sort())
    .toStrictEqual([...others.filter(name => name.includes('contacts.xlsx.')), `.contacts.xlsx.${UUID.replace('0b', '0c')}.tmp`].sort())
  expect(existsSync(join(root, `.other.xlsx.${UUID}.tmp`))).toBe(true)
})

test('removes copies of any record inside a connected folder, and nothing outside it', () => {
  const folder = join(root, 'notes')
  mkdirSync(folder)
  writeFileSync(join(folder, 'a.md'), 'a')
  writeFileSync(join(folder, `.a.md.${UUID}.tmp`), 'copy')
  writeFileSync(join(folder, `.gone.md.${UUID}.tmp`), 'copy of a record being added')
  writeFileSync(join(root, `.notes.${UUID}.tmp`), 'not ours to judge')
  removeLeftoverCopies(folder)
  expect(readdirSync(folder)).toStrictEqual(['a.md'])
  expect(existsSync(join(root, `.notes.${UUID}.tmp`))).toBe(true)
})

test('a crash after a new file is linked into place leaves it writable once the copies are cleared', () => {
  const dest = join(root, 'new.csv')
  const copy = join(root, `.new.csv.${UUID}.tmp`)
  writeFileSync(copy, 'new')
  // The previous process ended between its link and its clean-up.
  linkSync(copy, dest)
  expect(statSync(dest).nlink).toBe(2)
  expect(() => canWrite(dest)).toThrow(expect.objectContaining({ code: 'linked-file' }))
  removeLeftoverCopies(dest)
  expect(statSync(dest).nlink).toBe(1)
  expect(() => canWrite(dest)).not.toThrow()
})

test('placing a new file leaves it with one name before it reports success', () => {
  const dest = join(root, 'placed.csv')
  const tmp = tempBeside(dest)
  writeFileSync(tmp, 'new')
  placeNew(tmp, dest)
  expect(existsSync(tmp)).toBe(false)
  expect(statSync(dest).nlink).toBe(1)
  expect(readFileSync(dest, 'utf8')).toBe('new')
})
