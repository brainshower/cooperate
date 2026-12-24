// =============================================================================
// unitPlans — the Test Plan case behind a unit test's case ID, for the requirement
// drafting command (unit-requirements.mjs) and the codemod (unit-codemod.mjs).
//
// A plan's cases are its table rows whose first cell is a case ID (or, for an ID with no row,
// its checklist item: `- [x] T-U-001 — …`); a row's section is the
// numbered heading above it, and its requirements are the REQ IDs in the row, else in that
// heading, plus any other row for the same ID (the Test → Requirement table). A case is
// resolved to one plan only on positive evidence (Unit Test Review Plan §8.1, A.5): a plan
// the header names, a plan row that names this test file, or a phase-qualified ID that one
// plan defines. Anything else is left to the reviewer as candidates.
// =============================================================================

import path from 'node:path'
import { CASE_ID, PLAN_LINE_SHAPE } from './eslint-rules/unit-test-calls.mjs'
import { requirementSection } from './e2e-requirements.mjs'
import { contentHash } from './e2eStatus.mjs'
import { testCarriers } from './unitStatus.mjs'

const ROW_ID = new RegExp(`^${CASE_ID}$`)
const LIST_ITEM = new RegExp(`^\\s*[-*]\\s+(?:\\[[ xX]\\]\\s+)?\\**(${CASE_ID})\\**(?=[\\s:—]|$)(.*)$`)
const SHORT_ID = /^T-[UI]-\d{2,3}$/
const HEADING = /^#{1,6}\s+(\d+(?:\.\d+)*)\.?\s/
// A requirement ID, with any run of its sub-items: `REQ-008.1–3, .5` is REQ-008.1, .2, .3 and .5.
// `S2 REQ-006` is sub-phase 2's REQ-006 and keeps its `S2 ` prefix.
const REQ_RUN = /(?:\bS\d+ )?\bREQ-[\w.-]*\w(?:\s*–\s*\d+)?(?:\s*,\s*\.\d+(?:\s*[–-]\s*\d+)?)*/g
const SUB_ITEMS = /^(REQ-[\w.-]*?)\.(\d+)(?:\s*[–-]\s*(\d+))?$/

function reqIds(text) {
  const ids = []
  for (const [match] of text.matchAll(REQ_RUN)) {
    const prefix = match.match(/^S\d+ /)?.[0] ?? ''
    const [head, ...tails] = match.slice(prefix.length).split(/\s*,\s*/)
    const lead = head.match(SUB_ITEMS)
    if (!lead) {
      ids.push(prefix + head)
      continue
    }
    const add = (from, to) => {
      if (to === undefined) return ids.push(`${prefix}${lead[1]}.${from}`)
      for (let n = Number(from); n <= Number(to) && n - Number(from) <= 30; n++) ids.push(`${prefix}${lead[1]}.${String(n).padStart(from.length, '0')}`)
    }
    add(lead[2], lead[3])
    for (const tail of tails) {
      const item = tail.match(/^\.(\d+)(?:\s*[–-]\s*(\d+))?$/)
      add(item[1], item[2])
    }
  }
  return [...new Set(ids)]
}
const cellsOf = (line) => line.trim().split(/(?<!\\)\|/).slice(1, -1).map((cell) => cell.trim())
const bare = (cell) => cell.replace(/^[*`]+|[*`]+$/g, '')

/** Case ID → its rows, one entry per plan: { key, section, requirements, cells }. `plans`: key → text. */
export function caseIndex(plans) {
  const index = new Map()
  for (const [key, text] of plans) {
    let section = null
    let headingReqs = []
    const own = new Map()
    const listed = new Map()
    for (const line of text.split(/\r?\n/)) {
      const heading = HEADING.exec(line)
      if (heading) {
        section = heading[1]
        headingReqs = reqIds(line)
        continue
      }
      const item = LIST_ITEM.exec(line)
      if (item && !listed.has(item[1])) {
        const rest = item[2].replace(/^[\s—:–-]+/, '').trim()
        const itemReqs = reqIds(rest)
        listed.set(item[1], { key, section, requirements: itemReqs.length > 0 ? itemReqs : headingReqs, cells: [rest] })
      }
      if (!line.trim().startsWith('|')) continue
      const cells = cellsOf(line)
      const id = bare(cells[0] ?? '')
      if (!ROW_ID.test(id)) continue
      // A table that lists two Test → Requirement pairs a line: this case's part ends at the next ID.
      const next = cells.findIndex((cell, at) => at > 0 && ROW_ID.test(bare(cell)))
      const rest = cells.slice(1, next < 0 ? undefined : next)
      const rowReqs = reqIds(rest.join(' '))
      const entry = own.get(id)
      if (entry) {
        entry.requirements = [...new Set([...entry.requirements, ...rowReqs])]
        continue
      }
      own.set(id, { key, section, requirements: rowReqs.length > 0 ? rowReqs : headingReqs, cells: rest })
    }
    // A checklist item defines a case only where the plan has no table row for it.
    for (const [id, entry] of listed) if (!own.has(id)) own.set(id, entry)
    for (const [id, entry] of own) {
      if (!index.has(id)) index.set(id, [])
      index.get(id).push(entry)
    }
  }
  return index
}

/**
 * The plan case for an ID used in `file` (relative to the app folder): the entry, or
 * { candidates } when nothing positive picks one, or { missing: true }.
 */
export function resolveCase(id, file, index, { headerKeys = [] } = {}) {
  const entries = index.get(id)
  if (!entries) return { missing: true }
  const pick = (list) => (list.length === 1 ? list[0] : null)
  const named = pick(entries.filter((entry) => headerKeys.includes(entry.key)))
  if (named) return named
  // The whole path, from the app folder or with a leading `cate/`, not a longer path ending in it.
  const mentions = new RegExp(`(?:^|[\\s\`'"(]|(?<![\\w.-])cate/)${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=[\\s\`'"),:;]|$)`)
  const byFile = pick(entries.filter((entry) => entry.cells.some((cell) => mentions.test(cell))))
  if (byFile) return byFile
  if (!SHORT_ID.test(id) && entries.length === 1) return entries[0]
  return { candidates: entries.map((entry) => entry.key).sort() }
}

/** The plan keys an old-style header names by the plan's file name. `plans`: key → path. */
export function headerPathKeys(source, plans) {
  const header = []
  for (const line of source.split(/\r?\n/)) {
    if (!/^\s*\/\//.test(line)) break
    header.push(line)
  }
  const text = header.join('\n')
  return [...plans].filter(([, file]) => text.includes(path.basename(String(file)))).map(([key]) => key)
}

const sectionParts = (section) => section.split('.').map(Number)
const bySection = (a, b) => {
  const [x, y] = [sectionParts(a), sectionParts(b)]
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? -1) !== (y[i] ?? -1)) return (x[i] ?? -1) - (y[i] ?? -1)
  return 0
}

/** The standard header plan line for resolved cases ({ key, section }), plans in first-seen order. */
export function planLine(cases) {
  const sections = new Map()
  for (const { key, section } of cases) {
    if (!sections.has(key)) sections.set(key, new Set())
    if (section) sections.get(key).add(section)
  }
  const parts = []
  for (const [key, set] of sections) {
    let list = [...set].sort(bySection)
    if (list.length > 2) {
      const split = list.map((section) => section.split('.'))
      const common = []
      for (let i = 0; split.every((parts) => parts.length > i + 1 && parts[i] === split[0][i]); i++) common.push(split[0][i])
      // A top-level section alone (§4) is too broad to point anyone at the cases.
      if (common.length > 1) list = [common.join('.')]
    }
    parts.push(...list.map((section) => `${key} §${section}`))
  }
  return `${sections.size > 1 ? 'Test Plans' : 'Test Plan'}: ${parts.join(', ')}`
}

/**
 * What a reviewer needs to write a test's requirement statement: each case it proves (its
 * title ID and `Covers:` IDs) with the plan row, and each requirement those cases name with
 * its text and hash (the hash a confirmed statement's register record carries).
 * `requirementText(key, id)` gives the requirement's section of the plan's Requirements, or null.
 */
export function requirementContext(carrier, file, index, { headerKeys = [], requirementText, otherPlan = () => null }) {
  const cases = []
  const requirements = new Map()
  for (const id of [carrier.id, ...carrier.covers].filter(Boolean)) {
    const found = resolveCase(id, file, index, { headerKeys })
    if (!found.key) {
      cases.push({ id, ...found })
      continue
    }
    cases.push({ id, plan: found.key, section: found.section, row: found.cells })
    // A design-gap case (no REQ) is confirmed against the Design Gaps entry its row cites.
    for (const requirement of [...found.requirements, ...gapIds(found.cells.join(' '))]) {
      const cited = requirement.match(/^S(\d+) (.+)$/)
      const key = cited ? otherPlan(found.key, Number(cited[1])) : found.key
      const id = cited ? cited[2] : requirement
      const at = key ? `${key}|${id}` : `${found.key}|${requirement}`
      if (requirements.has(at)) continue
      const text = key && (requirementText(key, id) ?? criterionText(key, id, requirementText))
      requirements.set(at, !text ? { id: key ? id : requirement, plan: key ?? found.key, missing: true }
        : { id, plan: key, hash: contentHash(text).slice(0, 12), text })
    }
  }
  return { file, line: carrier.line, title: carrier.title, statement: carrier.statement, cases, requirements: [...requirements.values()] }
}

const DESIGN_GAP = /\bDGAP-\d+\b/g
const gapIds = (text) => [...new Set(text.match(DESIGN_GAP) ?? [])]

/** A Design Gaps entry: its `### DGAP-NNN: …` (or `DGAP-NNN — …`) heading to the next heading of its level or above, or null. */
export function gapSection(text, id) {
  const lines = text.split(/\r?\n/)
  const start = lines.findIndex((line) => new RegExp(`^#{1,6}\\s+\\**${id}\\**(?::|\\s+[—–-]\\s)`).test(line))
  if (start < 0) return null
  const level = lines[start].match(/^#+/)[0].length
  const end = lines.findIndex((line, i) => i > start && new RegExp(`^#{1,${level}}\\s`).test(line))
  return lines.slice(start, end < 0 ? lines.length : end).join('\n').trim()
}

/**
 * The Design Gaps document of the plan at `planFile`: plans carry no link to it, so its sibling
 * (`X Test Plan.md` → `X Design Gaps.md`), else the one `type: design_gaps` document in the
 * plan's folder; null when there is none or more than one. `list(dir)` names a folder's files.
 */
export function designGapsFile(planFile, { list, read }) {
  const dir = path.dirname(planFile)
  const names = list(dir)
  const isRegister = (name) => /^type:\s*['"]?design_gaps['"]?\s*$/m.test(read(path.join(dir, name)) ?? '')
  const sibling = path.basename(planFile).replace(/ Test Plan\.md$/, ' Design Gaps.md')
  if (sibling !== path.basename(planFile) && names.includes(sibling) && isRegister(sibling)) return path.join(dir, sibling)
  const registers = names.filter((name) => name.endsWith('.md') && isRegister(name))
  return registers.length === 1 ? path.join(dir, registers[0]) : null
}

/**
 * `requirementText(key, id)` for the commands: a REQ's section of the plan's Requirements, or a
 * DGAP's entry in the plan's Design Gaps. `plans`: key → plan path; `readRequirements(planPath)`.
 */
export function planTextReader({ plans, readRequirements, readFile, listDir }) {
  const gapDocs = new Map()
  const gapsOf = (planFile) => {
    if (!gapDocs.has(planFile)) {
      const file = designGapsFile(planFile, { list: listDir, read: readFile })
      gapDocs.set(planFile, file ? readFile(file) : null)
    }
    return gapDocs.get(planFile)
  }
  return (key, id) => {
    const planFile = plans.get(key)
    if (!planFile) return null
    if (id.startsWith('DGAP-')) {
      const gaps = gapsOf(String(planFile))
      return gaps ? gapSection(gaps, id) : null
    }
    return requirementSection(readRequirements(planFile), id)
  }
}

const STATEMENT_IDS = /^Requirement(?: \(draft\))?: ((?:REQ|INV|DGAP)-[\w.-]+(?:, (?:REQ|INV|DGAP)-[\w.-]+)*): /

/** The requirement IDs a statement names before its text. */
export function statementIds(statement) {
  return STATEMENT_IDS.exec(statement ?? '')?.[1].split(', ') ?? []
}

/**
 * The register records of a confirmed statement: one { line, id, hash } per ID it names, the
 * hash from the plan of the case it proves (as requirementContext gives it); { line, id, problem }
 * for an ID its case's row doesn't cite (that statement stays a draft: standard §5). `line` is the test's (or describe's) line.
 */
export function statementRecords(carrier, file, index, options) {
  const context = requirementContext(carrier, file, index, options)
  const casePlans = [...new Set(context.cases.map((item) => item.plan).filter(Boolean))]
  return statementIds(carrier.statement).map((id) => {
    const hashes = [...new Set(context.requirements.filter((item) => item.id === id && item.hash).map((item) => item.hash))]
    if (hashes.length === 1) return { line: carrier.line, id, hash: hashes[0] }
    return { line: carrier.line, id, problem: hashes.length === 0 ? `not cited by the row of its case (${casePlans.join(', ') || 'unresolved'})` : `defined differently by its cases' plans (${casePlans.join(', ')})` }
  })
}

/** Register record lines for statementRecords' output, and the IDs that had none. */
export function formatRecords(file, records) {
  return {
    records: records.filter((record) => record.hash).map(({ line, id, hash }) => `Requirement: ${file}:${line} ${id} ${hash}`),
    problems: records.filter((record) => record.problem).map(({ line, id, problem }) => `${file}:${line} ${id}: ${problem}`),
  }
}

/**
 * The current hash of each confirmed record's requirement, keyed `<line>|<id>`: from the plan
 * of the case the test on that line proves, so two plans that define one ID don't hide a
 * change. A record with no test on its line falls back to the one header plan defining the ID.
 */
export function currentRequirementHashes({ file, source, records, index, headerKeys = [], requirementText, otherPlan = () => null }) {
  const hashes = new Map()
  const carriers = new Map(testCarriers(source, file).map((carrier) => [carrier.line, carrier]))
  for (const { line, id } of records) {
    const carrier = carriers.get(line)
    if (carrier) {
      const found = statementRecords(carrier, file, index, { headerKeys, requirementText, otherPlan }).find((record) => record.id === id && record.hash)
      if (found) hashes.set(`${line}|${id}`, found.hash)
      continue
    }
    const texts = headerKeys.map((key) => requirementText(key, id)).filter(Boolean)
    if (texts.length === 1) hashes.set(`${line}|${id}`, contentHash(texts[0]).slice(0, 12))
  }
  return hashes
}

/**
 * The plan of sub-phase `n` beside the sub-phase that holds plan `key` (folders named
 * `subphase-<n>-…` in one phase folder), or null. `plans`: key → plan file path.
 */
export function subPhasePlan(plans, key, n) {
  const from = String(plans.get(key) ?? '').split('/')
  const at = from.findIndex((part) => /^subphase-\d+-/.test(part))
  if (at < 0) return null
  const phase = from.slice(0, at).join('/')
  for (const [other, file] of plans) {
    const parts = String(file).split('/')
    if (parts.slice(0, at).join('/') === phase && new RegExp(`^subphase-${n}-`).test(parts[at] ?? '')) return other
  }
  return null
}

/**
 * A sub-item such as REQ-008.2 with no section of its own: the parent requirement's heading and
 * its numbered acceptance criterion 2 (wrapped lines joined), or null.
 */
function criterionText(key, id, requirementText) {
  const sub = id.match(/^(REQ-[\w.-]+)\.(\d+)$/)
  const parent = sub && requirementText(key, sub[1])
  if (!parent) return null
  const lines = parent.split('\n')
  const criteria = lines.findIndex((line) => /acceptance criteria/i.test(line))
  const start = lines.findIndex((line, i) => i > criteria && new RegExp(`^\\s*${Number(sub[2])}[.)]\\s`).test(line))
  if (start < 0) return null
  const item = [lines[start].trim()]
  for (const line of lines.slice(start + 1)) {
    if (!/^\s{2,}\S/.test(line)) break
    item.push(line.trim())
  }
  return `${lines[0].trim()}\n${item.join(' ')}`
}

const DIRECTIVE_LINE = /^\s*(?:\/\/\s*(?:@vitest-environment\b|eslint-|global\s|ts-(?:check|nocheck))|\/\*.*\*\/\s*$)/
const PLAN_LINE = /^\/\/\s*Test Plans?\b/
// An old-style line with nothing but the citation: sections, the plan's path, or both.
const OLD_CITATION = /^\/\/ Test Plans?(?: §[\w.]+(?:, ?§[\w.]+)*)?:?(?: [^§:]*? Test Plan\.md(?: §[\w.]+(?:, ?§[\w.]+)*)?)?\.?\s*$/
const CONTINUATION = /^\/\/\s{2,}\S/
const PATH_ONLY = /^\/\/\s*(?:\.\.\/)*docs\/[^§:]*? Test Plan\.md\.?\s*$/

/**
 * The source with `line` (a standard plan line) in its header: { source, action } where action
 * is insert, replace or same; or { problem } when the header's plan line needs a hand edit.
 */
export function withPlanLine(source, line) {
  const lines = source.split('\n')
  let start = 0
  while (start < lines.length && DIRECTIVE_LINE.test(lines[start])) start++
  let end = start
  while (end < lines.length && /^\s*\/\//.test(lines[end])) end++
  const plans = lines.slice(start, end).map((text, i) => [text.trim(), start + i]).filter(([text]) => PLAN_LINE.test(text))
  const wanted = `// ${line}`
  if (plans.length === 0) {
    if (/Test Plan\b/.test(lines.slice(start, end).join('\n'))) return { problem: 'the header cites a plan in its prose: edit it by hand' }
    // At the end of the header, so a wrapped first sentence is never split.
    lines.splice(end, 0, wanted)
    return { source: lines.join('\n'), action: 'insert' }
  }
  const [[text, at]] = plans
  const bare = text.replace(/^\/\/\s*/, '')
  if (plans.length === 1 && PLAN_LINE_SHAPE.test(bare)) {
    if (bare.trim() === line) return { source, action: 'same' }
    const names = (plan) => plan.replace(/^Test Plans?: /, '').trim()
    return { problem: `the header names ${names(bare)}; the cases resolve to ${names(line)}` }
  }
  // The plan's path may sit alone on the next line; any other continuation needs a hand edit.
  const pathBelow = PATH_ONLY.test(lines[at + 1]?.trim() ?? '')
  if (plans.length > 1 || !OLD_CITATION.test(text) || (!pathBelow && CONTINUATION.test(lines[at + 1] ?? ''))) {
    return { problem: 'the plan line holds more than the citation: edit it by hand' }
  }
  lines.splice(at, pathBelow ? 2 : 1, wanted)
  return { source: lines.join('\n'), action: 'replace' }
}
