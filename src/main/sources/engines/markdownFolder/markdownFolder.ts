import { allowedChoice } from '../../../../shared/choices'
import { isDeepStrictEqual } from 'node:util'
import {discoverRecordFields} from '../recordDiscovery'
import {
  existsSync,
  lstatSync,
  readdirSync,
  realpathSync,
  readFileSync,
  unlinkSync,
} from 'node:fs'
import { basename, join } from 'node:path'
import {
  canWrite,
  discardSourceCopy,
  placeNew,
  readOnce,
  SourceError,
  SourceRestoreError,
  swapper,
  writeSourceCopy,
  type BeforeChildChange,
  type BeforeSourceSwap,
} from '../../safeWrite'
import { fingerprintOf, type SourceMessage } from '../../fileSafety'
import { englishT } from '../../../../shared/i18n'
import { syncPath } from '../../fileMetadata'
import { ABSENT, childState } from '../../folderUndo'
import { readMarkdownFolder, trustedFolderFingerprint, type FolderMember } from '../../folderObservation'
import { displaying, parsedWith } from '../../parsedSources'
import { desktopTrashOperations } from './trash'
import { parseMarkdown, updateMarkdown } from './markdownText'

interface Field {
  key?: string
  type: string
  required?: boolean
  allowed?: unknown[]
  whole?: boolean
  min?: number
  max?: number
  format?: string
  of?: string
}
export interface MarkdownContract {
  identifier: string
  fields: Record<string, Field>
  body?: string | boolean
  format?: string
}
type Fields = Record<string, unknown>
interface Row {
  id: string | null
  row: string
  fields: Fields
}
interface Problem {
  id: string | null
  row: string
  field?: string
  problem: string
}
interface Page {
  metadata: Fields
  file: FolderMember
  row: Row
  issue?: string
  original?: FolderMember
  named?: boolean
  text?: string
}
type Step = { op: 'add' | 'set' | 'remove'; id?: unknown; row?: string; fields?: Fields }
interface Options {
  verify?: (snapshot: Record<string, string>, changed: string[], extra: { rows: Row[] }) => unknown
  tamper?: (tmp: string) => unknown
}
const object = (v: unknown): v is Fields => !!v && typeof v === 'object' && !Array.isArray(v)
const norm = (v: unknown) =>
  String(v ?? '')
    .trim()
    .toLowerCase()
const decode = (bytes: Buffer) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
// A zero is written without a sign, as JSON writes it.
const signless = (v: unknown): unknown => (Object.is(v, -0) ? 0 : Array.isArray(v) ? v.map(signless) : v)
// Values no file can hold: a number that isn't finite, and half of a character (a lone surrogate).
function unholdable(v: unknown): boolean {
  if (Array.isArray(v)) return v.some(unholdable)
  return typeof v === 'number' ? !Number.isFinite(v) : typeof v === 'string' && Buffer.from(v).toString() !== v
}
const stale = () =>
  new SourceError('changed-since', { key: 'engines:markdown.changedSinceRead' })
const bad = (message: SourceMessage) => new SourceError('invalid-plan', message)
const digest = (text: string) => fingerprintOf(Buffer.from(text))
const prefix = (id: string) =>
  id
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '') || 'note'
function nameFor(id: string, taken: Set<string>) {
  let base = prefix(id)
  while (Buffer.byteLength(base) > 180) base = Array.from(base).slice(0, -1).join('')
  for (let n = 1; ; n++) {
    const name = base + (n === 1 ? '' : '-' + n) + '.md'
    if (!taken.has(norm(name))) return name
  }
}

// A choice in another case, such as "shelf a", is the allowed value "Shelf A".
const choice = (f: Field, v: unknown) =>
  f.type === 'choice' && typeof v === 'string' ? (allowedChoice(f.allowed!, v) ?? v) : v
function invalid(f: Field, v: unknown): string | undefined {
  if (v == null || v === '' || (Array.isArray(v) && !v.length)) return f.required ? englishT('engines:shared.required') : undefined
  if (
    f.type === 'number' &&
    (typeof v !== 'number' ||
      !Number.isFinite(v) ||
      (f.whole && !Number.isInteger(v)) ||
      (f.min !== undefined && v < f.min) ||
      (f.max !== undefined && v > f.max))
  )
    return englishT('engines:shared.notValidNumber')
  if (f.type === 'yesno' && typeof v !== 'boolean') return englishT('engines:shared.notYesNo')
  if (
    f.type === 'date' &&
    !(
      typeof v === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(v) &&
      Number.isFinite(Date.parse(v)) &&
      new Date(v).toISOString().startsWith(v)
    )
  )
    return englishT('engines:shared.notADate')
  if (f.type === 'text' && typeof v !== 'string') return englishT('engines:shared.notText')
  if (
    f.type === 'list' &&
    (!Array.isArray(v) ||
      v.some(
        (x) =>
          !['string', 'number', 'boolean'].includes(typeof x) ||
          (f.of !== undefined && typeof x !== (f.of === 'text' ? 'string' : f.of)),
      ))
  )
    return englishT('engines:shared.notListOfValues')
  if (f.allowed && !f.allowed.includes(v)) return englishT('engines:shared.notOneOf', { allowed: f.allowed.join(', ') })
  if (f.format === 'email' && !/^\S+@\S+\.\S+$/.test(String(v))) return englishT('engines:shared.notEmail')
}
export function markdownFolder(folder: string, contract: MarkdownContract, trash = desktopTrashOperations()) {
  const { fields, identifier } = contract
  const body = typeof contract.body === 'string' ? contract.body : contract.body === true ? 'body' : undefined
  if (!object(fields) || !Object.hasOwn(fields, identifier))
    throw new SourceError('contract', { key: 'engines:markdown.identifierUndeclared' })
  const seen = new Set<string>()
  for (const [name, field] of Object.entries(fields)) {
    if (!object(field) || !['text', 'number', 'date', 'choice', 'list', 'yesno'].includes(field.type))
      throw new SourceError('contract', { key: 'engines:markdown.unknownFieldType', params: { field: name } })
    if (field.type === 'choice' && !Array.isArray(field.allowed))
      throw new SourceError('contract', { key: 'engines:markdown.choiceNoAllowed', params: { field: name } })
    if (name === body) continue
    const key = field.key ?? name
    if (!key || seen.has(key))
      throw new SourceError('contract', { key: 'engines:markdown.ownKey' })
    seen.add(key)
  }
  const definitions = body && !Object.hasOwn(fields, body) ? { ...fields, [body]: { type: 'text' } } : fields
  function page(file: FolderMember): Page {
    let text: string | undefined,
      issue = file.issue
    let metadata: Fields = {}
    let values: Fields = {}
    try {
      if (file.bytes) {
        text = decode(file.bytes)
        const p = parseMarkdown(text)
        metadata = p.values
        values = Object.fromEntries(
          Object.entries(definitions).map(([k, f]) => [
            k,
            k === body ? p.body : choice(f, p.values[f.key ?? k] ?? null),
          ]),
        )
      }
    } catch (error) {
      issue = error instanceof Error ? error.message : String(error)
    }
    const raw = values[identifier],
      id = typeof raw === 'string' || typeof raw === 'number' ? String(raw).trim() || null : null
    return { file, original: file, text, issue, metadata, row: { row: file.name, id, fields: values } }
  }
  // One moment of a write (runner.ts): the snapshot after the action, the plan's check and its
  // copy, or the landed snapshot and contract check after the swaps, look at the folder once
  // between them. A swap or a put-back by this connector ends what was seen, so the landed check
  // never reuses the commit's own read; the checks just before a swap always look again.
  let moment: { depth: number; seen?: ReturnType<typeof readMarkdownFolder> } | undefined
  const readFolder = () => {
    if (moment?.seen) return moment.seen
    const state = readMarkdownFolder(folder)
    if (moment) moment.seen = state
    return state
  }
  const open = () => {
    const state = readFolder()
    return { ...state, pages: state.files.map(page) }
  }
  function problems(pages: Page[]): Problem[] {
    const counts = new Map<string, number>()
    for (const p of pages)
      if (p.row.id) {
        const id = norm(p.row.id)
        counts.set(id, (counts.get(id) ?? 0) + 1)
      }
    return pages.flatMap(({ row, issue }) => {
      const { id } = row
      if (issue) return [{ id, row: row.row, problem: issue }]
      const result: Problem[] = []
      for (const [k, f] of Object.entries(definitions)) {
        const problem = invalid(f, row.fields[k])
        if (problem) result.push({ id, row: row.row, field: k, problem })
      }
      if (!id && !result.some((p) => p.field === identifier))
        result.push({ id, row: row.row, field: identifier, problem: englishT('engines:shared.required') })
      if (id && counts.get(norm(id))! > 1)
        result.push({ id, row: row.row, field: identifier, problem: englishT('engines:shared.usedTwice') })
      return result
    })
  }
  const snapshot = (pages: Page[]) => {
    const groups = new Map<string, Fields[]>()
    for (const p of pages) {
      const id = p.row.id ?? ''
      const group = groups.get(id) ?? []
      group.push(p.row.fields)
      groups.set(id, group)
    }
    return Object.fromEntries(
      [...groups].map(([id, rows]) => [id, JSON.stringify(rows.length === 1 ? rows[0] : rows)]),
    )
  }
  const allowed = () =>
    Object.fromEntries(
      Object.entries(definitions)
        .filter(([, f]) => f.type === 'choice')
        .map(([k, f]) => [k, f.allowed!]),
    )
  const discover = () => {
    const s = open()
    return {
      count: s.pages.length,
      ...discoverRecordFields(s.pages.map(p=>p.metadata)),
      fields: Object.fromEntries(
        Object.entries(definitions).map(([k, f]) => [k, k === body ? 'body' : (f.key ?? k)]),
      ),
      files: s.files.map((f) => f.name),
    }
  }
  let lastRead: string | undefined, checked: string | undefined
  async function prepare(plan: unknown, opts: Options = {}) {
    if (!Array.isArray(plan)) throw bad({ key: 'engines:markdown.planList' })
    const s = open()
    if (lastRead !== undefined && s.fp !== lastRead) throw stale()
    const pages = s.pages,
      taken = new Set(readdirSync(s.path).map(norm))
    const oldProblems = problems(pages), before = new Map(pages.map((p) => [p.row.row, p.row.fields]))
    const fixable = new Set(
      oldProblems
        .filter((p) => p.field === identifier && (p.id === null || p.problem === englishT('engines:shared.usedTwice')))
        .map((p) => p.row),
    )
    const changed = new Set<string>(),
      removed: Page[] = []
    for (const raw of plan) {
      if (!object(raw) || !['add', 'set', 'remove'].includes(String(raw.op)))
        throw bad({ key: 'engines:markdown.stepOp' })
      const step = raw as Step
      if (step.op !== 'remove' && !object(step.fields)) throw bad({ key: 'engines:markdown.stepFields' })
      if (
        (step.op === 'add' && (step.id != null || step.row != null)) ||
        (step.op !== 'add' && (step.id != null) === (step.row != null))
      )
        throw bad({ key: 'engines:markdown.oneTarget' })
      if (step.id != null && !norm(step.id)) throw bad({ key: 'engines:markdown.blankId' })
      let current: Page
      if (step.op === 'add') {
        const rawId = step.fields![identifier]
        if ((typeof rawId !== 'string' && typeof rawId !== 'number') || !norm(rawId))
          throw bad({ key: 'engines:markdown.newNeedsId' })
        const name = nameFor(String(rawId), taken)
        taken.add(norm(name))
        const file = { name, path: join(s.path, name), fp: digest(''), bytes: Buffer.alloc(0) }
        current = { ...page(file), original: undefined }
        pages.push(current)
      } else {
        if (step.row !== undefined && (checked !== s.fp || !fixable.has(step.row)))
          throw bad({ key: 'engines:markdown.flaggedRowOnly' })
        const found = pages.filter((p) =>
          step.row !== undefined ? p.file.name === step.row : norm(p.row.id) === norm(step.id),
        )
        if (!found.length)
          throw new SourceError('not-found', { key: 'engines:markdown.noRecordFor', params: { id: String(step.id ?? step.row) } })
        if (found.length !== 1)
          throw new SourceError('duplicate', { key: 'engines:markdown.idTwice' })
        current = found[0]
        if (current.issue) throw new SourceError('contract', current.issue)
        changed.add(current.row.id ?? '')
      }
      if (step.op === 'remove') {
        pages.splice(pages.indexOf(current), 1)
        if (current.original) removed.push(current)
        continue
      }
      const edits: Fields = Object.create(null)
      let newBody: string | undefined
      const given = Object.fromEntries(Object.entries(step.fields!).map(([key, value]) => [key, signless(value)]))
      for (const [key, value] of Object.entries(given)) {
        if (!Object.hasOwn(definitions, key)) throw bad({ key: 'engines:markdown.unknownField', params: { field: key } })
        if (unholdable(value)) throw new SourceError('invalid-value', { key: 'engines:markdown.cantHold', params: { field: key } }, { field: key })
        if (key === identifier && !norm(value)) throw bad({ key: 'engines:markdown.idCleared' })
        if (key === body) {
          if (value !== null && typeof value !== 'string') throw bad({ key: 'engines:markdown.bodyText' })
          newBody = value ?? ''
        } else {
          // A choice is written in its allowed spelling. What the note already says stays as it says it.
          given[key] = choice(definitions[key], value)
          if (given[key] !== current.row.fields[key]) edits[definitions[key].key ?? key] = given[key]
        }
      }
      const text = updateMarkdown(current.text ?? '', edits, newBody)
      const next = page({ ...current.file, bytes: Buffer.from(text), fp: digest(text) })
      next.original = current.original
      next.named = true
      if (next.issue || !next.row.id)
        throw new SourceError('contract', next.issue ?? { key: 'engines:markdown.newRecordNeedsId' })
      if (
        pages.some((p) => p !== current && norm(p.row.id) === norm(next.row.id)) &&
        norm(current.row.id) !== norm(next.row.id)
      )
        throw new SourceError('duplicate', { key: 'engines:markdown.idPresent' })
      const expected = { ...current.row.fields, ...given }
      if (body && newBody !== undefined) expected[body] = newBody
      for (const [key, value] of Object.entries(expected))
        if (!isDeepStrictEqual(value ?? null, next.row.fields[key] ?? null))
          throw new SourceError(
            'check-failed',
            { key: 'engines:markdown.fieldMismatch', params: { field: key } },
          )
      changed.add(next.row.id)
      pages[pages.indexOf(current)] = next
    }
    // A new value with a problem is a new problem, whatever the note held before.
    const held = (all: Page[]) => new Map(all.map((p) => [p.row.row, p.row.fields]))
    const problemKey = (values: Map<string, Fields>) => (problem: Problem) =>
      JSON.stringify([problem.row, problem.field, problem.problem, problem.field && values.get(problem.row)![problem.field]])
    const priorIssues = new Set(oldProblems.map(problemKey(before)))
    const asNow = problemKey(held(pages))
    const issues = problems(pages).filter((p) => !priorIssues.has(asNow(p)))
    if (issues.length)
      throw new SourceError('contract', { key: 'engines:markdown.breaksRules' }, issues)
    // A note a step names is written, and kept for Undo, even where its bytes stay the same.
    const changes = pages.filter((p) => p.named)
    const staged: { page: Page; tmp: string }[] = []
    const clean = () => {
      for (const e of staged) discardSourceCopy(e.tmp)
    }
    try {
      for (const p of changes) {
        if (p.original) canWrite(p.file.path)
        const tmp = writeSourceCopy(p.file.path, p.file.bytes!)
        staged.push({ page: p, tmp })
        await opts.tamper?.(tmp)
        if (!readFileSync(tmp).equals(p.file.bytes!))
          throw new SourceError('check-failed', { key: 'engines:markdown.copyChanged' })
      }
      for (const p of removed) canWrite(p.file.path)
      await opts.verify?.(snapshot(pages), [...changed], { rows: pages.map((p) => p.row) })
    } catch (error) {
      clean()
      throw error
    }
    let ready = true
    return {
      changed: [...changed],
      discard() {
        if (ready) {
          ready = false
          clean()
        }
      },
      commit(_before?: BeforeSourceSwap, beforeChild?: BeforeChildChange) {
        if (!ready) throw bad({ key: 'engines:markdown.preparedUsed' })
        ready = false
        const undo: (() => void)[] = []
        // A note that can't be put back doesn't keep the others from going back; the first such
        // failure is thrown once they have all been tried.
        const restore = () => {
          if (moment) moment.seen = undefined
          const failures: unknown[] = []
          for (const action of [...undo].reverse()) try { action() } catch (error) { failures.push(error) }
          if (failures.length) throw failures[0]
          lastRead = s.fp
        }
        // A step that failed may have landed all the same: the note as it is on the disk says.
        let writing: { path: string; before: string; after: string } | undefined
        const failedStepLanded = () => {
          if (!writing) return false
          const now = childState(writing.path).fp
          return now !== writing.before && now === writing.after
        }
        try {
          if (readMarkdownFolder(folder).fp !== s.fp) throw stale()
          for (const { page: p, tmp } of staged) {
            const { path, bytes, fp } = p.file
            if (p.original) {
              writing = { path, before: p.original.fp, after: fp }
              const updated = swapper(path, tmp, p.original.fp, bytes!).commit((source, before, after) =>
                beforeChild?.(source, before, after),
              )
              undo.push(updated.restore)
            } else {
              if (existsSync(path) || fingerprintOf(readFileSync(tmp)) !== fp) throw stale()
              beforeChild?.(path, null, fp)
              writing = { path, before: ABSENT, after: fp }
              placeNew(tmp, path)
              undo.push(() => {
                if (lstatSync(path).isSymbolicLink() || readOnce(path).fp !== fp) throw stale()
                unlinkSync(path)
                syncPath(s.path)
              })
            }
          }
          for (const p of removed) {
            const { path, fp } = p.original!,
              receipt = trash.receipt(),
              before = readOnce(path)
            if (before.fp !== fp) throw stale()
            beforeChild?.(path, before, null, receipt)
            writing = { path, before: fp, after: ABSENT }
            trash.returnToTrash(receipt, path, fp)
            undo.push(() => trash.restoreTrash(receipt, path, fp))
          }
          // The landed check after the swaps reads the folder again, never this read: an edit
          // from outside between the two is caught there (Matt: speed never costs a check).
          if (moment) moment.seen = undefined
          lastRead = readMarkdownFolder(folder).fp
          return { changed: [...changed], restore }
        } catch (error) {
          try {
            restore()
            if (failedStepLanded()) throw error
          } catch (rollback) {
            throw new SourceRestoreError(
              'write-failed',
              { key: 'engines:markdown.rollbackFailed' },
              { cause: String(rollback) },
            )
          }
          throw error
        } finally {
          clean()
        }
      },
    }
  }
  // What a read, a check and a snapshot give, from one parse of the folder, kept by its
  // fingerprint, so the same pages are never parsed twice (parsedSources.ts).
  const parsedKey = () => JSON.stringify(['markdown-folder', realpathSync(folder), contract])
  const summary = () => parsedWith(folder, parsedKey(), displaying() ? trustedFolderFingerprint(folder) : undefined, () => {
    const state = readFolder()
    return { fp: state.fp, parse: () => {
      const pages = state.files.map(page)
      return { rows: pages.map((p) => ({ id: p.row.id, fields: p.row.fields })), problems: problems(pages), snapshot: snapshot(pages) }
    } }
  }, (parsed) => parsed.rows.length + 1)
  return {
    /** What a read gives, parsed once per fingerprint (the parse worker sends it back to be kept). */
    summary() { return { key: parsedKey(), ...summary() } },
    parsedKey,
    spec: () => ({ kind: 'markdown-folder', file: basename(folder), target: realpathSync(folder) }),
    discover,
    allowed,
    // Each hands out its own copy, so a caller changing what it got changes nothing kept.
    snapshot: () => ({ ...summary().value.snapshot }),
    read() {
      const { fp, value } = summary()
      lastRead = fp
      return structuredClone(value.rows)
    },
    check({ remember = true } = {}) {
      const { fp, value } = summary()
      if (remember) checked = fp
      return structuredClone(value.problems)
    },
    prepare,
    /** Begins (true) or ends (false) one moment, in which reads share one look at the folder. */
    moment(on: boolean) {
      if (on) (moment ??= { depth: 0 }).depth++
      else if (moment && !--moment.depth) moment = undefined
    },
    async write(plan: unknown, opts: Options = {}) {
      const p = await prepare(plan, opts)
      return { changed: p.commit().changed }
    },
  }
}
