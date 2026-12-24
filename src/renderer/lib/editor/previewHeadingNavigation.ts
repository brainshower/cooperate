import { parseDocumentHeadings, stripMarkdownInlineFormatting, type HeadingTextModel } from './parseDocumentHeadings'

/** Match parser and rendered text using the parser's formatting equivalence.
 * Strip to a fixed point so already-parsed text is safe to normalise again.
 * Keep punctuation and spaces distinct (in particular, Set-up versus Set up). */
export function normaliseHeadingText(text: string): string {
  let normalised = text.trim()
  for (;;) {
    const next = stripMarkdownInlineFormatting(normalised)
    if (next === normalised) return normalised
    normalised = next
  }
}

export interface PreviewCursorEditor {
  revealLineInCenter(lineNumber: number): void
  setPosition(position: { lineNumber: number; column: number }): void
}

export function renderedHeadingText(element: HTMLElement): string {
  const clone = element.cloneNode(true) as HTMLElement
  clone.querySelectorAll('img').forEach((image) => image.replaceWith(document.createTextNode(image.alt)))
  return clone.textContent?.trim() ?? ''
}

export function previewHeadingElements(container: HTMLElement | null): HTMLElement[] {
  return Array.from(container?.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6') ?? [])
}

export function findPreviewHeading(
  container: HTMLElement | null,
  headingText: string,
  occurrenceIndex = 0,
): HTMLElement | null {
  return previewHeadingElements(container)
    .filter((heading) => normaliseHeadingText(renderedHeadingText(heading)) === normaliseHeadingText(headingText))[occurrenceIndex] ?? null
}

export function sourceLineForHeading(
  model: HeadingTextModel | null,
  headingText: string,
  occurrenceIndex = 0,
): number | null {
  if (!model) return null
  const renderedText = normaliseHeadingText(headingText)
  return parseDocumentHeadings(model, 6)
    .filter((heading) => normaliseHeadingText(heading.text) === renderedText)[occurrenceIndex]?.line ?? null
}

/** Read once when Preview → Source is clicked. Deliberately no scroll listener
 * or observer: the current viewport is the only state this transition needs. */
export function headingAtPreviewTop(container: HTMLElement | null, tolerance = 4): HTMLElement | null {
  if (!container) return null
  const top = container.getBoundingClientRect().top
  return previewHeadingElements(container)
    .filter((heading) => heading.getBoundingClientRect().top <= top + tolerance)
    .at(-1) ?? null
}

export function renderedHeadingOccurrence(container: HTMLElement | null, target: HTMLElement): number {
  const text = normaliseHeadingText(renderedHeadingText(target))
  let occurrence = 0
  for (const heading of previewHeadingElements(container)) {
    if (heading === target) break
    if (normaliseHeadingText(renderedHeadingText(heading)) === text) occurrence += 1
  }
  return occurrence
}

/** Scroll → select rendered text → move/reveal hidden Monaco cursor, in that order. */
export function navigatePreviewHeading(
  container: HTMLElement | null,
  model: HeadingTextModel | null,
  editor: PreviewCursorEditor | null,
  headingText: string,
  occurrenceIndex = 0,
): HTMLElement | null {
  const target = findPreviewHeading(container, headingText, occurrenceIndex)
  if (!target) return null
  target.scrollIntoView({ behavior: 'smooth', block: 'start' })
  const selection = window.getSelection()
  const range = document.createRange()
  range.selectNodeContents(target)
  selection?.removeAllRanges()
  selection?.addRange(range)
  const line = sourceLineForHeading(model, headingText, occurrenceIndex)
  if (line && editor) {
    editor.setPosition({ lineNumber: line, column: 1 })
    editor.revealLineInCenter(line)
  }
  return target
}
