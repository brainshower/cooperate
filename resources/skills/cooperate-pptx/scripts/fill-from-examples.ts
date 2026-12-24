// Build a deck from a template's example slides (the preferred way: every new
// slide keeps its layout's look exactly).
//
// Run with: pptx_run { path: "Proposal.pptx", from: "Brand/Template.potx", keepSlides: true, script }
// keepSlides brings the template's example slides along; the script clones the
// right example for each new slide, fills its placeholders, then removes the
// original examples.
//
// Expected result on a template whose examples use the layouts "Title Slide"
// and "Title and Content": a 3-slide deck (cover, then two content slides).
export default async function ({ deck, log }) {
  const examples = deck.slides.length
  const exampleFor = (layout: string): number => {
    const index = deck.slides.findIndex((slide, i) => i < examples && slide.layout?.name === layout)
    if (index < 0) {
      const known = deck.slides.slice(0, examples).map(slide => slide.layout?.name).join(', ')
      throw new Error(`No example slide uses the layout "${layout}". Example slides use: ${known}`)
    }
    return index
  }

  const plan = [
    { layout: 'Title Slide', title: 'Olympus proposal', body: 'Planorama Design · November 2026' },
    { layout: 'Title and Content', title: 'What we heard', body: 'Requirements exist, but engineering cannot test against them.' },
    { layout: 'Title and Content', title: 'Our approach', body: 'Two workshops, then a written spec with acceptance criteria.' },
  ]

  for (const item of plan) {
    const slide = deck.cloneSlide(exampleFor(item.layout), { at: deck.slides.length })
    // Set text on the placeholder so it keeps the layout's formatting.
    const title = slide.placeholder('title') ?? slide.placeholder('ctrTitle')
    if (title) title.text = item.title
    const body = slide.placeholder('body') ?? slide.placeholder('subTitle')
    if (body) body.text = item.body
  }

  // Remove the template's own example slides (highest index first).
  for (let i = examples - 1; i >= 0; i--) deck.removeSlide(i)
  log(`${deck.slides.length} slides`)
  return { slides: deck.slides.length }
}
