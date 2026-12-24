import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { ProfileContext } from './profileLane'
import { bounded } from './telemetry'
import { parseProfilePs, observedProcesses, waitForProcessExit, waitForStableProcesses } from '../../scripts/profile/processes.mjs'
const exec = promisify(execFile)
export async function processObservation(f: ProfileContext, tracked: string[] = []) {
  const reported = await bounded(f.app.evaluate(({ app }) => app.getAppMetrics().map(p => p.pid)))
  const { stdout } = await exec('ps', ['-axo', 'pid=,ppid=,lstart=,etime=,comm='], { timeout: 1000, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } })
  const rows = parseProfilePs(stdout)
  if (!rows.length) throw new Error('Process observation unavailable: ps returned no parseable rows')
  return observedProcesses(rows, f.app.process().pid!, reported, tracked)
}
export async function observeCycleExit(f: ProfileContext, baseline: any[], beforeClose: any[], closedAt: number) {
  return f.capture('process exit observation', () => waitForProcessExit(baseline, beforeClose, (tracked: string[]) => processObservation(f, tracked), { closedAt }), 20_000)
}
export async function settleStartup(f: ProfileContext, ready: () => Promise<boolean>, onObservation: () => Promise<unknown> = async () => {}) {
  return f.capture('startup settling', () => waitForStableProcesses(async () => { const rows = await processObservation(f); await onObservation(); return rows }, () => bounded(ready())), 20_000)
}
