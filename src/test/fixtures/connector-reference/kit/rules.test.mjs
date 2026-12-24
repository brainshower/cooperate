// The rule hook (kit/rules.mjs), on the projects board: rules show as problems, refuse a write
// that would break them before the swap, and judge an action's whole plan across sources.
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { sourcesFor } from './run-examples.mjs'

const ROOT = resolve(new URL('..', import.meta.url).pathname)
const dir = join(ROOT, 'extensions/projects')
const schema = JSON.parse(readFileSync(join(dir, 'extension.json'), 'utf8'))
let passed = 0, failed = 0
async function test(name, fn) {
  const work = mkdtempSync(join(tmpdir(), 'rules-test-'))
  try { await fn(await sourcesFor(dir, schema, work), join(work, 'projects.xlsx')); passed++; console.log(`  pass  ${name}`) }
  catch (e) { failed++; console.log(`  FAIL  ${name}\n        ${e.message}`) }
  finally { rmSync(work, { recursive: true, force: true }) }
}
const fp = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')

await test('the sample shows no rule problems', async (s) => {
  assert.deepEqual((await s.milestones.check()).filter(p => p.field === 'project'), [])
})
await test('a write that breaks a rule is refused before the swap, and the file is untouched', async (s, f) => {
  await s.milestones.read(); const was = fp(f)
  await assert.rejects(s.milestones.write([{ op: 'add', fields: { project: 'P-999', milestone: 'Ghost', due: '2026-12-01', done: 'No' } }]),
    (e) => e.code === 'contract' && e.details.some(p => p.id === 'Ghost' && p.problem === 'not a project on the board'))
  assert.equal(fp(f), was)
})
await test('a write to another source that would break a rule is refused too', async (s, f) => {
  await s.projects.read(); const was = fp(f)
  await assert.rejects(s.projects.write([{ op: 'remove', id: 'P-104' }]), (e) => e.code === 'contract')
  assert.equal(fp(f), was)
})
await test('the same removal passes when the plan also removes what depended on it', async (s) => {
  await s.projects.read()
  const plan = { projects: [{ op: 'remove', id: 'P-104' }], milestones: [{ op: 'remove', id: 'Final PDF' }] }
  await s.milestones.write(plan.milestones, { plan })
  await s.projects.read()
  await s.projects.write(plan.projects, { plan })
  assert.ok(!(await s.projects.read()).some(p => p.id === 'P-104'))
})
await test('a broken rule shows as a row with problems', async (s) => {
  // Written through the plain connector, as a value typed in Excel would be.
  await s.milestones.raw.read()
  await s.milestones.raw.write([{ op: 'add', fields: { project: 'P-999', milestone: 'Typed by hand', due: '2026-12-01', done: 'No' } }])
  assert.deepEqual((await s.milestones.check()).filter(p => p.field === 'project').map(p => p.id), ['Typed by hand'])
})

// A rule must answer at once. One that's async, or that throws, is the rule's own mistake: it's a
// problem saying so, never a pass.
import { withRules } from './rules.mjs'
await test('an async rule is a problem with the rule, not a pass', async (s) => {
  const w = withRules({ milestones: s.milestones.raw, projects: s.projects.raw }, { milestones: [{ field: 'project', problem: 'checked later', test: async () => true }] })
  const ps = (await w.milestones.check()).filter(p => /async/.test(p.problem))
  assert.ok(ps.length > 0, 'every milestone shows the async rule as a problem')
})
await test('a rule that throws is a problem with the rule, not a pass', async (s) => {
  const w = withRules({ milestones: s.milestones.raw, projects: s.projects.raw }, { milestones: [{ field: 'project', problem: 'looks up a source', test: (row, { rows }) => rows.nope.some(() => true) }] })
  const ps = (await w.milestones.check()).filter(p => /failed/.test(p.problem))
  assert.ok(ps.length > 0, 'every milestone shows the failing rule as a problem')
})

// The rules judge the rows the copy holds, as the engine read them, so rows that share an id, or
// have none, are each judged on their own, not merged into one.
const people = (rows) => {
  let cur = rows
  const c = {
    spec: () => ({ kind: 'spreadsheet', identifier: 'id' }), check: () => [], read: () => cur.map(r => ({ ...r, fields: { ...r.fields } })),
    snapshot: () => Object.fromEntries(cur.map(r => [r.id, JSON.stringify(r.fields)])),
    async prepare(steps, { verify }) {
      const next = cur.map(r => steps.reduce((x, s) => s.op === 'set' && s.id === x.id && x.row === (s.row ?? x.row) ? { ...x, fields: { ...x.fields, ...s.fields } } : x, r))
      // A snapshot keyed by id groups p2's two rows; the rows themselves don't.
      const snap = {}; for (const r of next) snap[r.id] = snap[r.id] ? JSON.stringify([JSON.parse(snap[r.id]), r.fields]) : JSON.stringify(r.fields)
      await verify(snap, steps.map(s => s.id), { rows: next })
      return { changed: [], discard() {}, commit() { cur = next; return { changed: [] } } }
    },
  }
  return c
}
const needsPhone = { people: [{ field: 'phone', problem: 'an active person needs a phone', test: (r) => r.fields.active !== true || !!r.fields.phone }] }
await test('rules: an unrelated write isn\'t refused because two rows share an id', async () => {
  const w = withRules({ people: people([{ id: 'p1', row: 2, fields: { active: true, phone: '1' } }, { id: 'p2', row: 3, fields: { active: true, phone: '2' } }, { id: 'p2', row: 4, fields: { active: false, phone: '' } }]) }, needsPhone)
  await w.people.write([{ op: 'set', id: 'p1', fields: { phone: '9' } }])
})
await test('rules: a write that breaks a rule on one of two rows sharing an id is refused', async () => {
  const w = withRules({ people: people([{ id: 'p1', row: 2, fields: { active: true, phone: '1' } }, { id: 'p2', row: 3, fields: { active: true, phone: '2' } }, { id: 'p2', row: 4, fields: { active: false, phone: '' } }]) }, needsPhone)
  await assert.rejects(w.people.write([{ op: 'set', id: 'p2', row: 4, fields: { active: true } }]), (e) => e.code === 'contract')
})
await test('rules: own records with CRLF line endings are judged like any others', async () => {
  const { recordsConnector } = await import('./records-connector.mjs')
  const { writeFileSync, mkdirSync } = await import('node:fs')
  const work = mkdtempSync(join(tmpdir(), 'rules-crlf-')); mkdirSync(join(work, 'records'))
  try {
    const kinds = { habit: { fields: { name: { type: 'text', required: true } } }, tick: { fields: { habit: { type: 'text', required: true } } } }
    writeFileSync(join(work, 'records', 'habit_a.md'), '---\r\nkind: habit\r\nid: habit_a\r\nname: Read\r\ncreated: "1"\r\n---\r\n')
    writeFileSync(join(work, 'records', 'tick_1.md'), '---\r\nkind: tick\r\nid: tick_1\r\nhabit: habit_a\r\ncreated: "2"\r\n---\r\n')
    writeFileSync(join(work, 'records', 'habit_b.md'), '---\r\nkind: habit\r\nid: habit_b\r\nname: Walk\r\ncreated: "3"\r\n---\r\n')
    const r = recordsConnector(work, kinds)
    const w = withRules({ habit: r, tick: r }, { tick: [{ field: 'habit', problem: 'not one of your habits', test: (t, { rows }) => rows.habit.some(h => h.id === t.fields.habit) }] })
    // Renaming another habit leaves habit_a's CRLF file as it is, and its tick still counts.
    await w.habit.write([{ op: 'set', kind: 'habit', id: 'habit_b', fields: { name: 'Walk more' } }])
  } finally { rmSync(work, { recursive: true, force: true }) }
})

console.log(failed ? `\n${failed} failing, ${passed} passing` : `\nall ${passed} passing`)
process.exitCode = failed ? 1 : 0
