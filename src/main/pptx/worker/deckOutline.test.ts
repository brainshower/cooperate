// PPTX Presentations REQ-005: the deck outline (§7.1). Test Plan §4.2.2 (T-U-022,
// T-U-024, T-U-025). Real pptx-ts on decks built in the test.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PptxTs } from 'pptx-ts'
import { Presentation } from 'pptx-ts/read'
import { outlineOp } from './deckOps'

const FIXTURES = join(__dirname, '../../../../e2e/fixtures/pptx')
const logo = `image/png;base64,${readFileSync(join(FIXTURES, 'logo.png')).toString('base64')}`

/** One slide with a placeholder, a group of two, a table, a picture and notes. */
async function richDeck(): Promise<Uint8Array> {
  const pptx = new PptxTs()
  pptx.layout = 'LAYOUT_16x9'
  pptx.defineSlideMaster({
    title: 'Content',
    objects: [{ placeholder: { options: { name: 'title', type: 'title', x: 0.5, y: 0.25, w: 9, h: 0.75 }, text: '' } }],
  })
  const slide = pptx.addSlide({ masterTitle: 'Content' })
  slide.addText('Quarterly results', { placeholder: 'title' })
  slide.addGroup([
    { text: { text: 'Left box', options: { x: 0.5, y: 1.2, w: 2, h: 1 } } },
    { text: { text: 'Right box', options: { x: 3, y: 1.2, w: 2, h: 1 } } },
  ], { objectName: 'Pair' })
  slide.addTable([[{ text: 'Region' }, { text: 'Sales' }], [{ text: 'North' }, { text: '12' }]], { x: 0.5, y: 2.5, w: 4.333, h: 1 })
  slide.addImage({ data: logo, x: 6.123, y: 2.5, w: 1, h: 1, objectName: 'Logo' })
  slide.addNotes('Lead with the north.')
  return pptx.toBytes() as Promise<Uint8Array>
}

describe('deck outline shape (REQ-005, §7.1)', () => {
  it('T-U-022 gives placeholders, group children, table text with tabs, pictures and notes, in inches rounded to 0.01', async () => {
    const outline = await outlineOp(await richDeck(), 'rich.pptx')
    const slide = outline.slides[0]!
    expect(slide.layout).toBe('Content')
    expect(slide.notes).toBe('Lead with the north.')

    const title = slide.shapes.find(shape => shape.text === 'Quarterly results')!
    expect(title).toMatchObject({ kind: 'text', placeholder: { type: 'title' } })

    const group = slide.shapes.find(shape => shape.kind === 'group')!
    expect(group.children!.map(child => child.text)).toStrictEqual(['Left box', 'Right box'])
    expect(group.children![1]).toMatchObject({ x: 3, y: 1.2, w: 2, h: 1 })

    const table = slide.shapes.find(shape => shape.kind === 'table')!
    expect(table.text).toBe('Region\tSales\nNorth\t12')
    expect(table.w).toBe(4.33)

    const picture = slide.shapes.find(shape => shape.kind === 'picture')!
    expect(picture).toMatchObject({ x: 6.12, w: 1, text: null })
  })

  it('T-U-024 a template with no slides gives empty slides and filled layouts', async () => {
    const brand = readFileSync(join(FIXTURES, 'brand.potx'))
    const shell = await (await Presentation.fromTemplate(new Uint8Array(brand))).save()
    const outline = await outlineOp(shell, 'Shell.pptx')
    expect(outline.slides).toStrictEqual([])
    expect(outline.slideCount).toBe(0)
    expect(outline.layouts.map(layout => layout.name)).toStrictEqual(expect.arrayContaining(['Title Slide', 'Title and Content']))
    expect(outline.layouts.find(layout => layout.name === 'Title Slide')!.placeholders.map(ph => ph.type)).toStrictEqual(expect.arrayContaining(['title']))
  })

  it('T-U-025 two masters with a layout of the same name list both, each with its master index', async () => {
    // pptx-ts writes one master per deck; a slide imported from another deck brings
    // that deck's master with it, so the result has two masters each with "Agenda".
    const deckWithAgenda = async (color: string, theme: string) => {
      const pptx = new PptxTs()
      pptx.theme = { headFontFace: theme }
      pptx.defineSlideMaster({ title: 'Agenda', background: { color }, objects: [{ rect: { x: 0, y: 0, w: 10, h: 0.3, fill: { color } } }] })
      pptx.addSlide({ masterTitle: 'Agenda' }).addText(`On ${color}`, { x: 1, y: 1, w: 6, h: 1 })
      return Presentation.load(await pptx.toBytes() as Uint8Array)
    }
    const deck = await deckWithAgenda('FFFFFF', 'Arial')
    deck.importSlide(await deckWithAgenda('000000', 'Georgia'), 0)
    expect(deck.masters()).toHaveLength(2)
    const outline = await outlineOp(await deck.save(), 'two.pptx')
    const agendas = outline.layouts.filter(layout => layout.name === 'Agenda')
    expect(agendas.map(layout => layout.master).sort()).toStrictEqual([0, 1])
    expect(outline.slides.map(slide => slide.layout)).toStrictEqual(['Agenda', 'Agenda'])
  })
})
