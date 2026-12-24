import {
  applyEdits,
  createScanner,
  findNodeAtLocation,
  modify,
  parseTree,
  type Edit,
  type Node,
  type ParseError,
} from 'jsonc-parser'
import { SourceError } from '../../safeWrite'
import { englishT } from '../../../../shared/i18n'

export type JsonPath = (string | number)[]
export interface RecordItem {
  orig: number
  raw: unknown
  key?: string
}
interface Style {
  unit: string
  eol: string
  colon: string
}
interface Entry {
  node: Node
  key?: string
  element: Node
}

export function readJsonTree(text: string, name: string): Node {
  const errors: ParseError[] = []
  const tree = parseTree(text, errors, { allowTrailingComma: true, disallowComments: false })
  if (!tree || errors.length) {
    const lines = text.split(/\r?\n/).filter((line) => line.trim())
    if (
      lines.length > 1 &&
      lines.every((line) => {
        try {
          JSON.parse(line)
          return true
        } catch {
          return false
        }
      })
    )
      throw new SourceError('contract', { key: 'engines:shared.jsonLines', params: { file: name } })
    const at = text.slice(0, errors[0].offset).split('\n')
    throw new SourceError(
      'contract',
      { key: 'engines:records.invalidJson', params: { file: name, line: at.length, column: at.at(-1)!.length + 1 } },
    )
  }
  return tree
}

export function jsonEntries(node: Node): Entry[] {
  return (node.children ?? []).map((element) =>
    node.type === 'object'
      ? { key: String(element.children![0].value), node: element.children![1], element }
      : { node: element, element },
  )
}

export function readJsonValue(
  text: string,
  node: Node,
  readNumber: (source: string, value: number) => unknown,
): unknown {
  if (node.type === 'object')
    return Object.fromEntries(jsonEntries(node).map((e) => [e.key, readJsonValue(text, e.node, readNumber)]))
  if (node.type === 'array') return jsonEntries(node).map((e) => readJsonValue(text, e.node, readNumber))
  if (node.type === 'number') return readNumber(text.slice(node.offset, end(node)), Number(node.value))
  return node.value
}

export function repeatedJsonKeys(root: Node, skip?: Node): string[] {
  const duplicates = new Set<string>()
  function visit(node: Node, path: JsonPath) {
    if (node === skip) return
    const seen = new Set<string>()
    jsonEntries(node).forEach((entry, i) => {
      const child = [...path, entry.key ?? i]
      if (entry.key !== undefined) {
        if (seen.has(entry.key)) duplicates.add(child.join('.'))
        seen.add(entry.key)
      }
      visit(entry.node, child)
    })
  }
  visit(root, [])
  return [...duplicates]
}

const copyDescription = () => englishT('engines:records.theCopy')
const end = (n: Node) => n.offset + n.length
const slice = (s: string, n: Node) => s.slice(n.offset, end(n))
const indent = (text: string, offset: number) =>
  /[ \t]*/.exec(text.slice(text.lastIndexOf('\n', offset - 1) + 1))![0]
const whitespace = (s: string) => /^\s*$/.test(s)
function styleOf(text: string): Style {
  const indents = [...text.matchAll(/\n([ \t]+)\S/g)].map((m) => m[1])
  return {
    unit: indents.sort((a, b) => a.length - b.length)[0] ?? '',
    eol: text.includes('\r\n') ? '\r\n' : '\n',
    colon: /"(?:[^"\\]|\\.)*"([ \t]*:[ \t]*)/.exec(text)?.[1] ?? ':',
  }
}
const valueEdit = (node: Node, value: unknown): Edit => ({
  offset: node.offset,
  length: node.length,
  content: JSON.stringify(value),
})
function encode(value: unknown, style: Style, prefix: string) {
  return JSON.stringify(value, null, style.unit)
    .split('\n')
    .join(style.eol + prefix)
}

// jsonc-parser finds the insertion point. Lay out only its newly inserted token,
// so the library's line formatter cannot rewrite a neighbouring comment or value.
function append(text: string, path: JsonPath, key: string | number, value: unknown, style: Style): string {
  const parent = findNodeAtLocation(readJsonTree(text, copyDescription()), path)!
  const entries = jsonEntries(parent)
  const opener = parent.offset + 1
  const multiline = entries.length
    ? text.slice(opener, entries[0].element.offset).includes('\n')
    : Boolean(style.unit)
  const childIndent = entries.length
    ? indent(text, entries[0].element.offset)
    : indent(text, parent.offset) + style.unit
  const prefix = multiline
    ? style.eol + childIndent
    : entries.length > 1
      ? /,([ \t]*)/.exec(text.slice(end(entries[0].element), entries[1].element.offset))![1]
      : /: /.test(style.colon)
        ? ' '
        : ''
  const addition =
    (typeof key === 'string' ? JSON.stringify(key) + style.colon : '') + encode(value, style, childIndent)
  const [insertion] = modify(text, [...path, key], value, {})
  const trailing = text.slice(opener, end(parent) - 1)
  const content = entries.length
    ? ',' + prefix + addition
    : (multiline ? prefix : '') +
      addition +
      (!trailing && multiline ? style.eol + indent(text, parent.offset) : '')
  return applyEdits(text, [{ ...insertion, content }])
}

// A removal keeps trivia outside the removed value. When a comment divides two
// values, remove the comma token separately, retaining both sides of the comment.
function remove(text: string, path: JsonPath, index: number): string {
  const parent = findNodeAtLocation(readJsonTree(text, copyDescription()), path)!
  const entries = jsonEntries(parent)
  const selected = entries[index].element
  const prior = entries[index - 1]?.element,
    next = entries[index + 1]?.element
  if (
    entries.length === 1 &&
    whitespace(text.slice(parent.offset + 1, selected.offset)) &&
    /^\s*,?\s*$/.test(text.slice(end(selected), end(parent) - 1))
  )
    return applyEdits(text, [{ offset: parent.offset + 1, length: parent.length - 2, content: '' }])
  const begin = prior ? end(prior) : end(selected)
  const stop = prior ? selected.offset : (next?.offset ?? end(parent) - 1)
  const gap = text.slice(begin, stop)
  if (/^\s*,\s*$/.test(gap)) {
    const first = prior ? begin : selected.offset
    return applyEdits(text, [{ offset: first, length: (prior ? end(selected) : stop) - first, content: '' }])
  }
  const edits: Edit[] = [{ offset: selected.offset, length: selected.length, content: '' }]
  const scanner = createScanner(gap)
  for (scanner.scan(); scanner.getTokenLength(); scanner.scan()) {
    if (gap.slice(scanner.getTokenOffset(), scanner.getTokenOffset() + scanner.getTokenLength()) === ',') {
      edits.push({ offset: begin + scanner.getTokenOffset(), length: 1, content: '' })
      break
    }
  }
  return applyEdits(text, edits)
}

export function editJsonRecords(
  text: string,
  path: JsonPath,
  rows: RecordItem[],
  originals: { raw: unknown }[],
  keyed: boolean,
  fileEdits: { path: JsonPath; value: unknown }[],
  equal: (a: unknown, b: unknown) => boolean,
): string {
  const style = styleOf(text)
  const tree = readJsonTree(text, englishT('engines:records.theSource'))
  const records = jsonEntries(findNodeAtLocation(tree, path)!)
  const byOriginal = new Map(rows.map((row) => [row.orig, row]))
  function patchValue(source: string, at: JsonPath, before: unknown, after: unknown): string {
    if (equal(before, after)) return source
    const root = readJsonTree(source, copyDescription())
    const n = findNodeAtLocation(root, at)
    if (!n) return append(source, at.slice(0, -1), at.at(-1)!, after, style)
    if (n.type === 'object' && after !== null && typeof after === 'object' && !Array.isArray(after)) {
      const oldValues = before as Record<string, unknown>,
        newValues = after as Record<string, unknown>
      const entries = jsonEntries(n)
      for (let i = entries.length - 1; i >= 0; i--)
        if (!Object.hasOwn(newValues, entries[i].key!)) source = remove(source, at, i)
      for (const [key, value] of Object.entries(newValues))
        source = patchValue(source, [...at, key], oldValues[key], value)
      return source
    }
    if (Array.isArray(before) && Array.isArray(after)) {
      for (let i = before.length - 1; i >= after.length; i--) source = remove(source, at, i)
      for (const [i, value] of after.entries())
        source = patchValue(source, [...at, i], before[i], value)
      return source
    }
    return applyEdits(source, [valueEdit(n, after)])
  }
  // Work inside the original value to address duplicate object keys by position.
  // Keep its surrounding indentation available to the nested surgical editor.
  const changes: Edit[] = []
  records.forEach(({ node, element, key }, i) => {
    const row = byOriginal.get(i)
    if (!row) return
    if (keyed && key !== row.key) changes.push(valueEdit(element.children![0], row.key))
    const margin = indent(text, node.offset)
    const value = patchValue(margin + slice(text, node), [], originals[i].raw, row.raw).slice(margin.length)
    if (value !== slice(text, node)) changes.push({ offset: node.offset, length: node.length, content: value })
  })
  let out = applyEdits(text, changes)
  for (let i = records.length - 1; i >= 0; i--) if (!byOriginal.has(i)) out = remove(out, path, i)
  for (const row of rows) if (row.orig < 0) out = append(out, path, keyed ? row.key! : -1, row.raw, style)
  for (const change of fileEdits) {
    const root = readJsonTree(out, copyDescription())
    const existing = findNodeAtLocation(root, change.path)
    if (existing) {
      out = applyEdits(out, [valueEdit(existing, change.value)])
      continue
    }
    const parent = change.path.slice(0, -1)
    let key = change.path.at(-1)!
    let value = change.value
    while (!findNodeAtLocation(root, parent)) {
      value = { [key]: value }
      key = parent.pop()!
    }
    out = append(out, parent, key, value, style)
  }
  return out
}
