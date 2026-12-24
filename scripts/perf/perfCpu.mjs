/** CPU percentages over a fresh interval, independent of the HUD's sample tick. */
export function cpuInterval(previous, current) {
  const elapsed = current.sampledAt - previous.sampledAt
  if (!(elapsed > 0)) throw new Error('CPU sampler requires a fresh timestamp')
  const result = {}
  for (const proc of current.procs) {
    const before = previous.procs.find(p => p.pid === proc.pid && p.type === proc.type)
    if (!before || proc.seconds < before.seconds) continue
    const cpu = (proc.seconds - before.seconds) * 100_000 / elapsed
    result[proc.type] = Math.max(result[proc.type] ?? 0, cpu)
  }
  return result
}
