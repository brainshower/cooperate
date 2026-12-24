import type { Size } from '../../shared/types'
import { measurePanelContentSize, readPanelFitMeasurement, usePanelContentSizes, type PanelGuest } from './panelContentSize'

const SHRINK_TIMEOUT_MS = 2000
const LAYOUT_DELAY_MS = 35
const SEARCH_STEP = 4

/** Probe the live guest with the canvas window fixed. Return only a size that fits both axes. */
export async function shrinkCanvasPanel(
  frame: HTMLElement, guest: PanelGuest, panelId: string, size: Size, minimum: Size, isCurrent: () => boolean,
): Promise<{ size: Size; verify: boolean } | null> {
  const deadline = Date.now() + SHRINK_TIMEOUT_MS
  const original = { width: guest.clientWidth, height: guest.clientHeight }
  const baseline = await readPanelFitMeasurement(guest, SHRINK_TIMEOUT_MS)
  if (!baseline || !isCurrent()) return null

  // The report is an absolute viewport size and also works for an extension
  // that draws its contents without a measurable scroll area.
  const report = guest.hasAttribute('data-extension-panel-id') && usePanelContentSizes.getState()[panelId]
  if (baseline.size === null && report) {
    const target = measurePanelContentSize(frame, guest, report, size)
    if (!target || target.width > size.width || target.height > size.height) return null
    return { size: {
      width: Math.min(size.width, Math.max(minimum.width, target.width)),
      height: Math.min(size.height, Math.max(minimum.height, target.height)),
    }, verify: false }
  }

  if (!baseline.fits || !baseline.viewport) return null
  const viewport = baseline.viewport
  const measuredScrollArea = baseline.size !== null
  const scale = guest.currentCSSZoom / frame.currentCSSZoom
  if (!Number.isFinite(scale) || scale <= 0) return null

  const style = guest.style
  const dimensions = ['width', 'height'] as const
  const originalStyles = dimensions.map(axis => [axis, style.getPropertyValue(axis), style.getPropertyPriority(axis)] as const)
  const best = { ...size }

  async function probe(candidate: Size): Promise<boolean | null> {
    // A percentage-sized webview can round down by one more CSS pixel than
    // an explicitly sized probe at a fractional on-screen scale.
    const width = candidate.width === size.width ? original.width
      : original.width - Math.ceil((size.width - candidate.width) / scale) - 1
    const height = candidate.height === size.height ? original.height
      : original.height - Math.ceil((size.height - candidate.height) / scale) - 1
    if (width <= 0 || height <= 0 || !isCurrent()) return null
    style.setProperty('width', `${width}px`)
    style.setProperty('height', `${height}px`)
    const expected = {
      width: Math.round(viewport.width * width / original.width),
      height: Math.round(viewport.height * height / original.height),
    }
    for (let attempt = 0; attempt < 2 && Date.now() < deadline; attempt++) {
      await new Promise(resolve => setTimeout(resolve, LAYOUT_DELAY_MS))
      if (!isCurrent()) return null
      const reply = await readPanelFitMeasurement(guest, deadline - Date.now())
      if (!reply?.viewport || !isCurrent()) return null
      if (Math.abs(reply.viewport.width - expected.width) <= 1 &&
          Math.abs(reply.viewport.height - expected.height) <= 1) {
        return measuredScrollArea && reply.size === null ? null : reply.fits
      }
    }
    return null
  }

  try {
    for (const axis of dimensions) {
      const floor = Math.ceil(minimum[axis])
      let upper = best[axis]
      if (floor >= upper || Date.now() >= deadline) continue
      const floorFits = await probe({ ...best, [axis]: floor })
      if (floorFits === null) return null
      if (floorFits) {
        best[axis] = floor
        continue
      }

      let lower = floor
      while (upper - lower > SEARCH_STEP && Date.now() < deadline) {
        const midpoint = floor + Math.floor((lower + (upper - lower) / 2 - floor) / SEARCH_STEP) * SEARCH_STEP
        const candidate = Math.max(lower + SEARCH_STEP, midpoint)
        const fits = await probe({ ...best, [axis]: candidate })
        if (fits === null) return null
        if (fits) upper = candidate
        else lower = candidate
      }
      best[axis] = upper
    }
    return isCurrent() ? { size: best, verify: true } : null
  } finally {
    for (const [axis, value, priority] of originalStyles) style.setProperty(axis, value, priority)
  }
}
