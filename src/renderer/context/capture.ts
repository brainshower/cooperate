// =============================================================================
// capture — the pipeline (Requirements REQ-006, REQ-008, REQ-009, §7.3).
//
//   synchronous read (same task as the key event, before any UI or await)
//     → bounded enrichment (≤ config.enrichmentTimeoutMs)
//       → assemble (pure)
//         → capture record: shown locally, sent to main (hotkey captures only)
//
// The contributor is resolved from the panel registry by the focused panel's
// type. This module contains no switch or if-chain on panel type (INV-10);
// `capture.structure.test.ts` reads its source to make sure of it.
// =============================================================================

import {
  DEFAULT_CAPTURE_CONFIG,
  type CaptureConfig,
  type CaptureRecord,
  type CaptureSnapshot,
  type ContextContribution,
  type ContextEnrichment,
  type ContextLocation,
} from '../../shared/contextCapture'
import type { PanelState, PanelType } from '../../shared/types'
import { assemble } from './assemble'
import type { ContextContributor, ContextReadContext } from './contributors/contributor'
import { useCaptureStore } from './captureStore'

export type CaptureSource = CaptureRecord['source']

/** Everything the pipeline reads from the live app, injectable for tests. */
export interface CaptureReads {
  now: () => string
  windowId: () => number
  workspace: () => { id: string; name: string }
  /** The window's active panel record, or null when no panel is focused. */
  activePanel: () => PanelState | null
  panelById: (panelId: string) => PanelState | null
  /** The readout explicitly opts out with 'none'. An unknown panel has no entry. */
  contributorFor: (type: PanelType) => ContextContributor | 'none' | undefined
  location: (workspaceId: string, panelId: string) => ContextLocation | null
  selection: () => Selection | null
  panelElement: (panelId: string) => Element | null
  /** Hand a hotkey capture record to main (one-way IPC). */
  send: (record: CaptureRecord) => void
}

let sequence = 0

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms)
    promise.then(
      (value) => { clearTimeout(timer); resolve(value) },
      (error) => { clearTimeout(timer); reject(error) },
    )
  })
}

interface ReadResult {
  panel: PanelState | null
  contribution: ContextContribution
  readoutFocused: boolean
  contributorError?: string
}

function runContributor(reads: CaptureReads, panel: PanelState, ctx: ContextReadContext): ReadResult {
  const contributor = reads.contributorFor(panel.type)
  if (contributor === 'none') return { panel, contribution: { levels: [] }, readoutFocused: true }
  if (!contributor) return { panel, contribution: { levels: [] }, readoutFocused: false }
  try {
    const contribution = contributor(panel, ctx)
    return { panel, contribution, readoutFocused: false, contributorError: contribution.error }
  } catch (error) {
    return {
      panel,
      contribution: { levels: [] },
      readoutFocused: false,
      contributorError: error instanceof Error ? error.message : String(error),
    }
  }
}

/** The synchronous half: everything read in the key handler's task. */
export function readCapture(reads: CaptureReads): {
  now: string
  started: number
  snapshot: CaptureSnapshot
  contribution: ContextContribution
  readoutFocused: boolean
  contributorError?: string
} {
  const started = performance.now()
  const now = reads.now()
  // A capture never throws for any focus or selection state (REQ-005 AC4,
  // GAP-011): a failing workspace or location read degrades — the workspace
  // level from what is known, `location: null` — and the failure goes to the
  // footer diagnostics, not the payload.
  let readError: string | undefined
  const guard = <T>(read: () => T, fallback: T): T => {
    try { return read() } catch (error) { readError ??= error instanceof Error ? error.message : String(error); return fallback }
  }
  const workspace = guard(reads.workspace, { id: '', name: '' })
  const windowId = guard(reads.windowId, -1)
  const selection = guard(reads.selection, null)
  const ctxFor = (panelId: string): ContextReadContext => ({
    workspaceId: workspace.id,
    windowId,
    selection,
    panelElement: reads.panelElement(panelId),
  })

  let result: ReadResult = { panel: null, contribution: { levels: [] }, readoutFocused: false }
  const active = guard(reads.activePanel, null)
  if (active) {
    result = runContributor(reads, active, ctxFor(active.id))
    // A canvas with a focused node describes that node's leaf panel (REQ-017 AC2).
    const redirect = result.contribution.redirectTo
    if (redirect) {
      const target = reads.panelById(redirect)
      result = target ? runContributor(reads, target, ctxFor(target.id)) : result
      if (!target) result.contribution = { levels: [] }
    }
  }

  const panel = result.panel
  const mode = result.contribution.mode
  const snapshot: CaptureSnapshot = {
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    windowId,
    panel: panel ? { id: panel.id, type: panel.type, ...(mode ? { mode } : {}) } : null,
    location: panel ? guard(() => reads.location(workspace.id, panel.id), null) : null,
  }
  return {
    now,
    started,
    snapshot,
    contribution: result.contribution,
    readoutFocused: result.readoutFocused,
    contributorError: result.contributorError ?? readError,
  }
}

/**
 * Take one capture. The synchronous read happens before the first `await`
 * (INV-11); enrichment is bounded; the record is recorded locally and, for
 * hotkey captures, sent to main.
 */
export async function capture(
  source: CaptureSource,
  reads: CaptureReads,
  config: CaptureConfig = DEFAULT_CAPTURE_CONFIG,
): Promise<CaptureRecord> {
  const read = readCapture(reads)
  const { contribution } = read

  let enrichment: ContextEnrichment | null = null
  let enrichmentFailure: { field?: string; reason: string } | null = null
  if (contribution.enrich) {
    try {
      enrichment = await withTimeout(contribution.enrich, config.enrichmentTimeoutMs)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      enrichmentFailure = { field: contribution.enrichField, reason: reason || 'failed' }
    }
  }

  const envelope = assemble(read.snapshot, { levels: contribution.levels, enrichment, enrichmentFailure }, read.now, config)
  const record: CaptureRecord = {
    envelope,
    seq: ++sequence,
    source,
    assemblyMs: Math.round((performance.now() - read.started) * 10) / 10,
    windowId: read.snapshot.windowId,
    readoutFocused: read.readoutFocused,
    ...(read.contributorError ? { contributorError: read.contributorError } : {}),
  }
  // A voice capture is held with its recording (REQ-023 c1); it never becomes
  // the readout's last capture.
  if (source !== 'live' && source !== 'voice' && source !== 'flag') {
    useCaptureStore.getState().seen(record)
    reads.send(record)
  }
  return record
}

/** Tests only: reset the per-window sequence counter. */
export function resetCaptureSequence(): void {
  sequence = 0
}
