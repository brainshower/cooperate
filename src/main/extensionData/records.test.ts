import fsp from 'fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { NOTES_MANIFEST } from '../../shared/__fixtures__/declarations'
import { RECORD_BODY_LIMIT_BYTES } from '../../shared/extensionData'
import { parseRecord, serializeRecord, summaryOf } from './records'
import { AGENT, OTHER_AGENT, USER, addGroup, addNote, closeWorkspaces, done, knownExtension, newBoard, openWorkspace, refusedWith } from './testWorkspace'

afterEach(closeWorkspaces)

const recordFile = (workspace: { path(...parts: string[]): string }, board: string, record: string) => workspace.path(`.cooperate/extensions/notes-fixture/${board}/records/${record}.md`)

describe('records (REQ-029)', () => {
  it('T-U-079: a record is a markdown file with kind, id, fields, created, updated and updatedBy in frontmatter, and its text as the body', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const group = await addGroup(workspace, board, 'Pricing')
    const result = done(await workspace.items.run(AGENT, 'add', { item: board, kind: 'note', set: { color: 'pink', x: 604, y: 64, tags: ['legal'], group, done: false }, body: 'Clause 9.2 renews for 24 months, not 12\n\nSecond paragraph' }))
    const id = result.record.id as string
    expect(id).toMatch(/^note_[0-9a-f]{6}$/)
    expect(group).toMatch(/^group_[0-9a-f]{6}$/)
    const text = await fsp.readFile(recordFile(workspace, board, id), 'utf8')
    const [, front, body] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text)!
    const frontmatter = parse(front!)
    expect(Object.keys(frontmatter)).toStrictEqual(['kind', 'id', 'color', 'x', 'y', 'tags', 'done', 'group', 'created', 'updated', 'updatedBy'])
    expect(frontmatter).toMatchObject({ kind: 'note', id, color: 'pink', x: 604, y: 64, tags: ['legal'], done: false, group, updatedBy: { kind: 'agent', id: AGENT.id, name: AGENT.name } })
    expect(frontmatter.created).toBe(frontmatter.updated)
    expect(frontmatter.created).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
    expect(body).toBe('Clause 9.2 renews for 24 months, not 12\n\nSecond paragraph\n')
    expect(result.record).toStrictEqual({ id, kind: 'note', body: 'Clause 9.2 renews for 24 months, not 12\n\nSecond paragraph',
      fields: { color: 'pink', x: 604, y: 64, tags: ['legal'], done: false, group, created: frontmatter.created, updated: frontmatter.updated, updatedBy: { kind: 'agent', id: AGENT.id, name: AGENT.name } } })
  })

  it('T-U-079: record ids are unique in the item, and text survives being written and read', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const ids = new Set<string>()
    for (let index = 0; index < 20; index += 1) ids.add(await addNote(workspace, board, `Note ${index}`))
    expect(ids.size).toBe(20)
    const tricky = { id: 'note_0a0a0a', kind: 'note', fields: { color: 'yes', tags: ['1', 'true'], x: 3 }, created: '2026-11-10T09:12:00.000Z', updated: '2026-11-10T09:12:00.000Z', updatedBy: { kind: 'user' as const }, body: '---\nnot frontmatter\n---\n# Heading' }
    expect(parseRecord(serializeRecord(tricky, ['x', 'color']), 'note_0a0a0a')).toStrictEqual(tricky)
    expect(summaryOf('\n\n  First line  \nSecond')).toBe('First line')
    expect(summaryOf('')).toBe('')
  })

  it('T-U-081: an edit changes only the fields named, and the body only when given', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const group = await addGroup(workspace, board, 'Pricing')
    const note = await addNote(workspace, board, 'Ask about multi-year pricing', { color: 'blue', x: 214, y: 66, w: 150, tags: ['pricing', 'follow-up'], group })
    const before = done(await workspace.items.run(AGENT, 'read', { item: board, record: note }))
    const edited = done(await workspace.items.run(USER, 'edit', { item: board, record: note, set: { color: 'pink' }, unset: ['group'] }))
    expect(edited.changed).toStrictEqual(['color', 'group'])
    expect(edited.record.fields).toStrictEqual({ color: 'pink', x: 214, y: 66, w: 150, tags: ['pricing', 'follow-up'], created: before.fields.created, updated: edited.record.fields.updated, updatedBy: { kind: 'user' } })
    expect(edited.record.body).toBe('Ask about multi-year pricing')
    expect(edited.record.fields.updated > before.fields.updated).toBe(true)
    const bodyOnly = done(await workspace.items.run(AGENT, 'edit', { item: board, record: note, body: 'New text' }))
    expect(bodyOnly.changed).toStrictEqual(['body'])
    expect(bodyOnly.record.fields.color).toBe('pink')
    refusedWith(await workspace.items.run(AGENT, 'edit', { item: board, record: note }), 'bad-args')
    refusedWith(await workspace.items.run(AGENT, 'edit', { item: board, record: 'note_000000', set: { color: 'pink' } }), 'no-such-record')
  })

  it('T-U-081: concurrent edits of different fields of one record both survive', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const note = await addNote(workspace, board, 'Shared note', { color: 'yellow' })
    await workspace.items.grantControl(board, OTHER_AGENT.id)
    const results = await Promise.all([
      workspace.items.run(AGENT, 'edit', { item: board, record: note, set: { color: 'green' } }),
      workspace.items.run(OTHER_AGENT, 'edit', { item: board, record: note, set: { x: 500 } }),
      workspace.items.run(USER, 'edit', { item: board, record: note, set: { tags: ['pricing'] } }),
      workspace.items.run({ kind: 'panel', extension: 'notes-fixture' }, 'edit', { item: board, record: note, body: 'Rewritten in the panel' }),
    ])
    results.forEach(result => done(result))
    const after = done(await workspace.items.run(AGENT, 'read', { item: board, record: note }))
    expect(after.fields).toMatchObject({ color: 'green', x: 500, y: 10, tags: ['pricing'] })
    expect(after.body).toBe('Rewritten in the panel')
    expect(done(await workspace.items.run(AGENT, 'history', { item: board })).entries.filter((entry: { changes: Array<{ action: string }> }) => entry.changes[0]!.action === 'edit')).toHaveLength(4)
  })

  it('T-U-079: text whose first line is indented is kept as given, and a value the file can\'t keep is refused', async () => {
    const text = '  Indented, and well past eighty characters on its one line, as a pasted paragraph is likely to be.\nNext'
    const record = { id: 'note_0a0a0a', kind: 'note', fields: { color: text, tags: [' \n'] }, body: '', created: 'c', updated: 'u', updatedBy: null }
    expect(parseRecord(serializeRecord(record), record.id)).toStrictEqual(record)
    expect(() => serializeRecord({ ...record, fields: { color: new Date(0) } })).toThrow(expect.objectContaining({ code: 'invalid-value', details: [{ id: record.id, field: 'color' }] }))
  })

  it('T-U-082: a removed extension\'s items are still checked against the declaration it last had', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const note = await addNote(workspace, board, 'Before the remove')
    workspace.extensions.remove('notes-fixture')
    expect(refusedWith(await workspace.items.run(AGENT, 'edit', { item: board, record: note, set: { color: 'purple' } }), 'field-invalid')).toMatchObject({ field: 'color', reason: 'not-allowed' })
    expect(done(await workspace.items.run(AGENT, 'edit', { item: board, record: note, set: { color: 'green' } })).record.fields.color).toBe('green')
    refusedWith(await workspace.items.run(AGENT, 'add', { item: board, kind: 'note', set: { x: 1 }, body: 'No y' }), 'field-required')
    expect(done(await workspace.items.run(AGENT, 'list', {})).items[0].extension).toStrictEqual({ id: 'notes-fixture', name: 'Notes Fixture', version: 1, installed: false })
    refusedWith(await workspace.items.run(AGENT, 'new', { extension: 'notes-fixture', name: 'Another' }), 'no-such-extension')
  })

  it('T-U-082: a hand edit that breaks the declaration is still read, with invalid: […]; it stops no change to another field, and no new bad value goes in', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const note = await addNote(workspace, board, 'Edited by hand', { color: 'blue' })
    const file = recordFile(workspace, board, note)
    await fsp.writeFile(file, (await fsp.readFile(file, 'utf8')).replace('color: blue', 'color: purple').replace('x: 10\n', 'x: wide\nmood: happy\n'))
    const read = done(await workspace.items.run(AGENT, 'read', { item: board, record: note }))
    expect(read.fields).toMatchObject({ color: 'purple', x: 'wide', mood: 'happy' })
    expect(read.invalid.sort()).toStrictEqual(['color', 'mood', 'x'])
    expect(done(await workspace.items.run(AGENT, 'records', { item: board })).records[0].invalid.sort()).toStrictEqual(['color', 'mood', 'x'])
    expect(done(await workspace.items.run(AGENT, 'edit', { item: board, record: note, set: { y: 12 } })).record.fields).toMatchObject({ color: 'purple', x: 'wide', mood: 'happy', y: 12 })
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: note })).invalid.sort()).toStrictEqual(['color', 'mood', 'x'])
    expect(refusedWith(await workspace.items.run(AGENT, 'edit', { item: board, record: note, set: { x: 'wider' } }), 'field-invalid').field).toBe('x')
    expect(refusedWith(await workspace.items.run(AGENT, 'edit', { item: board, record: note, set: { color: 'orange' } }), 'field-invalid').field).toBe('color')
    const fixed = done(await workspace.items.run(AGENT, 'edit', { item: board, record: note, set: { color: 'pink', x: 40 }, unset: ['mood'] }))
    expect(fixed.record.fields).toMatchObject({ color: 'pink', x: 40 })
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: note })).invalid).toBeUndefined()
  })

  it('T-U-082: a required value a hand edit took out stops no other change; a required one there can\'t be cleared', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const note = await addNote(workspace, board, 'Edited by hand', { color: 'blue' })
    const file = recordFile(workspace, board, note)
    await fsp.writeFile(file, (await fsp.readFile(file, 'utf8')).replace('x: 10\n', ''))
    expect(done(await workspace.items.run(AGENT, 'edit', { item: board, record: note, set: { color: 'pink' } })).record.fields.color).toBe('pink')
    expect(refusedWith(await workspace.items.run(AGENT, 'edit', { item: board, record: note, set: { y: null } }), 'field-required').field).toBe('y')
  })

  it('T-U-030: a choice in another case is the allowed one: written so, and read and filtered so when typed by hand', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const note = await addNote(workspace, board, 'A choice', { color: ' PINK ' })
    const file = recordFile(workspace, board, note)
    expect(await fsp.readFile(file, 'utf8')).toContain('color: pink\n')
    await fsp.writeFile(file, (await fsp.readFile(file, 'utf8')).replace('color: pink', 'color: Blue'))
    const read = done(await workspace.items.run(AGENT, 'read', { item: board, record: note }))
    expect([read.fields.color, read.invalid]).toStrictEqual(['blue', undefined])
    expect(done(await workspace.items.run(AGENT, 'records', { item: board, where: 'color=blue' })).records).toHaveLength(1)
    expect(refusedWith(await workspace.items.run(AGENT, 'edit', { item: board, record: note, set: { color: 'bluee' } }), 'field-invalid').field).toBe('color')
  })

  it('T-U-048: the agent\'s tools write a day, not a time, into a date field; a time already there stays and stops nothing', async () => {
    const manifest = structuredClone(NOTES_MANIFEST) as { id: string; data: { recordKinds: { note: { fields: Record<string, unknown> } } } }
    manifest.data.recordKinds.note.fields.due = { meaning: 'When it is due', type: 'date' }
    const workspace = await openWorkspace([knownExtension(manifest)])
    const board = await newBoard(workspace)
    const timed = '2026-03-01T09:30:00Z'
    expect(refusedWith(await workspace.items.run(AGENT, 'add', { item: board, kind: 'note', set: { x: 1, y: 1, due: timed }, body: 'A' }), 'field-invalid')).toMatchObject({ field: 'due', reason: 'type' })
    const note = await addNote(workspace, board, 'B', { due: '2026-03-01' })
    expect(refusedWith(await workspace.items.run(AGENT, 'edit', { item: board, record: note, set: { due: timed } }), 'field-invalid').field).toBe('due')
    const file = recordFile(workspace, board, note)
    await fsp.writeFile(file, (await fsp.readFile(file, 'utf8')).replace(/due: .*/, 'due: "' + timed + '"'))
    expect(done(await workspace.items.run(AGENT, 'edit', { item: board, record: note, set: { color: 'pink', due: timed } })).record.fields).toMatchObject({ color: 'pink', due: timed })
    const panel = { kind: 'panel', extension: 'notes-fixture' } as const
    expect(done(await workspace.items.run(panel, 'edit', { item: board, record: note, set: { due: '2026-03-02T09:30:00Z' } })).record.fields.due).toBe('2026-03-02T09:30:00Z')
  })

  it('T-U-082: malformed frontmatter reads the body with invalid: ["(frontmatter)"]', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const note = await addNote(workspace, board, 'The text')
    await fsp.writeFile(recordFile(workspace, board, note), '---\nkind: note\n  color: [unclosed\n---\nThe text that survives\n')
    const read = done(await workspace.items.run(AGENT, 'read', { item: board, record: note }))
    expect(read).toMatchObject({ id: note, kind: 'note', body: 'The text that survives', invalid: ['(frontmatter)'] })
    const noFrontmatter = await addNote(workspace, board, 'Other')
    await fsp.writeFile(recordFile(workspace, board, noFrontmatter), 'Just text, no frontmatter\n')
    expect(done(await workspace.items.run(AGENT, 'read', { item: board, record: noFrontmatter }))).toMatchObject({ body: 'Just text, no frontmatter', invalid: ['(frontmatter)'] })
  })

  it('T-U-082: a body over 1 MB is refused and nothing is written', async () => {
    const workspace = await openWorkspace()
    const board = await newBoard(workspace)
    const big = 'x'.repeat(RECORD_BODY_LIMIT_BYTES + 1)
    expect(refusedWith(await workspace.items.run(AGENT, 'add', { item: board, kind: 'note', set: { x: 1, y: 1 }, body: big }), 'field-invalid')).toMatchObject({ field: 'body', reason: 'range', max: RECORD_BODY_LIMIT_BYTES })
    expect(await fsp.readdir(workspace.path(`.cooperate/extensions/notes-fixture/${board}/records`))).toStrictEqual([])
    const note = await addNote(workspace, board, 'x'.repeat(RECORD_BODY_LIMIT_BYTES))
    refusedWith(await workspace.items.run(AGENT, 'edit', { item: board, record: note, body: big }), 'field-invalid')
  })
})
