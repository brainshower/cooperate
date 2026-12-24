import { englishT } from '../../shared/i18n'
// PPTX Presentations REQ-008 / REQ-009: draw pptx-html's slides in a hidden,
// sandboxed, offline, script-free window, to PNG images or to a PDF.
import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import nodePath from 'node:path'
import { pathToFileURL } from 'node:url'
import { BrowserWindow, session } from 'electron'
import { PptxError } from './pptxErrors'
import { deckLayoutCss, important } from './worker/slideHtml'
import type { DeckHtml } from './worker/deckOps'
import { appTempFolder } from '../../shared/appTempFolder'

export const RENDER_PARTITION = 'pptx-render'
export const IMAGE_LONG_SIDE = 1600
export const RENDER_TIMEOUT_MS = 20_000
const PAINT_SETTLE_MS = 150

/** The window operations rendering needs, so tests can inject a fake. */
export interface RenderWindow {
  loadFile(path: string): Promise<void>
  insertCSS(css: string): Promise<string>
  removeInsertedCSS(key: string): Promise<void>
  capturePng(width: number, height: number): Promise<Uint8Array>
  printToPdf(options: { widthIn: number; heightIn: number }): Promise<Uint8Array>
  destroy(): void
}

export interface RenderDeps {
  createWindow(width: number, height: number): RenderWindow
  writeTemp(html: string): Promise<string>
  removeTemp(path: string): Promise<void>
  settle(ms: number): Promise<void>
  timeoutMs: number
}

/** Pixel size of a slide image: IMAGE_LONG_SIDE on the long side. */
export function imageSize(widthIn: number, heightIn: number): { width: number; height: number } {
  if (!(widthIn > 0) || !(heightIn > 0)) return { width: IMAGE_LONG_SIDE, height: Math.round(IMAGE_LONG_SIDE * 9 / 16) }
  return widthIn >= heightIn
    ? { width: IMAGE_LONG_SIDE, height: Math.round(IMAGE_LONG_SIDE * heightIn / widthIn) }
    : { width: Math.round(IMAGE_LONG_SIDE * widthIn / heightIn), height: IMAGE_LONG_SIDE }
}

let partitionReady = false
const allowedFiles = new Set<string>()

/** Every request on the render partition is cancelled except the temp file and data: URIs (INV-06). */
function renderSession(): Electron.Session {
  const ses = session.fromPartition(RENDER_PARTITION)
  if (!partitionReady) {
    partitionReady = true
    ses.webRequest.onBeforeRequest((details, callback) => {
      const url = details.url
      callback({ cancel: !(url.startsWith('data:') || allowedFiles.has(url)) })
    })
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
  }
  return ses
}

export const electronRenderDeps: RenderDeps = {
  createWindow(width, height) {
    const ses = renderSession()
    const win = new BrowserWindow({
      show: false, frame: false, width, height, useContentSize: true, paintWhenInitiallyHidden: true,
      webPreferences: { offscreen: true, sandbox: true, javascript: false, contextIsolation: true, session: ses, images: true, webgl: false },
    })
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', event => event.preventDefault())
    return {
      async loadFile(path) {
        const url = pathToFileURL(path).href
        allowedFiles.add(url)
        try { await win.loadFile(path) } finally { allowedFiles.delete(url) }
      },
      insertCSS: css => win.webContents.insertCSS(css),
      removeInsertedCSS: key => win.webContents.removeInsertedCSS(key),
      async capturePng(w, h) {
        const image = await win.webContents.capturePage({ x: 0, y: 0, width: w, height: h })
        return image.toPNG()
      },
      async printToPdf({ widthIn, heightIn }) {
        const data = await win.webContents.printToPDF({
          pageSize: { width: widthIn, height: heightIn },
          margins: { top: 0, bottom: 0, left: 0, right: 0 },
          printBackground: true,
          preferCSSPageSize: true,
        })
        return new Uint8Array(data)
      },
      destroy: () => { if (!win.isDestroyed()) win.destroy() },
    }
  },
  async writeTemp(html) {
    const path = nodePath.join(appTempFolder(), `slide-${randomBytes(8).toString('hex')}.html`)
    await fs.writeFile(path, html, 'utf8')
    return path
  },
  removeTemp: path => fs.rm(path, { force: true }),
  settle: ms => new Promise(resolve => setTimeout(resolve, ms)),
  timeoutMs: RENDER_TIMEOUT_MS,
}

async function withWindow<T>(deck: DeckHtml, deps: RenderDeps, extraCss: string, work: (win: RenderWindow, size: { width: number; height: number }) => Promise<T>): Promise<T> {
  const size = imageSize(deck.slideSize.widthIn, deck.slideSize.heightIn)
  const temp = await deps.writeTemp(deck.html)
  let win: RenderWindow | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    win = deps.createWindow(size.width, size.height)
    const opened = win
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new PptxError('pptx/render-failed', englishT('officeFiles:slideRender.timedOut'))), deps.timeoutMs)
    })
    return await Promise.race([(async () => {
      await opened.loadFile(temp)
      await opened.insertCSS(deckLayoutCss(size.width, size.height) + extraCss)
      return work(opened, size)
    })(), timeout])
  } catch (error) {
    if (error instanceof PptxError) throw error
    throw new PptxError('pptx/render-failed', error instanceof Error ? error.message : String(error))
  } finally {
    if (timer) clearTimeout(timer)
    win?.destroy()
    await deps.removeTemp(temp).catch(() => undefined)
  }
}

export interface SlideImage { slide: number; png?: Uint8Array; width?: number; height?: number; error?: string }

/** REQ-008 AC3, AC6: one PNG per requested slide; a slide that fails carries `error`. */
export async function renderSlides(deck: DeckHtml, slides: number[], deps: RenderDeps = electronRenderDeps): Promise<SlideImage[]> {
  const images = await withWindow(deck, deps, '\n' + important('.pxh-slide{display:none}'), async (win, size) => {
    const out: SlideImage[] = []
    for (const slide of slides) {
      let key: string | undefined
      try {
        key = await win.insertCSS(important(`.pxh-slide[data-pxh-slide="${slide}"]{display:block}`))
        await deps.settle(PAINT_SETTLE_MS)
        const png = await win.capturePng(size.width, size.height)
        out.push({ slide, png, width: size.width, height: size.height })
      } catch (error) {
        out.push({ slide, error: error instanceof Error ? error.message : String(error) })
      } finally {
        if (key) await win.removeInsertedCSS(key).catch(() => undefined)
      }
    }
    return out
  })
  if (!images.some(image => image.png)) throw new PptxError('pptx/render-failed', images.map(image => `slide ${image.slide}: ${image.error ?? 'not drawn'}`).join('; '))
  return images
}

/** REQ-009 AC1–AC2: a PDF of the given slides (1-based), one per page. */
export async function printSlides(deck: DeckHtml, slides: number[], deps: RenderDeps = electronRenderDeps): Promise<Uint8Array> {
  const shown = slides.map(n => `.pxh-slide[data-pxh-slide="${n}"]`).join(',')
  // Each slide exactly fills its page: laid out at the image size it would overflow
  // the page and leave a blank page after it.
  const { widthIn, heightIn } = deck.slideSize
  const page = `width:${widthIn}in;height:${heightIn}in`
  // A break before each printed slide but the first: a break after the last one
  // would add a blank page at the end.
  const later = slides.slice(1).map(n => `.pxh-slide[data-pxh-slide="${n}"]`).join(',')
  const css = '\n' + important([
    `.pxh-slide{display:none;${page};break-after:auto;page-break-after:auto;break-inside:avoid}`,
    `.pxh-slide > svg{display:block;${page}}`,
    `${shown}{display:block}`,
    ...(later ? [`${later}{break-before:page;page-break-before:always}`] : []),
  ].join('\n')) + `\n@page{size:${widthIn}in ${heightIn}in;margin:0}`
  return withWindow(deck, deps, css, async win => {
    await deps.settle(PAINT_SETTLE_MS)
    return win.printToPdf({ widthIn: deck.slideSize.widthIn, heightIn: deck.slideSize.heightIn })
  })
}
