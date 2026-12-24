// A workspace runtime's CPU time and memory for `app.perf` (REQ-074 AC1), asked over the
// optional `process.usage` contract feature. A runtime that doesn't list it is never asked.
import { Methods } from '../../runtime/protocol'
import type { ProcessReading } from './processSamples'

export const PROCESS_USAGE_FEATURE = 'process.usage'
/** How long one runtime's answer is waited for; a slow one is left out of that line. */
export const PROCESS_USAGE_TIMEOUT_MS = 1_500

export interface UsageClient { id: string; features?: readonly string[]; call(method: string, params: unknown[], opts: { timeoutMs?: number }): Promise<unknown> }

let source: () => UsageClient[] = () => []

/** The main entry names the connected runtimes here (the runtime manager imports the
 *  journal, so the journal doesn't import it). */
export function provideRuntimeClients(clients: () => UsageClient[]): void { source = clients }

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0

export async function readRuntimeUsage(clients: UsageClient[] = source()): Promise<ProcessReading[]> {
  const asked = clients.filter(client => client.features?.includes(PROCESS_USAGE_FEATURE))
  const answers = await Promise.all(asked.map(client => client.call(Methods.processUsage, [], { timeoutMs: PROCESS_USAGE_TIMEOUT_MS }).catch(() => null)))
  const read: ProcessReading[] = []
  answers.forEach((answer, i) => {
    const usage = answer as { cpuSeconds?: unknown; rssMb?: unknown; heapMb?: unknown } | null
    if (!usage || !finite(usage.cpuSeconds) || !finite(usage.rssMb)) return
    read.push({ key: `runtime:${asked[i].id}`, type: 'runtime', cpuSeconds: usage.cpuSeconds, rssMb: usage.rssMb, ...(finite(usage.heapMb) ? { heapMb: usage.heapMb } : {}) })
  })
  return read
}
