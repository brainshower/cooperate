// Random sequences of changes, for every engine. Each sequence starts from a real sample and
// applies random adds, sets and removes, with awkward but valid values: quotes, delimiters, line
// breaks, emoji, leading zeros, text that looks like a formula, long text, dates far apart.
// After every step, what the engine reads back must equal a simple model of what should be
// there, the engine's own check must find no new problems, and at the end an independent reader
// must parse the file. Hand-picked examples only cover the orderings someone thought of; this
// covers the rest.
//
//   node kit/random.test.mjs              the default: a fixed seed, so a failure repeats
//   SEED=7 RUNS=50 node kit/random.test.mjs
import assert from 'node:assert/strict'
import { readFileSync, cpSync, mkdtempSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import ExcelJS from 'exceljs'
import Papa from 'papaparse'
import YAML from 'yaml'
import { spreadsheetConnector } from './xlsx/spreadsheet-connector.mjs'
import { csvConnector } from './csv/csv-connector.mjs'
import { jsonConnector } from './json/json-connector.mjs'
import { recordsConnector } from './records-connector.mjs'

const ROOT = resolve(new URL('..', import.meta.url).pathname)
const SEED = +(process.env.SEED ?? 20261125), RUNS = +(process.env.RUNS ?? 12), STEPS = +(process.env.STEPS ?? 12)
const contract = (ext, name) => JSON.parse(readFileSync(join(ROOT, 'extensions', ext, 'sources', `${name}.contract.json`), 'utf8'))

// A small, seeded random-number generator, so every failure can be replayed.
function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }

const AWKWARD = ['Café au lait', 'O\'Brien & "Sons"', 'a, b; c | d', 'two\nlines', 'emoji 🎉 ok', '00123', '=SUM(A1:A9)', '+44 20 7946 0000', '-minus first', '@mention', 'tab\there', 'ünïcödé ß', 'x'.repeat(300), 'plain words', '55" TV', 'trailing.', 'Ünlü — dash', '日本語']
function valueFor(f, r, { allowed }) {
  const pick = (xs) => xs[Math.floor(r() * xs.length)]
  switch (f.type) {
    case 'text': return pick(AWKWARD)
    case 'number': {
      const lo = f.min ?? -1000, hi = f.max ?? 100000
      let v = lo + r() * Math.min(hi - lo, 100000)
      v = f.whole ? Math.round(v) : Math.round(v * 100) / 100
      if (f.decimals !== undefined) v = Math.round(v * 10 ** f.decimals) / 10 ** f.decimals
      return Math.min(hi, Math.max(lo, v))
    }
    case 'date': { const d = new Date(Date.UTC(1950 + Math.floor(r() * 140), Math.floor(r() * 12), 1 + Math.floor(r() * 28))); return d.toISOString().slice(0, 10) }
    case 'choice': return pick(allowed)
    case 'yesno': return r() < 0.5
    case 'list': return Array.from({ length: 1 + Math.floor(r() * 3) }, () => pick(['alpha', 'beta two', 'Gamma', 'délta']))
    default: return null
  }
}

// The engines and their samples. `fresh` gives a new id for an add.
const ENGINES = [
  { name: 'Excel', file: 'stock.xlsx', from: 'extensions/inventory/test-files/stock-total-beside.xlsx', make: (p) => spreadsheetConnector(p, contract('inventory', 'stock')), fresh: (n) => `RND-${n}`,
    parse: async (p) => { const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(p); assert.ok(wb.getWorksheet('Stock'), 'ExcelJS reads the sheet') } },
  { name: 'CSV', file: 'people.csv', from: 'samples/people-csv/people.csv', make: (p) => csvConnector(p, contract('people-csv', 'people')), fresh: (n) => `rnd${n}@example.net`,
    parse: (p) => { const r = Papa.parse(readFileSync(p, 'utf8').replace(/^﻿/, ''), { header: true, skipEmptyLines: true }); assert.deepEqual(r.errors.filter(e => e.type !== 'Delimiter'), [], 'Papa Parse reads it cleanly') } },
  { name: 'JSON', file: 'books.json', from: 'samples/books/books.json', make: (p) => jsonConnector(p, contract('books', 'books')), fresh: (n) => `979-1-00-${String(100000 + n).slice(-6)}-${n % 10}`,
    parse: (p) => { JSON.parse(readFileSync(p, 'utf8')) } },
  { name: 'YAML', file: 'books.yaml', from: null, make: (p) => jsonConnector(p, { ...contract('books', 'books'), format: 'yaml' }), fresh: (n) => `979-2-00-${String(100000 + n).slice(-6)}-${n % 10}`,
    setup: (p) => { const j = JSON.parse(readFileSync(join(ROOT, 'samples/books/books.json'), 'utf8')); require_write(p, `# a reading list\n${YAML.stringify(j)}`) },
    parse: (p) => { YAML.parse(readFileSync(p, 'utf8')) } },
]
import { writeFileSync } from 'node:fs'
function require_write(p, t) { writeFileSync(p, t) }

// What the engine should read back for a value it was given: the same, apart from what the
// contract says it normalises.
const norm = (f, v) => (v === undefined || v === null || v === '' ? null : v)
const sameRow = (fields, model, contractFields) => Object.entries(model).every(([k, v]) => JSON.stringify(norm(contractFields[k], fields[k])) === JSON.stringify(norm(contractFields[k], v)))

let failures = 0, sequences = 0, steps = 0
for (const eng of ENGINES) {
  const random = rng(SEED + eng.name.length)
  let engineFailed = 0
  for (let run = 0; run < RUNS; run++) {
    const work = mkdtempSync(join(tmpdir(), 'random-test-'))
    const p = join(work, eng.file)
    const trail = []
    try {
      if (eng.from) cpSync(join(ROOT, eng.from), p); else eng.setup(p)
      const c = eng.make(p)
      const fields = (eng.name === 'Excel' ? contract('inventory', 'stock') : eng.name === 'CSV' ? contract('people-csv', 'people') : contract('books', 'books')).fields
      const identifier = (eng.name === 'Excel' ? contract('inventory', 'stock') : eng.name === 'CSV' ? contract('people-csv', 'people') : contract('books', 'books')).identifier
      const allowed = c.allowed ? await c.allowed() : {}
      const model = new Map((await c.read()).map(row => [row.id, { ...row.fields }]))
      const problemsAtStart = new Set((await c.check()).map(x => JSON.stringify([x.id, x.field, x.problem])))
      for (let s = 0; s < STEPS; s++) {
        const ids = [...model.keys()]
        const roll = random()
        let step
        // Only fields the engine writes: own identifier always, then a random selection.
        const someFields = (all) => Object.fromEntries(Object.entries(fields).filter(([k, f]) => k !== identifier && (all ? (f.required || random() < 0.6) : random() < 0.4)).map(([k, f]) => [k, valueFor(f, random, { allowed: allowed[k] ?? f.allowed })]))
        if (roll < 0.4 || ids.length < 2) {
          const id = eng.fresh(run * 100 + s)
          step = { op: 'add', fields: { [identifier]: id, ...someFields(true) } }
        } else if (roll < 0.8) {
          const id = ids[Math.floor(random() * ids.length)]
          const f = someFields(false); if (!Object.keys(f).length) continue
          step = { op: 'set', id, fields: f }
        } else {
          step = { op: 'remove', id: ids[Math.floor(random() * ids.length)] }
        }
        trail.push(step)
        await c.read()
        await c.write([step], { today: '2026-11-25' })
        steps++
        if (step.op === 'add') model.set(step.fields[identifier], { ...Object.fromEntries(Object.keys(fields).map(k => [k, null])), ...step.fields })
        if (step.op === 'set') { const k = [...model.keys()].find(x => String(x).toLowerCase() === String(step.id).toLowerCase()); model.set(k, { ...model.get(k), ...step.fields }) }
        if (step.op === 'remove') { const k = [...model.keys()].find(x => String(x).toLowerCase() === String(step.id).toLowerCase()); model.delete(k) }
        const back = await c.read()
        assert.equal(back.length, model.size, `${model.size} records expected, ${back.length} read`)
        for (const row of back) {
          const want = model.get(row.id) ?? model.get([...model.keys()].find(x => String(x).toLowerCase() === String(row.id).toLowerCase()))
          assert.ok(want, `an unexpected record ${row.id}`)
          assert.ok(sameRow(row.fields, want, fields), `${row.id} reads back ${JSON.stringify(row.fields)}, expected ${JSON.stringify(want)}`)
        }
        const fresh = (await c.check()).filter(x => !problemsAtStart.has(JSON.stringify([x.id, x.field, x.problem])))
        assert.deepEqual(fresh, [], 'no new problems')
      }
      await eng.parse(p)
      sequences++
    } catch (e) {
      failures++; engineFailed++
      if (engineFailed <= 3) console.log(`  FAIL  ${eng.name}, run ${run} (SEED=${SEED}): ${e.code ? `${e.code}: ` : ''}${e.message.split('\n')[0]}\n        after: ${JSON.stringify(trail.slice(-3)).slice(0, 600)}${e.details ? `\n        detail: ${JSON.stringify(e.details).slice(0, 900)}` : ""}`)
    } finally { rmSync(work, { recursive: true, force: true }) }
  }
  console.log(`  ${engineFailed ? 'FAIL' : 'pass'}  ${eng.name}: ${RUNS - engineFailed} of ${RUNS} random sequences`)
}

console.log(failures ? `\n${failures} failing, ${sequences} passing (${steps} steps)` : `\nall ${sequences} passing (${steps} steps)`)
process.exitCode = failures ? 1 : 0
