import type { Size } from './types'

function isScrollable(style: CSSStyleDeclaration): boolean {
  return [style.overflowX, style.overflowY].some(value => value === 'auto' || value === 'scroll')
}

function findPrimaryScrollArea(): HTMLElement | undefined {
  const marked = document.querySelector<HTMLElement>('[data-fit-content]')
  if (marked) return marked
  const main = [...document.querySelectorAll<HTMLElement>('main, [role="main"]')].find(element => {
    const rect = element.getBoundingClientRect()
    return rect.width >= innerWidth / 2 && rect.height >= innerHeight / 2 && isScrollable(getComputedStyle(element))
  })
  if (main) return main

  // Look for a single outer scroll area covering most of the panel. A note
  // within that area may have its own scrollbar, which belongs to the note.
  const candidates = new Set<HTMLElement>()
  for (const y of [innerHeight / 3, innerHeight * 2 / 3]) {
    for (const hit of document.elementsFromPoint(innerWidth / 2, y)) {
      for (let element: Element | null = hit; element && element !== document.body; element = element.parentElement) {
        if (!(element instanceof HTMLElement)) continue
        const rect = element.getBoundingClientRect()
        if (rect.width >= innerWidth * 0.75 && rect.height >= innerHeight / 2 && isScrollable(getComputedStyle(element))) {
          candidates.add(element)
        }
      }
    }
  }
  const outer = [...candidates].filter(element => ![...candidates].some(other => other !== element && other.contains(element)))
  return outer.length === 1 ? outer[0] : undefined
}

/** Return the extra space needed by a scroll area in its CSS pixels. */
export function measureScrollOverflow(element: Element, page = false): Size {
  return measureScrollArea(element, page).overflow
}

function measureScrollArea(element: Element, page: boolean) {
  const style = getComputedStyle(element)
  const cssPixels = (value: string) => Number.parseFloat(value) || 0
  const axis = (dimension: 'width' | 'height') => {
    const horizontal = dimension === 'width'
    const overflow = horizontal ? style.overflowX : style.overflowY
    const otherOverflow = horizontal ? style.overflowY : style.overflowX
    const client = horizontal ? element.clientWidth : element.clientHeight
    const scroll = horizontal ? element.scrollWidth : element.scrollHeight
    const cap = horizontal ? style.maxWidth : style.maxHeight
    const inline = element instanceof HTMLElement ? element.style[dimension] : ''
    if (page ? overflow === 'hidden' || overflow === 'clip' :
      !['auto', 'scroll'].includes(overflow) || inline.endsWith('px') ||
      (cap.endsWith('px') && cssPixels(cap) <= client)) return { extra: 0, raw: 0, forced: false }

    const raw = Math.max(0, scroll - client)
    const borders = horizontal ? cssPixels(style.borderLeftWidth) + cssPixels(style.borderRightWidth)
      : cssPixels(style.borderTopWidth) + cssPixels(style.borderBottomWidth)
    const full = page ? (horizontal ? innerWidth : innerHeight) :
      (element instanceof HTMLElement ? (horizontal ? element.offsetWidth : element.offsetHeight) - borders : client)
    const gutter = otherOverflow === 'scroll' || style.scrollbarGutter.includes('stable') ? 0 : Math.max(0, Math.round(full - client))
    return { raw, extra: Math.max(0, raw - gutter), forced: overflow === 'scroll' }
  }

  const width = axis('width')
  const height = axis('height')
  const fits = !width.raw && !height.raw && !width.forced && !height.forced
  let overflow = { width: width.extra, height: height.extra }
  if (!width.extra && !height.extra && width.raw && height.raw) {
    // Two auto scrollbars can keep each other visible. Free the smaller axis first.
    overflow = width.raw <= height.raw ? { width: width.raw, height: 0 } : { width: 0, height: height.raw }
  }
  return { overflow, fits }
}

/** Return the extra viewport space needed, or null if there is no identifiable scroll area. */
export function measurePanelOverflow(): Size | null {
  return measurePanelFit().size
}

export interface PanelFitMeasurement {
  size: Size | null
  viewport: Size
  fits: boolean | null
}

/** Report overflow and whether this particular viewport fits both axes. */
export function measurePanelFit(): PanelFitMeasurement {
  const root = document.scrollingElement
  const primary = findPrimaryScrollArea()
  const viewport = { width: innerWidth, height: innerHeight }
  const page = root && measureScrollArea(root, true)
  const pageOverflow = page?.overflow
  if (!primary) {
    const style = root && getComputedStyle(root)
    const clipped = style && [style.overflowX, style.overflowY].every(value => value === 'hidden' || value === 'clip')
    return {
      size: pageOverflow && (pageOverflow.width || pageOverflow.height) ? pageOverflow : null,
      viewport,
      fits: clipped ? null : page?.fits ?? null,
    }
  }
  const area = measureScrollArea(primary, false)
  return { viewport, fits: area.fits && (page?.fits ?? true), size: {
    width: Math.max(area.overflow.width, pageOverflow?.width ?? 0),
    height: Math.max(area.overflow.height, pageOverflow?.height ?? 0),
  } }
}
