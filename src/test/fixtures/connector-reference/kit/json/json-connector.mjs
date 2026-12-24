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
//         The changed records' new text is then put into the original text in place of the old,
//         so untouched records and everything around them keep their bytes. A comment directly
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
import { parseDocument, isMap, isSeq, isScalar, isAlias, isPair, visit, Pair, Scalar } from 'yaml'
import { writeFileSync, rmSync } from 'node:fs'
import { basename } from 'node:path'
import { SourceError, readOnce, canWrite, tempBeside, swapper, target } from '../file-safety.mjs'

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const ISO = /^(\d{4})-(\d{2})-(\d{2})$/
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:?\d{2})?$/
const TYPES = ['text', 'number', 'date', 'choice', 'yesno', 'list']
const BOM = '﻿'
const INEXACT = 'a number too long to hold exactly'
// Duplicate keys are read (and reported) rather than refused; integers are read exactly.
const YAML_OPTIONS = { prettyErrors: false, uniqueKeys: false, intAsBigInt: true }

// A number in the file that a JavaScript number can't hold exactly, such as an id beyond 2^53.
// It's kept as the file's text, so it's compared, kept and written exactly.
class Exact { constructor(text) { this.text = text; Object.freeze(this) } }
// A decimal number's value as text, so "1.10", "1.1" and "11e-1" are the same.
function decimalKey(s) {
  const m = /^([-+]?)(\d*)(?:\.(\d*))?(?:[eE]([-+]?\d+))?$/.exec(String(s).replace(/_/g, ''))
  if (!m || !(m[2] + (m[3] ?? ''))) return null
  let digits = (m[2] + (m[3] ?? '')).replace(/^0+/, '')
  if (!digits) return '0'
  let exp = Number(m[4] ?? 0) - (m[3] ?? '').length
  const zeros = /0*$/.exec(digits)[0].length; digits = digits.slice(0, digits.length - zeros); exp += zeros
  return `${m[1] === '-' ? '-' : ''}${digits}e${exp}`
}
// Whether the number n is exactly the number the source text says.
const holdsExactly = (source, n) => { const k = decimalKey(source); return k === null || (Number.isFinite(n) && k === decimalKey(String(n))) }
const reviveExact = (key, v, ctx) => (typeof v === 'number' && ctx && !holdsExactly(ctx.source, v) ? new Exact(ctx.source) : v)
// Whether a JSON text may hold a number a JavaScript number can't: one with 16 or more digits, or
// a large exponent. A number with 15 significant digits or fewer always round-trips, so a file
// with none of these is parsed without the (slower) exact reading.
const mayBeInexact = (t) => /\d[\d.]{15}|[eE][-+]?\d{3}/.test(t)
const exactOut = (key, v) => (v instanceof Exact ? JSON.rawJSON(v.text) : v)

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Exact)
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k)
// Sets a key as the object's own, even "__proto__".
const put = (o, k, v) => { Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true }); return o }
function deepEqual(a, b) {
  if (a === b) return true
  if (a instanceof Exact || b instanceof Exact) return a instanceof Exact && b instanceof Exact && a.text === b.text
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => deepEqual(x, b[i]))
  if (isObj(a)) {
    if (!isObj(b)) return false
    const ka = Object.keys(a); const kb = Object.keys(b)
    return ka.length === kb.length && ka.every(k => hasOwn(b, k) && deepEqual(a[k], b[k]))
  }
  return Number.isNaN(a) && Number.isNaN(b)
}
function clone(v) {
  if (Array.isArray(v)) return v.map(clone)
  if (isObj(v)) { const o = {}; for (const k of Object.keys(v)) put(o, k, clone(v[k])); return o }
  return v
}
// A number's shortest form, written out without an exponent: 1e21 as 1000000000000000000000.
function plainNumber(v) {
  const s = String(v); const m = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(s)
  if (!m) return s
  const [, sign, int, frac = '', e] = m; const digits = int + frac; const exp = Number(e)
  if (exp < 0) return `${sign}0.${'0'.repeat(-exp - 1)}${digits}`
  return exp >= frac.length ? sign + digits + '0'.repeat(exp - frac.length) : `${sign}${digits.slice(0, exp + 1)}.${digits.slice(exp + 1)}`
}
// v rounded to n decimal places; a value with an exponent (5.55e-17, 1e21) rounds too.
const round = (v, n) => Number(`${plainNumber(Math.round(Number(`${plainNumber(v)}e${n}`)))}e-${n}`)
// An identifier as text, trimmed; null when there's none.
function idForm(v) {
  if (v === null || v === undefined || (typeof v === 'number' && Number.isNaN(v))) return null
  const s = (v instanceof Exact ? v.text : String(v)).trim()
  return s === '' ? null : s
}
function validDay(y, m, d) {
  if (m < 1 || m > 12 || d < 1) return false
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}
const isDate = (s) => typeof s === 'string' && ((ISO.test(s) && validDay(...s.split('-').map(Number))) || (ISO_TIME.test(s) && !Number.isNaN(Date.parse(s))))
const localToday = () => { const now = new Date(); return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10) }
const lineCol = (text, pos) => { const before = text.slice(0, pos).split('\n'); return { line: before.length, col: before[before.length - 1].length + 1 } }
// A value, named for a message.
const describe = (v) => (v === undefined ? 'nothing' : v === null ? 'null' : typeof v === 'string' ? `"${v}"` : Array.isArray(v) ? 'a list' : typeof v === 'object' ? 'an object' : String(v))

// "a.b" → { head: ['a', 'b'], each: null }; "authors[].name" → { head: ['authors'], each: ['name'] }.
function parsePath(p, what) {
  if (typeof p !== 'string' || p.trim() === '') throw new SourceError('contract', `${what} has no path.`)
  const parts = p.split('[]')
  if (parts.length > 2) throw new SourceError('contract', `${what}: the path ${p} has more than one "[]".`)
  const segs = (s) => (s === '' ? [] : s.split('.'))
  const head = segs(parts[0]); const each = parts.length === 2 ? segs(parts[1].replace(/^\./, '')) : null
  if (head.length === 0 || [...head, ...(each ?? [])].some(s => s === '' || s === '__proto__')) throw new SourceError('contract', `${what}: the path ${p} isn't a path, such as "title", "publisher.name" or "authors[].name".`)
  return { head, each }
}
const getAt = (o, segs) => { let v = o; for (const s of segs) { if (!isObj(v) || !hasOwn(v, s)) return undefined; v = v[s] } return v }
function setAt(o, segs, v, what) {
  let cur = o
  for (const s of segs.slice(0, -1)) {
    if (!hasOwn(cur, s) || cur[s] === null) put(cur, s, {})
    else if (!isObj(cur[s])) throw new SourceError('contract', `${what}: ${s} in the file isn't an object, so it can't hold ${segs.join('.')}.`)
    cur = cur[s]
  }
  put(cur, segs[segs.length - 1], v)
}
function deleteAt(o, segs) {
  const parent = segs.length === 1 ? o : getAt(o, segs.slice(0, -1))
  if (isObj(parent)) delete parent[segs[segs.length - 1]]
}

// ---------- JSON: where each value sits in the text ----------
const WS = new Set([' ', '\t', '\n', '\r'])
const strEnd = (t, i) => { i++; while (i < t.length && t[i] !== '"') i += t[i] === '\\' ? 2 : 1; return i + 1 }
function scanJson(t, revive) {
  const ws = (i) => { while (WS.has(t[i])) i++; return i }
  function value(i) {
    i = ws(i); const start = i
    if (t[i] === '{' || t[i] === '[') {
      const obj = t[i] === '{'; const kids = []; i = ws(i + 1)
      if (t[i] !== (obj ? '}' : ']')) for (;;) {
        if (obj) {
          const ks = i; const ke = strEnd(t, i); i = ws(ke) + 1
          const v = value(i); kids.push({ key: JSON.parse(t.slice(ks, ke)), start: ks, keyEnd: ke, value: v, end: v.end })
          i = v.end
        } else { const v = value(i); kids.push(v); i = v.end }
        i = ws(i)
        if (t[i] === ',') { i = ws(i + 1); continue }
        break
      }
      return node(obj ? 'object' : 'array', start, i + 1, kids)
    }
    if (t[i] === '"') return node('scalar', start, strEnd(t, i))
    while (i < t.length && !WS.has(t[i]) && !',]}'.includes(t[i])) i++
    return node('scalar', start, i)
  }
  function node(type, start, end, kids = []) {
    let v; let has = false
    return { type, start, end, kids, get value() { if (!has) { v = JSON.parse(t.slice(start, end), revive); has = true } return v } }
  }
  return value(0)
}
// The keys an object has twice, as dotted paths, under `node` (and not inside `skip`).
function jsonDups(node, at = [], skip = null) {
  if (!node || node === skip) return []
  const out = []
  if (node.type === 'object') {
    const seen = new Set()
    for (const k of node.kids) { const p = [...at, k.key]; if (seen.has(k.key)) out.push(p.join('.')); seen.add(k.key); out.push(...jsonDups(k.value, p, skip)) }
  } else if (node.type === 'array') node.kids.forEach((k, i) => out.push(...jsonDups(k, [...at, i], skip)))
  return [...new Set(out)]
}
// Why a file isn't JSON, when it's a JSON variant: JSON with comments, or JSON Lines.
function withoutComments(t) {
  let out = ''
  for (let i = 0; i < t.length; i++) {
    if (t[i] === '"') { const j = strEnd(t, i); out += t.slice(i, j); i = j - 1 } else if (t[i] === '/' && t[i + 1] === '/') { while (i < t.length && t[i] !== '\n') i++; out += '\n' } else if (t[i] === '/' && t[i + 1] === '*') { const j = t.indexOf('*/', i + 2); if (j < 0) return null; i = j + 1; out += ' ' } else out += t[i]
  }
  return out.replace(/,(\s*[}\]])/g, '$1')
}
const parses = (t) => { try { JSON.parse(t); return true } catch { return false } }
const jsonLines = (name) => new SourceError('contract', `${name} is JSON Lines (one JSON value on each line), not one JSON document. This source reads a JSON file that holds all its records in one document.`)
function notJson(name, text, e) {
  const lines = text.split(/\r?\n/).filter(l => l.trim())
  if (lines.length > 1 && lines.every(parses)) return jsonLines(name)
  const plain = withoutComments(text)
  if (plain !== null && plain !== text && parses(plain)) return new SourceError('contract', `${name} has comments in it: it's JSON with comments (JSONC), not plain JSON. This source reads and writes plain JSON, so it can't keep the comments. Use a file without them.`)
  const pos = /position (\d+)/.exec(e.message)
  const at = pos ? lineCol(text, Number(pos[1])) : null
  return new SourceError('contract', `${name} isn't valid JSON${at ? ` (line ${at.line}, column ${at.col})` : ''}. Fix it, or ask the app that writes it to, then try again.`, { error: e.message })
}

// The whitespace a line starts with.
const lineIndent = (t, pos) => { const ls = t.lastIndexOf('\n', pos - 1) + 1; return /^[ \t]*/.exec(t.slice(ls))[0] }
function detectIndent(t) {
  if (/\n\t/.test(t)) return '\t'
  let min = Infinity
  for (const m of t.matchAll(/\n( +)\S/g)) min = Math.min(min, m[1].length)
  return min === Infinity ? '' : ' '.repeat(min)
}
function jsonNodeAt(root, segs) { let n = root; for (const s of segs) { if (!n || n.type !== 'object') return null; const m = [...n.kids].reverse().find(k => k.key === s); n = m?.value ?? null } return n }
const fresh = (layout, x, indent) => (layout.unit === '' ? JSON.stringify(x, exactOut) : JSON.stringify(x, exactOut, layout.unit).split('\n').join(layout.eol + indent))
// How an object or list is laid out: its opening, the separator between items, its closing.
function frame(t, layout, node) {
  const empty = node.type === 'object' ? '{}' : '[]'
  const { kids } = node
  if (kids.length) {
    const open = t.slice(node.start, kids[0].start)
    return { empty, open, close: t.slice(kids[kids.length - 1].end, node.end), sep: kids.length > 1 ? t.slice(kids[0].end, kids[1].start) : ',' + open.slice(1), child: open.includes('\n') ? open.slice(open.lastIndexOf('\n') + 1) : '' }
  }
  if (layout.unit === '') return { empty, open: empty[0], close: empty[1], sep: ',', child: '' }
  const base = lineIndent(t, node.start); const child = base + layout.unit
  return { empty, open: empty[0] + layout.eol + child, sep: ',' + layout.eol + child, close: layout.eol + base + empty[1], child }
}

// The text for `v` where `node` (the old value) was, keeping the old text of every part that's
// the same. `at` handles the records: `at.text(path)` is their new text, and `at.holds(path)`
// says a path leads to them, so it's never taken as unchanged.
function rebuildJson(t, layout, node, v, path, at) {
  const own = at?.text(path); if (own !== undefined) return own
  if (!at?.holds(path) && deepEqual(node.value, v)) return t.slice(node.start, node.end)
  const isObjNode = node.type === 'object'
  if ((isObjNode && isObj(v)) || (node.type === 'array' && Array.isArray(v))) {
    const { kids } = node
    const { empty, open, sep, close, child } = frame(t, layout, node)
    const parts = []
    if (isObjNode) {
      const last = new Map(kids.map(m => [m.key, m]))
      for (const m of kids) {
        if (last.get(m.key) !== m || !hasOwn(v, m.key)) continue
        parts.push(t.slice(m.start, m.value.start) + rebuildJson(t, layout, m.value, v[m.key], [...path, m.key], at))
      }
      for (const k of Object.keys(v)) if (!last.has(k)) parts.push(JSON.stringify(k) + layout.colon + fresh(layout, v[k], child))
    } else {
      const from = matchItems(kids.map(k => k.value), v)
      v.forEach((x, j) => parts.push(from[j] >= 0 ? rebuildJson(t, layout, kids[from[j]], x, [...path, j], at) : fresh(layout, x, child)))
    }
    return parts.length ? open + parts.join(sep) + close : empty
  }
  return fresh(layout, v, lineIndent(t, node.start))
}
// Which old item each new item is (the first equal one not yet used), or -1.
function matchItems(old, now) {
  const used = new Set()
  return now.map(x => { const i = old.findIndex((o, k) => !used.has(k) && deepEqual(o, x)); if (i >= 0) used.add(i); return i })
}

// ---------- YAML: values, aliases and merge keys ----------
const isMergeKey = (k) => isScalar(k) && (typeof k.value === 'symbol' || (k.value === '<<' && (!k.type || k.type === Scalar.PLAIN)))
const dateText = (d) => { if (Number.isNaN(d.getTime())) return String(d); const iso = d.toISOString(); return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso }
// A Document's values as this engine reads them: aliases resolved, merge keys applied (a map's
// own keys win, then earlier merged maps), dates as YYYY-MM-DD, numbers exact.
function yamlReader(doc, name) {
  const targets = new Map(); const aliased = new Set(); const anchors = new Map()
  visit(doc, { Node(_, n) { if (isAlias(n)) { targets.set(n, anchors.get(n.source)); aliased.add(n.source) } else if (n.anchor) anchors.set(n.anchor, n) } })
  const memo = new Map(); const busy = new Set()
  function scalar(n) {
    const v = n.value
    if (v instanceof Date) return dateText(v)
    if (typeof v === 'bigint') return Number.isSafeInteger(Number(v)) ? Number(v) : new Exact(String(v))
    if (typeof v === 'number' && typeof n.source === 'string' && !holdsExactly(n.source, v)) return new Exact(n.source.replace(/_/g, ''))
    if (typeof v === 'symbol') return v.description ?? ''
    return v
  }
  const keyText = (k) => { if (k === null || k === undefined) return ''; if (isScalar(k)) { const v = scalar(k); return v === null ? '' : v instanceof Exact ? v.text : String(v) } return JSON.stringify(js(k), exactOut) }
  const resolve = (n) => { const t = targets.get(n); if (!t) throw new SourceError('contract', `${name} uses the alias *${n.source} with no anchor &${n.source} before it.`); return t }
  function merged(n) {
    const out = {}
    for (const p of n.items) {
      if (!isMergeKey(p.key)) continue
      const from = isSeq(p.value) ? p.value.items : [p.value]
      for (const src of from) {
        const v = js(src)
        if (!isObj(v)) throw new SourceError('contract', `${name} has a merge key (<<) that doesn't merge a map.`)
        for (const k of Object.keys(v)) if (!hasOwn(out, k)) put(out, k, v[k])
      }
    }
    return out
  }
  function js(n) {
    if (n === null || n === undefined) return null
    if (isAlias(n)) return js(resolve(n))
    if (memo.has(n)) return memo.get(n)
    if (busy.has(n)) throw new SourceError('contract', `${name} has an alias inside the value it refers to, so it never ends.`)
    busy.add(n)
    let out = null
    if (isScalar(n)) out = scalar(n)
    else if (isSeq(n)) out = n.items.map(js)
    else if (isMap(n)) {
      out = {}
      for (const p of n.items) if (!isMergeKey(p.key)) put(out, keyText(p.key), js(p.value))
      const m = merged(n); for (const k of Object.keys(m)) if (!hasOwn(out, k)) put(out, k, m[k])
    }
    busy.delete(n); memo.set(n, out)
    return out
  }
  // The keys a map has twice, as dotted paths, under `n` (and not inside `skip`).
  function dups(n, at = [], skip = null) {
    if (!n || n === skip) return []
    const out = []
    if (isMap(n)) {
      const seen = new Set()
      for (const p of n.items) { if (isMergeKey(p.key)) continue; const k = keyText(p.key); const path = [...at, k]; if (seen.has(k)) out.push(path.join('.')); seen.add(k); out.push(...dups(p.value, path, skip)) }
    } else if (isSeq(n)) n.items.forEach((x, i) => out.push(...dups(x, [...at, i], skip)))
    return [...new Set(out)]
  }
  return { js, keyText, merged, dups, resolve, aliased }
}

// What a YAML 1.1 reader would make of plain text, when it isn't that text: a yes/no word, a
// null, a date, a number (sexagesimal 12:30 and octal 0123 included), or anything else.
const MISREAD = {
  bool: /^(y|n|yes|no|on|off|true|false)$/i,
  null: /^(~|null)$/i,
  date: /^\d{4}-\d\d?-\d\d?([Tt]|[ \t]+|$)/,
  number: /^[-+]?(0b[01_]+|0o?[0-7_]+|0x[\da-f_]+|[\d_]*\.?[\d_]+(e[-+]?\d+)?|\d[\d_]*(:[0-5]?\d)+(\.[\d_]*)?|\.(inf|nan))$/i,
  other: /^(<<|=)$/,
}
function misreadAs(s) {
  if (typeof s !== 'string' || s === '' || s.includes('\n')) return null
  for (const [kind, re] of Object.entries(MISREAD)) if (re.test(s)) return kind
  try { const d = parseDocument(s, { version: '1.1' }); if (d.errors.length || !isScalar(d.contents) || d.contents.value !== s) return 'other' } catch { return 'other' }
  return null
}
const isPlain = (n) => !n.type || n.type === Scalar.PLAIN

// ---------- YAML: the text of each item ----------
const yamlNodeAt = (doc, segs) => (segs.length ? doc.getIn(segs, true) : doc.contents)
const lineStart = (t, pos) => t.lastIndexOf('\n', pos - 1) + 1
const lineEnd = (t, pos) => { if (pos > 0 && t[pos - 1] === '\n') return pos; const n = t.indexOf('\n', pos); return n < 0 ? t.length : n + 1 }
// Each item of a block list or map, as whole lines. `starts` is where each item's "-" (or key)
// line starts; `leads`, where the comment lines directly above it start (no blank line between,
// and not indented past the item), as a comment above a record belongs to that record. Comments
// that start the file are the file's, not its first record's. An item's body runs from its line
// to the next item's lead, or to `end`. Null when it isn't one ("[ … ]", "{ … }") or an item
// doesn't start on its own line.
function yamlItemSpans(t, node) {
  if (!(isSeq(node) || isMap(node)) || node.flow || !node.items.length) return null
  const starts = []
  for (const it of node.items) {
    let at
    if (isSeq(node)) { if (!it?.range) return null; at = it.range[0] - 1; while (at >= 0 && t[at] === ' ') at--; if (t[at] !== '-') return null } else { if (!isPair(it) || !it.key?.range) return null; at = it.key.range[0] }
    const ls = lineStart(t, at); if (t.slice(ls, at).trim() !== '') return null
    starts.push({ ls, col: at - ls })
  }
  const last = node.items[node.items.length - 1]
  const end = lineEnd(t, isSeq(node) ? last.range[2] : (last.value?.range ?? last.key.range)[2])
  const leads = starts.map((d, i) => {
    let at = d.ls
    while (at > (i > 0 ? starts[i - 1].ls : 0)) {
      const prev = lineStart(t, at - 1); const m = /^([ \t]*)#/.exec(t.slice(prev, at))
      if (!m || m[1].length > d.col) break
      at = prev
    }
    return at === 0 ? d.ls : at
  })
  return { col: starts[0].col, starts: starts.map(d => d.ls), leads, end }
}
// An item's comment lines, and its body: its own lines up to the next item's comments.
const itemLead = (sp, t, i) => t.slice(sp.leads[i], sp.starts[i])
const itemBody = (sp, t, i) => t.slice(sp.starts[i], i + 1 < sp.starts.length ? sp.leads[i + 1] : sp.end)
// The blank and comment lines a body ends with.
const bodyTail = (body) => { const m = /(?:^|\n)((?:[ \t]*(?:#[^\n]*)?\r?\n)*)$/.exec(body); return m ? m[1] : '' }
const itemRange = (n) => (isPair(n) ? (n.key?.range && [n.key.range[0], (n.value ?? n.key).range?.[1]]) : n?.range)
function shiftLines(text, by) {
  if (by === 0) return text
  const lines = text.split('\n')
  if (by > 0) return lines.map(l => (l.trim() ? ' '.repeat(by) + l : l)).join('\n')
  if (lines.some(l => l.trim() && !l.startsWith(' '.repeat(-by)))) return null
  return lines.map(l => l.slice(-by)).join('\n')
}

export function jsonConnector(path, contract) {
  const { fields = {}, fileFields = {}, keyedBy } = contract
  const keyed = keyedBy !== undefined
  const identifier = contract.identifier ?? keyedBy
  const format = contract.format
  const recordsPath = contract.records ?? ''
  const normalize = contract.normalize ?? fields[identifier]?.normalize ?? 'case'
  const fileChecks = [contract.check ?? []].flat()
  const name = basename(path)
  let lastRead = null
  let paths = null

  // Settings this engine can't honour are a contract error, not a crash.
  function checkContract() {
    if (paths) return
    if (format !== 'json' && format !== 'yaml') throw new SourceError('contract', `The format must be "json" or "yaml".`)
    if (typeof recordsPath !== 'string') throw new SourceError('contract', `"records" must be the path to the records, such as "books", or "" when the file is the records.`)
    if (keyed) {
      if (typeof keyedBy !== 'string' || !fields[keyedBy]) throw new SourceError('contract', `"keyedBy" names the field each record's key is, and ${keyedBy} isn't one of the fields.`)
      if (contract.identifier !== undefined && contract.identifier !== keyedBy) throw new SourceError('contract', `The records are keyed by ${keyedBy}, so that's the identifier, not ${contract.identifier}.`)
      if (fields[keyedBy].path !== undefined) throw new SourceError('contract', `The field ${keyedBy} is each record's key, so it has no path.`)
      if (fields[keyedBy].type !== 'text') throw new SourceError('contract', `The field ${keyedBy} is each record's key, which is text, so its type must be text.`)
    }
    if (!fields[identifier]) throw new SourceError('contract', `The identifier ${identifier} isn't one of the fields.`)
    if (normalize !== 'case' && normalize !== 'digits') throw new SourceError('contract', `The identifier's "normalize" must be "case" or "digits".`)
    if (recordsPath === '' && (Object.keys(fileFields).length || fileChecks.length)) throw new SourceError('contract', `A file that is only its records has no file fields or checks.`)
    const p = { fields: {}, file: {}, checks: [] }
    for (const [k, f] of Object.entries(fields)) {
      if (!TYPES.includes(f.type)) throw new SourceError('contract', `The field ${k} has the type ${f.type}; the types are ${TYPES.join(', ')}.`)
      if (f.type === 'choice' && !Array.isArray(f.allowed)) throw new SourceError('contract', `The field ${k} is a choice but has no "allowed" list.`)
      if (f.type === 'yesno' && f.values !== undefined && !(Array.isArray(f.values) && f.values.length === 2)) throw new SourceError('contract', `The field ${k} needs two "values": the word for yes, then the word for no.`)
      if ((f.absent ?? contract.absent ?? 'omit') !== 'omit' && (f.absent ?? contract.absent) !== 'null') throw new SourceError('contract', `The field ${k}: "absent" must be "omit" or "null".`)
      if (keyed && k === identifier) { p.fields[k] = null; continue }
      p.fields[k] = parsePath(f.path ?? k, `The field ${k}`)
      if (p.fields[k].each && f.type !== 'list') throw new SourceError('contract', `The field ${k}: a path with "[]" reads a list, so its type must be list.`)
      if (k === identifier && (p.fields[k].each || f.type === 'list')) throw new SourceError('contract', `The identifier ${k} must be one value, not a list.`)
    }
    for (const [k, f] of Object.entries(fileFields)) {
      if (f.type !== undefined && !TYPES.includes(f.type)) throw new SourceError('contract', `The file field ${k} has the type ${f.type}; the types are ${TYPES.join(', ')}.`)
      if (f.onWrite !== undefined && f.onWrite !== 'today') throw new SourceError('contract', `The file field ${k}: "onWrite" can only be "today".`)
      if (f.onWrite === 'today' && (f.type ?? 'date') !== 'date') throw new SourceError('contract', `The file field ${k} is set to today on every write, so its type must be date.`)
      p.file[k] = parsePath(f.path ?? k, `The file field ${k}`)
      if (p.file[k].each) throw new SourceError('contract', `The file field ${k}: "[]" is only for fields of a record.`)
      if (hasOwn(f, 'equals')) p.checks.push({ path: p.file[k].head, equals: f.equals, name: k })
    }
    for (const c of fileChecks) {
      if (!isObj(c) || !hasOwn(c, 'equals')) throw new SourceError('contract', `A check needs a "path" and the value it "equals", such as { "path": "version", "equals": 2 }.`)
      p.checks.push({ path: parsePath(c.path, 'A check').head, equals: c.equals, name: c.path })
    }
    p.records = recordsPath === '' ? [] : parsePath(recordsPath, 'The records').head
    paths = p
  }

  const sameId = (v) => {
    const s = idForm(v); if (s === null) return null
    if (normalize === 'digits') { const d = s.toUpperCase().replace(/[^0-9X]/g, ''); if (d) return `#${d}` }
    return `=${s.toLowerCase()}`
  }
  const yesno = (f) => f.values ?? null
  const absentOf = (f) => f.absent ?? contract.absent ?? 'omit'

  // One value as the contract reads it, and the problem if it doesn't fit its type.
  function readValue(f, v) {
    if (v === undefined || v === null) return { v: null }
    if (v instanceof Exact) return f.type === 'text' ? { v: v.text } : { v: v.text, bad: f.type === 'number' ? INEXACT : `not ${f.type === 'date' ? 'a date' : f.type === 'list' ? 'a list' : f.type === 'choice' ? `one of ${f.allowed.join(', ')}` : 'yes or no'}` }
    switch (f.type) {
      case 'text':
        if (typeof v === 'string') return { v }
        if (typeof v === 'number' || typeof v === 'boolean') return { v: String(v) }
        return { v: null, bad: 'not text' }
      case 'number':
        if (typeof v !== 'number') return { v, bad: 'not a number' }
        return { v: f.decimals !== undefined && Number.isFinite(v) ? round(v, f.decimals) : v }
      case 'date': return isDate(v) ? { v } : { v, bad: 'not a date' }
      // A choice in another case reads as the allowed value.
      case 'choice': { if (typeof v !== 'string') return { v, bad: `not one of ${f.allowed.join(', ')}` }; const m = f.allowed.find(a => a.toLowerCase() === v.trim().toLowerCase()); return { v: m ?? v } }
      case 'yesno': {
        if (typeof v === 'boolean') return { v }
        const w = yesno(f); const i = w && typeof v === 'string' ? w.findIndex(x => x.toLowerCase() === v.trim().toLowerCase()) : -1
        return i < 0 ? { v, bad: `not ${w ? w.join(' or ') : 'yes or no'}` } : { v: i === 0 }
      }
      case 'list': {
        if (!Array.isArray(v)) return { v, bad: 'not a list' }
        if (v.some(x => x === null || (typeof x === 'object' && !(x instanceof Exact)))) return { v, bad: 'not a list of values' }
        const shown = v.map(x => (x instanceof Exact ? x.text : x))
        if (f.of === 'number' && v.some(x => x instanceof Exact)) return { v: shown, bad: INEXACT }
        if (f.of === 'number' && shown.some(x => typeof x !== 'number')) return { v: shown, bad: 'not a list of numbers' }
        return { v: f.of === 'text' ? shown.map(String) : shown }
      }
    }
  }
  function readField(f, p, raw) {
    if (!p.each) return readValue(f, getAt(raw, p.head))
    const arr = getAt(raw, p.head)
    if (arr === undefined || arr === null) return { v: null }
    if (!Array.isArray(arr)) return { v: arr, bad: 'not a list' }
    const vals = arr.map(e => (p.each.length ? getAt(e, p.each) : e))
    if (vals.some(x => x === undefined)) return { v: vals, bad: 'not a list of values' }
    return readValue(f, vals)
  }
  // A record: its id, its fields as the contract reads them, and their problems. `key` is its key
  // for keyed records, which is its identifier.
  function readRecord(raw, index, key) {
    const out = {}; const bad = {}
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
  const fieldOfPath = (d) => Object.keys(fields).find(k => { const h = paths.fields[k]?.head.join('.'); return h !== undefined && (h === d || h.startsWith(`${d}.`) || d.startsWith(`${h}.`)) }) ?? null
  const problemsOf = ({ fields: f0, bad = {}, notRecord, dups = [] }) => {
    if (notRecord) return [{ field: null, problem: 'not a record' }]
    const p = dups.map(d => ({ field: fieldOfPath(d), problem: `has the key ${d} twice` }))
    for (const [k, f] of Object.entries(fields)) {
      const v = f0[k]
      if (bad[k]) { p.push({ field: k, problem: bad[k] }); continue }
      // Empty text is text, but a required field needs some.
      const blank = f.type === 'text' && typeof v === 'string' && v.trim() === ''
      if (v === null || v === undefined || blank || (f.type === 'list' && Array.isArray(v) && v.length === 0)) { if (f.required) p.push({ field: k, problem: 'required' }); continue }
      if (f.type === 'choice' && !f.allowed.includes(v)) p.push({ field: k, problem: `not one of ${f.allowed.join(', ')}` })
      if (f.type === 'number' && (!Number.isFinite(v) || (f.min !== undefined && v < f.min) || (f.max !== undefined && v > f.max) || (f.whole && !Number.isInteger(v)))) p.push({ field: k, problem: 'not a valid number' })
      if (f.type === 'text' && f.allowed && !f.allowed.includes(v)) p.push({ field: k, problem: `not one of ${f.allowed.join(', ')}` })
      if (f.format === 'email' && (typeof v !== 'string' || !EMAIL.test(v))) p.push({ field: k, problem: 'not an email address' })
    }
    return p
  }
  // Identifiers more than one record has, compared as the contract says.
  const duplicates = (rows) => {
    const seen = new Map()
    for (const r of rows) { const k = sameId(r.id); if (k !== null) seen.set(k, (seen.get(k) ?? 0) + 1) }
    return new Set([...seen].filter(([, n]) => n > 1).map(([k]) => k))
  }
  // A record's row: its index, or for keyed records its key (its index, if the key is there twice).
  const rowOf = (r, s) => (keyed && s.keyCount.get(r.key) === 1 ? r.key : r.index)
  // The file fields' values and problems, and the checks that don't match.
  function fileState(root) {
    const values = {}; const problems = []
    for (const [k, f] of Object.entries(fileFields)) {
      const c = f.type ? readValue(f, getAt(root, paths.file[k].head)) : { v: getAt(root, paths.file[k].head) ?? null }
      values[k] = c.v; if (c.bad) problems.push({ id: null, field: k, problem: c.bad })
    }
    const shown = (v) => JSON.stringify(v ?? null, exactOut)
    const mismatched = paths.checks.filter(c => !deepEqual(getAt(root, c.path), c.equals)).map(c => ({ id: null, field: c.name, problem: `must be ${JSON.stringify(c.equals)}, and the file has ${shown(getAt(root, c.path))}` }))
    return { values, problems, mismatched }
  }

  // The file, parsed from one read of its bytes, with what a write needs to keep its text.
  function load(p = path, { allowMismatch = false } = {}) {
    checkContract()
    const { bytes, fp } = readOnce(p)
    let text = bytes.toString('utf8')
    const bom = text.startsWith(BOM); if (bom) text = text.slice(1)
    const eol = text.includes('\r\n') ? '\r\n' : '\n'
    const name = basename(p)
    if (text.trim() === '') throw new SourceError('contract', `${name} is empty.`)
    let root; let doc = null; let tree = null; let container; let entries; let outsideDups; let containerAlias = false
    const where = recordsPath ? `at "${recordsPath}" ` : ''
    const shape = (ok) => {
      if (paths.records.length && !isObj(root)) throw new SourceError('contract', `${name} doesn't hold an object with the records at "${recordsPath}".`)
      if (!ok) throw new SourceError('contract', keyed ? `There's no object of records, keyed by ${keyedBy}, ${where}in ${name}.` : `There's no list of records ${where}in ${name}.`)
    }
    if (format === 'json') {
      if (/\.(jsonl|ndjson)$/i.test(name)) throw jsonLines(name)
      const revive = mayBeInexact(text) ? reviveExact : undefined
      try { root = JSON.parse(text, revive) } catch (e) { throw notJson(name, text, e) }
      tree = scanJson(text, revive)
      container = paths.records.length ? jsonNodeAt(tree, paths.records) : tree
      shape(container?.type === (keyed ? 'object' : 'array'))
      entries = keyed ? container.kids.map(k => ({ key: k.key, raw: k.value.value, dups: jsonDups(k.value) })) : container.kids.map(n => ({ raw: n.value, dups: jsonDups(n) }))
      outsideDups = jsonDups(tree, [], container)
    } else {
      doc = parseDocument(text, YAML_OPTIONS)
      if (doc.errors.length) {
        const e = doc.errors[0]; const at = e.linePos?.[0] ?? (e.pos ? lineCol(text, e.pos[0]) : null)
        if (/multiple documents/i.test(e.message)) throw new SourceError('contract', `${name} holds more than one YAML document (separated by ---). This source reads a file that holds one.`, { error: e.message })
        throw new SourceError('contract', `${name} isn't valid YAML${at ? ` (line ${at.line}, column ${at.col})` : ''}. Fix it, or ask the app that writes it to, then try again.`, { error: e.message })
      }
      const R = yamlReader(doc, name)
      root = R.js(doc.contents)
      container = yamlNodeAt(doc, paths.records)
      if (isAlias(container)) { containerAlias = true; container = R.resolve(container) }
      shape(keyed ? isMap(container) : isSeq(container))
      if (keyed && container.items.some(it => isMergeKey(it.key))) throw new SourceError('contract', `The records in ${name} take some records from elsewhere (<<), so they can't be told apart from shared ones.`)
      entries = keyed ? container.items.map(it => ({ key: R.keyText(it.key), raw: R.js(it.value), node: it.value, dups: R.dups(it.value) })) : container.items.map(n => ({ raw: R.js(n), node: n, dups: R.dups(n) }))
      outsideDups = R.dups(doc.contents, [], container)
    }
    const file = fileState(root)
    if (file.mismatched.length && !allowMismatch) throw new SourceError('contract', `${name} isn't the file the contract was written for: ${file.mismatched.map(m => `${m.field} ${m.problem}`).join('; ')}.`, file.mismatched)
    const rows = entries.map((e, i) => ({ ...readRecord(e.raw, i, e.key), dups: e.dups, node: e.node }))
    const keyCount = new Map(); for (const r of rows) keyCount.set(r.key, (keyCount.get(r.key) ?? 0) + 1)
    return { text, bom, eol, root, doc, tree, container, containerAlias, rows, file, fp, outsideDups, keyCount }
  }

  // The text of each record and of the file around the records, for the byte check.
  function textParts(s, changedFileKeys, recordsSpan = null) {
    if (format === 'json') {
      const spans = [s.container, ...changedFileKeys.map(k => jsonNodeAt(s.tree, paths.file[k].head))]
      return { records: s.container.kids.map(n => s.text.slice(n.start, n.end)), outside: spans.every(Boolean) ? mask(s.text, spans.map(n => [n.start, n.end])) : null }
    }
    const spans = [recordsSpan ?? s.container?.range, ...changedFileKeys.map(k => yamlNodeAt(s.doc, paths.file[k].head)?.range)]
    return { records: s.container.items.map(n => { const r = itemRange(n); return r && r[1] !== undefined ? s.text.slice(r[0], r[1]) : null }), outside: spans.every(Boolean) ? mask(s.text, spans.map(r => [r[0], r[1]])) : null }
  }
  const mask = (t, spans) => { let out = t; for (const [a, b] of [...spans].sort((x, y) => y[0] - x[0])) out = out.slice(0, a) + '\u0000' + out.slice(b); return out }
  // The records as an object or a list, from what the plan leaves.
  const recordsValue = (items) => (keyed ? items.reduce((o, it) => put(o, it.key, it.raw), {}) : items.map(it => it.raw))
  const label = (s, i) => s.rows[i].id ?? `at row ${rowOf(s.rows[i], s)}`

  // The new file's text: the old text, with only what changed written anew.
  function renderJson(s, newRoot, items) {
    const t = s.text; const tree = s.tree
    const colonM = /"(?:[^"\\]|\\.)*"([ \t]*:[ \t]*)/.exec(t)
    const layout = { unit: t.slice(tree.start, tree.end).includes('\n') ? detectIndent(t) : '', eol: s.eol, colon: colonM ? colonM[1] : ': ' }
    const records = () => {
      const node = s.container; const { empty, open, sep, close, child } = frame(t, layout, node)
      const parts = items.map(it => {
        if (it.orig < 0) return (keyed ? JSON.stringify(it.key) + layout.colon : '') + fresh(layout, it.raw, child)
        const kid = node.kids[it.orig]
        if (!keyed) return rebuildJson(t, layout, kid, it.raw, [], null)
        const keyText = it.key === kid.key ? t.slice(kid.start, kid.value.start) : JSON.stringify(it.key) + t.slice(kid.keyEnd, kid.value.start)
        return keyText + rebuildJson(t, layout, kid.value, it.raw, [], null)
      })
      return parts.length ? open + parts.join(sep) + close : empty
    }
    const at = {
      text: (p) => (p.length === paths.records.length && p.every((x, i) => x === paths.records[i]) ? records() : undefined),
      holds: (p) => p.length < paths.records.length && p.every((x, i) => x === paths.records[i]),
    }
    return { text: t.slice(0, tree.start) + rebuildJson(t, layout, tree, newRoot, [], at) + t.slice(tree.end), whole: false }
  }

  function renderYaml(s, items, changedFileKeys, day) {
    const doc = s.doc.clone()
    const R = yamlReader(doc, name)
    const made = new WeakSet()
    const cantMove = (what, anchor) => new SourceError('cant-move', `${what} holds values that other parts of ${name} share (the anchor &${anchor}), so it can't be changed or removed here without changing them too. Change it in the file itself.`, { anchor })
    const guardSelf = (n, what) => { if (n && !isPair(n) && n.anchor && R.aliased.has(n.anchor)) throw cantMove(what, n.anchor) }
    const guardTree = (n, what) => { if (n) visit(n, { Node(_, x) { if (x.anchor && R.aliased.has(x.anchor)) throw cantMove(what, x.anchor) } }) }
    // A new node for a value, with text a YAML 1.1 reader would misread quoted.
    const toYaml = (v) => {
      if (v instanceof Exact) { if (/^-?\d+$/.test(v.text)) return BigInt(v.text); throw new SourceError('contract', `The number ${v.text} can't be written exactly.`) }
      if (Array.isArray(v)) return v.map(toYaml)
      if (isObj(v)) { const o = {}; for (const k of Object.keys(v)) put(o, k, toYaml(v[k])); return o }
      return v
    }
    const newNode = (v) => {
      const n = doc.createNode(toYaml(v))
      visit(n, { Scalar(_, x) { made.add(x); if (misreadAs(x.value)) x.type = Scalar.QUOTE_DOUBLE } })
      return n
    }
    // A scalar given a new value keeps its style. Plain text becomes quoted when a YAML 1.1 reader
    // would misread it, unless it was already plain text of that kind (a yes/no word, a date):
    // that's how the file writes it.
    const setScalar = (n, v) => {
      const was = isPlain(n) && typeof n.value === 'string' ? misreadAs(n.value) : null
      n.value = v
      const now = misreadAs(v)
      if (isPlain(n) && now && !(now === was && (now === 'bool' || now === 'date'))) n.type = Scalar.QUOTE_DOUBLE
    }
    const sameKind = (a, b) => typeof a === typeof b || (typeof a === 'bigint' && typeof b === 'number')
    const cantLeaveOut = (what, k) => new SourceError('cant-move', `${what} takes ${k} from values it shares with other records (<<), so ${k} can't be left out of it alone. Change it in the file itself.`, { field: k })
    function applyYaml(node, v, what) {
      if (node !== null && node !== undefined && deepEqual(R.js(node), v)) return node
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
      if (isScalar(node) && v !== null && typeof v !== 'object' && sameKind(node.value, v)) { setScalar(node, v); return node }
      if (isScalar(node) && node.value instanceof Date && typeof v === 'string' && ISO.test(v)) { node.value = new Date(`${v}T00:00:00Z`); return node }
      guardTree(node, what)
      return newNode(v)
    }
    // How the file writes each field when it writes it as plain text of a kind a YAML 1.1 reader
    // reads as something else (yes/no words, dates): new values of that field follow it.
    const plainKind = {}
    for (const [k, f] of Object.entries(fields)) {
      const p = paths.fields[k]; if (!p || p.each) continue
      for (const r of s.rows) {
        const n = isMap(r.node) ? r.node.getIn(p.head, true) : undefined
        if (!isScalar(n) || typeof n.value !== 'string') continue
        const kind = isPlain(n) ? misreadAs(n.value) : null
        if (kind === 'bool' || kind === 'date') plainKind[k] = kind
        break
      }
    }
    const followFile = (rec) => {
      if (!isMap(rec)) return
      for (const [k, kind] of Object.entries(plainKind)) { const n = rec.getIn(paths.fields[k].head, true); if (isScalar(n) && made.has(n) && misreadAs(n.value) === kind) n.type = Scalar.PLAIN }
    }

    const container = yamlNodeAt(doc, paths.records)
    if (isAlias(container)) throw new SourceError('cant-move', `The records in ${name} are an alias of other values (*${container.source}), so they can't be changed here without changing those too. Change them in the file itself.`)
    const old = container.items
    const kept = new Set(items.filter(it => it.orig >= 0).map(it => it.orig))
    old.forEach((n, i) => { if (!kept.has(i)) guardTree(n, `The record ${label(s, i)}`) })
    if (items.length !== old.length || items.some((it, j) => it.orig !== j || it.touched)) guardSelf(container, 'The records')
    container.items = items.map(it => {
      if (it.orig < 0) { const n = newNode(it.raw); followFile(n); return keyed ? new Pair(newNode(it.key), n) : n }
      const what = `The record ${label(s, it.orig)}`
      if (!keyed) { const n = it.touched ? applyYaml(old[it.orig], it.raw, what) : old[it.orig]; if (it.touched) followFile(n); return n }
      const p = old[it.orig]
      if (it.key !== s.rows[it.orig].key) { guardTree(p.key, what); p.key = newNode(it.key) }
      if (it.touched) { p.value = applyYaml(p.value, it.raw, what); followFile(p.value) }
      return p
    })
    for (const k of changedFileKeys) {
      const head = paths.file[k].head; const n = doc.getIn(head, true); const what = `The file field ${k}`
      if (isScalar(n)) { guardSelf(n, what); if (n.value instanceof Date) n.value = new Date(`${day}T00:00:00Z`); else setScalar(n, day) } else { guardTree(n, what); doc.setIn(head, newNode(day)) }
    }

    const units = [...s.text.matchAll(/\n( +)[^\s#]/g)].map(m => m[1].length)
    const spans0 = yamlItemSpans(s.text, s.container)
    const opts = { indent: units.length ? Math.min(...units) : 2, indentSeq: keyed || !spans0 || !paths.records.length || spans0.col > yamlKeyCol(s), lineWidth: 0, flowCollectionPadding: /[[{] \S/.test(s.text) }
    let whole
    try { whole = doc.toString(opts) } catch (e) { if (e instanceof ReferenceError) throw new SourceError('cant-move', `The change would leave an alias in ${name} without the values it refers to. Change it in the file itself.`, { error: e.message }); throw e }
    const toEol = (x) => (s.eol === '\n' ? x : x.replace(/\r?\n/g, s.eol))
    // Put the changed records' new text into the old text, where the old records were. When
    // that can't be done, the Document's whole text is the file.
    const newDoc = parseDocument(whole, YAML_OPTIONS)
    const spans1 = yamlItemSpans(whole, yamlNodeAt(newDoc, paths.records))
    const fileEdits = changedFileKeys.map(k => [yamlNodeAt(s.doc, paths.file[k].head), yamlNodeAt(newDoc, paths.file[k].head)])
    if (!spans0 || !spans1 || spans1.starts.length !== items.length || !items.length || fileEdits.some(([a, b]) => !isScalar(a) || !isScalar(b) || !a.range || !b.range)) return { text: toEol(whole), whole: true }
    // Each record goes with the comments above it, as the file has them; a changed record's body
    // is the Document's.
    const pieces = items.map((it, j) => {
      const lead = it.orig >= 0 ? itemLead(spans0, s.text, it.orig) : ''
      if (it.orig >= 0 && it.key === s.rows[it.orig].key && deepEqual(s.rows[it.orig].raw, it.raw)) return lead + itemBody(spans0, s.text, it.orig)
      // The Document may move comments that follow a record into it (the next record's, too), so
      // a changed record ends with the blank and comment lines the file has after it.
      const body = itemBody(spans1, whole, j); const t = shiftLines(body.slice(0, body.length - bodyTail(body).length), spans0.col - spans1.col)
      return t === null ? null : lead + toEol(t) + (it.orig >= 0 ? bodyTail(itemBody(spans0, s.text, it.orig)) : '')
    })
    if (pieces.some(x => x === null)) return { text: toEol(whole), whole: true }
    const [from, to] = [spans0.leads[0], spans0.end]
    let body = ''
    pieces.forEach((x, j) => { body += x; if (j < pieces.length - 1 && !x.endsWith('\n')) body += s.eol })
    const edits = [[from, to, body], ...fileEdits.map(([a, b]) => [a.range[0], a.range[1], whole.slice(b.range[0], b.range[1])])]
    let out = s.text
    for (const [a, b, x] of edits.sort((p, q) => q[0] - p[0])) out = out.slice(0, a) + x + out.slice(b)
    // The last record's text may have carried the file's final newline, or not.
    if (to === s.text.length && s.text.endsWith('\n') !== out.endsWith('\n')) out = s.text.endsWith('\n') ? out + s.eol : out.replace(/\r?\n$/, '')
    return { text: out, whole: false }
  }
  // The column of the key that holds the records, to tell "books:\n  - …" from "books:\n- …".
  function yamlKeyCol(s) {
    const parent = yamlNodeAt(s.doc, paths.records.slice(0, -1))
    const pair = isMap(parent) ? parent.items.find(p => String(isScalar(p.key) ? p.key.value : p.key) === paths.records[paths.records.length - 1]) : null
    const at = pair?.key?.range?.[0]
    return at === undefined ? 0 : at - lineStart(s.text, at)
  }

  // A plan's shape and values, before anything is read: a mistake in it is invalid-plan, and a
  // value no field can hold is invalid-value.
  function checkPlan(plan) {
    const wrong = (m) => new SourceError('invalid-plan', m)
    if (!Array.isArray(plan)) throw wrong(`A plan is a list of steps, such as [{ "op": "set", "id": "…", "fields": { … } }], not ${describe(plan)}.`)
    plan.forEach((step, i) => {
      const at = `Step ${i + 1} of the plan`
      if (!isObj(step)) throw wrong(`${at} is ${describe(step)}; a step is an object with an op: add, set or remove.`)
      if (!['add', 'set', 'remove'].includes(step.op)) throw wrong(`${at}: a step is add, set or remove, not ${describe(step.op)}.`)
      const hasId = step.id !== undefined && step.id !== null; const hasRow = step.row !== undefined && step.row !== null
      if (step.op === 'add') {
        if (hasRow) throw wrong(`${at}: an add makes a new record, so it has no row. Give the new record's ${identifier} in its fields.`)
        if (!isObj(step.fields)) throw wrong(`${at}: an add needs the new record's fields, such as { "${identifier}": "…" }.`)
      } else {
        if (hasId === hasRow) throw wrong(`${at}: a ${step.op} names its record by id, or by row for a record whose ${identifier} is missing or used more than once${hasId ? ', not both' : ''}.`)
        if (hasRow && !(Number.isInteger(step.row) && step.row >= 0) && !(keyed && typeof step.row === 'string')) throw wrong(`${at}: ${describe(step.row)} isn't a row. Use the row check() gives for the record.`)
        if (step.op === 'set' && step.fields !== undefined && !isObj(step.fields)) throw wrong(`${at}: a set's fields are an object of field names and values, not ${describe(step.fields)}.`)
      }
      for (const [k, v] of Object.entries(step.fields ?? {})) {
        const f = fields[k]
        if (!f) throw wrong(`${at} gives ${k}, which isn't a field in the contract. The fields are ${Object.keys(fields).join(', ')}.`)
        if (v === null || v === undefined) continue
        const nonFinite = (x) => typeof x === 'number' && !Number.isFinite(x)
        if (nonFinite(v) || (Array.isArray(v) && v.some(nonFinite))) throw new SourceError('invalid-value', `${at}: ${k} is given ${Array.isArray(v) ? 'a list with ' : ''}NaN or an infinite number, which a file can't hold.`)
        if (f.type === 'list') {
          if (!Array.isArray(v)) throw new SourceError('invalid-value', `${at}: ${k} is a list, so it takes a list, not ${describe(v)}.`)
          if (v.some(x => x !== null && typeof x === 'object')) throw new SourceError('invalid-value', `${at}: ${k} is a list of values, not of lists or objects.`)
        } else if (typeof v === 'object') throw new SourceError('invalid-value', `${at}: ${k} is ${f.type === 'text' ? 'text' : f.type === 'yesno' ? 'yes or no' : `a ${f.type}`}, so it takes one value, not ${describe(v)}.`)
      }
    })
  }

  // A record as the plan's fields make it: only the given fields' keys change.
  function applyFields(raw, given, what) {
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
      if (f.type === 'list' && Array.isArray(v) && p.each) {
        // A list of objects: each value keeps the object it came from (and its other keys).
        const old = getAt(raw, p.head); const pool = Array.isArray(old) ? old.slice() : []
        w = v.map(x => {
          const i = pool.findIndex(e => isObj(e) && deepEqual(p.each.length ? getAt(e, p.each) : e, x))
          if (i >= 0) return pool.splice(i, 1)[0]
          if (!p.each.length) return x
          const e = {}; setAt(e, p.each, x, what); return e
        })
      }
      setAt(raw, p.head, clone(w), what)
    }
    return raw
  }
  // What CoOperate compares before and after: each id's fields. Records that share an id (or have
  // none, under "") are one entry, so a change to any of them shows.
  const snapKey = (id) => id ?? ''
  // verify's third argument: the records as read() gives them, each with its row as check() gives
  // it, so records that share an id or have none are each their own.
  const rowsOf = (st) => st.rows.map(r => ({ id: r.id, row: rowOf(r, st), fields: r.fields }))
  function snapshotOf(rows) {
    const groups = new Map()
    for (const r of rows) { const k = snapKey(r.id); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r.fields) }
    return Object.fromEntries([...groups].map(([k, fs]) => [k, JSON.stringify(fs.length === 1 ? fs[0] : fs)]))
  }

  // The copy written and checked, verify called, not swapped in.
  async function prepare(plan, { verify, today, tamper } = {}) {
    checkContract()
    checkPlan(plan)
    const s = load()
    const startedFrom = lastRead ?? s.fp
    if (s.fp !== startedFrom) throw new SourceError('changed-since', 'The file changed since it was read. Read it again and retry.')
    if (!plan.length) {
      if (verify) await verify(snapshotOf(s.rows), [], { rows: rowsOf(s) })
      return { changed: [], commit: () => ({ changed: [], restore() {} }), discard() {} }
    }
    canWrite(path)
    const day = today ?? localToday()
    if (!isDate(day) || !ISO.test(day)) throw new SourceError('contract', `today must be a date like 2026-12-01, not ${today}.`)
    if (s.outsideDups.length) throw new SourceError('contract', `${name} has the key ${s.outsideDups[0]} twice, so it isn't clear which one it means. Fix the file, then try again.`, s.outsideDups)

    // The records as the plan leaves them; `orig` is the record each came from (-1: added).
    const items = s.rows.map((r, i) => ({ orig: i, raw: r.raw, key: r.key, touched: false }))
    const dupBefore = duplicates(s.rows)
    const idOf = (it) => (keyed ? idForm(it.key) : readRecord(it.raw).id)
    const findId = (id) => {
      const key = sameId(id); const at = key === null ? [] : items.flatMap((it, i) => (sameId(idOf(it)) === key ? [i] : []))
      if (!at.length) throw new SourceError('not-found', `No record for ${id}.`)
      if (at.length > 1) throw new SourceError('duplicate', `More than one record has ${id}, so it isn't clear which one to change. Name it by its row instead: check() gives each one's row.`)
      return at[0]
    }
    const findRow = (row) => {
      const r = s.rows.find(x => rowOf(x, s) === row)
      if (!r) throw new SourceError('not-found', `There's no record at row ${row}.`)
      if (r.id !== null && !dupBefore.has(sameId(r.id))) throw new SourceError('invalid-plan', `The record at row ${row} has its own ${identifier}, ${r.id}: name it by id. A row is only for a record whose ${identifier} is missing or used more than once.`)
      const at = items.findIndex(it => it.orig === r.index)
      if (at < 0) throw new SourceError('not-found', `The record at row ${row} is already removed by an earlier step.`)
      return at
    }
    const locate = (step) => (step.row !== undefined && step.row !== null ? findRow(step.row) : findId(step.id))
    for (const step of plan) {
      if (step.op === 'add') {
        const id = idForm(step.fields[identifier])
        if (id === null) throw new SourceError('contract', `A new record needs ${identifier}.`)
        if (items.some(it => sameId(idOf(it)) === sameId(id))) throw new SourceError('duplicate', `${step.fields[identifier]} is already there.`)
        // The contract's keys in field order; an empty one is left out (or null, if it says so).
        const given = Object.fromEntries(Object.keys(fields).map(k => [k, step.fields[k] ?? null]))
        items.push({ orig: -1, raw: applyFields({}, given, `The new record ${id}`), key: keyed ? id : undefined, touched: true })
      } else if (step.op === 'set') {
        const it = items[locate(step)]
        const what = `The record ${step.id ?? `at row ${step.row}`}`
        if (!isObj(it.raw)) throw new SourceError('contract', `${what} isn't a record (the file has ${describe(it.raw)} there), so it can only be removed.`)
        const twice = it.orig >= 0 ? s.rows[it.orig].dups : []
        if (twice.length) throw new SourceError('contract', `${what} has the key ${twice[0]} twice, so it isn't clear which one it means. Fix it in the file first; it can still be removed.`, twice)
        const given = { ...(step.fields ?? {}) }
        if (keyed && hasOwn(given, identifier)) {
          const k = idForm(given[identifier])
          if (k === null) throw new SourceError('contract', `${what} needs ${identifier}: it's the record's key.`)
          it.key = k
        }
        it.raw = applyFields(clone(it.raw), given, what); it.touched = true
      } else items.splice(locate(step), 1)
    }
    const newRoot = paths.records.length ? clone(s.root) : recordsValue(items)
    if (paths.records.length) setAt(newRoot, paths.records, recordsValue(items), 'The records')
    const changedFileKeys = []
    for (const [k, f] of Object.entries(fileFields)) if (f.onWrite === 'today') { setAt(newRoot, paths.file[k].head, day, `The file field ${k}`); if (!deepEqual(getAt(s.root, paths.file[k].head), day)) changedFileKeys.push(k) }

    const kept = new Set(items.filter(it => it.orig >= 0).map(it => it.orig))
    const changed = []
    const note = (id) => { const k = snapKey(id); if (!changed.includes(k)) changed.push(k) }
    s.rows.forEach((r, i) => { if (!kept.has(i)) note(r.id) })
    for (const it of items) {
      if (it.orig < 0) note(idOf(it))
      else if (!deepEqual(it.raw, s.rows[it.orig].raw) || it.key !== s.rows[it.orig].key) { note(s.rows[it.orig].id); note(idOf(it)) }
    }

    const { text, whole } = format === 'json' ? renderJson(s, newRoot, items) : renderYaml(s, items, changedFileKeys, day)
    const tmp = tempBeside(path)
    try {
      writeFileSync(tmp, (s.bom ? BOM : '') + text)
      // Tests only: change the copy before it's checked, to prove the check refuses it.
      if (tamper) await tamper(tmp)
      // The check on the copy: it parses; every record the plan didn't touch is the same value,
      // and the same text; touched records are exactly what the plan made and pass the contract;
      // no record that passed before fails now; no identifier is used twice that wasn't before;
      // and outside the records, only the file fields set on write changed.
      const now = load(tmp)
      const wrong = []
      if (now.rows.length !== items.length) wrong.push(`the number of records (${now.rows.length}, not ${items.length})`)
      // YAML: the text between the records is theirs (see yamlItemSpans). Every record the plan
      // didn't touch keeps its body, and every record its comments, byte for byte; the region the
      // records take is then left out of the text outside them.
      let spanOf = [null, null]
      if (format === 'yaml' && !whole) {
        const sp0 = yamlItemSpans(s.text, s.container); const sp1 = isSeq(now.container) || isMap(now.container) ? yamlItemSpans(now.text, now.container) : null
        if (!sp0 || !sp1 || sp1.starts.length !== items.length) wrong.push('the text of the records')
        else {
          const leadOf = (it) => (it.orig >= 0 ? itemLead(sp0, s.text, it.orig) : '')
          const first = leadOf(items[0])
          if (!now.text.slice(0, sp1.starts[0]).endsWith(first)) wrong.push(`${now.rows[0]?.id ?? 'record 1'} (the comments above it)`)
          spanOf = [[sp0.leads[0], sp0.end], [sp1.starts[0] - first.length, sp1.end]]
          items.forEach((it, j) => {
            const last = j === items.length - 1
            const region = now.text.slice(sp1.starts[j], last ? sp1.end : sp1.starts[j + 1])
            const next = last ? '' : leadOf(items[j + 1])
            const name = now.rows[j]?.id ?? `record ${j + 1}`
            if (!region.endsWith(next)) wrong.push(`${now.rows[j + 1]?.id ?? `record ${j + 2}`} (the comments above it)`)
            if (it.orig < 0) return
            const was = itemBody(sp0, s.text, it.orig); const is = region.slice(0, region.length - next.length)
            if (it.touched) { if (bodyTail(is) !== bodyTail(was)) wrong.push(`${name} (the comments after it)`); return }
            // A body that ended the file may gain a line ending, or lose one where it now does.
            if (is !== was && !(last ? is.replace(/\r?\n$/, '') === was.replace(/\r?\n$/, '') : !was.endsWith('\n') && is === was + s.eol)) wrong.push(`${name} (its text)`)
          })
        }
      }
      const before = textParts(s, changedFileKeys, spanOf[0]); const after = textParts(now, changedFileKeys, spanOf[1])
      items.forEach((it, j) => {
        const r = now.rows[j]; if (!r) return
        if (!deepEqual(r.raw, it.raw) || r.key !== it.key) wrong.push(r.id ?? `record ${j + 1}`)
        else if (format === 'json' && it.orig >= 0 && !it.touched && !whole && after.records[j] !== before.records[it.orig]) wrong.push(`${r.id ?? `record ${j + 1}`} (its text)`)
      })
      const outsideRoot = (root) => { if (!paths.records.length) return null; const o = clone(root); setAt(o, paths.records, null, ''); for (const k of changedFileKeys) setAt(o, paths.file[k].head, null, ''); return o }
      if (!deepEqual(outsideRoot(now.root), outsideRoot(s.root))) wrong.push('values outside the records')
      for (const [k, f] of Object.entries(fileFields)) if (f.onWrite === 'today' && now.file.values[k] !== day) wrong.push(`the file field ${k}`)
      if (!whole && before.outside !== null && after.outside !== null && before.outside !== after.outside) wrong.push('the text outside the records')
      if (now.bom !== s.bom || now.eol !== s.eol || /\n$/.test(now.text) !== /\n$/.test(s.text)) wrong.push('the file\'s line ending, BOM or final newline')
      if (wrong.length) throw new SourceError('check-failed', 'The write changed what it didn\'t mean to.', wrong)
      const was = s.rows.map(r => problemsOf(r).length)
      const broken = now.rows.filter((r, j) => items[j].touched || was[items[j].orig] === 0).flatMap(r => problemsOf(r).map(p => ({ id: r.id, ...p })))
      const dupBeforeNow = duplicates(s.rows)
      for (const d of duplicates(now.rows)) if (!dupBeforeNow.has(d)) broken.push({ id: now.rows.find(r => sameId(r.id) === d).id, field: identifier, problem: 'used by more than one record' })
      if (broken.length) throw new SourceError('contract', 'The write would break the file\'s rules.', broken)
      if (verify) await verify(snapshotOf(now.rows), changed, { rows: rowsOf(now) })
    } catch (e) { rmSync(tmp, { force: true }); throw e }

    const swap = swapper(path, tmp, startedFrom)
    let state = 'ready'
    return {
      changed,
      commit() {
        if (state !== 'ready') throw new Error(`This write was already ${state}.`)
        let r
        try { r = swap.commit() } catch (e) { swap.discard(); state = 'discarded'; throw e }
        state = 'committed'; lastRead = r.fp
        return { changed, restore() { r.restore(); lastRead = startedFrom } }
      },
      discard() { if (state === 'ready') { swap.discard(); state = 'discarded' } },
    }
  }
  // Prepare, then commit: the copy is swapped in as soon as it's checked.
  async function write(plan, opts = {}) {
    const p = await prepare(plan, opts)
    try { return { changed: p.commit().changed } } catch (e) { p.discard(); throw e }
  }
  const read = () => { const s = load(); lastRead = s.fp; return s.rows.map(({ id, fields }) => ({ id, fields })) }

  return {
    spec: () => ({ kind: 'records-file', format, file: name, records: recordsPath, ...(keyed ? { keyedBy } : {}), target: target(path) }),
    discover() {
      const { rows, root } = load(path, { allowMismatch: true })
      const keys = [...new Set(rows.flatMap(r => (isObj(r.raw) ? Object.keys(r.raw) : [])))]
      return { records: recordsPath, count: rows.length, keys, fileKeys: isObj(root) ? Object.keys(root) : [], fields: Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, f.path ?? k])) }
    },
    read,
    // The values outside the records, such as the file's `updated` date.
    fileFields() { return load().file.values },
    check() {
      const s = load(path, { allowMismatch: true }); const dup = duplicates(s.rows)
      return [
        ...s.file.mismatched, ...s.file.problems,
        ...s.outsideDups.map(d => ({ id: null, field: null, problem: `the file has the key ${d} twice` })),
        ...s.rows.flatMap(r => [...problemsOf(r), ...(dup.has(sameId(r.id)) ? [{ field: identifier, problem: 'used by more than one record' }] : [])].map(p => ({ id: r.id, row: rowOf(r, s), ...p }))),
      ]
    },
    snapshot() { return snapshotOf(load().rows) },
    // The record an id names, matched the way this engine matches ids, or undefined.
    find(id) { const k = sameId(id); return k === null ? undefined : read().find(r => sameId(r.id) === k) },
    allowed() { return Object.fromEntries(Object.entries(fields).filter(([, f]) => f.type === 'choice').map(([k, f]) => [k, f.allowed])) },
    // verify, from CoOperate, sees the copy's records before the swap and can refuse it.
    prepare,
    write,
  }
}
