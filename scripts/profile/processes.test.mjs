import { it, expect } from 'vitest'
import { parseProfilePs, processIdentity, waitForProcessExit, waitForStableProcesses } from './processes.mjs'
const proc = (pid, startTime = 'birth-1') => ({ pid, ppid: 1, startTime, ageSeconds: 10, command: 'pi' })
function clock(rows) {
  let time = 0, index = 0
  return { now: () => time, sleep: async ms => { time += ms }, read: async () => rows[Math.min(index++, rows.length - 1)], timeoutMs: 1500, intervalMs: 500 }
}
it('parses process birth/age and preserves missing ages', () => {
  expect(parseProfilePs('12 1 Fri Oct  9 21:44:03 2026 01-02:03:04 /bin/pi')[0]).toMatchObject({ pid: 12, startTime: 'Fri Oct 9 21:44:03 2026', ageSeconds: 93784, command: 'pi' })
  expect(parseProfilePs('12 1 - - /bin/pi')[0]).toMatchObject({ startTime: null, ageSeconds: null })
  expect(processIdentity(proc(12, 'old'))).not.toBe(processIdentity(proc(12, 'new')))
})
it('excludes shared baseline services and records delayed reaping', async () => {
  const shared = proc(2), child = proc(3)
  const c = clock([[shared, child], [shared, child], [shared]])
  const result = await waitForProcessExit([shared], [shared, child], c.read, c)
  expect(result).toMatchObject({ timedOut: false, waitedMs: 1000, survivors: [] })
  expect(result.processes).toHaveLength(1)
  expect(result.processes[0]).toMatchObject({ pid: 3, exitLatencyMs: 1000, command: 'pi' })
})
it('records survivors, newly observed post-close processes and unknown ages', async () => {
  const child = { ...proc(3), ageSeconds: null }, later = proc(4)
  const c = clock([[child], [child, later]])
  const result = await waitForProcessExit([], [child], c.read, c)
  expect(result).toMatchObject({ timedOut: true, waitedMs: 1500 })
  expect(result.survivors).toHaveLength(2)
  expect(result.survivors[0]).toMatchObject({ ageSeconds: null, timeSinceCloseMs: 1500, exitLatencyMs: null })
})
it('handles PID reuse without waiting for a pre-existing identity', async () => {
  const old = proc(3, 'old'), child = proc(3, 'new')
  const c = clock([[child], []])
  expect((await waitForProcessExit([old], [child], c.read, c)).processes[0]).toMatchObject({ startTime: 'new', exitLatencyMs: 500 })
})
it('starts steady-state only after three identical identities and readiness', async () => {
  const c = clock([[proc(2)], [proc(3)], [proc(3)], [proc(3)]])
  const result = await waitForStableProcesses(c.read, async () => true, c)
  expect(result).toMatchObject({ settled: true, waitedMs: 1500 })
  expect(result.observations).toHaveLength(4)
})
it('does not silently accept unready or changing startup', async () => {
  const c = clock([[proc(2)]])
  expect(await waitForStableProcesses(c.read, async () => false, c)).toMatchObject({ settled: false, waitedMs: 1500 })
  const d = clock([[proc(2)], [proc(3)], [proc(2)], [proc(3)]])
  expect((await waitForStableProcesses(d.read, async () => true, d)).settled).toBe(false)
})

it('checks tracked identities against the full table after reparenting', async () => {
  const { observedProcesses } = await import('./processes.mjs')
  const child = { ...proc(3), ppid: 100 }
  const orphan = { ...child, ppid: 1 }
  const c = clock([[orphan], [orphan]])
  const result = await waitForProcessExit([], [child], async tracked => observedProcesses(await c.read(), 100, [], tracked), c)
  expect(result.survivors).toHaveLength(1)
  expect(result.survivors[0].exitLatencyMs).toBeNull()
  expect(observedProcesses([{ ...orphan, startTime: 'reused' }], 100, [], [processIdentity(child)])).toStrictEqual([])
})
it('includes close-to-poll delay in exit latency', async () => {
  const c = clock([[]])
  await c.sleep(700)
  expect((await waitForProcessExit([], [proc(3)], c.read, { ...c, closedAt: 0 })).processes[0].exitLatencyMs).toBe(700)
})
it('rejects a third stable observation that finishes after the deadline', async () => {
  const c = clock([[proc(2)]])
  const ready = async () => { await c.sleep(200); return true }
  expect(await waitForStableProcesses(c.read, ready, c)).toMatchObject({ settled: false, waitedMs: 1600 })
})
