// The repeated-write skip (Voice Interface REQ-029), as pure logic. The voice
// agent's previous guarded call is remembered as (tool, hash of its canonical
// arguments). An identical next guarded call is skipped once and the record is
// cleared, so asking again runs it.
import { createHash } from 'node:crypto'

export interface GuardRecord { toolName: string; argsHash: string }

/** Arguments with every object's keys sorted, so key order never matters. */
export function canonicalArgs(value: unknown): string {
  return JSON.stringify(sorted(value)) ?? 'null'
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted)
  if (!value || typeof value !== 'object') return value
  const out: Record<string, unknown> = {}
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    const entry = (value as Record<string, unknown>)[key]
    if (entry !== undefined) out[key] = sorted(entry)
  }
  return out
}

export function argsHash(args: unknown): string {
  return createHash('sha256').update(canonicalArgs(args)).digest('hex')
}

export interface GuardDecision {
  /** Block this call as a repeat. */
  skip: boolean
  /** The record to keep after this call. */
  record: GuardRecord | null
}

export function decideGuard(record: GuardRecord | null, toolName: string, args: unknown, guarded: boolean): GuardDecision {
  if (!guarded) return { skip: false, record }
  const next: GuardRecord = { toolName, argsHash: argsHash(args) }
  if (record && record.toolName === next.toolName && record.argsHash === next.argsHash) return { skip: true, record: null }
  return { skip: false, record: next }
}

export function parseGuardRecord(raw: string | undefined): GuardRecord | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw) as Partial<GuardRecord> | null
    return value && typeof value.toolName === 'string' && typeof value.argsHash === 'string'
      ? { toolName: value.toolName, argsHash: value.argsHash } : null
  } catch { return null }
}
