import { englishT } from '../../shared/i18n'
// Off-screen screenshots of an artifact (Requirements REQ-013). The agent
// checks its work with these before the user sees it: the frame renders in a
// hidden window at the requested width and theme, and the result carries a
// PNG, the console errors, the blocked requests and a text outline, whether or
// not a viewer is open. Nothing here touches an open viewer.
import { BrowserWindow, ipcMain, type IpcMainEvent, type NativeImage } from 'electron'
import fs from 'fs/promises'
import path from 'path'
import log from '../logger'
import {
  ARTIFACT_FRAME_CHANNEL, ARTIFACT_FRAME_PARTITION, ARTIFACT_FRAME_URL,
  parseFrameMessage, type ArtifactFrameTheme, type ArtifactKind, type ArtifactScreenshotResult,
} from '../../shared/artifacts'
import { getArtifactFramePreloadPath, restrictArtifactFrameWebRTC, takeArtifactLoadFailures } from './artifactFrameProtocol'

export const SCREENSHOT_MIN_WIDTH = 200
export const SCREENSHOT_MAX_WIDTH = 2400
export const SCREENSHOT_MAX_HEIGHT = 4000
export const SCREENSHOT_TIMEOUT_MS = 8000
/** After `ready`, time for Tailwind, fonts and chart layout to settle. */
const SETTLE_MS = 700

export class ArtifactScreenshotError extends Error {
  constructor(readonly code: 'invalid-width', message: string) { super(message) }
}

export function validateScreenshotWidth(width: unknown): number {
  if (typeof width !== 'number' || !Number.isInteger(width) || width < SCREENSHOT_MIN_WIDTH || width > SCREENSHOT_MAX_WIDTH) {
    throw new ArtifactScreenshotError('invalid-width', englishT('panels:artifactScreenshot.widthRange', { min: String(SCREENSHOT_MIN_WIDTH), max: String(SCREENSHOT_MAX_WIDTH) }))
  }
  return width
}

export interface ScreenshotRequest {
  kind: ArtifactKind
  text: string
  width: number
  theme: ArtifactFrameTheme
  outPath: string
  timeoutMs?: number
}
export type ScreenshotOutcome = Omit<ArtifactScreenshotResult, 'ok' | 'path'> & { path: string }

/** The slice of BrowserWindow this module uses, so tests can fake it. */
export interface ScreenshotWindow {
  webContents: {
    id: number
    on(event: string, listener: (...args: never[]) => void): unknown
    send(channel: string, message: unknown): void
    executeJavaScript(code: string): Promise<unknown>
    capturePage(): Promise<NativeImage>
    loadURL(url: string): Promise<void>
    setWindowOpenHandler?(handler: () => { action: 'deny' }): void
    setWebRTCIPHandlingPolicy?(policy: 'disable_non_proxied_udp'): void
  }
  setContentSize(width: number, height: number): void
  isDestroyed(): boolean
  destroy(): void
}

export interface ScreenshotDeps {
  createWindow(width: number, height: number): ScreenshotWindow
  onFrameMessage(listener: (event: IpcMainEvent, message: unknown) => void): () => void
  writeFile(file: string, data: Buffer): Promise<void>
  takeLoadFailures(webContentsId: number): string[]
  delay(ms: number): Promise<void>
}

const defaultDeps: ScreenshotDeps = {
  createWindow: (width, height) => new BrowserWindow({
    show: false, width, height, useContentSize: true, frame: false, paintWhenInitiallyHidden: true,
    webPreferences: {
      partition: ARTIFACT_FRAME_PARTITION, preload: getArtifactFramePreloadPath(), offscreen: true,
      sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, backgroundThrottling: false,
      spellcheck: false, additionalArguments: ['--artifact-frame-offscreen'],
    },
  }) as unknown as ScreenshotWindow,
  onFrameMessage(listener) {
    ipcMain.on(ARTIFACT_FRAME_CHANNEL, listener)
    return () => { ipcMain.removeListener(ARTIFACT_FRAME_CHANNEL, listener) }
  },
  async writeFile(file, data) { await fs.mkdir(path.dirname(file), { recursive: true }); await fs.writeFile(file, data) },
  takeLoadFailures: takeArtifactLoadFailures,
  delay: ms => new Promise(resolve => setTimeout(resolve, ms)),
}

/** Headings, labels, buttons, table columns and visible text, one per line. */
export const OUTLINE_SCRIPT = `(() => {
  const root = document.getElementById('artifact-root') || document.body
  const visible = el => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' }
  const clean = t => (t || '').replace(/\\s+/g, ' ').trim()
  const lines = []
  const kinds = [['h1,h2,h3,h4,h5,h6', el => el.tagName.toLowerCase()], ['label', () => 'label'], ['button,[role=button]', () => 'button'],
    ['[role=tab]', () => 'tab'], ['th', () => 'column'], ['input,select,textarea', () => 'field'], ['svg', () => 'graphic'], ['canvas,img', () => 'image']]
  for (const el of root.querySelectorAll(kinds.map(k => k[0]).join(','))) {
    if (!visible(el)) continue
    const kind = kinds.find(k => el.matches(k[0]))[1](el)
    const text = kind === 'field' ? clean(el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.value || el.getAttribute('name'))
      : kind === 'graphic' ? clean(el.getAttribute('aria-label') || '') : kind === 'image' ? clean(el.getAttribute('alt') || '') : clean(el.innerText || el.textContent)
    if (kind === 'graphic' && el.closest('button,[role=button]')) continue
    if (kind === 'graphic' && el.getBoundingClientRect().width < 48) continue
    lines.push(text ? kind + ': ' + text.slice(0, 120) : kind)
  }
  const text = clean(root.innerText)
  if (!text && !lines.length) return ''
  const body = (root.innerText || '').split('\\n').map(clean).filter(Boolean).slice(0, 80)
  return [...lines.slice(0, 120), ...(body.length ? ['text:', ...body.map(line => '  ' + line.slice(0, 160))] : [])].join('\\n').slice(0, 8000)
})()`

const BLOCKED_PREFIX = 'Blocked: '

export async function renderArtifactScreenshot(request: ScreenshotRequest, deps: ScreenshotDeps = defaultDeps): Promise<ScreenshotOutcome> {
  const width = validateScreenshotWidth(request.width)
  const timeoutMs = request.timeoutMs ?? SCREENSHOT_TIMEOUT_MS
  const errors: Array<{ message: string; line?: number }> = []
  const blocked: string[] = []
  const window = deps.createWindow(width, 800)
  const contents = window.webContents
  let settle: (state: 'ready' | 'error') => void = () => {}
  const settled = new Promise<'ready' | 'error'>(resolve => { settle = resolve })
  const stopListening = deps.onFrameMessage((event, raw) => {
    if ((event.sender as { id?: number } | undefined)?.id !== contents.id) return
    const message = parseFrameMessage(raw)
    if (message?.type === 'ready') settle('ready')
    // A later render error that blanked the artifact is already in the console capture.
    else if (message?.type === 'error' && !message.blank) {
      errors.push({ message: message.message, ...(message.line !== undefined ? { line: message.line } : {}) })
      settle('error')
    }
  })
  contents.on('console-message', ((details: { message?: string; level?: string | number }, level?: number, message?: string) => {
    // Electron 41 passes one details object; older versions pass positional arguments.
    const text = typeof details?.message === 'string' ? details.message : message ?? ''
    const severity = details?.level ?? level
    if (severity !== 'error' && severity !== 3) return
    // React's own boilerplate around a caught error adds nothing for the agent.
    if (/^The above error occurred|^Consider adding an error boundary/.test(text)) return
    if (text.startsWith(BLOCKED_PREFIX)) blocked.push(text.slice(BLOCKED_PREFIX.length))
    else if (!errors.some(error => error.message === text)) errors.push({ message: text })
  }) as never)
  contents.on('did-finish-load', (() => {
    contents.send(ARTIFACT_FRAME_CHANNEL, { type: 'theme', theme: request.theme })
    contents.send(ARTIFACT_FRAME_CHANNEL, { type: 'source', kind: request.kind, text: request.text })
  }) as never)
  contents.on('did-fail-load', ((_event: unknown, _code: number, description: string) => {
    errors.push({ message: englishT('panels:artifactScreenshot.frameLoadFailed', { detail: String(description) }) })
    settle('error')
  }) as never)
  contents.setWindowOpenHandler?.(() => ({ action: 'deny' }))
  restrictArtifactFrameWebRTC(contents)

  let timedOut = false
  try {
    void contents.loadURL(`${ARTIFACT_FRAME_URL}?mode=offscreen`).catch(error => log.warn('[artifact] screenshot frame load failed: %O', error))
    const state = await Promise.race([settled, deps.delay(timeoutMs).then(() => 'timeout' as const)])
    timedOut = state === 'timeout'
    if (state === 'ready') await deps.delay(SETTLE_MS)
    let height = 800
    try {
      const measured = Number(await contents.executeJavaScript('Math.ceil(Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0))'))
      if (Number.isFinite(measured) && measured > 0) height = Math.min(SCREENSHOT_MAX_HEIGHT, Math.max(100, measured))
    } catch { /* keep the default height */ }
    window.setContentSize(width, height)
    await deps.delay(250)
    let outline = ''
    try { outline = String(await contents.executeJavaScript(OUTLINE_SCRIPT) ?? '') } catch { /* frame gone */ }
    let image = await contents.capturePage()
    const size = image.getSize()
    if (size.width && size.width !== width) image = image.resize({ width, quality: 'best' })
    const png = image.toPNG()
    await deps.writeFile(request.outPath, png)
    const final = image.getSize()
    const loadFailures = [...new Set([...deps.takeLoadFailures(contents.id), ...blocked])]
    return {
      path: request.outPath, width: final.width || width, height: final.height || height,
      errors, loadFailures, outline, ...(outline.trim() ? {} : { blank: true as const }), timedOut,
    }
  } finally {
    stopListening()
    if (!window.isDestroyed()) window.destroy()
  }
}
