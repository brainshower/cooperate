import type { RelationEvent } from './relationModel'

/** A1 REQ-015: a pulse travels 900 ms, then fades over 2500 ms; its label holds 1000 ms of that. */
export const PULSE_TRAVEL_MS = 900
export const PULSE_FADE_MS = 2500
export const PULSE_LABEL_HOLD_MS = 1000
/** A1 REQ-015 c5: a pulse whose end window closes fades out over 300 ms. */
export const PULSE_CLOSE_MS = 300
/** Only activity from this recently pulses; an older event the mode meets for the
 *  first time (a window opened later on old work) is marked seen without one. */
export const PULSE_RECENT_MS = 10_000
/** One comet pulse on screen (A1 REQ-014, REQ-015). Times are `Date.now()` ms. */
export interface Pulse {
  id: string
  connectionKey: string
  from: string
  to: string
  /** `requestAccess`: an agent's pending request for this window (request pointers). */
  verb: RelationEvent['verb'] | 'requestAccess'
  /** The agent whose action this is, and its colour (item 5, AC-1). */
  actorId: string
  color: string
  /** Events merged into this pulse, shown as ×N when > 1 (A1 REQ-015 c4). */
  count: number
  launchedAt: number
  /** Arrival, or the last merge after arrival: the fade starts here at full strength. */
  fadeFrom: number
  expiresAt: number
  closingAt?: number
}
