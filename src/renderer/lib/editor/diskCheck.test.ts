// T-U-23.3.31 — an open editor looks at its own file, so a change the folder watch
// hears late (or never) still reaches it (Always-On Server Fixes REQ-012, GAP-046).
// Test Plan: always-on-server-fixes §4.6.2
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DISK_CHECK_MS, startDiskCheck, type DiskChange } from './diskCheck'
import type { DiskStamp } from './modelCache'

const A: DiskStamp = { size: 10, mtimeMs: 1_000 }
const B: DiskStamp = { size: 12, mtimeMs: 2_000 }

let disk: DiskStamp | 'missing' | 'denied' | 'unreachable'
let known: DiskStamp | undefined
let changes: DiskChange[]
let stats: number
let probes: number
let reachable: boolean
let stop: () => void

function start() {
  stop = startDiskCheck({
    stat: async () => { stats++; return typeof disk === 'object' ? disk : undefined },
    probe: async () => {
      probes++
      if (disk === 'unreachable') throw new Error('connection closed')
      return typeof disk === 'object' ? 'ok' : disk
    },
    knownStamp: () => known,
    reachable: () => reachable,
    onChange: change => { changes.push(change) },
  })
}

/** One look, its stat and probe settled. */
async function look() {
  await vi.advanceTimersByTimeAsync(DISK_CHECK_MS)
}

beforeEach(() => {
  vi.useFakeTimers()
  disk = A
  known = A
  changes = []
  stats = 0
  probes = 0
  reachable = true
})

afterEach(() => {
  stop()
  vi.useRealTimers()
})

describe('T-U-23.3.31 an open editor looks at its own file', () => {
  it('T-U-23.3.31 a file nobody touches is only stat-ed, never reported', async () => {
    start()
    await look(); await look(); await look()
    expect(stats).toBe(3)
    expect(changes).toStrictEqual([])
  })

  it('T-U-23.3.31 a change on disk is reported once, at the next look', async () => {
    start()
    await look()
    disk = B
    await look()
    expect(changes).toStrictEqual(['update'])
    await look()
    expect(changes, 'the same stamp again is not a new change').toStrictEqual(['update'])
  })

  it('T-U-23.3.31 a change before the first look is found against the stamp of the text the editor holds', async () => {
    disk = B
    start()
    await look()
    expect(changes).toStrictEqual(['update'])
  })

  it('T-U-23.3.31 a change the editor already holds (the watch brought it, or its own save) is not read again', async () => {
    start()
    await look()
    disk = B
    known = B
    await look()
    expect(changes).toStrictEqual([])
  })

  it('T-U-23.3.31 with no stamp known, the first look only records the file; a later change is reported', async () => {
    known = undefined
    start()
    await look()
    expect(changes).toStrictEqual([])
    disk = B
    await look()
    expect(changes).toStrictEqual(['update'])
  })

  it('T-U-23.3.31 a deleted file is reported once as deleted, and made again as created', async () => {
    start()
    await look()
    disk = 'missing'
    await look(); await look()
    expect(changes).toStrictEqual(['delete'])
    disk = B
    await look()
    expect(changes).toStrictEqual(['delete', 'create'])
  })

  it('T-U-23.3.31 a stat that fails while the server can\'t be asked reports nothing (no false delete)', async () => {
    start()
    await look()
    disk = 'unreachable'
    await look(); await look()
    expect(changes).toStrictEqual([])
    disk = A
    await look()
    expect(changes, 'back, unchanged').toStrictEqual([])
  })

  it('T-U-23.3.31 a file known gone is only probed until it is back (a stat of it would log an error at every look)', async () => {
    start()
    await look()
    disk = 'missing'
    await look()
    expect(changes).toStrictEqual(['delete'])
    const statsWhenGone = stats
    await look(); await look(); await look()
    expect(stats, 'no stat while it is gone').toBe(statsWhenGone)
    expect(probes).toBe(4)
    disk = A
    await look()
    expect(changes).toStrictEqual(['delete', 'create'])
    expect(stats).toBe(statsWhenGone + 1)
  })

  it('T-U-23.3.31 nothing is asked while the server can\'t be reached; the first look once it can finds the change', async () => {
    start()
    await look()
    reachable = false
    disk = B
    const before = { stats, probes }
    await look(); await look(); await look()
    expect({ stats, probes }).toStrictEqual(before)
    expect(changes).toStrictEqual([])
    reachable = true
    await look()
    expect(changes).toStrictEqual(['update'])
  })

  it('T-U-23.3.31 a file this computer may not read is only probed, never re-stat-ed or reported, until it can be', async () => {
    disk = 'denied'
    start()
    await look()
    expect({ stats, probes }).toStrictEqual({ stats: 1, probes: 1 })
    await look(); await look(); await look()
    expect({ stats, probes }).toStrictEqual({ stats: 1, probes: 4 })
    expect(changes).toStrictEqual([])
    disk = B
    await look()
    expect(stats).toBe(2)
    expect(changes).toStrictEqual(['update'])
  })

  it('T-U-23.3.31 a refused file that becomes readable with the text the buffer holds is read once and not reported', async () => {
    disk = 'denied'
    start()
    await look(); await look()
    disk = A
    await look(); await look()
    expect(stats).toBe(3)
    expect(changes).toStrictEqual([])
  })

  it('T-U-23.3.31 one look at a time: a slow stat is not stacked', async () => {
    let answer: (stamp: DiskStamp) => void = () => {}
    let asked = 0
    stop = startDiskCheck({
      stat: () => { asked++; return new Promise<DiskStamp>(resolve => { answer = resolve }) },
      probe: async () => 'ok',
      knownStamp: () => A,
      onChange: change => { changes.push(change) },
    })
    await look(); await look(); await look()
    expect(asked).toBe(1)
    answer(A)
    await look()
    expect(asked).toBe(2)
  })

  it('T-U-23.3.31 once stopped, it looks no more and a look in flight reports nothing', async () => {
    let answer: (stamp: DiskStamp) => void = () => {}
    stop = startDiskCheck({
      stat: () => { stats++; return new Promise<DiskStamp>(resolve => { answer = resolve }) },
      probe: async () => 'ok',
      knownStamp: () => A,
      onChange: change => { changes.push(change) },
    })
    await look()
    stop()
    answer(B)
    await look(); await look()
    expect(stats).toBe(1)
    expect(changes).toStrictEqual([])
  })
})
