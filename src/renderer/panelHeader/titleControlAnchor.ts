/** When a control is folded, its surface opens from the menu's visible trigger. */
export function titleControlAnchor(anchor: HTMLElement): HTMLElement {
  const controls = anchor.closest('[data-title-controls]')
  if (controls?.getAttribute('data-folded') === 'true' || anchor.closest('[data-title-overflow-only]')) {
    return controls?.parentElement?.querySelector<HTMLElement>('[data-title-overflow]') ?? anchor
  }
  return anchor
}
