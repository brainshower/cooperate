import type { Interrupt, PanelState } from '../../../../shared/types'
import { actorColor } from '../../../../shared/colors'
import { PULSE_CLOSE_MS, PULSE_FADE_MS, PULSE_TRAVEL_MS, type Pulse } from './pulse'
import { panelNodeMap, type RelationInput } from './relationModel'

/** Requests whose answer gives an agent another window: ownership of a panel, or
 *  joining a board, map or extension item. */
const POINTED_REASONS: ReadonlySet<Interrupt['reason']> = new Set(['claim-return-request', 'join-request'])

export interface RequestPointerInput extends Pick<RelationInput, 'nodes' | 'liveLayout' | 'panels'> {
  workspaceId: string
  pending: readonly Interrupt[]
  resolvedIds?: readonly string[]
  /** The panel an agent's chat runs in, for a record with no `askerPanelId`. */
  askerHost(record: Interrupt): string | undefined
}

export interface RequestPointerResult {
  /** One held pulse per request whose agent window and requested window are both on this canvas. */
  pulses: Pulse[]
  /** Every request still waiting for an answer, on this canvas or not. */
  pendingIds: Set<string>
}

export const requestPointerId = (recordId: string) => `request:${recordId}`

/** Does this panel show what the request asks for? */
function isRequested(record: Interrupt, panel: PanelState): boolean {
  const payload = record.payload ?? {}
  if (record.surfaceId === panel.id || ('panelId' in payload && payload.panelId === panel.id)) return true
  if ('boardId' in payload && panel.boardId === payload.boardId) return true
  if ('mapId' in payload && panel.mapId === payload.mapId) return true
  return 'itemId' in payload && panel.extensionItemId === payload.itemId
}

/**
 * The pointers from asking agents to the windows they asked for, on one canvas.
 * Nothing is opened: a request whose window is not in a canvas node here, or
 * whose agent's window is not, has no pointer.
 */
export function requestPointers(input: RequestPointerInput): RequestPointerResult {
  const panelNodes = panelNodeMap(input)
  const resolved = new Set(input.resolvedIds ?? [])
  const pulses: Pulse[] = []
  const pendingIds = new Set<string>()
  for (const record of input.pending) {
    if (record.state !== 'pending' || record.mergedInto || resolved.has(record.id)) continue
    if (record.workspaceId !== input.workspaceId || !POINTED_REASONS.has(record.reason)) continue
    pendingIds.add(record.id)
    const askerPanelId = record.askerPanelId ?? input.askerHost(record)
    const from = askerPanelId ? panelNodes.get(askerPanelId) : undefined
    if (!from) continue
    // Panels in node order, so the same window is chosen each time.
    const to = [...panelNodes].find(([panelId, nodeId]) => nodeId !== from && input.panels[panelId] && isRequested(record, input.panels[panelId]))?.[1]
    if (!to) continue
    pulses.push({ id: requestPointerId(record.id), connectionKey: `request|${record.id}`, from, to, verb: 'requestAccess',
      actorId: record.actor.id, color: actorColor(record.actor), count: 1, launchedAt: 0, fadeFrom: Infinity, expiresAt: Infinity })
  }
  return { pulses, pendingIds }
}

/**
 * One step of the pointers on screen. A new request's pointer travels once and
 * then stays lit (no end time). An answered request's pointer fades like an
 * activity pulse; one whose window left the canvas closes over 300 ms.
 */
const fade = (pulse: Pulse, from: number): Pulse => ({ ...pulse, fadeFrom: from, expiresAt: from + PULSE_FADE_MS })

export function advanceRequestPointers(prev: readonly Pulse[], next: RequestPointerResult | null, now: number): Pulse[] {
  let pulses: Pulse[] = [...prev]
  if (next) {
    const current = new Map(next.pulses.map(pulse => [pulse.id, pulse]))
    pulses = prev.map(pulse => {
      const update = current.get(pulse.id)
      if (update && Number.isFinite(pulse.expiresAt)) return { ...update, launchedAt: now }
      if (update) return pulse.from === update.from && pulse.to === update.to && pulse.color === update.color ? pulse : { ...pulse, from: update.from, to: update.to, color: update.color }
      if (Number.isFinite(pulse.expiresAt)) return pulse
      const recordId = pulse.id.slice('request:'.length)
      return next.pendingIds.has(recordId)
        ? { ...pulse, closingAt: now, expiresAt: now + PULSE_CLOSE_MS }
        : fade(pulse, Math.max(now, pulse.launchedAt + PULSE_TRAVEL_MS))
    })
    const known = new Set(prev.map(pulse => pulse.id))
    for (const pulse of next.pulses) if (!known.has(pulse.id)) pulses.push({ ...pulse, launchedAt: now })
  }
  return pulses.filter(pulse => pulse.expiresAt > now)
}
