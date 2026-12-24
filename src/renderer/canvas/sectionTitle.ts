import type { CanvasSection } from '../../shared/types'

/** The outside title's padding and border around its text, in screen pixels. */
const TITLE_CHROME = 20
/** The narrowest title, in screen pixels, so a short name is still easy to grab (sections.css). */
export const TITLE_MIN_WIDTH = 80
/** How far an inside title sits in from its section's top and left edges, in screen pixels. */
export const TITLE_INSET = 4
/** The title's height, in screen pixels (sections.css). */
const TITLE_HEIGHT = 29

/** How far below the section's top edge an inside title sits, in screen pixels: `TITLE_INSET`, less
 *  below half zoom (a title inside because another section is above it), so it still ends above
 *  the windows, which start 68 canvas units down. */
export function insideTitleTop(z: number): number {
  return Math.max(0, Math.min(TITLE_INSET, 68 * z - TITLE_HEIGHT))
}
/** The title's font (sections.css). */
const TITLE_FONT = '600 14px -apple-system, system-ui, sans-serif'
let measure: CanvasRenderingContext2D | null | undefined
/** The name's width in the title font. Where text can't be measured, a bound no 14 px glyph exceeds. */
function textWidth(name: string): number {
  if (measure === undefined) {
    try {
      measure = document.createElement('canvas').getContext('2d')
    } catch {
      measure = null
    }
    if (measure) measure.font = TITLE_FONT
  }
  return measure ? measure.measureText(name).width : 18.5 * [...name].length
}

/** Below half zoom a title sits 9 screen pixels above its section. When another section fills that
 *  space (sections that touch), the title stays inside its own section instead. */
export function titleCovered(s: CanvasSection, scene: CanvasSection[], z: number, neighbor: number) {
  const shift = Math.min(32, Math.max(0, TITLE_MIN_WIDTH - neighbor))
  const width = Math.max(
    TITLE_MIN_WIDTH,
    Math.min(Math.max(TITLE_MIN_WIDTH, Math.min(560, neighbor + shift)), TITLE_CHROME + textWidth(s.name)),
  )
  const left = s.bounds.x - shift / z,
    right = left + width / z,
    top = s.bounds.y - 38 / z
  return scene.some(
    (o) =>
      o.id !== s.id &&
      o.bounds.x < right &&
      o.bounds.x + o.bounds.w > left &&
      o.bounds.y < s.bounds.y &&
      o.bounds.y + o.bounds.h > top,
  )
}
