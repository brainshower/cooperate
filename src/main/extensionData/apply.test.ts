import fsp from 'fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { TRACKER_MANIFEST } from '../../shared/__fixtures__/declarations'
import { formatDataHuman } from '../../shared/dataFormat'
import { localItemFs } from './itemFs'
import { AGENT, OTHER_AGENT, addGroup, addNote, closeWorkspaces, done, knownExtension, newBoard, openWorkspace, refusedWith, READING, folderSnapshot } from './testWorkspace'

afterEach(closeWorkspaces)

describe('data apply (REQ-044)', () => {
  it('T-U-114 adds, edits and removes are applied together; $ref points at a record added earlier; the result says what was done', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const first = await addNote(workspace, board, 'Northwind proposes a 12% uplift')
    const second = await addNote(workspace, board, 'Ask about multi-year pricing')
    const gone = await addNote(workspace, board, 'No longer needed')
    const result = done(await workspace.items.run(AGENT, 'apply', { item: board, ops: [
      { op: 'add', kind: 'group', ref: 'g1', set: { name: 'Legal', color: 'pink' } },
      { op: 'edit', record: first, set: { group: '$g1', x: 436, y: 58 } },
      { op: 'edit', record: second, set: { group: '$g1', x: 604, y: 64 } },
      { op: 'remove', record: gone },
    ], ...READING }))
    const group = result.added[0].id
    // The names for the human line come only because they were asked for; the rest is the reference's result.
    expect(result).toStrictEqual({ applied: 4, added: [{ ref: 'g1', id: group, kind: 'group' }], edited: [first, second], removed: [gone], labels: { item: 'Vendor renewal' } })
    expect(group).toMatch(/^group_[0-9a-f]{6}$/)
    expect(formatDataHuman('apply', result, { item: board })).toBe('Applied 4 changes to Vendor renewal: 1 added, 2 edited, 1 removed.')
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: first }))).toMatchObject({ fields: { group, x: 436, y: 58 }, links: { group: { id: group, label: 'Legal', missing: false } } })
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: second })).fields).toMatchObject({ group, x: 604, y: 64 })
    refusedWith(await workspace.items.run(AGENT, 'read', { item: board, record: gone }), 'no-such-record')
    // One entry in the log, with every change.
    const entries = done(await workspace.items.run(AGENT, 'history', { item: board })).entries
    expect(entries).toHaveLength(5)
    expect(entries[0].changes).toStrictEqual([
      { action: 'add', record: group, kind: 'group' },
      { action: 'edit', record: first, kind: 'note', fields: ['group', 'x', 'y'] },
      { action: 'edit', record: second, kind: 'note', fields: ['group', 'x', 'y'] },
      { action: 'remove', record: gone, kind: 'note' },
    ])
  })

  it('T-U-114 a $ref also names the record to edit or remove, and several adds keep the order they were given in', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const result = done(await workspace.items.run(AGENT, 'apply', { item: board, ops: [
      { op: 'add', kind: 'group', ref: 'pricing', set: { name: 'Pricing' } },
      { op: 'add', kind: 'note', ref: 'n1', set: { x: 1, y: 1, group: '$pricing' }, body: 'First' },
      { op: 'add', kind: 'note', set: { x: 2, y: 2, tags: ['$pricing'] }, body: '$pricing is only text here' },
      { op: 'add', kind: 'note', ref: 'temp', set: { x: 3, y: 3 }, body: 'Added and removed' },
      { op: 'edit', record: '$n1', set: { color: 'blue' } },
      { op: 'remove', record: '$temp' },
    ] }))
    expect(result.applied).toBe(6)
    expect(result.added.map((added: { ref: string | null }) => added.ref)).toStrictEqual(['pricing', 'n1', null, 'temp'])
    expect(result.edited).toStrictEqual([])
    const notes = done(await workspace.items.run(AGENT, 'records', { item: board, kind: 'note' })).records
    expect(notes.map((note: { summary: string }) => note.summary)).toStrictEqual(['First', '$pricing is only text here'])
    expect(notes[0].fields).toMatchObject({ color: 'blue', group: result.added[0].id })
    expect(notes[1].fields.tags).toStrictEqual(['$pricing'])
    await expect(fsp.readdir(workspace.path(`.cooperate/extensions/notes-fixture/${board}/records`))).resolves.toHaveLength(3)
  })

  it('T-U-114 every operation is checked first; one refusal applies nothing and carries the index of the first one that failed', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const note = await addNote(workspace, board, 'Text', { color: 'blue' })
    const records = workspace.path(`.cooperate/extensions/notes-fixture/${board}/records`)
    const before = await fsp.readFile(`${records}/${note}.md`, 'utf8')
    const heard: unknown[] = []
    workspace.items.subscribe(change => heard.push(change))
    const good = { op: 'add', kind: 'group', ref: 'g1', set: { name: 'Legal' } }
    const cases: Array<[unknown[], string, number, Record<string, unknown>]> = [
      [[good, { op: 'edit', record: note, set: { group: '$g1' } }, { op: 'edit', record: note, set: { color: 'purple' } }], 'field-invalid', 2, { field: 'color', reason: 'not-allowed' }],
      [[good, { op: 'remove', record: 'note_000000' }], 'no-such-record', 1, {}],
      [[{ op: 'add', kind: 'note', set: { x: 1 }, body: 'No y' }, good], 'field-required', 0, { field: 'y' }],
      [[good, { op: 'edit', record: note, set: { group: '$nope' } }], 'bad-args', 1, {}],
      [[good, { op: 'remove', record: '$nope' }], 'bad-args', 1, {}],
      [[{ op: 'edit', record: note, set: { group: '$g1' } }, good], 'bad-args', 0, {}],
      [[good, { op: 'add', kind: 'group', ref: 'g1', set: { name: 'Again' } }], 'bad-args', 1, {}],
      [[good, { op: 'move', record: note }], 'bad-args', 1, {}],
      [[good, 'remove everything'], 'bad-args', 1, {}],
      [[good, { op: 'add', kind: 'deal', set: {} }], 'no-such-kind', 1, {}],
      [[good, { op: 'edit', record: note, set: { mood: 'happy' } }], 'unknown-field', 1, { field: 'mood' }],
      [[good, { op: 'edit', record: note, unset: ['x'] }], 'field-required', 1, { field: 'x' }],
      [[good, { op: 'remove', record: note }, { op: 'edit', record: note, set: { color: 'pink' } }], 'no-such-record', 2, {}],
      [[good, { op: 'edit', record: note, set: { group: 'group_000000' } }], 'link-target-missing', 1, { field: 'group' }],
    ]
    for (const [ops, code, index, details] of cases) {
      expect(refusedWith(await workspace.items.run(AGENT, 'apply', { item: board, ops }), code), JSON.stringify(ops)).toMatchObject({ index, ...details })
    }
    await expect(fsp.readdir(records)).resolves.toStrictEqual([`${note}.md`])
    await expect(fsp.readFile(`${records}/${note}.md`, 'utf8')).resolves.toBe(before)
    expect(heard).toStrictEqual([])
    expect(done(await workspace.items.run(AGENT, 'history', { item: board })).entries).toHaveLength(2)
  })

  it('T-U-114 more than 500 operations, no operations, or something that isn\'t a list is bad-args; 500 is fine', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const op = (index: number) => ({ op: 'add', kind: 'group', set: { name: `Group ${index}` } })
    refusedWith(await workspace.items.run(AGENT, 'apply', { item: board, ops: Array.from({ length: 501 }, (_, index) => op(index)) }), 'bad-args')
    refusedWith(await workspace.items.run(AGENT, 'apply', { item: board, ops: [] }), 'bad-args')
    refusedWith(await workspace.items.run(AGENT, 'apply', { item: board, ops: '[]' }), 'bad-args')
    refusedWith(await workspace.items.run(AGENT, 'apply', { item: board }), 'bad-args')
    expect(done(await workspace.items.run(AGENT, 'show', { item: board })).counts.group).toBe(0)
    const result = done(await workspace.items.run(AGENT, 'apply', { item: board, ops: Array.from({ length: 500 }, (_, index) => op(index)) }))
    // As a tool, a panel or --json gets it: the reference's four keys and no others.
    expect(Object.keys(result)).toStrictEqual(['applied', 'added', 'edited', 'removed'])
    expect(result.applied).toBe(500)
    expect(new Set(result.added.map((added: { id: string }) => added.id)).size).toBe(500)
    expect(done(await workspace.items.run(AGENT, 'show', { item: board })).counts.group).toBe(500)
    const listed = done(await workspace.items.run(AGENT, 'records', { item: board, kind: 'group', limit: 200 }))
    expect(listed.records.map((group: { fields: { name: string } }) => group.fields.name)).toStrictEqual(Array.from({ length: 200 }, (_, index) => `Group ${index}`))
  })

  it('T-U-114 apply needs control, respects read-only, and resolves links into other items', async () => {
    const workspace = await openWorkspace([knownExtension(TRACKER_MANIFEST)])
    const contacts = done(await workspace.items.run(AGENT, 'new', { extension: 'tracker-fixture', name: 'Northwind team', kind: 'contact-list' })).item.id
    const pipeline = done(await workspace.items.run(AGENT, 'new', { extension: 'tracker-fixture', name: 'Renewals', kind: 'pipeline' })).item.id
    const person = done(await workspace.items.run(AGENT, 'add', { item: contacts, kind: 'person', set: { name: 'Dana Whitfield' } })).record.id
    const ops = [{ op: 'add', kind: 'stage', ref: 's', set: { name: 'Proposal' } }, { op: 'add', kind: 'deal', set: { name: 'Northwind', stage: '$s', contact: person } }]
    refusedWith(await workspace.items.run(OTHER_AGENT, 'apply', { item: pipeline, ops }), 'not-in-control')
    const result = done(await workspace.items.run(AGENT, 'apply', { item: pipeline, ops }))
    expect(done(await workspace.items.run(AGENT, 'read', { item: pipeline, record: result.added[1].id })).fields).toMatchObject({ stage: result.added[0].id, contact: `${contacts}/${person}` })
    done(await workspace.items.run(AGENT, 'archive', { item: pipeline }))
    expect(refusedWith(await workspace.items.run(AGENT, 'apply', { item: pipeline, ops }), 'read-only')).toMatchObject({ reason: 'archived' })
  })

  it('T-U-114 when a file can\'t be written part-way, what was written is put back and the change is refused', async () => {
    const fs = localItemFs()
    let failOn: string | null = null
    const workspace = await openWorkspace(undefined, { fs: { ...fs, writeText: async (file, content) => { if (failOn && file.includes(failOn)) throw new Error('disk full'); await fs.writeText(file, content) } } })
    const board = await newBoard(workspace)
    const first = await addNote(workspace, board, 'First', { color: 'blue' })
    const second = await addNote(workspace, board, 'Second', { color: 'blue' })
    const records = workspace.path(`.cooperate/extensions/notes-fixture/${board}/records`)
    const before = [await fsp.readFile(`${records}/${first}.md`, 'utf8'), await fsp.readFile(`${records}/${second}.md`, 'utf8')]
    failOn = second
    refusedWith(await workspace.items.run(AGENT, 'apply', { item: board, ops: [
      { op: 'add', kind: 'group', set: { name: 'Legal' } }, { op: 'edit', record: first, set: { color: 'pink' } }, { op: 'edit', record: second, set: { color: 'pink' } },
    ] }), 'write-failed')
    failOn = null
    expect((await fsp.readdir(records)).sort()).toStrictEqual([`${first}.md`, `${second}.md`].sort())
    expect([await fsp.readFile(`${records}/${first}.md`, 'utf8'), await fsp.readFile(`${records}/${second}.md`, 'utf8')]).toStrictEqual(before)
    expect(done(await workspace.items.run(AGENT, 'history', { item: board })).entries).toHaveLength(3)
  })
  it('T-U-114 when the second of two removes fails, the first record and its attached files are put back with every write, and nothing is logged', async () => {
    const fs = localItemFs()
    let failOn: string | null = null
    const workspace = await openWorkspace(undefined, { fs: { ...fs, rename: async (from, to) => { if (failOn && from.includes(failOn)) throw new Error('EPERM: operation not permitted'); await fs.rename(from, to) } } })
    const board = await newBoard(workspace)
    const folder = workspace.path(`.cooperate/extensions/notes-fixture/${board}`)
    const kept = await addNote(workspace, board, 'Kept', { color: 'blue' })
    const first = await addNote(workspace, board, 'Removed first')
    const second = await addNote(workspace, board, 'Removed second')
    const sheet = workspace.path('sheet.png'); await fsp.writeFile(sheet, 'a sheet')
    done(await workspace.items.run(AGENT, 'attach', { item: board, record: first, file: sheet }))
    const before = await folderSnapshot(folder)
    const heard: unknown[] = []
    workspace.items.subscribe(change => heard.push(change))
    failOn = `${second}.md`
    refusedWith(await workspace.items.run(AGENT, 'apply', { item: board, ops: [
      { op: 'add', kind: 'group', set: { name: 'Legal' } }, { op: 'edit', record: kept, set: { color: 'pink' } }, { op: 'remove', record: first }, { op: 'remove', record: second },
    ] }), 'write-failed')
    failOn = null
    await expect(folderSnapshot(folder)).resolves.toStrictEqual(before)
    expect(heard).toStrictEqual([])
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: first })).attachments).toStrictEqual([{ name: 'sheet.png', type: 'image/png', bytes: 7 }])
    // The same call then goes through whole, and what it removed is gone for good.
    const result = done(await workspace.items.run(AGENT, 'apply', { item: board, ops: [{ op: 'edit', record: kept, set: { color: 'pink' } }, { op: 'remove', record: first }, { op: 'remove', record: second }] }))
    expect(result).toMatchObject({ applied: 3, edited: [kept], removed: [first, second] })
    expect((await fsp.readdir(`${folder}/records`)).sort()).toStrictEqual([`${kept}.md`])
    await expect(workspace.exists(`.cooperate/extensions/notes-fixture/${board}/files/${first}`)).resolves.toBe(false)
    expect((await fsp.readdir(folder)).filter(name => name.startsWith('.staged-'))).toStrictEqual([])
  })
})
