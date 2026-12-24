import path from 'node:path'
import { descendants } from './stats.mjs'
export const processIdentity = p => `${p.pid}:${p.startTime ?? 'unknown'}`
export function observedProcesses(rows, root, reported, tracked = []) {
  const identities = new Set(tracked)
  const discovered = new Set(descendants(rows, root, reported).map(processIdentity))
  return rows.filter(p => discovered.has(processIdentity(p)) || identities.has(processIdentity(p)))
}
export function parseProfilePs(text) {
  return text.trim().split('\n').flatMap(line => {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(-|\w{3}\s+\w{3}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})\s+(\S+)\s+(.+)$/)
    if (!m) return []
    const elapsed = m[4].match(/^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/)
    const ageSeconds = elapsed ? Number(elapsed[1] ?? 0) * 86400 + Number(elapsed[2] ?? 0) * 3600 + Number(elapsed[3]) * 60 + Number(elapsed[4]) : null
    return [{ pid: Number(m[1]), ppid: Number(m[2]), startTime: m[3] === '-' ? null : m[3].replace(/\s+/g, ' '), ageSeconds, command: path.basename(m[5]) }]
  })
}
const defaults = { now: () => performance.now(), sleep: ms => new Promise(resolve => setTimeout(resolve, ms)), timeoutMs: 15000, intervalMs: 500 }
export async function waitForProcessExit(baseline, beforeClose, read, options = {}) {
  const { now, sleep, timeoutMs, intervalMs } = { ...defaults, ...options }
  const began = options.closedAt ?? now(), preexisting = new Set(baseline.map(processIdentity)), candidates = new Map(), observations = []
  const remember = (rows, elapsedMs) => {
    for (const p of rows) {
      const identity = processIdentity(p)
      if (preexisting.has(identity)) continue
      const old = candidates.get(identity)
      candidates.set(identity, { ...old, ...p, identity, firstObservedAfterCloseMs: old?.firstObservedAfterCloseMs ?? elapsedMs, exitLatencyMs: old?.exitLatencyMs ?? null })
    }
  }
  remember(beforeClose, 0)
  while (true) {
    const processes = await read([...candidates.keys()]), elapsedMs = now() - began
    const present = new Set(processes.map(processIdentity))
    remember(processes, elapsedMs)
    observations.push({ elapsedMs, processes })
    for (const [id, p] of candidates) if (!present.has(id) && p.exitLatencyMs === null) p.exitLatencyMs = elapsedMs
    const survivors = [...candidates.values()].filter(p => present.has(p.identity)).map(p => ({ ...p, timeSinceCloseMs: elapsedMs }))
    if (!survivors.length || elapsedMs >= timeoutMs) return { waitedMs: elapsedMs, timedOut: survivors.length > 0, baseline, beforeClose, observations, processes: [...candidates.values()], survivors, attribution: 'First observed during this cycle; not proven panel ownership. Missing start time weakens PID-reuse detection.' }
    await sleep(Math.min(intervalMs, timeoutMs - elapsedMs))
  }
}
export async function waitForStableProcesses(read, ready, options = {}) {
  const { now, sleep, timeoutMs, intervalMs } = { ...defaults, ...options }
  const began = now(), observations = []
  let previous = null, consecutive = 0
  while (true) {
    const processes = await read(), workloadReady = await ready(), elapsedMs = now() - began
    const identity = JSON.stringify(processes.map(processIdentity).sort())
    consecutive = workloadReady ? identity === previous ? consecutive + 1 : 1 : 0
    previous = identity
    observations.push({ elapsedMs, processes, workloadReady, consecutive })
    if (consecutive >= 3 || elapsedMs >= timeoutMs) return { settled: consecutive >= 3 && elapsedMs <= timeoutMs, waitedMs: elapsedMs, observations }
    await sleep(Math.min(intervalMs, timeoutMs - elapsedMs))
  }
}
