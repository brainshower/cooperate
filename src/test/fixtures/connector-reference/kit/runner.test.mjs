// CoOperate's action runner (kit/actions.mjs) and the own-records connector: all-or-nothing writes
// across sources, actions that change a source themselves, plan mistakes, record inputs, undo,
// and the records connector's own guarantees.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, cpSync, mkdtempSync, rmSync, readdirSync, existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { runAction } from './actions.mjs'
import { recordsConnector } from './records-connector.mjs'
import { sourcesFor } from './run-examples.mjs'

const ROOT = resolve(new URL('..', import.meta.url).pathname)
let passed = 0, failed = 0
async function test(name, fn) {
  const work = mkdtempSync(join(tmpdir(), 'runner-test-'))
  try { await fn(work); passed++; console.log(`  pass  ${name}`) }
  catch (e) { failed++; console.log(`  FAIL  ${name}\n        ${e.stack.split('\n').slice(0, 3).join('\n        ')}`) }
  finally { rmSync(work, { recursive: true, force: true }) }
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

await test('two files: when the second copy is refused, the first is never swapped in', async () => {
  const x = standIn('/x.xlsx'), y = standIn('/y.xlsx', { failPrepare: true })
  await refuses(runAction(twoSources, 'both', {}, { x: x.c, y: y.c }), 'contract')
  assert.equal(x.commits, 0); assert.equal(x.rows.a, '{"v":1}')
})
await test('two files: when the second swap fails, the first is put back', async () => {
  const x = standIn('/x.xlsx'), y = standIn('/y.xlsx', { failCommit: true })
  await assert.rejects(runAction(twoSources, 'both', {}, { x: x.c, y: y.c }), (e) => e.code === 'changed-since' && e.details.putBack.includes('x'))
  assert.equal(x.rows.a, '{"v":1}')
})
await test('one file shared by two sources: a failure in the second puts the first back', async () => {
  const x = standIn('/same.xlsx'), y = standIn('/same.xlsx', { failPrepare: true })
  await refuses(runAction(twoSources, 'both', {}, { x: x.c, y: y.c }), 'contract')
  assert.equal(x.rows.a, '{"v":1}')
})
await test('both succeed: both are written, and undo puts both back', async () => {
  const x = standIn('/x.xlsx'), y = standIn('/y.xlsx')
  const r = await runAction(twoSources, 'both', {}, { x: x.c, y: y.c })
  assert.deepEqual(r.changed, ['x:a', 'y:a']); assert.equal(x.rows.a, '{"v":2}')
  await r.undo(); assert.equal(x.rows.a, '{"v":1}'); assert.equal(y.rows.a, '{"v":1}')
})

// The habits extension: two record kinds in one folder, through the real connector.
const habitsDir = join(ROOT, 'extensions/habits')
const habits = { schema: JSON.parse(readFileSync(join(habitsDir, 'extension.json'), 'utf8')), code: (await import(join(habitsDir, 'actions.mjs'))).default }
const recordsText = (w) => Object.fromEntries(readdirSync(join(w, 'records')).map(f => [f, readFileSync(join(w, 'records', f), 'utf8')]))
await test('own records: removing a habit and its ticks, then undo, leaves every record file as it was', async (w) => {
  const s = await sourcesFor(habitsDir, habits.schema, w)
  await s.habit.write([{ op: 'add', kind: 'habit', id: 'habit_read', fields: { name: 'Read', daysPerWeek: 5 } }])
  await s.tick.write([{ op: 'add', kind: 'tick', id: 'tick_1', fields: { habit: 'habit_read', date: '2026-11-24' } }])
  const was = recordsText(w)
  const r = await runAction(habits, 'remove-habit', { habit: 'Read' }, s)
  assert.ok(r.changed.length >= 2); assert.ok(!existsSync(join(w, 'records', 'habit_read.md')))
  await r.undo(); assert.deepEqual(recordsText(w), was)
})
await test('undo is refused once someone else has changed the data since', async (w) => {
  const s = await sourcesFor(habitsDir, habits.schema, w)
  const r = await runAction(habits, 'add-habit', { name: 'Walk', 'days-per-week': 3 }, s)
  const f = readdirSync(join(w, 'records'))[0]; writeFileSync(join(w, 'records', f), readFileSync(join(w, 'records', f), 'utf8') + '\nedited')
  await refuses(r.undo(), 'changed-since')
})

// Actions that misbehave.
const one = (code, extra = {}) => ({ schema: { id: 't', actions: { go: { title: 'G', description: 'G', access: 'write', uses: ['habit'], returns: { type: 'nothing', meaning: '-' }, ...extra } } }, code: { go: code } })
await test('an action that changes a source itself, instead of planning it, is refused', async (w) => {
  const s = await sourcesFor(habitsDir, habits.schema, w)
  mkdirSync(join(w, 'records'), { recursive: true })
  const behind = one(async () => { writeFileSync(join(w, 'records', 'habit_x.md'), '---\nkind: habit\nid: habit_x\nname: Sneaky\ndaysPerWeek: 1\n---\n'); return { plan: {} } })
  await refuses(runAction(behind, 'go', {}, s), 'changed-outside')
})
await test('a read action that changes a source itself is refused too', async (w) => {
  const s = await sourcesFor(habitsDir, habits.schema, w)
  mkdirSync(join(w, 'records'), { recursive: true })
  const behind = one(async () => { writeFileSync(join(w, 'records', 'habit_y.md'), '---\nkind: habit\nid: habit_y\nname: Y\ndaysPerWeek: 1\n---\n'); return { result: [] } }, { access: 'read' })
  await refuses(runAction(behind, 'go', {}, s), 'changed-outside')
})
await test('plan mistakes are refused, never skipped', async (w) => {
  const s = await sourcesFor(habitsDir, habits.schema, w)
  await refuses(runAction(one(async () => ({ plan: { habit: { op: 'add' } } })), 'go', {}, s), 'invalid-plan')
  await refuses(runAction(one(async () => ({ plan: [] })), 'go', {}, s), 'invalid-plan')
  await refuses(runAction(one(async () => ({ plan: { habit: [{ op: 'update', id: 'x' }] } })), 'go', {}, s), 'invalid-plan')
  await refuses(runAction(one(async () => ({ plan: { tick: [{ op: 'add', fields: {} }] } })), 'go', {}, s), 'invalid-plan')
  await refuses(runAction(one(async () => ({ plan: { habit: { op: 'add' } } }), { access: 'read' }), 'go', {}, s), 'invalid-plan')
})
await test('a list of record inputs is checked, each one', async (w) => {
  cpSync(join(ROOT, 'samples/inventory/stock.xlsx'), join(w, 'stock.xlsx'))
  const invDir = join(ROOT, 'extensions/inventory'); const schema = JSON.parse(readFileSync(join(invDir, 'extension.json'), 'utf8'))
  const s = await sourcesFor(invDir, schema, w)
  const ext = { schema: { id: 't', actions: { many: { title: 'M', description: 'M', access: 'read', uses: ['stock'], returns: { type: 'nothing', meaning: '-' }, inputs: { skus: { type: 'list', of: 'record', in: 'stock', meaning: 'items' } } } } }, code: { many: async () => ({ result: [] }) } }
  await runAction(ext, 'many', { skus: ['PAP-A4', 'pen-blk'] }, s)
  await refuses(runAction(ext, 'many', { skus: ['PAP-A4', 'NOPE-9'] }, s), 'not-found')
})

// The records connector's own guarantees.
const kinds = { habit: { fields: { name: { type: 'text', required: true }, daysPerWeek: { type: 'number', min: 1, max: 7, whole: true } } }, tick: { fields: { habit: { type: 'text', required: true }, on: { type: 'date' } } } }
await test('records: an id can\'t name a file outside the records folder', async (w) => {
  const c = recordsConnector(w, kinds)
  // One level up from records/ is still this test's own temp folder, so even a sabotaged run
  // can't leave a file behind outside it.
  await refuses(c.write([{ op: 'add', kind: 'habit', id: '../escaped', fields: { name: 'X' } }]), 'invalid-plan')
  assert.ok(!existsSync(join(w, 'escaped.md')))
})
await test('records: an add with an id that\'s there already is a duplicate, not a replacement', async (w) => {
  const c = recordsConnector(w, kinds)
  await c.write([{ op: 'add', kind: 'habit', id: 'habit_a', fields: { name: 'A' } }])
  await refuses(c.write([{ op: 'add', kind: 'habit', id: 'habit_a', fields: { name: 'B' } }]), 'duplicate')
  assert.equal(c.read()[0].fields.name, 'A')
})
await test('records: a step can\'t change a record of another kind', async (w) => {
  const c = recordsConnector(w, kinds)
  await c.write([{ op: 'add', kind: 'habit', id: 'habit_a', fields: { name: 'A' } }])
  await refuses(c.write([{ op: 'remove', kind: 'tick', id: 'habit_a' }]), 'invalid-plan')
})
await test('records: a file with CRLF line endings reads, and one unreadable file is a problem, not a crash', async (w) => {
  const c = recordsConnector(w, kinds)
  await c.write([{ op: 'add', kind: 'habit', id: 'habit_a', fields: { name: 'A' } }])
  writeFileSync(join(w, 'records', 'habit_b.md'), '---\r\nkind: habit\r\nid: habit_b\r\nname: B\r\n---\r\n')
  writeFileSync(join(w, 'records', 'broken.md'), 'not front matter at all')
  assert.deepEqual(c.read().map(r => r.id).sort(), ['habit_a', 'habit_b'])
  assert.ok(c.check().some(p => p.id === 'broken.md' && /not a record file/.test(p.problem)))
})
await test('records: a date that doesn\'t exist is a problem', async (w) => {
  const c = recordsConnector(w, kinds)
  await refuses(c.write([{ op: 'add', kind: 'tick', id: 'tick_a', fields: { habit: 'h', on: '2026-02-30' } }]), 'contract')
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
await test('a write that differs from what was checked is put back, not left in the file', async () => {
  const x = landsWrong('/x.xlsx', 'differs')
  await assert.rejects(runAction(oneSource, 'go', {}, { x: x.c }), (e) => e.code === 'check-failed' && e.details?.putBack?.includes('x'))
  assert.deepEqual(x.rows, { a: '{"v":1}', b: '{"v":1}' })
})
await test('a write that breaks the contract after the swap is put back, not left in the file', async () => {
  const x = landsWrong('/x.xlsx', 'contract')
  await assert.rejects(runAction(oneSource, 'go', {}, { x: x.c }), (e) => e.code === 'contract' && e.details?.putBack?.includes('x'))
  assert.deepEqual(x.rows, { a: '{"v":1}', b: '{"v":1}' })
})
await test('when an earlier swap fails, the copies prepared for later sources are thrown away', async () => {
  const three = { schema: { id: 't', actions: { all: { title: 'A', description: 'A', access: 'write', uses: ['x', 'y', 'z'], returns: { type: 'nothing', meaning: '-' } } } },
    code: { all: async () => ({ plan: { x: [{ op: 'set', id: 'a', fields: { v: 2 } }], y: [{ op: 'set', id: 'a', fields: { v: 2 } }], z: [{ op: 'set', id: 'a', fields: { v: 2 } }] } }) } }
  const x = landsWrong('/x.xlsx'), y = standIn('/y.xlsx', { failCommit: true }), z = landsWrong('/z.xlsx')
  await refuses(runAction(three, 'all', {}, { x: x.c, y: y.c, z: z.c }), 'changed-since')
  assert.equal(z.discarded, 1); assert.equal(x.rows.a, '{"v":1}')
})
await test('the swap throws its copy away whenever it refuses: open elsewhere, read-only, changed since', async (w) => {
  const { swapper, fingerprintOf } = await import('./file-safety.mjs')
  const { chmodSync } = await import('node:fs')
  const f = join(w, 'list.csv'); writeFileSync(f, 'a\n1\n')
  const copy = (n) => { const t = join(w, `.list.csv.${n}.tmp`); writeFileSync(t, 'a\n2\n'); return t }
  const fp = fingerprintOf(readFileSync(f))
  writeFileSync(join(w, '~$list.csv'), '')
  assert.throws(() => swapper(f, copy(1), fp).commit(), (e) => e.code === 'open-elsewhere')
  rmSync(join(w, '~$list.csv')); chmodSync(f, 0o444)
  assert.throws(() => swapper(f, copy(2), fp).commit(), (e) => e.code === 'read-only-file')
  chmodSync(f, 0o644)
  assert.throws(() => swapper(f, copy(3), 'not-what-was-read').commit(), (e) => e.code === 'changed-since')
  assert.deepEqual(readdirSync(w), ['list.csv'])
})

// Inputs: a list's items keep their own rules.
const listIn = (decl) => ({ schema: { id: 't', actions: { go: { title: 'G', description: 'G', access: 'read', uses: [], returns: { type: 'nothing', meaning: '-' }, inputs: { xs: { meaning: 'xs', type: 'list', ...decl } } } } }, code: { go: async () => ({ result: [] }) } })
await test('a list input\'s items keep their rules: min, whole, required, allowed', async () => {
  await refuses(runAction(listIn({ of: 'number', min: 0 }), 'go', { xs: [1, -5] }, {}), 'invalid-input')
  await refuses(runAction(listIn({ of: 'number', whole: true }), 'go', { xs: [1.5] }, {}), 'invalid-input')
  await refuses(runAction(listIn({ of: 'text', required: true }), 'go', { xs: [''] }, {}), 'invalid-input')
  await refuses(runAction(listIn({ of: 'choice', allowed: ['a', 'b'] }), 'go', { xs: ['a', 'c'] }, {}), 'invalid-input')
  await runAction(listIn({ of: 'choice', allowed: ['a', 'b'] }), 'go', { xs: ['a', 'b'] }, {})
})
await test('a choice with no list of values is a clear error, not a crash', async () => {
  await refuses(runAction(listIn({ of: 'choice' }), 'go', { xs: ['a'] }, {}), 'invalid-input')
})
await test('an action with no uses that plans a write is refused clearly', async (w) => {
  const s = await sourcesFor(habitsDir, habits.schema, w)
  const noUses = { schema: { id: 't', actions: { go: { title: 'G', description: 'G', access: 'write', returns: { type: 'nothing', meaning: '-' } } } }, code: { go: async () => ({ plan: { habit: [{ op: 'add', fields: { name: 'X', daysPerWeek: 1 } }] } }) } }
  await refuses(runAction(noUses, 'go', {}, s), 'invalid-plan')
})

// Own records on a disk that ignores case, as macOS and Windows do.
await test('records: an add whose id differs only in case is a duplicate, and the record is kept', async (w) => {
  const c = recordsConnector(w, kinds)
  await c.write([{ op: 'add', kind: 'habit', id: 'habit_x', fields: { name: 'Precious' } }])
  await refuses(c.write([{ op: 'add', kind: 'habit', id: 'HABIT_X', fields: { name: 'New' } }]), 'duplicate')
  assert.deepEqual(c.read().map(r => r.fields.name), ['Precious'])
})
await test('records: an add never replaces a file that appeared after the plan was made', async (w) => {
  const c = recordsConnector(w, kinds)
  const p = await c.prepare([{ op: 'add', kind: 'habit', id: 'habit_new', fields: { name: 'Mine' } }])
  mkdirSync(join(w, 'records'), { recursive: true })
  writeFileSync(join(w, 'records', 'habit_new.md'), '---\nkind: habit\nid: habit_new\nname: Theirs\n---\n')
  assert.throws(() => p.commit(), (e) => e.code === 'changed-since')
  assert.match(readFileSync(join(w, 'records', 'habit_new.md'), 'utf8'), /Theirs/)
})
await test('records: a record added or edited between prepare and commit is never lost', async (w) => {
  const c = recordsConnector(w, kinds)
  await c.write([{ op: 'add', kind: 'habit', id: 'habit_a', fields: { name: 'First' } }])
  const p = await c.prepare([{ op: 'set', id: 'habit_a', fields: { daysPerWeek: 3 } }])
  writeFileSync(join(w, 'records', 'habit_b.md'), '---\nkind: habit\nid: habit_b\nname: Added meanwhile\n---\n')
  assert.throws(() => p.commit(), (e) => e.code === 'changed-since')
  assert.deepEqual(c.read().map(r => r.id).sort(), ['habit_a', 'habit_b'])
  assert.equal(c.read().find(r => r.id === 'habit_a').fields.daysPerWeek, undefined)
})

// Two sources on one real workbook: the second step fails after the first was swapped in, and the
// workbook comes back byte for byte.
await test('one workbook, two sheets: when the second step fails, the workbook is back byte for byte', async (w) => {
  const XP = (await import('xlsx-populate')).default
  const { spreadsheetConnector } = await import('./xlsx/spreadsheet-connector.mjs')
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

console.log(failed ? `\n${failed} failing, ${passed} passing` : `\nall ${passed} passing`)
process.exitCode = failed ? 1 : 0
