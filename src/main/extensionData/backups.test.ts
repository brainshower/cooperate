import fsp from 'fs/promises'
import path from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { NOTES_MANIFEST, NOTES_V2_MANIFEST } from '../../shared/__fixtures__/declarations'
import { BACKUP_ID_PATTERN } from '../../shared/extensionData'
import { formatDataHuman } from '../../shared/dataFormat'
import { AGENT, NOTES_UPGRADE, OTHER_AGENT, USER, addGroup, addNote, closeWorkspaces, done, knownExtension, newBoard, openWorkspace, refusedWith, type TestWorkspace, READING } from './testWorkspace'

afterEach(closeWorkspaces)

/** The notes fixture at any format: every step leaves the data as it is (but for the first, which adds `due`). */
const atFormat = (formatVersion: number) => knownExtension({ ...NOTES_V2_MANIFEST, data: { ...NOTES_V2_MANIFEST.data, formatVersion } }, { version: formatVersion,
  upgradeSource: `export function upgrade(fromVersion, item) {
    return fromVersion === 1 ? { ...item, records: item.records.map(record => record.kind === 'note' ? { ...record, fields: { ...record.fields, due: '2026-12-01' } } : record) } : item
  }` })
const backupFolders = async (workspace: TestWorkspace, board: string): Promise<string[]> =>
  (await fsp.readdir(workspace.path(`.cooperate/extensions/notes-fixture/.backups/${board}`)).catch(() => [])).filter(name => name !== 'backups.json').sort()

describe('pre-upgrade backups (REQ-046)', () => {
  it('T-U-117 a copy of the item is kept under .backups before each upgrade, and backups lists them newest first', async () => {
    let clock = Date.parse('2026-11-12T10:20:00.000Z')
    const workspace = await openWorkspace(undefined, { now: () => new Date(clock) })
    const board = await newBoard(workspace, 'Q1 planning')
    const note = await addNote(workspace, board, 'Book the offsite venue')
    expect(done(await workspace.items.run(AGENT, 'backups', { item: board }))).toStrictEqual({ backups: [] })
    expect(formatDataHuman('backups', { backups: [] }, { item: board })).toBe('No backups')

    workspace.extensions.put(atFormat(2))
    await workspace.items.upgradeExtension('notes-fixture')
    await expect(backupFolders(workspace, board)).resolves.toStrictEqual(['1-20261112T102000Z'])
    const kept = workspace.path(`.cooperate/extensions/notes-fixture/.backups/${board}/1-20261112T102000Z`)
    await expect(fsp.readFile(path.join(kept, 'item.yaml'), 'utf8')).resolves.toContain('formatVersion: 1')
    await expect(fsp.readFile(path.join(kept, 'records', `${note}.md`), 'utf8')).resolves.not.toContain('due:')

    clock = Date.parse('2026-11-13T09:00:00.000Z')
    workspace.extensions.put(atFormat(3))
    await workspace.items.upgradeExtension('notes-fixture')
    // Any agent can list them, with or without control.
    const listed = done(await workspace.items.run(OTHER_AGENT, 'backups', { item: 'Q1 planning' })).backups
    expect(listed).toStrictEqual([
      { id: expect.stringMatching(BACKUP_ID_PATTERN), formatVersion: 2, at: expect.stringMatching(/^2026-11-13T09:00:00/) },
      { id: expect.stringMatching(BACKUP_ID_PATTERN), formatVersion: 1, at: expect.stringMatching(/^2026-11-12T10:20:00/) },
    ])
    expect(listed[0].id).not.toBe(listed[1].id)
    expect(formatDataHuman('backups', { backups: listed }, { item: board })).toBe(`${listed[0].id}  format 2  2026-11-13 09:00\n${listed[1].id}  format 1  2026-11-12 10:20\n2 backups`)
    expect(formatDataHuman('backups', { backups: [{ id: 'bk_0412a1', formatVersion: 1, at: '2026-11-12T10:20:00Z' }] }, { item: 'itm_51d0aa' })).toBe('bk_0412a1  format 1  2026-11-12 10:20\n1 backup')
    // The ids stay the same after a restart.
    await workspace.reopen()
    expect(done(await workspace.items.run(AGENT, 'backups', { item: board })).backups).toStrictEqual(listed)
    // Backups are not items: they are never listed or registered.
    expect(done(await workspace.items.run(AGENT, 'list', { archived: true })).items).toHaveLength(1)
  })

  it('T-U-117 the five most recent backups are kept; ones deleted by hand are simply gone', async () => {
    let clock = Date.parse('2026-11-12T10:00:00.000Z')
    const workspace = await openWorkspace(undefined, { now: () => new Date(clock) })
    const board = await newBoard(workspace)
    for (let format = 2; format <= 8; format += 1) {
      clock += 60_000
      workspace.extensions.put(atFormat(format))
      await workspace.items.upgradeExtension('notes-fixture')
    }
    expect(done(await workspace.items.run(AGENT, 'show', { item: board })).formatVersion).toBe(8)
    expect((await backupFolders(workspace, board)).map(name => name.split('-')[0])).toStrictEqual(['3', '4', '5', '6', '7'])
    expect(done(await workspace.items.run(AGENT, 'backups', { item: board })).backups.map((backup: { formatVersion: number }) => backup.formatVersion)).toStrictEqual([7, 6, 5, 4, 3])
    await fsp.rm(workspace.path(`.cooperate/extensions/notes-fixture/.backups/${board}/7-20261112T100700Z`), { recursive: true })
    expect(done(await workspace.items.run(AGENT, 'backups', { item: board })).backups.map((backup: { formatVersion: number }) => backup.formatVersion)).toStrictEqual([6, 5, 4, 3])
    await fsp.rm(workspace.path(`.cooperate/extensions/notes-fixture/.backups`), { recursive: true })
    expect(done(await workspace.items.run(AGENT, 'backups', { item: board }))).toStrictEqual({ backups: [] })
    refusedWith(await workspace.items.run(AGENT, 'backups', { item: 'itm_000000' }), 'no-such-item')
  })

  it('T-U-118 revert puts back the records, settings and files of a backup, keeps the log with a revert entry, and upgrades again', async () => {
    let clock = Date.parse('2026-11-12T10:20:00.000Z')
    const workspace = await openWorkspace([knownExtension({ ...NOTES_MANIFEST, data: { ...NOTES_MANIFEST.data, settings: { density: { meaning: 'Spacing', type: 'choice', allowed: ['compact', 'roomy'] } } } })], { now: () => new Date(clock) })
    const v2 = knownExtension({ ...NOTES_V2_MANIFEST, data: { ...NOTES_V2_MANIFEST.data, settings: { density: { meaning: 'Spacing', type: 'choice', allowed: ['compact', 'roomy'] } } } }, { version: 2, upgradeSource: NOTES_UPGRADE })
    const board = await newBoard(workspace, 'Q1 planning')
    const group = await addGroup(workspace, board, 'Venues')
    const note = await addNote(workspace, board, 'Book the offsite venue', { group })
    const sheet = workspace.path('sheet.png')
    await fsp.writeFile(sheet, 'png')
    done(await workspace.items.run(AGENT, 'attach', { item: board, record: note, file: sheet }))
    done(await workspace.items.run(AGENT, 'set', { item: board, settings: { density: 'compact' } }))
    workspace.extensions.put(v2)
    await workspace.items.upgradeExtension('notes-fixture')
    const [backup] = done(await workspace.items.run(AGENT, 'backups', { item: board })).backups

    // Changes made after the upgrade, which the revert undoes.
    clock = Date.parse('2026-11-12T12:00:00.000Z')
    const later = await addNote(workspace, board, 'Added after the upgrade')
    done(await workspace.items.run(AGENT, 'remove', { item: board, record: group }))
    done(await workspace.items.run(AGENT, 'edit', { item: board, record: note, body: 'Changed after the upgrade', set: { due: '2027-01-01' } }))
    done(await workspace.items.run(AGENT, 'detach', { item: board, record: note, attachment: 'sheet.png' }))
    done(await workspace.items.run(AGENT, 'set', { item: board, settings: { density: 'roomy' }, description: 'Changed' }))
    const logged = done(await workspace.items.run(AGENT, 'history', { item: board })).entries.length
    const heard: string[] = []
    workspace.items.subscribe(change => heard.push(`${change.changes[0]!.action}:${change.by.kind}`))

    clock = Date.parse('2026-11-12T13:00:00.000Z')
    const result = done(await workspace.items.run(AGENT, 'revert', { item: board, backup: backup.id, ...READING }))
    expect(result).toStrictEqual({ item: { id: board, name: 'Q1 planning', formatVersion: 2 }, revertedTo: backup.id, upgraded: true, labels: { revertedToAt: backup.at } })
    expect(formatDataHuman('revert', result, { item: board, backup: backup.id })).toBe(`Reverted Q1 planning (${board}) to the copy from 2026-11-12 10:20, then updated it to format 2.`)
    expect(heard).toStrictEqual(['revert:agent', 'upgrade:cate'])

    const shown = done(await workspace.items.run(AGENT, 'show', { item: board }))
    expect(shown).toMatchObject({ formatVersion: 2, description: '', settings: { density: 'compact' }, counts: { note: 1, group: 1 }, controlledBy: [AGENT.id], readOnly: null })
    const read = done(await workspace.items.run(AGENT, 'read', { item: board, record: note }))
    expect(read).toMatchObject({ body: 'Book the offsite venue', fields: { group, due: '2026-12-01' }, links: { group: { label: 'Venues', missing: false } }, attachments: [{ name: 'sheet.png', type: 'image/png', bytes: 3 }] })
    refusedWith(await workspace.items.run(AGENT, 'read', { item: board, record: later }), 'no-such-record')
    // The log is kept whole, with the revert and the upgrade after it.
    const entries = done(await workspace.items.run(AGENT, 'history', { item: board })).entries
    expect(entries).toHaveLength(logged + 2)
    expect(entries.slice(0, 2).map((entry: { by: unknown; changes: unknown }) => [entry.by, entry.changes])).toStrictEqual([
      [{ kind: 'cate', reason: 'upgrade' }, [{ action: 'upgrade' }]],
      [{ kind: 'agent', id: AGENT.id, name: AGENT.name }, [{ action: 'revert' }]],
    ])
    // It can be changed again, and a hand edit afterwards is still told apart from the swap.
    expect(done(await workspace.items.run(AGENT, 'edit', { item: board, record: note, set: { color: 'pink' } })).record.fields.color).toBe('pink')
    expect(done(await workspace.items.run(AGENT, 'backups', { item: board })).backups).toHaveLength(2)
  })

  it('T-U-118 a revert with nothing newer installed doesn\'t upgrade; the human line says only what happened', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const note = await addNote(workspace, board, 'Before')
    workspace.extensions.put(atFormat(2))
    await workspace.items.upgradeExtension('notes-fixture')
    const [backup] = done(await workspace.items.run(AGENT, 'backups', { item: board })).backups
    // The user went back to the older extension; the item is now newer than it and can't be reverted through it.
    workspace.extensions.put(knownExtension(NOTES_MANIFEST))
    expect(refusedWith(await workspace.items.run(AGENT, 'revert', { item: board, backup: backup.id }), 'read-only')).toMatchObject({ reason: 'newer-version' })
    // With format 2 installed and a backup that is already format 2, nothing is upgraded.
    workspace.extensions.put(atFormat(3))
    await workspace.items.upgradeExtension('notes-fixture')
    const backups = done(await workspace.items.run(AGENT, 'backups', { item: board })).backups
    workspace.extensions.put(atFormat(2))
    refusedWith(await workspace.items.run(AGENT, 'revert', { item: board, backup: backups[0].id }), 'read-only')
    workspace.extensions.put(atFormat(3))
    done(await workspace.items.run(AGENT, 'edit', { item: board, record: note, body: 'After' }))
    const result = done(await workspace.items.run(AGENT, 'revert', { item: board, backup: backups[0].id }))
    expect(result).toMatchObject({ item: { formatVersion: 3 }, upgraded: true })
    expect(Object.keys(result)).toStrictEqual(['item', 'revertedTo', 'upgraded'])
    expect(formatDataHuman('revert', { item: { id: 'itm_51d0aa', name: 'Q1 planning', formatVersion: 2 }, revertedTo: 'bk_0412a1', upgraded: false, labels: { revertedToAt: '2026-11-12T10:20:00Z' } }, {})).toBe('Reverted Q1 planning (itm_51d0aa) to the copy from 2026-11-12 10:20.')
    expect(formatDataHuman('revert', { item: { id: 'itm_51d0aa', name: 'Q1 planning', formatVersion: 2 }, revertedTo: 'bk_0412a1', upgraded: true, labels: { revertedToAt: '2026-11-12T10:20:00Z' } }, {})).toBe('Reverted Q1 planning (itm_51d0aa) to the copy from 2026-11-12 10:20, then updated it to format 2.')
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: note })).body).toBe('Before')
  })

  it('T-U-118 an unknown backup is no-such-backup, and revert needs control', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const note = await addNote(workspace, board, 'Text')
    workspace.extensions.put(atFormat(2))
    await workspace.items.upgradeExtension('notes-fixture')
    const [backup] = done(await workspace.items.run(AGENT, 'backups', { item: board })).backups
    const before = await workspace.read(`.cooperate/extensions/notes-fixture/${board}/records/${note}.md`)
    refusedWith(await workspace.items.run(AGENT, 'revert', { item: board, backup: 'bk_000000' }), 'no-such-backup')
    refusedWith(await workspace.items.run(AGENT, 'revert', { item: board, backup: '../../elsewhere' }), 'no-such-backup')
    refusedWith(await workspace.items.run(AGENT, 'revert', { item: board }), 'bad-args')
    expect(refusedWith(await workspace.items.run(OTHER_AGENT, 'revert', { item: board, backup: backup.id }), 'not-in-control').message).toContain('data join')
    refusedWith(await workspace.items.run({ kind: 'panel', extension: 'dashboard-fixture' }, 'revert', { item: board, backup: backup.id }), 'action-not-allowed')
    await expect(workspace.read(`.cooperate/extensions/notes-fixture/${board}/records/${note}.md`)).resolves.toBe(before)
    // The user needs no control.
    expect(done(await workspace.items.run(USER, 'revert', { item: board, backup: backup.id })).revertedTo).toBe(backup.id)
    done(await workspace.items.run(AGENT, 'archive', { item: board }))
    expect(refusedWith(await workspace.items.run(AGENT, 'revert', { item: board, backup: backup.id }), 'read-only')).toMatchObject({ reason: 'archived' })
  })
})
