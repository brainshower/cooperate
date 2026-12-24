import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { createRequire } from 'node:module'
import { HERE } from './harnessJournalTestCommands.mjs'
import { testTempFolder } from './testTempFolder.mjs'
export * as parse5 from 'parse5'

const require = createRequire(import.meta.url)
export const Ajv2020 = require('ajv/dist/2020').default

export const FIX = path.join(HERE, 'fixtures')
export const SCRATCH = testTempFolder()

export function runFiles(journal) {
  const out = []
  const runs = path.join(FIX, journal, 'runs')
  if (!fs.existsSync(runs)) return out
  for (const day of fs.readdirSync(runs).sort()) for (const f of fs.readdirSync(path.join(runs, day)).sort()) out.push({ rel: `runs/${day}/${f}`, file: path.join(runs, day, f) })
  return out
}

export function readLinesRaw(file) {
  const text = fs.readFileSync(file, 'utf8')
  const rows = text.split('\n')
  const endsWithNewline = rows.at(-1) === ''
  if (endsWithNewline) rows.pop()
  return rows.map((text, i) => ({ text, lineNo: i + 1, last: i === rows.length - 1 && !endsWithNewline }))
}

export function treeHash(dir) {
  const h = crypto.createHash('sha256')
  const walk = (d) => {
    for (const name of fs.readdirSync(d).sort()) {
      const p = path.join(d, name)
      const st = fs.statSync(p)
      h.update(path.relative(dir, p) + '\0' + st.mtimeMs + '\0')
      if (st.isDirectory()) walk(p)
      else h.update(fs.readFileSync(p))
    }
  }
  walk(dir)
  return h.digest('hex')
}

export function tmpDir(name) {
  const d = fs.mkdtempSync(path.join(SCRATCH, `harness-${name}-`))
  return d
}

// A small synthetic journal for one case: README.md (schema 1) and one run file holding a
// run.start and the given events, each completed with the fields every line carries.
export function miniJournal(dir, events, { computer = 'Made-up Mac', day = '2026-12-09', run = 'run_01MADEUP0000000000000RUN1', start = '2026-12-09T15:00:00.000Z' } = {}) {
  fs.mkdirSync(path.join(dir, 'runs', day), { recursive: true })
  fs.writeFileSync(path.join(dir, 'README.md'), '# Made-up journal\n\nSchema version: 1\n')
  const t0 = Date.parse(start)
  const lines = [{ kind: 'run.start', level: 'info', src: 'harness', msg: 'Started.', data: { build: 'release', version: '0.24.0', commit: '0000000', electron: '39.2.1', node: '22.19.0', os: 'macOS 15.6', pi: '0.87.1', tzOffset: -360, computer, role: 'computer', capture: { keepDays: 30, capGb: 5 } } }, ...events]
  const text = lines.map((e, i) => JSON.stringify({ v: 1, id: e.id ?? `evt_01MADEUP${String(i + 1).padStart(17, '0')}`, ts: e.ts ?? new Date(t0 + i * 1000).toISOString(), run, seq: i + 1, mono: i * 1000, level: 'info', src: 'harness', msg: e.kind, ...e })).join('\n') + '\n'
  fs.writeFileSync(path.join(dir, 'runs', day, `${run}.jsonl`), text)
  return dir
}
