// Test Plan: journal-improvements §3.1
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BATCH_MS, createSlowFrameReporter, FRAMES_PER_BATCH, installSlowFrameReporting, type LoafEntry, type ReportedFrame,
} from './slowFrameReporter'

const BUNDLE = 'file:///synthetic/dist/renderer/assets/index-CYDDHqBo.js'

function observer() {
  let feed: ((entries: LoafEntry[]) => void) | undefined
  const state = { observing: 0, disconnected: 0 }
  const observe = (onEntries: (entries: LoafEntry[]) => void) => {
    state.observing++
    feed = onEntries
    return { disconnect: () => { state.disconnected++; feed = undefined } }
  }
  return { observe, state, emit: (entries: LoafEntry[]) => feed?.(entries) }
}

const entry = (startTime: number, duration: number, scripts: LoafEntry['scripts'] = []): LoafEntry => ({ startTime, duration, scripts })

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('slow-frame reporting', () => {
  it('T-U-24.3.14 a frame of 200 ms or more is reported with its length, forced layout time, five longest scripts and the panel types on screen, batched', () => {
    const sent: ReportedFrame[][] = []
    const { observe, emit } = observer()
    const reporter = createSlowFrameReporter({ send: frames => sent.push(frames), observe, panels: () => ({ kanban: 1 }), timeOrigin: 1_000_000 })
    reporter.start()
    const scripts = Array.from({ length: 7 }, (_, i) => ({
      duration: 10 * (i + 1), sourceURL: BUNDLE, sourceFunctionName: `step${i}`, sourceCharPosition: 100 + i, forcedStyleAndLayoutDuration: 5,
      invoker: 'https://video.example/x.js', invokerType: 'classic-script',
    }))
    scripts.push({ duration: 50, sourceURL: BUNDLE, sourceFunctionName: '', sourceCharPosition: 9, invoker: 'DIV.onclick', invokerType: 'event-listener', forcedStyleAndLayoutDuration: 0 })
    emit([entry(500, 320, scripts), entry(900, 120, scripts), entry(1200, 200)])
    expect(sent).toStrictEqual([])
    vi.advanceTimersByTime(BATCH_MS)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toStrictEqual([
      { at: 1_000_500, ms: 320, layoutMs: 35, panels: { kanban: 1 }, scripts: [
        { url: BUNDLE, fn: 'step6', char: 106, ms: 70 }, { url: BUNDLE, fn: 'step5', char: 105, ms: 60 },
        { url: BUNDLE, fn: 'step4', char: 104, ms: 50 }, { url: BUNDLE, fn: 'DIV.onclick', char: 9, ms: 50 }, { url: BUNDLE, fn: 'step3', char: 103, ms: 40 },
      ] },
      { at: 1_001_200, ms: 200, panels: { kanban: 1 }, scripts: [] },
    ])
  })

  it('T-U-24.3.14 a burst of slow frames goes in batches of at most 20, one send each, and pending frames are bounded', () => {
    const sent: ReportedFrame[][] = []
    const { observe, emit } = observer()
    const reporter = createSlowFrameReporter({ send: frames => sent.push(frames), observe, timeOrigin: 0 })
    reporter.start()
    emit(Array.from({ length: 200 }, (_, i) => entry(i * 300, 250)))
    vi.advanceTimersByTime(BATCH_MS * 10)
    expect(sent.every(batch => batch.length <= FRAMES_PER_BATCH)).toBe(true)
    expect(sent.flat().length).toBeLessThanOrEqual(60)
    expect(sent.flat().at(-1)?.at).toBe(199 * 300)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('T-U-24.3.14 stopped, it observes nothing, sends nothing and leaves no timer', () => {
    const sent: ReportedFrame[][] = []
    const { observe, emit, state } = observer()
    const reporter = createSlowFrameReporter({ send: frames => sent.push(frames), observe, timeOrigin: 0 })
    expect(state.observing).toBe(0)
    reporter.start()
    emit([entry(0, 400)])
    reporter.stop()
    expect(state.disconnected).toBe(1)
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(BATCH_MS * 2)
    expect(sent).toStrictEqual([])
    expect(reporter.running).toBe(false)
    // Where long-animation-frame reports aren't available, starting does nothing.
    const none = createSlowFrameReporter({ send: frames => sent.push(frames), observe: () => undefined })
    none.start()
    expect(none.running).toBe(false)
  })

  it('T-U-24.3.14 reporting follows capture: on while it records, off when it is turned off', async () => {
    let status: ((value: string) => void) | undefined
    const sent: ReportedFrame[][] = []
    const { observe, emit, state } = observer()
    const stop = installSlowFrameReporting({
      captureSlowFrames: frames => sent.push(frames),
      captureGet: async () => ({ status: 'off' }),
      onCaptureStatusChanged: callback => { status = callback; return () => { status = undefined } },
    }, { observe, timeOrigin: 0 })
    await vi.advanceTimersByTimeAsync(0)
    expect(state.observing).toBe(0)
    status?.('recording')
    expect(state.observing).toBe(1)
    emit([entry(0, 300)])
    vi.advanceTimersByTime(BATCH_MS)
    expect(sent).toHaveLength(1)
    status?.('off')
    expect(state.disconnected).toBe(1)
    stop()
    expect(status).toBeUndefined()
  })
})
