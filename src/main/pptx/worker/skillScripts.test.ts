// PPTX Presentations — the cooperate-pptx skill's worked scripts run unchanged (REQ-012 AC3).
// Test Plan §4.2.9 (T-U-063).
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Presentation } from 'pptx-ts/read'
import { runOp } from './deckOps'

const skillScripts = join(__dirname, '../../../../resources/skills/cooperate-pptx/scripts')
const fixtures = join(__dirname, '../../../../e2e/fixtures/pptx')
const PRESENTATION_MAIN = 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml'
const noImage =async (): Promise<Uint8Array> => { throw new Error('no images') }

describe('cooperate-pptx worked scripts (REQ-012)', () => {
  it('T-U-063 fill-from-examples builds a 3-slide deck from brand.potx\'s examples', async () => {
    const script = await readFile(join(skillScripts, 'fill-from-examples.ts'), 'utf8')
    const result = await runOp({ deckBytes: null, fromBytes: await readFile(join(fixtures, 'brand.potx')), keepSlides: true, script, readImage: noImage })
    expect(result.slideCount).toBe(3)
    const deck = await Presentation.load(result.bytes!)
    expect(deck.slides.map(slide => slide.layout?.name)).toStrictEqual(['Title Slide', 'Title and Content', 'Title and Content'])
    expect(deck.slides[1]!.placeholder('title')?.text).toBe('What we heard')
    expect(deck.slides[0]!.text).not.toContain('Example')
    // keepSlides from a .potx: the script marks the result as a deck, so PowerPoint opens it.
    expect(deck.opc.contentTypes.contentTypeFor(deck.presentationPart.partName)).toBe(PRESENTATION_MAIN)
  })

  it('T-U-063 fill-a-list writes one paragraph per item and keeps the sample paragraph\'s look', async () => {
    const script = await readFile(join(skillScripts, 'fill-a-list.ts'), 'utf8')
    const result = await runOp({ deckBytes: null, fromBytes: await readFile(join(fixtures, 'brand.potx')), keepSlides: true, script, readImage: noImage })
    const deck = await Presentation.load(result.bytes!)
    const paragraphs = deck.slides[1]!.shapeByName('body')!.textFrame!.paragraphs
    expect(paragraphs.map(paragraph => paragraph.text)).toStrictEqual([
      'Two workshops with the product team',
      'A written spec with acceptance criteria',
      'A test plan engineering can run',
    ])
    expect(new Set(paragraphs.map(paragraph => paragraph.level)).size).toBe(1)
  })

  it('T-U-063 fill-a-list deletes sample paragraphs beyond the list rather than blanking them', async () => {
    const script = (await readFile(join(skillScripts, 'fill-a-list.ts'), 'utf8'))
      .replace(/const items = \[[\s\S]*?\]/, "const items = ['Only item']")
    const result = await runOp({ deckBytes: null, fromBytes: await readFile(join(fixtures, 'brand.potx')), keepSlides: true, script, readImage: noImage })
    const deck = await Presentation.load(result.bytes!)
    expect(deck.slides[1]!.shapeByName('body')!.textFrame!.paragraphs.map(paragraph => paragraph.text)).toStrictEqual(['Only item'])
  })

  it('T-U-063 fill-a-list fails with a clear message when slide 2 has no shape named "body"', async () => {
    const script = await readFile(join(skillScripts, 'fill-a-list.ts'), 'utf8')
    await expect(runOp({ deckBytes: null, fromBytes: null, keepSlides: false, script, readImage: noImage })).rejects.toThrow(/no slide 2/)
  })

  it('T-U-063 the reference\'s complete program runs as a pptx_run script on a new deck', async () => {
    const doc = await readFile(join(skillScripts, '../reference/writing-slides.md'), 'utf8')
    const script = /<!-- first-deck:program -->\n```ts\n([\s\S]*?)```/.exec(doc)![1]!
    const result = await runOp({ deckBytes: null, fromBytes: null, keepSlides: false, script, readImage: noImage })
    expect(result.slideCount).toBe(4)
    const deck = await Presentation.load(result.bytes!)
    expect(deck.slides[0]!.text).toContain('Quarterly summary')
  })

  it('T-U-063 add-slide-on-layout adds a slide in the layout\'s boxes', async () => {
    const script = await readFile(join(skillScripts, 'add-slide-on-layout.ts'), 'utf8')
    const result = await runOp({ deckBytes: null, fromBytes: await readFile(join(fixtures, 'brand.potx')), keepSlides: false, script, readImage: noImage })
    expect(result.slideCount).toBe(1)
    const deck = await Presentation.load(result.bytes!)
    expect(deck.slides[0]!.layout?.name).toBe('Title and Content')
    const title = deck.slides[0]!.shapes.find(shape => shape.text === 'Timeline')
    expect(title?.left).toBe(Math.round(0.6 * 914400))
  })
})
