import fsp from 'fs/promises'
import path from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { DASHBOARD_MANIFEST, NOTES_MANIFEST, NOTES_V2_MANIFEST, TRACKER_MANIFEST } from '../../shared/__fixtures__/declarations'
import { formatDataHuman } from '../../shared/dataFormat'
import { localItemFs } from './itemFs'
import { AGENT, NOTES_UPGRADE, OTHER_AGENT, USER, addGroup, addNote, closeWorkspaces, done, knownExtension, newBoard, openWorkspace, refusedWith, READING, folderSnapshot } from './testWorkspace'

afterEach(closeWorkspaces)

const logLines = async (folder: string): Promise<string[]> => {
  const dir = path.join(folder, '.history')
  const lines: string[] = []
  for (const name of (await fsp.readdir(dir)).sort()) lines.push(...(await fsp.readFile(path.join(dir, name), 'utf8')).split('\n').filter(Boolean))
  return lines
}

describe('the change log (REQ-033)', () => {
  it('T-U-088: each change set appends one JSON line to .history/YYYY-MM-DD.jsonl with at, by and changes, and no values', async () => {
    const workspace = await openWorkspace(undefined, { now: () => new Date('2026-11-12T15:42:10.000Z') })
    const board = await newBoard(workspace)
    const folder = workspace.path(`.cooperate/extensions/notes-fixture/${board}`)
    const group = await addGroup(workspace, board, 'Pricing secret-name')
    const note = await addNote(workspace, board, 'A secret body', { color: 'blue', tags: ['secret-tag'] })
    done(await workspace.items.run(USER, 'edit', { item: board, record: note, set: { color: 'pink', group }, body: 'Another secret body' }))
    done(await workspace.items.run(AGENT, 'apply', { item: board, ops: [{ op: 'edit', record: note, unset: ['group'] }, { op: 'remove', record: group }] }))
    done(await workspace.items.run(USER, 'set', { item: board, name: 'Secret new name', description: 'Secret description' }))
    expect(await fsp.readdir(path.join(folder, '.history'))).toStrictEqual(['2026-11-12.jsonl'])
    const lines = await logLines(folder)
    const entries = lines.map(line => JSON.parse(line))
    expect(entries).toHaveLength(6)
    for (const entry of entries) {
      expect(Object.keys(entry)).toStrictEqual(['at', 'by', 'changes'])
      expect(entry.at).toMatch(/^2026-11-12T15:42:10\.\d{3}Z$/)
    }
    const agent = { kind: 'agent', id: AGENT.id, name: AGENT.name }
    expect(entries.map(entry => [entry.by, entry.changes])).toStrictEqual([
      [agent, [{ action: 'new' }]],
      [agent, [{ action: 'add', record: group, kind: 'group' }]],
      [agent, [{ action: 'add', record: note, kind: 'note' }]],
      [{ kind: 'user' }, [{ action: 'edit', record: note, kind: 'note', fields: ['color', 'group', 'body'] }]],
      [agent, [{ action: 'edit', record: note, kind: 'note', fields: ['group'] }, { action: 'remove', record: group, kind: 'group' }]],
      [{ kind: 'user' }, [{ action: 'set', fields: ['name', 'description'] }]],
    ])
    expect(lines.join('\n')).not.toMatch(/secret|pink|blue/i)
  })

  it('T-U-088: updated and updatedBy are set on every change to a record and can\'t be set through any command', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const note = await addNote(workspace, board, 'Text')
    const first = done(await workspace.items.run(AGENT, 'read', { item: board, record: note })).fields
    expect(first.updatedBy).toStrictEqual({ kind: 'agent', id: AGENT.id, name: AGENT.name })
    const second = done(await workspace.items.run(USER, 'edit', { item: board, record: note, set: { color: 'pink' } })).record.fields
    expect(second.updated > first.updated).toBe(true)
    expect(second.updatedBy).toStrictEqual({ kind: 'user' })
    expect(second.created).toBe(first.created)
    const third = done(await workspace.items.run({ kind: 'panel', extension: 'notes-fixture' }, 'apply', { item: board, ops: [{ op: 'edit', record: note, body: 'More' }] }))
    expect(third.edited).toStrictEqual([note])
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: note })).fields.updated > second.updated).toBe(true)
    for (const name of ['updated', 'updatedBy', 'created', 'id']) {
      expect(refusedWith(await workspace.items.run(AGENT, 'edit', { item: board, record: note, set: { [name]: '2020-01-01T00:00:00Z' } }), 'field-not-changeable')).toMatchObject({ field: name })
      refusedWith(await workspace.items.run(AGENT, 'add', { item: board, kind: 'note', set: { x: 1, y: 1, [name]: 'x' }, body: 'Text' }), 'field-not-changeable')
      expect(refusedWith(await workspace.items.run(AGENT, 'apply', { item: board, ops: [{ op: 'edit', record: note, unset: [name] }] }), 'field-not-changeable')).toMatchObject({ index: 0 })
    }
  })

  it('T-U-089: the log survives archive, restore, Keep in workspace and an upgrade', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    await addNote(workspace, board, 'Text')
    done(await workspace.items.run(AGENT, 'archive', { item: board }))
    done(await workspace.items.run(AGENT, 'restore', { item: board }))
    await workspace.items.keepInWorkspace(board, 'boards/vendor')
    workspace.extensions.put(knownExtension(NOTES_V2_MANIFEST, { version: 2, upgradeSource: NOTES_UPGRADE }))
    await workspace.items.upgradeExtension('notes-fixture')
    const entries = (await logLines(workspace.path('boards/vendor'))).map(line => JSON.parse(line))
    expect(entries.map(entry => entry.changes[0].action)).toStrictEqual(['new', 'add', 'archive', 'restore', 'set', 'upgrade'])
    expect(entries.at(-1).by).toStrictEqual({ kind: 'cate', reason: 'upgrade' })
    expect(done(await workspace.items.run(AGENT, 'history', { item: board })).entries).toHaveLength(6)
  })

  it('T-U-089: when the log can\'t be written the change is refused with write-failed and not applied', async () => {
    const fs = localItemFs()
    let broken = false
    const workspace = await openWorkspace(undefined, { fs: { ...fs, appendText: async (file, content) => { if (broken) throw new Error('EACCES: permission denied'); await fs.appendText(file, content) } } })
    const board = await newBoard(workspace)
    const note = await addNote(workspace, board, 'Text', { color: 'blue' })
    const registry = await workspace.read('.cooperate/extensions/registry.json')
    const heard: unknown[] = []
    workspace.items.subscribe(change => heard.push(change))
    broken = true
    refusedWith(await workspace.items.run(AGENT, 'edit', { item: board, record: note, set: { color: 'pink' } }), 'write-failed')
    refusedWith(await workspace.items.run(AGENT, 'add', { item: board, kind: 'group', set: { name: 'Pricing' } }), 'write-failed')
    refusedWith(await workspace.items.run(AGENT, 'set', { item: board, name: 'Renamed' }), 'write-failed')
    refusedWith(await workspace.items.run(AGENT, 'archive', { item: board }), 'write-failed')
    refusedWith(await workspace.items.run(AGENT, 'new', { extension: 'notes-fixture', name: 'Another' }), 'write-failed')
    broken = false
    expect(heard).toStrictEqual([])
    expect(await workspace.read('.cooperate/extensions/registry.json')).toBe(registry)
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: note })).fields.color).toBe('blue')
    expect(done(await workspace.items.run(AGENT, 'show', { item: board }))).toMatchObject({ name: 'Vendor renewal', archived: false, counts: { note: 1, group: 0 } })
    expect(done(await workspace.items.run(AGENT, 'list', {})).items).toHaveLength(1)
  })
})

describe('data history (REQ-040)', () => {
  it('T-U-106: history is newest first, with --record, --since and paging, for any agent', async () => {
    let clock = Date.parse('2026-11-11T17:20:00.000Z')
    const workspace = await openWorkspace(undefined, { now: () => new Date(clock) })
    const board = await newBoard(workspace, 'Vendor renewal', USER)
    clock = Date.parse('2026-11-12T11:03:44.000Z')
    await workspace.items.grantControl(board, AGENT.id)
    const first = await addNote(workspace, board, 'First')
    clock = Date.parse('2026-11-12T15:40:02.000Z')
    const second = await addNote(workspace, board, 'Second')
    clock = Date.parse('2026-11-12T15:42:10.000Z')
    done(await workspace.items.run(USER, 'edit', { item: board, record: second, body: 'Second, edited' }))

    // An agent without control can read it.
    const all = done(await workspace.items.run(OTHER_AGENT, 'history', { item: board }))
    expect(all.nextCursor).toBeNull()
    expect(all.skipped).toBeUndefined()
    expect(all.entries).toStrictEqual([
      { at: '2026-11-12T15:42:10.000Z', by: { kind: 'user' }, changes: [{ action: 'edit', record: second, kind: 'note', fields: ['body'] }] },
      { at: '2026-11-12T15:40:02.000Z', by: { kind: 'agent', id: AGENT.id, name: AGENT.name }, changes: [{ action: 'add', record: second, kind: 'note' }] },
      { at: '2026-11-12T11:03:44.000Z', by: { kind: 'agent', id: AGENT.id, name: AGENT.name }, changes: [{ action: 'add', record: first, kind: 'note' }] },
      { at: '2026-11-11T17:20:00.000Z', by: { kind: 'user' }, changes: [{ action: 'new' }] },
    ])
    expect(done(await workspace.items.run(AGENT, 'history', { item: board, record: second })).entries.map((entry: { at: string }) => entry.at)).toStrictEqual(['2026-11-12T15:42:10.000Z', '2026-11-12T15:40:02.000Z'])
    expect(done(await workspace.items.run(AGENT, 'history', { item: board, since: '2026-11-12T12:00:00Z' })).entries).toHaveLength(2)
    expect(done(await workspace.items.run(AGENT, 'history', { item: board, since: '2026-11-12' })).entries).toHaveLength(3)
    refusedWith(await workspace.items.run(AGENT, 'history', { item: board, since: 'yesterday-ish' }), 'bad-args')

    const pageOne = done(await workspace.items.run(AGENT, 'history', { item: board, limit: 3 }))
    expect(pageOne.entries.map((entry: { at: string }) => entry.at)).toStrictEqual(all.entries.slice(0, 3).map((entry: { at: string }) => entry.at))
    expect(pageOne.nextCursor).toMatch(/^h_\d+$/)
    // A change made between two pages doesn't shift the second page.
    clock = Date.parse('2026-11-12T16:00:00.000Z')
    await addNote(workspace, board, 'Third')
    const pageTwo = done(await workspace.items.run(AGENT, 'history', { item: board, limit: 3, cursor: pageOne.nextCursor }))
    expect(pageTwo.entries.map((entry: { at: string }) => entry.at)).toStrictEqual(['2026-11-11T17:20:00.000Z'])
    expect(pageTwo.nextCursor).toBeNull()
    refusedWith(await workspace.items.run(AGENT, 'history', { item: board, cursor: 'nope' }), 'bad-args')
    refusedWith(await workspace.items.run(AGENT, 'history', { item: board, limit: 0 }), 'bad-args')
  })

  it('T-U-106: lines of the log that can\'t be read are skipped and counted', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    await addNote(workspace, board, 'Text')
    const dir = workspace.path(`.cooperate/extensions/notes-fixture/${board}/.history`)
    const [name] = await fsp.readdir(dir)
    await fsp.appendFile(path.join(dir, name!), 'not json at all\n{"at":"2026-11-12T10:00:00Z"}\n\n{"by":{"kind":"user"},"changes":[]}\n')
    const result = done(await workspace.items.run(AGENT, 'history', { item: board }))
    expect(result.skipped).toBe(3)
    expect(result.entries).toHaveLength(2)
    expect(Object.keys(result)).toStrictEqual(['entries', 'nextCursor', 'skipped'])
    expect(formatDataHuman('history', result, { item: board })).toContain('3 lines of the log couldn\'t be read')
  })

  it('T-U-106: the human output names the actor as you, <agent> (agent), you through <Extension>, or <Name> (upgrade)', async () => {
    let clock = Date.parse('2026-11-11T17:20:00.000Z')
    const workspace = await openWorkspace([knownExtension(NOTES_MANIFEST), knownExtension(TRACKER_MANIFEST), knownExtension(DASHBOARD_MANIFEST)], { now: () => new Date(clock) })
    const board = await newBoard(workspace, 'Vendor renewal', USER)
    await workspace.items.grantControl(board, AGENT.id)
    clock = Date.parse('2026-11-12T11:03:44.000Z')
    const note = await addNote(workspace, board, 'First')
    clock = Date.parse('2026-11-12T15:40:02.000Z')
    done(await workspace.items.run({ kind: 'panel', extension: 'dashboard-fixture' }, 'read', { item: board, record: note }))
    workspace.extensions.put(knownExtension({ ...DASHBOARD_MANIFEST, changes: [...DASHBOARD_MANIFEST.changes, { extension: 'notes-fixture', kinds: ['note'] }] }))
    done(await workspace.items.run({ kind: 'panel', extension: 'dashboard-fixture' }, 'edit', { item: board, record: note, set: { tags: ['pricing'] } }))
    clock = Date.parse('2026-11-12T15:42:10.000Z')
    done(await workspace.items.run(USER, 'edit', { item: board, record: note, body: 'Edited' }))
    clock = Date.parse('2026-11-12T16:00:00.000Z')
    workspace.extensions.put(knownExtension(NOTES_V2_MANIFEST, { version: 2, upgradeSource: NOTES_UPGRADE }))
    await workspace.items.upgradeExtension('notes-fixture')
    // As a tool or --json gets it: the reference's two keys, and no extension's name beside them.
    const plain = done(await workspace.items.run(AGENT, 'history', { item: board, limit: 4 }))
    expect(Object.keys(plain)).toStrictEqual(['entries', 'nextCursor'])
    expect(JSON.stringify(plain)).not.toContain('Dashboard Fixture')
    // As the CLI asks when it prints rows: the same, with the names its lines use.
    const result = done(await workspace.items.run(AGENT, 'history', { item: board, limit: 4, ...READING }))
    expect(result).toStrictEqual({ ...plain, labels: expect.objectContaining({ extension: 'Notes Fixture', extensions: expect.objectContaining({ 'dashboard-fixture': 'Dashboard Fixture' }), itemKind: { label: 'board', plural: 'boards' } }) })
    expect(formatDataHuman('history', result, { item: board, limit: 4 }).split('\n')).toStrictEqual([
      '2026-11-12 16:00  Notes Fixture (upgrade)         updated it to a new format',
      `2026-11-12 15:42  you                             edited ${note}: body`,
      `2026-11-12 15:40  you, through Dashboard Fixture  edited ${note}: tags`,
      `2026-11-12 11:03  Vendor renewal prep (agent)     added ${note} (note)`,
      `More: --cursor ${result.nextCursor}`,
    ])
    const rest = done(await workspace.items.run(AGENT, 'history', { item: board, cursor: result.nextCursor, ...READING }))
    expect(formatDataHuman('history', rest, {})).toBe('2026-11-11 17:20  you  made the board')
  })
  it('T-U-089: when only the log line can\'t be written, after the files were changed, every change is put back and nobody is told', async () => {
    const fs = localItemFs()
    let broken = false
    // The probe (an empty append) passes; the entry itself fails, as when the disk fills between the two.
    const workspace = await openWorkspace(undefined, { fs: { ...fs, appendText: async (file, content) => { if (broken && content !== '') throw new Error('ENOSPC: no space left on device'); await fs.appendText(file, content) } } })
    const board = await newBoard(workspace)
    const folder = workspace.path(`.cooperate/extensions/notes-fixture/${board}`)
    const group = await addGroup(workspace, board, 'Pricing')
    const note = await addNote(workspace, board, 'Text', { color: 'blue', group })
    const other = await addNote(workspace, board, 'Another')
    const sheet = workspace.path('sheet.png'); await fsp.writeFile(sheet, 'a sheet')
    const newer = workspace.path('newer.png'); await fsp.writeFile(newer, 'a newer sheet')
    done(await workspace.items.run(AGENT, 'attach', { item: board, record: note, file: sheet }))
    done(await workspace.items.run(AGENT, 'attach', { item: board, record: note, file: sheet, field: 'picture' }))
    const before = await folderSnapshot(folder)
    const registry = await workspace.read('.cooperate/extensions/registry.json')
    const heard: unknown[] = []
    const events: unknown[] = []
    workspace.items.subscribe(change => heard.push(change))
    workspace.items.subscribeItems(event => events.push(event))

    broken = true
    const attempts: Array<[string, Record<string, unknown>]> = [
      ['edit', { record: note, set: { color: 'pink' }, body: 'Changed' }],
      ['add', { kind: 'group', set: { name: 'Legal' } }],
      ['remove', { record: note }],
      ['apply', { ops: [{ op: 'add', kind: 'note', set: { x: 1, y: 1 }, body: 'New' }, { op: 'edit', record: other, set: { color: 'pink' } }, { op: 'remove', record: note }, { op: 'remove', record: group }] }],
      ['attach', { record: other, file: sheet }],
      ['attach', { record: note, file: newer, field: 'picture' }],
      ['detach', { record: note, attachment: 'sheet.png' }],
      ['set', { name: 'Renamed', description: 'Changed' }],
      ['archive', {}],
    ]
    for (const [command, args] of attempts) {
      expect(refusedWith(await workspace.items.run(AGENT, command, { item: board, ...args }), 'write-failed').message, command).toContain('no space left')
      expect(await folderSnapshot(folder), command).toStrictEqual(before)
    }
    broken = false

    expect(heard).toStrictEqual([])
    expect(await workspace.read('.cooperate/extensions/registry.json')).toBe(registry)
    expect(await workspace.items.view(board)).toMatchObject({ name: 'Vendor renewal', archived: false })
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: note }))).toMatchObject({ body: 'Text', fields: { color: 'blue', group, picture: 'sheet-2.png' }, attachments: [{ name: 'sheet.png' }] })
    // Putting things back is not a hand edit: the watcher logs nothing for it.
    await new Promise(resolve => setTimeout(resolve, 500))
    expect(await folderSnapshot(folder)).toStrictEqual(before)
    expect(heard).toStrictEqual([])
    // And the same changes go through once the log can be written.
    done(await workspace.items.run(AGENT, 'remove', { item: board, record: note }))
    expect(await workspace.exists(`.cooperate/extensions/notes-fixture/${board}/files/${note}`)).toBe(false)
    expect((await fsp.readdir(folder)).filter(name => name.startsWith('.staged-'))).toStrictEqual([])
    expect(done(await workspace.items.run(AGENT, 'history', { item: board })).entries[0].changes).toStrictEqual([{ action: 'remove', record: note, kind: 'note' }])
  })
})
