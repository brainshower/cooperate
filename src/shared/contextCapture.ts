// =============================================================================
// Context capture — the shared contract (Context Service Requirements §7).
//
// The envelope, level and contribution types that contributors, the assembler,
// main, the readout, `cate context` and the Pi chat all agree on, plus the
// token / display-label / framing-line builders of Requirements §7.4.
//
// Pure: importable by main, renderer and cateAgent. Nothing here touches the
// DOM, Electron, stores or IPC (INV-02 depends on this module staying that way).
// =============================================================================

import { BRAND } from './brand'
import type { DockZonePosition, PanelType } from './types'

// -----------------------------------------------------------------------------
// Envelope (§7.1)
// -----------------------------------------------------------------------------

export const CONTEXT_LEVEL_KINDS = [
  'workspace',
  'board', 'column', 'card', 'comment',
  'map', 'node',
  'file', 'heading', 'symbol', 'cursor', 'selection',
  'page',
  'terminal', 'session', 'message', 'extension', 'search',
  'canvas', 'artifact', 'item',
  // Video Support REQ-029: a moment in a video or audio file, under its file.
  'moment',
] as const

export type ContextLevelKind = (typeof CONTEXT_LEVEL_KINDS)[number]

export interface RelationRef { id: string; label: string; note?: string | null }

export interface ContextRange { startLine: number; startColumn: number; endLine: number; endColumn: number }

export interface ContextRelations {
  related?: RelationRef[]
  blocks?: RelationRef[]
  waitsFor?: RelationRef[]
}

export interface ContextDetail {
  truncated: boolean
  text?: string
  [field: string]: unknown
}

export interface ContextLevel {
  kind: ContextLevelKind
  id: string | null
  label: string
  // addressing fields (ancestors and leaves)
  level?: 1 | 2 | 3 | 4 | 5 | 6
  position?: { line: number; column: number }
  range?: ContextRange | null
  rangeUnavailable?: string
  index?: number
  author?: string
  timestamp?: string
  // leaf only
  detail?: ContextDetail
  relations?: ContextRelations
}

export type ContextLocation =
  | { type: 'canvas'; canvasId: string; canvasLabel: string; canvasNodeId: string }
  | { type: 'dock'; zone: DockZonePosition; stackId: string }
  | { type: 'detached'; windowId: number }

export interface ContextRenderingPanel { id: string; type: PanelType; mode?: 'source' | 'preview' }

export interface ContextRendering {
  windowId: number
  panel: ContextRenderingPanel | null
  location: ContextLocation | null
}

export interface ContextEnvelope {
  capturedAt: string
  path: ContextLevel[]
  rendering: ContextRendering
}

// -----------------------------------------------------------------------------
// Contributor → assembler contract (§7.2)
// -----------------------------------------------------------------------------

/** Plain snapshot of where the capture was read, taken in the key handler. */
export interface CaptureSnapshot {
  workspaceId: string
  workspaceName: string
  windowId: number
  panel: ContextRenderingPanel | null
  location: ContextLocation | null
}

/** What an enrichment promise resolves to: extra leaf detail fields and/or
 *  structural levels to insert after a given level index (0 = the first level
 *  below workspace). */
export interface ContextEnrichment {
  detail?: Record<string, unknown>
  insertLevels?: { afterIndex: number; levels: ContextLevel[] }
}

export interface ContextContribution {
  /** Resource levels below workspace, focus last, read synchronously. */
  levels: ContextLevel[]
  /** Optional; merged into the leaf/levels if it settles within the bound. */
  enrich?: Promise<ContextEnrichment>
  /** The leaf detail field the enrichment supplies (e.g. `description`). On
   *  timeout or rejection the leaf carries `<field>Unavailable: <reason>`. */
  enrichField?: string
  /** A caught failure while deepening — reported in the readout footer only. */
  error?: string
  /** Canvas only: describe this panel instead (REQ-017 AC2). */
  redirectTo?: string
  /** Editor only: which rendering the panel is in (`rendering.panel.mode`). */
  mode?: 'source' | 'preview'
}

/** The contribution after the pipeline has awaited enrichment. */
export interface ResolvedContribution {
  levels: ContextLevel[]
  enrichment?: ContextEnrichment | null
  enrichmentFailure?: { field?: string; reason: string } | null
}

export interface CaptureConfig {
  /** Leaf text budget in Unicode code points (REQ-003). */
  leafTextBudget: number
  /** Enrichment bound in milliseconds (REQ-008). */
  enrichmentTimeoutMs: number
}

export const DEFAULT_CAPTURE_CONFIG: CaptureConfig = { leafTextBudget: 1000, enrichmentTimeoutMs: 500 }

/** One capture plus the metadata the readout and harness show (Requirements §10). */
export interface CaptureRecord {
  envelope: ContextEnvelope
  /** Per-window sequence number of the capture. */
  seq: number
  /** Which action produced it. */
  source: 'readout' | 'copy' | 'live' | 'voice' | 'flag'
  /** Assembly time in milliseconds (key press → envelope). */
  assemblyMs: number
  /** Electron window id the capture was read in. */
  windowId: number
  /** The pinned readout was the focused panel (REQ-021): broadcast, never held. */
  readoutFocused: boolean
  /** A contributor failed internally (REQ-005 AC4); footer diagnostic only. */
  contributorError?: string
}

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

export function focusOf(envelope: ContextEnvelope): ContextLevel {
  return envelope.path[envelope.path.length - 1]
}

/** Nearest ancestor of the focus that carries an id, else the focus's parent. */
function parentLabel(envelope: ContextEnvelope): string | null {
  const path = envelope.path
  for (let index = path.length - 2; index >= 1; index -= 1) {
    if (path[index].id !== null) return path[index].label
  }
  return path.length >= 2 ? path[path.length - 2].label : null
}

/** The display label of §7.4 — the focus label, except where the focus label
 *  is only a position and names no resource. Derived only from the envelope. */
export function displayLabelFor(envelope: ContextEnvelope): string {
  const focus = focusOf(envelope)
  const parent = parentLabel(envelope)
  switch (focus.kind) {
    case 'selection': {
      if (focus.range) {
        const { startLine, endLine } = focus.range
        const lines = startLine === endLine ? `L${startLine}` : `L${startLine}–${endLine}`
        return parent ? `${parent} ${lines}` : focus.label
      }
      return parent ? `${parent} selection` : focus.label
    }
    case 'cursor':
      return parent && focus.position ? `${parent} L${focus.position.line}` : focus.label
    case 'page': {
      const page = focus.detail?.page
      if (typeof page === 'number' && parent) return `${parent} p. ${page}`
      return focus.label
    }
    case 'message':
      return parent ? `${parent} · ${focus.label}` : focus.label
    // Video Support REQ-029 AC5: `<file> at <time>`.
    case 'moment':
      return parent ? `${parent} at ${focus.label}` : focus.label
    case 'comment':
      return parent ? `${parent} · comment by ${focus.author ?? 'unknown'}` : focus.label
    default:
      return focus.label
  }
}

/** The kind word a chip or pill shows: a moment reads as its media
 *  (`video` / `audio`, shown uppercase), never `moment` (REQ-029 AC5). */
export function contextKindText(kind: string, envelope?: ContextEnvelope | null): string {
  if (kind !== 'moment') return kind
  const media = envelope ? focusOf(envelope).detail?.media : undefined
  return media === 'audio' ? 'audio' : 'video'
}

/** The characters a token cannot carry: `"` (the label delimiter), `]` (the
 *  token delimiter) and any line break (`\r\n`, `\n` or a lone `\r`). */
function tokenSafe(text: string): string {
  return text.replace(/"/g, "'").replace(/\]/g, ')').replace(/\r\n|\r|\n/g, ' ')
}

/** Token label sanitisation: first 60 characters (code points, so a surrogate
 *  pair is never split), `"`→`'`, `]`→`)`, newline→space. */
export function tokenLabel(label: string): string {
  return Array.from(tokenSafe(label)).slice(0, 60).join('')
}

/** The focus id as it appears in a token and a block `ref`: sanitised the same
 *  way as the label, so an id holding `]`, `"` or a newline (a file path can)
 *  cannot break `CONTEXT_TOKEN_PATTERN` or the block header. Identity for
 *  every ordinary id. */
export function tokenId(id: string): string {
  return tokenSafe(id)
}

/** `<kind>:<id>` (sanitised) or `<kind>:null` — the reference a token and a
 *  context block share (§7.4). */
export function contextRef(envelope: ContextEnvelope): string {
  const focus = focusOf(envelope)
  return `${focus.kind}:${focus.id === null ? 'null' : tokenId(focus.id)}`
}

/** `@context[<kind>:<id> "<label>"]` or `@context[<kind> "<label>"]` (§7.4). */
export function buildContextToken(envelope: ContextEnvelope): string {
  const focus = focusOf(envelope)
  const ref = focus.id === null ? focus.kind : `${focus.kind}:${tokenId(focus.id)}`
  return `@context[${ref} "${tokenLabel(displayLabelFor(envelope))}"]`
}

export const CONTEXT_TOKEN_PATTERN = /@context\[[^\]\n]*\]/g

export interface ParsedContextToken {
  kind: ContextLevelKind
  /** null for the `@context[<kind> "<label>"]` form. */
  id: string | null
  label: string
  /** `<kind>:<id>` or `<kind>:null`, comparable to a block's `ref`. */
  ref: string
}

/** Parse one token (a `CONTEXT_TOKEN_PATTERN` match). Null when it is not a
 *  well-formed token — an unknown kind, no quoted label, or stray text. */
export function parseContextToken(token: string): ParsedContextToken | null {
  if (!token.startsWith('@context[') || !token.endsWith('"]')) return null
  const inside = token.slice('@context['.length, -1)
  const separator = inside.indexOf(' "')
  if (separator <= 0) return null
  const ref = inside.slice(0, separator)
  const label = inside.slice(separator + 2, -1)
  if (label.includes('"')) return null
  const colon = ref.indexOf(':')
  const kind = colon === -1 ? ref : ref.slice(0, colon)
  if (!(CONTEXT_LEVEL_KINDS as readonly string[]).includes(kind)) return null
  const id = colon === -1 ? null : ref.slice(colon + 1)
  if (id === '') return null
  return { kind: kind as ContextLevelKind, id, label, ref: `${kind}:${id ?? 'null'}` }
}

/** Every token in `text`, in order, with its offset. */
export function contextTokensIn(text: string): Array<{ token: string; index: number; parsed: ParsedContextToken | null }> {
  const out: Array<{ token: string; index: number; parsed: ParsedContextToken | null }> = []
  for (const match of text.matchAll(CONTEXT_TOKEN_PATTERN)) {
    out.push({ token: match[0], index: match.index ?? 0, parsed: parseContextToken(match[0]) })
  }
  return out
}

// -----------------------------------------------------------------------------
// HTML flavor (REQ-033 AC3–4): `<span data-cate-context="<base64>">token</span>`
// where the attribute is standard base64 of the UTF-8 bytes of the JSON.
// `btoa`/`atob` alone would mangle non-ASCII text, so the bytes go through
// TextEncoder/TextDecoder on both sides (POC finding).
// -----------------------------------------------------------------------------

export const CONTEXT_HTML_ATTRIBUTE = 'data-cate-context'

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk))
  }
  return btoa(binary)
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

/** Standard base64 of the UTF-8 encoding of `JSON.stringify(envelope)`. */
export function encodeContextPayload(envelope: ContextEnvelope): string {
  return bytesToBase64(new TextEncoder().encode(JSON.stringify(envelope)))
}

/** The inverse of `encodeContextPayload`; null for anything that is not a
 *  base64 UTF-8 envelope (REQ-035 AC6: a decode failure leaves the token
 *  unattached). */
export function decodeContextPayload(base64: string): ContextEnvelope | null {
  try {
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(base64ToBytes(base64)))
    return isContextEnvelope(parsed) ? parsed : null
  } catch {
    return null
  }
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** The single-element HTML flavor written beside the plain-text token. */
export function buildContextHtml(envelope: ContextEnvelope): string {
  return `<span ${CONTEXT_HTML_ATTRIBUTE}="${encodeContextPayload(envelope)}">${escapeHtml(buildContextToken(envelope))}</span>`
}

// -----------------------------------------------------------------------------
// Context block (REQ-036–038, §7.4): appended after the typed text in the
// prompted message, one per attached capture, and recognised only when
// trailing and envelope-parsing.
// -----------------------------------------------------------------------------

const BLOCK_OPEN = 'cate-context'
const BLOCK_CLOSE = `</${BLOCK_OPEN}>`
const BLOCK_HEADER = /^<cate-context ref="([^"]*)" capturedAt="([^"]*)">$/

export interface ContextBlock {
  ref: string
  capturedAt: string
  envelope: ContextEnvelope
}

/** `notes` (Smart Agent Replies: how to open the item, access) sit between the
 *  framing line and the envelope, which stays the block's last line. */
export function buildContextBlock(envelope: ContextEnvelope, notes: readonly string[] = []): string {
  return [
    `<${BLOCK_OPEN} ref="${contextRef(envelope)}" capturedAt="${escapeHtml(envelope.capturedAt)}">`,
    framingLine('pasted', envelope.capturedAt),
    ...notes.map((note) => note.replace(/\r?\n/g, ' ')),
    JSON.stringify(envelope),
    BLOCK_CLOSE,
  ].join('\n')
}

/** The prompted text: the typed text (tokens included), then one block per
 *  attached capture in the given order, separated by blank lines. */
export function encodePromptedText(typed: string, envelopes: readonly ContextEnvelope[], notesFor?: (envelope: ContextEnvelope) => string[]): string {
  if (envelopes.length === 0) return typed
  return [typed, ...envelopes.map((envelope) => buildContextBlock(envelope, notesFor?.(envelope) ?? []))].join('\n\n')
}

/**
 * Split a prompted message into its typed text and its trailing blocks. A
 * block counts only when it runs to the end of the message (with any blocks
 * after it), starts on its own line after a blank line (or the start of the
 * text), and its last line before `</cate-context>` parses as an envelope.
 * Anything else stays in `typed` exactly as written (REQ-037 AC6).
 */
export function parsePromptedText(text: string): { typed: string; blocks: ContextBlock[] } {
  if (!text.includes(BLOCK_CLOSE)) return { typed: text, blocks: [] }
  const lines = text.replace(/\s+$/, '').split('\n')
  const blocks: ContextBlock[] = []
  let end = lines.length
  while (end > 0 && lines[end - 1] === BLOCK_CLOSE) {
    let open = end - 2
    while (open >= 0 && !lines[open].startsWith(`<${BLOCK_OPEN} `)) open -= 1
    if (open < 0) break
    const header = BLOCK_HEADER.exec(lines[open])
    if (!header || end - open < 4) break
    if (open > 0 && lines[open - 1].trim() !== '') break
    let envelope: unknown
    try { envelope = JSON.parse(lines[end - 2]) } catch { break }
    if (!isContextEnvelope(envelope)) break
    blocks.unshift({ ref: header[1], capturedAt: header[2], envelope })
    end = open
    while (end > 0 && lines[end - 1].trim() === '') end -= 1
  }
  if (blocks.length === 0) return { typed: text, blocks: [] }
  return { typed: lines.slice(0, end).join('\n'), blocks }
}

/** The typed text of a prompted message, blocks removed. */
export function stripContextBlocks(text: string): string {
  return parsePromptedText(text).typed
}

/** The block a token refers to: same `ref`; for a null-id focus also the same
 *  label as the display label recomputed from the block's envelope (§7.4). */
export function blockForToken(token: ParsedContextToken, blocks: readonly ContextBlock[]): ContextBlock | null {
  for (const block of blocks) {
    if (block.ref !== token.ref) continue
    if (token.id !== null) return block
    if (tokenLabel(displayLabelFor(block.envelope)) === token.label) return block
  }
  return null
}

export type FramingForm = 'last' | 'pasted' | 'live'

/** The framing line that heads every payload handed to an agent (§7.4). */
export function framingLine(form: FramingForm, capturedAt: string): string {
  if (form === 'live') {
    return `Context: what the user had selected in ${BRAND.name} when this command ran (captured ${capturedAt}). Format: ${BRAND.name} context capture. For the latest hotkey capture run \`${BRAND.pinned.cliCommand} context\`.`
  }
  return `Context: what the user had selected in ${BRAND.name} when they pressed the capture key (captured ${capturedAt}). Format: ${BRAND.name} context capture. For the latest capture run \`${BRAND.pinned.cliCommand} context\`; for what is selected right now run \`${BRAND.pinned.cliCommand} context --live\`.`
}

/** Structural check used by consumers that must not trust their input. */
export function isContextEnvelope(value: unknown): value is ContextEnvelope {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Record<string, unknown>
  if (typeof candidate.capturedAt !== 'string') return false
  if (!Array.isArray(candidate.path) || candidate.path.length === 0) return false
  if (!candidate.rendering || typeof candidate.rendering !== 'object') return false
  const first = candidate.path[0] as Record<string, unknown>
  if (!first || first.kind !== 'workspace') return false
  return candidate.path.every((level) => {
    if (!level || typeof level !== 'object') return false
    const record = level as Record<string, unknown>
    return typeof record.kind === 'string'
      && (CONTEXT_LEVEL_KINDS as readonly string[]).includes(record.kind)
      && (record.id === null || typeof record.id === 'string')
      && typeof record.label === 'string' && record.label.length > 0
  })
}
