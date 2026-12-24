// =============================================================================
// lastCapture — the one capture record main holds, app-wide (REQ-009).
//
// Every renderer sends each hotkey capture record here as soon as it is
// assembled. Main keeps exactly one in memory, overwritten by each new hotkey
// capture, never written anywhere (INV-01), and lost on quit. Every record is
// broadcast to every open window so a pinned readout anywhere shows it.
//
// Not held: a capture taken while the pinned readout was focused (REQ-009
// AC6) and a `--live` read (REQ-009 AC7).
// =============================================================================

import type { CaptureRecord } from '../../shared/contextCapture'
import { CONTEXT_CAPTURE_BROADCAST } from '../../shared/ipc-channels'
import { broadcastToAll } from '../windowRegistry'

let held: CaptureRecord | null = null

/** The held last hotkey capture, or null when nothing was captured since launch. */
export function getLastCapture(): CaptureRecord | null {
  return held
}

/** Forget the held capture (tests only; quitting does this by exiting). */
export function clearLastCapture(): void {
  held = null
}

function isCaptureRecord(value: unknown): value is CaptureRecord {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return typeof record.seq === 'number'
    && typeof record.source === 'string'
    && !!record.envelope && typeof record.envelope === 'object'
}

/**
 * Receive one capture record from a renderer: hold it (unless excluded) and
 * broadcast it to every window. Returns whether it became the held capture.
 */
export function receiveCapture(value: unknown): boolean {
  if (!isCaptureRecord(value)) return false
  const record = value
  const hold = record.source !== 'live' && !record.readoutFocused
  if (hold) held = record
  broadcastToAll(CONTEXT_CAPTURE_BROADCAST, record)
  return hold
}
