// A records-file connector: a JSON or YAML file that holds records, which the user owns and
// another app may also write (a reading app's books.json, a tool's tasks.yaml). Driven by a
// contract like the other engines (format "json" or "yaml").
//
// Writes are surgical. Every value that doesn't change keeps the text the file has for it: keys
// the contract doesn't know (in every record and at the top level), records the plan doesn't
// touch, the file's indentation, key order, line endings, BOM and final newline. Only what
// changes is written, in the file's own layout:
//   JSON  The file is scanned for where each value sits. A changed record keeps the text of every
//         key that didn't change; a changed key gets new text, laid out with the file's indent
//         (2 or 4 spaces, tabs, or none for a one-line file). New keys go at the end of their object.
//   YAML  The change is made on the `yaml` package's Document, which keeps comments and styles.
//         Only the values that change take the Document's text, put into the original text in
//         place of the old, so untouched records, everything around them and every field of a
//         changed record the plan doesn't change keep their bytes (comments, spacing, quoting,
//         number spelling, tags, block style). A record laid out in a way that can't be edited
//         like that (explicit `? key` pairs, tabs) is refused (cant-move). A comment directly
//         above a record goes with that record: it stays when the record above is removed, and
//         goes when its own record is. A file where that
//         can't be done (records in a flow list such as `[ … ]`, a file field that isn't there
//         yet) is written whole by the Document, which still keeps comments.
//         Text is written so YAML 1.1 readers (PyYAML, Ruby, Go yaml.v2) read the same text: a
//         new value they'd read as something else (yes, off, 12:30, 2026-01-01, 0123) is quoted,
//         unless the file already writes that field plain, as the app that wrote it reads it.
//         Merge keys (`<<: *defaults`) are applied on read and kept on a write. A write that would
//         change or remove values an alias elsewhere shares is refused (cant-move).
// Then the safe-write steps (kit/file-safety.mjs): change a copy, check it, call CoOperate's
// verify, check the original hasn't changed since it was read, and swap the copy in.
//
// The contract:
//   format      "json" or "yaml".
//   records     the path to the records, such as "books" or "library.books"; "" when the file is
//               the records.
//   keyedBy     when the records are an object keyed by their identifier, { "isbn1": {…}, … },
//               rather than a list: the field each key is. It's the identifier, and it has no path.
//   identifier  the field that picks out one record. `normalize` on it: "case" (the default:
//               trimmed, ignoring case) or "digits" (only digits and X count, so
//               "978-0-00-000001-1" and "9780000000011" are the same; an identifier with neither is
//               compared as text). A record's id (in read, snapshot and `changed`) is its
//               identifier as the file has it, trimmed. A number the file has is compared by its
//               exact text, so ids beyond 2^53 stay apart.
//   fields      keyed by the name actions use. Each has
//                 path     the key in the record: "title"; dotted for nested, "publisher.name";
//                          "authors[].name" reads a list of objects as a list of their names.
//                 type     text, number, date, choice, yesno or list (`of`: "text" or "number").
//                 rules    required, allowed, min, max, whole, decimals, format "email", and for
//                          yesno an optional `values: [yes word, no word]` when the file uses words.
//                 absent   "omit" (the default): a value of null is written by leaving the key out.
//                          "null": written as null. Can be set for the whole contract. Text that's
//                          empty ("") is text, and is written as given.
//   fileFields  values outside the records, keyed by name: { path, type, onWrite, equals }.
//               onWrite "today" sets it on every write, to write's { today } or else today's local
//               date; that's part of the intended change, so it's never counted as an unplanned
//               one. `equals` is a check (below).
//   check       { path, equals } or a list of them: values the file must have, such as
//               { "path": "version", "equals": 2 }. A file that doesn't match is a contract error:
//               read and write refuse it, and check() reports it.
//
// Problems: check() gives each record's problems with its `row`: its index in the list, or its
// key for keyed records (its index, where the file has the same key twice). A set or remove may
// name a record by `row` instead of `id`, but only one whose identifier is missing or used twice.
//
// Writing (kit/file-safety.mjs): prepare(plan, opts) -> { changed, commit, discard } writes and
// checks the copy and calls verify; commit() -> { changed, restore } swaps it in; write(plan,
// opts) is both.
import { Exact, clone, deepEqual, exactOut, hasOwn, holdsExactly, isObj, isPlain, matchItems, misreadAs, put, round, toYaml } from './recordValues'
import {yamlComments} from '../yamlComments'
import {blockPairs,bodyTail,itemBody,itemLead,itemTail,keptComments,lineStart,noBlankEnd,fieldText,shiftLines,within,yamlItemSpans,yamlKeyColumn,yamlNodeAt,type PairSpan} from './yamlLayout'
import {dateCodec} from '../csv/values'
import {isMergeKey,yamlReader} from './yamlReader'
import {flowMemberText,renderFlow,renderFlowDocument} from './yamlFlow'
import {allowedChoice} from '../../../../shared/choices'
import {discoverRecordFields} from '../recordDiscovery'
import { parseDocument, stringify as stringifyYaml, isMap, isSeq, isScalar, isAlias, isPair, isNode, visit, Pair, Scalar } from 'yaml'
import type {Document, YAMLMap, YAMLSeq, Node as YamlNode} from 'yaml'
import type {Node as JsonNode} from 'jsonc-parser'
import { fingerprintOf, type SourceMessage } from '../../fileSafety'
import { englishT } from '../../../../shared/i18n'
import { findNodeAtLocation } from 'jsonc-parser'
import {readJsonTree, readJsonValue, jsonEntries, repeatedJsonKeys, editJsonRecords} from './jsonText'
import { basename } from 'node:path'
import { SourceError, readOnce, canWrite, writeSourceCopy, swapper, target, placeNew, discardSourceCopy, type BeforeSourceSwap } from '../../safeWrite'

type Bag = Record<string, unknown>
interface Field {type: string; path?: string; normalize?: string; required?: boolean; allowed?: string[]; of?: string; min?: number; max?: number; whole?: boolean; decimals?: number; format?: string; values?: string[]; absent?: string; equals?: unknown; onWrite?: string}
export interface RecordsContract {format: string; identifier?: string; keyedBy?: string; records?: string; normalize?: string; absent?: string; fields?: Record<string,Field>; fileFields?: Record<string,Field>; check?: {path:string;equals:unknown} | {path:string;equals:unknown}[]}
interface FieldPath {head:string[];each:string[]|null}
interface Paths {records:string[]; fields: Record<string,FieldPath>;file:Record<string,FieldPath>; checks:{path:string[];equals:unknown;name:string}[]}
interface Row {id:string|null;index:number;key?:string;raw:unknown;fields:Bag;bad:Record<string,string>;notRecord?:boolean;dups:string[];node?:unknown}
interface Item {orig:number;raw:unknown;key?:string;touched:boolean}
interface ShownRow {id:string|null;row:string|number;fields:Bag}
interface WriteOptions {today?:string; tamper?:(path:string)=>unknown;verify?:(snapshot:Record<string,string>,changed:string[],extra:{rows:ShownRow[]})=>unknown}
interface PlanStep {op:'add'|'set'|'remove';id?:unknown;row?:string|number;fields:Bag}
type Block = YAMLSeq<YamlNode|null>|YAMLMap<YamlNode,YamlNode|null>
interface ParsedEntry {raw:unknown; key?:string; dups:string[]; node?:unknown}
function collection(node: unknown): Block {
  if (!isSeq(node) && !isMap(node)) throw new SourceError('contract',{ key: 'engines:records.noYamlListOrMap' })
  return node as Block
}
const isEmail = (text: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)
const TYPES = ['text', 'number', 'date', 'choice', 'yesno', 'list']
const BOM = '﻿'
const INEXACT = () => englishT('engines:records.inexact')
// Duplicate keys are read (and reported) rather than refused; integers are read exactly.
const YAML_OPTIONS = { prettyErrors: false, uniqueKeys: false, intAsBigInt: true, keepSourceTokens: true }

// An identifier as text, trimmed; null when there's none.
function idForm(v: unknown) {
  if (v === null || v === undefined || Number.isNaN(v)) return null
  const s = (v instanceof Exact ? v.text : String(v)).trim()
  return s === '' ? null : s
}
const isoDate = dateCodec()
const isDate = (value: unknown) => typeof value === 'string' && isoDate.read(value) !== undefined
const localToday = () => { const now = new Date(); return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10) }
const lineCol = (text: string, pos: number) => { const before = text.slice(0, pos).split('\n'); return { line: before.length, col: before[before.length - 1].length + 1 } }
// A value, named for a message.
const describe = (v: unknown) => (v === undefined ? englishT('engines:records.describe.nothing') : v === null ? englishT('engines:records.describe.null') : typeof v === 'string' ? englishT('engines:records.describe.text', { text: v }) : Array.isArray(v) ? englishT('engines:records.describe.aList') : typeof v === 'object' ? englishT('engines:records.describe.anObject') : String(v))

// "a.b" → { head: ['a', 'b'], each: null }; "authors[].name" → { head: ['authors'], each: ['name'] }.
function parsePath(p: unknown, what: string): FieldPath {
  if (typeof p !== 'string' || p.trim() === '') throw new SourceError('contract', { key: 'engines:records.noPath', params: { what } })
  const parts = p.split('[]')
  if (parts.length > 2) throw new SourceError('contract', { key: 'engines:records.pathTwoEach', params: { what, path: p } })
  const segs = (s: string) => (s === '' ? [] : s.split('.'))
  const head = segs(parts[0]); const each = parts.length === 2 ? segs(parts[1].replace(/^\./, '')) : null
  if (head.length === 0 || [...head, ...(each ?? [])].some(s => s === '' || s === '__proto__')) throw new SourceError('contract', { key: 'engines:records.notAPath', params: { what, path: p } })
  return { head, each }
}
const getAt = (o: unknown, segs: string[]) => { let v = o; for (const s of segs) { if (!isObj(v) || !hasOwn(v, s)) return undefined; v = v[s] } return v }
function writePath(o: unknown, segs: string[], v: unknown): string | null {
  let cur = o as Bag
  for (const s of segs.slice(0, -1)) {
    if (!hasOwn(cur, s) || cur[s] === null) put(cur, s, {})
    else if (!isObj(cur[s])) return s
    cur = cur[s] as Bag
  }
  put(cur, segs[segs.length - 1], v)
  return null
}
function setAt(o: unknown, segs: string[], v: unknown, what: string) {
  const blocked = writePath(o,segs,v)
  if (blocked !== null) throw new SourceError('contract', { key: 'engines:records.blockedPath', params: { what, blocked, path: segs.join('.') } })
}
function deleteAt(o: unknown, segs: string[]) {
  const parent = getAt(o, segs.slice(0, -1))
  if (isObj(parent)) delete parent[segs[segs.length - 1]]
}

// ---------- YAML: the text of each item ----------

// The keys of a YAML map (and of the maps inside it) whose value is the same in both, but whose
// text isn't (fieldText; in an inline map, from the key to the end of the value).
type Reader = ReturnType<typeof yamlReader>
function keptText(a:unknown, aText:string, Ra:Reader, b:unknown, bText:string, Rb:Reader, at:string[] = []): string[] {
  if (!isMap<YamlNode,YamlNode|null>(a) || !isMap<YamlNode,YamlNode|null>(b)) return []
  const textOf = (t:string, p:Pair<YamlNode,YamlNode|null>, flow:unknown) => {
    if (!flow) return fieldText(t, p)
    const end = (p.value ?? p.key).range?.[2]
    return p.key.range && end !== undefined ? t.slice(p.key.range[0], end).trimEnd() : null
  }
  const lost:string[] = []
  for (const p of a.items) {
    const k = Ra.keyText(p.key); const q = b.items.find(x => Rb.keyText(x.key) === k)
    if (!q) continue
    if (!deepEqual(Ra.js(p.value), Rb.js(q.value))) lost.push(...keptText(p.value, aText, Ra, q.value, bText, Rb, [...at, k]))
    else if (textOf(aText, p, a.flow) === null || textOf(aText, p, a.flow) !== textOf(bText, q, b.flow)) lost.push([...at, k].join('.'))
  }
  return lost
}

export function jsonConnector(path:string, contract: RecordsContract) {
  const { fields = {}, fileFields = {}, keyedBy } = contract
  const keyed = keyedBy !== undefined
  const identifier = (contract.identifier ?? keyedBy)!
  const format = contract.format
  const recordsPath = contract.records ?? ''
  const normalize = contract.normalize ?? fields[identifier]?.normalize ?? 'case'
  const fileChecks = [contract.check ?? []].flat()
  const name = basename(path)
  let lastRead: string|null = null
  let checkedFingerprint: string|null = null
  let checkedRows = new Set<string|number>()
  let paths: Paths

  // Settings this engine can't honour are a contract error, not a crash.
  function checkContract() {
    if (paths) return
    if (format !== 'json' && format !== 'yaml') throw new SourceError('contract', { key: 'engines:records.formatJsonOrYaml' })
    if (typeof recordsPath !== 'string') throw new SourceError('contract', { key: 'engines:records.recordsPath' })
    if (keyed) {
      if (typeof keyedBy !== 'string' || !fields[keyedBy]) throw new SourceError('contract', { key: 'engines:records.keyedByField', params: { field: String(keyedBy) } })
      if (contract.identifier !== undefined && contract.identifier !== keyedBy) throw new SourceError('contract', { key: 'engines:records.keyedIdentifier', params: { keyedBy, identifier: String(contract.identifier) } })
      if (fields[keyedBy].path !== undefined) throw new SourceError('contract', { key: 'engines:records.keyNoPath', params: { field: keyedBy } })
      if (fields[keyedBy].type !== 'text') throw new SourceError('contract', { key: 'engines:records.keyText', params: { field: keyedBy } })
    }
    if (!fields[identifier]) throw new SourceError('contract', { key: 'engines:shared.identifierNotField', params: { identifier } })
    if (normalize !== 'case' && normalize !== 'digits') throw new SourceError('contract', { key: 'engines:records.normalize' })
    if (recordsPath === '' && (Object.keys(fileFields).length || fileChecks.length)) throw new SourceError('contract', { key: 'engines:records.onlyRecords' })
    const p: Paths = { records: [], fields: {}, file: {}, checks: [] }
    for (const [k, f] of Object.entries(fields)) {
      if (!TYPES.includes(f.type)) throw new SourceError('contract', { key: 'engines:records.fieldType', params: { field: k, type: String(f.type), types: TYPES.join(', ') } })
      if (f.decimals !== undefined && !(Number.isInteger(f.decimals) && f.decimals >= 0)) throw new SourceError('contract', { key: 'engines:records.decimals', params: { field: k } })
      if (f.type === 'choice' && !Array.isArray(f.allowed)) throw new SourceError('contract', { key: 'engines:records.choiceNoAllowed', params: { field: k } })
      if (f.type === 'yesno' && f.values !== undefined && !(Array.isArray(f.values) && f.values.length === 2)) throw new SourceError('contract', { key: 'engines:records.yesnoValues', params: { field: k } })
      if ((f.absent ?? contract.absent ?? 'omit') !== 'omit' && (f.absent ?? contract.absent) !== 'null') throw new SourceError('contract', { key: 'engines:records.absent', params: { field: k } })
      if (keyed && k === identifier) continue
      p.fields[k] = parsePath(f.path ?? k, englishT('engines:records.what.field', { field: k }))
      if (p.fields[k].each && f.type !== 'list') throw new SourceError('contract', { key: 'engines:records.eachList', params: { field: k } })
      if (k === identifier && (p.fields[k].each || f.type === 'list')) throw new SourceError('contract', { key: 'engines:records.identifierOne', params: { field: k } })
    }
    for (const [k, f] of Object.entries(fileFields)) {
      if (f.type !== undefined && !TYPES.includes(f.type)) throw new SourceError('contract', { key: 'engines:records.fileFieldType', params: { field: k, type: String(f.type), types: TYPES.join(', ') } })
      if (f.onWrite !== undefined && f.onWrite !== 'today') throw new SourceError('contract', { key: 'engines:records.onWrite', params: { field: k } })
      if (f.onWrite === 'today' && (f.type ?? 'date') !== 'date') throw new SourceError('contract', { key: 'engines:records.onWriteDate', params: { field: k } })
      p.file[k] = parsePath(f.path ?? k, englishT('engines:records.what.fileField', { field: k }))
      if (p.file[k].each) throw new SourceError('contract', { key: 'engines:records.fileFieldEach', params: { field: k } })
      if (hasOwn(f, 'equals')) p.checks.push({ path: p.file[k].head, equals: f.equals, name: k })
    }
    for (const c of fileChecks) {
      if (!isObj(c) || !hasOwn(c, 'equals')) throw new SourceError('contract', { key: 'engines:records.checkShape' })
      p.checks.push({ path: parsePath(c.path, englishT('engines:records.what.check')).head, equals: c.equals, name: c.path })
    }
    p.records = recordsPath === '' ? [] : parsePath(recordsPath, englishT('engines:records.what.records')).head
    paths = p
  }

  const sameId = (v:unknown) => {
    const s = idForm(v); if (s === null) return null
    if (normalize === 'digits') { const d = s.toUpperCase().replace(/[^0-9X]/g, ''); if (d) return `#${d}` }
    return `=${s.toLowerCase()}`
  }
  const yesno = (f:Field) => f.values ?? null
  const absentOf = (f:Field) => f.absent ?? contract.absent ?? 'omit'

  // One value as the contract reads it, and the problem if it doesn't fit its type.
  function readValue(f: Field, v:unknown): {v:unknown;bad?:string} {
    if (v === undefined || v === null) return { v: null }
    if (v instanceof Exact) return f.type === 'text' ? { v: v.text } : { v: v.text, bad: f.type === 'number' ? INEXACT() : f.type === 'date' ? englishT('engines:shared.notADate') : f.type === 'list' ? englishT('engines:records.notAList') : f.type === 'choice' ? englishT('engines:shared.notOneOf', { allowed: f.allowed!.join(', ') }) : englishT('engines:shared.notYesNo') }
    switch (f.type) {
      case 'text':
        if (typeof v === 'string') return { v }
        if (typeof v === 'number' || typeof v === 'boolean') return { v: String(v) }
        return { v: null, bad: englishT('engines:shared.notText') }
      case 'number':
        if (typeof v !== 'number') return { v, bad: englishT('engines:records.notANumber') }
        return { v: f.decimals !== undefined && Number.isFinite(v) ? round(v, f.decimals) : v }
      case 'date': return isDate(v) ? { v } : { v, bad: englishT('engines:shared.notADate') }
      // A choice in another case reads as the allowed value.
      case 'choice': { if (typeof v !== 'string') return { v, bad: englishT('engines:shared.notOneOf', { allowed: f.allowed!.join(', ') }) }; return { v: allowedChoice(f.allowed!, v) ?? v } }
      case 'yesno': {
        if (typeof v === 'boolean') return { v }
        const w = yesno(f); const i = w && typeof v === 'string' ? w.findIndex(x => x.toLowerCase() === v.trim().toLowerCase()) : -1
        return i < 0 ? { v, bad: w ? englishT('engines:records.notWords', { words: w }) : englishT('engines:shared.notYesNo') } : { v: i === 0 }
      }
      case 'list': {
        if (!Array.isArray(v)) return { v, bad: englishT('engines:records.notAList') }
        if (v.some(x => x === null || (typeof x === 'object' && !(x instanceof Exact)))) return { v, bad: englishT('engines:shared.notListOfValues') }
        const shown = v.map(x => (x instanceof Exact ? x.text : x))
        if (f.of === 'number' && v.some(x => x instanceof Exact)) return { v: shown, bad: INEXACT() }
        if (f.of === 'number' && shown.some(x => typeof x !== 'number')) return { v: shown, bad: englishT('engines:records.notListOfNumbers') }
        return { v: f.of === 'text' ? shown.map(String) : shown }
      }
    }
    throw new SourceError('contract', { key: 'engines:records.unknownType', params: { type: String(f.type) } })
  }
  function readField(f:Field, p:FieldPath, raw:unknown):{v:unknown;bad?:string} {
    if (!p.each) return readValue(f, getAt(raw, p.head))
    const arr = getAt(raw, p.head)
    if (arr === undefined || arr === null) return { v: null }
    if (!Array.isArray(arr)) return { v: arr, bad: englishT('engines:records.notAList') }
    const vals = arr.map(e => (p.each!.length ? getAt(e, p.each!) : e))
    if (vals.some(x => x === undefined)) return { v: vals, bad: englishT('engines:shared.notListOfValues') }
    return readValue(f, vals)
  }
  // A record: its id, its fields as the contract reads them, and their problems. `key` is its key
  // for keyed records, which is its identifier.
  function readRecord(raw:unknown, index=0, key?:string): Row {
    const out:Bag = {}; const bad:Record<string,string> = {}
    if (!isObj(raw)) {
      for (const k of Object.keys(fields)) out[k] = null
      if (keyed) out[identifier] = key
      return { id: keyed ? idForm(key) : null, index, key, raw, fields: out, bad, notRecord: true, dups: [] }
    }
    for (const [k, f] of Object.entries(fields)) {
      if (keyed && k === identifier) { out[k] = key; continue }
      const c = readField(f, paths.fields[k], raw); out[k] = c.v; if (c.bad) bad[k] = c.bad
    }
    return { id: idForm(out[identifier]), index, key, raw, fields: out, bad, dups: [] }
  }
  // The contract field a key's dotted path belongs to, if any.
  const fieldOfPath = (d:string) => Object.keys(fields).find(k => { const h = paths.fields[k]?.head.join('.'); return h !== undefined && (h === d || h.startsWith(`${d}.`) || d.startsWith(`${h}.`)) }) ?? null
  const problemsOf = ({ fields: f0, bad = {}, notRecord, dups = [] }: Row) => {
    if (notRecord) return [{ field: null, problem: englishT('engines:records.notRecord') }]
    const p = dups.map(d => ({ field: fieldOfPath(d), problem: englishT('engines:records.keyTwice', { key: d }) }))
    for (const [k, f] of Object.entries(fields)) {
      const v = f0[k]
      if (bad[k]) { p.push({ field: k, problem: bad[k] }); continue }
      // Empty text is text, but a required field needs some.
      const blank = f.type === 'text' && typeof v === 'string' && v.trim() === ''
      if (v === null || v === undefined || blank || (f.type === 'list' && Array.isArray(v) && v.length === 0)) { if (f.required) p.push({ field: k, problem: englishT('engines:shared.required') }); continue }
      if (f.type === 'choice' && !f.allowed!.includes(v as string)) p.push({ field: k, problem: englishT('engines:shared.notOneOf', { allowed: f.allowed!.join(', ') }) })
      if (f.type === 'number' && (!Number.isFinite(v) || (f.min !== undefined && Number(v) < f.min) || (f.max !== undefined && Number(v) > f.max) || (f.whole && !Number.isInteger(v)))) p.push({ field: k, problem: englishT('engines:shared.notValidNumber') })
      if (f.type === 'text' && f.allowed && !f.allowed!.includes(v as string)) p.push({ field: k, problem: englishT('engines:shared.notOneOf', { allowed: f.allowed!.join(', ') }) })
      if (f.format === 'email' && (typeof v !== 'string' || !isEmail(v))) p.push({ field: k, problem: englishT('engines:shared.notEmail') })
    }
    return p
  }
  // Identifiers more than one record has, compared as the contract says.
  const duplicates = (rows: Row[]) => {
    const seen = new Map()
    for (const r of rows) { const k = sameId(r.id); if (k !== null) seen.set(k, (seen.get(k) ?? 0) + 1) }
    return new Set([...seen].filter(([, n]) => n > 1).map(([k]) => k))
  }
  // A record's row: its index, or for keyed records its key (its index, if the key is there twice).
  const rowOf = (r:Row, s:{keyCount:Map<string|undefined,number>}) => (keyed && s.keyCount.get(r.key) === 1 ? r.key! : r.index)
  // The file fields' values and problems, and the checks that don't match.
  function fileState(root:unknown) {
    const values:Bag = {}; const problems = []
    for (const [k, f] of Object.entries(fileFields)) {
      const c = f.type ? readValue(f, getAt(root, paths.file[k].head)) : { v: getAt(root, paths.file[k].head) ?? null }
      values[k] = c.v; if (c.bad) problems.push({ id: null, field: k, problem: c.bad })
    }
    const shown = (v:unknown) => JSON.stringify(v ?? null, exactOut)
    const mismatched = paths.checks.filter(c => !deepEqual(getAt(root, c.path), c.equals)).map(c => ({ id: null, field: c.name, problem: englishT('engines:records.checkMismatch', { expected: String(JSON.stringify(c.equals)), found: shown(getAt(root, c.path)) }) }))
    return { values, problems, mismatched }
  }

  // The file, parsed from one read of its bytes, with what a write needs to keep its text.
  function load(p = path, { allowMismatch = false, input }: {allowMismatch?:boolean;input?:Buffer} = {}) {
    checkContract()
    const { bytes, fp } = input ? {bytes:input, fp:fingerprintOf(input)} : readOnce(p)
    let text: string
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    } catch {
      throw new SourceError('contract', { key: 'engines:records.invalidUtf8', params: { file: basename(p) } })
    }
    const bom = text.startsWith(BOM); if (bom) text = text.slice(1)
    const eol = text.includes('\r\n') ? '\r\n' : '\n'
    const name = basename(p)
    if (text.trim() === '') throw new SourceError('contract', { key: 'engines:records.empty', params: { file: name } })
    let root:unknown; let doc:Document|undefined; let tree:JsonNode|undefined; let jsonContainer:JsonNode|undefined; let yamlContainer:Block|undefined; let entries:ParsedEntry[]; let outsideDups:string[]
    const where = recordsPath ? englishT('engines:records.where', { path: recordsPath }) : ''
    const shape = (ok:boolean) => {
      if (paths.records.length && !isObj(root)) throw new SourceError('contract', { key: 'engines:records.noObjectAt', params: { file: name, path: recordsPath } })
      if (!ok) throw new SourceError('contract', keyed ? { key: 'engines:records.noKeyedRecords', params: { keyedBy: String(keyedBy), where, file: name } } : { key: 'engines:records.noListRecords', params: { where, file: name } })
    }
    if (format === 'json') {
      if (/\.(jsonl|ndjson)$/i.test(name)) throw new SourceError('contract', { key: 'engines:shared.jsonLines', params: { file: name } })
      tree = readJsonTree(text, name)
      const numberValue = (source: string, value: number) => holdsExactly(source, value) ? value : new Exact(source)
      root = readJsonValue(text, tree, numberValue)
      jsonContainer = findNodeAtLocation(tree, paths.records)
      shape(jsonContainer?.type === (keyed ? 'object' : 'array'))
      entries = jsonEntries(jsonContainer!).map(({key,node}) => ({key, raw: readJsonValue(text,node,numberValue), dups: repeatedJsonKeys(node)}))
      outsideDups = repeatedJsonKeys(tree, jsonContainer)
    } else {
      doc = parseDocument(text, YAML_OPTIONS)
      if (doc.errors.length) {
        const e = doc.errors[0]; const at = e.linePos?.[0] ?? (e.pos ? lineCol(text, e.pos[0]) : null)
        if (/multiple documents/i.test(e.message)) throw new SourceError('contract', { key: 'engines:records.multipleYaml', params: { file: name } }, { error: e.message })
        throw new SourceError('contract', { key: 'engines:records.invalidYaml', params: { file: name, at: at ? englishT('engines:records.lineColumn', { line: at.line, column: at.col }) : '' } }, { error: e.message })
      }
      const R = yamlReader(doc, name)
      root = R.js(doc.contents)
      let container = yamlNodeAt(doc, paths.records)
      if (isAlias(container)) container = R.resolve(container)
      shape(keyed ? isMap(container) : isSeq(container))
      yamlContainer = collection(container)
      if (isMap<YamlNode,YamlNode|null>(yamlContainer) && yamlContainer.items.some(it => isMergeKey(it.key))) throw new SourceError('contract', { key: 'engines:records.mergedRecords', params: { file: name } })
      entries = isMap<YamlNode,YamlNode|null>(yamlContainer) ? yamlContainer.items.map(it => ({ key: R.keyText(it.key), raw: R.js(it.value), node: it.value, dups: R.dups(it.value) })) : yamlContainer.items.map(n => ({ raw: R.js(n), node: n, dups: R.dups(n) }))
      outsideDups = R.dups(doc.contents, [], container)
    }
    const file = fileState(root)
    if (file.mismatched.length && !allowMismatch) throw new SourceError('contract', { key: 'engines:records.notContractFile', params: { file: name, problems: file.mismatched.map(m => englishT('engines:records.fieldProblem', { field: m.field, problem: m.problem })).join('; ') } }, file.mismatched)
    const rows = entries.map((e, i) => ({ ...readRecord(e.raw, i, e.key), dups: e.dups, node: e.node }))
    const keyCount = new Map<string|undefined,number>(); for (const r of rows) keyCount.set(r.key, (keyCount.get(r.key) ?? 0) + 1)
    return { text, bom, eol, root, doc, tree, jsonContainer, yamlContainer, rows, file, fp, outsideDups, keyCount }
  }

  // The text of each record and of the file around the records, for the byte check.
  type State = ReturnType<typeof load>
  function textParts(s:State, changedFileKeys:string[], recordsSpan: number[]|null = null) {
    if (format === 'json') {
      const spans = [s.jsonContainer!, ...changedFileKeys.map(k => findNodeAtLocation(s.tree!, paths.file[k].head))]
      return { records: jsonEntries(s.jsonContainer!).map(({element}) => s.text.slice(element.offset, element.offset + element.length)), outside: spans.every(Boolean) ? mask(s.text, spans.map(n => [n!.offset, n!.offset + n!.length])) : null }
    }
    const spans = [recordsSpan ?? s.yamlContainer!.range, ...changedFileKeys.map(k => yamlNodeAt(s.doc!, paths.file[k].head)?.range)]
    return { records: [], outside: spans.every(Boolean) ? mask(s.text, spans.map(r => [r![0], r![1]])) : null }
  }
  const mask = (t:string, spans:number[][]) => { let out = t; for (const [a, b] of [...spans].sort((x, y) => y[0] - x[0])) out = out.slice(0, a) + '\u0000' + out.slice(b); return out }
  // The records as an object or a list, from what the plan leaves.
  const recordsValue = (items:Item[]) => (keyed ? items.reduce((o, it) => put(o, it.key!, it.raw), {}) : items.map(it => it.raw))
  const label = (s:State, i:number) => s.rows[i].id ?? englishT('engines:records.atRow', { row: rowOf(s.rows[i], s) })

  // A changed record's new text: its text in the file, with new text only for the values the plan
  // changed, taken from the Document's. Every other field keeps its text, comments, spacing,
  // quoting, number spelling, tags and block style. A record laid out in a way this can't edit
  // like that is refused (cant-move) rather than rewritten.
  type TextEdit = {at:number;end:number;value:string}
  function editRecords(s:State, whole:string, newDoc:Document, members:unknown[], asRead:WeakSet<object>, toEol:(x:string)=>string) {
    const R0 = yamlReader(s.doc!, name); const R1 = yamlReader(newDoc, name)
    const rendered = collection(yamlNodeAt(newDoc, paths.records)).items as unknown[]
    const cantEdit = (what:string) => new SourceError('cant-move', { key: 'engines:records.cantEdit', params: { what, file: name } })
    const isFlow = (n:unknown): n is Block => (isMap(n) || isSeq(n)) && !!n.flow
    // A rendered pair's text, laid out at `col`: its first line starts where the old one did.
    function pairText(span:PairSpan, col:number) {
      const lines = whole.slice(span.key, span.end).split('\n'); const by = col - span.col
      const shifted = shiftLines(lines.slice(1).join('\n'), by)
      if (shifted === null) return null
      return toEol(lines.length > 1 ? `${lines[0]}\n${shifted}` : lines[0])
    }
    function valueEdits(o:unknown, e:unknown, n:unknown): TextEdit[]|null {
      if (isNode(e) && asRead.has(e)) return []
      if (isScalar(o) && isScalar(n) && o.range && n.range) {
        if (o.range[0] === o.range[1] || (o.tag ?? null) !== (n.tag ?? null) || (o.anchor ?? null) !== (n.anchor ?? null)) return null
        // A block scalar, like any text on several lines, is written as a pair of its own.
        const now = whole.slice(n.range[0], n.range[1])
        if (/[\r\n]/.test(s.text.slice(o.range[0], o.range[1])) || now.includes('\n')) return null
        return [{ at: o.range[0], end: o.range[1], value: now }]
      }
      // `n` is `e` as the Document writes it; blockPairs says whether `o` is a block map.
      if (isMap(n) && !n.flow) return mapEdits(o as YAMLMap<YamlNode,YamlNode|null>, e as YAMLMap<YamlNode,YamlNode|null>, n as YAMLMap<YamlNode,YamlNode|null>)
      if (isFlow(o) && isFlow(n) && o.range && (o.anchor ?? null) === (n.anchor ?? null)) {
        try { return [{ at: o.range[0], end: o.range[1], value: renderFlow(s.text, whole, o, e as Block, n) }] }
        catch (error) { if (error instanceof SourceError) return null; throw error }
      }
      return null
    }
    function mapEdits(o:YAMLMap<YamlNode,YamlNode|null>, e:YAMLMap<YamlNode,YamlNode|null>, n:YAMLMap<YamlNode,YamlNode|null>): TextEdit[]|null {
      const was = blockPairs(s.text, o); const now = blockPairs(whole, n)
      if (!was || !now || e.items.length !== n.items.length) return null
      // A pair the Document kept still has the key's place in the file; a new one has none.
      const from = e.items.map(p => (isScalar(p.key) && p.key.range ? o.items.findIndex(q => q.key.range![0] === p.key.range![0]) : -1))
      let last = -1; let added = false
      for (const i of from) { if (i < 0) { added = true; continue } if (added || i <= last) return null; last = i }
      if (last < 0 || e.items.some((p, j) => R0.keyText(p.key) !== R1.keyText(n.items[j].key))) return null
      const col = was[0].col
      const edits:TextEdit[] = []
      for (const [j, i] of from.entries()) {
        if (i < 0) continue
        const change = valueEdits(o.items[i].value, e.items[j].value, n.items[j].value)
        if (change) { edits.push(...change); continue }
        const text = pairText(now[j], col)
        if (text === null) return null
        edits.push({ at: was[i].key, end: was[i].end, value: text })
      }
      // Pairs left out go with the comment lines above them. A run of them at the end goes from
      // the end of the last pair kept, so what follows the map keeps its text.
      const kept = new Set(from)
      for (let i = 0; i < last; i++) {
        if (kept.has(i)) continue
        let k = i; while (!kept.has(k + 1)) k++
        if (i === 0 && was[0].lead === was[0].key) {
          if (was[k + 1].lead !== lineStart(s.text, was[k + 1].key)) return null
          edits.push({ at: was[0].key, end: was[k + 1].key, value: '' })
        } else edits.push({ at: was[i].lead, end: was[k + 1].lead, value: '' })
        i = k
      }
      const fresh:string[] = []
      for (const [j, i] of from.entries()) if (i < 0) { const text = pairText(now[j], col); if (text === null) return null; fresh.push(s.eol + ' '.repeat(col) + text) }
      if (last < was.length - 1) edits.push({ at: was[last].end, end: was[was.length - 1].end, value: fresh.join('') })
      else if (fresh.length) {
        // After the comments further in than the keys, which are the last value's.
        const after = /^\r?\n(?:[ \t]*(?:#[^\n]*)?\r?\n)*(?:[ \t]*#[^\n]*)?/.exec(s.text.slice(was[last].end))?.[0] ?? ''
        const own = within(after.replace(/^\r?\n/, ''), col)
        const at = own ? was[last].end + (after.startsWith('\r') ? 2 : 1) + own.replace(/\r?\n$/, '').length : was[last].end
        edits.push({ at, end: at, value: fresh.join('') })
      }
      return edits
    }
    return (orig:number, j:number, start:number, body:string) => {
      const what = englishT('engines:records.what.record', { label: s.rows[orig].id ?? englishT('engines:records.atRow', { row: rowOf(s.rows[orig], s) }) })
      const o = s.yamlContainer!.items[orig]; const e = members[j]; const n = rendered[j]
      let edits:TextEdit[]|null
      if (keyed) {
        if (!isPair<YamlNode,YamlNode|null>(o) || !isPair<YamlNode,YamlNode|null>(e) || !isPair<YamlNode,YamlNode|null>(n)) throw cantEdit(what)
        edits = valueEdits(o.value, e.value, n.value)
        if (edits && R0.keyText(o.key) !== R1.keyText(n.key)) {
          if (!o.key.range || !n.key.range) throw cantEdit(what)
          edits.push({ at: o.key.range[0], end: o.key.range[1], value: whole.slice(n.key.range[0], n.key.range[1]) })
        }
      } else edits = valueEdits(o, e, n)
      if (!edits || edits.some(x => x.at < start || x.end > start + body.length)) throw cantEdit(what)
      let out = body
      // Last edit first, so each one's offsets still hold. Of two insertions at one place, the one
      // made later (an outer map's) goes in first, so the inner map's new pairs stay inside it.
      const order = edits.map((x, i) => ({ ...x, i })).sort((a, b) => b.at - a.at || b.end - a.end || b.i - a.i)
      for (const x of order) out = out.slice(0, x.at - start) + x.value + out.slice(x.end - start)
      return out
    }
  }

  // Around the records the plan keeps: the comments that stay of the records removed before the
  // first and after each, the length of the blank lines that go from after each (a removed last
  // record's, and those above it), and so the blank and comment lines that follow each.
  function keptAround(spans:NonNullable<ReturnType<typeof yamlItemSpans>>, s:State, items:Item[]) {
    const gone = s.rows.map((_, i) => items.some(it => it.orig === i) ? '' : keptComments(spans, s.text, i))
    const between = (from:number, to:number) => gone.slice(from, to).join('')
    const origs = items.map(it => it.orig)
    const next = (j:number) => origs[j + 1] >= 0 ? origs[j + 1] : s.rows.length
    const comments = items.map((it, j) => it.orig < 0 ? '' : between(it.orig + 1, next(j)))
    const tails = items.map((it, j) => it.orig < 0 ? '' : itemTail(spans, s.text, it.orig) + comments[j])
    const after = tails.map((tail, j) => j === items.length - 1 && items[j].orig < s.rows.length - 1 ? noBlankEnd(tail) : tail)
    return { first: between(0, next(-1)), comments, blank: tails.map((tail, j) => tail.length - after[j].length), after }
  }

  // The comments the copy has once more than the file, and those of the file it no longer has, but
  // for a removed record's (above it, in it and further in after it) and a changed or cleared
  // field's (above it, in its value and further in after it).
  function changedComments(s:State, items:Item[], now:State) {
    const spans = yamlItemSpans(s.text, s.yamlContainer)
    const R = yamlReader(s.doc!, name)
    const byOrig = new Map(items.map(it => [it.orig, it]))
    const own = spans?.starts.flatMap((start, i) => {
      const it = byOrig.get(i)
      if (it && !it.touched) return []
      if (it) {
        const node = s.rows[i].node, pairs = blockPairs(s.text, node)
        if (!pairs || !isMap<YamlNode,YamlNode|null>(node) || !isObj(it.raw)) return [[start, spans.ends[i]]]
        const raw = it.raw
        return node.items.flatMap((p, n) => {
          const k = R.keyText(p.key)
          return hasOwn(raw, k) && deepEqual(R.js(p.value), raw[k]) ? [] : [[pairs[n].lead, pairs[n].key + fieldText(s.text, p)!.length]]
        })
      }
      // Above the only record, or the first of those all removed, a comment may head the list: it stays.
      return [[items.length || i ? spans.leads[i] : start, spans.ends[i] + within(itemTail(spans, s.text, i), spans.col).length]]
    }) ?? []
    const still = new Map<string, number>()
    for (const { text } of yamlComments(now.text)) still.set(text.trim(), (still.get(text.trim()) ?? 0) + 1)
    let i = 0
    const was = yamlComments(s.text), extra = new Map(still)
    for (const { text } of was) extra.set(text.trim(), (extra.get(text.trim()) ?? 0) - 1)
    const lost = was.filter(c => {
      while (i < own.length && own[i][1] <= c.at) i++
      return !(own[i]?.[0] <= c.at)
    }).map(c => c.text.trim()).filter(text => {
      const left = still.get(text) ?? 0
      still.set(text, left - 1)
      return left <= 0
    })
    return [...lost, ...[...extra].flatMap(([text, n]) => n > 0 ? [text] : [])]
  }

  // The new file's text: the old text, with only what changed written anew.
  function renderYaml(s:State, items: Item[], changedFileKeys:string[], day:string) {
    const doc = s.doc!.clone()
    const R = yamlReader(doc, name)
    const made = new WeakSet()
    // The values the plan leaves as they are, whose text the file keeps.
    const asRead = new WeakSet()
    const cantMove = (what:string, anchor:string) => new SourceError('cant-move', { key: 'engines:records.cantMove', params: { what, file: name, anchor } }, { anchor })
    const guardSelf = (n:unknown, what:string) => { if (isNode(n) && n.anchor && R.aliased.has(n.anchor)) throw cantMove(what, n.anchor) }
    const guardTree = (n:unknown, what:string):void => {
      if (isPair(n)) { guardTree(n.key,what); guardTree(n.value,what) }
      else if (isNode(n)) visit(n, { Node(_, x) { if (x.anchor && R.aliased.has(x.anchor)) throw cantMove(what, x.anchor) } })
    }
    // Text as a block would end in blank lines that are part of it, which nothing tells from the
    // blank lines between records: it's quoted instead.
    const endsInBlankLine = (v:unknown) => /(?:^|\n)[ \t]*\n$/.test(String(v))
    const newNode = (v:unknown): YamlNode => {
      const n = doc.createNode(toYaml(v))
      visit(n, { Scalar(_, x) { made.add(x); if (misreadAs(x.value) || endsInBlankLine(x.value)) x.type = Scalar.QUOTE_DOUBLE } })
      return n
    }
    // A scalar given a new value keeps its style. Plain text becomes quoted when a YAML 1.1 reader
    // would misread it, unless it was already plain text of that kind (a yes/no word, a date):
    // that's how the file writes it.
    const setScalar = (n:Scalar, v:unknown) => {
      const was = isPlain(n) && typeof n.value === 'string' ? misreadAs(n.value) : null
      n.value = v
      const now = misreadAs(v)
      if (endsInBlankLine(v) || (isPlain(n) && now && !(now === was && (now === 'bool' || now === 'date')))) n.type = Scalar.QUOTE_DOUBLE
    }
    // The comment on a value's own line (on its header's, for a block of text).
    const commentBeside = (n:YamlNode) => {
      const block = isScalar(n) && (n.type === Scalar.BLOCK_LITERAL || n.type === Scalar.BLOCK_FOLDED)
      return block || /^.[ \t]*#/.test(s.text.slice(n.range![1] - 1)) ? n.comment?.split('\n')[0] : undefined
    }
    const sameKind = (a:unknown, b:unknown) => typeof a === typeof b || (typeof a === 'bigint' && typeof b === 'number')
    const cantLeaveOut = (what:string, k:string) => new SourceError('cant-move', { key: 'engines:records.cantLeaveOut', params: { what, field: k } }, { field: k })
    function applyYaml(node:unknown, v:unknown, what:string):YamlNode|null {
      if (isNode(node) && deepEqual(R.js(node), v)) { asRead.add(node); return node }
      guardSelf(node, what)
      if (isMap(node) && isObj(v)) {
        const merged = R.merged(node)
        const keep = []
        for (const p of node.items) {
          if (isMergeKey(p.key)) { keep.push(p); continue }
          const k = R.keyText(p.key)
          if (!hasOwn(v, k)) { if (hasOwn(merged, k)) throw cantLeaveOut(what, k); guardTree(p.key, what); guardTree(p.value, what); continue }
          p.value = applyYaml(p.value, v[k], what)
          keep.push(p)
        }
        node.items = keep
        const own = new Set(keep.filter(p => !isMergeKey(p.key)).map(p => R.keyText(p.key)))
        for (const k of Object.keys(merged)) if (!own.has(k) && !hasOwn(v, k)) throw cantLeaveOut(what, k)
        for (const k of Object.keys(v)) if (!own.has(k) && !(hasOwn(merged, k) && deepEqual(merged[k], v[k]))) node.items.push(new Pair(newNode(k), newNode(v[k])))
        return node
      }
      if (isSeq(node) && Array.isArray(v)) {
        const old = node.items
        const from = matchItems(old.map(n => R.js(n)), v)
        old.forEach((n, i) => { if (!from.includes(i)) guardTree(n, what) })
        node.items = v.map((x, j) => (from[j] >= 0 ? applyYaml(old[from[j]], x, what) : newNode(x)))
        return node
      }
      if (isScalar(node) && v !== null && typeof v !== 'object' && sameKind(node.value, v)) { node.comment = commentBeside(node); setScalar(node, v); return node }
      if (isScalar(node) && node.value instanceof Date && isDate(v)) { node.value = new Date(`${v}T00:00:00Z`); return node }
      guardTree(node, what)
      // The new value keeps the comment beside the old one; a list or map has it above its items.
      const next = newNode(v)
      if (isNode(node)) {
        const beside = commentBeside(node)
        next.commentBefore = node.commentBefore
        if (isScalar(next)) next.comment = beside
        else next.commentBefore ??= beside
      }
      return next
    }
    // How the file writes each field when it writes it as plain text of a kind a YAML 1.1 reader
    // reads as something else (yes/no words, dates): new values of that field follow it.
    const plainKind:Record<string,string> = {}
    for (const k of Object.keys(fields)) {
      const p = paths.fields[k]; if (!p || p.each) continue
      for (const r of s.rows) {
        const n = isMap(r.node) ? r.node.getIn(p.head, true) : undefined
        if (!isScalar(n) || typeof n.value !== 'string') continue
        const kind = isPlain(n) ? misreadAs(n.value) : null
        if (kind === 'bool' || kind === 'date') plainKind[k] = kind
        break
      }
    }
    const followFile = (rec:unknown) => {
      if (!isMap(rec)) return
      for (const [k, kind] of Object.entries(plainKind)) { const n = rec.getIn(paths.fields[k].head, true); if (isScalar(n) && made.has(n) && misreadAs(n.value) === kind) n.type = Scalar.PLAIN }
    }

    const targetNode = yamlNodeAt(doc, paths.records)
    if (isAlias(targetNode)) throw new SourceError('cant-move', { key: 'engines:records.aliasRecords', params: { file: name, alias: targetNode.source } })
    const container = collection(targetNode)
    const old = container.items
    const kept = new Set(items.map(it => it.orig))
    old.forEach((n, i) => { if (!kept.has(i)) guardTree(n, englishT('engines:records.what.record', { label: label(s, i) })) })
    if (items.length !== old.length || items.some((it, j) => it.orig !== j || it.touched)) guardSelf(container, englishT('engines:records.what.records'))
    const members = items.map(it => {
      if (it.orig < 0) { const n = newNode(it.raw); followFile(n); return keyed ? new Pair(newNode(it.key), n) : n }
      const what = englishT('engines:records.what.record', { label: label(s, it.orig) })
      if (!keyed) { const n = it.touched ? applyYaml(old[it.orig], it.raw, what) : old[it.orig]; if (it.touched) followFile(n); return n }
      const p = old[it.orig] as Pair<YamlNode,YamlNode|null>
      if (it.key !== s.rows[it.orig].key) { guardTree(p.key, what); p.key = newNode(it.key) }
      if (it.touched) { p.value = applyYaml(p.value, it.raw, what); followFile(p.value) }
      return p
    })
    container.items = members as Block['items']
    for (const k of changedFileKeys) {
      const head = paths.file[k].head; const n = doc.getIn(head, true); const what = englishT('engines:records.what.fileField', { field: k })
      if (isScalar(n)) { guardSelf(n, what); if (n.value instanceof Date) n.value = new Date(`${day}T00:00:00Z`); else setScalar(n, day) } else { guardTree(n, what); doc.setIn(head, newNode(day)) }
    }

    const units = [...s.text.matchAll(/\n( +)[^\s#]/g)].map(m => m[1].length)
    const spans0 = yamlItemSpans(s.text, s.yamlContainer)
    const opts = { indent: units.length ? Math.min(...units) : 2, indentSeq: keyed || !spans0 || !paths.records.length || spans0.col > yamlKeyColumn(s.text, s.doc!, paths.records), lineWidth: 0, doubleQuotedMinMultiLineLength: Infinity, flowCollectionPadding: /[[{] \S/.test(s.text) }
    let whole
    try { whole = doc.toString(opts) } catch (e) { if (e instanceof Error && e.message.startsWith('Unresolved alias (')) throw new SourceError('cant-move', { key: 'engines:records.danglingAlias', params: { file: name } }, { error: e.message }); throw e }
    const toEol = (x:string) => (s.eol === '\n' ? x : x.replace(/\r?\n/g, s.eol))
    // The serializer supplies only the replaced record fragments. All other bytes come from the source.
    const newDoc = parseDocument(whole, YAML_OPTIONS)
    const spans1 = yamlItemSpans(whole, yamlNodeAt(newDoc, paths.records))
    const metadataPaths = changedFileKeys.map(k => paths.file[k].head)
    if (s.yamlContainer!.flow) {
      return {
        text:renderFlowDocument(s.text,whole,s.doc!,doc,newDoc,[paths.records,...metadataPaths]),
        emptyBlock:false,
      }
    }
    const layoutError = () => new SourceError('cant-move', { key: 'engines:records.yamlLayout' })
    if (!spans0) throw layoutError()
    if (!items.length) {
      // A block sequence can be aligned with the owning key. Its empty flow equivalent
      // must be indented past that key, otherwise YAML would parse it as a second root.
      const keyColumn = paths.records.length ? yamlKeyColumn(s.text,s.doc!,paths.records) : -1
      const column = Math.max(spans0.col, keyColumn + 1)
      const terminator = s.text[spans0.end - 1] === '\n' ? s.eol : ''
      const stays = old.map((_, i) => keptComments(spans0, s.text, i)).join('')
      const value = ' '.repeat(column) + (keyed ? '{}' : '[]') + (stays ? s.eol + (terminator ? stays : stays.replace(/(?:[ \t]*\r?\n)+$/, '')) : terminator)
      return {text:renderFlowDocument(s.text,whole,s.doc!,doc,newDoc,metadataPaths,{at:spans0.starts[0],end:spans0.end,value}),emptyBlock:true}
    }
    if (!spans1 || spans1.starts.length !== items.length) throw layoutError()
    const edited = editRecords(s, whole, newDoc, members, asRead, toEol)
    // Each record goes with the comments above it, as the file has them. A changed record is the
    // file's text with only its changed values written anew; a new record's body is the Document's.
    const stay = keptAround(spans0, s, items)
    const pieces = items.map((it, j) => {
      const lead = (j === 0 ? stay.first : '') + (it.orig >= 0 ? itemLead(spans0, s.text, it.orig) : '')
      if (it.orig >= 0) {
        const same = it.key === s.rows[it.orig].key && deepEqual(s.rows[it.orig].raw, it.raw)
        const body = itemBody(spans0, s.text, it.orig)
        const text = (same ? body : edited(it.orig, j, spans0.starts[it.orig], body)) + stay.comments[j]
        return lead + text.slice(0, text.length - stay.blank[j])
      }
      // New records come last, so no other record's comments follow them in the Document.
      const t = shiftLines(itemBody(spans1, whole, j), spans0.col - spans1.col)
      if (t === null) throw layoutError()
      return lead + toEol(t)
    })
    const [from, to] = [spans0.leads[0], spans0.end]
    let body = ''
    pieces.forEach((x, j) => { body += x; if (j < pieces.length - 1 && !x!.endsWith('\n')) body += s.eol })
    let out = renderFlowDocument(s.text,whole,s.doc!,doc,newDoc,metadataPaths,{at:from,end:to,value:body})
    // Every record's text ends its line; a file with no final newline keeps none.
    if (to === s.text.length && !s.text.endsWith('\n')) out = out.replace(/\r?\n$/, '')
    return { text: out, emptyBlock: false }
  }
  // A plan's shape and values, before anything is read: a mistake in it is invalid-plan, and a
  // value no field can hold is invalid-value.
  function checkPlan(plan:unknown): asserts plan is PlanStep[] {
    const wrong = (m:SourceMessage) => new SourceError('invalid-plan', m)
    if (!Array.isArray(plan)) throw wrong({ key: 'engines:records.plan.list', params: { value: describe(plan) } })
    plan.forEach((step, i) => {
      const at = englishT('engines:records.plan.at', { step: i + 1 })
      if (!isObj(step)) throw wrong({ key: 'engines:records.plan.notObject', params: { at, value: describe(step) } })
      if (!['add', 'set', 'remove'].includes(String(step.op))) throw wrong({ key: 'engines:records.plan.badOp', params: { at, value: describe(step.op) } })
      const hasId = step.id !== undefined && step.id !== null; const hasRow = step.row !== undefined && step.row !== null
      if (step.op === 'add') {
        if (hasRow) throw wrong({ key: 'engines:records.plan.addNoRow', params: { at, identifier } })
        if (!isObj(step.fields)) throw wrong({ key: 'engines:records.plan.addFields', params: { at, identifier } })
      } else {
        if (hasId === hasRow) throw wrong({ key: hasId ? 'engines:records.plan.idOrRowNotBoth' : 'engines:records.plan.idOrRow', params: { at, op: String(step.op), identifier } })
        if (hasRow && !(typeof step.row === 'number' && Number.isInteger(step.row) && step.row >= 0) && !(keyed && typeof step.row === 'string')) throw wrong({ key: 'engines:records.plan.notRow', params: { at, value: describe(step.row) } })
        if (step.op === 'set' && step.fields !== undefined && !isObj(step.fields)) throw wrong({ key: 'engines:records.plan.setFields', params: { at, value: describe(step.fields) } })
      }
      for (const [k, v] of Object.entries(step.fields ?? {})) {
        const f = fields[k]
        if (!f) throw wrong({ key: 'engines:records.plan.unknownField', params: { at, field: k, fields: Object.keys(fields).join(', ') } })
        if (v === null || v === undefined) continue
        const nonFinite = (x:unknown) => typeof x === 'number' && !Number.isFinite(x)
        if (nonFinite(v) || (Array.isArray(v) && v.some(nonFinite))) throw new SourceError('invalid-value', { key: Array.isArray(v) ? 'engines:records.plan.nonFiniteList' : 'engines:records.plan.nonFinite', params: { at, field: k } })
        // YAML holds a whole number in digits, and reads back only JavaScript's exact ones as a number.
        const inexact = (x:unknown) => typeof x === 'number' && /^-?\d+$/.test(String(x)) && !Number.isSafeInteger(x)
        if (format === 'yaml' && (inexact(v) || (Array.isArray(v) && v.some(inexact)))) throw new SourceError('invalid-value', { key: 'engines:records.plan.inexactWhole', params: { at, field: k } })
        if (f.type === 'list') {
          if (!Array.isArray(v)) throw new SourceError('invalid-value', { key: 'engines:records.plan.takesList', params: { at, field: k, value: describe(v) } })
          if (v.some(x => x !== null && typeof x === 'object')) throw new SourceError('invalid-value', { key: 'engines:records.plan.listOfValues', params: { at, field: k } })
        } else if (typeof v === 'object') throw new SourceError('invalid-value', { key: 'engines:records.plan.oneValue', params: { at, field: k, value: describe(v), kind: f.type === 'text' ? englishT('engines:records.plan.kind.text') : f.type === 'yesno' ? englishT('engines:records.plan.kind.yesno') : englishT('engines:records.plan.kind.other', { type: String(f.type) }) } })
      }
    })
  }

  // A record as the plan's fields make it: only the given fields' keys change.
  function applyFields(raw:unknown, given:Bag, what:string) {
    for (const [k, v] of Object.entries(given)) {
      const f = fields[k]
      if (keyed && k === identifier) continue
      const p = paths.fields[k]
      // Only null (or nothing) is empty: text that's "" or spaces is written as given.
      if (v === null || v === undefined) {
        if (absentOf(f) === 'null') setAt(raw, p.head, null, what)
        else deleteAt(raw, p.head)
        continue
      }
      let w = v
      if (f.type === 'number' && typeof v === 'number' && f.decimals !== undefined) w = round(v, f.decimals)
      if (f.type === 'yesno' && typeof v === 'boolean' && f.values) w = f.values[v ? 0 : 1]
      // A choice is written in its allowed spelling, unless the record already says it.
      const m = f.type === 'choice' && typeof v === 'string' ? allowedChoice(f.allowed!, v) : undefined
      if (m !== undefined) { if (readField(f, p, raw).v === m) continue; w = m }
      if (f.type === 'list' && Array.isArray(v) && p.each) {
        // A list of objects: each value keeps the object it came from (and its other keys).
        const old = getAt(raw, p.head); const pool = Array.isArray(old) ? old.slice() : []
        w = v.map(x => {
          const i = pool.findIndex(e => isObj(e) && deepEqual(p.each!.length ? getAt(e, p.each!) : e, x))
          if (i >= 0) return pool.splice(i, 1)[0]
          if (!p.each!.length) return x
          const e = {}; setAt(e, p.each!, x, what); return e
        })
      }
      setAt(raw, p.head, clone(w), what)
    }
    return raw
  }
  // What CoOperate compares before and after: each id's fields. Records that share an id (or have
  // none, under "") are one entry, so a change to any of them shows.
  const snapKey = (id:string|null) => id ?? ''
  // verify's third argument: the records as read() gives them, each with its row as check() gives
  // it, so records that share an id or have none are each their own.
  const rowsOf = (st:State) => st.rows.map(r => ({ id: r.id, row: rowOf(r, st), fields: r.fields }))
  function snapshotOf(rows:Row[]):Record<string,string> {
    const groups = new Map()
    for (const r of rows) { const k = snapKey(r.id); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r.fields) }
    return Object.fromEntries([...groups].map(([k, fs]) => [k, JSON.stringify(fs.length === 1 ? fs[0] : fs)]))
  }

  // The copy written and checked, verify called, not swapped in.
  async function prepare(plan:unknown, { verify, today, tamper }:WriteOptions = {}) {
    checkContract()
    checkPlan(plan)
    const s = load()
    if(plan.some(step=>step.row!=null) && checkedFingerprint!==null && checkedFingerprint!==s.fp)throw new SourceError('changed-since',{ key: 'engines:records.changedAfterChecked' })
    const startedFrom = lastRead ?? s.fp
    if (s.fp !== startedFrom) throw new SourceError('changed-since', { key: 'engines:shared.changedSinceRead' })
    if (!plan.length) {
      if (verify) await verify(snapshotOf(s.rows), [], { rows: rowsOf(s) })
      return { changed: [], commit() {
        if (readOnce(path).fp !== startedFrom) throw new SourceError('changed-since',{ key: 'engines:records.changedSinceChecked' })
        return {changed: [], restore() {}}
      }, discard() {} }
    }
    canWrite(path)
    const day = today ?? localToday()
    if (!isDate(day)) throw new SourceError('contract', { key: 'engines:records.todayDate', params: { today: String(today) } })
    if (s.outsideDups.length) throw new SourceError('contract', { key: 'engines:records.fileKeyTwice', params: { file: name, key: s.outsideDups[0] } }, s.outsideDups)

    // The records as the plan leaves them; `orig` is the record each came from (-1: added).
    const items = s.rows.map((r, i) => ({ orig: i, raw: r.raw, key: r.key, touched: false }))
    const dupBefore = duplicates(s.rows)
    const idOf = (it:Item) => (keyed ? idForm(it.key) : readRecord(it.raw).id)
    const findId = (id:unknown) => {
      const key = sameId(id); const at = key === null ? [] : items.flatMap((it, i) => (sameId(idOf(it)) === key ? [i] : []))
      if (!at.length) throw new SourceError('not-found', { key: 'engines:records.noRecordFor', params: { id: String(id) } })
      if (at.length > 1) throw new SourceError('duplicate', { key: 'engines:records.idTwice', params: { id: String(id) } })
      return at[0]
    }
    const findRow = (row:string|number) => {
      const r = s.rows.find(x => rowOf(x, s) === row)
      if (!r) throw new SourceError('not-found', { key: 'engines:records.noRecordAtRow', params: { row: String(row) } })
      if (r.id !== null && !dupBefore.has(sameId(r.id))) throw new SourceError('invalid-plan', { key: 'engines:records.rowHasId', params: { row: String(row), identifier, id: String(r.id) } })
      if (!checkedRows.has(row)) throw new SourceError('invalid-plan', { key: 'engines:records.reportedRowOnly' })
      const at = items.findIndex(it => it.orig === r.index)
      if (at < 0) throw new SourceError('not-found', { key: 'engines:records.rowRemoved', params: { row: String(row) } })
      return at
    }
    const locate = (step:PlanStep) => (step.row !== undefined && step.row !== null ? findRow(step.row) : findId(step.id))
    for (const step of plan) {
      if (step.op === 'add') {
        const id = idForm(step.fields[identifier])
        if (id === null) throw new SourceError('contract', { key: 'engines:records.newNeedsId', params: { identifier } })
        if (items.some(it => sameId(idOf(it)) === sameId(id))) throw new SourceError('duplicate', { key: 'engines:shared.alreadyThere', params: { id: String(step.fields[identifier]) } })
        // The contract's keys in field order; an empty one is left out (or null, if it says so).
        const given = Object.fromEntries(Object.keys(fields).map(k => [k, step.fields[k] ?? null]))
        items.push({ orig: -1, raw: applyFields({}, given, englishT('engines:records.what.newRecord', { id: String(id) })), key: keyed ? id : undefined, touched: true })
      } else if (step.op === 'set') {
        const it = items[locate(step)]
        const what = englishT('engines:records.what.record', { label: String(step.id ?? englishT('engines:records.atRow', { row: String(step.row) })) })
        if (!isObj(it.raw)) throw new SourceError('contract', { key: 'engines:records.notARecord', params: { what, value: describe(it.raw) } })
        const twice = it.orig >= 0 ? s.rows[it.orig].dups : []
        if (twice.length) throw new SourceError('contract', { key: 'engines:records.recordKeyTwice', params: { what, key: twice[0] } }, twice)
        const given = { ...(step.fields ?? {}) }
        if (keyed && hasOwn(given, identifier)) {
          const k = idForm(given[identifier])
          if (k === null) throw new SourceError('contract', { key: 'engines:records.needsKey', params: { what, identifier } })
          it.key = k
        }
        it.raw = applyFields(clone(it.raw), given, what); it.touched = true
      } else items.splice(locate(step), 1)
    }
    const changedFileKeys:string[] = []
    const datedFields = Object.entries(fileFields).filter(([,field]) => field.onWrite === 'today')
    if (datedFields.length) {
      // File-level fields are available only with a named records container.
      const proposed = clone(s.root)
      writePath(proposed,paths.records,recordsValue(items))
      for (const [key] of datedFields) {
        const fieldPath = paths.file[key].head
        setAt(proposed,fieldPath,day,englishT('engines:records.what.fileField', { field: key }))
        if (!deepEqual(getAt(s.root,fieldPath),day)) changedFileKeys.push(key)
      }
    }

    const kept = new Set(items.map(it => it.orig))
    const changed:string[] = []
    const note = (id:string|null) => { const k = snapKey(id); if (!changed.includes(k)) changed.push(k) }
    s.rows.forEach((r, i) => { if (!kept.has(i)) note(r.id) })
    for (const it of items) {
      if (it.orig < 0) note(idOf(it))
      else if (!deepEqual(it.raw, s.rows[it.orig].raw) || it.key !== s.rows[it.orig].key) { note(s.rows[it.orig].id); note(idOf(it)) }
    }

    const { text, emptyBlock } = format === 'json' ? { text: editJsonRecords(s.text, paths.records, items, s.rows, keyed, changedFileKeys.map(k => ({path: paths.file[k].head, value: day})), deepEqual), emptyBlock: false } : renderYaml(s, items, changedFileKeys, day)
    const verified = Buffer.from((s.bom ? BOM : '') + text)
    const tmp = writeSourceCopy(path, verified)
    try {
      // Tests only: change the copy before it's checked, to prove the check refuses it.
      if (tamper) await tamper(tmp)
      // The check on the copy: it parses; every record the plan didn't touch is the same value,
      // and the same text; touched records are exactly what the plan made and pass the contract;
      // no record that passed before fails now; no identifier is used twice that wasn't before;
      // and outside the records, only the file fields set on write changed.
      const now = load(tmp)
      const wrong = []
      if (now.rows.length !== items.length) wrong.push(englishT('engines:records.differs.recordCount', { now: now.rows.length, expected: items.length }))
      // YAML: the text between the records is theirs (see yamlItemSpans). Every record the plan
      // didn't touch keeps its body, and every record its comments, byte for byte; the region the
      // records take is then left out of the text outside them.
      let spanOf: (number[]|null)[] = [null, null]
      if (format==='yaml' && s.yamlContainer!.flow) {
        items.forEach((item,index)=>{
          if(item.orig>=0 && !item.touched && now.yamlContainer!.items[index] && flowMemberText(s.text,s.yamlContainer!.items[item.orig]) !== flowMemberText(now.text,now.yamlContainer!.items[index]))
            wrong.push(englishT('engines:records.differs.itsText', { id: String(s.rows[item.orig].id) }))
        })
      } else if (format === 'yaml' && !emptyBlock) {
        const sp0 = yamlItemSpans(s.text, s.yamlContainer); const sp1 = yamlItemSpans(now.text, now.yamlContainer)
        if (!sp0 || !sp1 || sp1.starts.length !== items.length) wrong.push(englishT('engines:records.differs.recordsText'))
        else {
          const leadOf = (it:Item) => (it.orig >= 0 ? itemLead(sp0, s.text, it.orig) : '')
          const stay = keptAround(sp0, s, items)
          const first = stay.first + leadOf(items[0])
          if (!now.text.slice(0, sp1.starts[0]).endsWith(first)) wrong.push(englishT('engines:records.differs.commentsAbove', { id: now.rows[0].id ?? englishT('engines:records.differs.record', { n: 1 }) }))
          // The text after the last record's own: the lines that stay there, then what followed the records.
          const z = items.length - 1
          const spare = (x:string) => (sp0.end < s.text.length || /\n$/.test(s.text) ? x : x.replace(/\r?\n$/, ''))
          // A key put in goes below the comments that are the last value's, so fewer lines follow it.
          const following = (expected:string) => {
            const own = within(expected, sp0.col).length
            for (let from = 0; from <= own; from = expected.indexOf('\n', from) + 1 || own + 1) if (now.text.startsWith(expected.slice(from), sp1.ends[z])) return expected.length - from
            return 0
          }
          const end = items[z].orig < 0 ? sp1.end : Math.max(sp1.end, sp1.ends[z] + following(spare(stay.after[z])))
          spanOf = [[sp0.leads[0], sp0.end], [sp1.starts[0] - first.length, end]]
          items.forEach((it, j) => {
            const last = j === z
            const region = now.text.slice(sp1.starts[j], last ? end : sp1.starts[j + 1])
            const next = last ? '' : leadOf(items[j + 1])
            const name = now.rows[j].id ?? englishT('engines:records.differs.record', { n: j + 1 })
            if (!region.endsWith(next)) wrong.push(englishT('engines:records.differs.commentsAbove', { id: now.rows[j + 1].id ?? englishT('engines:records.differs.record', { n: j + 2 }) }))
            if (it.orig < 0) return
            const all = itemBody(sp0, s.text, it.orig) + stay.comments[j]
            const was = all.slice(0, all.length - stay.blank[j]); const is = region.slice(0, region.length - next.length)
            if (it.touched) {
              const tail = bodyTail(now.text.slice(sp1.ends[j], sp1.starts[j] + is.length)); const expected = last ? spare(stay.after[j]) : stay.after[j]
              if (!expected.endsWith(tail) || expected.length - tail.length > within(expected, sp0.col).length) wrong.push(englishT('engines:records.differs.commentsAfter', { id: name }))
              return
            }
            // A body that ended the file may gain a line ending, or lose one where it now does.
            if (is !== was && !(last ? is.replace(/\r?\n$/, '') === was.replace(/\r?\n$/, '') : !was.endsWith('\n') && is === was + s.eol)) wrong.push(englishT('engines:records.differs.itsText', { id: name }))
          })
        }
      }
      if (format === 'yaml' && !s.yamlContainer!.flow) for (const comment of changedComments(s, items, now)) wrong.push(englishT('engines:records.differs.comment', { comment }))
      const before = textParts(s, changedFileKeys, spanOf[0]); const after = textParts(now, changedFileKeys, spanOf[1])
      items.forEach((it, j) => {
        const r = now.rows[j]; if (!r) return
        if (!deepEqual(r.raw, it.raw) || r.key !== it.key) wrong.push(r.id ?? englishT('engines:records.differs.record', { n: j + 1 }))
        else if (format === 'json' && !it.touched && after.records[j] !== before.records[it.orig]) wrong.push(englishT('engines:records.differs.itsText', { id: r.id ?? englishT('engines:records.differs.record', { n: j + 1 }) }))
      })
      // In a changed YAML record, every field whose value the plan didn't change keeps its text.
      if (format === 'yaml') {
        const R0 = yamlReader(s.doc!, name); const R1 = yamlReader(now.doc!, name)
        items.forEach((it, j) => {
          if (it.orig < 0 || !it.touched || !now.rows[j]) return
          const lost = keptText(s.rows[it.orig].node, s.text, R0, now.rows[j].node, now.text, R1)
          if (lost.length) wrong.push(englishT('engines:records.differs.textOf', { id: now.rows[j].id ?? englishT('engines:records.differs.record', { n: j + 1 }), fields: lost.join(', ') }))
        })
      }
      const outsideRoot = (root:unknown) => {
        if (!paths.records.length) return null
        const masked = clone(root)
        writePath(masked, paths.records, null)
        for (const key of changedFileKeys) writePath(masked, paths.file[key].head, null)
        return masked
      }
      if (!deepEqual(outsideRoot(now.root), outsideRoot(s.root))) wrong.push(englishT('engines:records.differs.outsideValues'))
      for (const [k, f] of Object.entries(fileFields)) if (f.onWrite === 'today' && now.file.values[k] !== day) wrong.push(englishT('engines:records.differs.fileField', { field: k }))
      if (!emptyBlock && before.outside !== null && after.outside !== null && before.outside !== after.outside) wrong.push(englishT('engines:records.differs.outsideText'))
      if (now.bom !== s.bom || now.eol !== s.eol || /\n$/.test(now.text) !== /\n$/.test(s.text)) wrong.push(englishT('engines:records.differs.lineEnding'))
      if (wrong.length) throw new SourceError('check-failed', { key: 'engines:records.wroteUnmeant' }, wrong)
      // A problem the record already had, with the value it already had, is no new problem.
      const issue = (r:Row) => (p:{field:string|null, problem:string}) => JSON.stringify([p.field, p.problem, p.field === null ? null : r.fields[p.field]])
      const broken = now.rows.flatMap((r, j) => {
        const before = s.rows[items[j].orig]
        const had = new Set(before ? problemsOf(before).map(issue(before)) : [])
        return problemsOf(r).filter(p => !had.has(issue(r)(p))).map(p => ({ id: r.id, ...p }))
      })
      const dupBeforeNow = duplicates(s.rows)
      for (const d of duplicates(now.rows)) if (!dupBeforeNow.has(d)) broken.push({ id: now.rows.find(r => sameId(r.id) === d)!.id, field: identifier, problem: englishT('engines:shared.usedTwice') })
      if (broken.length) throw new SourceError('contract', { key: 'engines:shared.breaksRules' }, broken)
      if (verify) await verify(snapshotOf(now.rows), changed, { rows: rowsOf(now) })
    } catch (e) { discardSourceCopy(tmp); throw e }

    const swap = swapper(path, tmp, startedFrom, verified)
    let state = 'ready'
    return {
      changed,
      commit(beforeSwap?: BeforeSourceSwap) {
        if (state !== 'ready') throw new Error(englishT('engines:records.alreadyState', { state }))
        let r
        try { r = swap.commit(beforeSwap) } catch (e) { swap.discard(); state = 'discarded'; throw e }
        state = 'committed'; lastRead = r.fp
        return { changed, restore() { r.restore(); lastRead = startedFrom } }
      },
      discard() { if (state === 'ready') { swap.discard(); state = 'discarded' } },
    }
  }
  // Prepare, then commit: the copy is swapped in as soon as it's checked.
  async function write(plan:unknown, opts:WriteOptions = {}) {
    const p = await prepare(plan, opts)
    try { return { changed: p.commit().changed } } catch (e) { p.discard(); throw e }
  }
  const read = () => { const s = load(); lastRead = s.fp; return s.rows.map(({ id, fields }) => ({ id, fields })) }

  function discovery({rows,root}:State) {
      const records = rows.flatMap(r => isObj(r.raw) ? [Object.fromEntries(Object.entries(r.raw).map(([key,value])=>[key,value instanceof Exact ? value.text : value]))] : [])
      const observed = discoverRecordFields(records)
      return { records: recordsPath, count: rows.length, ...observed, keys: observed.columns, fileKeys: isObj(root) ? Object.keys(root) : [], fields: Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, f.path ?? k])) }
  }
  const choices = () => Object.fromEntries(Object.entries(fields).filter(([, f]) => f.type === 'choice').map(([k, f]) => [k,f.allowed!]))
  function issues(s:State) {
    const dup = duplicates(s.rows)
      return [
        ...s.file.mismatched, ...s.file.problems,
        ...s.outsideDups.map(d => ({ id: null, field: null, problem: englishT('engines:records.fileKeyTwiceProblem', { key: d }) })),
        ...s.rows.flatMap(r => [...problemsOf(r), ...(dup.has(sameId(r.id)) ? [{ field: identifier, problem: englishT('engines:shared.usedTwice') }] : [])].map(p => ({ id: r.id, row: rowOf(r, s), ...p }))),
      ]
  }
  return {
    spec: () => ({ kind: 'records-file', format, file: name, records: recordsPath, ...(keyed ? { keyedBy } : {}), target: target(path) }),
    discover: () => discovery(load(path,{allowMismatch:true})),
    discoverBytes: (bytes:Buffer) => discovery(load(path,{allowMismatch:true,input:bytes})),
    inspectRows(bytes:Buffer) {
      const state=load(path,{allowMismatch:true,input:bytes})
      return {rows:state.rows.map(({id,fields})=>({id,fields})), problems:issues(state), snapshot:snapshotOf(state.rows), allowed:choices(), columns:Object.fromEntries(Object.keys(fields).map(k=>[k,fields[k].path??k]))}
    },
    read,
    create() {
      checkContract()
      const container=keyed?{}:[]
      const root=paths.records.length?{}:container
      if(paths.records.length)setAt(root, paths.records, container, englishT('engines:records.what.records'))
      for(const check of paths.checks)setAt(root,check.path,check.equals,englishT('engines:records.what.versionCheck'))
      for(const [k,f] of Object.entries(fileFields))if(f.onWrite==='today')setAt(root,paths.file[k].head,localToday(),englishT('engines:records.what.fileField', { field: k }))
      const bytes=Buffer.from(format==='json'?JSON.stringify(root,null,2)+'\n':stringifyYaml(root))
      const tmp=writeSourceCopy(path,bytes)
      try {
        const state=load(tmp)
        if(state.rows.length)throw new SourceError('check-failed',{ key: 'engines:records.newFileRows' })
        placeNew(tmp,path)
      }catch(error){
        if((error as NodeJS.ErrnoException).code==='EEXIST')throw new SourceError('exists',{ key: 'engines:records.exists', params: { file: name } })
        throw error
      }finally{discardSourceCopy(tmp)}
    },
    // The values outside the records, such as the file's `updated` date.
    fileFields() { return load().file.values },
    check({remember = true} = {}) {
      const state = load(path, {allowMismatch: true})
      const found = issues(state)
      if (remember) {
        checkedFingerprint = state.fp
        checkedRows = new Set(found.flatMap(problem => 'row' in problem ? [problem.row] : []))
      }
      return found
    },
    snapshot() { return snapshotOf(load().rows) },
    // The record an id names, matched the way this engine matches ids, or undefined.
    find(id:unknown) { const k = sameId(id); return k === null ? undefined : read().find(r => sameId(r.id) === k) },
    allowed: choices,
    // verify, from CoOperate, sees the copy's records before the swap and can refuse it.
    prepare,
    write,
  }
}
