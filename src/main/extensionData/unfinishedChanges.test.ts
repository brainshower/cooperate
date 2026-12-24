// A change that set records or attachments aside and then never finished (the app stopped before
// its log line was written, or before the set-aside folder was cleared) is settled when the
// workspace next opens: no log line, nothing happened (INV-02, REQ-044); a log line, it happened.

import fsp from 'fs/promises'
import path from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { localItemFs, type ItemFs } from './itemFs'
import { stagedAt } from './itemStore'
import { NOTES_V2_MANIFEST } from '../../shared/__fixtures__/declarations'
import { AGENT, NOTES_UPGRADE, addGroup, addNote, closeWorkspaces, done, folderSnapshot, knownExtension, newBoard, openWorkspace, refusedWith, type TestWorkspace } from './testWorkspace'

afterEach(closeWorkspaces)

const folderOf = (workspace: TestWorkspace, item: string) => workspace.path('.cooperate/extensions/notes-fixture', item)
const stagingFolders = async (folder: string) => (await fsp.readdir(folder)).filter(name => name.startsWith('.staged-'))
const recordIds = async (workspace: TestWorkspace, item: string) => (done(await workspace.items.run(AGENT, 'records', { item })).records as Array<{ id: string }>).map(record => record.id).sort()
const history = async (workspace: TestWorkspace, item: string) => done(await workspace.items.run(AGENT, 'history', { item, limit: 200 })).entries as Array<{ at: string; changes: Array<{ action: string; record?: string }> }>
const actionsOn = async (workspace: TestWorkspace, item: string, record: string) => (await history(workspace, item)).flatMap(entry => entry.changes).filter(change => change.record === record).map(change => change.action)

/** Set a record (and what is attached to it) aside as a removal does, in a folder named after `at`. */
async function setAside(folder: string, name: string, record: string): Promise<void> {
  await fsp.mkdir(path.join(folder, name, 'records'), { recursive: true })
  await fsp.rename(path.join(folder, 'records', `${record}.md`), path.join(folder, name, 'records', `${record}.md`))
  const files = path.join(folder, 'files', record)
  if (await fsp.stat(files).then(() => true, () => false)) {
    await fsp.mkdir(path.join(folder, name, 'files'), { recursive: true })
    await fsp.rename(files, path.join(folder, name, 'files', record))
  }
}

async function boardWithAttachment(): Promise<{ workspace: TestWorkspace; board: string; note: string; other: string; folder: string }> {
  const workspace = await openWorkspace()
  const board = await newBoard(workspace)
  const note = await addNote(workspace, board, 'Ask about the renewal date')
  const other = await addNote(workspace, board, 'Untouched')
  done(await workspace.items.run({ kind: 'panel', extension: 'notes-fixture' }, 'attach', { item: board, record: note, name: 'quote.txt', data: Buffer.from('the quote').toString('base64') }))
  return { workspace, board, note, other, folder: folderOf(workspace, board) }
}

describe('changes that never finished (INV-02, REQ-044)', () => {
  it('T-U-089 a removal that stopped before its log line never happened: at the next open the record and its attachments are back, and the set-aside folder is gone', async () => {
    const { workspace, board, note, other, folder } = await boardWithAttachment()
    await workspace.items.close()
    const before = await folderSnapshot(folder)
    await setAside(folder, '.staged-20261112T161003123Z-0a1b2c3d', note)
    await expect(fsp.readdir(path.join(folder, 'records'))).resolves.toStrictEqual([`${other}.md`])

    await workspace.reopen()
    await expect(stagingFolders(folder)).resolves.toStrictEqual([])
    await expect(recordIds(workspace, board)).resolves.toStrictEqual([note, other].sort())
    const read = done(await workspace.items.run(AGENT, 'read', { item: board, record: note }))
    expect(read.body).toBe('Ask about the renewal date')
    expect(read.attachments).toStrictEqual([{ name: 'quote.txt', type: 'text/plain', bytes: 9 }])
    // Nothing happened, so nothing is logged, and every file is as it was.
    await expect(actionsOn(workspace, board, note)).resolves.not.toContain('remove')
    await expect(folderSnapshot(folder)).resolves.toStrictEqual(before)
    // It is an ordinary record again: it can be removed, and this time the removal is logged.
    done(await workspace.items.run(AGENT, 'remove', { item: board, record: note }))
    await expect(actionsOn(workspace, board, note)).resolves.toContain('remove')
    await expect(stagingFolders(folder)).resolves.toStrictEqual([])
  })

  it('T-U-089 a removal whose log line was written happened: a set-aside folder it left is cleared, and the record stays removed', async () => {
    const { workspace, board, note, other, folder } = await boardWithAttachment()
    const kept = await fsp.readFile(path.join(folder, 'records', `${note}.md`), 'utf8')
    done(await workspace.items.run(AGENT, 'remove', { item: board, record: note }))
    const removedAt = (await history(workspace, board)).find(entry => entry.changes.some(change => change.action === 'remove' && change.record === note))!.at
    await workspace.items.close()
    // The app stopped after logging, before clearing the folder away.
    const name = `.staged-${removedAt.replace(/[-:.]/g, '')}-0a1b2c3d`
    expect(stagedAt(name)).toBe(removedAt)
    await fsp.mkdir(path.join(folder, name, 'records'), { recursive: true })
    await fsp.writeFile(path.join(folder, name, 'records', `${note}.md`), kept)
    await fsp.mkdir(path.join(folder, name, 'files', note), { recursive: true })
    await fsp.writeFile(path.join(folder, name, 'files', note, 'quote.txt'), 'the quote')

    await workspace.reopen()
    await expect(stagingFolders(folder)).resolves.toStrictEqual([])
    await expect(recordIds(workspace, board)).resolves.toStrictEqual([other])
    await expect(fsp.stat(path.join(folder, 'files', note)).then(() => true, () => false)).resolves.toBe(false)
    refusedWith(await workspace.items.run(AGENT, 'read', { item: board, record: note }), 'no-such-record')
  })

  it('T-U-114 a batch that stopped after setting its removals aside is undone whole: every record it took out is back', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const group = await addGroup(workspace, board, 'Pricing')
    const first = await addNote(workspace, board, 'One', { group })
    const second = await addNote(workspace, board, 'Two')
    const folder = folderOf(workspace, board)
    await workspace.items.close()
    for (const record of [first, second, group]) await setAside(folder, '.staged-20261112T161003123Z-0a1b2c3d', record)
    await expect(fsp.readdir(path.join(folder, 'records'))).resolves.toStrictEqual([])

    await workspace.reopen()
    await expect(recordIds(workspace, board)).resolves.toStrictEqual([first, second, group].sort())
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: first })).fields.group).toBe(group)
    await expect(stagingFolders(folder)).resolves.toStrictEqual([])
    // The same batch, run to its end, removes all three and logs it once.
    done(await workspace.items.run(AGENT, 'apply', { item: board, ops: [{ op: 'remove', record: first }, { op: 'remove', record: second }, { op: 'remove', record: group }] }))
    await expect(recordIds(workspace, board)).resolves.toStrictEqual([])
    expect((await history(workspace, board))[0]!.changes.map(change => change.action)).toStrictEqual(['remove', 'remove', 'remove'])
    await expect(stagingFolders(folder)).resolves.toStrictEqual([])
  })

  it('T-U-089 an attachment a detach set aside comes back beside the record\'s other attachments when the detach was never logged', async () => {
    const { workspace, board, note, folder } = await boardWithAttachment()
    done(await workspace.items.run({ kind: 'panel', extension: 'notes-fixture' }, 'attach', { item: board, record: note, name: 'terms.txt', data: Buffer.from('the terms').toString('base64') }))
    await workspace.items.close()
    const aside = path.join(folder, '.staged-20261112T161003123Z-0a1b2c3d', 'files', note)
    await fsp.mkdir(aside, { recursive: true })
    await fsp.rename(path.join(folder, 'files', note, 'quote.txt'), path.join(aside, 'quote.txt'))

    await workspace.reopen()
    await expect(stagingFolders(folder)).resolves.toStrictEqual([])
    expect((await fsp.readdir(path.join(folder, 'files', note))).sort()).toStrictEqual(['quote.txt', 'terms.txt'])
    await expect(fsp.readFile(path.join(folder, 'files', note, 'quote.txt'), 'utf8')).resolves.toBe('the quote')
    // A detach that runs to its end sets the file aside in the same place, logs it and clears it away.
    expect(done(await workspace.items.run(AGENT, 'detach', { item: board, record: note, attachment: 'quote.txt' }))).toStrictEqual({ record: note, detached: 'quote.txt' })
    await expect(fsp.readdir(path.join(folder, 'files', note))).resolves.toStrictEqual(['terms.txt'])
    await expect(stagingFolders(folder)).resolves.toStrictEqual([])
  })

  it('T-U-089 what is put back never replaces what is there now, and the set-aside folder still goes', async () => {
    const { workspace, board, note, folder } = await boardWithAttachment()
    await workspace.items.close()
    const name = '.staged-20261112T161003123Z-0a1b2c3d'
    // A stale copy of a record that is still in the item, and of one of its attachments.
    await fsp.mkdir(path.join(folder, name, 'records'), { recursive: true })
    await fsp.writeFile(path.join(folder, name, 'records', `${note}.md`), '---\nkind: note\nx: 1\ny: 1\n---\nAn old copy')
    await fsp.mkdir(path.join(folder, name, 'files', note), { recursive: true })
    await fsp.writeFile(path.join(folder, name, 'files', note, 'quote.txt'), 'an old quote')
    await fsp.writeFile(path.join(folder, name, 'files', note, 'extra.txt'), 'only set aside')

    await workspace.reopen()
    await expect(stagingFolders(folder)).resolves.toStrictEqual([])
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: note })).body).toBe('Ask about the renewal date')
    await expect(fsp.readFile(path.join(folder, 'files', note, 'quote.txt'), 'utf8')).resolves.toBe('the quote')
    await expect(fsp.readFile(path.join(folder, 'files', note, 'extra.txt'), 'utf8')).resolves.toBe('only set aside')
  })

  it('T-U-089 a set-aside folder that names no time is settled from the log: a record last logged as removed stays removed, any other is put back', async () => {
    const { workspace, board, note, other, folder } = await boardWithAttachment()
    const removedText = await fsp.readFile(path.join(folder, 'records', `${other}.md`), 'utf8')
    done(await workspace.items.run(AGENT, 'remove', { item: board, record: other }))
    await workspace.items.close()
    expect(stagedAt('.staged-0a1b2c3d')).toBeNull()
    await setAside(folder, '.staged-0a1b2c3d', note)
    await fsp.writeFile(path.join(folder, '.staged-0a1b2c3d', 'records', `${other}.md`), removedText)
    // Empty, and one holding nothing that is a record: both are only cleared away.
    await fsp.mkdir(path.join(folder, '.staged-ffffffff'))
    await fsp.mkdir(path.join(folder, '.staged-20261112T161003123Z-eeeeeeee', 'records'), { recursive: true })
    await fsp.writeFile(path.join(folder, '.staged-20261112T161003123Z-eeeeeeee', 'records', 'README.txt'), 'not a record')

    await workspace.reopen()
    await expect(stagingFolders(folder)).resolves.toStrictEqual([])
    await expect(recordIds(workspace, board)).resolves.toStrictEqual([note])
  })

  it('T-U-114 when a removal\'s log line can\'t be written and what it set aside can\'t be put back either, the next open puts it back', async () => {
    const disk = localItemFs()
    const failing = { history: false, back: false }
    const fs: ItemFs = {
      ...disk,
      appendText: (file, content) => (failing.history && content !== '' && file.includes('.history') ? Promise.reject(new Error('disk full')) : disk.appendText(file, content)),
      rename: (from, to) => (failing.back && from.includes('.staged-') ? Promise.reject(new Error('disk full')) : disk.rename(from, to)),
    }
    const workspace = await openWorkspace(undefined, { fs })
    const board = await newBoard(workspace)
    const note = await addNote(workspace, board, 'Survives a full disk')
    const folder = folderOf(workspace, board)
    failing.history = true; failing.back = true
    refusedWith(await workspace.items.run(AGENT, 'remove', { item: board, record: note }), 'write-failed')
    // The record is stranded in the set-aside folder: not in the item, and not logged as removed.
    await expect(fsp.readdir(path.join(folder, 'records'))).resolves.toStrictEqual([])
    const [left] = await stagingFolders(folder)
    expect(stagedAt(left!)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)

    // Still failing at the next open: it stays set aside, to be tried again, and the workspace opens.
    await workspace.reopen()
    await expect(stagingFolders(folder)).resolves.toStrictEqual([left])
    await expect(recordIds(workspace, board)).resolves.toStrictEqual([])

    failing.history = false; failing.back = false
    await workspace.reopen()
    await expect(stagingFolders(folder)).resolves.toStrictEqual([])
    await expect(recordIds(workspace, board)).resolves.toStrictEqual([note])
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: note })).body).toBe('Survives a full disk')
    await expect(actionsOn(workspace, board, note)).resolves.not.toContain('remove')
  })
})

/** A workspace whose disk can be made to fail a change's log line and the putting back of what it set aside. */
async function strandedRemoval(messages: string[] = []) {
  const disk = localItemFs()
  /** `back`: nothing set aside can be moved back, or (`'attachments'`) only a record's attached files can't.
   *  `read`: what is set aside can't be read either. */
  const failing = { history: false, back: false as boolean | 'attachments', read: false }
  const staged = (file: string, part = '') => file.includes('.staged-') && file.includes(part)
  const fs: ItemFs = {
    ...disk,
    appendText: (file, content) => (failing.history && content !== '' && file.includes('.history') ? Promise.reject(new Error('disk full')) : disk.appendText(file, content)),
    rename: (from, to) => (failing.back && staged(from, failing.back === 'attachments' ? `${path.sep}files${path.sep}` : '') ? Promise.reject(new Error('disk full')) : disk.rename(from, to)),
    readText: file => (failing.read && staged(file) ? Promise.reject(new Error('EIO')) : disk.readText(file)),
  }
  const workspace = await openWorkspace(undefined, { fs, logger: { warn: message => messages.push(String(message)), error: message => messages.push(String(message)) } })
  const board = await newBoard(workspace)
  const kept = await addNote(workspace, board, 'Untouched')
  /** A removal that is refused and leaves its record set aside, as a full disk does. */
  const strand = async (record: string): Promise<string> => {
    failing.history = true; failing.back = true
    refusedWith(await workspace.items.run(AGENT, 'remove', { item: board, record }), 'write-failed')
    const [left] = await stagingFolders(folderOf(workspace, board))
    expect(left).toBeDefined()
    return left!
  }
  return { workspace, board, kept, failing, strand, folder: folderOf(workspace, board), messages }
}
const V2 = () => knownExtension(NOTES_V2_MANIFEST, { version: 2, upgradeSource: NOTES_UPGRADE })

describe('a record still set aside when its item\'s folder is built anew (INV-02, REQ-044)', () => {
  it('T-U-114 an upgrade that runs before the next open puts the stranded record back first, and upgrades it with the rest', async () => {
    const { workspace, board, kept, failing, strand, folder } = await strandedRemoval()
    const note = await addNote(workspace, board, 'Survives the upgrade')
    await strand(note)
    await expect(fsp.readdir(path.join(folder, 'records'))).resolves.toStrictEqual([`${kept}.md`])
    failing.history = false; failing.back = false

    workspace.extensions.put(V2())
    await workspace.items.upgradeExtension('notes-fixture')
    await expect(stagingFolders(folder)).resolves.toStrictEqual([])
    await expect(recordIds(workspace, board)).resolves.toStrictEqual([kept, note].sort())
    const read = done(await workspace.items.run(AGENT, 'read', { item: board, record: note }))
    expect(read.body).toBe('Survives the upgrade')
    expect(read.fields.due).toBe('2026-12-01')
    await expect(actionsOn(workspace, board, note)).resolves.not.toContain('remove')

    await workspace.reopen()
    await expect(recordIds(workspace, board)).resolves.toStrictEqual([kept, note].sort())
    await expect(stagingFolders(folder)).resolves.toStrictEqual([])
  })

  it('T-U-114 when the record still can\'t be put back at the upgrade, it is taken into the upgrade from where it was set aside: it is in the new format with the rest, and nothing is left set aside', async () => {
    const { workspace, board, kept, failing, strand, folder, messages } = await strandedRemoval()
    const note = await addNote(workspace, board, 'Survives a full disk and an upgrade')
    done(await workspace.items.run({ kind: 'panel', extension: 'notes-fixture' }, 'attach', { item: board, record: note, name: 'quote.txt', data: Buffer.from('the quote').toString('base64') }))
    await strand(note)
    // The log can be written again (the upgrade needs it); putting back still fails.
    failing.history = false

    workspace.extensions.put(V2())
    await workspace.items.upgradeExtension('notes-fixture')
    await expect(fsp.readFile(path.join(folder, 'item.yaml'), 'utf8')).resolves.toMatch(/formatVersion: 2/)
    await expect(workspace.items.view(board)).resolves.toMatchObject({ readOnly: null })
    await expect(stagingFolders(folder)).resolves.toStrictEqual([])
    await expect(recordIds(workspace, board)).resolves.toStrictEqual([kept, note].sort())
    // Every record went through the upgrade step and its check: none is left in format 1 (REQ-034.4).
    for (const record of [kept, note]) expect(done(await workspace.items.run(AGENT, 'read', { item: board, record })).fields.due, record).toBe('2026-12-01')
    const read = done(await workspace.items.run(AGENT, 'read', { item: board, record: note }))
    expect(read.body).toBe('Survives a full disk and an upgrade')
    expect(read.attachments).toStrictEqual([{ name: 'quote.txt', type: 'text/plain', bytes: 9 }])
    await expect(fsp.readFile(path.join(folder, 'files', note, 'quote.txt'), 'utf8')).resolves.toBe('the quote')
    await expect(actionsOn(workspace, board, note)).resolves.not.toContain('remove')
    expect(messages.some(message => message.includes('never finished') && message.includes(note) && message.includes('taken into the update'))).toBe(true)
    // The backup is the folder as it was, with what was set aside in it.
    const [backup] = done(await workspace.items.run(AGENT, 'backups', { item: board })).backups as Array<{ id: string }>
    expect(backup).toBeDefined()

    failing.back = false
    await workspace.reopen()
    await expect(stagingFolders(folder)).resolves.toStrictEqual([])
    await expect(recordIds(workspace, board)).resolves.toStrictEqual([kept, note].sort())
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: note })).fields.due).toBe('2026-12-01')
    await expect(actionsOn(workspace, board, note)).resolves.not.toContain('remove')
    // It is an ordinary record of the new format: it can be changed and removed, and that is logged.
    done(await workspace.items.run(AGENT, 'remove', { item: board, record: note }))
    await expect(actionsOn(workspace, board, note)).resolves.toContain('remove')
  })

  it('T-U-114 a record that was put back while its attached files could not be is upgraded once, and its files come from where they were set aside', async () => {
    const { workspace, board, kept, failing, strand, folder } = await strandedRemoval()
    const note = await addNote(workspace, board, 'Half put back')
    done(await workspace.items.run({ kind: 'panel', extension: 'notes-fixture' }, 'attach', { item: board, record: note, name: 'quote.txt', data: Buffer.from('the quote').toString('base64') }))
    await strand(note)
    failing.history = false; failing.back = 'attachments'

    workspace.extensions.put(V2())
    await workspace.items.upgradeExtension('notes-fixture')
    await expect(stagingFolders(folder)).resolves.toStrictEqual([])
    await expect(recordIds(workspace, board)).resolves.toStrictEqual([kept, note].sort())
    const read = done(await workspace.items.run(AGENT, 'read', { item: board, record: note }))
    expect(read).toMatchObject({ body: 'Half put back', fields: { due: '2026-12-01' }, attachments: [{ name: 'quote.txt', type: 'text/plain', bytes: 9 }] })
    await expect(actionsOn(workspace, board, note)).resolves.not.toContain('remove')
  })

  it('T-U-114 when what is set aside can\'t be read either, the upgrade fails and changes nothing: the item stays in its old format, read-only, with the record still set aside; the next replace puts it back and upgrades it', async () => {
    const { workspace, board, kept, failing, strand, folder } = await strandedRemoval()
    const note = await addNote(workspace, board, 'Unreadable for now')
    const left = await strand(note)
    failing.history = false; failing.read = true
    const before = await folderSnapshot(folder)

    workspace.extensions.put(V2())
    await workspace.items.upgradeExtension('notes-fixture')
    await expect(folderSnapshot(folder)).resolves.toStrictEqual(before)
    await expect(stagingFolders(folder)).resolves.toStrictEqual([left])
    await expect(fsp.readFile(path.join(folder, 'item.yaml'), 'utf8')).resolves.toMatch(/formatVersion: 1/)
    await expect(workspace.items.view(board)).resolves.toMatchObject({ readOnly: 'upgrade-failed' })
    refusedWith(await workspace.items.run(AGENT, 'add', { item: board, kind: 'note', set: { x: 1, y: 1 }, body: 'Refused' }), 'read-only')
    expect((await fsp.readdir(path.dirname(folder))).filter(name => name.startsWith('.upgrade-'))).toStrictEqual([])

    // The disk recovers and the extension is replaced again (REQ-035.4): the record is put back first, then upgraded.
    failing.back = false; failing.read = false
    workspace.extensions.put(knownExtension(NOTES_V2_MANIFEST, { version: 3, upgradeSource: NOTES_UPGRADE }))
    await workspace.items.upgradeExtension('notes-fixture')
    await expect(workspace.items.view(board)).resolves.toMatchObject({ readOnly: null })
    await expect(stagingFolders(folder)).resolves.toStrictEqual([])
    await expect(recordIds(workspace, board)).resolves.toStrictEqual([kept, note].sort())
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: note }))).toMatchObject({ body: 'Unreadable for now', fields: { due: '2026-12-01' } })
    await expect(actionsOn(workspace, board, note)).resolves.not.toContain('remove')
  })

  it('T-U-114 the app stops after such an upgrade built its folder and before it swapped it in: the next open discards the unfinished folder, puts the record back and upgrades it', async () => {
    const { workspace, board, kept, failing, strand, folder } = await strandedRemoval()
    const note = await addNote(workspace, board, 'Survives a stop mid-upgrade')
    const left = await strand(note)
    await workspace.items.close()
    // What an upgrade that stopped before its swap leaves: its work folder beside the item, the item as it was.
    const work = path.join(path.dirname(folder), `.upgrade-${board}-new-0a1b2c3d`)
    await fsp.cp(folder, work, { recursive: true })
    await fsp.rm(path.join(work, left), { recursive: true })
    failing.history = false; failing.back = false
    workspace.extensions.put(V2())
    await workspace.reopen()
    expect((await fsp.readdir(path.dirname(folder))).filter(name => name.startsWith('.upgrade-'))).toStrictEqual([])
    await expect(stagingFolders(folder)).resolves.toStrictEqual([])
    await expect(recordIds(workspace, board)).resolves.toStrictEqual([kept, note].sort())
    for (const record of [kept, note]) expect(done(await workspace.items.run(AGENT, 'read', { item: board, record })).fields.due, record).toBe('2026-12-01')
    await expect(actionsOn(workspace, board, note)).resolves.not.toContain('remove')
  })

  it('T-U-089 a revert settles what is set aside before it replaces the folder: the record is put back and said to be, then the backup\'s records take its place under a logged revert', async () => {
    const { workspace, board, kept, failing, strand, folder, messages } = await strandedRemoval()
    workspace.extensions.put(V2())
    await workspace.items.upgradeExtension('notes-fixture')
    const [backup] = done(await workspace.items.run(AGENT, 'backups', { item: board })).backups as Array<{ id: string }>
    const later = await addNote(workspace, board, 'Added after the backup')
    await strand(later)
    failing.history = false; failing.back = false

    done(await workspace.items.run(AGENT, 'revert', { item: board, backup: backup!.id }))
    expect(messages.some(message => message.includes('never finished') && message.includes(`${later} was put back`))).toBe(true)
    await expect(stagingFolders(folder)).resolves.toStrictEqual([])
    await expect(recordIds(workspace, board)).resolves.toStrictEqual([kept])
    const actions = (await history(workspace, board)).flatMap(entry => entry.changes.map(change => change.action))
    expect(actions).toContain('revert')
    await expect(actionsOn(workspace, board, later)).resolves.not.toContain('remove')
  })

  it('T-U-089 an upgrade of an item with nothing set aside is unchanged: every record upgraded, no folder left behind', async () => {
    const { workspace, board, kept, folder, messages } = await strandedRemoval()
    workspace.extensions.put(V2())
    await workspace.items.upgradeExtension('notes-fixture')
    await expect(recordIds(workspace, board)).resolves.toStrictEqual([kept])
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: kept })).fields.due).toBe('2026-12-01')
    expect((await fsp.readdir(folder)).filter(name => name.startsWith('.'))).toStrictEqual(['.history'])
    expect(messages.filter(message => message.includes('never finished'))).toStrictEqual([])
  })
})
