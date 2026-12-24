// The machine's own sleep setting and the offer to change it (Always-On Server
// REQ-011), shared by main, preload and the renderer.

/** The machine's own sleep setting on mains power. */
export type SleepReading =
  | { state: 'sleeps'; minutes: number }
  | { state: 'never' }
  /** It can't be read or changed from the app on this platform (yet). */
  | { state: 'unavailable' }

export type SleepChange =
  | { ok: true }
  /** `cancelled`: the system's own password prompt was dismissed. */
  | { ok: false; reason: 'cancelled' | 'failed' | 'unavailable' }

/** `dismissed` is Escape: no answer, so the offer may come again. */
export type SleepOfferAnswer = 'yes' | 'no' | 'dismissed'

/** Settings › General › Server (Build Spec C-11): the reading, and whether this
 *  app turned sleep off (then "Turn sleep back on…" restores it). */
export interface SleepSettingState {
  reading: SleepReading
  madeByApp: boolean
}
