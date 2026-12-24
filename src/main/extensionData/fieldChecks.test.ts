import fsp from 'fs/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { DRAG_MANIFEST, NOTES_MANIFEST, declarationOf } from '../../shared/__fixtures__/declarations'
import type { FieldDeclaration } from '../../shared/extensionDeclaration'
import { checkFieldValue, invalidFields } from './fieldChecks'
import { AGENT, addGroup, addNote, closeWorkspaces, done, knownExtension, newBoard, openWorkspace, refusedWith } from './testWorkspace'

afterEach(closeWorkspaces)

const field = (declared: Partial<FieldDeclaration> & Pick<FieldDeclaration, 'type'>): FieldDeclaration => ({ meaning: '', required: false, ...declared })
const refusalOf = (result: ReturnType<typeof checkFieldValue>) => (result.ok ? null : result.refusal)

// Drag and Drop REQ-004.4 / REQ-007.5: how a draggable thing's place is declared, and the refusal
// the drag fixture's panel is given when a drop computes an order below its minimum.
describe('the place fields of a draggable thing', () => {
  const thing = declarationOf(DRAG_MANIFEST).data.recordKinds.thing.fields as Record<string, FieldDeclaration>

  it('are a number for the order and a link to the group\'s record', () => {
    expect(thing.order).toMatchObject({ type: 'number', min: 0 })
    expect(thing.group).toMatchObject({ type: 'link', to: { kind: 'group', scope: 'same-item' } })
    expect(declarationOf(DRAG_MANIFEST).data.itemKinds.set.records).toStrictEqual(['thing', 'group'])
  })

  it('an order between two neighbours, at 0 or far along is kept; one below 0 is refused with "range"', () => {
    for (const order of [0, 0.5, 1.5, 0.000001, 12_000]) expect(checkFieldValue('order', thing.order, order)).toStrictEqual({ ok: true, value: order })
    for (const order of [-1, -0.5, -0.000001]) {
      const refused = checkFieldValue('order', thing.order, order)
      expect(refused, String(order)).toMatchObject({ ok: false, refusal: { ok: false, code: 'field-invalid', field: 'order', reason: 'range', min: 0 } })
    }
    expect(checkFieldValue('order', thing.order, 'first')).toMatchObject({ ok: false, refusal: { code: 'field-invalid', field: 'order', reason: 'type' } })
    expect(checkFieldValue('group', thing.group, '')).toMatchObject({ ok: false, refusal: { code: 'field-invalid', field: 'group', reason: 'type' } })
  })
})

describe('field checks (REQ-029.3)', () => {
  it('T-U-080 each field type accepts its values, typed or as command-line text', () => {
    expect(checkFieldValue('name', field({ type: 'text' }), 'Legal')).toStrictEqual({ ok: true, value: 'Legal' })
    expect(checkFieldValue('name', field({ type: 'text' }), '42', true)).toStrictEqual({ ok: true, value: '42' })
    expect(checkFieldValue('x', field({ type: 'number' }), 46)).toStrictEqual({ ok: true, value: 46 })
    expect(checkFieldValue('x', field({ type: 'number' }), '46.5', true)).toStrictEqual({ ok: true, value: 46.5 })
    expect(checkFieldValue('done', field({ type: 'yesno' }), true)).toStrictEqual({ ok: true, value: true })
    expect(checkFieldValue('done', field({ type: 'yesno' }), 'false', true)).toStrictEqual({ ok: true, value: false })
    expect(checkFieldValue('due', field({ type: 'date' }), '2026-03-01')).toStrictEqual({ ok: true, value: '2026-03-01' })
    expect(checkFieldValue('due', field({ type: 'date' }), '2026-03-01T09:30:00Z')).toStrictEqual({ ok: true, value: '2026-03-01T09:30:00Z' })
    expect(checkFieldValue('color', field({ type: 'choice', allowed: ['blue', 'pink'] }), 'pink')).toStrictEqual({ ok: true, value: 'pink' })
    expect(checkFieldValue('tags', field({ type: 'list', of: 'text' }), ['pricing', 'legal'])).toStrictEqual({ ok: true, value: ['pricing', 'legal'] })
    expect(checkFieldValue('tags', field({ type: 'list', of: 'text' }), 'pricing, legal', true)).toStrictEqual({ ok: true, value: ['pricing', 'legal'] })
    expect(checkFieldValue('sizes', field({ type: 'list', of: 'number' }), '1,2.5', true)).toStrictEqual({ ok: true, value: [1, 2.5] })
    expect(checkFieldValue('tags', field({ type: 'list', of: 'text' }), '', true)).toStrictEqual({ ok: true, value: [] })
    expect(checkFieldValue('group', field({ type: 'link', to: { kind: 'group', scope: 'same-item' } }), ' group_a81b02 ')).toStrictEqual({ ok: true, value: 'group_a81b02' })
  })

  it('T-U-080 a wrong type is field-invalid with reason type', () => {
    const cases: Array<[FieldDeclaration, unknown, boolean]> = [
      [field({ type: 'text' }), 12, false], [field({ type: 'number' }), '46', false], [field({ type: 'number' }), 'wide', true], [field({ type: 'number' }), '', true],
      [field({ type: 'number' }), Number.NaN, false], [field({ type: 'yesno' }), 'yes', true], [field({ type: 'yesno' }), 'true', false], [field({ type: 'date' }), 'next week', false],
      [field({ type: 'date' }), '2026-13-45', false], [field({ type: 'date' }), 20261101, false], [field({ type: 'list', of: 'number' }), ['a'], false], [field({ type: 'list', of: 'text' }), 'pricing', false],
      [field({ type: 'list', of: 'number' }), '1,b', true], [field({ type: 'link', to: { kind: 'group', scope: 'same-item' } }), 12, false], [field({ type: 'choice', allowed: ['a'] }), 3, false],
    ]
    for (const [declared, value, fromText] of cases) expect(refusalOf(checkFieldValue('f', declared, value, fromText)), `${declared.type} ← ${String(value)}`).toMatchObject({ code: 'field-invalid', field: 'f', reason: 'type' })
    expect(refusalOf(checkFieldValue('x', field({ type: 'number' }), 'wide', true))!.message).toBe('x must be a number')
  })

  it('T-U-080 a value outside allowed or outside min and max is field-invalid with the details', () => {
    expect(refusalOf(checkFieldValue('color', field({ type: 'choice', allowed: ['yellow', 'pink', 'blue', 'green'] }), 'purple')))
      .toStrictEqual({ ok: false, code: 'field-invalid', field: 'color', reason: 'not-allowed', allowed: ['yellow', 'pink', 'blue', 'green'], message: 'color must be one of yellow, pink, blue, green' })
    expect(refusalOf(checkFieldValue('w', field({ type: 'number', min: 80, max: 600 }), 700))).toStrictEqual({ ok: false, code: 'field-invalid', field: 'w', reason: 'range', min: 80, max: 600, message: 'w must be between 80 and 600' })
    expect(refusalOf(checkFieldValue('w', field({ type: 'number', min: 80, max: 600 }), '79', true))).toMatchObject({ reason: 'range', min: 80, max: 600 })
    expect(refusalOf(checkFieldValue('value', field({ type: 'number', min: 0 }), -1))).toStrictEqual({ ok: false, code: 'field-invalid', field: 'value', reason: 'range', min: 0, message: 'value must be at least 0' })
    expect(refusalOf(checkFieldValue('n', field({ type: 'number', max: 5 }), 6))).toMatchObject({ reason: 'range', max: 5, message: 'n must be at most 5' })
    expect(checkFieldValue('w', field({ type: 'number', min: 80, max: 600 }), 80).ok).toBe(true)
    expect(checkFieldValue('w', field({ type: 'number', min: 80, max: 600 }), 600).ok).toBe(true)
  })

  it('T-U-080 a stored record names every field that breaks the declaration', () => {
    const note = declarationOf(NOTES_MANIFEST).data.recordKinds.note!
    expect(invalidFields(note, { color: 'blue', x: 1, y: 2 }, 'text')).toStrictEqual([])
    expect(invalidFields(note, { color: 'purple', x: 1, mood: 'happy' }, '')).toStrictEqual(['color', 'mood', 'y', 'body'])
  })

  it('T-U-080 the add command refuses each kind of bad value with its code, and writes nothing', async () => {
    const workspace = await openWorkspace([knownExtension({ ...NOTES_MANIFEST, data: { ...NOTES_MANIFEST.data, recordKinds: { ...NOTES_MANIFEST.data.recordKinds,
      note: { ...NOTES_MANIFEST.data.recordKinds.note, fields: { ...NOTES_MANIFEST.data.recordKinds.note.fields, score: { meaning: 'Worked out', type: 'number', setBy: 'cate' } } } } } })])
    const board = await newBoard(workspace)
    const records = workspace.path(`.cooperate/extensions/notes-fixture/${board}/records`)
    const add = (set: Record<string, unknown>, body: unknown = 'Text', extra: Record<string, unknown> = {}) => workspace.items.run(AGENT, 'add', { item: board, kind: 'note', set: { x: 10, y: 10, ...set }, body, ...extra })

    await expect(add({ color: 'purple' })).resolves.toStrictEqual({ ok: false, code: 'field-invalid', field: 'color', reason: 'not-allowed', allowed: ['yellow', 'pink', 'blue', 'green'], message: 'color must be one of yellow, pink, blue, green' })
    expect(refusedWith(await add({ w: 700 }), 'field-invalid')).toMatchObject({ field: 'w', reason: 'range', min: 80, max: 600 })
    expect(refusedWith(await add({ x: 'left' }), 'field-invalid')).toMatchObject({ field: 'x', reason: 'type' })
    expect(refusedWith(await add({ x: 'left' }, 'Text', { fromText: true }), 'field-invalid')).toMatchObject({ field: 'x', reason: 'type' })
    expect(refusedWith(await add({ mood: 'happy' }), 'unknown-field')).toMatchObject({ field: 'mood' })
    for (const name of ['id', 'kind', 'created', 'updated', 'updatedBy', 'score']) expect(refusedWith(await add({ [name]: 'x' }), 'field-not-changeable'), name).toMatchObject({ field: name })
    expect(refusedWith(await add({ picture: 'sheet.png' }), 'field-not-changeable').message).toContain('data attach')
    expect(refusedWith(await workspace.items.run(AGENT, 'add', { item: board, kind: 'note', set: { x: 10 }, body: 'No y' }), 'field-required')).toMatchObject({ field: 'y' })
    expect(refusedWith(await add({}, ''), 'field-required')).toMatchObject({ field: 'body' })
    expect(refusedWith(await add({}, '   \n'), 'field-required')).toMatchObject({ field: 'body' })
    refusedWith(await add({}, 12), 'bad-args')
    refusedWith(await workspace.items.run(AGENT, 'add', { item: board, kind: 'note', set: 'x=1', body: 'Text' }), 'bad-args')
    expect(refusedWith(await workspace.items.run(AGENT, 'add', { item: board, kind: 'deal', set: { name: 'Northwind' } }), 'no-such-kind')).toMatchObject({ kinds: ['note', 'group'] })
    refusedWith(await workspace.items.run(AGENT, 'add', { item: board, set: {} }), 'no-such-kind')
    await expect(fsp.readdir(records)).resolves.toStrictEqual([])
    expect(done(await workspace.items.run(AGENT, 'history', { item: board })).entries).toHaveLength(1)

    // Command-line text is read by each field's type.
    const typed = done(await add({ x: '604', y: '64', w: '150', done: 'true', tags: 'legal, pricing', color: 'pink' }, 'From the command line', { fromText: true }))
    expect(typed.record.fields).toMatchObject({ x: 604, y: 64, w: 150, done: true, tags: ['legal', 'pricing'], color: 'pink' })
  })

  it('T-U-080 the edit and set commands refuse the same way and leave the record as it was', async () => {
    const workspace = await openWorkspace([knownExtension({ ...NOTES_MANIFEST, data: { ...NOTES_MANIFEST.data, settings: { density: { meaning: 'How close notes sit', type: 'choice', allowed: ['compact', 'roomy'] }, columns: { meaning: 'Columns', type: 'number', min: 1, max: 6, required: true } } } })])
    const board = await newBoard(workspace)
    const group = await addGroup(workspace, board, 'Pricing')
    const note = await addNote(workspace, board, 'Text', { color: 'blue' })
    const file = workspace.path(`.cooperate/extensions/notes-fixture/${board}/records/${note}.md`)
    const before = await fsp.readFile(file, 'utf8')
    const edit = (args: Record<string, unknown>) => workspace.items.run(AGENT, 'edit', { item: board, record: note, ...args })
    expect(refusedWith(await edit({ set: { color: 'blue', w: 10 } }), 'field-invalid')).toMatchObject({ field: 'w', reason: 'range' })
    expect(refusedWith(await edit({ set: { nope: 1 } }), 'unknown-field')).toMatchObject({ field: 'nope' })
    expect(refusedWith(await edit({ set: { updatedBy: { kind: 'user' } } }), 'field-not-changeable')).toMatchObject({ field: 'updatedBy' })
    expect(refusedWith(await edit({ unset: ['x'] }), 'field-required')).toMatchObject({ field: 'x' })
    expect(refusedWith(await edit({ set: { y: null } }), 'field-required')).toMatchObject({ field: 'y' })
    expect(refusedWith(await edit({ body: '' }), 'field-required')).toMatchObject({ field: 'body' })
    expect(refusedWith(await edit({ unset: ['created'] }), 'field-not-changeable')).toMatchObject({ field: 'created' })
    refusedWith(await edit({ unset: 'color' }), 'bad-args')
    await expect(fsp.readFile(file, 'utf8')).resolves.toBe(before)
    expect(done(await edit({ set: { color: null } })).record.fields.color).toBeUndefined()
    // A group has no body declared; one is still allowed to be empty.
    expect(done(await workspace.items.run(AGENT, 'edit', { item: board, record: group, set: { color: 'gray' } })).record.fields.color).toBe('gray')

    // Item settings are checked the same way.
    const set = (settings: Record<string, unknown>, extra: Record<string, unknown> = {}) => workspace.items.run(AGENT, 'set', { item: board, settings, ...extra })
    expect(refusedWith(await set({ density: 'huge' }), 'field-invalid')).toMatchObject({ field: 'density', reason: 'not-allowed', allowed: ['compact', 'roomy'] })
    expect(refusedWith(await set({ columns: 9 }), 'field-invalid')).toMatchObject({ field: 'columns', reason: 'range', min: 1, max: 6 })
    expect(refusedWith(await set({ zoom: 2 }), 'unknown-field')).toMatchObject({ field: 'zoom' })
    expect(refusedWith(await set({ columns: null }), 'field-required')).toMatchObject({ field: 'columns' })
    expect(done(await set({ columns: '3', density: 'roomy' }, { fromText: true })).item.settings).toStrictEqual({ columns: 3, density: 'roomy' })
    expect(done(await set({ density: null })).item.settings).toStrictEqual({ columns: 3 })
  })
})
