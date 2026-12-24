import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { PROJECT_DIR } from '../../shared/brandFolders'
import { allowedChoice } from '../../shared/choices'
import type { ExtensionDeclaration } from '../../shared/extensionDeclaration'
import { parseSideFieldChoices, sideFieldDeclaration, type SideFieldChoices } from '../../shared/sideFieldChoices'
import type { SourceActionWorkspace } from './snapshots'
import { readOnce, SourceError, sourceText, type SourceMessage } from './fileSafety'
import { discardSourceCopy, swapper, tempBeside, type BeforeSourceSwap } from './safeWrite'
import type { RuleRow } from './engines/rules'

type Fields = Record<string, unknown>
type Row = { id: string; fields: Fields }
type Step = { op: string; id?: unknown; row?: number; fields?: Fields }
type Plan = Record<string, Step[]>
type CheckOptions = { verify?(snapshot: Record<string, string>, ids: string[], extra: { rows: Row[] }): unknown }
const object = (v: unknown): v is Fields => !!v && typeof v === 'object' && !Array.isArray(v)
const normalize = (id: unknown) => String(id ?? '').trim().toLowerCase()
const hidden = (source: string) => '$side:' + source
const unsafe = () => new SourceError('contract', { key: 'sources:sideFiles.unsafe' })
const noShape = (message: SourceMessage) => new SourceError('invalid-plan', message)

/** Keep side files in .cooperate even if the user keeps an item's record folder elsewhere.
 * Reject symlinks, including dangling links, instead of writing through them. */
function sidePath(root: string, extension: string, item: string, source: string, create: boolean) {
  const segments = [PROJECT_DIR, 'extensions', extension, item, 'side', source + '.json']
  if (![extension, item, source].every(id => /^[A-Za-z0-9_-]+$/.test(id))) throw unsafe()
  let folder = realpathSync(root)
  for (const segment of segments.slice(0, -1)) {
    folder = join(folder, segment)
    if (create) {
      try { mkdirSync(folder, { mode: 0o700 }) } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e }
    }
    const info = lstatSync(folder, { throwIfNoEntry: false })
    if (info && !info.isDirectory()) throw unsafe()
  }
  const path = join(folder, segments.at(-1)!)
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (info && (!info.isFile() || info.nlink !== 1)) throw unsafe()
  return path
}

function installedText(root: string, name: string) {
  const file = realpathSync(resolve(root, name))
  const rel = relative(realpathSync(root), file)
  if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw new SourceError('contract', { key: 'sources:sideFiles.decisionsOutside' })
  return readFileSync(file, 'utf8')
}

function choices(codeFolder: string, source: string, contract: string) {
  const declaration = sideFieldDeclaration(source)
  if (!existsSync(join(codeFolder, declaration))) return
  return parseSideFieldChoices(installedText(codeFolder, declaration), JSON.parse(installedText(codeFolder, contract)))
}

/** At setup, the host initializes private item storage only for a source with accepted side fields.
 * The same preparation is used for the isolated examples. Reads and previews never create it. */
export function initializeSideFile(workspace: string, item: string, schema: ExtensionDeclaration, codeFolder: string, source: string, copyFrom?: { root: string; itemId: string }) {
  const declaration = schema.sources?.[source]
  if (!declaration || declaration.kind === 'mcp' || !choices(codeFolder, source, declaration.contract)) return
  const path = sidePath(workspace, schema.id, item, source, true)
  const original = copyFrom && sidePath(copyFrom.root, schema.id, copyFrom.itemId, source, false)
  const data = original && existsSync(original) ? readOnce(original).bytes : '{"version":1,"rows":[]}\n'
  try { writeFileSync(path, data, { flag: 'wx', mode: 0o600 }) }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e }
}

function readRows(path: string) {
  const seen = readOnce(path)
  const value: unknown = JSON.parse(seen.bytes.toString('utf8'))
  if (!object(value) || value.version !== 1 || !Array.isArray(value.rows)) throw new SourceError('contract', { key: 'sources:sideFiles.unknownLayout' })
  const rows = new Map<string, Row>()
  for (const entry of value.rows) {
    if (!object(entry) || typeof entry.id !== 'string' || !normalize(entry.id) || !object(entry.fields) || rows.has(normalize(entry.id))) throw new SourceError('contract', { key: 'sources:sideFiles.badRow' })
    rows.set(normalize(entry.id), { id: entry.id, fields: entry.fields })
  }
  return { rows, fp: seen.fp }
}
function snapshot(rows: Map<string, Row>) {
  return Object.fromEntries([...rows.values()].map(r => [r.id, JSON.stringify(r.fields)]))
}
function checkValue(value: unknown, def: SideFieldChoices['fields'][string]) {
  if (value === null) return true
  switch (def.type) {
    case 'text': return typeof value === 'string'
    case 'number': return typeof value === 'number' && Number.isFinite(value)
    case 'date': return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !isNaN(Date.parse(value + 'T00:00:00Z')) && new Date(value + 'T00:00:00Z').toISOString().startsWith(value + 'T')
    case 'yesno': return typeof value === 'boolean'
    case 'choice': return typeof value === 'string' && allowedChoice(def.allowed!, value) !== undefined
    case 'list': return Array.isArray(value) && value.every(v => typeof v === 'string')
  }
}
// A choice in another case is the allowed value it names.
function heldValue(value: unknown, def: SideFieldChoices['fields'][string]) {
  return def.type === 'choice' && typeof value === 'string' ? allowedChoice(def.allowed!, value) ?? value : value
}
function sideEngine(path: string, definitions: SideFieldChoices, safePath: () => string, checkSource: () => void) {
  const load = () => readRows(safePath())
  return {
    spec: () => ({ kind: 'side-file', target: path }),
    read: () => Array.from(load().rows.values()),
    check: () => [],
    snapshot: () => snapshot(load().rows),
    async prepare(steps: Step[], options: CheckOptions) {
      const { rows, fp } = load()
      const changed = new Set<string>()
      for (const step of steps) {
        const id = normalize(step.id)
        if (!id || step.op !== 'set' || !step.fields) throw noShape({ key: 'sources:sideFiles.needsIdentifier' })
        const record = rows.get(id) ?? { id: String(step.id), fields: {} }
        for (const [field, value] of Object.entries(step.fields)) {
          if (!Object.hasOwn(definitions.fields, field) || !checkValue(value, definitions.fields[field])) throw noShape({ key: 'sources:sideFiles.invalidField', params: { field } })
          record.fields[field] = heldValue(value, definitions.fields[field])
        }
        rows.set(id, record); changed.add(record.id)
      }
      const bytes = Buffer.from(JSON.stringify({ version: 1, rows: [...rows.values()] }, null, 2) + '\n')
      const ids = [...changed]
      const tmp = tempBeside(path)
      try {
        writeFileSync(tmp, bytes, { flag: 'wx', mode: 0o600 })
        const copy = readRows(tmp).rows
        await options.verify?.(snapshot(copy), ids, { rows: [...copy.values()] })
        const swap = swapper(path, tmp, fp, bytes)
        return { changed: ids, discard: swap.discard, commit(beforeSwap?: BeforeSourceSwap) {
          safePath(); checkSource()
          return { ...swap.commit(beforeSwap), changed: ids }
        } }
      } catch (error) { discardSourceCopy(tmp); throw error }
    },
  }
}

export function openSideFiles(codeFolder: string, schema: ExtensionDeclaration, base: SourceActionWorkspace) {
  const bindings = { ...base.bindings }
  const stores = new Map<string, { choice: SideFieldChoices; engine: ReturnType<typeof sideEngine>; ids: Map<string, number>; observation?: string; guard: boolean }>()
  for (const [id, source] of Object.entries(schema.sources ?? {})) {
    if (!base.bindings[id] || source.kind === 'mcp') continue
    const choice = choices(codeFolder, id, source.contract)
    if (!choice) continue
    const locate = () => sidePath(base.workspaceRoot, schema.id, base.itemId, id, false)
    const path = locate()
    const checkSource = () => {
      const current = stores.get(id)!
      if (current.guard && current.observation !== readOnce(base.bindings[id].path).fp) throw new SourceError('changed-since', { key: 'sources:sideFiles.spreadsheetChanged' })
    }
    stores.set(id, { choice, engine: sideEngine(path, choice, locate, checkSource), ids: new Map(), guard: false })
    const entryId = 'side-' + createHash('sha256').update(JSON.stringify([schema.id, base.itemId, id])).digest('hex')
    bindings[hidden(id)] = { ...base.bindings[id], path, entryId }
  }
  let logicalPlan: Plan | undefined
  return {
    workspace: { ...base, bindings },
    publicChanges(changed: string[]) { return [...new Set(changed.map(id => id.startsWith('$side:') ? id.slice(6) : id))] },
    publicPlan<T>(physical: T) { return logicalPlan ?? physical },
    uses(ids: string[]) { return ids.flatMap(id => stores.has(id) ? [id, hidden(id)] : [id]) },
    connectors<T>(original: Record<string, T>) {
      return { ...original, ...Object.fromEntries([...stores].filter(([id]) => Object.hasOwn(original, id)).map(([id, side]) => [hidden(id), side.engine])) }
    },
    join<T extends RuleRow>(id: string, rows: T[]): T[] {
      const store = stores.get(id)
      if (!store) return rows
      store.ids.clear()
      for (const row of rows) {
        const key = normalize(row.id)
        store.ids.set(key, (store.ids.get(key) ?? 0) + 1)
      }
      store.observation = readOnce(base.bindings[id].path).fp
      const side = new Map(store.engine.read().map(row => [normalize(row.id), Object.fromEntries(
        Object.entries(row.fields).filter(([field]) => Object.hasOwn(store.choice.fields, field)).map(([field, value]) => [field, heldValue(value, store.choice.fields[field])]),
      )]))
      return rows.map(row => {
        const key = normalize(row.id)
        return store.ids.get(key) === 1 && side.has(key) ? { ...row, fields: { ...side.get(key), ...row.fields } } : row
      })
    },
    problems(id: string, rows: RuleRow[]) {
      const store = stores.get(id)
      if (!store) return []
      const ids = new Set(rows.map(row => normalize(row.id)))
      return store.engine.read().filter(row => !ids.has(normalize(row.id))).map(row => ({
        id: row.id, source: id, problem: sourceText({ key: 'sources:sideFiles.orphanRow' }), fields: row.fields,
      }))
    },
    split<T>(outcome: T, used: string[]): T {
      if (!stores.size || !object(outcome) || !object(outcome.plan)) return outcome
      logicalPlan = outcome.plan as Plan
      const plan: Plan = Object.create(null)
      for (const [id, steps] of Object.entries(outcome.plan)) {
        if (!used.includes(id) || id.startsWith('$side:')) throw noShape({ key: 'sources:sideFiles.undeclaredSource', params: { id } })
        const store = stores.get(id)
        if (!store || !Array.isArray(steps)) { plan[id] = steps as Step[]; continue }
        const physical: Step[] = [], side: Step[] = []
        const live = new Map(store.ids)
        for (const step of steps) {
          if (object(step) && step.op === 'remove' && step.id !== undefined) live.delete(normalize(step.id))
          if (!object(step) || !object(step.fields) || !['add', 'set'].includes(String(step.op))) { physical.push(step as Step); continue }
          const fileFields: Fields = Object.create(null), sideFields: Fields = Object.create(null)
          for (const [field, value] of Object.entries(step.fields)) {
            const dest = Object.hasOwn(store.choice.fields, field) ? sideFields : fileFields
            dest[field] = value
          }
          if (step.op === 'add') {
            const key = normalize(step.fields[store.choice.identifier])
            if (key) live.set(key, (live.get(key) ?? 0) + 1)
          }
          if (step.op === 'add' || Object.keys(fileFields).length || !Object.keys(sideFields).length) physical.push({ ...step, op: String(step.op), fields: fileFields })
          if (Object.keys(sideFields).length) {
            const rowId = step.op === 'add' ? step.fields[store.choice.identifier] : step.id
            if (step.row !== undefined || !normalize(rowId)) throw noShape({ key: 'sources:sideFiles.fieldsNeedIdentifier' })
            if (step.op === 'set' && live.get(normalize(rowId)) !== 1) throw new SourceError('not-found', { key: 'sources:sideFiles.needsOneRow' })
            side.push({ op: 'set', id: rowId, fields: sideFields })
          }
        }
        store.guard = physical.length === 0
        if (physical.length) plan[id] = physical
        if (side.length) plan[hidden(id)] = side
      }
      return { ...outcome, plan }
    },
  }
}
