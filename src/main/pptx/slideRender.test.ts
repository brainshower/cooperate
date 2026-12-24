// PPTX Presentations — drawing slides (REQ-008, REQ-009). Test Plan §4.2.5, §4.2.6.
import { describe, expect, it, vi } from 'vitest'

type MockWindow = { options: Record<string, unknown>; instance: { webContents: { printToPDF: ReturnType<typeof vi.fn> }; loadFile: ReturnType<typeof vi.fn> } }
const windows: MockWindow[] = []
const partitions: string[] = []
const sessionHandlers: { onBeforeRequest?: (details: { url: string }, cb: (r: { cancel: boolean }) => void) => void } = {}
vi.mock('electron', () => {
  class BrowserWindow {
    webContents = {
      setWindowOpenHandler: vi.fn(), on: vi.fn(), insertCSS: vi.fn(async () => 'k'), removeInsertedCSS: vi.fn(async () => {}),
      capturePage: vi.fn(async () => ({ toPNG: () => Buffer.from([1]) })), printToPDF: vi.fn(async () => Buffer.from('%PDF')),
    }
    constructor(options: Record<string, unknown>) { windows.push({ options, instance: this as never }) }
    loadFile = vi.fn(async () => {})
    isDestroyed = () => false
    destroy = vi.fn()
  }
  return {
    BrowserWindow,
    session: { fromPartition: (name: string) => (partitions.push(name), { webRequest: { onBeforeRequest: (fn: never) => { sessionHandlers.onBeforeRequest = fn } }, setPermissionRequestHandler: vi.fn() }) },
  }
})

const { renderSlides, printSlides, electronRenderDeps, imageSize, RENDER_PARTITION } = await import('./slideRender')
import type { RenderDeps, RenderWindow } from './slideRender'
import { important } from './worker/slideHtml'
import type { DeckHtml } from './worker/deckOps'

const deck: DeckHtml = { html: '<html></html>', slideCount: 3, hidden: [false, false, false], slideSize: { widthIn: 10, heightIn: 5.625 }, warnings: [] }

function deps(overrides: Partial<RenderWindow> = {}, extra: Partial<RenderDeps> = {}) {
  const destroyed = vi.fn()
  const removeTemp = vi.fn(async () => {})
  const css: string[] = []
  const win: RenderWindow = {
    loadFile: async () => {}, insertCSS: async text => { css.push(text); return String(css.length) }, removeInsertedCSS: async () => {},
    capturePng: async () => new Uint8Array([1]), printToPdf: async () => new Uint8Array([2]), destroy: destroyed, ...overrides,
  }
  const value: RenderDeps = { createWindow: () => win, writeTemp: async () => '/tmp/t.html', removeTemp, settle: async () => {}, timeoutMs: 1000, ...extra }
  return { value, destroyed, removeTemp, css }
}

describe('slide drawing (REQ-008, REQ-009)', () => {
  it('sizes images 1600 px on the long side', () => {
    expect(imageSize(10, 5.625)).toStrictEqual({ width: 1600, height: 900 })
    expect(imageSize(7.5, 10)).toStrictEqual({ width: 1200, height: 1600 })
  })

  it('T-U-043 the real window is hidden, offscreen, sandboxed, script-free, in its own partition; only the temp file and data: load', () => {
    electronRenderDeps.createWindow(1600, 900)
    const prefs = windows.at(-1)!.options.webPreferences as Record<string, unknown>
    expect(windows.at(-1)!.options).toMatchObject({ show: false })
    expect(prefs).toMatchObject({ offscreen: true, sandbox: true, javascript: false, contextIsolation: true })
    expect(RENDER_PARTITION).toBe('pptx-render')
    const decide = (url: string) => { let cancel: boolean | undefined; sessionHandlers.onBeforeRequest!({ url }, r => { cancel = r.cancel }); return cancel }
    expect(decide('https://fonts.googleapis.com/css')).toBe(true)
    expect(decide('file:///etc/passwd')).toBe(true)
    expect(decide('data:image/png;base64,AAAA')).toBe(false)
  })

  it('T-U-043 the window uses the pptx-render session; the temp file may load only while it is loading', async () => {
    const opened = electronRenderDeps.createWindow(1600, 900)
    expect(partitions.at(-1)).toBe('pptx-render')
    expect((windows.at(-1)!.options.webPreferences as Record<string, unknown>).session).toBeDefined()
    const decide = (url: string) => { let cancel: boolean | undefined; sessionHandlers.onBeforeRequest!({ url }, r => { cancel = r.cancel }); return cancel }
    const url = 'file:///tmp/cate-pptx-0123.html'
    let duringLoad: boolean | undefined
    windows.at(-1)!.instance.loadFile.mockImplementation(async () => { duringLoad = decide(url) })
    await opened.loadFile('/tmp/cate-pptx-0123.html')
    expect(duringLoad).toBe(false)
    expect(decide(url)).toBe(true)
    expect(decide('file:///tmp/cate-pptx-other.html')).toBe(true)
  })

  it('T-U-047 the real printToPDF gets the slide size in inches, no margins and backgrounds', async () => {
    const opened = electronRenderDeps.createWindow(1600, 900)
    await opened.printToPdf({ widthIn: 13.333, heightIn: 7.5 })
    expect(windows.at(-1)!.instance.webContents.printToPDF).toHaveBeenCalledWith(expect.objectContaining({
      pageSize: { width: 13.333, height: 7.5 },
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
      printBackground: true,
    }))
  })

  it('T-U-043 destroys the window and removes the temp file, also on failure', async () => {
    const ok = deps()
    await renderSlides(deck, [1], ok.value)
    expect(ok.destroyed).toHaveBeenCalled()
    expect(ok.removeTemp).toHaveBeenCalledWith('/tmp/t.html')
    const failing = deps({ loadFile: async () => { throw new Error('load failed') } })
    await expect(renderSlides(deck, [1], failing.value)).rejects.toMatchObject({ code: 'pptx/render-failed' })
    expect(failing.destroyed).toHaveBeenCalled()
    expect(failing.removeTemp).toHaveBeenCalled()
  })

  it('T-U-044 one slide failing keeps the others; all failing is pptx/render-failed; a hang times out', async () => {
    let calls = 0
    const partly = deps({ capturePng: async () => { if (++calls === 2) throw new Error('blank'); return new Uint8Array([1]) } })
    const images = await renderSlides(deck, [1, 2, 3], partly.value)
    expect(images.map(i => !!i.png)).toStrictEqual([true, false, true])
    expect(images[1]!.error).toBe('blank')
    const none = deps({ capturePng: async () => { throw new Error('blank') } })
    await expect(renderSlides(deck, [1, 2], none.value)).rejects.toMatchObject({ code: 'pptx/render-failed' })
    const hanging = deps({ loadFile: () => new Promise(() => {}) }, { timeoutMs: 20 })
    await expect(renderSlides(deck, [1], hanging.value)).rejects.toMatchObject({ code: 'pptx/render-failed', message: 'timed out' })
  })

  it('T-U-047 prints only the given slides at the slide size with no margins', async () => {
    const printToPdf = vi.fn(async () => new Uint8Array([2]))
    const d = deps({ printToPdf })
    await printSlides(deck, [1, 3], d.value)
    expect(printToPdf).toHaveBeenCalledWith({ widthIn: 10, heightIn: 5.625 })
    const css = d.css.join('\n')
    expect(css).toContain('.pxh-slide[data-pxh-slide="1"],.pxh-slide[data-pxh-slide="3"]{display:block !important}')
    expect(css).toContain('@page{size:10in 5.625in;margin:0}')
    // Laid out at the page size, not the image size, so no slide spills onto a second page.
    expect(css).toContain('.pxh-slide{display:none !important;width:10in !important;height:5.625in !important;break-after:auto !important;page-break-after:auto !important;break-inside:avoid !important}')
    expect(css).toContain('.pxh-slide[data-pxh-slide="3"]{break-before:page !important;page-break-before:always !important}')
    expect(css).not.toContain('.pxh-slide[data-pxh-slide="1"]{break-before')
    expect(css).toContain('.pxh-slide > svg{display:block !important;width:10in !important;height:5.625in !important}')
    // The deck's own padding and gaps are overridden, or slide 1 starts below the page top.
    expect(css).toContain('.pxh-deck{display:block !important;padding:0 !important;margin:0 !important;gap:0 !important}')
  })

  it('important() marks every declaration so inserted CSS beats the document stylesheet', () => {
    expect(important('a{x:1;y:2}\nb{z:3;}')).toBe('a{x:1 !important;y:2 !important}\nb{z:3 !important}')
  })
})
