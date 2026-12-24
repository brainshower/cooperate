import { it } from 'vitest'
import assert from 'node:assert/strict'
import { readFileSync, copyFileSync, mkdtempSync, rmSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { fileURLToPath, URL } from 'node:url'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { englishT } from '../../../shared/i18n'
import { installedRules, evaluateRules, ruleText, withRuleChecks } from './rules'
import { spreadsheetConnector } from './spreadsheet/spreadsheetConnector'

const root = fileURLToPath(new URL('./fixtures/', import.meta.url))
const dir = join(root, 'extensions/projects')
function withRules(sources, rulesOf) {
  return withRuleChecks(sources, (rows, only) => Object.entries(rulesOf).flatMap(([id, rules]) =>
    !only || only === id ? evaluateRules(id, rules, rows) : []))
}
function test(name, fn) {
  it('T-U-057 ' + name, async () => {
    const work = mkdtempSync(join(tmpdir(), 'rules-check-'))
    try {
      const file = join(work, 'projects.xlsx')
      copyFileSync(join(root, 'samples/projects/projects.xlsx'), file)
      const raw = Object.fromEntries(['projects', 'milestones'].map(id =>
        [id, spreadsheetConnector(file, JSON.parse(readFileSync(join(dir, 'sources', id + '.contract.json'), 'utf8')))]))
      const sources = withRuleChecks(raw, installedRules(dir, Object.keys(raw)))
      await fn(sources, file)
    } finally { rmSync(work, { recursive: true, force: true }) }
  })
}
const fp = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')

test('the sample shows no rule problems', async (s) => {
  assert.deepEqual((await s.milestones.check()).filter(p => p.field === 'project'), [])
})
test('T-U-058 a write that breaks a rule is refused before the swap, and the file is untouched', async (s, f) => {
  await s.milestones.read(); const was = fp(f)
  await assert.rejects(s.milestones.write([{ op: 'add', fields: { project: 'P-999', milestone: 'Ghost', due: '2026-12-01', done: 'No' } }]),
    (e) => e.code === 'contract' && e.details.some(p => p.id === 'Ghost' && p.problem === 'not a project on the board'))
  assert.equal(fp(f), was)
})
test('T-U-058 a write to another source that would break a rule is refused too', async (s, f) => {
  await s.projects.read(); const was = fp(f)
  await assert.rejects(s.projects.write([{ op: 'remove', id: 'P-104' }]), (e) => e.code === 'contract')
  assert.equal(fp(f), was)
})
test('the same removal passes when the plan also removes what depended on it', async (s) => {
  await s.projects.read()
  const plan = { projects: [{ op: 'remove', id: 'P-104' }], milestones: [{ op: 'remove', id: 'Final PDF' }] }
  await s.milestones.write(plan.milestones, { plan })
  await s.projects.read()
  await s.projects.write(plan.projects, { plan })
  assert.ok(!(await s.projects.read()).some(p => p.id === 'P-104'))
})
test('T-U-058 a broken rule shows as a row with problems', async (s) => {
  // Written through the plain connector, as a value typed in Excel would be.
  await s.milestones.raw.read()
  await s.milestones.raw.write([{ op: 'add', fields: { project: 'P-999', milestone: 'Typed by hand', due: '2026-12-01', done: 'No' } }])
  assert.deepEqual((await s.milestones.check()).filter(p => p.field === 'project').map(p => p.id), ['Typed by hand'])
})

// A rule must answer at once. One that's async, or that throws, is the rule's own mistake: it's a
// problem saying so, never a pass.

test('T-U-058 an async rule is a problem with the rule, not a pass', async (s) => {
  const w = withRules({ milestones: s.milestones.raw, projects: s.projects.raw }, { milestones: [{ field: 'project', problem: 'checked later', test: async () => true }] })
  const ps = (await w.milestones.check()).filter(p => /async/.test(p.problem))
  assert.ok(ps.length > 0, 'every milestone shows the async rule as a problem')
})
test('T-U-058 a rule that throws is a problem with the rule, not a pass', async (s) => {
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
test('rules: an unrelated write isn\'t refused because two rows share an id', async () => {
  const w = withRules({ people: people([{ id: 'p1', row: 2, fields: { active: true, phone: '1' } }, { id: 'p2', row: 3, fields: { active: true, phone: '2' } }, { id: 'p2', row: 4, fields: { active: false, phone: '' } }]) }, needsPhone)
  await w.people.write([{ op: 'set', id: 'p1', fields: { phone: '9' } }])
})
test('rules: a write that breaks a rule on one of two rows sharing an id is refused', async () => {
  const w = withRules({ people: people([{ id: 'p1', row: 2, fields: { active: true, phone: '1' } }, { id: 'p2', row: 3, fields: { active: true, phone: '2' } }, { id: 'p2', row: 4, fields: { active: false, phone: '' } }]) }, needsPhone)
  await assert.rejects(w.people.write([{ op: 'set', id: 'p2', row: 4, fields: { active: true } }]), (e) => e.code === 'contract')
})

const shortPhone = { people: [{ field: 'phone', problem: 'too short', test: (r) => String(r.fields.phone).length > 3 }, { problem: 'a row of its own', test: (r) => r.fields.active !== 'both' }] }
test('T-U-035 a new value that breaks a rule is refused where the old one broke it too; left as it is, it blocks nothing', async () => {
  const rows = [{ id: 'p1', row: 2, fields: { active: 'both', phone: '1', name: 'a' } }, { id: null, row: 3, fields: { phone: '2' } }, { id: null, row: 4, fields: { phone: '3' } }]
  const w = withRules({ people: people(rows) }, shortPhone)
  await assert.rejects(w.people.write([{ op: 'set', id: 'p1', fields: { phone: '9' } }]), (e) => e.code === 'contract' && e.details.length === 1 && e.details[0].field === 'phone')
  await w.people.write([{ op: 'set', id: 'p1', fields: { name: 'b' } }])
  await w.people.write([{ op: 'set', id: 'p1', fields: { phone: '1' } }])
})
test('T-U-035 rows that shared an id, or have none, have no one value to compare: what broke a rule before still doesn\'t block', async () => {
  const w = withRules({ people: people([{ id: 'p2', row: 3, fields: { phone: '2' } }, { id: 'p2', row: 4, fields: { phone: '3' } }]) }, shortPhone)
  await w.people.write([{ op: 'set', id: 'p2', row: 4, fields: { id: 'p3', phone: '3' } }])
  // One of them fixed leaves the other as it was.
  const pair = people([{ id: 'p2', row: 3, fields: { phone: '2' } }, { id: 'p2', row: 4, fields: { phone: '3' } }])
  await withRules({ people: pair }, shortPhone).people.write([{ op: 'set', id: 'p2', row: 4, fields: { phone: '3333' } }])
  // Two of them before, three after, is one more.
  const more = people([{ id: 'p2', row: 3, fields: { phone: '2' } }, { id: 'p2', row: 4, fields: { phone: '3333' } }, { id: 'p2', row: 5, fields: { phone: '4' } }])
  await assert.rejects(withRules({ people: more }, shortPhone).people.write([{ op: 'set', id: 'p2', row: 4, fields: { phone: '5' } }]), (e) => e.code === 'contract')
})

it('T-U-057 the messages for the extension realm keep the places for the rule and what went wrong', () => {
  assert.deepEqual(ruleText(), { async: englishT('engines:rules.async', { problem: '{{problem}}' }), failed: englishT('engines:rules.failed', { problem: '{{problem}}', detail: '{{detail}}' }) })
  assert.match(ruleText().async, /\{\{problem\}\}/)
  assert.match(ruleText().failed, /\{\{problem\}\}.*\{\{detail\}\}/)
})
