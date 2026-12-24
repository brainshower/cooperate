// The action runner: what CoOperate does around every action, whoever calls it (§3.8).
// 1. Check the inputs against the action schema (§3.8.1.5): a usage error, before anything runs.
// 2. Run the action. An action never writes: it returns { plan, result }, a plan of changes per
//    data source and what to report. So --dry-run is free, and the plan is the "intended change".
// 3. Apply each plan through that source's connector, then check that exactly the planned records
//    changed and nothing else (§3.6).
export class ActionError extends Error {
  constructor(code, message, details) { super(message); this.code = code; this.details = details }
}
// A data source's own error reaches the caller with its code.
const coded = (e) => e instanceof ActionError || !e.code ? e : new ActionError(e.code, e.message, e.details)

// A day, written YYYY-MM-DD, that really exists: 2026-02-30 isn't one.
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v

function checkValue(name, decl, v, problems, path = name) {
  const bad = (why) => problems.push(`${path}: ${why}`)
  switch (decl.type) {
    case 'text': case 'markdown': case 'file': if (typeof v !== 'string') bad('must be text'); else if (decl.required && !v.trim()) bad('required'); break
    case 'number':
      if (typeof v !== 'number' || Number.isNaN(v)) { bad('must be a number'); break }
      if (decl.min !== undefined && v < decl.min) bad(`must be at least ${decl.min}`)
      if (decl.max !== undefined && v > decl.max) bad(`must be at most ${decl.max}`)
      if (decl.whole && !Number.isInteger(v)) bad('must be a whole number')
      break
    case 'yesno': if (typeof v !== 'boolean') bad('must be yes or no'); break
    case 'date': if (!isDate(v)) bad('must be a date like 2026-12-01'); break
    case 'choice':
      if (!Array.isArray(decl.allowed)) { bad('has no list of allowed values'); break }
      if (!decl.allowed.includes(v)) bad(`must be one of ${decl.allowed.join(', ')}`)
      break
    case 'record': if ((typeof v !== 'string' && typeof v !== 'number') || !String(v).trim()) bad('must name a record'); break
    case 'list':
      if (!Array.isArray(v)) { bad('must be a list'); break }
      // Each item is checked as an input of the list's type, with the list's own rules: min, max,
      // whole, allowed, required.
      { const { of, ...rules } = decl; v.forEach((x, i) => checkValue(name, { ...rules, type: of }, x, problems, `${path}[${i}]`)) }
      break
    case 'object':
      if (typeof v !== 'object' || v === null || Array.isArray(v)) { bad('must be an object'); break }
      checkInputs(decl.fields, v, problems, path)
      break
    default: bad(`unknown type ${decl.type}`)
  }
}

function checkInputs(decls = {}, input, problems, prefix = '') {
  for (const k of Object.keys(input)) if (!decls[k]) problems.push(`${prefix}${prefix ? '.' : ''}${k}: not an input`)
  for (const [k, d] of Object.entries(decls)) {
    const v = input[k]
    if (v === undefined || v === null) { if (d.required) problems.push(`${prefix}${prefix ? '.' : ''}${k}: required`); continue }
    checkValue(k, d, v, problems, `${prefix}${prefix ? '.' : ''}${k}`)
  }
}

// The clock actions get. An action never calls new Date() itself: it uses ctx.today and ctx.now,
// so the examples run the same on any day, and "today" is the user's day, not UTC's.
export const clock = (now = new Date(), today) => {
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000)
  return { now: now.toISOString(), today: today ?? local.toISOString().slice(0, 10) }
}

export function withDefaults(action, input, ctx = clock()) {
  const out = { ...input }
  for (const [k, d] of Object.entries(action.inputs ?? {})) if (out[k] === undefined && d.default !== undefined) out[k] = d.default === 'today' ? ctx.today : d.default
  return out
}

// When an error CoOperate or an engine raised has a code the action declares in `errors`, the
// user sees the extension's own wording, with the engine's message kept in the details.
export async function runAction(ext, name, rawInput, sources, opts = {}) {
  try { return await run(ext, name, rawInput, sources, opts) }
  catch (e) {
    const declared = ext.schema.actions[name]?.errors?.[e.code]
    if (e instanceof ActionError && declared && !e.fromAction) throw new ActionError(e.code, declared, { ...(e.details ?? {}), engine: e.message })
    throw e
  }
}

async function run(ext, name, rawInput, sources, { dryRun = false, ctx = clock() } = {}) {
  const action = ext.schema.actions[name]
  if (!action) throw new ActionError('not-found', `${ext.schema.id} has no action ${name}`)
  // A choice input can take its values from a source's field, so the input and the contract
  // can't disagree: { "type": "choice", "from": "stock.location" }.
  const inputs = { ...(action.inputs ?? {}) }
  for (const [k, d] of Object.entries(inputs)) {
    if (d.type !== 'choice' || !d.from) continue
    const [src, field] = d.from.split('.')
    const c = sources[src]
    const allowed = (c?.allowed && (await c.allowed())[field]) ?? c?.contract?.fields?.[field]?.allowed
    if (!allowed) throw new ActionError('invalid-input', `${k}: no list of values at ${d.from}`)
    inputs[k] = { ...d, allowed }
  }
  const problems = []
  checkInputs(inputs, rawInput, problems)
  if (problems.length) throw new ActionError('invalid-input', problems.join('; '))
  // A record input names a row in a file source by its identifier: CoOperate checks it's there,
  // ignoring case. Own records have no identifier the user types, so the action finds those.
  // A list of record inputs is checked the same way, each one.
  for (const [k, d] of Object.entries(inputs)) {
    const one = d.type === 'record' ? d : d.type === 'list' && d.of === 'record' ? { ...d, type: 'record' } : null
    if (!one || !one.in || rawInput[k] === undefined || rawInput[k] === null) continue
    const c = sources[one.in]
    if (!c) throw new ActionError('invalid-input', `${k}: unknown source ${one.in}`)
    if (c.spec().kind === 'records') continue
    let rows
    try { rows = await c.read() } catch (e) { throw coded(e) }
    for (const v of d.type === 'list' ? rawInput[k] : [rawInput[k]]) {
      // An engine that matches ids its own way, such as ISBNs with or without hyphens, is asked.
      const found = c.find ? await c.find(v) : rows.some(r => String(r.id).trim().toLowerCase() === String(v).trim().toLowerCase())
      if (!found) throw new ActionError('not-found', `There's no ${v} in ${one.in}.`)
    }
  }
  const input = withDefaults(action, rawInput, ctx)
  const read = Object.fromEntries(Object.entries(sources).map(([k, c]) => [k, c]))
  // Nothing may change a source behind CoOperate's back while the action runs, read actions
  // included: every source is snapshotted before the action and compared after it.
  const snapAll = async () => Object.fromEntries(await Promise.all(Object.entries(sources).map(async ([k, c]) => { try { return [k, JSON.stringify(await c.snapshot())] } catch (e) { return [k, `error:${e.code ?? e.message}`] } })))
  const untouched = await snapAll()
  // A data source's own error, such as a file that doesn't parse, reaches the caller with its code.
  let out
  try { out = await ext.code[name](input, read, ctx) } catch (e) { if (e instanceof ActionError) { e.fromAction = true; throw e } throw coded(e) }
  const afterAction = await snapAll()
  const behind = Object.keys(untouched).filter(k => untouched[k] !== afterAction[k])
  if (behind.length) throw new ActionError('changed-outside', `${name} changed ${behind.join(', ')} itself instead of returning a plan. Nothing it planned was written.`, { sources: behind })
  const { plan = {}, result } = out ?? {}
  // The plan's shape: source → a list of steps. Anything else is a mistake, never skipped.
  if (typeof plan !== 'object' || plan === null || Array.isArray(plan)) throw new ActionError('invalid-plan', `${name} returned a plan that isn't an object of sources`)
  for (const [s, steps] of Object.entries(plan)) {
    if (!Array.isArray(steps)) throw new ActionError('invalid-plan', `${name}: the plan for ${s} isn't a list of steps`)
    for (const st of steps) if (!st || !['add', 'set', 'remove'].includes(st.op)) throw new ActionError('invalid-plan', `${name}: a step for ${s} has no op add, set or remove`)
  }
  if (dryRun) return { ok: true, action: name, result, plan, changed: [] }
  if (action.access === 'read' && Object.values(plan).some(p => p.length)) throw new ActionError('read-only', `${name} is a read action but planned writes`)
  for (const s of Object.keys(plan)) if (plan[s].length && !(action.uses ?? []).includes(s)) throw new ActionError('invalid-plan', `${name} wrote to ${s}, which it doesn't declare in uses`)
  for (const s of Object.keys(plan)) if (plan[s].length && !sources[s]) throw new ActionError('invalid-plan', `${name} wrote to ${s}, which isn't connected`)

  // One step per source: prepare its copy, check it, and later swap it in.
  const key = (p) => JSON.stringify([p.id, p.field, p.problem])
  async function stage(source, steps) {
    const c = sources[source]
    // For own records, the plan's key is the record kind, so an add needn't repeat it.
    // A set or remove names a record of that kind; the connector refuses one of another kind.
    if (c.spec().kind === 'records') for (const s of steps) if (!s.kind) s.kind = source
    const before = await c.snapshot()
    const problemsBefore = new Set((await c.check()).map(key))
    // Exactly the intended change, checked on the copy before it replaces anything: the records
    // that differ are the ones the plan names. Every engine calls this just before its swap.
    const setOnly = new Set(steps.filter(s => s.op === 'set').map(s => String(s.id).toLowerCase()))
    const st = { source, c, verified: null, problemsBefore }
    const verify = (after, ids) => {
      // CoOperate keeps its own copy of what it checked, so nothing the engine does later can change it.
      st.verified = { ...after }
      const differ = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(id => before[id] !== after[id])
      const unplanned = differ.filter(id => !ids.includes(id))
      // A set that gives a field the value it already has changes nothing, and that's fine.
      // A set by row position names no id, so its unchanged row can't be told apart: allow it.
      const byRow = steps.some(s => s.op === 'set' && s.row !== undefined)
      const missing = byRow ? [] : ids.filter(id => !differ.includes(id) && !setOnly.has(String(id).toLowerCase()))
      if (unplanned.length || missing.length) throw new ActionError('check-failed', `${source}: changed ${unplanned.join(', ') || '-'} not in the plan; planned ${missing.join(', ') || '-'} not changed`)
    }
    const opts = { verify, plan, today: ctx.today }
    // An engine that can prepare its copy without swapping it in does so; one that can't writes
    // when it's committed.
    try { st.prepared = c.prepare ? await c.prepare(steps, opts) : { commit: () => c.write(steps, opts), discard() {} } } catch (e) { throw coded(e) }
    return st
  }
  async function land(st) {
    let r
    try { r = await st.prepared.commit() } catch (e) { throw coded(e) }
    // Swapped in: from here on, any failure puts this source back too.
    st.restore = r?.restore; landedSoFar.push(st)
    // What landed must be exactly what was checked: an engine that skipped the check, or wrote
    // anything after it, is caught here.
    const landed = await st.c.snapshot()
    const differ = [...new Set([...Object.keys(landed), ...Object.keys(st.verified ?? {})])].filter(id => landed[id] !== st.verified?.[id])
    if (!st.verified || differ.length) throw new ActionError('check-failed', `${st.source}: ${st.verified ? `what was written differs from what was checked (${differ.join(', ')})` : 'the write was never checked'}`)
    // The engines check the contract on the copy too. This second look, after the swap, should
    // never find anything; if it does, an engine is wrong.
    const broken = (await st.c.check()).filter(p => !st.problemsBefore.has(key(p)))
    if (broken.length) throw new ActionError('contract', `${st.source} breaks its contract after the write`, broken)
    return r?.changed ?? []
  }

  // All or nothing (2026-11-25). Sources on different files are all prepared and checked
  // before any is swapped in. Sources that share a file, such as two tables in one workbook, are
  // prepared and swapped one after another, each against the file as it then is. If anything fails
  // after a swap, every source already swapped is put back.
  const where = (s) => { const sp = sources[s].spec(); return sp.target ?? sp.path ?? `${sp.kind}:${sp.file ?? s}` }
  const order = Object.keys(plan).filter(s => plan[s].length)
  const shared = new Set(order.filter(s => order.filter(t => where(t) === where(s)).length > 1))
  const changed = []; const landedSoFar = []; const pending = []
  try {
    for (const s of order.filter(s => !shared.has(s))) pending.push(await stage(s, plan[s]))
    // A prepared copy leaves `pending` only once it's swapped in, so a failure throws away every
    // copy not yet swapped in, and none is left beside the user's file.
    while (pending.length) { const st = pending[0]; const ids = await land(st); pending.shift(); changed.push(...ids.map(id => `${st.source}:${id}`)) }
    for (const s of order.filter(s => shared.has(s))) { const st = await stage(s, plan[s]); pending.push(st); const ids = await land(st); pending.shift(); changed.push(...ids.map(id => `${s}:${id}`)) }
  } catch (e) {
    for (const st of pending) if (!landedSoFar.includes(st)) { try { st.prepared?.discard?.() } catch {} }
    const notBack = []
    for (const st of landedSoFar.reverse()) { try { if (st.restore) await st.restore(); else notBack.push(st.source) } catch { notBack.push(st.source) } }
    const err = coded(e)
    if (err instanceof ActionError && landedSoFar.length) err.details = { ...(err.details ?? {}), putBack: landedSoFar.map(s => s.source).filter(s => !notBack.includes(s)), notPutBack: notBack }
    throw err
  }
  // Undo, for CoOperate's "Undo" (§3.7): puts every source back as it was, in reverse order, as
  // long as nothing else has changed them since.
  const undo = async () => { for (const st of [...landedSoFar].reverse()) { if (!st.restore) throw new ActionError('cant-undo', `${st.source} can't be put back`); await st.restore() } }
  return { ok: true, action: name, result, changed, undo }
}
