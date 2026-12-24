// =============================================================================
// The offer to change the machine's own sleep setting (Always-On Server REQ-011;
// Build Spec C-10, C-11).
//
// Offered once, and only at this app's own window (AC5, Matt, 2026-12-08): the
// first time the app serves with a window here. That is a screen joining while
// the window is open; or Quit and Keep Server Running, before the windows close;
// or, when it first served with no window (a screen joined with none, or a
// start by Connect), the next time its window opens while it serves. A joining
// screen never shows it, never says yes for this computer and is never asked
// for its password: nothing of it crosses the join channel.
//
// After a yes or a no it never shows again; Escape is no answer, so it may come
// again. Nothing changes without a yes (INV-08), and the change goes through
// the system's own prompt (platform.ts; under test always a stub). Where the
// change isn't available (Linux before its round) it isn't offered (AC2), nor
// when the computer already doesn't sleep on power (Matt, 2026-12-15).
//
// Settings › General › Server (C-11) makes the same choice later, and offers
// "Turn sleep back on…" when this app made the change: it restores the minutes
// the computer slept after before (AC3).
//
// The record is kept in the profile folder (`server-sleep-offer.json` under
// userData): it is this app's own state, like its settings.
// =============================================================================

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import log from '../logger'
import type { SleepChange, SleepOfferAnswer, SleepReading, SleepSettingState } from '../../shared/sleepSetting'

export const SLEEP_OFFER_FILE = 'server-sleep-offer.json'

/** What is kept. A yes that changed the setting keeps the minutes the computer
 *  slept after before (`previousMinutes`), so it can be turned back on. */
export type SleepOfferRecord =
  | { answer: 'yes'; previousMinutes?: number }
  | { answer: 'no' }

export interface SleepOfferStore {
  load(): SleepOfferRecord | null
  save(record: SleepOfferRecord | null): void
}

export interface SleepSettingAccess {
  read(): Promise<SleepReading>
  turnOff(): Promise<SleepChange>
  /** Sleep after `minutes` on mains power again, by the system's own means. */
  turnOn(minutes: number): Promise<SleepChange>
}

export interface SleepOffer {
  /** True while the offer has never been answered and isn't showing. */
  due(): boolean
  /** Show it in this app's window and wait for the answer (the keep-running
   *  quit waits, so the windows close only after). Does nothing when not due,
   *  or where the change isn't available. */
  offerHere(): Promise<void>
  /** A joined screen arrived: offered here now when this app's window is open;
   *  otherwise at the next window open while it still serves. */
  screenJoined(serverWindowOpen: boolean): void
  /** The app serves with no window (started by Connect): offered at the next
   *  window open while it still serves. */
  servedWithoutWindow(): void
  /** This app's main window opened (`serving`: it still serves then). */
  windowOpened(serving: boolean): Promise<void>
  /** Settings › General › Server. */
  turnOffFromSettings(): Promise<SleepChange>
  turnBackOnFromSettings(): Promise<SleepChange>
  state(): Promise<SleepSettingState>
}

export interface SleepOfferDeps {
  store: SleepOfferStore
  setting: SleepSettingAccess
  /** Show the dialog in this app's window and resolve with the answer, or null
   *  when no window can show it. A yes waits for the system change
   *  (`applyYes`) so the window can report a failure. */
  showHere(applyYes: () => Promise<SleepChange>): Promise<SleepOfferAnswer | null>
  /** "Let other computers connect" (REQ-029). Off: never offered, nor kept for a
   *  later window (REQ-011 AC6). Default: on. */
  servingOn?: () => boolean
}

export function createSleepOffer(deps: SleepOfferDeps): SleepOffer {
  let showing = false
  /** It served with no window here: offered at the next window open. */
  let owedToNextWindow = false
  const servingOn = () => deps.servingOn?.() ?? true
  const due = () => !showing && servingOn() && deps.store.load() === null

  /** A yes here: the change, recorded with the minutes it replaced, only when
   *  it went through. */
  const applyYes = async (): Promise<SleepChange> => {
    const before = await deps.setting.read()
    const result = await deps.setting.turnOff()
    if (result.ok) deps.store.save({ answer: 'yes', ...(before.state === 'sleeps' ? { previousMinutes: before.minutes } : {}) })
    else log.info('[sleep offer] the setting was not changed (%s); nothing recorded', result.reason)
    return result
  }

  async function offerHere(): Promise<void> {
    if (!due()) return
    showing = true
    try {
      // Not offered where it can't be changed (Linux before its round, AC2),
      // nor when the computer already doesn't sleep on power: there is nothing
      // to choose (Matt, 2026-12-15). Nothing is recorded, so it can still come
      // if sleep is turned back on later.
      const reading = await deps.setting.read()
      if (reading.state === 'unavailable' || reading.state === 'never') return
      const answer = await deps.showHere(applyYes)
      if (answer === null) return
      owedToNextWindow = false
      if (answer === 'no') deps.store.save({ answer: 'no' })
    } finally {
      showing = false
    }
  }

  return {
    due,
    offerHere,
    screenJoined(serverWindowOpen) {
      if (!due()) return
      if (serverWindowOpen) void offerHere()
      else owedToNextWindow = true
    },
    servedWithoutWindow() {
      if (due()) owedToNextWindow = true
    },
    async windowOpened(serving) {
      if (!owedToNextWindow) return
      if (!serving || !servingOn()) { owedToNextWindow = false; return }
      await offerHere()
    },
    turnOffFromSettings: applyYes,
    async turnBackOnFromSettings() {
      const record = deps.store.load()
      if (record?.answer !== 'yes' || record.previousMinutes === undefined) return { ok: false, reason: 'unavailable' }
      const result = await deps.setting.turnOn(record.previousMinutes)
      // Turned back on: the choice stays made, so the offer doesn't come again.
      if (result.ok) deps.store.save({ answer: 'no' })
      return result
    },
    async state() {
      const reading = await deps.setting.read()
      const record = deps.store.load()
      // "Turn sleep back on…" only while it is off because this app turned it off.
      const madeByApp = reading.state === 'never' && record?.answer === 'yes' && record.previousMinutes !== undefined
      return { reading, madeByApp }
    },
  }
}

/** The record in a JSON file; an unreadable file counts as never answered. */
export function fileSleepOfferStore(folder: string): SleepOfferStore {
  const file = path.join(folder, SLEEP_OFFER_FILE)
  return {
    load() {
      try {
        if (!existsSync(file)) return null
        const parsed = JSON.parse(readFileSync(file, 'utf8')) as { answer?: unknown; previousMinutes?: unknown }
        if (parsed.answer === 'no') return { answer: 'no' }
        if (parsed.answer === 'yes') {
          const minutes = parsed.previousMinutes
          return typeof minutes === 'number' && Number.isInteger(minutes) && minutes > 0 ? { answer: 'yes', previousMinutes: minutes } : { answer: 'yes' }
        }
        return null
      } catch {
        return null
      }
    },
    save(record) {
      mkdirSync(folder, { recursive: true })
      const temp = `${file}.tmp`
      writeFileSync(temp, `${JSON.stringify(record ?? {}, null, 2)}\n`)
      renameSync(temp, file)
    },
  }
}
