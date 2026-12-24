// The action runner: what CoOperate does around every action, whoever calls it (§3.8).
// 1. Check the inputs against the action schema (§3.8.1.5): a usage error, before anything runs.
// 2. Run the action. An action never writes: it returns { plan, result }, a plan of changes per
//    data source and what to report. So --dry-run is free, and the plan is the "intended change".
// 3. Apply each plan through that source's connector, then check that exactly the planned records
//    changed and nothing else (§3.6).
import { checkInputValues, namedChoices } from '../../shared/actionSchema'
import { withSourceHolds } from '../sources/hold'
import { SourceChange, announceSwap, undoSourceChange } from '../sources/snapshots'
import { canWrite, target } from '../sources/fileSafety'

import { SourceError, sourceText, type SourceMessage } from '../sources/fileSafety'
import type { ActionDeclaration } from '../../shared/actionSchema'
import type { SourceActionWorkspace } from '../sources/snapshots'
import { SourceRestoreError, SourceWriteStopped, type BeforeSourceSwap, type BeforeChildChange } from '../sources/safeWrite'

type Fields = Record<string, unknown>
type Snapshot = Record<string, string>
type MaybeAsync<T> = T | Promise<T>
type Clock = {today:string;now:string}
export interface ActionStep {op:'add'|'remove'|'set'; id?:string|number; row?:number; fields?:Fields; kind?:string; body?:string}
export type ActionPlan = Record<string,ActionStep[]>
interface ActionProblem { id?:unknown; field?:string; problem:string }
interface CommitResult {changed:string[]; restore?:()=>MaybeAsync<void>}
interface Prepared {commit(beforeSwap?: BeforeSourceSwap, beforeChild?: BeforeChildChange): MaybeAsync<CommitResult>; discard(): MaybeAsync<void>}
interface PrepareOptions {verify(after:Snapshot, ids:string[],extra?:{rows:Array<{id:string|number|null;fields:Fields}>}):MaybeAsync<void>; plan:ActionPlan; today:string}
export interface ActionSource {
  spec(): {kind?:string;target?:string;path?:string;file?:string;identifier?:string}
  read(): MaybeAsync<Array<{id:string|number|null;row?:number;fields:Fields}>>
  check(options?:{remember:boolean}): MaybeAsync<ActionProblem[]>
  snapshot(): MaybeAsync<Snapshot>
  prepare?(steps:ActionStep[], options:PrepareOptions): MaybeAsync<Prepared>
  write?(steps:ActionStep[], options:PrepareOptions): MaybeAsync<CommitResult>
  document?():MaybeAsync<unknown>
  allowed?(): MaybeAsync<Record<string,string[]>>
  values?(): MaybeAsync<Fields>
  fileFields?(): MaybeAsync<Fields>
  find?(id:unknown): MaybeAsync<unknown>
  /** Begins (true) or ends (false) a moment in which the source's reads share one look at it. */
  moment?(on:boolean): MaybeAsync<void>
  contract?:{fields?: Record<string,{allowed?:string[]}>}
}
type Sources = Record<string,ActionSource>
export interface ActionOutput {plan?:ActionPlan;result?:unknown}
export interface RunnableExtension {
  /** Only the host can set this for a worker which receives JSON and has no filesystem. */
  isolated?: boolean
  schema: {id:string;actions: Record<string,ActionDeclaration>}
  code: Record<string,(input:Fields,sources:Sources,ctx:Clock)=>MaybeAsync<ActionOutput|undefined>>
}
interface RunOptions {afterLocalCommit?:(reply:ActionSuccess)=>Promise<ActionSuccess>;dryRun?:boolean;ctx?:Clock;workspace?:SourceActionWorkspace;waitMs?:number;waiting?:(path:string)=>void}
export interface ActionSuccess {undoable?:boolean;serverChanges?:string[];message?:string;ok:true;action:string;changed:string[];change?:string;result?:unknown;plan?:ActionPlan;undo?:()=>Promise<void>}
interface Staged { source:string; c:ActionSource; verified:Snapshot|null; problemsBefore:Set<string>; prepared:Prepared; restore?:()=>MaybeAsync<void> }

/** Added to a failure's message once every source already written has been put back (REQ-027). */
export const putBackText = () => sourceText({ key: 'sources:actions.putBack' })
/** Added to a failure's message when some sources already written couldn't be put back. */
export const notRestoredText = (sources: readonly string[]) => sourceText({ key: 'sources:actions.couldNotRestore', params: { sources: sources.join(', ') } })

export class ActionError extends SourceError {
  fromAction = false
  constructor(code:string,message:string|SourceMessage,public details?: Fields | readonly unknown[]) {super(code,message,details)}
}
function coded(error: unknown): Error {
  const e = error as SourceError
  if (e?.code === 'ENOSPC' || e?.code === 'EDQUOT') {
    return new ActionError('write-failed', { key: 'sources:actions.diskFull' })
  }
  return e instanceof ActionError || !e?.code ? e : new ActionError(e.code,e.ref ?? e.message,e.details)
}

/** Reads made of each source at one moment share one look at it, for an engine that can (a
 *  Markdown folder reads every page each time). `end` ends the moment, before anything is swapped. */
async function atOnce(cs:ActionSource[]) {
  const sharing = cs.filter(c => typeof c.moment === 'function')
  await Promise.all(sharing.map(c => c.moment!(true)))
  let ended = false
  return { async end() {
    if (ended) return
    ended = true
    await Promise.all(sharing.map(async c => { try { await c.moment!(false) } catch { /* A connector that is gone has no moment left. */ } }))
  } }
}

// The clock actions get. An action never calls new Date() itself: it uses ctx.today and ctx.now,
// so the examples run the same on any day, and "today" is the user's day, not UTC's.
export const clock = (now = new Date(), today?: string) => {
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000)
  return { now: now.toISOString(), today: today ?? local.toISOString().slice(0, 10) }
}

export function withDefaults(action:ActionDeclaration, input:Fields, ctx = clock()) {
  const out = { ...input }
  for (const [k, d] of Object.entries(action.inputs ?? {})) {
    if (out[k] !== undefined || d.default === undefined) continue
    out[k] = d.type === 'date' && (d.default === 'today' || d.default === 'now') ? ctx[d.default as keyof Clock] : d.default
  }
  return out
}

// When an error CoOperate or an engine raised has a code the action declares in `errors`, the
// user sees the extension's own wording, with the engine's message kept in the details.
export async function runAction(ext:RunnableExtension,name:string,rawInput:Fields,sources:Sources,opts:RunOptions = {}):Promise<ActionSuccess> {
  try {
    if (!opts.workspace) return await run(ext, name, rawInput, sources, opts)
    const { workspace, waitMs, waiting } = opts
    if (name === 'undo') return await undoSourceChange(workspace, String(rawInput.change ?? ''), { waitMs, waiting })
    const action = ext.schema.actions[name]
    const paths = []
    for (const source of action?.uses ?? []) {
      const binding = workspace.bindings[source]
      const connector = sources[source]
      const path = connector?.spec().target
      if (!binding || !path || target(binding.path) !== target(path)) {
        throw new ActionError('source-missing', { key: 'sources:actions.sourceGone', params: { source } })
      }
      if (action.access === 'write' && binding.access === 'read') {
        throw new ActionError('read-only', { key: 'sources:actions.connectedReadOnly', params: { source } })
      }
      paths.push(binding.path)
    }
    return await withSourceHolds(paths, async () => {
      const reply = await run(ext,name,rawInput,sources,opts)
      return opts.afterLocalCommit ? opts.afterLocalCommit(reply) : reply
    }, { waitMs, waiting })
  }
  catch (e) {
    const declared = e instanceof ActionError ? ext.schema.actions[name]?.errors?.[e.code] : undefined
    if (e instanceof ActionError && declared && !e.fromAction) throw new ActionError(e.code, declared, { ...(e.details ?? {}), engine: e.message })
    throw e
  }
}

async function run(ext:RunnableExtension,name:string,rawInput:Fields,sources:Sources,{dryRun=false,ctx=clock(),workspace}:RunOptions={}):Promise<ActionSuccess> {
  const action = ext.schema.actions[name]
  if (!action) throw new ActionError('not-found', { key: 'sources:actions.noAction', params: { extension: ext.schema.id, name } })
  // A choice input can take its values from a source's field, so the input and the contract
  // can't disagree: { "type": "choice", "from": "stock.location" }.
  const inputs = { ...(action.inputs ?? {}) }
  for (const [k, d] of Object.entries(inputs)) {
    if (d.type !== 'choice' || !d.from) continue
    const [src, field] = d.from.split('.')
    const c = sources[src]
    const allowed = (c?.allowed && (await c.allowed())[field]) ?? c?.contract?.fields?.[field]?.allowed
    if (!allowed) throw new ActionError('invalid-input', { key: 'sources:actions.noValueList', params: { input: k, from: d.from } })
    inputs[k] = { ...d, allowed }
  }
  const problems: string[] = []
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) throw new ActionError('invalid-input', { key: 'sources:actions.inputsNotObject' })
  checkInputValues(inputs, rawInput, (path, message) => problems.push(path + ': ' + message))
  if (problems.length) throw new ActionError('invalid-input', problems.join('; '))
  const input = namedChoices(inputs, withDefaults(action, rawInput, ctx))
  // A record input names a row in a file source by its identifier: CoOperate checks it's there,
  // ignoring case. Own records have no identifier the user types, so the action finds those.
  // A list of record inputs is checked the same way, each one.
  for (const [k, d] of Object.entries(inputs)) {
    // Only record inputs (or lists of them) may declare an "in" source at install.
    const source = d.in
    if (!source || input[k] == null) continue
    const c = sources[source]
    if (!c) throw new ActionError('invalid-input', { key: 'sources:actions.unknownSource', params: { input: k, source } })
    if (c.spec().kind === 'records') continue
    let rows
    try { rows = await c.read() } catch (e) { throw coded(e) }
    for (const v of d.type === 'list' ? input[k] as unknown[] : [input[k]]) {
      // An engine that matches ids its own way, such as ISBNs with or without hyphens, is asked.
      const found = c.find ? await c.find(v) : rows.some(r => String(r.id).trim().toLowerCase() === String(v).trim().toLowerCase())
      if (!found) throw new ActionError('not-found', { key: 'sources:actions.notInSource', params: { value: String(v), source } })
    }
  }
  if (workspace && action.access === 'write') {
    for (const source of action.uses) { const binding = workspace.bindings[source]; if (!binding.folder) canWrite(binding.path) }
  }
  // Nothing may change a source behind CoOperate's back while the action runs, read actions
  // included: every source is snapshotted before the action and compared after it.
  const snapAll = async () => Object.fromEntries(await Promise.all(Object.entries(sources).map(async ([k, c]) => { try { return [k, JSON.stringify(await c.snapshot())] } catch (e) { const error=e as SourceError; return [k, `error:${error.code ?? error.message}`] } })))
  const untouched = await snapAll()
  // A data source's own error, such as a file that doesn't parse, reaches the caller with its code.
  let out
  try { out = await ext.code[name](input, sources, ctx) } catch (e) { if (e instanceof ActionError) { e.fromAction = true; throw e } throw coded(e) }
  // From the snapshot after the action until each copy is prepared, nothing is swapped: those
  // reads are one moment (the swap's own check reads the source again).
  const together = await atOnce(Object.values(sources))
  try {
    const afterAction = await snapAll()
    const behind = Object.keys(untouched).filter(k => untouched[k] !== afterAction[k])
    // The installed worker could only read serialized copies. A concurrent change came
    // from outside the action. The file hold retries the full read/plan on fresh bytes.
    if (behind.length && ext.isolated) throw new ActionError('changed-since', { key: 'sources:actions.changedWhileReading' }, { sources: behind })
    if (behind.length) throw new ActionError('changed-outside', { key: 'sources:actions.changedItself', params: { name, sources: behind.join(', ') } }, { sources: behind })
    const { plan = {}, result } = out ?? {}
    // The plan's shape: source → a list of steps. Anything else is a mistake, never skipped.
    if (typeof plan !== 'object' || plan === null || Array.isArray(plan)) throw new ActionError('invalid-plan', { key: 'sources:actions.planNotObject', params: { name } })
    for (const [s, steps] of Object.entries(plan)) {
      if (!Array.isArray(steps)) throw new ActionError('invalid-plan', { key: 'sources:actions.planNotList', params: { name, source: s } })
      for (const st of steps) if (!st || !['add', 'set', 'remove'].includes(st.op)) throw new ActionError('invalid-plan', { key: 'sources:actions.stepNoOp', params: { name, source: s } })
    }
    if (action.access === 'read' && Object.values(plan).some(p => p.length)) throw new ActionError('read-only', { key: 'sources:actions.readPlannedWrites', params: { name } })
    for (const s of Object.keys(plan)) if (plan[s].length && !(action.uses ?? []).includes(s)) throw new ActionError('invalid-plan', { key: 'sources:actions.undeclaredWrite', params: { name, source: s } })
    for (const s of Object.keys(plan)) if (plan[s].length && !sources[s]) throw new ActionError('invalid-plan', { key: 'sources:actions.unconnectedWrite', params: { name, source: s } })

    // One step per source: prepare its copy, check it, and later swap it in.
    const key = (p: ActionProblem, value?: string) => JSON.stringify([p.id, p.field, p.problem, value])
    // The value of the field a problem names, as the record's snapshot holds it: the same problem
    // with a new value is a new problem. An engine whose snapshot isn't its fields has none.
    const heldIn = (snapshot: Snapshot) => (p: ActionProblem) => {
      let record: Fields | null | undefined
      try { record = JSON.parse(snapshot[String(p.id)]) } catch { /* Its snapshot isn't its fields. */ }
      return Array.isArray(record) ? undefined : JSON.stringify(record?.[p.field as string])
    }
    async function stage(source:string,steps:ActionStep[]):Promise<Staged> {
      const c = sources[source]
      // For own records, the plan's key is the record kind, so an add needn't repeat it.
      // A set or remove names a record of that kind; the connector refuses one of another kind.
      if (c.spec().kind === 'records') for (const s of steps) if (!s.kind) s.kind = source
      const before = await c.snapshot()
      const held = heldIn(before)
      const problemsBefore = new Set((await c.check({ remember: false })).map(p => key(p, held(p))))
      // Exactly the intended change, checked on the copy before it replaces anything: the records
      // that differ are the ones the plan names. Every engine calls this just before its swap.
      const setOnly = new Set(steps.filter(s => s.op === 'set').map(s => String(s.id).toLowerCase()))
      let verified:Snapshot|null = null
      const verify = (after:Snapshot, ids:string[]) => {
        // CoOperate keeps its own copy of what it checked, so nothing the engine does later can change it.
        verified = { ...after }
        const differ = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(id => before[id] !== after[id])
        const unplanned = differ.filter(id => !ids.includes(id))
        // A set that gives a field the value it already has changes nothing, and that's fine.
        // A set by row position names no id, so its unchanged row can't be told apart: allow it.
        const byRow = steps.some(s => s.op === 'set' && s.row !== undefined)
        const missing = byRow ? [] : ids.filter(id => !differ.includes(id) && !setOnly.has(String(id).toLowerCase()))
        if (unplanned.length || missing.length) throw new ActionError('check-failed', { key: 'sources:actions.unplannedChange', params: { source, unplanned: unplanned.join(', ') || '-', missing: missing.join(', ') || '-' } })
      }
      const opts = { verify, plan, today: ctx.today }
      // An engine that can prepare its copy without swapping it in does so; one that can't writes
      // when it's committed.
      try {
        let prepared:Prepared
        if (c.prepare) prepared = await c.prepare(steps,opts)
        else if (c.write) {
          const write = c.write.bind(c)
          prepared = {commit:()=>write(steps,opts),discard(){}}
        } else throw new ActionError('read-only', { key: 'sources:actions.sourceReadOnly', params: { source } })
        return {source,c,get verified(){return verified},problemsBefore,prepared}
      } catch (e) {throw coded(e)}
    }
    const written = (source:string) => announceSwap(workspace, workspace?.bindings[source]?.entryId)
    async function land(st:Staged) {
      let r
      let recorded = false
      const record = change?.beforeSwap(st.source)
      try {
        r = await st.prepared.commit(record && ((...args) => {
          record(...args)
          recorded = true
        }), change && ((...args) => {
          change.beforeChild(st.source)(...args)
          recorded = true
        }))
      } catch (e) {
        if (e instanceof SourceRestoreError) { landedSoFar.push(st); written(st.source) }
        // The write worker stopped mid-commit (writeWorker.ts): whatever it swapped is in the journal.
        else if (e instanceof SourceWriteStopped && recorded && change) landedSoFar.push(st)
        throw coded(e)
      }
      // Swapped in: from here on, any failure puts this source back too. The watcher hears it now,
      // before anything slower runs, so CoOperate's own write never looks like an outside edit.
      written(st.source)
      st.restore = r?.restore; landedSoFar.push(st)
      if (record && !recorded) throw new ActionError('check-failed', { key: 'sources:actions.skippedSnapshot', params: { source: st.source } })
      // The landed check reads the source afresh, never the commit's own read after its swaps, so
      // an edit from outside in between is caught. Its snapshot and contract check are one moment.
      const after = await atOnce([st.c])
      try {
        // What landed must be exactly what was checked: an engine that skipped the check, or wrote
        // anything after it, is caught here.
        const landed = await st.c.snapshot()
        const differ = [...new Set([...Object.keys(landed), ...Object.keys(st.verified ?? {})])].filter(id => landed[id] !== st.verified?.[id])
        if (!st.verified || differ.length) throw new ActionError('check-failed', st.verified ? { key: 'sources:actions.writtenDiffers', params: { source: st.source, records: differ.join(', ') } } : { key: 'sources:actions.neverChecked', params: { source: st.source } })
        // The engines check the contract on the copy too. This second look, after the swap, should
        // never find anything; if it does, an engine is wrong.
        const held = heldIn(landed)
        const broken = (await st.c.check({ remember: false })).filter(p => !st.problemsBefore.has(key(p, held(p))) && !st.problemsBefore.has(key(p)))
        if (broken.length) throw new ActionError('contract', { key: 'sources:actions.breaksContract', params: { source: st.source } }, broken)
      } finally { await after.end() }
      return r?.changed ?? []
    }

    // All or nothing (Matt, 2026-11-25). Sources on different files are all prepared and checked
    // before any is swapped in. Sources that share a file, such as two tables in one workbook, are
    // prepared and swapped one after another, each against the file as it then is. If anything fails
    // after a swap, every source already swapped is put back.
    const where = (s:string) => { const sp = sources[s].spec(); return sp.target ?? sp.path ?? `${sp.kind}:${sp.file ?? s}` }
    const order = Object.keys(plan).filter(s => plan[s].length)
    const shared = new Set(order.filter(s => order.filter(t => where(t) === where(s)).length > 1))
    const changed:string[] = []; const landedSoFar:Staged[] = []; const pending:Staged[] = []
    const change = !dryRun && workspace && order.length ? new SourceChange(workspace) : undefined
    let changeId
    try {
      if (dryRun) {
        for (const source of order) {
          const staged = await stage(source, plan[source])
          pending.push(staged)
          if (!staged.verified) throw new ActionError('check-failed', { key: 'sources:actions.dryRunUnchecked', params: { source } })
        }
        await together.end()
        for (const staged of pending) await staged.prepared.discard()
        return { ok: true, action: name, result, plan, changed: [] }
      }
      if (change) await change.probe()
      for (const s of order.filter(s => !shared.has(s))) pending.push(await stage(s, plan[s]))
      await together.end()
      // A prepared copy leaves `pending` only once it's swapped in, so a failure throws away every
      // copy not yet swapped in, and none is left beside the user's file.
      while (pending.length) { const st = pending[0]; const ids = await land(st); pending.shift(); changed.push(...ids.map(id => `${st.source}:${id}`)) }
      for (const s of order.filter(s => shared.has(s))) { const st = await stage(s, plan[s]); pending.push(st); const ids = await land(st); pending.shift(); changed.push(...ids.map(id => `${s}:${id}`)) }
      if (change) changeId = await change.finish()
    } catch (e) {
      for (const st of pending) if (!landedSoFar.includes(st)) { try { await st.prepared?.discard?.() } catch { /* Continue putting back sources already written. */ } }
      let notBack:string[] = []
      const reopened = !change || change.reopen()
      if (!reopened) notBack = landedSoFar.map(st => st.source)
      else for (const st of landedSoFar.reverse()) { try { if (st.restore) { await st.restore(); written(st.source) } else notBack.push(st.source) } catch { notBack.push(st.source) } }
      // What an engine couldn't put back, or says it never wrote, the journal does: each file is
      // looked at as it is on the disk, so a change that is still there is never dropped.
      if (change && reopened) notBack = [...new Set([...notBack.filter(s => !change.recorded(s)), ...change.settle(new Set(landedSoFar.map(st => st.source)))])]
      const err = coded(e)
      if (err instanceof ActionError && (landedSoFar.length || notBack.length)) err.details = { ...(err.details ?? {}), putBack: landedSoFar.map(s => s.source).filter(s => !notBack.includes(s)), notPutBack: notBack }
      if (notBack.length) err.message += ' ' + notRestoredText(notBack)
      else if (landedSoFar.length) err.message += ' ' + putBackText()
      throw err
    }
    if (workspace) {
      change?.prune()
      return { ok: true, action: name, result, changed, ...(changeId && { change: changeId }) }
    }
    // Undo, for CoOperate's "Undo" (§3.7): puts every source back as it was, in reverse order, as
    // long as nothing else has changed them since.
    const undo = async () => { for (const st of [...landedSoFar].reverse()) { if (!st.restore) throw new ActionError('not-undoable', { key: 'sources:actions.cantPutBack', params: { source: st.source } }); await st.restore() } }
    return { ok: true, action: name, result, changed, undo }
  } finally { await together.end() }
}
