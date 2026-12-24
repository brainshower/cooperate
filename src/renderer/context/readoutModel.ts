// =============================================================================
// readoutModel — what the readout shows, derived from a capture record
// (REQ-026, Build Spec C-3…C-7). Pure so the readout tests can assert on the
// derivation, and so the floating and pinned lifetimes render one view.
// =============================================================================

import type { CaptureRecord, ContextEnvelope, ContextLevel } from '../../shared/contextCapture'
import { focusOf } from '../../shared/contextCapture'
import { t } from '../../shared/i18n'

export interface Crumb { kind: string; label: string; focus: boolean }

export interface KvRow { key: string; value: string; mono: boolean; truncated?: boolean; unavailable?: string }

export type ReadoutStatement =
  | { kind: 'none' }
  | { kind: 'no-panel' }
  | { kind: 'nothing-selected'; leafKind: string }
  | { kind: 'readout-focused' }

/** Container kinds whose leaf means "nothing selected in this <kind>" (C-7). */
const CONTAINER_KINDS = new Set(['board', 'map', 'canvas', 'terminal', 'session', 'search'])

export function crumbsFor(envelope: ContextEnvelope): Crumb[] {
  return envelope.path.map((level, index) => ({
    kind: level.kind === 'workspace' ? 'ws' : level.kind,
    label: level.label,
    focus: index === envelope.path.length - 1,
  }))
}

/** The leaf-text row's key and value, by surface field (C-3). */
export function leafTextRow(leaf: ContextLevel): KvRow | null {
  const detail = leaf.detail ?? { truncated: false }
  const unavailableKey = Object.keys(detail).find((key) => key.endsWith('Unavailable'))
  const fieldOf = (key: string): string => ({ description: t('context:readout.rows.description'), body: t('context:readout.rows.body'), text: t('context:readout.rows.selection'), url: t('context:readout.rows.url'), page: t('context:readout.rows.page') }[key] ?? key)
  if (unavailableKey) {
    const field = unavailableKey.slice(0, -'Unavailable'.length)
    return { key: fieldOf(field), value: '', mono: false, unavailable: String(detail[unavailableKey]) }
  }
  if (typeof detail.description === 'string') return { key: t('context:readout.rows.description'), value: detail.description, mono: false, truncated: detail.truncated }
  if (typeof detail.body === 'string') return { key: t('context:readout.rows.body'), value: detail.body, mono: false, truncated: detail.truncated }
  // Video Support REQ-029 AC5: the time, the transcript file and line, and the cue.
  if (leaf.kind === 'moment') {
    const transcript = detail.transcript as { path?: string; line?: number } | null | undefined
    const where = transcript?.path ? `${transcript.path.split(/[\\/]/).pop()}${typeof transcript.line === 'number' ? t('context:readout.rows.transcriptLine', { line: transcript.line }) : ''}` : t('context:readout.rows.noTranscript')
    const said = typeof detail.text === 'string' ? ` · “${detail.text}”` : ''
    return { key: t('context:readout.rows.moment'), value: `${String(detail.timeLabel ?? leaf.label)} · ${where}${said}`, mono: false, truncated: detail.truncated }
  }
  if (typeof detail.text === 'string') return { key: t('context:readout.rows.selection'), value: detail.text, mono: false, truncated: detail.truncated }
  if (leaf.kind === 'page' && 'url' in detail) return { key: t('context:readout.rows.url'), value: detail.url === null ? 'null' : String(detail.url), mono: true, truncated: detail.truncated }
  if (leaf.kind === 'page' && typeof detail.page === 'number') return { key: t('context:readout.rows.page'), value: String(detail.page), mono: true, truncated: detail.truncated }
  if (leaf.kind === 'search') return { key: t('context:readout.rows.query'), value: leaf.label, mono: false, truncated: detail.truncated }
  return null
}

export function relationsRow(leaf: ContextLevel): KvRow | null {
  const relations = leaf.relations
  if (!relations) return null
  const parts: string[] = []
  const list = (refs: Array<{ id: string; label: string }> | undefined): string => refs?.map((ref) => `${ref.label} (${ref.id})`).join(' · ') ?? ''
  if (relations.blocks && relations.blocks.length > 0) parts.push(t('context:readout.relations.blocks', { list: list(relations.blocks) }))
  if (relations.waitsFor && relations.waitsFor.length > 0) parts.push(t('context:readout.relations.waitsFor', { list: list(relations.waitsFor) }))
  if (relations.related && relations.related.length > 0) parts.push(t('context:readout.relations.related', { list: list(relations.related) }))
  if (parts.length === 0) return null
  return { key: t('context:readout.rows.relations'), value: parts.join(' · '), mono: true }
}

export function focusRow(leaf: ContextLevel): KvRow {
  return { key: t('context:readout.rows.focus'), value: leaf.id === null ? leaf.kind : `${leaf.kind} · ${leaf.id}`, mono: true }
}

export function statementFor(record: CaptureRecord): ReadoutStatement {
  if (record.readoutFocused) return { kind: 'readout-focused' }
  const { envelope } = record
  if (envelope.path.length === 1 && envelope.rendering.panel === null) return { kind: 'no-panel' }
  const leaf = focusOf(envelope)
  if (CONTAINER_KINDS.has(leaf.kind)) return { kind: 'nothing-selected', leafKind: leaf.kind }
  if (leaf.kind === 'file' && !leaf.position && typeof leaf.detail?.text !== 'string') return { kind: 'nothing-selected', leafKind: 'file' }
  return { kind: 'none' }
}

export function renderingRows(envelope: ContextEnvelope): KvRow[] {
  const { panel, location, windowId } = envelope.rendering
  const panelValue = panel ? `${panel.type} · ${panel.id}${panel.mode ? ` · ${panel.mode}` : ''}` : t('context:readout.rendering.noPanel')
  const locationValue = !location
    ? t('context:readout.rendering.noLocation')
    : location.type === 'canvas'
      ? t('context:readout.rendering.canvas', { label: location.canvasLabel, nodeId: location.canvasNodeId })
      : location.type === 'dock'
        ? t('context:readout.rendering.dock', { zone: location.zone, stackId: location.stackId })
        : t('context:readout.rendering.detached', { windowId: location.windowId })
  return [
    { key: t('context:readout.rows.panel'), value: panelValue, mono: true },
    { key: t('context:readout.rows.location'), value: locationValue, mono: true },
    { key: t('context:readout.rows.window'), value: String(windowId), mono: true },
  ]
}

/** The authoritative rendering (REQ-026 AC5, INV-13). */
export function envelopeJson(envelope: ContextEnvelope): string {
  return JSON.stringify(envelope, null, 2)
}

export type JsonTokenClass = 'key' | 'string' | 'literal' | 'plain'

/** Tokenise pretty JSON for syntax colouring. Concatenating every token's text
 *  reproduces the input exactly. */
export function tokenizeJson(json: string): Array<{ text: string; cls: JsonTokenClass }> {
  const tokens: Array<{ text: string; cls: JsonTokenClass }> = []
  const pattern = /("(?:\\.|[^"\\])*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\btrue\b|\bfalse\b|\bnull\b)/g
  let last = 0
  for (const match of json.matchAll(pattern)) {
    const index = match.index ?? 0
    if (index > last) tokens.push({ text: json.slice(last, index), cls: 'plain' })
    if (match[1] !== undefined) {
      tokens.push({ text: match[1], cls: match[2] !== undefined ? 'key' : 'string' })
      if (match[2] !== undefined) tokens.push({ text: match[2], cls: 'plain' })
    } else {
      tokens.push({ text: match[3], cls: 'literal' })
    }
    last = index + match[0].length
  }
  if (last < json.length) tokens.push({ text: json.slice(last), cls: 'plain' })
  return tokens
}

/** `captured HH:MM:SS.mmm`, local time (C-2). */
export function capturedStamp(capturedAt: string): string {
  const date = new Date(capturedAt)
  if (Number.isNaN(date.getTime())) return t('context:readout.stamp', { time: capturedAt })
  const pad = (value: number, width = 2): string => String(value).padStart(width, '0')
  return t('context:readout.stamp', { time: `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}` })
}

/** The assembly time as the footer prints it. */
export function assemblyMsText(record: CaptureRecord): string {
  return Number.isInteger(record.assemblyMs) ? String(record.assemblyMs) : record.assemblyMs.toFixed(1)
}

export function footerText(record: CaptureRecord): string {
  return t('context:readout.footer.summary', { seq: record.seq, ms: assemblyMsText(record) })
}
