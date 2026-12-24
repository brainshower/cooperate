// The app's own load times (loadTimes.ts), written to its log.
import { performance } from 'node:perf_hooks'
import log from './logger'
import { createPageLoads, pageCallLine, startBusyWatch, startupLine, type StallCapture } from './loadTimes'

/** Long enough for a slow start; the line says what still isn't up. */
const STARTUP_MS = 40_000

export const pageLoads = createPageLoads(line => log.info(line))

/** Runs one call of an extension's page, and says so when it was slow. */
export async function timedPageCall<T>(extensionId: string, method: string, call: () => Promise<T>): Promise<T> {
  const started = performance.now()
  try { return await call() } finally {
    const line = pageCallLine(extensionId, method, performance.now() - started)
    if (line) log.warn(line)
  }
}

const came: { windowReady?: number; fileService?: number } = {}
export function noteStartup(step: 'windowReady' | 'fileService'): void { came[step] ??= performance.now() }

/** `stalls`: where a long stall's evidence comes from and its journal event goes (REQ-069). */
export function startLoadTimes(stalls?: StallCapture): void {
  const busy = startBusyWatch(line => log.warn(line), stalls)
  setTimeout(() => log.info(startupLine({ ...came, pages: pageLoads.summary, busy: busy.summary })), STARTUP_MS).unref?.()
}
