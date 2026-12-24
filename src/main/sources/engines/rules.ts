import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { executeRuleModule } from '../../actions/actionModule'
import { SourceError } from '../fileSafety'
import { englishT } from '../../../shared/i18n'

export interface RuleRow {
  id: string | number | null
  row?: number
  kind?: string
  fields: Record<string, unknown>
}
type Rows = Record<string, RuleRow[]>
interface Problem { source: string; id: RuleRow['id']; field?: string; problem: string }
export interface Rule { field?: string; problem: string; test(row: RuleRow, ctx: { rows: Rows }): unknown }
type Run = (rows: Rows, only?: string) => Promise<Problem[]> | Problem[]

/** The messages `evaluateRules` gives, resolved in the host: the extension realm has no i18n.
 *  Each keeps its `{{problem}}` and `{{detail}}` placeholders for the realm to fill. */
export interface RuleText { async: string; failed: string }
export function ruleText(): RuleText {
  return { async: englishT('engines:rules.async', { problem: '{{problem}}' }), failed: englishT('engines:rules.failed', { problem: '{{problem}}', detail: '{{detail}}' }) }
}

/** This function also runs inside the isolated extension realm. Keep it self-contained: there it
 *  is given `text` (see `evaluateRulesProgram`); without it the host's resolves the messages. */
export function evaluateRules(source: string, rules: Rule[], rows: Rows, text?: RuleText): Problem[] {
  const problems: Problem[] = []
  for (const row of rows[source] ?? []) for (const rule of rules) {
    let reason = rule.problem
    let result: unknown
    try {
      result = rule.test(row, { rows })
      if (result && typeof result === 'object' && 'then' in result) reason = (text ?? ruleText()).async.split('{{problem}}').join(rule.problem)
    } catch (error) {
      reason = (text ?? ruleText()).failed.replace(/\{\{(problem|detail)\}\}/g, (_, name) => name === 'problem' ? rule.problem : error instanceof Error ? error.message : String(error))
    }
    if (result !== true) problems.push({ source, id: row.id, ...(rule.field && { field: rule.field }), problem: reason })
  }
  return problems
}

interface Step { op: 'add' | 'set' | 'remove'; id?: string | number; row?: number; fields?: Record<string, unknown> }
interface Options {
  verify?(after: Record<string, string>, ids: string[], extra: { rows: RuleRow[] }): Promise<void> | void
  plan?: Record<string, Step[]>
}
interface Prepared { commit(...args: unknown[]): unknown; discard(): void }
interface RuleSource {
  spec(): { kind?: string; identifier?: string }
  read(...args: unknown[]): RuleRow[] | Promise<RuleRow[]>
  check(...args: unknown[]): unknown[] | Promise<unknown[]>
  prepare(steps: Step[], options?: Options): Promise<Prepared>
}
function projected(rows: RuleRow[], steps: Step[], identifier?: string) {
  let result = rows.map(r => ({ ...r, fields: { ...r.fields } }))
  for (const step of steps) {
    const matches = (r: RuleRow) => step.row !== undefined ? r.row === step.row : String(r.id ?? '').trim().toLowerCase() === String(step.id ?? '').trim().toLowerCase()
    if (step.op === 'add') {
      const id = step.id ?? (identifier && step.fields?.[identifier]) ?? '(new)'
      result.push({ id: typeof id === 'number' ? id : String(id), fields: { ...step.fields } })
    } else if (step.op === 'remove') result = result.filter(r => !matches(r))
    else result = result.map(r => matches(r) ? { ...r, fields: { ...r.fields, ...step.fields } } : r)
  }
  return result
}

export function withRuleChecks(sources: Record<string, RuleSource>, run: Run) {
  const rowsOf = async () => Object.fromEntries(await Promise.all(Object.entries(sources).map(async ([id, source]) =>
    [id, await source.read(...(source.spec().kind === 'records' ? [{ kind: id }] : []))] as const)))
  // A problem with the value of the field it names, where one row has its id: a new value with the
  // same problem is a new problem.
  const key = (p: Problem, value?: string) => JSON.stringify([p.source, p.id, p.field, p.problem, value])
  const valuesIn = (rows: Rows) => {
    const byId = new Map<string, Map<RuleRow['id'], RuleRow[]>>()
    for (const [source, list] of Object.entries(rows)) {
      const ids = new Map<RuleRow['id'], RuleRow[]>()
      for (const row of list) {
        const same = ids.get(row.id)
        if (same) same.push(row)
        else ids.set(row.id, [row])
      }
      byId.set(source, ids)
    }
    return (p: Problem) => {
      const same = byId.get(p.source)?.get(p.id)
      return same?.length === 1 ? JSON.stringify(same[0].fields[p.field as string]) : undefined
    }
  }
  return Object.fromEntries(Object.entries(sources).map(([id, source]) => {
    const wrapper = { ...source, raw: source,
      async check(...args: unknown[]) { return [...await source.check(...args), ...(await run(await rowsOf(), id)).map(p => ({ id: p.id, ...(p.field && { field: p.field }), problem: p.problem }))] },
      async prepare(steps: Step[], opts: Options = {}) {
        const original = await rowsOf()
        const counts = new Map<string, number>()
        const was = valuesIn(original)
        for (const p of await run(original)) counts.set(key(p, was(p)), (counts.get(key(p, was(p))) ?? 0) + 1)
        return source.prepare(steps, { ...opts, async verify(after, ids, extra) {
          // One own-record store serves several kinds and reports its entire checked copy.
          const rows = source.spec().kind === 'records' ? extra.rows.filter(row => row.kind === id) : extra.rows
          const proposed = { ...original, [id]: rows }
          for (const [other, plan] of Object.entries(opts.plan ?? {})) if (other !== id && proposed[other]) proposed[other] = projected(proposed[other], plan, sources[other].spec().identifier)
          const is = valuesIn(proposed)
          const newProblems = (await run(proposed)).filter(p => {
            // Rows that shared the id before have no one value to compare.
            const known = [key(p, is(p)), key(p)].find(k => counts.get(k))
            if (!known) return true
            counts.set(known, counts.get(known)! - 1)
            return false
          })
          if (newProblems.length) throw new SourceError('contract', { key: 'engines:rules.breaksRules' }, newProblems)
          await opts.verify?.(after, ids, extra)
        } })
      },
      async write(steps: Step[], opts?: Options) { return (await wrapper.prepare(steps, opts)).commit() },
    }
    return [id, wrapper]
  }))
}

/** `evaluateRules` as the realm runs it: with the rule messages already resolved. */
export function evaluateRulesProgram(): string {
  return '(source, rules, rows) => (' + evaluateRules.toString() + ')(source, rules, rows, ' + JSON.stringify(ruleText()) + ')'
}

export function installedRules(folder: string, ids: string[], modules:Record<string,string>={}): Run | undefined {
  const hooks = ids.filter(id => Object.hasOwn(modules,id) || existsSync(join(folder, 'sources', id + '.rules.mjs')))
  if (!hooks.length) return
  return async (rows, only) => (await Promise.all(hooks.filter(id => !only || id === only).map(async source =>
    await executeRuleModule(folder, source, rows, evaluateRulesProgram(),modules[source]) as Problem[]))).flat()
}
