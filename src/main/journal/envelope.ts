import messages from '../../shared/i18n/locales/en/journal.json'
import { KINDS, lineCapOf, SCHEMA_VERSION, TAGS, type JournalKind } from './kinds'
import type { JournalStamp } from './timeline'

export interface JournalReference {
  session?: string
  entry?: string
  entries?: string[]
  toolCall?: string
}

type JournalTag = typeof TAGS[number]

export interface JournalInput {
  kind: JournalKind
  flagSource?: 'agent'
  srcTs?: string
  ws?: string
  panel?: string
  actor?: string
  model?: string
  runtime?: string
  span?: string
  parent?: string
  tags?: readonly JournalTag[]
  ref?: JournalReference
  data?: Record<string, unknown>
}

export interface JournalEvent extends Omit<JournalInput, 'tags'>, JournalStamp {
  v: number
  level: 'debug' | 'info' | 'warn' | 'error'
  src: 'user' | 'agent' | 'harness' | 'panel' | 'app'
  msg: string
  tags?: JournalTag[]
  fp?: string
}

function shorten(value: string, max: number): string {
  if (value.length <= max) return value
  const marker = `… [+${value.length - max} chars]`
  // Account for the marker without reporting its characters as kept text.
  const cutAt = Math.max(0, max - marker.length - 2)
  return value.slice(0, cutAt) + `… [+${value.length - cutAt} chars]`
}

export function shortToolArguments(args: unknown): Record<string, unknown> {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return {}
  return Object.fromEntries(Object.entries(args).map(([key, value]) => {
    if (typeof value === 'string') return [key, shorten(value, 120)]
    if (value === null || typeof value === 'number' || typeof value === 'boolean') return [key, value]
    return [key, Array.isArray(value) ? '[array]' : '[object]']
  }))
}

function limitStrings(value: unknown, max: number): unknown {
  if (typeof value === 'string') return shorten(value, max)
  if (Array.isArray(value)) return value.map(item => limitStrings(item, max))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, member]) => [key, limitStrings(member, max)]))
  }
  return value
}

function flagTruncated(event: JournalEvent): void {
  if (!event.tags?.includes('truncated')) (event.tags ??= []).push('truncated')
}

const CUT_FLOOR = 40

// REQ-005 AC5: an over-long line is cut in `data` first, longest values
// first, each kept to at least 40 characters so codes, ids and short values
// survive (POC-4 `fitLine`). A flag's note is never cut. Whole fields are
// dropped only when cutting strings is not enough.
function cutLongestStrings(event: JournalEvent, data: Record<string, unknown>, size: () => number, cap: number) {
  const strings: Array<[Record<string, unknown> | unknown[], string | number, string]> = []
  const walk = (value: Record<string, unknown> | unknown[], depth: number) => {
    for (const [key, member] of Object.entries(value)) {
      if (depth === 0 && event.kind === 'user.flag' && key === 'note') continue
      const slot = Array.isArray(value) ? Number(key) : key
      if (typeof member === 'string') strings.push([value, slot, member])
      else if (member && typeof member === 'object' && depth < 32) walk(member as Record<string, unknown>, depth + 1)
    }
  }
  walk(data, 0)
  strings.sort((a, b) => b[2].length - a[2].length)
  for (const [holder, slot, original] of strings) {
    let keep = original.length
    while (size() > cap && keep > CUT_FLOOR) {
      keep = Math.max(CUT_FLOOR, keep - (size() - cap) - 24)
      ;(holder as Record<string | number, unknown>)[slot] = shorten(original, keep)
    }
    if (size() <= cap) return
  }
}

export function limitJournalEvent(event: JournalEvent): JournalEvent {
  const cap = lineCapOf(event.kind)
  const size = () => Buffer.byteLength(JSON.stringify(event)) + 1
  if (size() <= cap) return event
  flagTruncated(event)

  const data = event.data ?? {}
  cutLongestStrings(event, data, size, cap)
  if (size() <= cap) return event
  const fields: Record<string, string> = KINDS[event.kind].data
  const parts = Object.keys(data).filter(key => !(event.kind === 'user.flag' && key === 'note'))
    .sort((a, b) => JSON.stringify(data[b]).length - JSON.stringify(data[a]).length)
  for (const key of parts) {
    if (size() <= cap) break
    const value = data[key]
    if (key === 'error' && value && typeof value === 'object') {
      const { code, layer, reference, side } = value as Record<string, unknown>
      data[key] = { code, layer, reference, side }
    } else if (fields[key]?.endsWith('?')) {
      delete data[key]
    } else if (typeof value === 'string' && fields[key] === 'str') {
      const excess = size() - cap
      data[key] = shorten(value, Math.max(18, value.length - excess))
      if (size() > cap) data[key] = shorten(value, 18)
    } else if (Array.isArray(value)) {
      data[key] = []
    } else if (value && typeof value === 'object') {
      data[key] = {}
    }
  }
  if (size() > cap) event.msg = shorten(event.msg, 18)
  return event
}

export function makeJournalEvent(stamp: JournalStamp, input: JournalInput, redact: (input: unknown) => unknown): JournalEvent {
  const { kind, tags, data, ref, flagSource, ...context } = input
  const definition = KINDS[kind]
  const event = {
    ...context, ...stamp, v: SCHEMA_VERSION, kind,
    src: kind === 'user.flag' && flagSource ? flagSource : definition.src,
    level: kind === 'agent.process.exit' && data?.reason === 'connection-closed' ? 'warn' : definition.level,
    msg: redact(messages[kind]) as string
  } as JournalEvent
  if (tags?.length) event.tags = [...new Set(tags.filter(tag => TAGS.includes(tag)))]
  if (ref) event.ref = { ...ref, ...(ref.entries ? { entries: ref.entries.slice(-10) } : {}) }
  if (data) {
    const clean = redact(data) as Record<string, unknown>
    const fields: Record<string, string> = definition.data
    if (clean && typeof clean === 'object') {
      event.data = Object.fromEntries(Object.entries(clean).filter(([key]) => Object.hasOwn(fields, key)).map(([key, value]) => {
        if (key === 'args' && kind.startsWith('agent.tool.')) return [key, shortToolArguments(value)]
        if (key === 'note' && kind === 'user.flag') return [key, value]
        const max = key === 'message' ? 2048 : 500
        return [key, limitStrings(value, max)]
      }))
      if (JSON.stringify(clean) !== JSON.stringify(event.data)) flagTruncated(event)
    }
  }
  return limitJournalEvent(event)
}
