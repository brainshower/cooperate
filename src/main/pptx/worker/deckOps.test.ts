// PPTX Presentations — deck worker operations (REQ-005, REQ-006, REQ-007).
// Test Plan §4.2.2–§4.2.4. Real pptx-ts on decks built in the test.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { unzipSync } from 'fflate'
import { PptxTs } from 'pptx-ts'
import { Presentation } from 'pptx-ts/read'
import { outlineOp, runOp, htmlOp, PRESENTATION_MAIN, TEMPLATE_MAIN } from './deckOps'

async function deckWith(titles: string[], options: { hidden?: number[] } = {}): Promise<Uint8Array> {
  const pptx = new PptxTs()
  titles.forEach((title, i) => {
    const slide = pptx.addSlide()
    slide.addText(title, { x: 1, y: 1, w: 8, h: 1, objectName: `Title ${i + 1}` })
    if (options.hidden?.includes(i + 1)) slide.hidden = true
    slide.addNotes(`notes ${i + 1}`)
  })
  return pptx.toBytes() as Promise<Uint8Array>
}

const FIXTURES = join(__dirname, '../../../../e2e/fixtures/pptx')
const brandPotx = () => new Uint8Array(readFileSync(join(FIXTURES, 'brand.potx')))
const mainType = (bytes: Uint8Array): string | undefined => {
  const types = new TextDecoder().decode(unzipSync(bytes)['[Content_Types].xml']!)
  return /PartName="\/ppt\/presentation\.xml" ContentType="([^"]+)"/.exec(types)?.[1]
}

const noImage = async (): Promise<Uint8Array> => { throw new Error('no images in this test') }
const run = (script: string, deckBytes: Uint8Array | null, extra: { fromBytes?: Uint8Array; keepSlides?: boolean } = {}) =>
  runOp({ deckBytes, fromBytes: extra.fromBytes ?? null, keepSlides: extra.keepSlides ?? false, script, readImage: noImage })

describe('deck outline (REQ-005)', () => {
  it('T-U-022 gives slides, shapes in inches, notes and layouts', async () => {
    const outline = await outlineOp(await deckWith(['Alpha', 'Beta']), 'deck.pptx')
    expect(outline.slideCount).toBe(2)
    expect(outline.slideSize).toStrictEqual({ width: 10, height: 5.63 })
    expect(outline.slides[0]!.notes).toBe('notes 1')
    const shape = outline.slides[0]!.shapes.find(s => s.text === 'Alpha')!
    expect(shape).toMatchObject({ kind: 'text', x: 1, y: 1, w: 8, h: 1 })
    expect(outline.layouts.length).toBeGreaterThan(0)
    expect(Object.keys(outline.theme.colors)).toContain('accent1')
  })

  it('T-U-023 pages 20 slides at a time with a cursor', async () => {
    const titles = Array.from({ length: 45 }, (_v, i) => `S${i + 1}`)
    const bytes = await deckWith(titles)
    const first = await outlineOp(bytes, 'd.pptx')
    expect(first.slides.map(s => s.slide)).toStrictEqual(Array.from({ length: 20 }, (_v, i) => i + 1))
    expect(first.nextCursor).toBe('20')
    const third = await outlineOp(bytes, 'd.pptx', '40')
    expect(third.slides.map(s => s.slide)).toStrictEqual([41, 42, 43, 44, 45])
    expect(third.nextCursor).toBeUndefined()
    expect(third.layouts).toHaveLength(first.layouts.length)
  })

  it('T-U-026 refuses bytes that are not a deck without throwing a raw error', async () => {
    await expect(outlineOp(new Uint8Array([1, 2, 3, 4]), 'x.pptx')).rejects.toMatchObject({ code: 'pptx/not-a-deck' })
  })
})

describe('creating a deck (REQ-006)', () => {
  it('T-U-027 starts blank at 16:9 with the script\'s slides', async () => {
    const result = await run('export default ({ deck, PptxTs }) => { const g = new PptxTs(); g.addSlide().addText("Hi", { x: 1, y: 1, w: 4, h: 1 }); return deck.appendSlides(g, { layout: deck.layouts()[0].name }) }', null)
    expect(result.created).toBe(true)
    expect(result.slideCount).toBe(1)
    const deck = await Presentation.load(result.bytes!)
    expect(deck.slideSize?.widthIn).toBeCloseTo(10, 1)
    expect(deck.slideSize?.heightIn).toBeCloseTo(5.625, 2)
  })

  it('T-U-028 from a template keeps its layouts and drops its slides', async () => {
    const template = await deckWith(['Example A', 'Example B'])
    const result = await run('export default () => {}', null, { fromBytes: template })
    expect(result.slideCount).toBe(0)
    const deck = await Presentation.load(result.bytes!)
    expect(deck.layouts()).toHaveLength((await Presentation.load(template)).layouts().length)
  })

  it('T-U-029 keepSlides keeps the starting slides', async () => {
    const result = await run('export default () => {}', null, { fromBytes: await deckWith(['A', 'B', 'C']), keepSlides: true })
    expect(result.slideCount).toBe(3)
  })
})

describe('script runs (REQ-007)', () => {
  it('T-U-032 a title change keeps every other part byte for byte', async () => {
    const before = await deckWith(['One', 'Two', 'Three'])
    const result = await run('export default ({ deck }) => { deck.slides[1].shapes.find(s => s.text === "Two").text = "Second" }', before)
    const a = unzipSync(before)
    const b = unzipSync(result.bytes!)
    const changed = Object.keys(b).filter(name => {
      const x = a[name], y = b[name]
      return !x || x.length !== y!.length || x.some((v, i) => v !== y![i])
    })
    expect(changed).toStrictEqual(['ppt/slides/slide2.xml'])
    expect(result.changedSlides).toStrictEqual([2])
  })

  it('T-U-033 names added slides and counts removed ones', async () => {
    const added = await run('export default ({ deck }) => { deck.cloneSlide(0, { at: 3 }) }', await deckWith(['A', 'B', 'C']))
    expect(added.changedSlides).toStrictEqual([4])
    const removed = await run('export default ({ deck }) => { deck.removeSlide(2) }', await deckWith(['A', 'B', 'C']))
    expect(removed.removedSlides).toBe(1)
    expect(removed.changedSlides).toStrictEqual([])
  })

  it('T-U-033 names slides that moved: a copy of slide 3 put first moves A and B down', async () => {
    const moved = await run('export default ({ deck }) => { deck.cloneSlide(2, { at: 0 }); deck.removeSlide(3) }', await deckWith(['A', 'B', 'C']))
    expect(moved.slideCount).toBe(3)
    // Slide 1 is the new copy; A and B each moved one place down.
    expect(moved.changedSlides).toStrictEqual([1, 2, 3])
    expect(moved.removedSlides).toBe(1)
  })

  it('T-U-033 an edit that touches no slide part (only notes) is still written, with no slide named', async () => {
    const before = await deckWith(['A', 'B'])
    const result = await run('export default ({ deck }) => { deck.slides[1].addNotes("Say this slowly") }', before)
    expect(result.bytes).not.toBeNull()
    expect(result.changedSlides).toStrictEqual([])
    const written = await Presentation.load(result.bytes!)
    expect(written.slides[1]!.notesText).toBe('Say this slowly')
  })

  it('T-U-037 a throwing script gives pptx/script-error with the library code', async () => {
    const failure = run('export default async ({ deck, PptxTs }) => { await deck.appendSlides(new PptxTs(), { layout: "Nope" }) }', await deckWith(['A']))
    await expect(failure).rejects.toMatchObject({ code: 'pptx/script-error' })
    await expect(failure).rejects.toThrow(/layout\/not-found/)
  })

  it('T-U-037 an un-awaited call that rejects fails the run instead of saving', async () => {
    let floating: unknown
    const onRejection = (reason: unknown) => { floating = reason }
    process.on('unhandledRejection', onRejection)
    try {
      const failure = runOp({ deckBytes: await deckWith(['A']), fromBytes: null, keepSlides: false, readImage: noImage, floatingRejection: () => floating,
        script: 'export default ({ deck, PptxTs }) => { deck.appendSlides(new PptxTs(), { layout: "Nope" }) }' })
      await expect(failure).rejects.toMatchObject({ code: 'pptx/script-error' })
      await expect(failure).rejects.toThrow(/didn't await/)
    } finally {
      process.off('unhandledRejection', onRejection)
    }
  })

  it('T-U-040 a script that changes nothing writes nothing', async () => {
    const result = await run('export default ({ deck, log }) => { log(deck.slides.length) }', await deckWith(['A']))
    expect(result.bytes).toBeNull()
    expect(result.changedSlides).toStrictEqual([])
    expect(result.log).toStrictEqual(['1'])
  })
})

describe('deck content types (REQ-006, REQ-007)', () => {
  it('T-U-080 keepSlides from a .potx writes a .pptx whose main part is a presentation, not a template', async () => {
    expect(mainType(brandPotx())).toBe(TEMPLATE_MAIN)
    const result = await run('export default () => {}', null, { fromBytes: brandPotx(), keepSlides: true })
    expect(mainType(result.bytes!)).toBe(PRESENTATION_MAIN)
    expect(result.slideCount).toBe(2)
  })

  it('T-U-080 a .pptx an earlier run left typed as a template is repaired by the next run, even one that changes nothing else', async () => {
    const broken = await (await Presentation.load(brandPotx())).save()
    expect(mainType(broken)).toBe(TEMPLATE_MAIN)
    const result = await run('export default () => {}', broken)
    expect(result.bytes).not.toBeNull()
    expect(mainType(result.bytes!)).toBe(PRESENTATION_MAIN)
  })

  it('T-U-080 a deck already typed as a presentation is left byte-identical by a script that changes nothing', async () => {
    const result = await run('export default () => {}', await deckWith(['A']))
    expect(result.bytes).toBeNull()
  })

  it('T-U-081 a part content type the script assigns is saved, not silently dropped', async () => {
    const script = `export default ({ deck }) => {
      deck.opc.part('/ppt/presentation.xml').contentType = '${PRESENTATION_MAIN}'
    }`
    const result = await run(script, await (await Presentation.load(brandPotx())).save())
    expect(mainType(result.bytes!)).toBe(PRESENTATION_MAIN)
  })

  it('T-U-081 a script that types the main part as a template fails with pptx/main-type-mismatch and writes nothing', async () => {
    const script = `export default ({ deck }) => { deck.opc.contentTypes.ensureRegistered('/ppt/presentation.xml', '${TEMPLATE_MAIN}') }`
    await expect(run(script, await deckWith(['A']))).rejects.toMatchObject({ code: 'pptx/main-type-mismatch' })
    const assigned = `export default ({ deck }) => { deck.presentationPart.contentType = '${TEMPLATE_MAIN}' }`
    await expect(run(assigned, await deckWith(['A']))).rejects.toMatchObject({ code: 'pptx/main-type-mismatch', message: expect.stringContaining('nothing was written') })
  })
})

describe('deck html for rendering (REQ-008)', () => {
  it('is script-free and reports hidden slides and size', async () => {
    const html = await htmlOp(await deckWith(['A', 'B'], { hidden: [2] }))
    expect(html.html).not.toMatch(/<script/i)
    expect(html.html).toContain('data-pxh-slide="2"')
    expect(html.hidden).toStrictEqual([false, true])
    expect(html.slideCount).toBe(2)
  })

  it('T-U-082 each slide\'s clip paths have ids of their own, and each slide refers only to its own', async () => {
    const png = readFileSync(join(FIXTURES, 'logo.png')).toString('base64')
    const pptx = new PptxTs()
    for (const y of [0.5, 2]) pptx.addSlide().addImage({ data: `image/png;base64,${png}`, x: 1, y, w: 2, h: 2 })
    const { html } = await htmlOp(await pptx.toBytes() as Uint8Array)
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map(m => m[1]!)
    expect(ids.length).toBeGreaterThanOrEqual(2)
    expect(new Set(ids).size).toBe(ids.length)
    for (const slide of [1, 2]) {
      const section = new RegExp(`data-pxh-slide="${slide}"[^>]*>([\\s\\S]*?)</section>`).exec(html)![1]!
      const refs = [...section.matchAll(/url\(#([^)]+)\)/g)].map(m => m[1]!)
      expect(refs.length).toBeGreaterThan(0)
      for (const ref of refs) {
        expect(ref.startsWith(`pxh-s${slide}-`)).toBe(true)
        expect(section).toContain(`id="${ref}"`)
      }
    }
  })
})
