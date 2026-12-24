// Rule hooks (§3.5.2, level 2): rules the contract can't say, such as "a milestone's project must
// be on the board" or "only a book that's been read has a rating". An extension supplies them in
// sources/<source>.rules.mjs:
//
//   export default [
//     { field: 'project', problem: 'not a project on the board',
//       test: (row, { rows }) => rows.projects.some(p => p.id.toLowerCase() === String(row.fields.project).toLowerCase()) },
//   ]
//
// A rule only ever reports problems; it can't write. `rows` holds every source's rows, so a rule
// can look at another source. CoOperate adds a source's rule problems to its check, so a bad value
// typed in another app shows as a row with problems. And on every write, to any source, it runs
// every source's rules on what the sources would hold, on the copy before the swap. Removing a
// project then can't leave its milestones pointing at nothing. As with the contract, only new
// problems block a write.
import { parse } from './records-connector.mjs'

// The rows a source would hold. Every engine hands verify the copy's rows as read() would return
// them, so rows that share an id, or have none, are each judged on their own. Only a connector
// that doesn't is judged from its snapshot: file engines snapshot each row's fields as JSON, own
// records each record file's text, read as the records connector reads it (CRLF included).
function rowsOf(snapshot, records, kind, given) {
  if (given) return given.filter(r => !records || r.kind === kind).map(r => ({ ...r, fields: { ...r.fields } }))
  return Object.entries(snapshot).map(([id, v]) => {
    if (!records) return { id, fields: JSON.parse(v) }
    let front = {}; try { front = parse(v).front } catch {}
    const { kind: k, id: _i, created, updated, updatedBy, ...fields } = front
    return { id, kind: k, fields }
  }).filter(r => !records || r.kind === kind)
}

// Another source's planned steps, applied to its rows in memory.
const same = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase()
function applySteps(rows, steps, identifier) {
  let out = rows.map(r => ({ ...r, fields: { ...r.fields } }))
  for (const s of steps) {
    if (s.op === 'add') out.push({ id: s.id ?? (identifier ? s.fields[identifier] : '(new)'), fields: { ...s.fields } })
    if (s.op === 'set') out = out.map(r => same(r.id, s.id) ? { ...r, fields: { ...r.fields, ...s.fields } } : r)
    if (s.op === 'remove') out = out.filter(r => !same(r.id, s.id))
  }
  return out
}

const key = (p) => JSON.stringify([p.source, String(p.id), p.field ?? null, p.problem])

// Wraps every source that has rules, or that another source's rules may look at: all of them.
// `rulesOf` maps a source name to its rules. Each wrapped connector keeps the plain one as `raw`.
export function withRules(sources, rulesOf) {
  const raw = { ...sources }
  const readOf = async (n, c) => (c.spec().kind === 'records' ? c.read({ kind: n }) : c.read())
  const allRows = async (name, override) => {
    const out = {}
    for (const [n, c] of Object.entries(raw)) out[n] = n === name && override ? override : await readOf(n, c)
    return out
  }
  const run = (rows, only) => {
    const problems = []
    for (const [n, rules] of Object.entries(rulesOf)) {
      if (only && n !== only) continue
      for (const row of rows[n] ?? []) for (const r of rules) {
        // A rule is a plain test that answers at once. One that's async, or that throws, is the
        // rule's own mistake: it's reported as a problem saying so, never taken as a pass.
        let ok, why = r.problem
        try { ok = r.test(row, { rows }) } catch (e) { ok = false; why = `the rule "${r.problem}" failed: ${e.message}` }
        if (ok && typeof ok.then === 'function') { ok = false; why = `the rule "${r.problem}" is async; rules must answer at once` }
        if (ok !== true) problems.push({ source: n, id: row.id, ...(r.field ? { field: r.field } : {}), problem: why })
      }
    }
    return problems
  }
  const wrapped = {}
  for (const [name, c] of Object.entries(raw)) {
    const records = c.spec().kind === 'records'
    wrapped[name] = {
      ...c,
      raw: c,
      // The contract's problems, then this source's rules'.
      async check(...a) { return [...await c.check(...a), ...run(await allRows(), name).map(({ source, ...p }) => p)] },
      async write(plan, opts = {}) { return (await this.prepare(plan, opts)).commit() },
      async prepare(plan, opts = {}) {
        const before = new Set(run(await allRows()).map(key))
        const go = c.prepare ? c.prepare.bind(c) : async (p, o) => ({ commit: () => c.write(p, o), discard() {} })
        return go(plan, {
          ...opts,
          verify: async (after, ids, extra = {}) => {
            // The rules judge the action's whole plan: this source as its copy holds it, and every
            // other source with the action's steps for it applied. Removing a habit and its ticks
            // in one action is then fine, whichever is written first.
            const rows = await allRows(name, rowsOf(after, records, name, extra.rows))
            for (const [n, steps] of Object.entries(opts.plan ?? {})) if (n !== name && rows[n]) rows[n] = applySteps(rows[n], steps, raw[n].spec().identifier)
            const broken = run(rows).filter(p => !before.has(key(p)))
            if (broken.length) throw Object.assign(new Error('The change would break the extension\'s rules.'), { code: 'contract', details: broken })
            if (opts.verify) await opts.verify(after, ids, extra)
          },
        })
      },
    }
  }
  return wrapped
}
