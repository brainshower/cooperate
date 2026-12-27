// The browser pictures' pacing, quality and input mapping (Always-On Server
// Phase B, REQ-024 AC1, AC3; Spec §7.5; the Phase A trial's adjust items 1 and 3).
// Test Plan: always-on-server §4.8.1
//
// T-U-23.2.23: frame acknowledgement from the screen throttles a slow reader (one
// picture on its way, the latest wins, Chromium acknowledged only once a screen
// has shown it); a hidden panel stops frames; quality softer while moving on a
// slow link and sharp again when still; input maps to page coordinates when the
// screen's panel differs in size from the page.

import { describe, expect, it } from 'vitest'
import {
  fitPicture,
  ScreencastPacer,
  SHARP_QUALITY,
  SOFT_QUALITY,
  toPagePoint,
  type ScreencastClock,
  type ScreencastTarget,
} from './screencast'

function fakeClock() {
  let now = 1_000
  const timers = new Set<{ at: number; fn: () => void }>()
  const clock: ScreencastClock = {
    now: () => now,
    setTimeout: (fn, ms) => { const timer = { at: now + ms, fn }; timers.add(timer); return timer },
    clearTimeout: handle => { timers.delete(handle as { at: number; fn: () => void }) },
  }
  const advance = (ms: number) => {
    now += ms
    for (const timer of [...timers]) if (timer.at <= now) { timers.delete(timer); timer.fn() }
  }
  return { clock, advance }
}

function fakePage() {
  const sent: Array<{ method: string; params?: Record<string, unknown> }> = []
  let listener: Parameters<ScreencastTarget['onFrame']>[0] | null = null
  const target: ScreencastTarget = {
    send: async (method, params) => { sent.push({ method, params }); return null },
    onFrame: next => { listener = next; return () => { listener = null } },
  }
  let session = 0
  const frame = () => listener?.({ data: Buffer.from(`jpeg-${++session}`).toString('base64'), sessionId: session })
  /** A picture of an ongoing screencast (Chromium numbers the screencast, not the picture), taken at `timestamp`. */
  const picture = (name: string, timestamp: number, screencast = 1) =>
    listener?.({ data: Buffer.from(name).toString('base64'), sessionId: screencast, metadata: { timestamp } })
  const acks = () => sent.filter(s => s.method === 'Page.screencastFrameAck').map(s => s.params?.sessionId)
  const starts = () => sent.filter(s => s.method === 'Page.startScreencast')
  return { target, sent, frame, picture, acks, starts }
}

function sink() {
  const pictures: Array<{ seq: number; bytes: string; quality: number }> = []
  return { pictures, picture: (seq: number, bytes: Buffer, info: { quality: number }) => pictures.push({ seq, bytes: bytes.toString(), quality: info.quality }) }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0))

describe('T-U-23.2.23 browser pictures: pacing, quality and input', () => {
  it('a slow screen holds Chromium: the next picture is taken only after the screen has shown this one (trial item 1)', async () => {
    const { clock } = fakeClock()
    const page = fakePage()
    const pacer = new ScreencastPacer(page.target, { clock })
    const laptop = sink()
    pacer.addScreen('laptop', laptop)
    await settle()
    expect(page.starts()).toHaveLength(1)
    page.frame()
    expect(laptop.pictures.map(p => p.seq)).toStrictEqual([1])
    // Not shown on the screen yet: Chromium not acknowledged, so it sends nothing more.
    expect(page.acks()).toStrictEqual([])
    pacer.ack('laptop', 1)
    expect(page.acks()).toStrictEqual([1])
  })

  it('one picture on its way per screen, the latest wins; a slow screen doesn’t hold a fast one back', async () => {
    const { clock } = fakeClock()
    const page = fakePage()
    const pacer = new ScreencastPacer(page.target, { clock })
    const fast = sink()
    const slow = sink()
    pacer.addScreen('fast', fast)
    pacer.addScreen('slow', slow)
    await settle()
    page.frame() // 1 to both
    pacer.ack('fast', 1)
    expect(page.acks()).toStrictEqual([1])
    page.frame() // 2: fast gets it, slow still busy with 1
    page.frame() // 3 arrives while both are busy: each keeps only the latest
    pacer.ack('fast', 2)
    expect(fast.pictures.map(p => p.seq)).toStrictEqual([1, 2, 3])
    expect(slow.pictures.map(p => p.seq)).toStrictEqual([1])
    pacer.ack('slow', 1)
    // The slow screen skips 2 and gets the latest, 3.
    expect(slow.pictures.map(p => p.seq)).toStrictEqual([1, 3])
  })

  it('a picture taken earlier but delivered later never replaces the newer one, and Chromium is still acknowledged for it', async () => {
    const { clock } = fakeClock()
    const page = fakePage()
    const pacer = new ScreencastPacer(page.target, { clock })
    const laptop = sink()
    pacer.addScreen('laptop', laptop)
    await settle()
    page.picture('after the change', 20)
    page.picture('before the change', 10)
    pacer.ack('laptop', 1)
    expect(laptop.pictures.map(p => p.bytes)).toStrictEqual(['after the change'])
    expect(page.acks()).toStrictEqual([1, 1])
  })

  it('every picture Chromium has out is acknowledged once a screen has shown the latest: a missed one would stop it for good', async () => {
    const { clock } = fakeClock()
    const page = fakePage()
    const pacer = new ScreencastPacer(page.target, { clock })
    const laptop = sink()
    pacer.addScreen('laptop', laptop)
    await settle()
    page.picture('first', 10)
    page.picture('second', 20)
    pacer.ack('laptop', 1)
    pacer.ack('laptop', 2)
    expect(laptop.pictures.map(p => p.bytes)).toStrictEqual(['first', 'second'])
    expect(page.acks()).toStrictEqual([1, 1])
  })

  it('a screencast started again sends the page as it is, whatever time its picture carries', async () => {
    const { clock } = fakeClock()
    const page = fakePage()
    const pacer = new ScreencastPacer(page.target, { clock })
    const laptop = sink()
    pacer.addScreen('laptop', laptop)
    await settle()
    page.picture('first', 20)
    await pacer.refresh('laptop')
    page.picture('fresh', 10, 2)
    expect(laptop.pictures.map(p => p.bytes)).toStrictEqual(['first', 'fresh'])
  })

  it('a hidden panel gets no pictures, and with none showing the screencast stops (REQ-024 AC3)', async () => {
    const { clock } = fakeClock()
    const page = fakePage()
    const pacer = new ScreencastPacer(page.target, { clock })
    const laptop = sink()
    pacer.addScreen('laptop', laptop)
    await settle()
    pacer.setVisible('laptop', false)
    await settle()
    expect(page.sent.at(-1)?.method).toBe('Page.stopScreencast')
    page.frame()
    expect(laptop.pictures).toStrictEqual([])
    // Shown again: the screencast starts again and a fresh picture comes.
    pacer.setVisible('laptop', true)
    await settle()
    expect(page.starts()).toHaveLength(2)
    page.frame()
    expect(laptop.pictures).toHaveLength(1)
  })

  it('a hidden screen’s picture never acknowledged doesn’t stall the page for the others', async () => {
    const { clock } = fakeClock()
    const page = fakePage()
    const pacer = new ScreencastPacer(page.target, { clock })
    pacer.addScreen('laptop', sink())
    await settle()
    page.frame()
    expect(page.acks()).toStrictEqual([])
    pacer.removeScreen('laptop')
    expect(page.acks()).toStrictEqual([1])
  })

  it('softer while the page moves on a slow link, one sharp picture when it is still (trial item 3)', async () => {
    const { clock, advance } = fakeClock()
    const page = fakePage()
    const pacer = new ScreencastPacer(page.target, { clock })
    pacer.addScreen('laptop', sink())
    await settle()
    expect(pacer.currentQuality).toBe(SHARP_QUALITY)
    for (let seq = 1; seq <= 3; seq++) {
      page.frame()
      advance(120) // each picture takes 120 ms to be shown: a slow link
      pacer.ack('laptop', seq)
      await settle()
    }
    expect(pacer.currentQuality).toBe(SOFT_QUALITY)
    expect(page.starts().at(-1)?.params?.quality).toBe(SOFT_QUALITY)
    advance(400) // still
    await settle()
    expect(pacer.currentQuality).toBe(SHARP_QUALITY)
    expect(page.starts().at(-1)?.params?.quality).toBe(SHARP_QUALITY)
  })

  it('a fast link stays sharp while moving', async () => {
    const { clock, advance } = fakeClock()
    const page = fakePage()
    const pacer = new ScreencastPacer(page.target, { clock })
    pacer.addScreen('laptop', sink())
    await settle()
    for (let seq = 1; seq <= 5; seq++) {
      page.frame()
      advance(16)
      pacer.ack('laptop', seq)
      await settle()
    }
    expect(pacer.currentQuality).toBe(SHARP_QUALITY)
    expect(page.starts()).toHaveLength(1)
  })

  it('pictures are sized to the page (the controlling screen’s panel) times its scale', async () => {
    const { clock } = fakeClock()
    const page = fakePage()
    const pacer = new ScreencastPacer(page.target, { clock })
    pacer.setSize(500, 300, 2)
    pacer.addScreen('laptop', sink())
    await settle()
    expect(page.starts().at(-1)?.params).toMatchObject({ format: 'jpeg', maxWidth: 1000, maxHeight: 600 })
  })

  it('Try Again forgets the picture on its way and takes a fresh, sharp one', async () => {
    const { clock } = fakeClock()
    const page = fakePage()
    const pacer = new ScreencastPacer(page.target, { clock })
    const laptop = sink()
    pacer.addScreen('laptop', laptop)
    await settle()
    page.frame()
    await pacer.refresh('laptop')
    expect(page.acks()).toStrictEqual([1])
    expect(page.starts().at(-1)?.params?.quality).toBe(SHARP_QUALITY)
    page.frame()
    expect(laptop.pictures.map(p => p.seq)).toStrictEqual([1, 2])
  })

  it('input maps to the page when the screen’s panel differs in size (picture scaled to fit, centred)', () => {
    // A wide panel watching a page laid out for a 400 × 300 panel: scaled 2×, centred.
    const fit = { box: { width: 1000, height: 600 }, page: { width: 400, height: 300 } }
    expect(fitPicture(fit)).toStrictEqual({ scale: 2, left: 100, top: 0, width: 800, height: 600 })
    expect(toPagePoint({ x: 100, y: 0 }, fit)).toStrictEqual({ x: 0, y: 0 })
    expect(toPagePoint({ x: 500, y: 300 }, fit)).toStrictEqual({ x: 200, y: 150 })
    // In the bars beside the picture: not on the page.
    expect(toPagePoint({ x: 50, y: 300 }, fit)).toBeNull()
    // Same size: one to one.
    expect(toPagePoint({ x: 12, y: 34 }, { box: { width: 400, height: 300 }, page: { width: 400, height: 300 } })).toStrictEqual({ x: 12, y: 34 })
  })
})
