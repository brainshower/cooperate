// =============================================================================
// assemble — the pure assembler (Requirements REQ-007, INV-02).
//
// A function from a plain snapshot plus a resolved contribution to the
// envelope. No stores, no React, no DOM, no Electron, no IPC: the clock and the
// tunables are passed in. Same inputs give a deep-equal envelope every time.
// `assemble.structure.test.ts` reads this file and enforces the import ban.
// =============================================================================

import {
  CONTEXT_LEVEL_KINDS,
  type CaptureConfig,
  type CaptureSnapshot,
  type ContextDetail,
  type ContextEnvelope,
  type ContextLevel,
  type ContextLevelKind,
  type ContextRelations,
  type RelationRef,
  type ResolvedContribution,
} from '../../shared/contextCapture'

/** Leaf text fields the budget applies to (REQ-003 AC2/AC3). */
const LEAF_TEXT_FIELDS = ['text', 'description', 'body'] as const

const ADDRESSING_KEYS = ['level', 'position', 'range', 'rangeUnavailable', 'index', 'author', 'timestamp'] as const

// -----------------------------------------------------------------------------
// Plain-data normalisation (REQ-001 AC6)
// -----------------------------------------------------------------------------

/** Convert contributor data into plain JSON-safe data: `undefined` and
 *  functions are dropped, `Date` becomes its ISO string, `Set`/`Map` become
 *  arrays, cycles are cut. The result survives `JSON.parse(JSON.stringify())`
 *  deep-equal. */
export function toPlain(value: unknown, seen: WeakSet<object> = new WeakSet()): unknown {
  if (value === null) return null
  if (value === undefined) return undefined
  const type = typeof value
  if (type === 'string' || type === 'boolean') return value
  if (type === 'number') return Number.isFinite(value as number) ? value : null
  if (type === 'bigint') return String(value)
  if (type === 'function' || type === 'symbol') return undefined
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString()
  if (typeof value === 'object') {
    if (seen.has(value as object)) return undefined
    seen.add(value as object)
    if (Array.isArray(value)) {
      return value.map((entry) => { const plain = toPlain(entry, seen); return plain === undefined ? null : plain })
    }
    if (value instanceof Set) {
      return [...value].map((entry) => { const plain = toPlain(entry, seen); return plain === undefined ? null : plain })
    }
    if (value instanceof Map) {
      return [...value.entries()].map(([key, entry]) => [toPlain(key, seen) ?? null, toPlain(entry, seen) ?? null])
    }
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      const plain = toPlain(entry, seen)
      if (plain !== undefined) out[key] = plain
    }
    return out
  }
  return undefined
}

// -----------------------------------------------------------------------------
// Text budget (REQ-003)
// -----------------------------------------------------------------------------

/** Cut `text` to `budget` Unicode code points, never splitting a surrogate pair. */
export function truncateText(text: string, budget: number): { text: string; truncated: boolean } {
  const points = Array.from(text)
  if (points.length <= budget) return { text, truncated: false }
  return { text: points.slice(0, Math.max(0, budget)).join(''), truncated: true }
}

// -----------------------------------------------------------------------------
// Level normalisation
// -----------------------------------------------------------------------------

function isKind(kind: unknown): kind is ContextLevelKind {
  return typeof kind === 'string' && (CONTEXT_LEVEL_KINDS as readonly string[]).includes(kind)
}

function normaliseRelations(input: unknown): ContextRelations | undefined {
  if (!input || typeof input !== 'object') return undefined
  const record = input as Record<string, unknown>
  const out: ContextRelations = {}
  for (const key of ['related', 'blocks', 'waitsFor'] as const) {
    if (!(key in record)) continue
    const refs = Array.isArray(record[key]) ? record[key] as unknown[] : []
    out[key] = refs.map((ref): RelationRef => {
      const entry = (ref && typeof ref === 'object') ? ref as Record<string, unknown> : {}
      const id = typeof entry.id === 'string' ? entry.id : String(entry.id ?? '')
      const label = typeof entry.label === 'string' && entry.label ? entry.label : id
      const relation: RelationRef = { id, label }
      if ('note' in entry) relation.note = typeof entry.note === 'string' ? entry.note : null
      return relation
    })
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function baseLevel(raw: ContextLevel): ContextLevel {
  // Callers filter unknown kinds out first (GAP-012); this is the type guard.
  const kind = isKind(raw.kind) ? raw.kind : 'workspace'
  const id = typeof raw.id === 'string' ? raw.id : null
  const label = typeof raw.label === 'string' && raw.label.length > 0 ? raw.label : kind
  const level: ContextLevel = { kind, id, label }
  for (const key of ADDRESSING_KEYS) {
    const value = (raw as unknown as Record<string, unknown>)[key]
    if (value !== undefined) (level as unknown as Record<string, unknown>)[key] = value
  }
  return level
}

function normaliseLeaf(raw: ContextLevel, config: CaptureConfig): ContextLevel {
  const level = baseLevel(raw)
  const detailSource = raw.detail && typeof raw.detail === 'object' ? raw.detail : {}
  const detail: ContextDetail = { truncated: false }
  let truncated = false
  for (const [key, value] of Object.entries(detailSource)) {
    if (key === 'truncated') continue
    if ((LEAF_TEXT_FIELDS as readonly string[]).includes(key) && typeof value === 'string') {
      const cut = truncateText(value, config.leafTextBudget)
      detail[key] = cut.text
      if (cut.truncated) truncated = true
      continue
    }
    detail[key] = value
  }
  detail.truncated = truncated
  level.detail = detail
  const relations = normaliseRelations(raw.relations)
  if (relations) level.relations = relations
  return level
}

// -----------------------------------------------------------------------------
// The assembler
// -----------------------------------------------------------------------------

/**
 * Build the envelope for one capture.
 *
 * - `snapshot`: workspace id/name, window id, focused panel and location
 * - `contribution`: the levels below workspace (focus last) plus the settled
 *   enrichment, or the failure that replaced it
 * - `now`: the ISO timestamp of the key press, used verbatim as `capturedAt`
 * - `config`: the leaf text budget (and the enrichment bound, unused here)
 */
export function assemble(
  snapshot: CaptureSnapshot,
  contribution: ResolvedContribution,
  now: string,
  config: CaptureConfig,
): ContextEnvelope {
  // A level whose kind is not in §7.1 is dropped, never coerced to `workspace`
  // (REQ-001 AC4, GAP-012): the path stays well-formed and the contributor bug
  // shows as a missing level rather than a second workspace.
  const known = (level: ContextLevel): boolean => !!level && typeof level === 'object' && isKind(level.kind)
  let levels = (Array.isArray(contribution.levels) ? contribution.levels : []).filter(known)

  const enrichment = contribution.enrichment ?? null
  if (enrichment?.insertLevels && Array.isArray(enrichment.insertLevels.levels) && levels.length > 0) {
    const after = Math.max(0, Math.min(levels.length - 1, enrichment.insertLevels.afterIndex))
    levels = [...levels.slice(0, after + 1), ...enrichment.insertLevels.levels.filter(known), ...levels.slice(after + 1)]
  }

  const workspace: ContextLevel = {
    kind: 'workspace',
    // An unknown workspace (a failed read, GAP-011) is `null`, not ''.
    id: snapshot.workspaceId || null,
    label: snapshot.workspaceName || 'workspace',
  }

  const raw: ContextLevel[] = [workspace, ...levels]
  const leafIndex = raw.length - 1
  const leafRaw: ContextLevel = { ...raw[leafIndex] }
  const leafDetail: Record<string, unknown> = { ...(leafRaw.detail ?? {}) }
  if (enrichment?.detail) Object.assign(leafDetail, enrichment.detail)
  if (contribution.enrichmentFailure) {
    const field = contribution.enrichmentFailure.field
    if (field) {
      delete leafDetail[field]
      leafDetail[`${field}Unavailable`] = contribution.enrichmentFailure.reason
    }
  }
  leafRaw.detail = leafDetail as ContextDetail
  raw[leafIndex] = leafRaw

  const path = raw.map((level, index) => (index === leafIndex ? normaliseLeaf(level, config) : baseLevel(level)))

  const envelope: ContextEnvelope = {
    capturedAt: now,
    path,
    rendering: {
      windowId: snapshot.windowId,
      panel: snapshot.panel
        ? {
            id: snapshot.panel.id,
            type: snapshot.panel.type,
            ...(snapshot.panel.mode ? { mode: snapshot.panel.mode } : {}),
          }
        : null,
      location: snapshot.location ? { ...snapshot.location } : null,
    },
  }

  return toPlain(envelope) as ContextEnvelope
}
