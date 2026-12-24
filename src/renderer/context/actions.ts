import { flagThisMoment } from './flag/flagAction'
// =============================================================================
// Context actions — what the two bindings do (REQ-024, REQ-032).
//
// The synchronous read inside `capture()` runs before its first `await`, so
// calling these from the key handler keeps INV-11: nothing renders and no
// focus moves until the selection has been read.
// =============================================================================

import type { ContextAction } from '../../shared/shortcutPlatform'
import { showTransientNotice } from '../ui/transientNoticeStore'
import { capture } from './capture'
import { ensureCaptureBroadcastSubscribed, hasPinnedReadout, useCaptureStore } from './captureStore'
import { copiedNotice, copyFailedNotice, readoutFocusedNotice } from './copyNotice'
import { liveReads } from './liveReads'

/** The readout action: capture first, then open (or update in place) the
 *  floating readout in this window. Never moves focus.
 *
 *  With a pinned readout on screen in this window the capture still runs — the
 *  pinned panel updates from it through the store — but no floating readout is
 *  raised over it (Matt, 2026-09-22). A floating readout that is already open
 *  keeps updating either way, so the key never leaves a stale one on screen. */
export async function showContextReadout(): Promise<void> {
  ensureCaptureBroadcastSubscribed()
  const alreadyOpen = useCaptureStore.getState().floating !== null
  const record = await capture('readout', liveReads())
  if (!alreadyOpen && hasPinnedReadout()) return
  useCaptureStore.getState().openFloating(record)
}

/** The copy action (REQ-032): capture exactly as the readout would — through
 *  the same pipeline, so the record becomes the held last capture and reaches
 *  every pinned readout — then have main write the clipboard (REQ-033) and
 *  confirm in this window (REQ-034). The floating readout is never touched.
 *  With the pinned readout focused, nothing is written (AC4). */
export async function copyContextReference(): Promise<void> {
  ensureCaptureBroadcastSubscribed()
  const record = await capture('copy', liveReads())
  if (record.readoutFocused) {
    showTransientNotice(readoutFocusedNotice())
    return
  }
  let ok = false
  try {
    ok = (await window.electronAPI.contextCopy(record.envelope)).ok
  } catch {
    ok = false
  }
  showTransientNotice(ok ? copiedNotice(record.envelope) : copyFailedNotice())
}

let dispatches = 0

/** How many context actions this window has run (both actions). The e2e
 *  harness reads it to prove a caught chord was consumed and dispatched
 *  exactly once (INV-07, T-E-020). */
export function contextActionDispatchCount(): number {
  return dispatches
}

export function runContextAction(action: ContextAction): Promise<void> {
  dispatches += 1
  if (action === 'contextFlag') return flagThisMoment()
  return action === 'contextReadout' ? showContextReadout() : copyContextReference()
}
