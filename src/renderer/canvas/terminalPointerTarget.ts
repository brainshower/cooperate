export function terminalBodyAtPress(target: HTMLElement, x: number, y: number): HTMLElement | null {
  const overlay = target.closest('[data-unfocused-overlay]')
  const hit = overlay
    ? target.ownerDocument.elementsFromPoint(x, y).find(element => element !== overlay)
    : target
  if (overlay && hit?.closest('[data-node-id]') !== overlay.closest('[data-node-id]')) return null
  return hit?.closest<HTMLElement>('[data-filedrop="terminal"]') ?? null
}
