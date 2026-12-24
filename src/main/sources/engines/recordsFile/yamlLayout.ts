import { isMap, isNode, isPair, isScalar, isSeq } from 'yaml'
import type { Document, Node as YamlNode, Pair, YAMLMap, YAMLSeq } from 'yaml'

interface Spans {
  starts: number[]
  leads: number[]
  ends: number[]
  end: number
  col: number
}

export function lineStart(text: string, pos: number) {
  // lastIndexOf coerces a negative start to zero, which would skip an initial newline.
  return pos === 0 ? 0 : text.lastIndexOf('\n', pos - 1) + 1
}

function lineEnd(text: string, pos: number) {
  if (text[pos - 1] === '\n') return pos
  const newline = text.indexOf('\n', pos)
  return newline < 0 ? text.length : newline + 1
}

// Where a node's own text ends: a map's or a list's range also takes the comments after it, as
// does an empty value's end.
function contentEnd(node: unknown): number | undefined {
  if (isPair<YamlNode, YamlNode | null>(node)) return contentEnd(node.value) ?? contentEnd(node.key)
  if ((isMap(node) || isSeq(node)) && !node.flow) return contentEnd(node.items.at(-1))
  return isNode(node) ? node.range?.[1] : undefined
}

// A comment directly above a row belongs to it unless it is indented further
// than the row. A comment at the beginning of the file belongs to the file.
export function yamlItemSpans(text: string, node: unknown): Spans | null {
  if (!(isSeq(node) || isMap(node)) || node.flow || !node.items.length) return null
  const starts: { offset: number; column: number }[] = []
  const children = (node as YAMLMap<YamlNode, YamlNode | null> | YAMLSeq<YamlNode | null>).items
  for (const item of children) {
    let at: number
    if (isPair<YamlNode, YamlNode | null>(item)) {
      if (!item.key.range) return null
      at = item.key.range[0]
    } else {
      if (!item?.range) return null
      // An anchor or tag can appear on the dash line while the node's own
      // range begins on the following line. Its concrete token owns the dash.
      const token = node.srcToken
      const marker = token?.type === 'block-seq'
        ? token.items[starts.length].start.find(part => part.type === 'seq-item-ind')
        : undefined
      at = marker?.offset ?? item.range[0] - 1
      while (text[at] === ' ') at--
      if (text[at] !== '-') return null
    }
    const offset = lineStart(text, at)
    if (text.slice(offset, at).trim()) return null
    starts.push({ offset, column: at - offset })
  }

  const leads = starts.map(({ offset, column }, index) => {
    let at = offset
    const previousRow = starts[index - 1]?.offset ?? 0
    while (at > previousRow) {
      const preceding = lineStart(text, at - 1)
      const comment = /^([ \t]*)#/.exec(text.slice(preceding, at))
      if (!comment || comment[1].length > column) break
      at = preceding
    }
    return at === 0 ? offset : at
  })
  const last = children[children.length - 1]
  if (!(isPair<YamlNode, YamlNode | null>(last) ? last.value ?? last.key : last)?.range) return null
  const ends = children.map((item, index) => lineEnd(text, contentEnd(item) ?? starts[index].offset))
  const content = ends[ends.length - 1]
  return {
    col: starts[0].column,
    starts: starts.map(row => row.offset),
    leads,
    ends,
    end: content + within(blankAndComments(text, content), starts[0].column).length,
  }
}

// The blank and comment lines from `at` on.
const blankAndComments = (text: string, at: number) => /^(?:[ \t]*(?:#[^\n]*)?\r?\n)*(?:[ \t]*#[^\n]*)?/.exec(text.slice(at))![0]

// Of the blank and comment lines after some text: those down to the last comment indented further
// than `column`, before any that isn't. Those comments are inside what stands at that column.
export function within(tail: string, column: number) {
  let end = 0, at = 0
  for (const line of tail.split(/(?<=\n)/)) {
    const comment = /^([ \t]*)#/.exec(line)
    if (comment && comment[1].length <= column) break
    at += line.length
    if (comment) end = at
  }
  return tail.slice(0, end)
}

// A block map's pair from its key to the end of its value's last line, with the comments further in
// after it (the line break at the end aside, which the last line of a file may lose or gain).
export function fieldText(text: string, pair: Pair<YamlNode, YamlNode | null>) {
  const key = pair.key.range?.[0], end = contentEnd(pair)
  if (key === undefined || end === undefined) return null
  const after = lineEnd(text, end)
  return text.slice(key, after + within(blankAndComments(text, after), key - lineStart(text, key)).length).trimEnd()
}

// Without the blank lines at its end.
export const noBlankEnd = (tail: string) => tail.replace(/(^|\n)(?:[ \t]*\r?\n)+$/, '$1')

// What stays of removed item `index`: the comments after it that aren't its own, and what follows
// them. Nothing tells whose they are, so they are kept. Without any, its blank lines go with it.
export function keptComments(spans: Spans, text: string, index: number) {
  const tail = itemTail(spans, text, index)
  const rest = tail.slice(within(tail, spans.col).length)
  const first = /[^\S\n]*#/.exec(rest)
  return first ? rest.slice(first.index) : ''
}

export function itemLead(spans: Spans, text: string, index: number) {
  return text.slice(spans.leads[index], spans.starts[index])
}

export function itemBody(spans: Spans, text: string, index: number) {
  return text.slice(spans.starts[index], spans.leads[index + 1] ?? spans.end)
}

// The blank and comment lines after an item's own text. A text's last lines can look like those.
export function itemTail(spans: Spans, text: string, index: number) {
  return bodyTail(text.slice(spans.ends[index], spans.leads[index + 1] ?? spans.end))
}

export function bodyTail(body: string) {
  const trailing = /(?:^|\n)((?:[ \t]*(?:#[^\n]*)?\r?\n)*(?:[ \t]*#[^\n]*)?)$/.exec(body)
  return trailing?.[1] ?? ''
}

// Where each pair of a block map sits: its key, the key's column, the comment lines above it that
// are its own (from `lead`), and the end of its last line of content (before any blank or comment
// lines after it, and before its line break). The first key may follow a list's dash. Null for a
// layout this can't describe exactly, such as explicit `? key` pairs or keys at different columns.
export interface PairSpan { key: number; col: number; lead: number; end: number }
export function blockPairs(text: string, node: unknown): PairSpan[] | null {
  if (!isMap<YamlNode, YamlNode | null>(node) || node.flow || !node.items.length) return null
  const spans: PairSpan[] = []
  for (const [i, pair] of node.items.entries()) {
    if (!isScalar(pair.key) || !pair.key.range) return null
    const key = pair.key.range[0]
    const start = lineStart(text, key)
    const before = text.slice(start, key)
    if (before.includes('\t') || (before.trim() && !(i === 0 && /^ *(?:- +)+$/.test(before)))) return null
    spans.push({ key, col: key - start, lead: before.trim() ? key : start, end: key })
  }
  if (spans.some(span => span.col !== spans[0].col)) return null
  for (let i = 1; i < spans.length; i++) {
    let at = spans[i].lead
    while (at > 0) {
      // The pair before is never a comment line, so this stops below it.
      const preceding = lineStart(text, at - 1)
      const comment = /^([ \t]*)#/.exec(text.slice(preceding, at))
      if (!comment || comment[1].length > spans[i].col) break
      at = preceding
    }
    spans[i].lead = at
  }
  const trimBreak = (at: number) => { if (text[at - 1] === '\n') at--; if (text[at - 1] === '\r') at--; return at }
  for (const [i, pair] of node.items.entries()) {
    if (!(pair.value ?? pair.key).range) return null
    spans[i].end = trimBreak(lineEnd(text, contentEnd(pair)!))
  }
  return spans
}

export function itemRange(item: YamlNode | Pair<YamlNode, YamlNode | null> | null) {
  if (!isPair(item)) return item?.range
  const keyRange = item.key.range
  if (!keyRange) return undefined
  return [keyRange[0], (item.value ?? item.key).range?.[1]]
}

export function shiftLines(text: string, by: number) {
  if (by === 0) return text
  const lines = text.split('\n')
  if (by > 0) return lines.map(line => line.trim() ? ' '.repeat(by) + line : line).join('\n')
  const indent = ' '.repeat(-by)
  if (lines.some(line => line.trim() && !line.startsWith(indent))) return null
  return lines.map(line => line.slice(-by)).join('\n')
}

export function yamlNodeAt(doc: Document, path: string[]) {
  return doc.getIn(path, true) as YamlNode | undefined
}

// The key's indentation distinguishes records whose dashes align with their key.
export function yamlKeyColumn(text: string, doc: Document, path: string[]) {
  const parent = yamlNodeAt(doc, path.slice(0, -1))
  if (!isMap<YamlNode,YamlNode | null>(parent)) return 0
  const pair = parent.items.find(({key}) => isScalar(key) && String(key.value) === path.at(-1))
  const at = pair?.key.range?.[0]
  return at === undefined ? 0 : at - lineStart(text, at)
}
