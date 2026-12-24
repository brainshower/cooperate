// Add a slide bound to one of the deck's layouts, placing content where that
// layout's placeholders sit. Use this when the deck or template has no example
// slide for the layout (appendSlides does not take placeholder positions by itself).
//
// Run with: pptx_run { path: "Proposal.pptx", script }   (an existing deck)
// or:       pptx_run { path: "New.pptx", from: "Brand/Template.potx", script }
//
// Expected result: one more slide, on "Title and Content", with a title and
// three bullets placed in the layout's title and body boxes.
export default async function ({ deck, PptxTs }) {
  const layoutName = 'Title and Content'
  const layout = deck.masters().flatMap(master => master.layouts).find(item => item.name === layoutName)
  if (!layout) throw new Error(`No layout named "${layoutName}". Layouts: ${deck.layouts().map(item => item.name).join(', ')}`)

  // The layout's placeholder boxes, in inches (the read side uses EMU).
  const EMU_PER_INCH = 914400
  const box = (type: string) => {
    const ph = layout.placeholders.find(item => item.type === type)
    if (!ph || ph.left == null || ph.top == null || ph.width == null || ph.height == null) return undefined
    return { x: ph.left / EMU_PER_INCH, y: ph.top / EMU_PER_INCH, w: ph.width / EMU_PER_INCH, h: ph.height / EMU_PER_INCH }
  }

  // The generator's slide size must equal the deck's.
  const size = deck.slideSize
  if (!size) throw new Error('The deck declares no slide size.')
  const generator = new PptxTs()
  generator.defineLayout({ name: 'DECK', width: size.widthIn, height: size.heightIn })
  generator.layout = 'DECK'

  const slide = generator.addSlide()
  const title = box('title')
  if (title) slide.addText('Timeline', { ...title, fontSize: 28, bold: true })
  const body = box('body')
  if (body) {
    slide.addText([
      { text: 'Discovery workshops', options: { bullet: true, breakLine: true } },
      { text: 'Written spec with acceptance criteria', options: { bullet: true, breakLine: true } },
      { text: 'Build in two checkpoints', options: { bullet: true } },
    ], { ...body, fontSize: 18 })
  }

  // Await every async call: an un-awaited failure fails the whole run.
  await deck.appendSlides(generator, { layout: layoutName })
  return { slides: deck.slides.length }
}
