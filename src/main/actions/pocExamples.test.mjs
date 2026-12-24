// Run each original fixture exercise with the CoOperate runner and production connectors.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import process from 'node:process'
import { tmpdir } from 'node:os'
import { afterAll, expect, it } from 'vitest'
import { runAction, clock } from './runner'
import {recordsConnector as productionRecords} from '../extensionData/recordsConnector'
import {installedDocument} from '../sources/engines/document/installedDocument'
import { jsonConnector } from '../sources/engines/recordsFile/recordsFile'
import { csvConnector } from '../sources/engines/csv/csvConnector'
import { spreadsheetConnector } from '../sources/engines/spreadsheet/spreadsheetConnector'
import { evaluateRules, withRuleChecks } from '../sources/engines/rules'

const poc = resolve('src/test/fixtures/connector-reference')
const ids = readdirSync(join(poc,'extensions')).filter(name => existsSync(join(poc,'extensions',name,'extension.json')))
const root = mkdtempSync(join(tmpdir(), 'cooperate-example-suite-'))
const filenames = {
  budget:'budget.xlsx', clients:'clients.xlsx', contacts:'contacts.xlsx', expenses:'expenses.csv', stock:'stock.xlsx',
  projects:'projects.xlsx', milestones:'projects.xlsx', 'people-csv':'people.csv', 'people-template':'contacts.xlsx', 'people-sparse':'people.xlsx',
}
afterAll(() => rmSync(root,{recursive:true,force:true}))

async function exampleSources(id, schema, dir, work) {
  const sources = {}
  const kinds = schema.data?.recordKinds ?? {}
  if (Object.keys(kinds).length) {
    let tick=0
    const records=productionRecords(work,kinds,{now:()=>new Date(Date.parse('2026-11-25T09:00:00Z')+1000*tick++).toISOString()})
    for (const kind of Object.keys(kinds)) sources[kind]={
      ...records,
      // The historical adapter's optional check argument is a list of records.
      // The runner's bookkeeping option applies only to its file connectors.
      check: () => records.check(),
    }
  }
  for (const [source, decl] of Object.entries(schema.sources ?? {})) {
    if (decl.kind==='document') { sources[source]=installedDocument(dir,decl.contract,join(work,'review.pptx')); continue }
    const contract=JSON.parse(readFileSync(join(dir,decl.contract),'utf8'))
    const filename=filenames[id] ?? filenames[source] ?? 'books.json'
    const file=join(work,filename)
    if (decl.kind==='records-file') sources[source]=jsonConnector(file,contract)
    else if (filename.endsWith('.csv')) sources[source]={...csvConnector(file,contract),contract}
    else sources[source]=spreadsheetConnector(file,contract)
  }
  const hooks={}
  for (const source of Object.keys(sources)) {
    const file=join(dir,'sources',source+'.rules.mjs')
    if (existsSync(file)) hooks[source]=(await import(file)).default
  }
  return Object.keys(hooks).length ? withRuleChecks(sources,(rows,only)=>Object.entries(hooks).flatMap(([source,rules])=>
    !only || only===source ? evaluateRules(source,rules,rows) : [])) : sources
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


it.each(ids)('T-U-043 checks every declared example and refusal of %s', async id => {
  const dir = join(poc, 'extensions', id)
  const schema = JSON.parse(readFileSync(join(dir, 'extension.json'), 'utf8'))
  const code = (await import(join(dir, 'actions.mjs'))).default
  const ext = {schema, code}
  for (const [name, action] of Object.entries(schema.actions)) {
    for (const ex of action.examples ?? []) {
      const work = join(root, id)
      rmSync(work, {recursive:true,force:true})
      mkdirSync(work, {recursive:true})
      cpSync(join(poc,'samples',id), work, {recursive:true})
      const sources = await exampleSources(id, schema, dir, work)
      // An example can swap in another version of the file, such as an edited or a broken one.
      // The extension keeps its own in test-files/; the user's sample folder is never written to.
      for (const [to, from] of Object.entries(ex.replace ?? {})) {
        const own = [join(dir, 'test-files', from), join(dir, from)].find(existsSync)
        cpSync(own ?? join(poc, 'samples', schema.id, from), join(work, to), { recursive: true })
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
      if (setup) throw new Error(name + ': ' + setup)
      // A source that can't be read, such as a file that isn't there yet, snapshots as its error.
      const snap = async () => JSON.stringify(Object.fromEntries(await Promise.all(Object.entries(sources).map(async ([k, c]) => { try { return [k, await c.snapshot()] } catch (e) { return [k, { error: e.code ?? e.message }] } }))))
      const before = await snap()
      const expected = ex.expect ?? 'ok'
      let got, detail = ''
      try {
        // A fixed day, so examples about dates run the same on any day. An example can set its own.
        const day = ex.today ?? '2026-11-25'
        const r = await runAction(ext, name, ex.input, sources, { ctx: clock(new Date(`${day}T12:00:00Z`), day) })
        got = 'ok'; detail = r.changed.length ? `changed ${r.changed.join(', ')}` : 'changed nothing'
        const wrong = await checkThen(ex.then ?? [], before, sources, r)
        if (wrong.length) { got = 'wrong outcome'; detail = wrong.join('; ') }
      } catch (e) {
        got = e.code ?? `crash: ${e.message}`
        // The detail names what went wrong, such as the cells a write changed that it shouldn't have.
        detail = e.message + (e.details ? `\n        ${JSON.stringify(e.details, null, 1).replace(/\n\s*/g, ' ')}` : '')
      }
      if (expected !== 'ok') expect(await snap(), name + ': ' + ex.meaning).toBe(before)
      expect(got, name + ': ' + ex.meaning + ' — ' + detail).toBe(expected)
      // T-M-002 opens each distinct written workbook in Excel after the temporary
      // example is removed. Preserve only synthetic test output, when requested.
      const excelFolder = process.env.COOPERATE_EXAMPLE_EXCEL_FOLDER
      if (excelFolder && got === 'ok') {
        for (const file of readdirSync(work).filter(file => file.endsWith('.xlsx'))) {
          const bytes = readFileSync(join(work, file))
          const hash = createHash('sha256').update(bytes).digest('hex')
          const output = join(excelFolder, hash + '-' + file)
          if (!existsSync(output)) cpSync(join(work, file), output)
        }
      }
    }
  }
}, 240_000)
