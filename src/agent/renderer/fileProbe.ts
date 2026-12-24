type ProbeResult = Awaited<ReturnType<Window['electronAPI']['fsProbe']>>

const inFlight = new Map<string, Promise<ProbeResult>>()

export function probeFile(path: string, workspaceId?: string): Promise<ProbeResult> {
  const key = `${workspaceId ?? ''}:${path}`
  const existing = inFlight.get(key)
  if (existing) return existing
  const probe = window.electronAPI.fsProbe(path, workspaceId)
  inFlight.set(key, probe)
  const clear = () => {
    if (inFlight.get(key) === probe) inFlight.delete(key)
  }
  void probe.then(clear, clear)
  return probe
}
