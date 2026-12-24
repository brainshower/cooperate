import { parseSideFieldChoices, sideFieldDeclaration } from './sideFieldChoices'
import type { ManifestProbe } from './extensionDeclaration'
import { checkText } from './extensionCheckText'
import { allowedChoice } from './choices'

/** A CLI receives this response header as soon as its write queues behind another writer. */
export const SOURCE_WAIT_HEADER = 'x-cooperate-waiting-for'

export const SPREADSHEET_FORMATS = ['xlsx', 'csv', 'tsv', 'ods', 'numbers'] as const
export type SpreadsheetFormat = (typeof SPREADSHEET_FORMATS)[number]
interface SourceBase {
  title: string
  meaning: string
  access: 'read' | 'read-write'
}
/** A read-only document source an extension took over from its own records: until the user locates
 *  the original, the file attached to the item's one record of kind `record` (its name in field
 *  `file`) stands in for it. Field `original`, when the record has it, holds the original's path. */
export interface AttachmentStandIn { record: string; file: string; original?: string }
export type FileSourceDeclaration = SourceBase & {
  contract: string
  connector?: string
  starts?: 'new-file'
} & (
  | { kind: 'spreadsheet'; formats: SpreadsheetFormat[] }
  | { kind: 'records-file'; formats: Array<'json' | 'yaml'> }
  | { kind: 'document'; formats: string[]; standIn?: AttachmentStandIn }
  | { kind: 'markdown-folder'; formats?: never }
)
export interface McpSourceDeclaration extends SourceBase {
  kind: 'mcp'
  tools: { read: string[]; write?: string[] }
}
export type SourceDeclaration = FileSourceDeclaration | McpSourceDeclaration

const INPUT_TYPES = ['text', 'markdown', 'date', 'file', 'number', 'choice', 'list', 'object', 'record', 'yesno'] as const
export type InputType = (typeof INPUT_TYPES)[number]
export interface InputDeclaration {
  type: InputType
  meaning: string
  required?: boolean
  default?: unknown
  allowed?: string[]
  from?: string
  min?: number
  max?: number
  whole?: boolean
  of?: 'text' | 'date' | 'number' | 'yesno' | 'record' | 'object'
  in?: string
  fields?: Record<string, InputDeclaration>
}

type Row = Record<string, unknown>
export type ThenStep = (
  { added: Row } | { removed: string } | { record: string; fields: Row } |
  { result: Array<string | Row> } | { value: Row } | { problems: Row[] } | { fileFields: Row }
) & { in?: string }
export interface ActionExample {
  meaning: string
  input: Row
  expect?: string
  then?: ThenStep[]
  today?: string
  data?: 'as-is' | 'no-file'
  replace?: Record<string, string>
  help?: boolean
}
export interface ActionDeclaration {
  title: string
  description: string
  access: 'read' | 'write'
  uses: string[]
  inputs?: Record<string, InputDeclaration>
  returns: { type: 'record' | 'records' | 'nothing'; of?: string; meaning: string }
  errors?: Record<string, string>
  examples?: ActionExample[]
}

export const BUILTIN_COMMAND_NAMES = [
  'agent', 'artifact', 'ask', 'board', 'browser', 'coding-agent', 'context', 'data', 'dev', 'editor', 'flag',
  'extension', 'help', 'lock', 'map', 'media', 'notify', 'panel', 'pptx', 'search', 'show',
  'terminal', 'tool', 'version', 'workspace',
] as const
export const RESERVED_INPUT_NAMES = [
  'item', 'input', 'json', 'dry-run', 'wait', 'limit', 'cursor', 'jsonl', 'help',
  'workspace', 'format', 'quiet', 'timeout', 'version',
] as const
const WORDS = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/
const SOURCE_ID = /^[a-z][a-z0-9-]*$/
const DECLARABLE_CODES = ['not-found', 'duplicate', 'no-room', 'no-file', 'cant-move', 'invalid-value', 'formula-cell']
const HOST_CODES = [
  'ok', 'item-required', 'read-only', 'source-missing', 'invalid-input', 'busy', 'expired', 'not-undoable',
  'unreachable', 'approval-required', 'connector-untested', 'contract', 'changed-since', 'read-only-file',
  'open-elsewhere', 'unreadable', 'unknown-encoding', 'write-failed', 'exists', 'linked-file', 'invalid-plan',
  'changed-outside', 'check-failed', 'disabled', 'unexpected',
]
type Problem = (path: string, message: string) => void
const object = (value: unknown): value is Row => value !== null && typeof value === 'object' && !Array.isArray(value)
const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0
const member = <T extends string>(value: unknown, values: readonly T[]): value is T =>
  typeof value === 'string' && (values as readonly string[]).includes(value)

function keys(value: Row, allowed: readonly string[], at: string, problem: Problem) {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) problem(at + '.' + key, checkText('schema.unknownKey'))
}

function wording(value: Row, names: string[], at: string, problem: Problem) {
  for (const name of names) if (!text(value[name])) problem(at + '.' + name, checkText('schema.nonEmptyText'))
}

export function extensionRelativePath(value: unknown): value is string {
  return text(value) && !/^[a-z]:|\0/i.test(value) && value.split(/[\\/]/).every(part => part && part !== '.' && part !== '..')
}

/** Replacement files live under test-files/. Previously installed packages can also use paths relative to that directory. */
export function exampleFixtureName(value: unknown, exists: (fixture: string) => boolean): string | undefined {
  if (!extensionRelativePath(value)) return undefined
  const name = value.replaceAll('\\', '/')
  const prefix = 'test-files/'
  if (!name.startsWith(prefix)) return name
  const relative = name.slice(prefix.length)
  // Keep supporting a literal nested test-files directory when that is the only existing fixture.
  return exists(relative) || !exists(name) ? relative : name
}

function file(value: unknown, at: string, problem: Problem, probe: ManifestProbe, base = '') {
  if (!extensionRelativePath(value)) problem(at, checkText('schema.fileInsideExtension'))
  else if (!probe.fileExists(base + value)) problem(at, checkText('schema.missingFile', { file: base + value }))
}

const CONTRACT_KEYS = ['format', 'headerRow', 'identifier', 'fields', 'end']
const SHEET_KEYS = ['sheet', 'columns', 'table', 'values', 'freezeHeader']
const CSV_KEYS = ['delimiter', 'decimal', 'decimalSeparator', 'encoding', 'dateFormat', 'yesno']
const FIELD_KEYS = ['column', 'type', 'required', 'allowed', 'allowedFrom', 'min', 'max', 'whole', 'separator', 'format', 'link', 'decimals', 'values', 'width', 'numberFormat']
function checkContract(path: string, at: string, problem: Problem, probe: ManifestProbe) {
  if (!probe.readText) return
  let contract: unknown
  try { contract = JSON.parse(probe.readText(path)) } catch { problem(at, checkText('schema.contractJson', { file: path })); return }
  if (!object(contract)) { problem(at, checkText('schema.contractObject', { file: path })); return }
  const report: Problem = (key, message) => problem(at, checkText('schema.contractProblem', { file: path, field: key, problem: message }))
  if (!member(contract.format, ['xlsx', 'ods', 'csv', 'tsv'])) report('format', checkText('schema.unknownSpreadsheetFormat'))
  keys(contract, [...CONTRACT_KEYS, ...(['csv', 'tsv'].includes(String(contract.format)) ? CSV_KEYS : SHEET_KEYS)], 'contract', report)
  if (!text(contract.identifier)) report('identifier', checkText('schema.nameIdentifierField'))
  if (!object(contract.fields)) { report('fields', checkText('schema.declareSourceFields')); return }
  if (text(contract.identifier) && !Object.hasOwn(contract.fields, contract.identifier)) report('identifier', checkText('schema.notDeclaredField'))
  for (const [name, field] of Object.entries(contract.fields)) {
    const fieldAt = 'fields.' + name
    if (!object(field)) { report(fieldAt, checkText('schema.object')); continue }
    keys(field, FIELD_KEYS, fieldAt, report)
    wording(field, ['column'], fieldAt, report)
    if (!member(field.type, ['text', 'number', 'date', 'choice', 'list', 'yesno'])) report(fieldAt + '.type', checkText('schema.unknownFieldType'))
  }
}

function checkRecordContract(path: string, kind: string, at: string, probe: ManifestProbe, problem: Problem) {
  if (!probe.readText) return
  let value: unknown
  try { value = JSON.parse(probe.readText(path)) } catch { problem(at, checkText('schema.contractJson', { file: path })); return }
  if (!object(value)) { problem(at, checkText('schema.contractObject', { file: path })); return }
  const report: Problem = (key, message) => problem(at, checkText('schema.contractProblem', { file: path, field: key, problem: message }))
  const folder = kind === 'markdown-folder'
  keys(value, folder ? ['identifier','fields','body'] : ['format','identifier','fields','records','keyedBy','normalize','absent','fileFields','check'], 'contract', report)
  if (!folder && !member(value.format, ['json','yaml'])) report('format', checkText('schema.jsonOrYaml'))
  if (!folder && value.records !== undefined && typeof value.records !== 'string') report('records', checkText('schema.recordsPath'))
  if (folder && value.body !== undefined && typeof value.body !== 'boolean' && !text(value.body)) report('body',checkText('schema.fieldNameOrBoolean'))
  if (!object(value.fields)) { report('fields', checkText('schema.declareFields')); return }
  const identifier = value.identifier ?? value.keyedBy
  if (!text(identifier) || !Object.hasOwn(value.fields, identifier)) report('identifier', checkText('schema.nameDeclaredField'))
  if (value.keyedBy !== undefined && (!text(value.keyedBy) || value.keyedBy !== identifier)) report('keyedBy',checkText('schema.nameTheIdentifierField'))
  const fieldTypes = ['text','number','date','choice','list','yesno']
  for (const [id, field] of Object.entries(value.fields)) {
    const at = 'fields.' + id
    if (!object(field)) { report(at, checkText('schema.object')); continue }
    keys(field, ['type','required','of','allowed','min','max','whole','format', ...(folder ? ['key'] : ['path','normalize','absent','values','decimals'])], at, report)
    if (!member(field.type, fieldTypes)) report(at + '.type',checkText('schema.unknownFieldType'))
    const key = folder ? 'key' : 'path'
    if (field[key] !== undefined && !text(field[key])) report(at + '.' + key,checkText('schema.nonEmptyText'))
    if (id === value.keyedBy && (field.type !== 'text' || field.path !== undefined)) report(at,checkText('schema.keyIsText'))
    if (field.type === 'choice' && !Array.isArray(field.allowed)) report(at + '.allowed',checkText('schema.listChoices'))
    if (field.decimals !== undefined && !(typeof field.decimals === 'number' && Number.isInteger(field.decimals) && field.decimals >= 0)) report(at + '.decimals',checkText('schema.nonnegativeWhole'))
    if (field.type === 'yesno' && field.values !== undefined && !(Array.isArray(field.values) && field.values.length === 2)) report(at + '.values',checkText('schema.yesNoValues'))
  }
  if (value.fileFields !== undefined) {
    if (!object(value.fileFields)) report('fileFields',checkText('schema.declareFileFields'))
    else for (const [id, field] of Object.entries(value.fileFields)) {
      const at = 'fileFields.' + id
      if (!object(field)) { report(at,checkText('schema.object')); continue }
      keys(field,['path','type','equals','onWrite'],at,report)
      if (field.type !== undefined && !member(field.type, fieldTypes)) report(at + '.type',checkText('schema.unknownFieldType'))
      if (field.onWrite !== undefined && (field.onWrite !== 'today' || (field.type ?? 'date') !== 'date')) report(at + '.onWrite',checkText('schema.onWriteToday'))
    }
  }
  if (value.check !== undefined) for (const check of Array.isArray(value.check) ? value.check : [value.check]) {
    if (!object(check) || !text(check.path) || !Object.hasOwn(check,'equals')) report('check',checkText('schema.checkPath'))
    else keys(check,['path','equals'],'check',report)
  }
  if (value.normalize !== undefined && !member(value.normalize, ['case','digits'])) report('normalize', checkText('schema.caseOrDigits'))
  if (value.absent !== undefined && !member(value.absent, ['omit','null'])) report('absent', checkText('schema.omitOrNull'))
}

function checkTools(source: Row, at: string, problem: Problem) {
  if (!object(source.tools)) { problem(at + '.tools', checkText('schema.declareTools')); return }
  keys(source.tools, ['read','write'], at + '.tools', problem)
  for (const mode of ['read','write']) {
    const names = source.tools[mode]
    if (mode === 'write' && names === undefined && source.access !== 'read-write') continue
    if (!Array.isArray(names) || !names.every(text) || ((!names.length) && (mode === 'read' || source.access === 'read-write'))) {
      problem(at + '.tools.' + mode, checkText('schema.listToolNames'))
    }
  }
  if (Array.isArray(source.tools.read) && Array.isArray(source.tools.write) && source.tools.read.some(name => (source.tools as { write: unknown[] }).write.includes(name))) problem(at + '.tools', checkText('schema.toolReadAndWrite'))
}

export function checkSourceDeclarations(raw: unknown, probe: ManifestProbe, problem: Problem): Record<string, SourceDeclaration> {
  const result: Record<string, SourceDeclaration> = Object.create(null)
  if (raw === undefined) return result
  if (!object(raw)) { problem('sources', checkText('schema.sourcesObject')); return result }
  for (const [id, source] of Object.entries(raw)) {
    const at = 'sources.' + id
    if (!SOURCE_ID.test(id)) problem(at, checkText('schema.invalidSourceId'))
    if (!object(source)) { problem(at, checkText('schema.sourceDeclaration')); continue }
    const kind = source.kind
    const folder = kind === 'markdown-folder', server = kind === 'mcp'
    keys(source, ['title','meaning','kind','access', ...(server ? ['tools'] : ['contract','connector','starts', ...(folder ? [] : ['formats']), ...(kind === 'document' ? ['standIn'] : [])])], at, problem)
    wording(source, ['title', 'meaning'], at, problem)
    if (!member(kind, ['spreadsheet','records-file','markdown-folder','document','mcp'])) problem(at + '.kind', checkText('schema.unknownSourceKind'))
    if (source.access !== 'read' && source.access !== 'read-write') problem(at + '.access', checkText('schema.readOrReadWrite'))
    if (kind === 'document' && source.access !== 'read') problem(at + '.access', checkText('schema.documentsReadOnly'))
    if (server) {
      checkTools(source, at, problem)
      result[id] = source as unknown as McpSourceDeclaration
      continue
    }
    if (!folder) {
      const allowed = kind === 'records-file' ? ['json','yaml'] : SPREADSHEET_FORMATS
      if (!Array.isArray(source.formats) || !source.formats.length || !source.formats.every(f => kind === 'document' ? typeof f === 'string' && /^[a-z0-9]+$/.test(f) : member(f, allowed))) problem(at + '.formats', checkText('schema.listFormats'))
    }
    if (source.starts !== undefined && (source.starts !== 'new-file' || kind === 'document' || folder)) problem(at + '.starts', checkText('schema.startsNewFile'))
    if (source.standIn !== undefined) {
      const standIn = source.standIn
      if (!object(standIn) || !text(standIn.record) || !text(standIn.file) || (standIn.original !== undefined && !text(standIn.original))
        || Object.keys(standIn).some(key => !['record', 'file', 'original'].includes(key))) problem(at + '.standIn', checkText('schema.standIn'))
    }
    file(source.contract, at + '.contract', problem, probe)
    if (extensionRelativePath(source.contract) && probe.fileExists(source.contract)) {
      if (kind === 'spreadsheet') checkContract(source.contract, at + '.contract', problem, probe)
      if (kind === 'records-file' || folder) checkRecordContract(source.contract, kind, at + '.contract', probe, problem)
    }
    const decisions = sideFieldDeclaration(id)
    if (kind === 'spreadsheet' && probe.readText && probe.fileExists(decisions) && extensionRelativePath(source.contract) && probe.fileExists(source.contract)) {
      try { parseSideFieldChoices(probe.readText(decisions), JSON.parse(probe.readText(source.contract))) }
      catch (error) { problem(at + '.contract', checkText('schema.sideFieldsProblem', { file: decisions, problem: error instanceof Error ? error.message : String(error) })) }
    }
    if (source.connector !== undefined) file(source.connector, at + '.connector', problem, probe)
    // The enclosing manifest is returned only after every collected problem has been checked.
    result[id] = source as unknown as SourceDeclaration
  }
  return result
}

const isDay = (s: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false
  const d = new Date(s + 'T00:00:00Z')
  return Number.isFinite(d.getTime()) && d.toISOString().startsWith(s + 'T')
}
export function checkInputValues(inputs: Record<string, InputDeclaration>, value: Row, problem: Problem, path = '') {
  const at = (key: string) => path ? path + '.' + key : key
  for (const key of Object.keys(value)) if (!Object.hasOwn(inputs, key)) problem(at(key), checkText('schema.notAnInput'))
  for (const [key, spec] of Object.entries(inputs)) {
    if (!object(spec)) continue
    if (!Object.hasOwn(value, key) || value[key] == null) {
      if (spec.required) problem(at(key), checkText('schema.required'))
    } else checkValue(spec, value[key], at(key), problem)
  }
}

function checkValue(spec: InputDeclaration, value: unknown, at: string, problem: Problem) {
  switch (spec.type) {
    case 'text': case 'markdown': case 'file':
      if (typeof value !== 'string' || (spec.required && !text(value))) problem(at, checkText('schema.text'))
      break
    case 'choice':
      if (typeof value !== 'string' || (!spec.from && !Array.isArray(spec.allowed)) || (Array.isArray(spec.allowed) && allowedChoice(spec.allowed, value) === undefined)) problem(at, checkText('schema.allowedChoice'))
      break
    case 'record':
      if (!text(value) && !(typeof value === 'number' && Number.isFinite(value))) problem(at, checkText('schema.nameRecord'))
      break
    case 'date':
      if (typeof value !== 'string' || !isDay(value)) problem(at, checkText('schema.dateLike'))
      break
    case 'yesno':
      if (typeof value !== 'boolean') problem(at, checkText('schema.trueOrFalse'))
      break
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) problem(at, checkText('schema.finiteNumber'))
      else {
        if (spec.whole && !Number.isInteger(value)) problem(at, checkText('schema.wholeNumber'))
        if (spec.min !== undefined && value < spec.min) problem(at, checkText('schema.atLeast', { min: spec.min }))
        if (spec.max !== undefined && value > spec.max) problem(at, checkText('schema.atMost', { max: spec.max }))
      }
      break
    case 'object':
      if (!object(value)) problem(at, checkText('schema.object'))
      else if (object(spec.fields)) checkInputValues(spec.fields, value, problem, at)
      break
    case 'list':
      if (!Array.isArray(value)) problem(at, checkText('schema.list'))
      else if (member(spec.of, ['text', 'markdown', 'number', 'date', 'record', 'file', 'yesno', 'choice', 'object'])) {
        const element = { ...spec, type: spec.of }
        value.forEach((entry, index) => checkValue(element, entry, at + '[' + index + ']', problem))
      }
      break
  }
}

/** The inputs with each choice in its allowed spelling. */
export function namedChoices(inputs: Record<string, InputDeclaration>, value: Row): Row {
  return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, Object.hasOwn(inputs, key) ? namedChoice(inputs[key], v) : v]))
}
function namedChoice(spec: InputDeclaration, value: unknown): unknown {
  if (spec.type === 'choice') return typeof value === 'string' && Array.isArray(spec.allowed) ? allowedChoice(spec.allowed, value) ?? value : value
  if (spec.type === 'object') return object(value) && object(spec.fields) ? namedChoices(spec.fields, value) : value
  if (spec.type === 'list') return Array.isArray(value) && typeof spec.of === 'string' ? value.map(entry => namedChoice({ ...spec, type: spec.of! }, entry)) : value
  return value
}

function checkInputs(raw: unknown, at: string, refs: string[], sources: string[], problem: Problem, nested = false): Record<string, InputDeclaration> {
  if (!object(raw)) { problem(at, checkText('schema.inputsObject')); return {} }
  for (const [name, decl] of Object.entries(raw)) {
    const p = at + '.' + name
    if (!WORDS.test(name) || member(name, RESERVED_INPUT_NAMES) || name.startsWith('no-')) problem(p, checkText('schema.reservedInputName'))
    if (!object(decl)) { problem(p, checkText('schema.inputDeclaration')); continue }
    wording(decl, ['meaning'], p, problem)
    if (!member(decl.type, INPUT_TYPES)) problem(p + '.type', checkText('schema.unknownInputType'))
    const list = decl.type === 'list'
    const element = list ? decl.of : decl.type
    const allowedKeys = ['meaning', 'type', 'default', 'required']
    if (list) {
      allowedKeys.push('of')
      if (!member(element, ['text', 'number', 'yesno', 'date', 'record', 'object'])) problem(p + '.of', checkText('schema.unknownListType'))
    }
    if (decl.required !== undefined && typeof decl.required !== 'boolean') problem(p + '.required', checkText('schema.trueOrFalse'))
    if (decl.type === 'number') {
      allowedKeys.push('min', 'max', 'whole')
      for (const bound of ['min', 'max']) if (decl[bound] !== undefined && !Number.isFinite(decl[bound])) problem(p + '.' + bound, checkText('schema.number'))
      if (typeof decl.min === 'number' && typeof decl.max === 'number' && decl.min > decl.max) problem(p + '.min', checkText('schema.minAboveMax'))
      if (decl.whole !== undefined && typeof decl.whole !== 'boolean') problem(p + '.whole', checkText('schema.trueOrFalse'))
    }
    if (decl.type === 'choice') {
      allowedKeys.push('allowed', 'from')
      if (decl.from !== undefined) {
        const match = typeof decl.from === 'string' && /^([a-z][a-z0-9-]*)\.([A-Za-z][\w-]*)$/.exec(decl.from)
        if (!match || !sources.includes(match[1])) problem(p + '.from', checkText('schema.sourceAndField'))
        if (decl.allowed !== undefined) problem(p + '.allowed', checkText('schema.allowedOrFrom'))
      } else if (!Array.isArray(decl.allowed) || !decl.allowed.length || !decl.allowed.every(text) || new Set(decl.allowed).size !== decl.allowed.length) problem(p + '.allowed', checkText('schema.distinctChoices'))
    }
    if (element === 'record') {
      allowedKeys.push('in')
      if (!member(decl.in, refs)) problem(p + '.in', checkText('schema.declaredSourceOrKind'))
    }
    if (element === 'object') {
      allowedKeys.push('fields')
      if (nested) problem(p, checkText('schema.nestedObject'))
      else checkInputs(decl.fields, p + '.fields', refs, sources, problem, true)
    }
    keys(decl, allowedKeys, p, problem)
    if (Object.hasOwn(decl, 'default')) {
      if (decl.required === true) problem(p + '.default', checkText('schema.requiredDefault'))
      else if (!(decl.type === 'date' && member(decl.default, ['today', 'now']))) checkValue(decl as unknown as InputDeclaration, decl.default, p + '.default', problem)
    }
  }
  return raw as Record<string, InputDeclaration>
}

function checkThen(raw: unknown, at: string, refs: string[], problem: Problem) {
  if (!Array.isArray(raw) || !raw.length) { problem(at, checkText('schema.listThen')); return }
  raw.forEach((step, index) => {
    const p = at + '.' + index
    if (!object(step)) { problem(p, checkText('schema.assertion')); return }
    const operations = ['added', 'record', 'removed', 'result', 'value', 'problems', 'fileFields'].filter(key => Object.hasOwn(step, key))
    if (operations.length !== 1) { problem(p, checkText('schema.oneAssertion')); return }
    const op = operations[0]
    keys(step, [op, 'in', ...(op === 'record' ? ['fields'] : [])], p, problem)
    const value = step[op]
    if (step.in !== undefined && !member(step.in, refs)) problem(p + '.in', checkText('schema.declaredSourceOrKind'))
    if (op === 'result' || op === 'problems') {
      if (!Array.isArray(value) || !value.every(entry => object(entry) || (op === 'result' && text(entry)))) problem(p + '.' + op, checkText('schema.expectedRecords'))
    } else if (op === 'removed' || op === 'record') {
      if (!text(value)) problem(p + '.' + op, checkText('schema.recordId'))
      if (op === 'record' && !object(step.fields)) problem(p + '.fields', checkText('schema.expectedFields'))
    } else if (!object(value)) problem(p + '.' + op, checkText('schema.expectedValues'))
  })
}

function checkExamples(action: Row, inputs: Record<string, InputDeclaration>, refs: string[], at: string, probe: ManifestProbe, problem: Problem) {
  const errors = object(action.errors) ? Object.keys(action.errors) : []
  const covered = new Set<string>()
  if (action.examples !== undefined && !Array.isArray(action.examples)) problem(at + '.examples', checkText('schema.examplesList'))
  if (Array.isArray(action.examples)) action.examples.forEach((example, index) => {
    const p = at + '.examples.' + index
    if (!object(example)) { problem(p, checkText('schema.example')); return }
    keys(example, ['meaning', 'input', 'expect', 'then', 'today', 'data', 'replace', 'help'], p, problem)
    wording(example, ['meaning'], p, problem)
    const expected = example.expect === undefined ? 'ok' : example.expect
    if (!member(expected, [...errors, ...HOST_CODES, ...DECLARABLE_CODES])) problem(p + '.expect', checkText('schema.unknownResultCode'))
    else covered.add(expected)
    if (!object(example.input)) problem(p + '.input', checkText('schema.inputValues'))
    else if (expected !== 'invalid-input') checkInputValues(inputs, example.input, problem, p + '.input')
    if (expected === 'ok' || example.then !== undefined) checkThen(example.then, p + '.then', refs, problem)
    if (example.today !== undefined && !(typeof example.today === 'string' && isDay(example.today))) problem(p + '.today', checkText('schema.calendarDay'))
    if (example.help !== undefined && typeof example.help !== 'boolean') problem(p + '.help', checkText('schema.trueOrFalse'))
    if (example.data !== undefined && !member(example.data, ['as-is', 'no-file'])) problem(p + '.data', checkText('schema.asIsOrNoFile'))
    if (example.replace !== undefined) {
      if (!object(example.replace)) problem(p + '.replace', checkText('schema.replaceMap'))
      else for (const [name, value] of Object.entries(example.replace)) {
        if (!extensionRelativePath(name) || /[\\/]/.test(name)) problem(p + '.replace.' + name, checkText('schema.fileName'))
        const exists = (path: string) => probe.fileExists('test-files/' + path) || probe.dirExists('test-files/' + path)
        const fixture = exampleFixtureName(value, exists)
        if (!fixture || !exists(fixture)) problem(p + '.replace.' + name, checkText('schema.fixtureInside'))
      }
    }
  })
  if (action.access === 'write') for (const code of ['ok', ...errors]) if (!covered.has(code)) {
    problem(at + '.examples', checkText('schema.missingExample', { code }))
  }
}

export function checkActionDeclarations(raw: unknown, sources: string[], recordKinds: string[], probe: ManifestProbe, problem: Problem): Record<string, ActionDeclaration> {
  if (raw === undefined) return {}
  if (!object(raw)) { problem('actions', checkText('schema.actionsObject')); return {} }
  const refs = [...sources, ...recordKinds]
  for (const [name, action] of Object.entries(raw)) {
    const at = 'actions.' + name
    if (!WORDS.test(name) || member(name, ['refresh', 'undo', 'help'])) problem(at, checkText('schema.reservedActionId'))
    if (!object(action)) { problem(at, checkText('schema.actionDeclaration')); continue }
    keys(action, ['title', 'description', 'access', 'uses', 'inputs', 'returns', 'errors', 'examples'], at, problem)
    wording(action, ['title', 'description'], at, problem)
    if (!member(action.access, ['read', 'write'])) problem(at + '.access', checkText('schema.readOrWrite'))
    if (!Array.isArray(action.uses)) problem(at + '.uses', checkText('schema.listUses'))
    else action.uses.forEach((ref, i) => { if (!member(ref, refs)) problem(at + '.uses.' + i, checkText('schema.unknownUse')) })
    const inputs = action.inputs === undefined ? {} : checkInputs(action.inputs, at + '.inputs', refs, sources, problem)
    if (!object(action.returns)) problem(at + '.returns', checkText('schema.declareReturns'))
    else {
      const returns = action.returns
      const p = at + '.returns'
      keys(returns, returns.type === 'nothing' ? ['type', 'meaning'] : ['type', 'meaning', 'of'], p, problem)
      wording(returns, ['meaning'], p, problem)
      if (!member(returns.type, ['record', 'records', 'nothing'])) problem(p + '.type', checkText('schema.returnsType'))
      else if (returns.type !== 'nothing' && !member(returns.of, refs)) problem(p + '.of', checkText('schema.declaredSourceOrKind'))
    }
    if (action.errors !== undefined) {
      if (!object(action.errors)) problem(at + '.errors', checkText('schema.errorsMap'))
      else for (const [code, message] of Object.entries(action.errors)) {
        if (!WORDS.test(code) || HOST_CODES.includes(code)) problem(at + '.errors.' + code, checkText('schema.reservedErrorCode'))
        if (!text(message)) problem(at + '.errors.' + code, checkText('schema.errorMessage'))
      }
    }
    checkExamples(action, inputs, refs, at, probe, problem)
  }
  return raw as Record<string, ActionDeclaration>
}
