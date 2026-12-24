import { englishT } from '../../shared/i18n'
// =============================================================================
// Off-screen screenshots of an extension's panel (Extensions Requirements
// REQ-026). The agent checks its work with these before the user sees it: the
// panel loads in a hidden window at the requested width and theme, and the
// result carries a PNG, the console errors, the failed loads and a text
// outline. Nothing opens for the user and no open panel is touched.
// =============================================================================

import { BrowserWindow, type NativeImage } from 'electron'
import fs from 'fs/promises'
import path from 'path'
import log from '../logger'
import { EXTENSION_SCREENSHOT_WIDTH } from '../../shared/extensionCommands'
import { refusal, type DataRefusal } from '../../shared/extensionData'
import { themeForScreenshot } from '../../shared/artifactTheme'
import { panelFile } from '../../shared/extensionPanelFile'
import type { Theme } from '../../shared/types'
import { OUTLINE_SCRIPT } from '../artifacts/artifactScreenshot'

export const EXTENSION_SCREENSHOT_TIMEOUT_MS = 10_000
/** After `ready`, time for Tailwind, fonts and chart layout to settle. */
export const EXTENSION_SCREENSHOT_SETTLE_MS = 700
const MAX_HEIGHT = 4000

export interface ExtensionScreenshotResult {
  path: string
  width: number
  height: number
  errors: Array<{ message: string; line?: number }>
  loadFailures: string[]
  outline: string
  timedOut: boolean
}

/** Check `--width`, `--theme` and `--out` before anything is rendered. */
export function screenshotOptions(args: { width?: unknown; theme?: unknown; out?: unknown }, active: Theme, custom: readonly Theme[] = []):
  { width: number; theme: Theme; out: string | null } | DataRefusal {
  const width = args.width === undefined ? EXTENSION_SCREENSHOT_WIDTH.default : args.width
  if (typeof width !== 'number' || !Number.isInteger(width) || width < EXTENSION_SCREENSHOT_WIDTH.min || width > EXTENSION_SCREENSHOT_WIDTH.max) {
    return refusal('bad-args', englishT('extensions:screenshots.widthRange', { min: String(EXTENSION_SCREENSHOT_WIDTH.min), max: String(EXTENSION_SCREENSHOT_WIDTH.max) }))
  }
  if (args.theme !== undefined && (typeof args.theme !== 'string' || !args.theme)) return refusal('bad-args', englishT('extensions:screenshots.themeFormat'))
  const theme = themeForScreenshot(args.theme as string | undefined, active, custom)
  if (!theme) return refusal('bad-args', englishT('extensions:screenshots.unknownTheme', { theme: String(String(args.theme)) }))
  if (args.out !== undefined && (typeof args.out !== 'string' || !args.out.trim() || !args.out.toLowerCase().endsWith('.png'))) return refusal('bad-args', englishT('extensions:screenshots.pngPath'))
  return { width, theme, out: typeof args.out === 'string' ? args.out : null }
}

/** The slice of BrowserWindow this module uses, so tests can fake it. */
export interface PanelScreenshotWindow {
  webContents: {
    on(event: string, listener: (...args: never[]) => void): unknown
    executeJavaScript(code: string): Promise<unknown>
    capturePage(): Promise<NativeImage>
    loadURL(url: string): Promise<void>
    setWindowOpenHandler?(handler: () => { action: 'deny' }): void
  }
  setContentSize(width: number, height: number): void
  isDestroyed(): boolean
  destroy(): void
}

export interface PanelScreenshotDeps {
  createWindow(options: { width: number; height: number; preloadPath: string; partition: string }): PanelScreenshotWindow
  writeFile(file: string, data: Buffer): Promise<void>
  delay(ms: number): Promise<void>
}

const defaultDeps: PanelScreenshotDeps = {
  createWindow: ({ width, height, preloadPath, partition }) => new BrowserWindow({
    show: false, width, height, useContentSize: true, frame: false, paintWhenInitiallyHidden: true,
    webPreferences: { partition, preload: preloadPath, offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, backgroundThrottling: false, spellcheck: false },
  }) as unknown as PanelScreenshotWindow,
  async writeFile(file, data) { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, data) },
  delay: ms => new Promise(resolve => setTimeout(resolve, ms)),
}

export interface PanelScreenshotRequest {
  /** The panel's proxy URL. */
  url: string
  preloadPath: string
  /** A session of its own, so the render never touches the real panel's storage. */
  partition: string
  width: number
  outPath: string
  /** Resolves when the panel called `cate.panel.ready()`. */
  ready: Promise<void>
  timeoutMs?: number
}

const FAILED_RESOURCE = /^Failed to load resource: (?:the server responded with a status of (\d+)|(.+))/

export async function renderExtensionScreenshot(request: PanelScreenshotRequest, deps: PanelScreenshotDeps = defaultDeps): Promise<ExtensionScreenshotResult> {
  const errors: ExtensionScreenshotResult['errors'] = []
  const loadFailures: string[] = []
  const window = deps.createWindow({ width: request.width, height: 800, preloadPath: request.preloadPath, partition: request.partition })
  const contents = window.webContents
  let failed: () => void = () => {}
  const loadFailed = new Promise<'failed'>(resolve => { failed = () => resolve('failed') })
  contents.on('console-message', ((details: { message?: string; level?: string | number; lineNumber?: number; sourceId?: string }, level?: number, message?: string, line?: number, sourceId?: string) => {
    // Electron 41 passes one details object; older versions pass positional arguments.
    const text = typeof details?.message === 'string' ? details.message : message ?? ''
    const severity = details?.level ?? level
    if (severity !== 'error' && severity !== 3) return
    const source = details?.sourceId ?? sourceId
    const resource = FAILED_RESOURCE.exec(text)
    if (resource) {
      const failure = `${panelFile(source, request.url) ?? 'a file'} (${resource[1] ?? resource[2]})`
      if (!loadFailures.includes(failure)) loadFailures.push(failure)
      return
    }
    if (/^The above error occurred|^Consider adding an error boundary/.test(text)) return
    const at = details?.lineNumber ?? line
    if (!errors.some(error => error.message === text)) errors.push({ message: text, ...(typeof at === 'number' && at > 0 ? { line: at } : {}) })
  }) as never)
  contents.on('did-fail-load', ((_event: unknown, code: number, description: string, url: string, isMainFrame: boolean) => {
    if (code === -3) return // aborted: a navigation replaced it
    if (isMainFrame) { errors.push({ message: englishT('extensions:screenshots.loadFailed', { detail: String(description) }) }); failed() }
    else loadFailures.push(`${panelFile(url, request.url) ?? url} (${description})`)
  }) as never)
  contents.on('render-process-gone', ((_event: unknown, details: { reason?: string }) => {
    errors.push({ message: englishT('extensions:screenshots.panelCrash', { detail: String(details?.reason ?? 'unknown reason') }) }); failed()
  }) as never)
  contents.setWindowOpenHandler?.(() => ({ action: 'deny' }))

  let timedOut = false
  try {
    void contents.loadURL(request.url).catch(error => log.warn('[extensions] screenshot panel load failed: %O', error))
    const state = await Promise.race([request.ready.then(() => 'ready' as const), loadFailed, deps.delay(request.timeoutMs ?? EXTENSION_SCREENSHOT_TIMEOUT_MS).then(() => 'timeout' as const)])
    timedOut = state === 'timeout'
    if (state === 'ready') await deps.delay(EXTENSION_SCREENSHOT_SETTLE_MS)
    let height = 800
    try {
      const measured = Number(await contents.executeJavaScript('Math.ceil(Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0))'))
      if (Number.isFinite(measured) && measured > 0) height = Math.min(MAX_HEIGHT, Math.max(100, measured))
    } catch { /* keep the default height */ }
    window.setContentSize(request.width, height)
    await deps.delay(250)
    let outline = ''
    try { outline = String(await contents.executeJavaScript(OUTLINE_SCRIPT) ?? '') } catch { /* panel gone */ }
    let image = await contents.capturePage()
    const size = image.getSize()
    if (size.width && size.width !== request.width) image = image.resize({ width: request.width, quality: 'best' })
    await deps.writeFile(request.outPath, image.toPNG())
    const final = image.getSize()
    return { path: request.outPath, width: final.width || request.width, height: final.height || height, errors, loadFailures, outline, timedOut }
  } finally {
    if (!window.isDestroyed()) window.destroy()
  }
}
