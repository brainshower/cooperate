// Plays CoOperate for every extension under extensions/: the install check's rules on examples
// (§3.8.1.8), then each example run on a fresh copy of the extension's sample data (§3.14.3).
// An "ok" example must pass the exactly-the-intended-change check; an error example must fail
// with the code it expects and change nothing.
import { readdirSync, readFileSync, cpSync, rmSync, mkdirSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { runAction, ActionError, clock } from './actions.mjs'
import { recordsConnector } from './records-connector.mjs'
import { withRules } from './rules.mjs'

const ROOT = resolve(new URL('..', import.meta.url).pathname)
const only = process.argv[2]

// What a contract may say. A key it doesn't know, such as a typo, would otherwise be ignored.
const CONTRACT_KEYS = ['format', 'sheet', 'table', 'columns', 'headerRow', 'identifier', 'end', 'fields', 'values', 'delimiter', 'decimal', 'decimalSeparator', 'dateFormat', 'freezeHeader', 'records', 'normalize', 'absent', 'fileFields', 'check', 'keyedBy', 'encoding']
const FIELD_KEYS = ['column', 'path', 'type', 'of', 'required', 'allowed', 'allowedFrom', 'min', 'max', 'whole', 'decimals', 'separator', 'format', 'link', 'values', 'width', 'numberFormat', 'meaning', 'default', 'absent', 'normalize', 'onWrite', 'equals']
function contractProblems(dir, schema) {
  const problems = []
  for (const [src, decl] of Object.entries(schema.sources ?? {})) {
    if (!decl.contract?.endsWith('.json')) continue
    const p = join(dir, decl.contract)
    if (!existsSync(p)) { problems.push(`source ${src}: no contract at ${decl.contract}`); continue }
    const c = JSON.parse(readFileSync(p, 'utf8'))
    for (const k of Object.keys(c)) if (!CONTRACT_KEYS.includes(k)) problems.push(`source ${src}: the contract doesn't know "${k}"`)
    for (const [f, d] of Object.entries(c.fields ?? {})) for (const k of Object.keys(d)) if (!FIELD_KEYS.includes(k)) problems.push(`source ${src}: field ${f} doesn't know "${k}"`)
    if (c.fields && !c.fields[c.identifier]) problems.push(`source ${src}: the identifier ${c.identifier} isn't a field`)
  }
  for (const [src, decl] of Object.entries(schema.sources ?? {})) if (decl.starts && decl.starts !== 'new-file') problems.push(`source ${src}: starts can only be "new-file"`)
  return problems
}

function installCheck(schema) {
  const problems = []
  const known = new Set([...Object.keys(schema.sources ?? {}), ...Object.keys(schema.data?.recordKinds ?? {})])
  for (const [name, a] of Object.entries(schema.actions)) {
    const ex = a.examples ?? []
    if (!ex.some(e => (e.expect ?? 'ok') === 'ok')) problems.push(`${name}: no example that succeeds`)
    for (const code of Object.keys(a.errors ?? {})) if (!ex.some(e => e.expect === code)) problems.push(`${name}: no example for its error ${code}`)
    // An example that succeeds says what should happen: a wrong row removed also "succeeds".
    for (const e of ex) if ((e.expect ?? 'ok') === 'ok' && !(e.then ?? []).length) problems.push(`${name}: "${e.meaning}" succeeds but has no then`)
    for (const u of a.uses ?? []) if (!known.has(u)) problems.push(`${name}: uses names unknown source ${u}`)
    if (a.returns?.of && !known.has(a.returns.of)) problems.push(`${name}: returns.of names unknown source ${a.returns.of}`)
    for (const [i, d] of Object.entries(a.inputs ?? {})) if (d.in && !known.has(d.in)) problems.push(`${name}.${i}: in names unknown source ${d.in}`)
    for (const k of ['title', 'description', 'returns']) if (!a[k]) problems.push(`${name}: no ${k}`)
    for (const [i, d] of Object.entries(a.inputs ?? {})) if (!d.meaning) problems.push(`${name}.${i}: no meaning`)
  }
  for (const s of schema.skills ?? []) {
    for (const f of s.for) if (!schema.actions[f]) problems.push(`skill ${s.folder}: for names unknown action ${f}`)
    if (!s.trials?.length) problems.push(`skill ${s.folder}: no trials`)
  }
  return problems
}

// The data sources an extension's actions get, over a fresh copy of its sample data.
export async function sourcesFor(dir, schema, work) {
  const sources = {}
  const kinds = schema.data?.recordKinds ?? {}
  if (existsSync(join(ROOT, 'samples', schema.id))) cpSync(join(ROOT, 'samples', schema.id), work, { recursive: true })
  if (Object.keys(kinds).length) {
    // Each record written gets the next second, so "oldest first" can be tested.
    let tick = 0
    const c = recordsConnector(work, kinds, { now: () => new Date(Date.parse('2026-11-25T09:00:00Z') + 1000 * tick++).toISOString() })
    for (const k of Object.keys(kinds)) sources[k] = c
  }
  const custom = join(dir, 'sources.mjs')
  if (existsSync(custom)) Object.assign(sources, await (await import(custom)).default({ work, root: ROOT, schema }))
  // Rule hooks, where the extension has any (kit/rules.mjs). Every write to any source then
  // runs every source's rules.
  const rulesOf = {}
  for (const name of Object.keys(sources)) {
    const file = join(dir, 'sources', `${name}.rules.mjs`)
    if (existsSync(file)) rulesOf[name] = (await import(file)).default
  }
  return Object.keys(rulesOf).length ? withRules(sources, rulesOf) : sources
}

// An example's `then` says what should have happened, not only that it succeeded:
//   { added: { fields }, in? }   a new record with these fields (in this source, if given)
//   { record: id, fields, in? }  this record now has these fields
//   { removed: id, in? }         this record is gone
//   { result: [...] }            a read returned these, in this order: each an id, or an object
//                                whose keys must match, such as { "id": "PEN-BLK", "short": 1 }
//   { value: { ... } }           a result that isn't a list has these keys and values
// Numbers match exactly, so a sum that isn't rounded, such as 17.299999999999997, is caught.
const same = (got, want) => {
  if (want && typeof want === 'object' && !Array.isArray(want)) return got && typeof got === 'object' && Object.entries(want).every(([k, v]) => same(got[k], v))
  if (Array.isArray(want)) return Array.isArray(got) && got.length === want.length && want.every((v, i) => same(got[i], v))
  return JSON.stringify(got) === JSON.stringify(want)
}
async function checkThen(then, beforeJson, sources, r) {
  const before = JSON.parse(beforeJson)
  const wrong = []
  const rowsOf = {}
  for (const [name, c] of Object.entries(sources)) rowsOf[name] = await (c.spec().kind === 'records' ? c.read({ kind: name }) : c.read())
  const pick = (t) => t.in ? (rowsOf[t.in] ?? []) : Object.values(rowsOf).flat()
  const was = (t) => new Set(Object.entries(before).filter(([k]) => !t.in || k === t.in).flatMap(([, s]) => Object.keys(s)))
  const fieldsMatch = (f, want) => Object.entries(want).every(([k, v]) => same(f[k], v))
  const lc = (v) => String(v).trim().toLowerCase()
  for (const t of then) {
    const rows = pick(t)
    if (t.added) { const added = rows.filter(x => !was(t).has(x.id)); if (!added.some(x => fieldsMatch(x.fields, t.added))) wrong.push(`no new record with ${JSON.stringify(t.added)}; added ${JSON.stringify(added.map(x => x.fields))}`) }
    if (t.record) { const x = rows.find(y => lc(y.id) === lc(t.record)); if (!x || !fieldsMatch(x.fields, t.fields ?? {}) || (t.body !== undefined && (x.body ?? '').trim() !== t.body.trim())) wrong.push(`${t.record} should have ${JSON.stringify({ fields: t.fields, body: t.body })}, has ${JSON.stringify(x ? { fields: x.fields, body: x.body } : 'nothing')}`) }
    if (t.removed && rows.some(y => lc(y.id) === lc(t.removed))) wrong.push(`${t.removed} should be gone`)
    if (t.result) {
      const got = Array.isArray(r.result) ? r.result : []
      const ok = got.length === t.result.length && t.result.every((w, i) => typeof w === 'object' ? same(got[i], w) : lc(got[i]?.id) === lc(w))
      if (!ok) wrong.push(`result ${JSON.stringify(got.map(x => typeof t.result[0] === 'object' ? x : x.id))}, expected ${JSON.stringify(t.result)}`)
    }
    if (t.value && !same(r.result, t.value)) wrong.push(`result ${JSON.stringify(r.result)}, expected ${JSON.stringify(t.value)}`)
    // The rows with problems a source shows afterwards, its rules' included: exactly these.
    if (t.problems) {
      const c = sources[t.in]; const got = c ? (await c.check()).map(p => ({ id: p.id, ...(p.field ? { field: p.field } : {}), problem: p.problem })) : []
      const want = t.problems.map(p => ({ id: p.id, ...(p.field ? { field: p.field } : {}), ...(p.problem ? { problem: p.problem } : {}) }))
      const ok = got.length === want.length && want.every(w => got.some(g => lc(g.id) === lc(w.id) && (w.field ?? null) === (g.field ?? null) && (!w.problem || w.problem === g.problem)))
      if (!ok) wrong.push(`${t.in} shows problems ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`)
    }
    // Values outside the records, such as a file's "updated" date.
    if (t.fileFields) { const got = sources[t.in]?.fileFields ? await sources[t.in].fileFields() : {}; if (!same(got, t.fileFields)) wrong.push(`${t.in}'s file fields ${JSON.stringify(got)}, expected ${JSON.stringify(t.fileFields)}`) }
  }
  return wrong
}

let failures = 0
if (import.meta.url === `file://${process.argv[1]}`) for (const id of readdirSync(join(ROOT, 'extensions')).filter(d => !d.startsWith('_') && (!only || d === only))) {
  const dir = join(ROOT, 'extensions', id)
  // A build that stopped before writing a manifest has nothing to run.
  if (!existsSync(join(dir, 'extension.json'))) { console.log(`\n${id}: no extension.json, nothing to run`); continue }
  const schema = JSON.parse(readFileSync(join(dir, 'extension.json'), 'utf8'))
  const code = (await import(join(dir, 'actions.mjs'))).default
  const ext = { schema, code }
  console.log(`\n${schema.name}`)
  const problems = [...installCheck(schema), ...contractProblems(dir, schema)]
  for (const p of problems) { console.log(`  install check: ${p}`); failures++ }
  for (const [name, action] of Object.entries(schema.actions)) {
    for (const ex of action.examples ?? []) {
      // EXAMPLES_WORK lets runs side by side (mutation testing) each work in their own folder.
      const work = join(process.env.EXAMPLES_WORK ?? join(ROOT, 'out'), process.env.EXAMPLES_WORK ? '' : 'work', id)
      rmSync(work, { recursive: true, force: true }); mkdirSync(work, { recursive: true })
      const sources = await sourcesFor(dir, schema, work)
      // An example can swap in another version of the file, such as an edited or a broken one.
      // The extension keeps its own in test-files/; the user's sample folder is never written to.
      for (const [to, from] of Object.entries(ex.replace ?? {})) {
        const own = [join(dir, 'test-files', from), join(dir, from)].find(existsSync)
        cpSync(own ?? join(ROOT, 'samples', schema.id, from), join(work, to), { recursive: true })
      }
      // A source the user starts without (§3.15.2) is created from its contract, as CoOperate
      // does when the item is made, unless the example is about the time before it exists.
      if (ex.data !== 'no-file') for (const [src, decl] of Object.entries(schema.sources ?? {})) {
        if (decl.starts === 'new-file' && sources[src]?.create) { try { await sources[src].create({ title: decl.title }) } catch (e) { if (e.code !== 'exists') throw e } }
      }
      // Made-up test rows (§3.5.3), kept beside the contract, are added to the copy first, unless
      // the example asks for the file as it is. If they can't be added, the example says why.
      let setup = null
      // For own records, each test row may carry its record's "id" and "body", so examples can
      // name the record.
      if (ex.data !== 'as-is' && ex.data !== 'no-file') for (const src of [...Object.keys(schema.sources ?? {}), ...Object.keys(schema.data?.recordKinds ?? {})]) {
        const rowsFile = join(dir, 'sources', `${src}.test-rows.json`)
        if (!existsSync(rowsFile) || setup) continue
        const records = sources[src]?.spec().kind === 'records'
        const steps = JSON.parse(readFileSync(rowsFile, 'utf8')).map(row => { if (!records) return { op: 'add', fields: row }; const { id, body, ...fields } = row; return { op: 'add', kind: src, id, body, fields } })
        // Test rows are setup, not an action: they may include rows that break the rules, to test
        // how the extension shows them. The engine's own contract still applies.
        try { await (sources[src].raw ?? sources[src]).write(steps) }
        catch (e) { setup = `the test rows couldn't be added to ${src}: ${e.code ?? 'error'}: ${e.message}${e.details ? ' ' + JSON.stringify(e.details) : ''}` }
      }
      if (setup) { failures++; console.log(`  FAIL  ${name}: ${ex.meaning} → ${setup}`); continue }
      // A source that can't be read, such as a file that isn't there yet, snapshots as its error.
      const snap = async () => JSON.stringify(Object.fromEntries(await Promise.all(Object.entries(sources).map(async ([k, c]) => { try { return [k, await c.snapshot()] } catch (e) { return [k, { error: e.code ?? e.message }] } }))))
      const before = await snap()
      const expect = ex.expect ?? 'ok'
      let got, detail = ''
      try {
        // A fixed day, so examples about dates run the same on any day.
        // A fixed day, so examples about dates run the same on any day. An example can set its own.
        const day = ex.today ?? '2026-11-25'
        const r = await runAction(ext, name, ex.input, sources, { ctx: clock(new Date(`${day}T12:00:00Z`), day) })
        got = 'ok'; detail = r.changed.length ? `changed ${r.changed.join(', ')}` : 'changed nothing'
        const wrong = await checkThen(ex.then ?? [], before, sources, r)
        if (wrong.length) { got = 'wrong outcome'; detail = wrong.join('; ') }
      } catch (e) {
        got = e instanceof ActionError ? e.code : `crash: ${e.message}`
        // The detail names what went wrong, such as the cells a write changed that it shouldn't have.
        detail = e.message + (e.details ? `\n        ${JSON.stringify(e.details, null, 1).replace(/\n\s*/g, ' ')}` : '')
      }
      let pass = got === expect
      if (expect !== 'ok') {
        const after = await snap()
        if (after !== before) { pass = false; detail += ' — but something changed' }
      }
      if (!pass) failures++
      console.log(`  ${pass ? 'pass' : 'FAIL'}  ${name}: ${ex.meaning} → ${got}${pass ? '' : ` (expected ${expect})`}  ${detail}`)
    }
  }
}
if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(failures ? `\n${failures} failing` : '\nall passing')
  process.exitCode = failures ? 1 : 0
}
