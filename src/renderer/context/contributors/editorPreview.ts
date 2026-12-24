// =============================================================================
// editorPreview — the heading chain for a DOM selection in the rendered
// markdown preview (REQ-013 AC2): walk back from the selection's start to the
// preceding rendered h1–h6 elements, keeping the same "shallower than what is
// below" rule as the source scan, so both modes give the same chain.
// =============================================================================

import type { ContextLevel } from '../../../shared/contextCapture'
import type { HeadingMatch } from './markdownHeadings'

const HEADINGS = 'h1, h2, h3, h4, h5, h6'

/** Headings in `container` that precede `node` in document order, outermost first. */
export function previewHeadingChain(container: Element, node: Node | null): HeadingMatch[] {
  if (!node) return []
  const headings = [...container.querySelectorAll<HTMLElement>(HEADINGS)]
  const chain: HeadingMatch[] = []
  let deepest = 7
  for (let index = headings.length - 1; index >= 0; index -= 1) {
    const heading = headings[index]
    // A heading that contains the selection start counts as enclosing it.
    const precedes = heading.contains(node)
      || (heading.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
    if (!precedes) continue
    const level = Number(heading.tagName.slice(1)) as HeadingMatch['level']
    if (level >= deepest) continue
    chain.unshift({ level, text: (heading.textContent ?? '').trim(), line: index + 1 })
    deepest = level
    if (level === 1) break
  }
  return chain
}

export function previewHeadingLevels(container: Element, node: Node | null): ContextLevel[] {
  return previewHeadingChain(container, node)
    .map((heading) => ({ kind: 'heading', id: null, label: heading.text || `h${heading.level}`, level: heading.level }))
}
