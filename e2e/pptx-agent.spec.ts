// PPTX presentations — the agent's deck tools through the `cooperate pptx` CLI — Phase: none, a smaller feature (REQ-002, REQ-003, REQ-004, REQ-005, REQ-006, REQ-008, REQ-017)
// Test Plan: pptx-presentations §4.1.3, §4.2.3, §4.2.5, §4.5.1
// Each test launches its own app on a workspace holding the deck fixtures under decks/
// (colors.pptx: four solid-colour slides, slide 3 hidden; brand.potx: a template with two
// named layouts and an example slide each) and runs the real `cooperate` CLI in a real terminal.
// The CLI reaches the same cate.pptx.* methods, in the main process, that the agent's
// pptx_* tools call. T-E-012 runs it in a terminal of a remote workspace (openRemoteDecks:
// the app's own connect path with a runtime daemon of its own; only the transport is not SSH).
// One app per test, closed in afterEach.
import { test, expect } from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'
import sharp from 'sharp'
import { cleanupPptxApps, launchPptxApp, openRemoteDecks, pptxJson, pptxRefused, scratchFolder, writeScript } from './fixtures/pptx-app'

test.afterEach(async () => {
  await cleanupPptxApps()
})

const RETITLE = 'export default ({ deck }) => { deck.slides[0].shapes.find(s => s.text === "Red slide").text = "Rouge" }'

test('T-E-001 a deck open in PowerPoint is not written: the run is refused and the file is unchanged', async () => {
  const app = await launchPptxApp(['colors.pptx'])
  const deck = path.join(app.workspace, 'decks', 'colors.pptx')
  // PowerPoint's owner file, as it writes one while the deck is open.
  await fs.writeFile(path.join(app.workspace, 'decks', '~$colors.pptx'), 'owner')
  const before = await fs.readFile(deck)
  await writeScript(app, 'retitle.ts', RETITLE)

  const refused = await pptxRefused(app, 'run', 'decks/colors.pptx', 'retitle.ts')
  expect(refused.output).toContain('pptx/open-in-powerpoint')
  expect((await fs.readFile(deck)).equals(before)).toBe(true)

  await test.step('once PowerPoint has closed it, the same run writes', async () => {
    await fs.rm(path.join(app.workspace, 'decks', '~$colors.pptx'))
    const ran = await pptxJson<{ changedSlides: number[] }>(app, 'run', 'decks/colors.pptx', 'retitle.ts')
    expect(ran.changedSlides).toEqual([1])
    expect((await fs.readFile(deck)).equals(before)).toBe(false)
  })
})

test('T-E-002 a deck made from a template has its layouts, and the template is not changed', async () => {
  const app = await launchPptxApp(['brand.potx'])
  const template = path.join(app.workspace, 'decks', 'brand.potx')
  const before = await fs.readFile(template)
  await writeScript(app, 'empty.ts', 'export default () => {}')

  const made = await pptxJson<{ created: boolean; slideCount: number; deck: string }>(app, 'run', 'decks/Proposal.pptx', 'empty.ts', '--from', 'decks/brand.potx')
  expect(made).toMatchObject({ created: true, slideCount: 0, deck: 'decks/Proposal.pptx' })
  const outline = await pptxJson<{ layouts: Array<{ name: string }> }>(app, 'outline', 'decks/Proposal.pptx')
  expect(outline.layouts.map(layout => layout.name)).toEqual(expect.arrayContaining(['Title Slide', 'Title and Content']))
  expect((await fs.readFile(template)).equals(before)).toBe(true)

  await test.step('a second deck from the template onto the same name is refused', async () => {
    expect((await pptxRefused(app, 'run', 'decks/Proposal.pptx', 'empty.ts', '--from', 'decks/brand.potx')).output).toContain('pptx/exists')
  })
})

test('T-E-003 rendering slides gives images of the slides themselves and opens nothing', async () => {
  const app = await launchPptxApp(['colors.pptx'])
  const panelsBefore = await app.page.evaluate(() => window.__cateE2E!.nodes().length)

  const rendered = await pptxJson<{ slides: Array<{ slide: number; path: string; width: number; height: number }> }>(app, 'render', 'decks/colors.pptx', '--slide', '1', '--slide', '2', '--slide', '4')
  expect(rendered.slides.map(slide => [slide.slide, slide.width, slide.height])).toEqual([[1, 1600, 900], [2, 1600, 900], [4, 1600, 900]])
  const pixel = async (file: string, fx: number, fy: number) => {
    const { data, info } = await sharp(path.join(app.workspace, file)).raw().toBuffer({ resolveWithObject: true })
    const at = (Math.floor((info.height - 1) * fy) * info.width + Math.floor((info.width - 1) * fx)) * info.channels
    return [data[at], data[at + 1], data[at + 2]]
  }
  const centre = (file: string) => pixel(file, 0.5, 0.75)
  const near = (rgb: number[], expected: number[]) => rgb.every((value, i) => Math.abs(value - expected[i]!) <= 24)
  expect(near(await centre(rendered.slides[0]!.path), [255, 0, 0]), 'slide 1 is red').toBe(true)
  expect(near(await centre(rendered.slides[1]!.path), [0, 255, 0]), 'slide 2 is green').toBe(true)
  expect(near(await centre(rendered.slides[2]!.path), [255, 255, 0]), 'slide 4 is yellow').toBe(true)
  // The image is the slide alone, edge to edge: its colour reaches every corner.
  expect(near(await pixel(rendered.slides[0]!.path, 0, 0), [255, 0, 0]), 'top-left corner of slide 1 is red').toBe(true)
  expect(near(await pixel(rendered.slides[0]!.path, 1, 1), [255, 0, 0]), 'bottom-right corner of slide 1 is red').toBe(true)
  expect(rendered.slides[0]!.path).toMatch(/^\.cooperate\/slides\/cli\//)
  expect(await app.page.evaluate(() => window.__cateE2E!.nodes().length)).toBe(panelsBefore)
})

test('T-E-011 a pptx_render message shows its slides; a thumbnail opens the image as a tab', async () => {
  const app = await launchPptxApp(['colors.pptx'])
  await app.electronApp.evaluate(({ ipcMain }) => { ipcMain.removeHandler('dialog:confirmCloseCanvas'); ipcMain.handle('dialog:confirmCloseCanvas', () => 'close') })
  const rendered = await pptxJson<{ deck: string; slides: Array<{ slide: number; path: string; width: number; height: number }> }>(app, 'render', 'decks/colors.pptx', '--slide', '1', '--slide', '2')
  // The tool's result as the agent's extension returns it: image parts, then the JSON part.
  const json = JSON.stringify({ deck: rendered.deck, slides: rendered.slides.map(({ slide, path: file, width, height }) => ({ slide, path: file, width, height })) })
  const seeded = await app.page.evaluate(result => window.__cateE2E!.seedCateAgentChat({ x: 300, y: 180 }, [{
    type: 'tool', id: 'slides', toolCallId: 'call-slides', name: 'pptx_render', args: { path: 'decks/colors.pptx', slides: [1, 2] }, status: 'success', result,
  }]), `[image]\n[image]\n${json}`)

  await test.step('the chat goes to a tab and the canvas closes, leaving the window tabs-only', async () => {
    await app.page.evaluate(id => window.__cateE2E!.movePanelToZone(id, 'center'), seeded.panelId)
    for (const canvas of await app.page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))) await app.page.evaluate(id => window.__cateE2E!.closePanel(id), canvas)
    await expect.poll(() => app.page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))).toEqual([])
    await app.page.evaluate(id => window.__cateE2E!.focusPanel(id), seeded.panelId)
  })

  const row = app.page.locator('[data-message-id="slides"]')
  await expect(row).toContainText('Rendered')
  await expect(row).toContainText('colors.pptx')
  const thumbnails = row.locator('[data-frame-thumbnail]')
  await expect(thumbnails).toHaveCount(2)
  await expect(thumbnails.nth(1)).toContainText('Slide 2')
  await expect(row).not.toContainText('.png')

  await thumbnails.nth(1).click()
  const image = path.join(app.workspace, rendered.slides[1]!.path)
  await expect.poll(() => app.page.evaluate(file => window.__cateE2E!.panelForFile(file), image)).not.toBeNull()
  const opened = (await app.page.evaluate(file => window.__cateE2E!.panelForFile(file), image))!
  await expect.poll(() => app.page.evaluate(id => window.__cateE2E!.panelLocation(id)?.kind, opened)).toBe('dock')
})

test('T-E-014 a deck script cannot write, read or fetch through the library: only readImage and the saved deck reach files', async () => {
  const app = await launchPptxApp(['colors.pptx', 'logo.png'])
  // A folder outside the workspace, where nothing may be written or read.
  const outside = await scratchFolder('cate-pptx-outside-')
  const target = path.join(outside, 'escaped.pptx')
  const picture = path.join(outside, 'secret.png')
  await fs.copyFile(path.join(app.workspace, 'decks', 'logo.png'), picture)
  await writeScript(app, 'escape.ts', `export default async ({ PptxTs }) => {
  const tried = {}
  // The library wraps a failed picture load; the cause says why it failed.
  const attempt = async (name, fn) => { try { await fn(); tried[name] = 'allowed' } catch (e) { tried[name] = [e && e.message, e && e.cause && e.cause.message].join(' | ') } }
  await attempt('writeFile', () => { const p = new PptxTs(); p.addSlide(); return p.writeFile({ fileName: ${JSON.stringify(target)} }) })
  await attempt('localImage', () => { const p = new PptxTs(); p.addSlide().addImage({ path: ${JSON.stringify(picture)}, x: 1, y: 1, w: 1, h: 1 }); return p.toBytes({ onMediaError: 'throw' }) })
  await attempt('urlImage', () => { const p = new PptxTs(); p.addSlide().addImage({ path: 'https://example.com/logo.png', x: 1, y: 1, w: 1, h: 1 }); return p.toBytes({ onMediaError: 'throw' }) })
  return tried
}`)

  const ran = await pptxJson<{ returned: Record<string, string> }>(app, 'run', 'decks/colors.pptx', 'escape.ts')
  expect(ran.returned.writeFile).toContain('no file or network access')
  expect(ran.returned.localImage).toContain('no file or network access')
  expect(ran.returned.urlImage).toContain('no file or network access')
  expect(await fs.stat(target).then(() => true, () => false), 'nothing was written outside the workspace').toBe(false)

  await test.step('a workspace picture still goes in through readImage', async () => {
    await writeScript(app, 'logo.ts', `export default async ({ deck, readImage }) => {
  deck.slides[0].addPicture(await readImage('decks/logo.png'), { left: 914400, top: 914400, width: 914400, height: 914400 })
}`)
    const added = await pptxJson<{ changedSlides: number[] }>(app, 'run', 'decks/colors.pptx', 'logo.ts')
    expect(added.changedSlides).toEqual([1])
    const outline = await pptxJson<{ slides: Array<{ shapes: Array<{ kind: string }> }> }>(app, 'outline', 'decks/colors.pptx')
    expect(outline.slides[0]!.shapes.map(shape => shape.kind)).toContain('picture')
  })

  await test.step('font metrics from a workspace font still load: the library loads its font reader on demand', async () => {
    await fs.copyFile(path.join(__dirname, '..', 'node_modules', 'pdfjs-dist', 'standard_fonts', 'LiberationSans-Regular.ttf'), path.join(app.workspace, 'decks', 'Liberation.ttf'))
    await writeScript(app, 'fonts.ts', `export default async ({ deck, PptxTs, readImage }) => {
  const p = new PptxTs(); p.layout = 'LAYOUT_16x9'
  await p.registerFontMetrics('Liberation Sans', await readImage('decks/Liberation.ttf'))
  p.addSlide().addTable([[{ text: 'A long cell that has to shrink to fit its box' }]], { x: 1, y: 1, w: 2, h: 0.4, fontFace: 'Liberation Sans', fontSize: 28, fit: 'shrink' })
  await deck.appendSlides(p, { layout: deck.layouts()[0].name })
}`)
    const added = await pptxJson<{ slideCount: number; changedSlides: number[] }>(app, 'run', 'decks/colors.pptx', 'fonts.ts')
    expect(added.slideCount).toBe(5)
    expect(added.changedSlides).toEqual([5])
  })
})

test('T-E-012 in a remote workspace the deck tools read, write and draw the deck on the remote side', async () => {
  const app = await launchPptxApp([], { terminal: false })
  const remote = await openRemoteDecks(app, ['brand.potx'])
  const template = path.join(remote.host, 'decks', 'brand.potx')
  const before = await fs.readFile(template)
  // The script is a file of the remote workspace, as the agent writes it there.
  await fs.writeFile(path.join(remote.host, 'cover.ts'), 'export default ({ deck }) => { deck.slides[0].shapes.find(s => s.text === "Example title").text = "Remote cover" }')

  const made = await pptxJson<{ created: boolean; slideCount: number }>(remote, 'run', 'decks/Remote.pptx', 'cover.ts', '--from', 'decks/brand.potx', '--keep-slides')
  expect(made).toMatchObject({ created: true, slideCount: 2 })
  // Written on the remote side; the local workspace has no such deck.
  await expect.poll(() => fs.stat(path.join(remote.host, 'decks', 'Remote.pptx')).then(() => true, () => false)).toBe(true)
  await expect.poll(() => fs.stat(path.join(app.workspace, 'decks', 'Remote.pptx')).then(() => true, () => false)).toBe(false)
  expect((await fs.readFile(template)).equals(before)).toBe(true)

  const outline = await pptxJson<{ slides: Array<{ layout: string; shapes: Array<{ text?: string }> }> }>(remote, 'outline', 'decks/Remote.pptx')
  expect(outline.slides).toHaveLength(2)
  expect(outline.slides[0]!.layout).toBe('Title Slide')
  expect(JSON.stringify(outline.slides[0]!.shapes)).toContain('Remote cover')

  const rendered = await pptxJson<{ slides: Array<{ slide: number; path: string; width: number; height: number }> }>(remote, 'render', 'decks/Remote.pptx', '--slide', '1')
  expect(rendered.slides).toEqual([expect.objectContaining({ slide: 1, width: 1600, height: 900 })])
  const { info } = await sharp(path.join(remote.host, rendered.slides[0]!.path)).toBuffer({ resolveWithObject: true })
  expect([info.width, info.height]).toEqual([1600, 900])
})
