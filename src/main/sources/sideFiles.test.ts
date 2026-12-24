import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { NOTES_MANIFEST, declarationOf } from '../../shared/__fixtures__/declarations'
import { PROJECT_DIR } from '../../shared/brandFolders'
import { workspaceAction } from '../actions/workspaceAction'
import { initializeSideFile } from './sideFiles'

const original = 'ID,Name\r\nAda,First\r\n'
const schema = declarationOf(NOTES_MANIFEST)
schema.sources = { people: { kind: 'spreadsheet', title: 'Contacts', meaning: 'People', access: 'read-write', formats: ['csv'], contract: 'contract.json' } }
schema.actions = { save: { access: 'write', title: 'Save', description: 'Save the annotation', uses: ['people'], returns: { type: 'nothing', meaning: 'Saved' } } }
let root: string, workspace: string, file: string, code: string, side: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'item-side-'))
  code = join(root, 'code')
  workspace = join(root, 'workspace')
  mkdirSync(workspace)
  mkdirSync(join(code, 'sources'), { recursive: true })
  mkdirSync(join(root, 'outside'))
  file = join(root, 'outside', 'people.csv')
  writeFileSync(file, original)
  writeFileSync(join(code, 'contract.json'), JSON.stringify({ format: 'csv', identifier: 'id', fields: {
    id: { column: 'ID', type: 'text' }, name: { column: 'Name', type: 'text' },
  } }))
  writeFileSync(join(code, 'sources', 'people.side-fields.json'), JSON.stringify({
    identifier: 'id', fields: { annotation: { type: 'text', meaning: 'Item-owned contact notes' } },
  }))
  side = join(workspace, PROJECT_DIR, 'extensions', schema.id, 'item1', 'side', 'people.json')
  initializeSideFile(workspace, 'item1', schema, code, 'people')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function call(name = 'save', dryRun = false, input = {}) {
  return workspaceAction({ schema, name, input, dryRun, describe: false, readOnly: false, codeFolder: code,
    workspace: { workspaceRoot: workspace, itemId: 'item1', itemFolder: join(workspace, 'items', 'item1'), by: { kind: 'user', through: 'notes' },
      bindings: { people: { entryId: 'people1', path: file, tested: true, access: 'read-write' } } } })
}
function plan(steps: unknown[]) {
  writeFileSync(join(code, 'actions.mjs'), 'export default {save:()=>({plan:{people:' + JSON.stringify(steps) + '}})}')
}
test('T-U-032 joins by identifier, keeps item fields private, and reports a logical preview, update and undo', async () => {
  const step = { op: 'set', id: 'ada', fields: { annotation: 'Follow up' } }
  plan([step])
  const before = readFileSync(side)
  await expect(call('save', true)).resolves.toMatchObject({ plan: { people: [step] } })
  expect(readFileSync(side)).toStrictEqual(before)
  const saved = await call()
  expect(saved.changed).toStrictEqual(['people:ada'])
  expect(JSON.parse(readFileSync(side, 'utf8')).rows).toStrictEqual([{ id: 'ada', fields: step.fields }])
  expect(readFileSync(file, 'utf8')).toBe(original)
  expect(readdirSync(join(root, 'outside'))).toStrictEqual(['people.csv'])
  expect((await call('refresh')).result).toMatchObject({ people: { rows: [{ id: 'Ada', fields: { name: 'First', annotation: 'Follow up' } }] } })
  await call('undo', false, { change: saved.change })
  expect(readFileSync(side)).toStrictEqual(before)
  expect(readFileSync(file, 'utf8')).toBe(original)
})

test('T-U-033 refuses implicit shape changes and reports orphaned side fields without deleting them', async () => {
  plan([{ op: 'set', id: 'Ada', fields: { annotation: 'Retain me' } }])
  await call()
  const kept = readFileSync(side)
  for (const step of [{ op: 'set', id: 'Ada', fields: { newColumn: 'x' } }, { op: 'rename-column' }, { op: 'remove-column' }]) {
    plan([step])
    await expect(call()).rejects.toThrow()
    expect(readFileSync(file, 'utf8')).toBe(original)
  }
  writeFileSync(file, original.replace('Ada,First','Other,New'))
  expect((await call('refresh')).result).toMatchObject({ people: {
    rows: [{ id: 'Other', fields: { name: 'New' } }],
    problems: [{ id: 'Ada', problem: expect.stringContaining('missing'), fields: { annotation: 'Retain me' } }],
  } })
  expect(readFileSync(side)).toStrictEqual(kept)
  rmSync(side)
  symlinkSync(file, side)
  await expect(call('refresh')).rejects.toMatchObject({ code: 'contract' })
  expect(readFileSync(file,'utf8')).toBe(original.replace('Ada,First','Other,New'))
})

test('commits mixed source and item-owned fields atomically and restores both from Undo', async () => {
  const before = readFileSync(side)
  plan([{ op: 'set', id: 'Ada', fields: { name: 'Second', annotation: 'Private' } }])
  const reply = await call()
  expect(reply.changed).toStrictEqual(['people:Ada'])
  expect(readFileSync(file,'utf8')).toBe(original.replace('First','Second'))
  expect(readFileSync(side,'utf8')).toContain('Private')
  await call('undo', false, { change: reply.change })
  expect(readFileSync(file,'utf8')).toBe(original)
  expect(readFileSync(side)).toStrictEqual(before)
})

test('joins a newly added row within one plan and withholds private fields when an outside edit makes its identifier ambiguous', async () => {
  plan([
    { op: 'add', fields: {id:'Robin', name:'Robin Smith'} },
    { op: 'set', id:'Robin', fields: {annotation:'Private note'} },
  ])
  await call()
  expect((await call('refresh')).result).toMatchObject({ people:{ rows:[{id:'Ada'}, {id:'Robin',fields:{annotation:'Private note'}}] } })
  const kept = readFileSync(side)
  writeFileSync(file,readFileSync(file,'utf8')+'robin,Another person\r\n')
  const result = (await call('refresh')).result as {people:{rows:Array<{fields:Record<string, unknown>}>}}
  expect(result.people.rows.every(row=>!Object.hasOwn(row.fields,'annotation'))).toBe(true)
  plan([{op:'set',id:'Robin',fields:{annotation:'Do not assign'}}])
  await expect(call()).rejects.toMatchObject({code:'not-found'})
  expect(readFileSync(side)).toStrictEqual(kept)
})

test('T-U-030 a choice kept beside the file is taken in any case and kept, and read, in its allowed spelling', async () => {
  writeFileSync(join(code, 'sources', 'people.side-fields.json'), JSON.stringify({ identifier: 'id', fields: { stage: { type: 'choice', allowed: ['New', 'Won'], meaning: 'Where it is' } } }))
  plan([{ op: 'set', id: 'Ada', fields: { stage: ' won' } }])
  await call()
  expect(JSON.parse(readFileSync(side, 'utf8')).rows).toStrictEqual([{ id: 'Ada', fields: { stage: 'Won' } }])
  writeFileSync(side, readFileSync(side, 'utf8').replace('Won', 'NEW'))
  expect((await call('refresh')).result).toMatchObject({ people: { rows: [{ id: 'Ada', fields: { stage: 'New' } }] } })
  plan([{ op: 'set', id: 'Ada', fields: { stage: 'Lost' } }])
  const kept = readFileSync(side)
  await expect(call()).rejects.toThrow()
  expect(readFileSync(side)).toStrictEqual(kept)
})
