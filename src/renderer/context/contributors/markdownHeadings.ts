// =============================================================================
// markdownHeadings — the enclosing ATX heading chain for a cursor line
// (REQ-012 AC5). Pure: lines in, chain out.
//
// Scans upward from the cursor line. A heading counts only when it is at a
// shallower level than every heading already collected below it (so siblings
// replace nothing above them, and `## A › ### B` is found under B). Lines
// inside fenced code blocks are ignored: fences are tracked by a forward pass
// so a scan that starts inside a block knows it.
// =============================================================================

import type { ContextLevel } from '../../../shared/contextCapture'
import { fencedLines } from '../../lib/editor/fencedLines'

export interface HeadingMatch { level: 1 | 2 | 3 | 4 | 5 | 6; text: string; line: number }

const ATX = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/
/** The heading chain enclosing `cursorLine` (1-based), outermost first. */
export function headingChainAt(lines: string[], cursorLine: number): HeadingMatch[] {
  const fenced = fencedLines(lines)
  const chain: HeadingMatch[] = []
  let deepest = 7
  for (let index = Math.min(cursorLine, lines.length) - 1; index >= 0; index -= 1) {
    if (fenced[index]) continue
    const match = ATX.exec(lines[index])
    if (!match) continue
    const level = match[1].length as HeadingMatch['level']
    if (level >= deepest) continue
    chain.unshift({ level, text: match[2].trim(), line: index + 1 })
    deepest = level
    if (level === 1) break
  }
  return chain
}

export function headingLevels(chain: HeadingMatch[]): ContextLevel[] {
  return chain.map((heading) => ({ kind: 'heading', id: null, label: heading.text || `h${heading.level}`, level: heading.level }))
}
