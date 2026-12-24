#!/usr/bin/env node
// =============================================================================
// e2e-register — keep the E2E Review Register's mechanical parts right.
//
// The register (E2E Review Register; format in
// .agents/skills/e2e-tests/references/register-template.md) is written by people and
// agents, but four jobs in it are bookkeeping, and doing them by hand drifts:
//
//   sync-rows          match §5's test rows to the suite as it is now (from
//                      `playwright test --list --reporter=json`): update moved or
//                      retitled tests, keep tests that left as "Removed", add rows
//                      for new tests.
//   merge-findings     add finding entries written with provisional IDs (G1-01 …)
//                      as the next E2E-NNN numbers, and the reviewers' test rows.
//   merge-rows         put reviewed rows in place (also used by merge-findings).
//   decide             record a decision on findings and mark them Decided.
//   merge-resolutions  add Resolution paragraphs and mark those findings Fixed.
//   regenerate         rebuild §1 Summary, §2 Awaiting decision and §3 Findings
//                      index from the rows and entries (the entries win).
//
// Every write command also regenerates. Usage (from cate/):
//   node scripts/e2e-register.mjs <command> [--register <path>] [options]
//     sync-rows          [--list <json>]           (default: runs the list itself)
//     merge-findings     --findings <md> [--rows <md>]
//     merge-rows         --rows <md>
//     decide             --ids <E2E-010,E2E-011|open> --decision "<text>"
//     merge-resolutions  --resolutions <md> [--date YYYY-MM-DD]
//     regenerate         [--lint <eslint json>]    (refreshes "now" lint counts)
// Add --dry-run to print the report without writing.
// =============================================================================

import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { reviewPaths } from './e2e-trace-check.mjs'

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_REGISTER = reviewPaths?.e2eRegister
const ID = /\b(T-[A-Z]+-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*|INV-\d+|AUX-[^\s,;)]+)/g
const SEVERITY_RANK = { Blocker: 0, Major: 1, Minor: 2 }

// --- small helpers -----------------------------------------------------------

/** A spec file's family: the first word of its name (`agent-status.spec.ts` → agent). */
export const familyOf = (file) => file.replace(/\.spec\.ts$/, '').split(/[-.]/)[0]
const cells = (line) => line.split(/(?<!\\)\|/).slice(1, -1).map((c) => c.trim())
const row = (values) => `| ${values.join(' | ')} |`
const esc = (text) => text.replace(/(?<!\\)\|/g, '\\|')
const unesc = (text) => text.replace(/\\\|/g, '|')
const idsOf = (title) => [...new Set(title.match(ID) ?? [])].join(', ')

/** The text between a heading and the next heading of the same level. */
export function sectionRange(text, heading) {
  const start = text.indexOf(`\n${heading}`)
  if (start < 0) throw new Error(`register has no "${heading}" section`)
  const level = heading.match(/^#+/)[0]
  const next = text.slice(start + heading.length + 1).search(new RegExp(`\\n${level} `))
  return [start + 1, next < 0 ? text.length : start + heading.length + 1 + next + 1]
}

/** Similarity of two titles, 0…1 (Dice coefficient on character bigrams). */
export function similarity(a, b) {
  const grams = (s) => { const g = new Map(); const t = s.toLowerCase(); for (let i = 0; i < t.length - 1; i++) g.set(t.slice(i, i + 2), (g.get(t.slice(i, i + 2)) ?? 0) + 1); return g }
  const ga = grams(a), gb = grams(b)
  let both = 0
  for (const [k, n] of ga) both += Math.min(n, gb.get(k) ?? 0)
  const total = [...ga.values(), ...gb.values()].reduce((x, y) => x + y, 0)
  return total === 0 ? (a === b ? 1 : 0) : (2 * both) / total
}

// --- parsing -----------------------------------------------------------------

/** §5 test rows: { index, file, line, title, ids, objective, verdict, change }. */
export function parseRows(lines) {
  const rows = []
  let family = null
  lines.forEach((text, index) => {
    const heading = text.match(/^### (\S+)\s*$/)
    if (heading) { family = heading[1]; return }
    const m = text.match(/^\| `([\w.-]+\.spec\.ts):(\d+)` \|/)
    if (!m) return
    const c = cells(text)
    if (c.length !== 6) throw new Error(`malformed test row (expected 6 cells, found ${c.length}): ${text.slice(0, 120)}`)
    rows.push({ index, family, file: m[1], line: Number(m[2]), title: unesc(c[1]), ids: c[2], objective: c[3], verdict: c[4], change: c[5] })
  })
  return rows
}

const rowText = (r) => row([`\`${r.file}:${r.line}\``, esc(r.title), r.ids, r.objective, r.verdict, r.change])

/** §4 finding entries, in order. */
export function parseFindings(text) {
  const [a, b] = sectionRange(text, '## 4. Findings')
  const body = text.slice(a, b)
  const out = []
  for (const m of body.matchAll(/^### (E2E-\d{3}) — (.*)$/gm)) {
    const start = m.index
    const next = body.slice(start + 1).search(/\n### /)
    const entry = next < 0 ? body.slice(start) : body.slice(start, start + 1 + next)
    const parts = m[2].split(' — ')
    const field = (name) => entry.match(new RegExp(`^\\| ${name} \\| (.*?) \\|$`, 'm'))?.[1].trim() ?? ''
    const rec = entry.match(/\*\*Recommendation\.\*\*\s*([\s\S]*?)(?:\n\n|$)/)?.[1].replace(/\s+/g, ' ').trim() ?? ''
    out.push({
      id: m[1], loc: parts.length > 1 ? parts[0] : '', title: parts.length > 1 ? parts.slice(1).join(' — ') : parts[0],
      type: field('Type'), severity: field('Severity'), status: field('Status'), decision: field('Decision'),
      recommendation: rec.split(/(?<=[.)])\s/)[0], confidence: entry.match(/Confidence:\s*([^.\n]*)/)?.[1].trim() ?? '—',
    })
  }
  return out
}

// --- sync-rows -----------------------------------------------------------------

/**
 * Match §5's rows to `tests` ([{file, line, title}]). Only files present in `tests`
 * are touched, so a partial list (one spec) syncs just that spec.
 */
export function syncRows(text, tests, { threshold = 0.5 } = {}) {
  const [a, b] = sectionRange(text, '## 5. Tests')
  const lines = text.slice(a, b).split('\n')
  const rows = parseRows(lines)
  const report = []
  const byFile = Map.groupBy(tests, (t) => t.file)
  const inserts = new Map() // after-index → lines
  const newFamilies = new Map()
  for (const [file, current] of byFile) {
    const live = rows.filter((r) => r.file === file && r.verdict !== 'Removed')
    const pairs = new Map() // row → test
    const taken = new Set()
    const candidates = []
    // A test still within a few lines of its row is that test retitled (a new case ID, a
    // reworded title), unless a closer title match claims either side first.
    for (const r of live) current.forEach((t, k) => {
      const score = r.title === t.title ? 2 : similarity(r.title, t.title)
      const distance = Math.abs(t.line - r.line)
      candidates.push({ r, k, score: score >= threshold ? score : distance <= 5 ? score / 100 - distance / 1000 : -1, near: distance <= 5 })
    })
    candidates.sort((x, y) => y.score - x.score)
    for (const c of candidates) {
      if ((c.score < threshold && !c.near) || pairs.has(c.r) || taken.has(c.k)) continue
      pairs.set(c.r, c.k); taken.add(c.k)
    }
    for (const r of live) {
      if (pairs.has(r)) {
        const t = current[pairs.get(r)]
        if (t.line !== r.line || t.title !== r.title) report.push(`updated ${file}:${r.line} → :${t.line}${t.title !== r.title ? ` (retitled: ${t.title})` : ''}`)
        lines[r.index] = rowText({ ...r, line: t.line, title: t.title, ids: idsOf(t.title) })
      } else {
        report.push(`removed ${file}:${r.line} ${r.title}`)
        lines[r.index] = rowText({ ...r, verdict: 'Removed', change: `No longer in the suite (split, merged, moved or deleted).${r.change ? ` ${r.change}` : ''}` })
      }
    }
    const fresh = current.map((t, k) => ({ t, k })).filter(({ k }) => !taken.has(k))
    if (fresh.length === 0) continue
    const added = fresh.map(({ t }) => rowText({ file, line: t.line, title: t.title, ids: idsOf(t.title), objective: '', verdict: '', change: '' }))
    fresh.forEach(({ t }) => report.push(`added ${file}:${t.line} ${t.title}`))
    const anchor = [...rows].reverse().find((r) => r.file === file) ?? [...rows].reverse().find((r) => r.family === familyOf(file))
    if (anchor) inserts.set(anchor.index, [...(inserts.get(anchor.index) ?? []), ...added])
    else newFamilies.set(familyOf(file), [...(newFamilies.get(familyOf(file)) ?? []), ...added])
  }
  const out = []
  lines.forEach((l, i) => { out.push(l); if (inserts.has(i)) out.push(...inserts.get(i)) })
  let body = out.join('\n')
  for (const [family, added] of newFamilies) {
    const table = `### ${family}\n\n| File:line | Test | Case ID(s) | Objective | Verdict | Change made / finding |\n|---|---|---|---|---|---|\n${added.join('\n')}\n`
    const headings = [...body.matchAll(/^### (\S+)\s*$/gm)]
    const after = headings.find((h) => h[1] > family)
    body = after ? `${body.slice(0, after.index)}${table}\n${body.slice(after.index)}` : `${body.replace(/\n*$/, '\n\n')}${table}\n`
    report.push(`new family ${family}`)
  }
  return { text: text.slice(0, a) + body + text.slice(b), report }
}

// --- regenerate ------------------------------------------------------------------

/** Rebuild §1, §2 and §3 from §5's rows and §4's entries. `lint`: Map family → warnings now. */
export function regenerate(text, { lint } = {}) {
  const findings = parseFindings(text)
  const [ra, rb] = sectionRange(text, '## 5. Tests')
  const rows = parseRows(text.slice(ra, rb).split('\n'))
  const pending = (f) => f.status === 'Open' || f.status === 'Decided'

  // §3, keeping each existing line's File:line cell (often hand-worded).
  const [ia, ib] = sectionRange(text, '## 3. Findings index')
  const oldLoc = new Map(text.slice(ia, ib).split('\n').filter((l) => /^\| E2E-\d{3} \|/.test(l)).map((l) => [cells(l)[0], cells(l)[1]]))
  const index = findings.map((f) => row([f.id, oldLoc.get(f.id) ?? (/\.spec\.ts/.test(f.loc) ? `\`${f.loc}\`` : f.loc || '—'), f.type, f.severity, f.status, f.decision || '—']))
  text = text.slice(0, ia) + `## 3. Findings index\n\n| Finding | File:line | Type | Severity | Status | Decision |\n|---|---|---|---|---|---|\n${index.join('\n')}\n\n` + text.slice(ib)

  // §2, keeping existing hand-written rows for findings still open.
  const [aa, ab] = sectionRange(text, '## 2. Awaiting decision')
  const oldAwaiting = new Map(text.slice(aa, ab).split('\n').filter((l) => /^\| E2E-\d{3} \|/.test(l)).map((l) => [cells(l)[0], l]))
  const open = findings.filter((f) => f.status === 'Open')
    .sort((x, y) => (SEVERITY_RANK[x.severity] ?? 3) - (SEVERITY_RANK[y.severity] ?? 3) || x.id.localeCompare(y.id))
  const decided = findings.filter((f) => f.status === 'Decided').map((f) => f.id)
  const awaiting = open.length === 0
    ? `None.${decided.length ? ` ${decided.length} decided finding(s) await Resolve.` : ''}`
    : `| Finding | Severity | Type | Problem | Recommendation | Confidence |\n|---|---|---|---|---|---|\n${open.map((f) => oldAwaiting.get(f.id) ?? row([f.id, f.severity, f.type, esc(f.title), esc(f.recommendation), f.confidence])).join('\n')}`
  text = text.slice(0, aa) + `## 2. Awaiting decision\n\n${awaiting}\n\n` + text.slice(ab)

  // §1: family rows from §5, lint start kept, findings not yet fixed per family.
  const [sa, sb] = sectionRange(text, '## 1. Summary')
  const summary = text.slice(sa, sb).split('\n')
  const fam = new Map()
  for (const r of rows) {
    if (r.verdict === 'Removed') continue
    const d = fam.get(r.family) ?? { files: new Set(), tests: 0, reviewed: 0, conforms: 0, doc: 0, fix: 0 }
    d.files.add(r.file); d.tests++
    if (r.verdict) d.reviewed++
    if (r.verdict === 'Conforms') d.conforms++
    if (r.verdict === 'Doc fix') d.doc++
    if (r.verdict === 'Test fix (applied)') d.fix++
    fam.set(r.family, d)
  }
  const openByFamily = new Map()
  for (const f of findings.filter(pending)) {
    const file = f.loc.match(/([\w-]+)\.spec\.ts/)?.[1] ?? oldLoc.get(f.id)?.match(/([\w-]+)\.spec\.ts/)?.[1]
    if (file) openByFamily.set(familyOf(file), (openByFamily.get(familyOf(file)) ?? 0) + 1)
  }
  const total = { files: 0, tests: 0, reviewed: 0, conforms: 0, doc: 0, fix: 0, open: 0, start: 0, now: 0 }
  for (let i = 0; i < summary.length; i++) {
    const m = summary[i].match(/^\| ([a-z0-9]+) \|/)
    if (!m) continue
    const c = cells(summary[i])
    const [start, before] = (c[8].match(/[\d,]+/g) ?? ['0', '0']).map((n) => Number(n.replace(/,/g, '')))
    const now = lint ? (lint.get(m[1]) ?? 0) : (before ?? start)
    const d = fam.get(m[1]) ?? { files: new Set(), tests: 0, reviewed: 0, conforms: 0, doc: 0, fix: 0 }
    const reviewed = d.reviewed > 0
    const o = openByFamily.get(m[1]) ?? 0
    summary[i] = row([m[1], d.files.size, d.tests, d.reviewed, reviewed ? d.conforms : '', reviewed ? d.doc : '', reviewed ? d.fix : '', reviewed || o ? o : '', `${start} → ${now}`])
    Object.assign(total, { files: total.files + d.files.size, tests: total.tests + d.tests, reviewed: total.reviewed + d.reviewed, conforms: total.conforms + d.conforms, doc: total.doc + d.doc, fix: total.fix + d.fix, open: total.open + o, start: total.start + start, now: total.now + now })
  }
  const unassigned = findings.filter(pending).length - total.open
  const b = (v) => `**${typeof v === 'number' ? v.toLocaleString('en-US') : v}**`
  for (let i = 0; i < summary.length; i++) {
    if (summary[i].startsWith('| **Total**')) summary[i] = row(['**Total**', b(total.files), b(total.tests), b(total.reviewed), b(total.conforms), b(total.doc), b(total.fix), `${b(total.open + unassigned)}${unassigned ? ` (${unassigned} in plans)` : ''}`, `**${total.start.toLocaleString('en-US')} → ${total.now.toLocaleString('en-US')}**`].map(String))
  }
  text = text.slice(0, sa) + summary.join('\n') + text.slice(sb)
  const count = (s) => findings.filter((f) => f.status === s).length
  text = text.replace(/\*\*Findings by status:\*\*[^\n]*/, `**Findings by status:** Open ${count('Open')} · Decided ${count('Decided')} · Fixed ${count('Fixed')} · Won't fix ${count("Won't fix")} · Superseded ${count('Superseded')}`)
  return text
}

// --- merge-findings / decide / merge-resolutions --------------------------------------

/** Add entries written with provisional IDs (`### G1-01 — …`) as the next E2E numbers. */
export function mergeFindings(text, findingsMd, rowsMd = '') {
  const existing = parseFindings(text).map((f) => Number(f.id.slice(4)))
  let next = (existing.length ? Math.max(...existing) : 0) + 1
  const provisional = [...findingsMd.matchAll(/^### ([A-Za-z0-9]+-\d+) — /gm)].map((m) => m[1]).filter((id) => !/^E2E-\d{3}$/.test(id))
  if (provisional.length === 0) throw new Error('no provisional finding headings (### <ID> — …) found')
  const dup = provisional.find((id, i) => provisional.indexOf(id) !== i)
  if (dup) throw new Error(`provisional ID ${dup} is used twice`)
  const map = new Map(provisional.map((id) => [id, `E2E-${String(next++).padStart(3, '0')}`]))
  const pattern = new RegExp(`\\b(${[...map.keys()].map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`, 'g')
  const remap = (s) => s.replace(pattern, (id) => map.get(id))
  const entries = remap(findingsMd).replace(/\n\*\*Resolution\.\*\* \*\(added by the Resolve workflow[^\n]*\n/g, '\n').trim()
  const [, fb] = sectionRange(text, '## 4. Findings')
  text = text.slice(0, fb) + entries + '\n\n' + text.slice(fb)
  if (rowsMd.trim()) text = mergeRows(text, remap(rowsMd))
  return { text: regenerate(text), map }
}

/**
 * Put reviewed rows (6 cells each) in place of the register's rows for the same tests:
 * an exact title wins, then the same line, then the most similar title. Each register
 * row takes at most one reviewed row (generated tests share a line).
 */
export function mergeRows(text, rowsMd) {
  const [a, b] = sectionRange(text, '## 5. Tests')
  const lines = text.slice(a, b).split('\n')
  const rows = parseRows(lines)
  const used = new Set()
  for (const line of rowsMd.split('\n').filter((l) => /^\| `/.test(l))) {
    const [given] = parseRows([line])
    const target = rows.filter((r) => r.file === given.file && r.verdict !== 'Removed' && !used.has(r.index))
      .map((r) => ({ r, score: r.title === given.title ? 3 : r.line === given.line ? 2 + similarity(r.title, given.title) / 10 : similarity(r.title, given.title) }))
      .sort((x, y) => y.score - x.score)[0]
    if (!target || target.score < 0.5) throw new Error(`no register row matches ${given.file}:${given.line} ${given.title}`)
    used.add(target.r.index)
    lines[target.r.index] = rowText({ ...given, index: target.r.index })
  }
  return text.slice(0, a) + lines.join('\n') + text.slice(b)
}

function editEntry(text, id, edit) {
  const [a, b] = sectionRange(text, '## 4. Findings')
  const body = text.slice(a, b)
  const start = body.indexOf(`### ${id} — `)
  if (start < 0) throw new Error(`no finding ${id}`)
  const next = body.slice(start + 1).search(/\n### /)
  const end = next < 0 ? body.length : start + 1 + next
  return text.slice(0, a) + body.slice(0, start) + edit(body.slice(start, end).replace(/\n*$/, '')) + '\n\n' + body.slice(end).replace(/^\n+/, '') + text.slice(b)
}

/** Record a decision (`ids`: array, or 'open' for every Open finding). */
export function decide(text, ids, decision) {
  const targets = ids === 'open' ? parseFindings(text).filter((f) => f.status === 'Open').map((f) => f.id) : ids
  for (const id of targets) {
    text = editEntry(text, id, (e) => e.replace(/^\| Status \| .*? \|$/m, '| Status | Decided |').replace(/^\| Decision \| .*? \|$/m, `| Decision | ${decision} |`))
  }
  return { text: regenerate(text), ids: targets }
}

/** Add `## E2E-NNN` blocks as Resolution paragraphs and mark those findings Fixed. */
export function mergeResolutions(text, resolutionsMd, date) {
  const blocks = new Map()
  for (const m of resolutionsMd.matchAll(/^## (E2E-\d{3})[^\n]*\n([\s\S]*?)(?=^## E2E-|(?![\s\S]))/gm)) {
    const body = m[2].trim().replace(/^\*\*Resolution(?: \([^)]*\))?\.\*\*\s*/, '')
    if (body) blocks.set(m[1], [...(blocks.get(m[1]) ?? []), body])
  }
  if (blocks.size === 0) throw new Error('no resolution blocks (## E2E-NNN) found')
  for (const [id, parts] of blocks) {
    text = editEntry(text, id, (e) => `${e.replace(/^\| Status \| .*? \|$/m, '| Status | Fixed |')}\n\n**Resolution (${date}).** ${parts.join('\n\n')}`)
  }
  return { text: regenerate(text), ids: [...blocks.keys()] }
}

// --- CLI ---------------------------------------------------------------------------

function listTests(listFile) {
  // The engine lane's specs (E2E_ENGINES=1, playwright.config.ts) are left out of the default
  // list, so the suite is the two lists together.
  const list = (lane) => execFileSync('npx', ['playwright', 'test', '--list', '--reporter=json'], {
    cwd: APP_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'],
    env: { ...process.env, E2E_INCLUDE_PERF: '1', E2E_INCLUDE_PROFILE: '1', ...lane },
  })
  const raws = listFile ? [readFileSync(listFile, 'utf8')] : [list({}), list({ E2E_ENGINES: '1' })]
  const tests = []
  const walk = (suite, titles) => {
    for (const spec of suite.specs ?? []) tests.push({ file: spec.file, line: spec.line, title: [...titles, spec.title].join(' › ') })
    for (const child of suite.suites ?? []) walk(child, child.file === suite.file && child.title !== child.file ? [...titles, child.title] : titles)
  }
  for (const raw of raws) for (const s of JSON.parse(raw).suites ?? []) walk(s, [])
  return tests
}

function lintByFamily(file) {
  const lint = new Map()
  for (const f of JSON.parse(readFileSync(file, 'utf8'))) {
    const rel = f.filePath.split('/e2e/')[1] ?? ''
    if (rel.endsWith('.spec.ts') && !rel.includes('/')) lint.set(familyOf(rel), (lint.get(familyOf(rel)) ?? 0) + f.warningCount)
  }
  return lint
}

function main(argv) {
  const [command] = argv
  const opt = (name) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined }
  const registerPath = opt('register') ?? DEFAULT_REGISTER
  if (!registerPath) throw new Error('Set --register outside the private review checkout.')
  const read = (p) => readFileSync(p, 'utf8')
  let text = read(registerPath)
  let report = []
  if (command === 'sync-rows') ({ text, report } = syncRows(text, listTests(opt('list'))))
  else if (command === 'regenerate') text = regenerate(text, { lint: opt('lint') ? lintByFamily(opt('lint')) : undefined })
  else if (command === 'merge-rows') text = regenerate(mergeRows(text, read(opt('rows'))))
  else if (command === 'merge-findings') { const r = mergeFindings(text, read(opt('findings')), opt('rows') ? read(opt('rows')) : ''); text = r.text; report = [...r.map].map(([k, v]) => `${k} → ${v}`) }
  else if (command === 'decide') { const ids = opt('ids') === 'open' ? 'open' : (opt('ids') ?? '').split(',').filter(Boolean); const r = decide(text, ids, opt('decision') ?? ''); text = r.text; report = [`decided: ${r.ids.join(', ')}`] }
  else if (command === 'merge-resolutions') { const r = mergeResolutions(text, read(opt('resolutions')), opt('date') ?? new Date().toISOString().slice(0, 10)); text = r.text; report = [`fixed: ${r.ids.join(', ')}`] }
  else { console.error('usage: e2e-register.mjs sync-rows|merge-findings|decide|merge-resolutions|regenerate [options] (see the file header)'); process.exitCode = 2; return }
  if (command === 'sync-rows') text = regenerate(text)
  for (const line of report) console.log(line)
  if (argv.includes('--dry-run')) { console.log('(dry run: register not written)'); return }
  writeFileSync(registerPath, text)
  console.log(`${command}: ${path.relative(process.cwd(), registerPath)} written`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)) } catch (error) { console.error(`e2e-register: ${error.message}`); process.exitCode = 1 }
}
