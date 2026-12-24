// Test Plan: journal-improvements §3.1
import { expect, test } from 'vitest'
import { createBusyWatch, createPageLoads, fileCallLine, pageCallLine, startupLine, type StallCapture, type StallEvent } from './loadTimes'
import { createGcPauses, createRecentCalls, RECENT_CALLS_KEPT } from './stallEvidence'

/** Ticks every 100 ms from `from`, using `share` of the processor. */
function run(watch: ReturnType<typeof createBusyWatch>, clock: { at: number; cpu: number }, ms: number, share: number) {
  for (let i = 0; i < ms; i += 100) { clock.at += 100; clock.cpu += 100 * share; watch.tick(clock.at, clock.cpu) }
}

test('says how long the main process ran flat out, without one long stall, and nothing of a short burst or an ordinary load', () => {
  const lines: string[] = [], watch = createBusyWatch(line => lines.push(line)), clock = { at: 0, cpu: 0 }
  run(watch, clock, 5000, 0.3)
  run(watch, clock, 2000, 1)
  run(watch, clock, 3000, 0.1)
  expect(lines).toStrictEqual([])
  run(watch, clock, 20_000, 1)
  run(watch, clock, 2000, 0.1)
  expect(lines).toHaveLength(1)
  expect(lines[0]).toMatch(/^\[busy\] the main process ran flat out for (19|20|21)\.\d s$/)
})

test('says a stall with its length, at most once a second, and not for a timer a little late', () => {
  const lines: string[] = [], watch = createBusyWatch(line => lines.push(line))
  watch.tick(0, 0)
  watch.tick(320, 0)
  expect(lines).toStrictEqual([])
  watch.tick(5520, 0)
  expect(lines).toStrictEqual(['[stall] the main process did not answer for 5100 ms'])
  watch.tick(5920, 0); watch.tick(6320, 0); watch.tick(6420, 0); watch.tick(6520, 0)
  expect(lines[1]).toBe('[stall] the main process did not answer for 300 ms (the longest of 2)')
  expect(lines).toHaveLength(2)
  expect(watch.summary.longestStall).toBe(5100)
})

test('a file call is told of when slow or large, with its size and that it is in cloud storage, never its name', () => {
  const cloud = '/Users/someone/Library/CloudStorage/GoogleDrive-x/secret.jsonl'
  expect(fileCallLine('file.readFile', ['/w/secret.jsonl'], 499, 10)).toBeNull()
  expect(fileCallLine('file.readFile', [cloud], 4200, 65_000_000)).toBe('[file] file.readFile took 4.2 s, 65.0 MB, in cloud storage')
  expect(fileCallLine('file.writeFile', ['/w/secret.txt'], 800, 40)).toBe('[file] file.writeFile took 0.8 s')
  expect(fileCallLine('file.readBinary', ['/w/secret.mp4'], 20, 6_000_000)).toBe('[file] file.readBinary took 0.0 s, 6.0 MB')
  expect(fileCallLine('file.workspaceSearch', ['/w'], 9000, 10)).toBeNull()
  expect(fileCallLine('file.homeDirectory', [], 9000, 10)).toBeNull()
})

test('a page\'s call is told of from a second on', () => {
  expect(pageCallLine('deck', 'cate.data.read', 999)).toBeNull()
  expect(pageCallLine('deck', 'cate.data.read', 18_400)).toBe('[extension call] deck cate.data.read took 18.4 s')
})

test('an extension page tells its steps once it is ready: each once, and again for a reload', () => {
  const lines: string[] = []
  let at = 1000
  const pages = createPageLoads(line => lines.push(line), () => at)
  pages.begin('p', 'deck')
  at += 100; pages.step('p', 'address')
  at += 500; pages.step('p', 'page')
  at += 400; pages.step('p', 'attached'); pages.step('p', 'first answer')
  at += 5000; pages.step('p', 'first answer')
  at += 500; pages.ready('p')
  expect(lines).toStrictEqual(['[extension load] deck ready in 6.5 s (address 0.1 s, page 0.6 s, attached 1.0 s, first answer 1.0 s)'])
  pages.ready('p'); pages.step('p', 'page'); pages.step(null, 'page'); pages.ready(undefined)
  expect(lines).toHaveLength(1)
  pages.begin('p', 'deck'); at += 200; pages.ready('p')
  expect(lines[1]).toBe('[extension load] deck ready in 0.2 s')
  pages.begin('q', 'board'); expect(pages.waiting()).toBe(1)
  pages.closed('q'); expect(pages.waiting()).toBe(0)
  expect(pages.summary).toMatchObject({ asked: 3, ready: 2, firstAsked: 1000 })
})

test('start-up is one line, also when something isn\'t up or there are no pages', () => {
  expect(startupLine({ windowReady: 500, fileService: 5300, pages: { asked: 4, ready: 3, firstAsked: 7100, lastReady: 9200 }, busy: { longestStall: 4810.4, busy: 3200 } }))
    .toBe('[startup] window 0.5 s; file service 5.3 s; extension pages 3 of 4, asked for at 7.1 s, last ready 9.2 s; longest stall 4810 ms; flat out for 3.2 s')
  expect(startupLine({ windowReady: 500, pages: { asked: 0, ready: 0, firstAsked: 0, lastReady: 0 }, busy: { longestStall: 0, busy: 0 } }))
    .toBe('[startup] window 0.5 s; file service not yet; no extension pages; longest stall 0 ms; flat out for 0.0 s')
})

// --- What was going on in a stall (REQ-069) ---------------------------------

/** A stall capture over a made-up call list and GC pauses, on the same made-up clock as the ticks. */
function stallCapture(clock: { at: number }, gc: Array<{ start: number; ms: number }> = []) {
  const calls = createRecentCalls(() => clock.at)
  const events: StallEvent[] = [], startedAt: number[] = []
  const gcPauses = createGcPauses()
  for (const pause of gc) gcPauses.add(pause.start, pause.ms)
  const capture: StallCapture = {
    active: () => true,
    calls: (from, to) => calls.during(from, to),
    gcMs: (from, to) => gcPauses.within(from, to),
    memory: () => ({ heapMb: 412, rssMb: 1180 }),
    record: (event, at) => { events.push(event); startedAt.push(at) },
  }
  return { calls, events, startedAt, capture }
}

test('T-U-24.3.07 a blocked main process with two calls in flight writes one app.stall with both channels, the GC time and memory, and no arguments', () => {
  const clock = { at: 0 }, lines: string[] = []
  const { calls, events, startedAt, capture } = stallCapture(clock, [{ start: 1500, ms: 300 }, { start: 20_000, ms: 50 }])
  const watch = createBusyWatch(line => lines.push(line), capture)
  watch.tick(0, 0)
  clock.at = 20; calls.end(calls.begin('fixture:quick-before'))
  watch.tick(100, 0)
  clock.at = 150
  const slow = calls.begin('fixture:read-everything')
  calls.begin('fixture:wait-for-answer')
  clock.at = 2100; calls.end(slow)
  watch.tick(2500, 0)
  // One event, once a second has passed without another stall; the calls queued behind the stall
  // in that second don't push the stall's own calls out of the record.
  expect(events).toStrictEqual([])
  for (let at = 2600; at <= 3600; at += 100) {
    clock.at = at
    for (let i = 0; i < 30; i++) calls.end(calls.begin('fixture:queued-after'))
    watch.tick(at, 0)
  }
  expect(startedAt).toStrictEqual([200])
  expect(events).toStrictEqual([{
    ms: 2300,
    ipc: [
      { channel: 'fixture:wait-for-answer', ms: 2350, running: true },
      { channel: 'fixture:read-everything', ms: 1950, running: false },
    ],
    gcMs: 300, heapMb: 412, rssMb: 1180,
  }])
  // The log keeps its line; the journal event carries names and times only.
  expect(lines).toStrictEqual(['[stall] the main process did not answer for 2300 ms'])
  expect(Object.keys(events[0].ipc[0]).sort()).toStrictEqual(['channel', 'ms', 'running'])
  expect(JSON.stringify(events)).not.toContain('fixture:quick-before')
  expect(JSON.stringify(events)).not.toContain('fixture:queued-after')
})

test('T-U-24.3.08 a 500 ms stall writes no event; three stalls within a second write one; nothing is kept while capture is off', () => {
  const clock = { at: 0 }
  // Each long stall is half garbage collection.
  const { events, capture } = stallCapture(clock, [{ start: 3500, ms: 550 }, { start: 4800, ms: 700 }, { start: 6500, ms: 600 }])
  const watch = createBusyWatch(() => {}, capture)
  watch.tick(0, 0); watch.tick(600, 0)
  for (let at = 700; at <= 3000; at += 100) watch.tick(at, 0)
  expect(events).toStrictEqual([])
  // 1.1 s, 1.4 s and 1.2 s, with a moment between each.
  watch.tick(4200, 0); watch.tick(4300, 0); watch.tick(5800, 0); watch.tick(5900, 0); watch.tick(7200, 0)
  for (let at = 7300; at <= 8300; at += 100) watch.tick(at, 0)
  expect(events).toHaveLength(1)
  // The longest stall's evidence, so its GC share is of that stall alone.
  expect(events[0]).toMatchObject({ ms: 1400, stalls: 3, gcMs: 700 })
  // A stall a second later is its own event.
  watch.tick(9500, 0)
  for (let at = 9600; at <= 10_600; at += 100) watch.tick(at, 0)
  expect(events).toHaveLength(2)
  expect(events[1]).toMatchObject({ ms: 1100 })
  expect(events[1]).not.toHaveProperty('stalls')

  const off = stallCapture(clock)
  const idle = createBusyWatch(() => {}, { ...off.capture, active: () => false })
  idle.tick(0, 0); idle.tick(3000, 0)
  for (let at = 3100; at <= 5000; at += 100) idle.tick(at, 0)
  expect(off.events).toStrictEqual([])
})

test('T-U-24.3.08 the rolling call list stays bounded in count and time under 10,000 calls, and keeps at most 10 channels, longest first', () => {
  const clock = { at: 0 }
  const calls = createRecentCalls(() => clock.at)
  for (let i = 0; i < 10_000; i++) {
    clock.at = i
    const id = calls.begin(`fixture:call-${i % 50}`)
    if (i % 100 !== 0) calls.end(id)
  }
  expect(calls.held()).toBeLessThanOrEqual(RECENT_CALLS_KEPT)
  const during = calls.during(9000, 10_000)
  expect(during).toHaveLength(10)
  expect(during.map(call => call.ms)).toStrictEqual([...during.map(call => call.ms)].sort((a, b) => b - a))
  expect(during.slice(0, 2)).toStrictEqual([
    { channel: 'fixture:call-0', ms: 200, running: true },
    { channel: 'fixture:call-0', ms: 100, running: true },
  ])
  // Twenty seconds on, nothing from then is returned: finished long ago, or waiting since well before.
  clock.at = 30_000
  expect(calls.during(29_000, 30_000)).toStrictEqual([])
  for (let i = 0; i < RECENT_CALLS_KEPT; i++) calls.end(calls.begin('fixture:later'))
  expect(calls.during(0, 30_000).map(call => call.channel)).toStrictEqual(Array(10).fill('fixture:later'))
})

test('T-U-24.3.14 every stall of 250 ms or more is handed on for the slow-frame grouping, the long ones too; none while capture is off', () => {
  const clock = { at: 0 }
  const { capture, events } = stallCapture(clock)
  const stalls: Array<[number, number]> = []
  let active = true
  const watch = createBusyWatch(() => {}, { ...capture, active: () => active, stall: (at, ms) => stalls.push([at, ms]) })
  watch.tick(0, 0)
  watch.tick(100, 0)
  watch.tick(300, 0) // 100 ms late: not a stall
  watch.tick(800, 0) // 400 ms late
  watch.tick(2100, 0) // 1200 ms late: app.stall's, and handed on as well
  expect(stalls).toStrictEqual([[800, 400], [2100, 1200]])
  for (let at = 2200; at <= 3300; at += 100) watch.tick(at, 0)
  expect(events.map(event => event.ms)).toStrictEqual([1200])
  active = false
  watch.tick(3800, 0)
  expect(stalls).toHaveLength(2)
})
