import assert from 'node:assert/strict'
import {Buffer} from 'node:buffer'
import { readFileSync, writeFileSync, mkdtempSync, rmSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { it } from 'vitest'
import { runAction } from './runner'
import { sourceText } from '../sources/fileSafety'
import { fileDiff } from '../../test/fileDiff'

function test(name, fn) {
  it(name, async () => {
    const work = mkdtempSync(join(tmpdir(), 'runner-test-'))
    try { await fn(work) } finally { rmSync(work, {recursive:true, force:true}) }
  })
}
const refuses = async (p, code) => assert.rejects(p, (e) => { assert.equal(e.code, code, `expected ${code}, got ${e.code}: ${e.message}`); return true })

// A stand-in engine with prepare and commit, over an in-memory "file".
function standIn(target, { failPrepare, failCommit } = {}) {
  const st = { rows: { a: '{"v":1}' }, commits: 0 }
  st.c = {
    spec: () => ({ kind: 'spreadsheet', target }), read: () => [], check: () => [], snapshot: () => ({ ...st.rows }),
    async prepare(steps, { verify }) {
      if (failPrepare) throw Object.assign(new Error('refused'), { code: 'contract' })
      const after = { ...st.rows, a: '{"v":2}' }; await verify(after, ['a'])
      return { changed: ['a'], discard() {}, commit() {
        if (failCommit) throw Object.assign(new Error('changed by someone'), { code: 'changed-since' })
        const old = st.rows; st.rows = after; st.commits++
        return { changed: ['a'], restore() { st.rows = old } }
      } }
    },
  }
  return st
}
const twoSources = { schema: { id: 't', actions: { both: { title: 'B', description: 'B', access: 'write', uses: ['x', 'y'], returns: { type: 'nothing', meaning: '-' } } } },
  code: { both: async () => ({ plan: { x: [{ op: 'set', id: 'a', fields: { v: 2 } }], y: [{ op: 'set', id: 'a', fields: { v: 2 } }] } }) } }

test('T-U-073 two files: when the second copy is refused, the first is never swapped in', async () => {
  const x = standIn('/x.xlsx'), y = standIn('/y.xlsx', { failPrepare: true })
  await refuses(runAction(twoSources, 'both', {}, { x: x.c, y: y.c }), 'contract')
  assert.equal(x.commits, 0); assert.equal(x.rows.a, '{"v":1}')
})
test('two files: when the second swap fails, the first is put back', async () => {
  const x = standIn('/x.xlsx'), y = standIn('/y.xlsx', { failCommit: true })
  await assert.rejects(runAction(twoSources, 'both', {}, { x: x.c, y: y.c }), (e) => e.code === 'changed-since' && e.details.putBack.includes('x')
    && e.message === 'changed by someone ' + sourceText({ key: 'sources:actions.putBack' }))
  assert.equal(x.rows.a, '{"v":1}')
})
test('T-U-073 one file shared by two sources: a failure in the second puts the first back', async () => {
  const x = standIn('/same.xlsx'), y = standIn('/same.xlsx', { failPrepare: true })
  await refuses(runAction(twoSources, 'both', {}, { x: x.c, y: y.c }), 'contract')
  assert.equal(x.rows.a, '{"v":1}')
})
test('both succeed: both are written, and undo puts both back', async () => {
  const x = standIn('/x.xlsx'), y = standIn('/y.xlsx')
  const r = await runAction(twoSources, 'both', {}, { x: x.c, y: y.c })
  assert.deepEqual(r.changed, ['x:a', 'y:a']); assert.equal(x.rows.a, '{"v":2}')
  await r.undo(); assert.equal(x.rows.a, '{"v":1}'); assert.equal(y.rows.a, '{"v":1}')
})
// The same runs on real files, through the real CSV and records-file engines: what each file holds
// afterwards is compared with hand-written text, not with what the engines read back.
const csvContract = { format: 'csv', delimiter: ',', headerRow: 1, identifier: 'id', fields: { id: { column: 'ID', type: 'text' }, qty: { column: 'Qty', type: 'number' } } }
const jsonContract = { format: 'json', records: 'items', identifier: 'id', fields: { id: { path: 'id', type: 'text' }, qty: { path: 'qty', type: 'number' } } }
const stockCsv = 'ID,Qty\r\nA1,2\r\nB2,5\r\n', stockJson = '{\n  "items": [\n    { "id": "A1", "qty": 2 },\n    { "id": "B2", "qty": 5 }\n  ]\n}\n'
async function realSources(w) {
  const { csvConnector } = await import('../sources/engines/csv/csvConnector')
  const { jsonConnector } = await import('../sources/engines/recordsFile/recordsFile')
  const csv = join(w, 'stock.csv'), json = join(w, 'stock.json')
  writeFileSync(csv, stockCsv); writeFileSync(json, stockJson)
  return { csv, json, x: csvConnector(csv, csvContract), y: jsonConnector(json, jsonContract) }
}
const setBoth = (y) => ({ schema: twoSources.schema, code: { both: async () => ({ plan: { x: [{ op: 'set', id: 'A1', fields: { qty: 3 } }], y } }) } })
test('T-U-073 real files: both are written with exactly their change, and undo puts both back byte for byte', async (w) => {
  const s = await realSources(w)
  const r = await runAction(setBoth([{ op: 'set', id: 'B2', fields: { qty: 6 } }]), 'both', {}, { x: s.x, y: s.y })
  assert.deepEqual(r.changed, ['x:A1', 'y:B2'])
  assert.deepEqual(fileDiff(stockCsv, readFileSync(s.csv)), [{ line: 2, removed: ['A1,2\r\n'], added: ['A1,3\r\n'] }])
  assert.deepEqual(fileDiff(stockJson, readFileSync(s.json)), [{ line: 4, removed: ['    { "id": "B2", "qty": 5 }\n'], added: ['    { "id": "B2", "qty": 6 }\n'] }])
  await r.undo()
  assert.equal(readFileSync(s.csv, 'latin1'), stockCsv); assert.equal(readFileSync(s.json, 'latin1'), stockJson)
  assert.deepEqual(readdirSync(w).sort(), ['stock.csv', 'stock.json'])
})
test('T-U-073 real files: when the second file\'s plan is refused, the first file is never changed and no copy is left', async (w) => {
  const s = await realSources(w)
  await refuses(runAction(setBoth([{ op: 'set', id: 'Z9', fields: { qty: 6 } }]), 'both', {}, { x: s.x, y: s.y }), 'not-found')
  assert.equal(readFileSync(s.csv, 'latin1'), stockCsv); assert.equal(readFileSync(s.json, 'latin1'), stockJson)
  assert.deepEqual(readdirSync(w).sort(), ['stock.csv', 'stock.json'])
})
// After the swap, CoOperate checks what landed. When that check fails, the source it just swapped
// in is put back too, not only the ones before it.
function landsWrong(target, how) {
  const st = { rows: { a: '{"v":1}', b: '{"v":1}' }, discarded: 0 }
  st.c = {
    spec: () => ({ kind: 'spreadsheet', target }), read: () => [], snapshot: () => ({ ...st.rows }),
    check: () => (how === 'contract' && st.rows.a === '{"v":2}' ? [{ id: 'a', problem: 'broken after the swap' }] : []),
    async prepare(steps, { verify }) {
      const after = { ...st.rows, a: '{"v":2}' }; await verify(after, ['a'])
      return { changed: ['a'], discard() { st.discarded++ }, commit() {
        const old = st.rows; st.rows = how === 'differs' ? { ...after, b: '{"v":999}' } : after
        return { changed: ['a'], restore() { st.rows = old } }
      } }
    },
  }
  return st
}
const oneSource = { schema: { id: 't', actions: { go: { title: 'G', description: 'G', access: 'write', uses: ['x'], returns: { type: 'nothing', meaning: '-' } } } },
  code: { go: async () => ({ plan: { x: [{ op: 'set', id: 'a', fields: { v: 2 } }] } }) } }
test('T-U-065 a write that differs from what was checked is put back, not left in the file', async () => {
  const x = landsWrong('/x.xlsx', 'differs')
  await assert.rejects(runAction(oneSource, 'go', {}, { x: x.c }), (e) => e.code === 'check-failed' && e.details?.putBack?.includes('x'))
  assert.deepEqual(x.rows, { a: '{"v":1}', b: '{"v":1}' })
})
test('a write that breaks the contract after the swap is put back, not left in the file', async () => {
  const x = landsWrong('/x.xlsx', 'contract')
  await assert.rejects(runAction(oneSource, 'go', {}, { x: x.c }), (e) => e.code === 'contract' && e.details?.putBack?.includes('x'))
  assert.deepEqual(x.rows, { a: '{"v":1}', b: '{"v":1}' })
})
test('T-U-073 when an earlier swap fails, the copies prepared for later sources are thrown away', async () => {
  const three = { schema: { id: 't', actions: { all: { title: 'A', description: 'A', access: 'write', uses: ['x', 'y', 'z'], returns: { type: 'nothing', meaning: '-' } } } },
    code: { all: async () => ({ plan: { x: [{ op: 'set', id: 'a', fields: { v: 2 } }], y: [{ op: 'set', id: 'a', fields: { v: 2 } }], z: [{ op: 'set', id: 'a', fields: { v: 2 } }] } }) } }
  const x = landsWrong('/x.xlsx'), y = standIn('/y.xlsx', { failCommit: true }), z = landsWrong('/z.xlsx')
  await refuses(runAction(three, 'all', {}, { x: x.c, y: y.c, z: z.c }), 'changed-since')
  assert.equal(z.discarded, 1); assert.equal(x.rows.a, '{"v":1}')
})
test('a failed write waits for each copy to be thrown away, and one that cannot be does not stop the others', async () => {
  const three = { schema: { id: 't', actions: { all: { title: 'A', description: 'A', access: 'write', uses: ['x', 'y', 'z'], returns: { type: 'nothing', meaning: '-' } } } },
    code: { all: async () => ({ plan: { x: [{ op: 'set', id: 'a', fields: { v: 2 } }], y: [{ op: 'set', id: 'a', fields: { v: 2 } }], z: [{ op: 'set', id: 'a', fields: { v: 2 } }] } }) } }
  const withDiscard = (target, discard) => {
    const st = landsWrong(target)
    const prepare = st.c.prepare
    st.c.prepare = async (...args) => ({ ...await prepare(...args), discard })
    return st
  }
  const x = standIn('/x.xlsx', { failCommit: true })
  let tried = 0, removed = false
  const y = withDiscard('/y.xlsx', async () => { tried++; await delay(5); throw new Error('copy is locked') })
  const z = withDiscard('/z.xlsx', async () => { await delay(20); removed = true })
  await refuses(runAction(three, 'all', {}, { x: x.c, y: y.c, z: z.c }), 'changed-since')
  assert.equal(tried, 1)
  assert.equal(removed, true)
  assert.deepEqual([x.rows.a, y.rows.a, z.rows.a], ['{"v":1}', '{"v":1}', '{"v":1}'])
})
test('the swap throws its copy away whenever it refuses: open elsewhere, read-only, changed since', async (w) => {
  const { fingerprintOf } = await import('../sources/fileSafety')
  const { swapper } = await import('../sources/safeWrite')
  const { chmodSync } = await import('node:fs')
  const f = join(w, 'list.csv'); writeFileSync(f, 'a\n1\n')
  const copy = (n) => { const t = join(w, `.list.csv.${n}.tmp`); writeFileSync(t, 'a\n2\n'); return t }
  const fp = fingerprintOf(readFileSync(f))
  writeFileSync(join(w, '~$list.csv'), '')
  assert.throws(() => swapper(f, copy(1), fp, Buffer.from('a\n2\n')).commit(), (e) => e.code === 'open-elsewhere')
  rmSync(join(w, '~$list.csv')); chmodSync(f, 0o444)
  assert.throws(() => swapper(f, copy(2), fp, Buffer.from('a\n2\n')).commit(), (e) => e.code === 'read-only-file')
  chmodSync(f, 0o644)
  assert.throws(() => swapper(f, copy(3), 'not-what-was-read', Buffer.from('a\n2\n')).commit(), (e) => e.code === 'changed-since')
  assert.deepEqual(readdirSync(w), ['list.csv'])
})

// Inputs: a list's items keep their own rules.
const listIn = (decl) => ({ schema: { id: 't', actions: { go: { title: 'G', description: 'G', access: 'read', uses: [], returns: { type: 'nothing', meaning: '-' }, inputs: { xs: { meaning: 'xs', type: 'list', ...decl } } } } }, code: { go: async () => ({ result: [] }) } })
test('a list input\'s items keep their rules: min, whole, required, allowed', async () => {
  await refuses(runAction(listIn({ of: 'number', min: 0 }), 'go', { xs: [1, -5] }, {}), 'invalid-input')
  await refuses(runAction(listIn({ of: 'number', whole: true }), 'go', { xs: [1.5] }, {}), 'invalid-input')
  await refuses(runAction(listIn({ of: 'text', required: true }), 'go', { xs: [''] }, {}), 'invalid-input')
  await refuses(runAction(listIn({ of: 'choice', allowed: ['a', 'b'] }), 'go', { xs: ['a', 'c'] }, {}), 'invalid-input')
  await runAction(listIn({ of: 'choice', allowed: ['a', 'b'] }), 'go', { xs: ['a', 'b'] }, {})
})
test('a choice with no list of values is a clear error, not a crash', async () => {
  await refuses(runAction(listIn({ of: 'choice' }), 'go', { xs: ['a'] }, {}), 'invalid-input')
})
// workbook comes back byte for byte.
test('one workbook, two sheets: when the second step fails, the workbook is back byte for byte', async (w) => {
  const XP = (await import('xlsx-populate')).default
  const { spreadsheetConnector } = await import('../sources/engines/spreadsheet/spreadsheetConnector')
  const { createHash } = await import('node:crypto')
  const p = join(w, 'book.xlsx')
  const wb = await XP.fromBlankAsync()
  wb.sheet(0).name('People').cell('A1').value([['Id', 'Name'], ['p1', 'Ann']])
  wb.addSheet('Tasks').cell('A1').value([['Task', 'Who'], ['t1', 'p1']])
  await wb.toFileAsync(p)
  const fp = () => createHash('sha256').update(readFileSync(p)).digest('hex')
  const people = spreadsheetConnector(p, { sheet: 'People', identifier: 'id', fields: { id: { column: 'Id', type: 'text' }, name: { column: 'Name', type: 'text' } } })
  const tasks = spreadsheetConnector(p, { sheet: 'Tasks', identifier: 'task', fields: { task: { column: 'Task', type: 'text' }, who: { column: 'Who', type: 'text' } } })
  const ext = { schema: { id: 't', actions: { go: { title: 'G', description: 'G', access: 'write', uses: ['people', 'tasks'], returns: { type: 'nothing', meaning: '-' } } } },
    code: { go: async (i, s) => { await s.people.read(); await s.tasks.read(); return { plan: { people: [{ op: 'add', fields: { id: 'p2', name: 'Bea' } }], tasks: [{ op: 'add', fields: { task: 't1', who: 'p2' } }] } } } } }
  const was = fp()
  await assert.rejects(runAction(ext, 'go', {}, { people, tasks }), (e) => e.code === 'duplicate' && e.details?.putBack?.includes('people'))
  assert.equal(fp(), was)
  assert.deepEqual(readdirSync(w), ['book.xlsx'])
})

test('T-U-091 an action can only change its declared sources through a valid write plan', async () => {
  for (const access of ['read', 'write']) {
    const x = standIn('/x')
    const action = {...oneSource, schema:{id:'x',actions:{go:{access,uses:['x']}}}, code:{go:() => {x.rows.a = 'changed';return {}}}}
    await refuses(runAction(action,'go',{}, {x:x.c}),'changed-outside')
  }
  const x = standIn('/x')
  const runPlan = (plan, access = 'write') => runAction({
    schema:{id:'x',actions:{go:{access,uses:['x']}}},code:{go:()=>({plan})}
  },'go',{}, {x:x.c})
  for (const plan of [[],{x:{op:'add'}},{x:[{op:'update'}]},{other:[{op:'add'}]}]) await refuses(runPlan(plan),'invalid-plan')
  await refuses(runPlan({x:[{op:'add'}]}, 'read'),'read-only')
  assert.equal(x.commits,0)
})

test('T-U-091 declared engine errors keep the original reason and validate each record in list inputs', async () => {
  const x = standIn('/x',{failPrepare:true})
  const schema = {id:'x',actions:{go:{access:'write',uses:['x'],errors:{contract:'Declared wording.'},inputs:{ids:{type:'list',of:'record',in:'x'}}}}}
  x.c.read = () => [{id:'A'}]
  const ext = {schema,code:oneSource.code}
  await refuses(runAction(ext,'go',{ids:['A','missing']},{x:x.c}),'not-found')
  await assert.rejects(runAction(ext,'go',{ids:['a']},{x:x.c}), e=>e.message==='Declared wording.' && e.details.engine==='refused')
})

test('T-U-074 a failed restore names exactly the affected source and still restores the others', async () => {
  const x=standIn('/one'), y=standIn('/two'), z=standIn('/three',{failCommit:true})
  const prepare=y.c.prepare.bind(y.c)
  y.c.prepare=async (...args)=>{
    const copy=await prepare(...args)
    return {...copy,commit(){const landed=copy.commit(); return {...landed,restore(){throw Error('storage is full')}}}}
  }
  const sourceNames=['x','y','z']
  const steps=Object.fromEntries(sourceNames.map(name=>[name,[{op:'set',id:'a',fields:{v:2}}]]))
  const ext={schema:{id:'book',actions:{all:{access:'write',uses:sourceNames}}},code:{all:()=>({plan:steps})}}
  await assert.rejects(runAction(ext,'all',{}, {x:x.c,y:y.c,z:z.c}), error=>{
    assert.equal(error.code,'changed-since')
    assert.deepEqual(error.details,{putBack:['x'],notPutBack:['y']})
    assert.ok(error.message.endsWith(' ' + sourceText({ key: 'sources:actions.couldNotRestore', params: { sources: 'y' } })))
    return true
  })
  assert.equal(x.rows.a,'{"v":1}')
  assert.equal(y.rows.a,'{"v":2}')
  assert.equal(z.rows.a,'{"v":1}')
})
