/** Stop and close are separate outcomes; a canceled close must not masquerade as success. */
export async function terminateAndClose<T>(deps: {
  hosts(): Promise<string[]>
  check(panelId: string, preflight: boolean): Promise<{ code: string; message: string } | undefined>
  terminate(): Promise<T>
  close(panelId: string): Promise<unknown>
}) {
  const panels = [...new Set(await deps.hosts())]
  for (const panelId of panels) {
    const denied = await deps.check(panelId, true)
    if (denied) return { ...denied, ok: false, panelId }
  }
  const result = await deps.terminate()
  const panelsClosed: string[] = []
  const hostPanelsKept: Array<{ panelId: string; reason: string }> = []
  for (const panelId of panels) {
    try {
      const denied = await deps.check(panelId, false)
      if (denied?.code === 'no-such-panel') continue // Removed while termination was in flight.
      if (denied) { hostPanelsKept.push({ panelId, reason: denied.code }); continue }
      const response = await deps.close(panelId) as { ok?: boolean; error?: string; code?: string; closed?: boolean } | undefined
      if (response?.error || response?.ok === false || response?.closed === false) {
        hostPanelsKept.push({ panelId, reason: response.code ?? response.error ?? 'close-cancelled' })
      } else panelsClosed.push(panelId)
    } catch (error) {
      hostPanelsKept.push({ panelId, reason: error instanceof Error ? error.message : String(error) })
    }
  }
  return { ...result, panelsClosed, hostPanelsKept }
}
