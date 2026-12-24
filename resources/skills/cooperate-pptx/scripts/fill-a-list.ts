// Fill a placeholder with a list: one paragraph per item.
//
// Run with: pptx_run { path: "Proposal.pptx", script } on a deck whose slide 2
// has a body placeholder named "body" (check the names in pptx_outline).
//
// Templates often ship a body placeholder with a single sample paragraph.
// `shape.text = 'a\nb'` puts everything in one paragraph (a `\n` doesn't split
// it), so the script clones the first paragraph once per extra item, which keeps
// its level, bullet and run formatting, then sets each paragraph's text.
// Sample paragraphs beyond the list are deleted, not blanked: a blank paragraph
// still takes a line and leaves a gap.
//
// Expected result: slide 2's body holds three paragraphs, one per item.
export default async function ({ deck, log }) {
  const items = [
    'Two workshops with the product team',
    'A written spec with acceptance criteria',
    'A test plan engineering can run',
  ]

  const slide = deck.slides[1]
  if (!slide) throw new Error('The deck has no slide 2.')
  // Look a placeholder up by its shape name, not its id: ids change when a slide is cloned.
  const body = slide.shapeByName('body')
  const frame = body?.textFrame
  if (!body || !frame) throw new Error('Slide 2 has no shape named "body" with text.')

  const first = frame.paragraphs[0]!.element_
  // Add paragraphs until there is one per item, each a copy of the first.
  while (frame.paragraphs.length < items.length) {
    const last = frame.paragraphs[frame.paragraphs.length - 1]!.element_
    last.parentNode!.insertBefore(first.cloneNode(true), last.nextSibling)
  }
  // Delete leftover sample paragraphs.
  for (const extra of frame.paragraphs.slice(items.length)) extra.element_.parentNode!.removeChild(extra.element_)

  // paragraph.text keeps the paragraph's level, bullet and first run's look.
  frame.paragraphs.forEach((paragraph, i) => { paragraph.text = items[i]! })
  // XML edits are saved only after markDirty().
  body.markDirty()

  log(`${frame.paragraphs.length} paragraphs`)
  return { paragraphs: frame.paragraphs.length }
}
