import { isDeepStrictEqual } from 'node:util'
import { isMap, isNode, isScalar, parseDocument } from 'yaml'
import { parse as parseToml } from 'smol-toml'
import { yamlComments } from '../yamlComments'
import { SourceError } from '../../safeWrite'
import type { SourceMessage } from '../../fileSafety'

type Mapping = Record<string, unknown>
interface FieldSpan {
  keyStart: number
  start: number
  end: number
  lineEnd: number
  /** A TOML value with a comment inside it. */
  comment?: boolean
}
export interface MarkdownText {
  bom: string
  eol: string
  format: 'yaml' | 'toml'
  opening: string
  header: string
  closing: string
  body: string
  values: Mapping
  spans: Map<string, FieldSpan>
}
const bad = (message: SourceMessage) => new SourceError('contract', message)
const lineEnd = (text: string, at: number) => {
  const n = text.indexOf('\n', at)
  return n < 0 ? text.length : n + 1
}
function yamlFields(text: string) {
  const spans = new Map<string, FieldSpan>()
  const doc = parseDocument(text)
  if (doc.errors.length) throw bad({ key: 'engines:markdown.frontmatter.unreadable', params: { detail: doc.errors[0].message } })
  if (doc.contents && !isMap(doc.contents)) throw bad({ key: 'engines:markdown.frontmatter.notMapping' })
  if (isMap(doc.contents))
    for (const item of doc.contents.items) {
      if (!isScalar(item.key) || typeof item.key.value !== 'string' || !item.key.range)
        throw bad({ key: 'engines:markdown.frontmatter.keyNotText' })
      if (!isNode(item.value) || !item.value.range) continue
      const [start, end] = item.value.range
      // A block value (a list, or text over several lines) ends with its last line's own line break.
      spans.set(item.key.value, { keyStart: item.key.range[0], start, end, lineEnd: text[end - 1] === '\n' ? end : lineEnd(text, end) })
    }
  return { values: (doc.toJS({ maxAliasCount: 100 }) ?? {}) as Mapping, spans }
}

// Parse all TOML with smol-toml. Record exact token boundaries only for top-level
// assignments. Nested tables and unusual multiline values can still be read.
function tomlFields(text: string) {
  let values: Mapping
  try {
    values = parseToml(text)
  } catch (error) {
    throw bad({ key: 'engines:markdown.frontmatter.unreadable', params: { detail: String(error) } })
  }
  const spans = new Map<string, FieldSpan>()
  for (let offset = 0; offset < text.length;) {
    const stop = lineEnd(text, offset),
      line = text.slice(offset, stop)
    if (/^\s*\[/.test(line)) break
    const m = /^([ \t]*)((?:"(?:\\.|[^"\\])*"|'[^']*'|[\w-]+))[ \t]*=[ \t]*/.exec(line)
    if (!m) {
      offset = stop
      continue
    }
    const key = Object.keys(parseToml(m[2] + ' = 0'))[0]
    const start = offset + m[0].length
    let i = start,
      quote = '',
      depth = 0,
      comment = false,
      last = start
    while (i < text.length) {
      const c = text[i]
      if (quote) {
        if (quote[0] === '"' && c === '\\') {
          i += 2
          last = i
          continue
        }
        if (text.startsWith(quote, i)) {
          i += quote.length
          quote = ''
          last = i
          continue
        }
      } else if (c === '"' || c === "'") {
        quote = text.startsWith(c.repeat(3), i) ? c.repeat(3) : c
        i += quote.length
        last = i
        continue
      } else if (c === '#') {
        if (depth === 0) break
        comment = true
        i = lineEnd(text, i)
        continue
      } else if (c === '[' || c === '{') depth++
      else if (c === ']' || c === '}') depth--
      else if (c === '\n' && !depth) break
      i++
      if (quote || !/\s/.test(c)) last = i
    }
    const next = lineEnd(text, i)
    spans.set(key, { keyStart: offset + m[1].length, start, end: last, lineEnd: next, comment })
    offset = next
  }
  return { values, spans }
}

export function parseMarkdown(text: string): MarkdownText {
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : ''
  const source = text.slice(bom.length),
    eol = source.includes('\r\n') ? '\r\n' : '\n'
  const first = /^(---|\+\+\+)[ \t]*(\r?\n|$)/.exec(source)
  if (!first)
    return {
      bom,
      eol,
      format: 'yaml',
      opening: '',
      header: '',
      closing: '',
      body: source,
      values: {},
      spans: new Map(),
    }
  const format = first[1] === '---' ? 'yaml' : 'toml',
    opening = first[0]
  // A fence is a line of its own: only a line feed, never another mark Unicode calls a line break, starts one.
  const delimiter = format === 'yaml' ? /(?<![^\n])(?:---|\.\.\.)[ \t]*\r?(?:\n|$)/ : /(?<![^\n])\+\+\+[ \t]*\r?(?:\n|$)/
  const rest = source.slice(opening.length),
    close = delimiter.exec(rest)
  if (!close) throw bad({ key: 'engines:markdown.frontmatter.noClosingLine', params: { fence: first[1] } })
  const header = rest.slice(0, close.index),
    closing = close[0]
  const { values, spans } = format === 'toml' ? tomlFields(header) : yamlFields(header)
  return {
    bom,
    eol,
    format,
    opening,
    header,
    closing,
    body: rest.slice(close.index + closing.length),
    values,
    spans,
  }
}

function encoded(value: unknown, format: 'yaml' | 'toml'): string {
  if (value === null || ['number', 'boolean', 'string'].includes(typeof value) || Array.isArray(value)) {
    if (
      format === 'yaml' &&
      typeof value === 'string' &&
      /^[A-Za-z_][\w -]*$/.test(value) &&
      !/^(?:yes|no|on|off|y|n|true|false|null)$/i.test(value) &&
      value.trim() === value
    )
      return value
    if (Array.isArray(value)) return '[' + value.map((v) => encoded(v, format)).join(', ') + ']'
    // TOML reads digits as a whole number, and only exact ones: a larger one is written as a fraction.
    if (format === 'toml' && Number.isInteger(value) && !Number.isSafeInteger(value) && !String(value).includes('e')) return value + '.0'
    // JSON leaves the delete character as it is; TOML doesn't allow it bare.
    return format === 'toml' ? JSON.stringify(value).replaceAll('\x7f', '\\u007f') : JSON.stringify(value)
  }
  throw bad({ key: 'engines:markdown.frontmatter.notScalar' })
}

// A new YAML value written the way the file writes the old one: a block list stays a block
// list at its indent, and a plain date stays plain (quoted, a YAML 1.1 reader such as Obsidian's
// would read it as text, not a date). The reparse in updateMarkdown checks the value read back.
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/
function inLayoutOf(header: string, span: FieldSpan, value: unknown, was: unknown, eol: string, key: string): string {
  const old = header.slice(span.start, span.end)
  if (Array.isArray(value) && value.length && Array.isArray(was) && /^-[ \t]/.test(old)) {
    const indent = header.slice(header.lastIndexOf('\n', span.start - 1) + 1, span.start)
    if (!indent.trim()) return blockList(old, indent, value, was, eol, key)
  }
  if (typeof value === 'string' && ISO_DAY.test(value) && ISO_DAY.test(old)) return value
  return encoded(value, 'yaml')
}
// A block list's items as the note has them, each with the comment lines under it. The items
// that stay the same from the start are kept as they are; the rest are written anew (a comment
// among those would be lost: updateMarkdown refuses that).
function blockList(old: string, indent: string, value: unknown[], was: unknown[], eol: string, key: string) {
  const items: string[] = []
  for (const [i, line] of old.split(/(?<=\n)/).entries()) {
    if (i === 0 || (line.startsWith(indent) && /^-[ \t]/.test(line.slice(indent.length)))) items.push(line)
    else items[items.length - 1] += line
  }
  // The lists differ (updateMarkdown leaves an equal one alone), so this ends at the first difference.
  let same = 0
  while (isDeepStrictEqual(value[same], was[same])) same++
  if (items.length !== was.length)
    throw bad({ key: 'engines:markdown.frontmatter.cantChange', params: { field: key } })
  const kept = items.slice(0, same).join('').replace(/\r?\n$/, '')
  const added = value.slice(same).map((item) => '- ' + encoded(item, 'yaml'))
  return [...(kept ? [kept] : []), ...added].join(eol + indent)
}

// Reparse the complete candidate, including the body after the closing delimiter.
export function verifyMarkdownHeader(candidate: string, expected: Mapping, body: string) {
  const actual = parseMarkdown(candidate)
  if (!isDeepStrictEqual({ ...actual.values }, expected) || actual.body !== body)
    throw bad({ key: 'engines:markdown.frontmatter.altersOther' })
}

export function updateMarkdown(original: string, changes: Mapping, body: string | undefined): string {
  let text = original
  for (const [key, value] of Object.entries(changes)) {
    const p = parseMarkdown(text),
      span = p.spans.get(key),
      has = Object.hasOwn(p.values, key)
    if (JSON.stringify(p.values[key]) === JSON.stringify(value) || (!has && value == null)) continue
    if (has && !span) throw bad({ key: 'engines:markdown.frontmatter.cantChange', params: { field: key } })
    let header = p.header,
      flowPair = false
    if (value == null && span) {
      const line = header.lastIndexOf('\n', span.keyStart - 1) + 1
      const lead = header.slice(line, span.keyStart).trim()
      const cantRemove = () => bad({ key: 'engines:markdown.frontmatter.cantRemove', params: { field: key } })
      if (lead === '?') {
        // An explicit "? key" with its ": value" line: both lines go.
        header = header.slice(0, line) + header.slice(span.lineEnd)
      } else if (lead) {
        // A pair inside a flow mapping, "{x: 1, y: 2}": the pair goes with one comma beside it.
        if (p.format !== 'yaml' || !/[{,]$/.test(lead)) throw cantRemove()
        let from = span.keyStart, to = span.end
        const after = /^[ \t]*,[ \t]*/.exec(header.slice(to))
        const before = /,[ \t]*$/.exec(header.slice(0, from))
        if (after) to += after[0].length
        else if (before) from -= before[0].length
        else if (!/^[ \t]*\}/.test(header.slice(to))) throw cantRemove()
        header = header.slice(0, from) + header.slice(to)
        flowPair = true
      } else {
        const trailing = header.slice(span.end, span.lineEnd)
        header = header.slice(0, line) + (trailing.includes('#') ? trailing : '') + header.slice(span.lineEnd)
      }
    } else if (span) {
      // Changing an anchored or quoted multiline value may change other values;
      // the independent reparse below detects aliases and refuses their effects.
      let lexeme = p.format === 'yaml' ? inLayoutOf(p.header, span, value, p.values[key], p.eol, key) : encoded(value, p.format)
      // An empty value has no text: the new one stands apart from its key, and from a comment beside it.
      if (span.start === span.end) lexeme = (p.header[span.start - 1] === ':' ? ' ' : '') + lexeme + (p.header[span.end] === '#' ? ' ' : '')
      const hadNewline = p.header.slice(span.start, span.end).endsWith('\n')
      header = header.slice(0, span.start) + lexeme + (hadNewline ? p.eol : '') + header.slice(span.end)
      // A comment inside the old value has no place in the new one.
      if (p.format === 'yaml' ? yamlComments(header).length !== yamlComments(p.header).length : span.comment)
        throw bad({ key: 'engines:markdown.frontmatter.cantChange', params: { field: key } })
    } else {
      const k = /^[A-Za-z_][\w-]*$/.test(key) ? key : JSON.stringify(key)
      const line = k + (p.format === 'toml' ? ' = ' : ': ') + encoded(value, p.format) + p.eol
      if (p.format === 'toml') header = line + header
      else header += line
    }
    const opening = p.opening || '---' + p.eol,
      closing = p.closing || '---' + p.eol
    text = p.bom + opening + header + closing + p.body
    const expected = { ...p.values, [key]: value }
    if (value == null) delete expected[key]
    try {
      verifyMarkdownHeader(text, expected, p.body)
    } catch (error) {
      // A flow pair whose comma or comment can't go with it: the file is left as it is.
      if (flowPair) throw bad({ key: 'engines:markdown.frontmatter.cantRemove', params: { field: key } })
      throw error
    }
  }
  if (body !== undefined) {
    const p = parseMarkdown(text)
    text =
      p.bom +
      p.opening +
      p.header +
      p.closing +
      (body && p.closing && !p.closing.endsWith('\n') ? p.eol : '') +
      body
  }
  return text
}
