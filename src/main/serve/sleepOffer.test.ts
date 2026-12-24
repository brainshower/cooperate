// T-U-23.2.13 — the sleep-setting offer (Always-On Server REQ-011 AC1–AC5; Build
// Spec C-10; Matt, 2026-12-08): offered once, only at the server's own window —
// the first join while the window is open, the first keep-running quit (before
// the windows close), or the next window open after serving with none. Never on
// a joining screen, which can't record a yes; never again after a yes or a no;
// Escape is no answer; nothing changes without a yes; not offered where the
// change is not available (Linux before its round). Turn sleep back on…
// restores the minutes the computer had before (AC3). The system change is
// always a stub here.
// Test Plan: always-on-server §4.2.6
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SleepChange, SleepOfferAnswer, SleepReading } from '../../shared/sleepSetting'

vi.mock('../logger', () => ({ default: { info: () => {}, warn: () => {} } }))

const { createSleepOffer, fileSleepOfferStore, SLEEP_OFFER_FILE } = await import('./sleepOffer')
const sleepOfferModule = await import('./sleepOffer')

let folder: string
beforeEach(() => { folder = mkdtempSync(path.join(tmpdir(), 'sleep-offer-')) })
afterEach(() => rmSync(folder, { recursive: true, force: true }))

/** An offer over a real file store, a stub setting and a scripted window. */
function setup(opts: { change?: SleepChange; answers?: Array<SleepOfferAnswer | null>; reading?: SleepReading; servingOn?: () => boolean } = {}) {
  const store = fileSleepOfferStore(folder)
  let reading: SleepReading = opts.reading ?? { state: 'sleeps', minutes: 15 }
  const turnOff = vi.fn(async (): Promise<SleepChange> => {
    const result = opts.change ?? { ok: true }
    if (result.ok) reading = { state: 'never' }
    return result
  })
  const turnOn = vi.fn(async (minutes: number): Promise<SleepChange> => {
    reading = { state: 'sleeps', minutes }
    return { ok: true }
  })
  const answers = [...(opts.answers ?? [])]
  const shown = vi.fn()
  const offer = createSleepOffer({
    store,
    setting: { read: async () => reading, turnOff, turnOn },
    showHere: async applyYes => {
      shown()
      const answer = answers.shift() ?? null
      if (answer === 'yes') await applyYes()
      return answer
    },
    ...(opts.servingOn ? { servingOn: opts.servingOn } : {}),
  })
  return { offer, store, turnOff, turnOn, shown }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0))

describe('T-U-23.2.13 offered once, only at the server\'s own window (AC1, AC5)', () => {
  it('is due on a fresh profile and shows at the server window on the first keep-running quit', async () => {
    const { offer, shown } = setup({ answers: ['no'] })
    expect(offer.due()).toBe(true)
    await offer.offerHere()
    expect(shown).toHaveBeenCalledOnce()
  })

  it('a screen joining while the server window is open: shown there at once', async () => {
    const { offer, shown } = setup({ answers: ['no'] })
    offer.screenJoined(true)
    await settle()
    expect(shown).toHaveBeenCalledOnce()
    expect(offer.due()).toBe(false)
  })

  it('a screen joining with no server window: nothing shows now and nothing goes to the joining screen; the next window here shows it', async () => {
    const { offer, shown } = setup({ answers: ['no'] })
    offer.screenJoined(false)
    await settle()
    expect(shown).not.toHaveBeenCalled()
    // Still unanswered: a joining screen can't record anything for this computer.
    expect(offer.due()).toBe(true)
    await offer.windowOpened(true)
    expect(shown).toHaveBeenCalledOnce()
    expect(offer.due()).toBe(false)
  })

  it('started by Connect with no window: offered at the next window open while it serves', async () => {
    const { offer, shown } = setup({ answers: ['no'] })
    offer.servedWithoutWindow()
    await offer.windowOpened(true)
    expect(shown).toHaveBeenCalledOnce()
  })

  it('a window that opens when it never served, or no longer serves, shows nothing', async () => {
    const never = setup({ answers: ['no'] })
    await never.offer.windowOpened(true)
    expect(never.shown).not.toHaveBeenCalled()
    const stopped = setup({ answers: ['no'] })
    stopped.offer.screenJoined(false)
    await stopped.offer.windowOpened(false)
    expect(stopped.shown).not.toHaveBeenCalled()
  })

  it('the offer has no joining-screen path at all: no answer from a joining screen can be given', () => {
    const { offer } = setup()
    expect(Object.keys(offer).filter(key => /joining|applyAtServer/i.test(key))).toStrictEqual([])
    expect(Object.keys(sleepOfferModule)).not.toContain('JoinOfferPlace')
  })
})

describe('T-U-23.2.13 the answer (AC2–AC4)', () => {
  it('after a no it never shows again, and nothing changed', async () => {
    const { offer, shown, turnOff, store } = setup({ answers: ['no'] })
    await offer.offerHere()
    expect(store.load()).toStrictEqual({ answer: 'no' })
    await offer.offerHere()
    offer.screenJoined(true)
    await settle()
    expect(shown).toHaveBeenCalledOnce()
    expect(turnOff).not.toHaveBeenCalled()
  })

  it('a yes changes the setting through the system, keeps the minutes it replaced, and never shows again', async () => {
    const { offer, shown, turnOff, store } = setup({ answers: ['yes'] })
    await offer.offerHere()
    expect(turnOff).toHaveBeenCalledOnce()
    expect(store.load()).toStrictEqual({ answer: 'yes', previousMinutes: 15 })
    await offer.offerHere()
    expect(shown).toHaveBeenCalledOnce()
  })

  it('Escape (dismissed) and a window that closed first are no answer: it may come again', async () => {
    const { offer, shown, store } = setup({ answers: ['dismissed', null, 'no'] })
    await offer.offerHere()
    expect(store.load()).toBeNull()
    await offer.offerHere()
    expect(store.load()).toBeNull()
    await offer.offerHere()
    expect(store.load()).toStrictEqual({ answer: 'no' })
    expect(shown).toHaveBeenCalledTimes(3)
  })

  it('a yes whose system prompt was cancelled records nothing, so it may come again (INV-08)', async () => {
    const { offer, store } = setup({ answers: ['yes'], change: { ok: false, reason: 'cancelled' } })
    await offer.offerHere()
    expect(store.load()).toBeNull()
    expect(offer.due()).toBe(true)
  })

  it('not offered where the change isn\'t available (Linux before its round, AC2)', async () => {
    const { offer, shown } = setup({ reading: { state: 'unavailable' }, answers: ['yes'] })
    await offer.offerHere()
    offer.screenJoined(true)
    await settle()
    expect(shown).not.toHaveBeenCalled()
  })

  it('not offered when the computer already doesn\'t sleep on power; nothing recorded, so it can still come later', async () => {
    const { offer, shown, store, turnOff } = setup({ reading: { state: 'never' }, answers: ['yes'] })
    await offer.offerHere()
    offer.screenJoined(true)
    await settle()
    expect(shown).not.toHaveBeenCalled()
    expect(turnOff).not.toHaveBeenCalled()
    expect(store.load()).toBeNull()
    expect(offer.due()).toBe(true)
  })
})

describe('T-U-23.2.13 Settings: turn off, turn back on (AC3)', () => {
  it('Turn sleep back on… is offered only after the app turned sleep off, and restores the minutes it had', async () => {
    const { offer, turnOn } = setup()
    expect((await offer.state()).madeByApp).toBe(false)
    expect((await offer.turnBackOnFromSettings()).ok).toBe(false)
    expect(turnOn).not.toHaveBeenCalled()
    await offer.turnOffFromSettings()
    await expect(offer.state()).resolves.toStrictEqual({ reading: { state: 'never' }, madeByApp: true })
    await expect(offer.turnBackOnFromSettings()).resolves.toStrictEqual({ ok: true })
    expect(turnOn).toHaveBeenCalledWith(15)
    await expect(offer.state()).resolves.toStrictEqual({ reading: { state: 'sleeps', minutes: 15 }, madeByApp: false })
    // The choice stays made: the offer doesn't come back.
    expect(offer.due()).toBe(false)
  })

  it('a computer that never sleeps by its own setting: the app didn\'t make it, so nothing to turn back on', async () => {
    const { offer } = setup({ reading: { state: 'never' } })
    await expect(offer.state()).resolves.toStrictEqual({ reading: { state: 'never' }, madeByApp: false })
  })
})

describe('the record on disk', () => {
  it('reads back what was saved; an unreadable or unknown file counts as never answered', () => {
    const store = fileSleepOfferStore(folder)
    expect(store.load()).toBeNull()
    store.save({ answer: 'yes', previousMinutes: 10 })
    expect(JSON.parse(readFileSync(path.join(folder, SLEEP_OFFER_FILE), 'utf8'))).toStrictEqual({ answer: 'yes', previousMinutes: 10 })
    expect(store.load()).toStrictEqual({ answer: 'yes', previousMinutes: 10 })
    writeFileSync(path.join(folder, SLEEP_OFFER_FILE), '{not json')
    expect(store.load()).toBeNull()
    writeFileSync(path.join(folder, SLEEP_OFFER_FILE), '{"answer":"maybe"}')
    expect(store.load()).toBeNull()
    // A joining-screen yes from an older build is just a yes now: nothing waits to be applied.
    writeFileSync(path.join(folder, SLEEP_OFFER_FILE), '{"answer":"yes","applyAtServer":true}')
    expect(store.load()).toStrictEqual({ answer: 'yes' })
  })
})

describe('T-U-23.2.13 the server switch off: never offered or kept for later (REQ-011 AC6)', () => {
  it('off: no offer at a join with the window open, at a keep-running quit, or at the next window; nothing recorded', async () => {
    let on = false
    const { offer, shown, store } = setup({ answers: ['no', 'no'], servingOn: () => on })
    expect(offer.due()).toBe(false)
    offer.screenJoined(true)
    await settle()
    await offer.offerHere()
    // Served with no window while off: nothing is kept for the next window.
    offer.screenJoined(false)
    offer.servedWithoutWindow()
    await offer.windowOpened(true)
    expect(shown).not.toHaveBeenCalled()
    expect(store.load()).toBeNull()
    // On again: the next AC1 moment offers it.
    on = true
    expect(offer.due()).toBe(true)
    await offer.offerHere()
    expect(shown).toHaveBeenCalledOnce()
  })

  it('owed to the next window, then turned off before it opens: not offered there', async () => {
    let on = true
    const { offer, shown } = setup({ answers: ['no'], servingOn: () => on })
    offer.servedWithoutWindow()
    on = false
    await offer.windowOpened(true)
    expect(shown).not.toHaveBeenCalled()
    // Nothing still owed when it is turned on again: the next AC1 moment decides.
    on = true
    await offer.windowOpened(true)
    expect(shown).not.toHaveBeenCalled()
  })

  it('Settings still reads whether the app turned sleep off, while off (the one line, answer 5)', async () => {
    const { offer, store } = setup({ reading: { state: 'never' }, servingOn: () => false })
    store.save({ answer: 'yes', previousMinutes: 20 })
    await expect(offer.state()).resolves.toStrictEqual({ reading: { state: 'never' }, madeByApp: true })
    await expect(offer.turnBackOnFromSettings()).resolves.toStrictEqual({ ok: true })
  })
})
