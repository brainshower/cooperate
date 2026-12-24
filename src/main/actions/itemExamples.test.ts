// Test Plan: extension-sources §4.7.4
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { sourceText } from '../sources/fileSafety'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { NOTES_MANIFEST } from '../../shared/__fixtures__/declarations'
import { knownExtension } from '../extensionData/testWorkspace'
import { checkItemExamples } from './itemExamples'

let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'examples-check-')); mkdirSync(join(root, 'sources')); mkdirSync(join(root, 'test-files')) })
afterEach(() => rmSync(root, { recursive: true, force: true }))
test('runs each installed action on a fresh copy with its test rows, replacement and clock and identifies a wrong outcome', async () => {
  const schema = knownExtension(NOTES_MANIFEST).declaration
  schema.sources = { people: { kind: 'spreadsheet', formats: ['csv'], contract: 'contract.json', title: 'People', meaning: 'people', access: 'read-write' } }
  const examples = [
    { meaning: 'Adds to the seeded copy', input: {}, today: '2026-01-13', then: [{ value: { ids: ['a', 'b'], day: '2026-01-13' } }] },
    { meaning: 'Uses the original', input: {}, data: 'as-is' as const, then: [{ value: { ids: ['a'], day: '2026-11-25' } }] },
    { meaning: 'Uses a replacement', input: {}, data: 'as-is' as const, replace: { people: 'other.csv' }, then: [{ value: { ids: ['c'] } }] },
    { meaning: 'Uses the package-relative fixture', input: {}, data: 'as-is' as const, replace: { people: 'test-files/other.csv' }, then: [{ value: { ids: ['c'] } }] },
  ]
  schema.actions = { check: { uses: ['people'], title: 'Check', description: 'Check the people', access: 'write', returns: { type: 'record', of: 'people', meaning: 'the changes' }, examples } }
  const path = join(root, 'people.csv')
  const original = 'ID,Name\na,Ada\n'
  writeFileSync(path, original)
  writeFileSync(join(root, 'sources/people.test-rows.json'), '[{"id":"b","name":"Ben"}]')
  // The invented seed can break a live business rule without blocking an unrelated write.
  writeFileSync(join(root, 'sources/people.rules.mjs'), `export default [
    { field: 'name', problem: 'Ben is reserved', test: row => row.fields.name !== 'Ben' }
  ]`)
  writeFileSync(join(root, 'test-files/other.csv'), 'ID,Name\nc,Cam\n')
  writeFileSync(join(root, 'contract.json'), JSON.stringify({ identifier: 'id', delimiter: ',', fields: { id: { type: 'text', column: 'ID' }, name: { type: 'text', column: 'Name' } } }))
  writeFileSync(join(root, 'actions.mjs'), `export default {async check(_, {people}, ctx) {
    const rows = await people.read()
    return { plan: {people: [{op:'set',id:rows[0].id,fields:{name:'Checked'}}]}, result:{ids:rows.map(r=>r.id),day:ctx.today} }
  }}`)
  const bindings = { people: { entryId: 'people-entry', access: 'read-write' as const, path } }
  await checkItemExamples(schema, root, bindings)
  expect(readFileSync(path, 'utf8')).toBe(original)
  examples[0]!.then = [{ value: { ids: ['wrong'], day: '2026-01-13' } }]
  await expect(checkItemExamples(schema, root, bindings)).rejects.toMatchObject({ code: 'connector-untested', message: expect.stringContaining('Adds to the seeded copy') })
  expect(readFileSync(path, 'utf8')).toBe(original)
})

test('T-U-094 checks package-relative fixtures without following a link out of test-files', async () => {
  const { schema, bindings } = peopleSource()
  symlinkSync(join(root, 'people.csv'), join(root, 'test-files', 'outside.csv'))
  schema.actions = { read: { uses: ['people'], title: 'Read', description: 'Read people', access: 'read',
    returns: { type: 'records', of: 'people', meaning: 'The people' }, examples: [{
      meaning: 'Read from the fixture', input: {}, replace: { people: 'test-files/outside.csv' }, then: [{ result: [] }],
    }] } }
  await expect(checkItemExamples(schema, root, bindings)).rejects.toMatchObject({
    code: 'connector-untested', message: expect.stringContaining('must be inside the installed extension'),
  })
})

function peopleSource() {
  const schema = knownExtension(NOTES_MANIFEST).declaration
  schema.sources = { people: { kind: 'spreadsheet', formats: ['csv'], contract: 'contract.json',
    title: 'People', meaning: 'People', access: 'read-write' } }
  schema.actions = {}
  const path = join(root, 'people.csv')
  writeFileSync(path, 'ID,Name\na,Ada\nb,Bela\n')
  writeFileSync(join(root, 'contract.json'), JSON.stringify({ identifier: 'id', delimiter: ',',
    fields: { id: { type: 'text', column: 'ID' }, name: { type: 'text', column: 'Name' } } }))
  return { schema, path, bindings: { people: { path, access: 'read-write' as const, entryId: 'people' } } }
}

test('T-U-094 checks each row on a disposable copy even without action examples', async () => {
  const { schema, path, bindings } = peopleSource()
  const formats = await import('../sources/formats')
  const open = formats.openSpreadsheet
  let copy = ''
  const spy = vi.spyOn(formats, 'openSpreadsheet').mockImplementation((file, ...args) => {
    copy = file
    const engine = open(file, ...args)
    return { ...engine, read: async () => (await engine.read()).slice(0, 1) } as typeof engine
  })
  try {
    await expect(checkItemExamples(schema, root, bindings)).rejects.toMatchObject({
      code: 'connector-untested', message: expect.stringContaining('A row was missing'),
    })
    expect(copy).not.toBe(path)
    expect(existsSync(copy)).toBe(false)
    expect(readFileSync(path, 'utf8')).toBe('ID,Name\na,Ada\nb,Bela\n')
  } finally { spy.mockRestore() }
})

test('T-U-095 rejects an expected error that changed a single byte of the example file', async () => {
  const { schema, path, bindings } = peopleSource()
  schema.actions = { remove: { access: 'write', title: 'Remove', description: 'Remove a person',
    uses: ['people'], returns: { type: 'nothing', meaning: 'Removed' }, examples: [{ meaning: 'Unknown person', data: 'as-is', input: {}, expect: 'missing' }] } }
  const actions = await import('./workspaceAction')
  const spy = vi.spyOn(actions, 'workspaceAction').mockImplementation(async ({workspace}) => {
    writeFileSync(workspace.bindings.people!.path, 'ID,Name\na,Ada\nb,Bela!\n')
    throw Object.assign(new Error('missing'), { code: 'missing' })
  })
  try {
    await expect(checkItemExamples(schema, root, bindings)).rejects.toMatchObject({
      code: 'connector-untested', message: expect.stringContaining(sourceText({ key: 'sources:examples.failedActionChanged' })),
    })
    expect(readFileSync(path, 'utf8')).toBe('ID,Name\na,Ada\nb,Bela\n')
  } finally { spy.mockRestore() }
})

test('exercises a replacement folder on a fresh copy without mixing live notes into its fixtures', async () => {
  const schema = knownExtension(NOTES_MANIFEST).declaration
  schema.sources = { notes: { kind: 'markdown-folder', access: 'read-write', title: 'Journal', meaning: 'The notes', contract: 'contract.json' } }
  const fixture = join(root,'test-files/journal')
  const live = join(root,'my-journal')
  mkdirSync(fixture)
  mkdirSync(live)
  const original = '---\nid: live\ntitle: Original\n---\nMy note.\n'
  writeFileSync(join(live,'original.md'),original)
  writeFileSync(join(fixture,'sample.md'),'+++\nid = "test"\ntitle = "Test"\n+++\nIndependent.\n')
  writeFileSync(join(root,'contract.json'),JSON.stringify({identifier:'id',fields:{id:{key:'id',type:'text'},title:{key:'title',type:'text'}}}))
  writeFileSync(join(root,'actions.mjs'), 'export default {async list(_, {notes}) {return {result:await notes.read()}}}')
  schema.actions = {list:{title:'List notes',description:'List the journal entries',access:'read',uses:['notes'],
    returns:{type:'records',of:'notes',meaning:'All journal entries'},examples:[
      {meaning:'The replacement is independent',replace:{notes:'test-files/journal'},input:{},then:[{result:['test']}]},
      {meaning:'The next example sees the original',data:'as-is',input:{},then:[{result:['live']}]}
    ]}}
  await checkItemExamples(schema,root,{notes:{path:live,access:'read-write',entryId:'notes-entry'}})
  expect(readFileSync(join(live,'original.md'),'utf8')).toBe(original)
  expect(existsSync(join(live,'sample.md'))).toBe(false)
})

test('T-U-094 examples that start alike share the files with their test rows; none sees what another wrote', async () => {
  const { schema, bindings } = peopleSource()
  writeFileSync(join(root, 'sources/people.test-rows.json'), '[{"id":"t1","name":"Test"}]')
  writeFileSync(join(root, 'actions.mjs'), `export default { async add(input, {people}, ctx) {
    const rows = await people.read()
    return { plan: { people: [{ op: 'add', fields: { id: 'n' + rows.length, name: 'New' } }] }, result: { ids: rows.map(r => r.id), day: ctx.today } }
  } }`)
  const ids = JSON.parse(JSON.stringify(readFileSync(join(root, 'people.csv'), 'utf8').trim().split(/\r?\n/).slice(1).map(line => line.split(',')[0])))
  const one = (meaning: string, want: string[], more = {}) => ({ meaning, input: {}, then: [{ value: { ids: want } }], ...more })
  schema.actions = { add: { uses: ['people'], title: 'Add', description: 'Add one', access: 'write', returns: { type: 'record', of: 'people', meaning: 'It' }, examples: [
    one('First', [...ids, 't1']), one('Again, as the first', [...ids, 't1']), one('Without the test rows', ids, { data: 'as-is' }),
    one('Another day', [...ids, 't1'], { today: '2026-01-13' }), one('As the first, once more', [...ids, 't1']),
  ] } }
  const was = readFileSync(join(root, 'people.csv'))
  await checkItemExamples(schema, root, bindings)
  expect(readFileSync(join(root, 'people.csv'))).toStrictEqual(was)
})
