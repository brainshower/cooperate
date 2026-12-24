// Test Plan: journal-improvements §3.1
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JournalInput } from './envelope'
import {
  createSlowFrames, FRAME_GROUP_GAP_MS, FRAME_GROUP_SPAN_MS, PERF_FRAMES_KEPT, RECENT_FRAMES_MS, SLOW_FRAME_EVENTS_PER_HOUR, type FrameReport,
} from './slowFrames'

const START = Date.parse('2026-12-17T10:00:00.000Z')
const board = { file: 'src/renderer/synthetic/Board.tsx', fn: 'layoutCards', ms: 300 }
const store = { file: 'src/renderer/synthetic/store.ts', fn: 'applyPatch', ms: 40 }

function setup(active = { on: true }) {
  const recorded: JournalInput[] = []
  const slow: Array<[string, number]> = []
  let next = 0
  const frames = createSlowFrames({
    active: () => active.on,
    record: event => { recorded.push(event); return `evt_01A260F8120074458F6D0358${String(next++).padStart(2, '0')}` },
    onSlow: (process, at) => slow.push([process, at]),
  })
  const frame = (ms: number, extra: Partial<FrameReport> = {}): FrameReport => ({ at: Date.now(), ms, scripts: [board, store], ...extra })
  return { frames, recorded, slow, frame, active }
}

beforeEach(() => { vi.useFakeTimers({ now: START }) })
afterEach(() => { vi.useRealTimers() })

describe('slow frames', () => {
  it('T-U-24.3.14 slow frames within 2 s of each other make one app.slowframe with the longest frame\'s scripts, layout time and panel types', () => {
    const { frames, recorded, frame } = setup()
    frames.window('window:7', [frame(240, { layoutMs: 10, scripts: [store] })], { editor: 1 })
    vi.advanceTimersByTime(1500)
    frames.window('window:7', [frame(520, { layoutMs: 140 })], { editor: 2, terminal: 1 })
    vi.advanceTimersByTime(1900)
    frames.window('window:7', [frame(210, { scripts: [] })], { editor: 2 })
    expect(recorded).toHaveLength(0)
    vi.advanceTimersByTime(FRAME_GROUP_GAP_MS)
    expect(recorded).toStrictEqual([{ kind: 'app.slowframe', srcTs: new Date(START).toISOString(), data: {
      process: 'window', frames: 3, totalMs: 970, longestMs: 520, layoutMs: 140, scripts: [board, store], panels: { editor: 2, terminal: 1 },
    } }])
  })

  it('T-U-24.3.14 frames further apart than 2 s are separate events, each window is grouped on its own, and scripts are the longest five', () => {
    const { frames, recorded, frame } = setup()
    const many = Array.from({ length: 7 }, (_, i) => ({ file: `src/renderer/synthetic/part${i}.ts`, fn: `step${i}`, ms: 10 + i }))
    frames.window('window:7', [frame(300, { scripts: many })])
    frames.window('window:8', [frame(250)])
    vi.advanceTimersByTime(FRAME_GROUP_GAP_MS + 500)
    frames.window('window:7', [frame(260)])
    vi.advanceTimersByTime(FRAME_GROUP_GAP_MS)
    expect(recorded.map(event => event.data?.frames)).toStrictEqual([1, 1, 1])
    const first = recorded[0].data as { scripts: Array<{ fn: string }>; panels?: unknown }
    expect(first.scripts.map(script => script.fn)).toStrictEqual(['step6', 'step5', 'step4', 'step3', 'step2'])
    expect(first).not.toHaveProperty('panels')
  })

  it('T-U-24.3.14 a window that never stops stuttering still writes an event every 10 s, within the hourly cap', () => {
    const { frames, recorded, frame } = setup()
    for (let t = 0; t < 25_000; t += 500) { frames.window('window:7', [frame(220)]); vi.advanceTimersByTime(500) }
    vi.advanceTimersByTime(FRAME_GROUP_GAP_MS)
    expect(recorded).toHaveLength(3)
    expect(Math.max(...recorded.map(event => (event.data as { frames: number }).frames))).toBeLessThanOrEqual(FRAME_GROUP_SPAN_MS / 500 + 1)
    // An hour of it: no more than the cap.
    for (let t = 0; t < 3_600_000; t += 500) { frames.window('window:7', [frame(220)]); vi.advanceTimersByTime(500) }
    vi.advanceTimersByTime(FRAME_GROUP_GAP_MS)
    const inLastHour = recorded.filter(event => Date.parse(event.srcTs!) >= Date.now() - 3_600_000)
    expect(inLastHour.length).toBeLessThanOrEqual(SLOW_FRAME_EVENTS_PER_HOUR)
  })

  it('T-U-24.3.14 main-process stalls of 250 ms to 1 s adding up to 1 s are recorded; fewer are not; a stall of a second is app.stall\'s', () => {
    const { frames, recorded, slow } = setup()
    frames.mainStall(Date.now(), 400); vi.advanceTimersByTime(800)
    frames.mainStall(Date.now(), 420); vi.advanceTimersByTime(900)
    frames.mainStall(Date.now(), 300)
    vi.advanceTimersByTime(FRAME_GROUP_GAP_MS)
    expect(recorded).toStrictEqual([{ kind: 'app.slowframe', srcTs: new Date(START).toISOString(), data: { process: 'main', frames: 3, totalMs: 1120, longestMs: 420, scripts: [] } }])
    vi.advanceTimersByTime(10_000)
    frames.mainStall(Date.now(), 400); vi.advanceTimersByTime(500)
    frames.mainStall(Date.now(), 500)
    frames.mainStall(Date.now(), 1400)
    vi.advanceTimersByTime(FRAME_GROUP_GAP_MS)
    expect(recorded).toHaveLength(1)
    // Each stall still counts towards a profile.
    expect(slow.filter(([process]) => process === 'main')).toHaveLength(6)
    expect(frames.recent().frames.filter(entry => entry.process === 'main').map(entry => entry.ms)).toStrictEqual([400, 420, 300, 400, 500, 1400])
  })

  it('T-U-24.3.14 with capture off nothing is recorded or kept, and no timer runs', () => {
    const { frames, recorded, slow, frame, active } = setup({ on: false })
    frames.window('window:7', [frame(900)])
    frames.mainStall(Date.now(), 600)
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(FRAME_GROUP_GAP_MS * 3)
    expect(recorded).toStrictEqual([])
    expect(slow).toStrictEqual([])
    expect(frames.recent()).toStrictEqual({ frames: [], dropped: 0 })
    // Turned off with a group open: the group and its timer go.
    active.on = true
    frames.window('window:7', [frame(900)])
    expect(vi.getTimerCount()).toBe(1)
    active.on = false
    frames.clear()
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(FRAME_GROUP_GAP_MS * 3)
    expect(recorded).toStrictEqual([])
    expect(frames.recent().frames).toStrictEqual([])
  })

  it('T-U-24.3.14 a frame report that is not slow, or not a number, is ignored', () => {
    const { frames, recorded, frame } = setup()
    frames.window('window:7', [frame(120), frame(Number.NaN), frame(-5)])
    vi.advanceTimersByTime(FRAME_GROUP_GAP_MS * 2)
    expect(recorded).toStrictEqual([])
  })

  it('T-U-24.3.19 the last minute of frames and stalls is kept for a flag, bounded, with their age', () => {
    const { frames, frame } = setup()
    frames.window('window:7', [frame(700, { layoutMs: 90 })])
    vi.advanceTimersByTime(RECENT_FRAMES_MS - 1000)
    frames.mainStall(Date.now(), 300)
    expect(frames.recent()).toStrictEqual({ dropped: 0, frames: [
      { ago: RECENT_FRAMES_MS - 1000, process: 'window', ms: 700, layoutMs: 90, file: board.file, fn: board.fn },
      { ago: 0, process: 'main', ms: 300 },
    ] })
    vi.advanceTimersByTime(2000)
    expect(frames.recent().frames).toStrictEqual([{ ago: 2000, process: 'main', ms: 300 }])
    for (let i = 0; i < PERF_FRAMES_KEPT + 15; i++) frames.mainStall(Date.now(), 260)
    const { frames: kept, dropped } = frames.recent()
    expect(kept).toHaveLength(PERF_FRAMES_KEPT)
    expect(dropped).toBe(16)
  })

  it('T-U-24.3.15 each slow frame or stall is reported for the profile trigger, and the event recorded for it is its cause', () => {
    const { frames, slow, frame } = setup()
    frames.window('window:7', [frame(300), frame(260)])
    expect(slow).toStrictEqual([['window:7', START], ['window:7', START]])
    vi.advanceTimersByTime(FRAME_GROUP_GAP_MS)
    expect(frames.causeAt('window:7', START)).toBe('evt_01A260F8120074458F6D035800')
    expect(frames.causeAt('window:8', START)).toBeUndefined()
    frames.noteRecorded('main', START + 5000, START + 6200, 'evt_01A260F8120074458F6D035899')
    expect(frames.causeAt('main', START + 6000)).toBe('evt_01A260F8120074458F6D035899')
    expect(frames.causeAt('main', START + 9000)).toBeUndefined()
  })
})
