import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { PptxTs } from 'pptx-ts'
import { beforeAll, describe, expect, it } from 'vitest'
import { htmlOp, runOp } from './deckOps'
import type { PackageFiles } from './changedSlides'
import { validateDeck } from './validateDeck'

const SLIDE = 'ppt/slides/slide1.xml'
const SLIDE_RELS = 'ppt/slides/_rels/slide1.xml.rels'
const PRESENTATION = 'ppt/presentation.xml'
const FIXTURES = join(__dirname, '../../../../e2e/fixtures/pptx')
const noImage = async () => { throw new Error('No image expected') }
let original: PackageFiles

function edit(part: string, before: string | RegExp, after: string): PackageFiles {
  const xml = strFromU8(original[part]!)
  const changed = xml.replace(before, after)
  expect(changed).not.toBe(xml)
  return { ...original, [part]: strToU8(changed) }
}

beforeAll(async () => {
  const pptx = new PptxTs()
  pptx.addSlide().addText('Inherited text', { objectName: 'Left Content', x: 1, y: 2, w: 5, h: 4 })
  pptx.addSlide().addText('Second slide', { x: 1, y: 2, w: 5, h: 4 })
  original = unzipSync(await pptx.toBytes())
})

describe('PowerPoint output validator', () => {
  it.each([
    ['incomplete transform', SLIDE, /<a:xfrm>\s*<a:off x="914400"[\s\S]*?<\/a:xfrm>/, '<a:xfrm><a:ext cy="2377440"/></a:xfrm>', 'pptx/xfrm-incomplete'],
    ['offset without an x', SLIDE, /<a:off x="914400" y="1828800"\s*\/>/, '<a:off y="1828800"/>', 'pptx/xfrm-incomplete'],
    ['negative extent', SLIDE, 'cx="4572000"', 'cx="-1"', 'pptx/xfrm-negative-extent'],
    ['out-of-order paragraph properties', SLIDE, '<a:p>', '<a:p><a:pPr><a:buNone/><a:spcAft><a:spcPts val="50"/></a:spcAft></a:pPr>', 'pptx/xml-child-order'],
    ['out-of-order shape properties', SLIDE, '</p:spPr>', '<a:ln/><a:solidFill><a:srgbClr val="000000"/></a:solidFill></p:spPr>', 'pptx/xml-child-order'],
    ['out-of-order run properties', SLIDE, /<a:rPr\b[^>]*(?:\/>|>[\s\S]*?<\/a:rPr>)/, '<a:rPr><a:cs typeface="Calibri"/><a:latin typeface="Calibri"/></a:rPr>', 'pptx/xml-child-order'],
    ['duplicate drawing ids', SLIDE, /<p:cNvPr id="\d+" name="Left Content"/, '<p:cNvPr id="1" name="Left Content"', 'pptx/shape-id-duplicate'],
    ['dangling relationship id', SLIDE, '<p:txBody>', '<p:txBody r:id="noSuchLink">', 'pptx/relationship-unresolved'],
    ['dangling embedded relationship id', SLIDE, '<p:txBody>', '<p:txBody r:embed="noSuchImage">', 'pptx/relationship-unresolved'],
    ['dangling relationship target', SLIDE_RELS, '../slideLayouts/slideLayout1.xml', '../slideLayouts/gone.xml', 'pptx/relationship-target-missing'],
    ['non-resolving slide relationship', PRESENTATION, /(<p:sldId id="256" r:id=")[^"]+/, '$1missing', 'pptx/slide-relationship-invalid'],
    ['duplicate slide ids', PRESENTATION, '<p:sldId id="257"', '<p:sldId id="256"', 'pptx/slide-id-duplicate'],
    ['empty text body', SLIDE, /<a:p>[\s\S]*?<\/a:p>/, '', 'pptx/text-body-empty'],
  ] as const)('reports one finding for %s', async (_name, part, before, after, code) => {
    const files = edit(part, before, after)
    const result = validateDeck(files, original)
    expect(result.valid).toBe(false)
    expect(result.warnings.map(row => row.code)).toStrictEqual([code])
    const run = await runOp({
      deckBytes: null, fromBytes: zipSync(files), keepSlides: true,
      script: 'export default () => {}', readImage: noImage,
    })
    expect(run).toMatchObject({ valid: false, bytes: null, warnings: result.warnings })
  })

  it('warns about an omitted optional transform element without rejecting legal XML', () => {
    const result = validateDeck(edit(SLIDE, /<a:off x="914400" y="1828800"\s*\/>/, ''), original)
    expect(result).toMatchObject({ valid: true, warnings: [{ code: 'pptx/xfrm-incomplete', part: '/' + SLIDE, slide: 1, shapeName: 'Left Content' }] })
  })

  it('checks the owner when only relationships change, and finds inbound links to deleted parts', () => {
    const withoutLayout = { ...original }
    delete withoutLayout['ppt/slideLayouts/slideLayout1.xml']
    expect(validateDeck(withoutLayout, original).warnings).toStrictEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'pptx/relationship-target-missing', part: '/' + SLIDE }),
    ]))
    const withReference = edit(SLIDE, '<p:txBody>', '<p:txBody r:id="rId1">')
    const removed = { ...withReference }
    delete removed[SLIDE_RELS]
    expect(validateDeck(removed, withReference).warnings).toStrictEqual([
      expect.objectContaining({ code: 'pptx/relationship-unresolved', shapeName: 'Left Content' }),
    ])
  })

  it('does not recheck preexisting defects on untouched parts when saving an existing deck', () => {
    const broken = edit(SLIDE, 'cx="4572000"', 'cx="-1"')
    expect(validateDeck(broken, broken).warnings).toStrictEqual([])
  })

  it('allows action-only links and external relationships', () => {
    const files = edit(SLIDE, '<p:cNvPr id="2" name="Left Content" descr="">', '<p:cNvPr id="2" name="Left Content" descr=""><a:hlinkClick r:id="" action="ppaction://hlinkshowjump?jump=nextslide"/>')
    files[SLIDE_RELS] = strToU8(strFromU8(files[SLIDE_RELS]!).replace(
      '</Relationships>', '<Relationship Id="rId99" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.com/" TargetMode="External"/></Relationships>',
    ))
    expect(validateDeck(files).warnings).toStrictEqual([])
  })

  it.each(['brand.potx', 'colors.pptx', 'long.pptx'])('accepts the valid %s repo fixture', async name => {
    const files = unzipSync(await readFile(join(FIXTURES, name)))
    expect(validateDeck(files).warnings).toStrictEqual([])
  })

  it('reports the exact damage from the old setter, and rendering still draws the text', async () => {
    const files = edit(SLIDE, /<a:xfrm>\s*<a:off x="914400"[\s\S]*?<\/a:xfrm>/, '<a:xfrm><a:ext cy="2377440"/></a:xfrm>')
    files[SLIDE] = strToU8(strFromU8(files[SLIDE]!).replace(
      /(<p:sp><p:nvSpPr>[\s\S]*?)<p:nvPr(?:\s*\/>|>[\s\S]*?<\/p:nvPr>)/,
      '$1<p:nvPr><p:ph type="body" idx="2"/></p:nvPr>',
    ))
    const layout = 'ppt/slideLayouts/slideLayout1.xml'
    files[layout] = strToU8(strFromU8(files[layout]!).replace('</p:spTree>', [
      '<p:sp><p:nvSpPr><p:cNvPr id="23" name="Body"/><p:cNvSpPr/><p:nvPr><p:ph type="body" idx="2"/></p:nvPr></p:nvSpPr>',
      '<p:spPr><a:xfrm><a:off x="850392" y="2459736"/><a:ext cx="5020056" cy="3895344"/></a:xfrm></p:spPr></p:sp></p:spTree>',
    ].join('')))
    const bytes = zipSync(files)
    const result = await runOp({ deckBytes: null, fromBytes: bytes, keepSlides: true, script: 'export default () => {}', readImage: noImage })
    const finding = { code: 'pptx/xfrm-incomplete', part: '/' + SLIDE, slide: 1, shapeName: 'Left Content', message: expect.stringContaining('cx') }
    expect(result).toMatchObject({ bytes: null, valid: false, warnings: [finding], refusal: { code: 'pptx/invalid-output' } })
    const rendered = await htmlOp(bytes)
    expect(rendered.html).toContain('Inherited text')
    expect(rendered.warnings).toContainEqual(expect.objectContaining(finding))
  })
})
