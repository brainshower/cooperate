// Front matter at the top of a Markdown preview, shown as a readable list of
// keys and values instead of raw YAML. Long text flows as a paragraph, lists of
// words become chips, links open like body links (the preview's own click
// handler picks up every <a>), dates read as dates, and empty values show as a
// dash. YAML that can't be read is shown exactly as written.

import { Fragment, type ReactNode } from 'react'
import { isAlias, isMap, isPair, isScalar, isSeq, parseDocument, type Document, type Node, type Pair } from 'yaml'
import { useT } from '../i18n'

/** Nested groups past this depth collapse to one line of `key: value` text. */
const FULL_DEPTH = 1
const MAX_DEPTH = 8

const URL_RE = /^https?:\/\/\S+$/i
const DOC_LINK_RE = /^[^\n]{1,400}\.(md|markdown|mdx)(#[^\s]*)?$/i
const PATH_RE = /^(\/|~\/|\.\.?\/|[A-Za-z]:[\\/])\S*$/
const ID_RE = /^(?=.*\d)(?=.*[_#])[A-Za-z0-9_#.:-]+$/
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const DATETIME_RE = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/

export type FrontMatterValue =
  | { kind: 'empty'; comment?: string }
  | { kind: 'text'; text: string; style: 'plain' | 'mono' | 'multiline'; comment?: string }
  | { kind: 'link'; text: string; href: string; comment?: string }
  | { kind: 'date'; text: string; raw: string; comment?: string }
  | { kind: 'chips'; items: string[] }
  | { kind: 'group'; entries: FrontMatterEntry[] }
  | { kind: 'items'; items: FrontMatterEntry[][] }
  | { kind: 'inline'; text: string }

export interface FrontMatterEntry { key: string; value: FrontMatterValue }

/** Parses front matter into display entries, or null when it should be shown raw. */
export function frontMatterEntries(yaml: string): FrontMatterEntry[] | null {
  let doc: Document
  try {
    doc = parseDocument(yaml, { uniqueKeys: false, prettyErrors: false })
  } catch {
    return null
  }
  if (doc.errors.length > 0 || !isMap(doc.contents)) return null
  return mapEntries(doc.contents.items, doc, 0)
}

function mapEntries(items: unknown[], doc: Document, depth: number): FrontMatterEntry[] {
  return items.filter(isPair).map(pair => ({ key: keyText(pair), value: describe(pair.value as Node | null, doc, depth) }))
}

function keyText(pair: Pair): string {
  const key = pair.key
  if (isScalar(key)) return String(key.value)
  return key == null ? '' : String(key)
}

function describe(node: Node | null, doc: Document, depth: number): FrontMatterValue {
  if (depth > MAX_DEPTH) return { kind: 'inline', text: '…' }
  if (isAlias(node)) return describe((node.resolve(doc) ?? null) as Node | null, doc, depth)
  if (node == null) return { kind: 'empty' }
  if (isScalar(node)) return describeScalar(node.value, node.comment?.trim() || undefined)
  if (isSeq(node)) {
    if (node.items.length === 0) return { kind: 'empty' }
    const allScalars = node.items.every(item => isScalar(item) && isShortWord(item.value))
    if (allScalars) return { kind: 'chips', items: node.items.map(item => String((item as { value: unknown }).value)) }
    if (depth >= FULL_DEPTH) return { kind: 'inline', text: inlineText(node, doc, depth) }
    return {
      kind: 'items',
      items: node.items.map(item => {
        const resolved = isAlias(item) ? item.resolve(doc) : item
        return isMap(resolved)
          ? mapEntries(resolved.items, doc, depth + 1)
          : [{ key: '', value: describe(resolved as Node | null, doc, depth + 1) }]
      }),
    }
  }
  if (isMap(node)) {
    if (node.items.length === 0) return { kind: 'empty' }
    if (depth >= FULL_DEPTH) return { kind: 'inline', text: inlineText(node, doc, depth) }
    return { kind: 'group', entries: mapEntries(node.items, doc, depth + 1) }
  }
  return { kind: 'text', text: String(node), style: 'plain' }
}

function isShortWord(value: unknown): boolean {
  if (value == null) return false
  const text = String(value)
  return text.length > 0 && text.length <= 60 && !text.includes('\n')
}

function describeScalar(value: unknown, comment?: string): FrontMatterValue {
  if (value == null) return { kind: 'empty', comment }
  if (typeof value !== 'string') return { kind: 'text', text: String(value), style: 'plain', comment }
  const text = value.replace(/\r/g, '')
  if (text.trim() === '') return { kind: 'empty', comment }
  if (text.includes('\n')) return { kind: 'text', text: text.replace(/\n+$/, ''), style: 'multiline', comment }
  const trimmed = text.trim()
  if (URL_RE.test(trimmed)) return { kind: 'link', text: trimmed, href: trimmed, comment }
  if (DOC_LINK_RE.test(trimmed) && !trimmed.includes(': ')) {
    return { kind: 'link', text: trimmed.replace(/^\.\//, ''), href: trimmed, comment }
  }
  const date = formatDate(trimmed)
  if (date) return { kind: 'date', text: date, raw: trimmed, comment }
  if (PATH_RE.test(trimmed) || ID_RE.test(trimmed)) return { kind: 'text', text: trimmed, style: 'mono', comment }
  return { kind: 'text', text, style: 'plain', comment }
}

export function formatDate(text: string): string | null {
  const day = DATE_RE.exec(text)
  if (day) {
    const date = new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]))
    if (date.getMonth() !== Number(day[2]) - 1) return null
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(date)
  }
  if (DATETIME_RE.test(text)) {
    const date = new Date(text.replace(' ', 'T'))
    if (Number.isNaN(date.getTime())) return null
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date)
  }
  return null
}

function inlineText(node: unknown, doc: Document, depth: number): string {
  if (depth > MAX_DEPTH) return '…'
  const resolved = isAlias(node) ? node.resolve(doc) : node
  if (resolved == null) return '—'
  if (isScalar(resolved)) return resolved.value == null || resolved.value === '' ? '—' : String(resolved.value)
  if (isSeq(resolved)) return resolved.items.length === 0 ? '—' : resolved.items.map(item => inlineText(item, doc, depth + 1)).join(', ')
  if (isMap(resolved)) {
    if (resolved.items.length === 0) return '—'
    const parts = resolved.items.filter(isPair).map(pair => {
      const value = pair.value
      const nested = isMap(value) || (isSeq(value) && value.items.some(item => !isScalar(item)))
      const text = inlineText(value, doc, depth + 1)
      return `${keyText(pair)}: ${nested ? `{ ${text} }` : text}`
    })
    return parts.join(' · ')
  }
  return String(resolved)
}

function Comment({ text }: { text?: string }) {
  return text ? <span className="ml-2.5 italic text-secondary">{text}</span> : null
}

function Value({ value }: { value: FrontMatterValue }): ReactNode {
  const t = useT()
  switch (value.kind) {
    case 'empty':
      return <><span className="text-secondary" aria-label={t('panels:editor.preview.frontMatterEmpty')}>—</span><Comment text={value.comment} /></>
    case 'text':
      return (
        <>
          <span className={value.style === 'mono' ? 'font-mono text-[0.93em]' : value.style === 'multiline' ? 'whitespace-pre-line' : undefined}>{value.text}</span>
          <Comment text={value.comment} />
        </>
      )
    case 'link':
      return <><a href={value.href} className="text-agent underline decoration-agent/30 hover:decoration-agent">{value.text}</a><Comment text={value.comment} /></>
    case 'date':
      return <><span title={value.raw}>{value.text}</span><Comment text={value.comment} /></>
    case 'inline':
      return <span className="text-secondary">{value.text}</span>
    case 'chips':
      return (
        <span className="flex flex-wrap gap-1.5">
          {value.items.map((item, index) => (
            <span key={index} className="rounded-full border border-subtle bg-surface-0 px-2 text-[0.93em] leading-[1.6]">{item}</span>
          ))}
        </span>
      )
    case 'group':
      return <EntryGrid entries={value.entries} nested />
    case 'items':
      return (
        <div className="flex flex-col gap-2">
          {value.items.map((entries, index) => (
            <div key={index} data-front-matter-item className="rounded-md border border-subtle bg-surface-0 px-3 py-2">
              {entries.length === 1 && entries[0].key === '' ? <Value value={entries[0].value} /> : <EntryGrid entries={entries} nested />}
            </div>
          ))}
        </div>
      )
  }
}

function EntryGrid({ entries, nested = false }: { entries: FrontMatterEntry[]; nested?: boolean }) {
  return (
    <dl className={`m-0 grid grid-cols-[fit-content(12rem)_minmax(0,1fr)] ${nested ? 'gap-x-5 gap-y-2' : 'gap-x-6 gap-y-3'}`}>
      {entries.map((entry, index) => (
        <Fragment key={`${entry.key}-${index}`}>
          <dt className="min-w-0 truncate pt-px font-mono text-[0.9em] text-secondary" title={entry.key}>{entry.key}</dt>
          <dd className="m-0 min-w-0 text-primary [overflow-wrap:anywhere]">
            <Value value={entry.value} />
          </dd>
        </Fragment>
      ))}
    </dl>
  )
}

export function MarkdownFrontMatter({ yaml }: { yaml: string }) {
  const t = useT()
  if (yaml.trim() === '') return null
  const entries = frontMatterEntries(yaml)
  return (
    <details data-front-matter className="rounded-md border border-subtle bg-surface-3 text-secondary text-[0.92308em]">
      <summary className="cursor-pointer px-3 py-2 font-medium select-none">{t('panels:editor.preview.frontMatter')}</summary>
      {entries && entries.length > 0 ? (
        <div className="border-t border-subtle px-4 py-3.5 leading-relaxed select-text">
          <EntryGrid entries={entries} />
        </div>
      ) : (
        <pre className="m-0 border-t border-subtle px-4 py-3.5 font-mono leading-relaxed text-primary whitespace-pre overflow-x-auto select-text">{yaml}</pre>
      )}
    </details>
  )
}
