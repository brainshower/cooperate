import type { Point, Rect, Size } from '../../../../shared/types'

const overlaps = (a: Rect, b: Rect) => a.origin.x < b.origin.x + b.size.width && a.origin.x + a.size.width > b.origin.x
  && a.origin.y < b.origin.y + b.size.height && a.origin.y + a.size.height > b.origin.y

export function toolBadgePlacement(window: Rect, sizes: Size[], viewport: Rect, obstacles: Rect[], zoom: number) {
  const gap = 26 / zoom
  const { x, y } = window.origin
  const { width, height } = window.size
  const centre = { x: x + width / 2, y: y + height / 2 }
  const reach = Math.max(30 / zoom, ...sizes.map(size => size.width))
  const total = sizes.reduce((sum, size) => sum + size.height + gap, -gap)
  const rows = (side: 'right' | 'left' | 'below' | 'above') => {
    let nextY = side === 'right' || side === 'left' ? centre.y - total / 2
      : side === 'below' ? y + height + reach : y - reach - total
    return sizes.map(size => {
      const origin: Point = {
        x: side === 'right' ? x + width + reach : side === 'left' ? x - reach - size.width : centre.x - size.width / 2,
        y: nextY,
      }
      nextY += size.height + gap
      return { origin, size }
    })
  }
  for (const side of ['right', 'left', 'below', 'above'] as const) {
    const badges = rows(side)
    if (badges.every(rect => rect.origin.x >= viewport.origin.x && rect.origin.y >= viewport.origin.y
      && rect.origin.x + rect.size.width <= viewport.origin.x + viewport.size.width
      && rect.origin.y + rect.size.height <= viewport.origin.y + viewport.size.height
      && !obstacles.some(other => overlaps(rect, other)))) return { side, badges }
  }
  const right = viewport.origin.x + viewport.size.width
  const bottom = viewport.origin.y + viewport.size.height
  return { side: 'floating' as const, badges: rows('right').map(rect => ({ ...rect, origin: {
    x: Math.max(viewport.origin.x, Math.min(rect.origin.x, right - rect.size.width - 8 / zoom)),
    y: Math.max(viewport.origin.y, Math.min(rect.origin.y, bottom - rect.size.height - 8 / zoom)),
  } })) }
}
