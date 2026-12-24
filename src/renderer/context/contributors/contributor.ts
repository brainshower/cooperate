// =============================================================================
// contributor — the per-panel-type contract (Requirements REQ-006, §7.2).
//
// A contributor answers three questions for its surface: its levels, what
// deepens them, and the leaf's content and relations. `defineContributor`
// splits that into an `identity` (the panel's shallowest level) and a
// `deepen` step; a failure anywhere — in the identity read or while deepening
// — degrades to the identity level, or to a level of the contributor's
// declared `kind` built from the panel record alone, and is reported in the
// contribution's `error` for the readout footer, never in the payload
// (REQ-005 AC4, GAP-011).
// =============================================================================

import type { PanelState } from '../../../shared/types'
import type { ContextContribution, ContextLevel, ContextLevelKind } from '../../../shared/contextCapture'

export interface ContextReadContext {
  workspaceId: string
  windowId: number
  /** `window.getSelection()` captured at the key press. */
  selection: Selection | null
  /** The panel's host element (`[data-panel-host]`), for DOM-selection scoping. */
  panelElement: Element | null
}

export type ContextContributor = (panel: PanelState, ctx: ContextReadContext) => ContextContribution

export interface ContributorSpec {
  /** The kind of the identity level, so a failing identity read still yields
   *  the panel's shallowest level (`{ kind, id: fallbackId(panel) ?? null, label: panel.title }`). */
  kind: ContextLevelKind
  /** The id of that fallback level, from the panel record alone: the panel id
   *  where the level IS the panel (terminal, canvas, search), the absolute
   *  path for a file, the board/map/extension id where the record carries one.
   *  Absent → `null`, never the panel id (GAP-011): a Pi panel's session id or
   *  a page's id cannot be read from the record. */
  fallbackId?: (panel: PanelState) => string | null
  /** The surface's shallowest level — its identity with nothing selected. */
  identity: (panel: PanelState, ctx: ContextReadContext) => ContextLevel
  /** Editors only: the panel mode to report when the read failed or no reader
   *  is registered yet (REQ-002 AC3, GAP-013). */
  mode?: (panel: PanelState) => 'source' | 'preview'
  /** Everything below the identity: extra levels, the leaf's detail and
   *  relations, and optional enrichment. Return the FULL levels array. */
  deepen: (panel: PanelState, ctx: ContextReadContext, identity: ContextLevel) => ContextContribution
}

export function defineContributor(spec: ContributorSpec): ContextContributor {
  return (panel, ctx) => {
    let identity: ContextLevel = { kind: spec.kind, id: null, label: panel.title || spec.kind }
    try {
      identity.id = spec.fallbackId?.(panel) ?? null
      identity = spec.identity(panel, ctx)
      return spec.deepen(panel, ctx, identity)
    } catch (error) {
      const mode = spec.mode?.(panel)
      return {
        levels: [{ ...identity, detail: { truncated: false } }],
        ...(mode ? { mode } : {}),
        error: error instanceof Error ? error.message : String(error),
      }
    }
  }
}

/** True when both ends of the DOM selection's first range lie inside `root`
 *  (a backward drag has its anchor at the end, so the anchor alone is not
 *  enough — REQ-013 AC4, GAP-017). */
export function rangeWithin(selection: Selection | null, root: Element | null): boolean {
  if (!selection || !root || selection.rangeCount === 0) return false
  const range = selection.getRangeAt(0)
  return root.contains(range.startContainer) && root.contains(range.endContainer)
}

/** True when the DOM selection's anchor lies inside `root`. */
export function selectionWithin(selection: Selection | null, root: Element | null): boolean {
  if (!selection || !root || selection.rangeCount === 0) return false
  const anchor = selection.anchorNode
  return !!anchor && root.contains(anchor)
}

/** The nearest ancestor element of the selection's anchor matching `selector`,
 *  inside `root`, or null. */
export function selectionAncestor(selection: Selection | null, root: Element | null, selector: string): Element | null {
  if (!selectionWithin(selection, root)) return null
  const anchor = selection!.anchorNode!
  const element = anchor.nodeType === Node.ELEMENT_NODE ? (anchor as Element) : anchor.parentElement
  const match = element?.closest(selector) ?? null
  return match && root!.contains(match) ? match : null
}

/** The selected text, empty when the selection is collapsed. */
export function selectedText(selection: Selection | null): string {
  if (!selection || selection.isCollapsed) return ''
  return selection.toString()
}

export function baseName(filePath: string): string {
  const trimmed = filePath.replace(/[\\/]+$/, '')
  const index = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  return index === -1 ? trimmed : trimmed.slice(index + 1)
}

/** `HH:MM` local 24-hour time. */
export function clockTime(epochMs: number): string {
  const date = new Date(epochMs)
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

/** `YYYY-MM-DD HH:MM` local, "to the minute". */
export function minuteStamp(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}
