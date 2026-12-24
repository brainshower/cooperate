// =============================================================================
// readoutState — which host WebContents currently show a floating readout
// (REQ-025 AC3, GAP-002). The renderer reports open/close over IPC; the guest
// before-input-event hook asks here whether a plain Escape in a browser or
// extension guest should close the readout instead of reaching the page.
// Nothing about the capture itself is held (INV-01): a boolean per window.
// =============================================================================

const openHosts = new Set<number>()

export function setReadoutOpen(hostWebContentsId: number, open: boolean): void {
  if (open) openHosts.add(hostWebContentsId)
  else openHosts.delete(hostWebContentsId)
}

export function isReadoutOpen(hostWebContentsId: number | undefined): boolean {
  return hostWebContentsId !== undefined && openHosts.has(hostWebContentsId)
}

/** Tests only. */
export function resetReadoutState(): void {
  openHosts.clear()
}
