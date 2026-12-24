// =============================================================================
// switcherState — which host WebContents currently have the Ctrl+Tab switcher
// open (Phase 13 REQ-009.3). The renderer reports open/close over
// CANVAS_SWITCHER_STATE; the guest before-input-event hook asks here whether a
// focused browser or extension guest's Tab / arrows / Escape and key-ups must
// be forwarded to the host instead of reaching the page. Modelled on
// context/readoutState.ts: a boolean per window, cleared when the host dies.
// =============================================================================

const openHosts = new Set<number>()

export function setSwitcherOpen(hostWebContentsId: number, open: boolean): void {
  if (open) openHosts.add(hostWebContentsId)
  else openHosts.delete(hostWebContentsId)
}

export function isSwitcherOpen(hostWebContentsId: number | undefined): boolean {
  return hostWebContentsId !== undefined && openHosts.has(hostWebContentsId)
}

/** Tests only. */
export function resetSwitcherState(): void {
  openHosts.clear()
}
