interface Viewport { width: number; height: number; title: number }
interface PanelBounds { left: number; right: number; top: number }

export function flagPlacement(viewport: Viewport, panel: PanelBounds | undefined, height: number) {
  const width = Math.min(460, viewport.width - 48)
  const right = viewport.width - 24 - width
  let left = (viewport.width - width) / 2
  let top = (viewport.height - height) / 2
  if (panel) {
    top = panel.top
    if (panel.right + 20 <= right) left = panel.right + 20
    else if (panel.left - 20 - width >= 24) left = panel.left - 20 - width
    else { left = right; top += 36 }
  }
  return { left, top: Math.max(viewport.title + 12, Math.min(viewport.height - 24 - height, top)) }
}
