import { isAlias, isMap, isPair, isScalar, isSeq, type Node, type Pair } from 'yaml'
import { isDeepStrictEqual } from 'node:util'
import { SourceError } from '../../fileSafety'
import type { Document } from 'yaml'
import { lineStart, yamlNodeAt } from './yamlLayout'

type Member = Node | Pair<Node, Node | null> | null
type Region = { start: number; end: number }
const unsafe = () =>
  new SourceError(
    'cant-move',
    { key: 'engines:records.flowMoves' },
  )

function region(member: Member): Region {
  const first = isPair(member) ? member.key : member
  const last = isPair(member) ? (member.value ?? member.key) : member
  if (!first?.range || !last?.range) throw unsafe()
  return { start: first.range[0], end: last.range[1] }
}

function members(node: Node) {
  if (isSeq<Node | null>(node) || isMap<Node, Node | null>(node)) return node.items
  return undefined
}

// Pair each retained child with its original token by the range retained by yaml's
// Document.clone(). New AST nodes have no original range. Use the serialized AST
// only for newly introduced or changed values.
export function renderFlow(
  original: string,
  formatted: string,
  before: Member,
  edited: Member,
  after: Member,
): string {
  const slice = (text: string, m: Member) => {
    const { start, end } = region(m)
    return text.slice(start, end)
  }
  const emittedText = (member: Member) => {
    const value = slice(formatted, member)
    return original.includes('\r\n') ? value.replace(/\n/g, '\r\n') : value
  }
  function content(old: Member, next: Member, generated: Member): string {
    if (isPair(old) && isPair(next) && isPair(generated)) {
      if (!old.value || !next.value || !generated.value) return emittedText(generated)
      return (
        content(old.key, next.key, generated.key) +
        original.slice(region(old.key).end, region(old.value).start) +
        content(old.value, next.value, generated.value)
      )
    }
    if (!old || !next || !generated || isPair(old) || isPair(next) || isPair(generated))
      return emittedText(generated)
    if (isScalar(old) && isScalar(next) && isDeepStrictEqual(old.value, next.value))
      return slice(original, old)
    if (isAlias(old) && isAlias(next) && old.source === next.source) return slice(original, old)
    const previous = members(old),
      changed = members(next),
      emitted = members(generated)
    if (!previous || !changed || !emitted || isMap(old) !== isMap(next)) return emittedText(generated)
    const { start, end } = region(old)
    const first = previous.length ? region(previous[0]).start : end - 1
    const last = previous.length ? region(previous[previous.length - 1]).end : first
    const bounds = previous.map(region)
    const origins = new Map(bounds.map((position, index) => [position.start, index]))
    const indices = changed.map((item) => {
      const initial = isPair(item) ? item.key : item
      return initial?.range ? origins.get(initial.range[0]) : undefined
    })
    const stable = indices.length === previous.length && indices.every((index, i) => index === i)
    const gaps = bounds.slice(1).map((range, i) => original.slice(bounds[i].end, range.start))
    const prefix = original.slice(start + 1, first),
      tail = original.slice(last, end - 1)
    if (
      !stable &&
      (!/^\s*$/.test(prefix) || !/^\s*,?\s*$/.test(tail) || gaps.some((gap) => !/^\s*,\s*$/.test(gap)))
    )
      throw unsafe()
    const separator = gaps[0] ?? ', '
    const pieces = changed.map((item, i) => {
      const index = indices[i]
      const gap = i === 0 ? '' : index !== undefined && index > 0 ? gaps[index - 1] : separator
      const value = index === undefined ? emittedText(emitted[i]) : content(previous[index], item, emitted[i])
      return gap + value
    })
    return (
      original[start] +
      prefix +
      pieces.join('') +
      (changed.length ? tail : tail.replace(',', '')) +
      original[end - 1]
    )
  }
  return content(before, edited, after)
}

export const flowMemberText = (text: string, member: Member) => {
  const { start, end } = region(member)
  return text.slice(start, end)
}

/** Protect all bytes outside the changed flow collections and metadata tokens. */
export function renderFlowDocument(
  original: string,
  formatted: string,
  before: Document,
  edited: Document,
  after: Document,
  paths: string[][],
  recordEdit?: { at: number; end: number; value: string },
) {
  const eol = original.includes('\r\n') ? '\r\n' : '\n'
  const changes = new Map<number, { end: number; value: string }>()
  if (recordEdit) changes.set(recordEdit.at, recordEdit)
  const additions = new Map<number, Map<string, string>>()
  for (const path of paths) {
    for (let depth = 0; depth <= path.length; depth++) {
      const prefix = path.slice(0, depth)
      const old = yamlNodeAt(before, prefix),
        next = yamlNodeAt(edited, prefix),
        result = yamlNodeAt(after, prefix)
      if ((isMap(old) || isSeq(old)) && old.flow && old.range && next && result) {
        if (!changes.has(old.range[0]))
          changes.set(old.range[0], {
            end: old.range[1],
            value: renderFlow(original, formatted, old, next, result),
          })
        break
      }
      if (old && depth === path.length && old.range && result?.range) {
        changes.set(old.range[0], {
          end: old.range[1],
          value: formatted.slice(result.range[0], result.range[1]).replace(/\n/g, eol),
        })
        break
      }
      if (old) continue
      const parentPath = prefix.slice(0, -1)
      const parent = yamlNodeAt(before, parentPath),
        renderedParent = yamlNodeAt(after, parentPath)
      if (!isMap<Node, Node>(parent) || !parent.range || !isMap<Node, Node>(renderedParent)) throw unsafe()
      const key = prefix.at(-1)!
      const pair = renderedParent.items.find(
        (entry) => isScalar(entry.key) && String(entry.key.value) === key,
      )
      if (!pair) throw unsafe()
      const span = region(pair)
      const to = parent.range[1]
      const margin = original.slice(lineStart(original, parent.range[0]), parent.range[0])
      const generatedMargin = formatted.slice(lineStart(formatted, span.start), span.start)
      if (margin.trim() || generatedMargin.trim()) throw unsafe()
      const lines = formatted.slice(span.start, span.end).replace(/\n$/, '').split('\n')
      const entry = [
        margin + lines[0],
        ...lines.slice(1).map((line) => margin + line.slice(generatedMargin.length)),
      ].join(eol)
      const inserts = additions.get(to) ?? new Map()
      inserts.set(key, entry)
      additions.set(to, inserts)
      break
    }
  }
  const edits = [...changes].map(([at, change]) => ({ at, ...change }))
  for (const [at, lines] of additions) {
    const afterEol = original[at - 1] === '\n'
    edits.push({
      at,
      end: at,
      value: (afterEol ? '' : eol) + [...lines.values()].join(eol) + (afterEol ? eol : ''),
    })
  }
  let output = original
  for (const edit of edits.sort((a, b) => b.at - a.at))
    output = output.slice(0, edit.at) + edit.value + output.slice(edit.end)
  return output
}
