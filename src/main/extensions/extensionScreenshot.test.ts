import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ BrowserWindow: vi.fn(), ipcMain: { on: vi.fn(), removeListener: vi.fn() } }))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
vi.mock('../artifacts/artifactFrameProtocol', () => ({ getArtifactFramePreloadPath: () => '/preload.js', takeArtifactLoadFailures: () => [], restrictArtifactFrameWebRTC: vi.fn() }))

import { BUILT_IN_THEMES } from '../../shared/themes'
import { renderExtensionScreenshot, screenshotOptions, type PanelScreenshotDeps } from './extensionScreenshot'

const dark = BUILT_IN_THEMES.find(theme => theme.id === 'cooperate-dark')!
const custom = { ...dark, id: 'my-theme', name: 'Mine' }
const PANEL_URL = 'http://127.0.0.1:5000/ext/abc/?cooperateExt=notes-fixture'

function fakeWindow(onLoad: (contents: EventEmitter) => void = () => {}) {
  const contents = Object.assign(new EventEmitter(), {
    executeJavaScript: vi.fn(async (code: string): Promise<unknown> => code.startsWith('Math.ceil') ? 640 : 'button: + Note\ntext:\n  Vendor renewal'),
    capturePage: vi.fn(async () => {
      const image = { getSize: () => ({ width: 420, height: 640 }), resize: vi.fn(() => image), toPNG: () => Buffer.from('png') }
      return image
    }),
    loadURL: vi.fn(async () => { onLoad(contents) }),
  })
  const window = { webContents: contents, setContentSize: vi.fn(), destroyed: false, isDestroyed() { return window.destroyed }, destroy: vi.fn(() => { window.destroyed = true }) }
  const created: unknown[] = []
  const deps: PanelScreenshotDeps = {
    createWindow: options => { created.push(options); return window as never },
    writeFile: vi.fn(async () => {}),
    delay: ms => new Promise(resolve => setTimeout(resolve, Math.min(ms, 5))),
  }
  return { window, contents, deps, created }
}
const request = (ready: Promise<void>, extra: Record<string, unknown> = {}) => ({ url: PANEL_URL, preloadPath: '/extensionHost.js', partition: 'ext-shot-notes-fixture', width: 420, outPath: '/tmp/notes-420.png', ready, ...extra })

describe('extension screenshot', () => {
  it('T-U-072 width is 200 to 2400, default 600; anything else is bad-args', () => {
    expect(screenshotOptions({}, dark)).toMatchObject({ width: 600, out: null })
    expect(screenshotOptions({ width: 200 }, dark)).toMatchObject({ width: 200 })
    expect(screenshotOptions({ width: 2400 }, dark)).toMatchObject({ width: 2400 })
    for (const width of [199, 2401, 420.5, '420', Number.NaN, 0, -600]) expect(screenshotOptions({ width }, dark)).toMatchObject({ ok: false, code: 'bad-args', message: 'width must be a whole number from 200 to 2400' })
  })

  it('T-U-072 theme is light, dark, a theme id, or the active theme; an unknown one is bad-args', () => {
    expect(screenshotOptions({}, custom)).toMatchObject({ theme: { id: 'my-theme' } })
    expect(screenshotOptions({ theme: 'light' }, dark)).toMatchObject({ theme: { id: 'cooperate-light' } })
    expect(screenshotOptions({ theme: 'dark' }, custom)).toMatchObject({ theme: { id: 'cooperate-dark' } })
    expect(screenshotOptions({ theme: 'clay-light' }, dark)).toMatchObject({ theme: { id: 'clay-light' } })
    expect(screenshotOptions({ theme: 'my-theme' }, dark, [custom])).toMatchObject({ theme: { id: 'my-theme' } })
    expect(screenshotOptions({ theme: 'neon' }, dark)).toMatchObject({ ok: false, code: 'bad-args' })
    expect(screenshotOptions({ theme: 7 }, dark)).toMatchObject({ ok: false, code: 'bad-args' })
    expect(screenshotOptions({ out: 'shot.jpg' }, dark)).toMatchObject({ ok: false, code: 'bad-args' })
    expect(screenshotOptions({ out: '/tmp/shot.png' }, dark)).toMatchObject({ out: '/tmp/shot.png' })
  })

  it('T-U-072 a panel that says it is ready gives a PNG, its size and an outline, in a session of its own', async () => {
    const { window, deps, created } = fakeWindow()
    const result = await renderExtensionScreenshot(request(Promise.resolve()), deps)
    expect(result).toStrictEqual({ path: '/tmp/notes-420.png', width: 420, height: 640, errors: [], loadFailures: [], outline: 'button: + Note\ntext:\n  Vendor renewal', timedOut: false })
    expect(created).toStrictEqual([{ width: 420, height: 800, preloadPath: '/extensionHost.js', partition: 'ext-shot-notes-fixture' }])
    expect(deps.writeFile).toHaveBeenCalledWith('/tmp/notes-420.png', Buffer.from('png'))
    expect(window.setContentSize).toHaveBeenCalledWith(420, 640)
    expect(window.destroy).toHaveBeenCalled()
  })

  it('T-U-072 a panel that never calls ready times out with the findings so far', async () => {
    const { window, deps } = fakeWindow(contents => {
      contents.emit('console-message', { level: 'error', message: 'TypeError: Cannot read properties of undefined (reading \'x\')', lineNumber: 212, sourceId: 'http://127.0.0.1:5000/ext/abc/index.js' })
      contents.emit('console-message', { level: 'error', message: 'TypeError: Cannot read properties of undefined (reading \'x\')', lineNumber: 212, sourceId: 'http://127.0.0.1:5000/ext/abc/index.js' })
      contents.emit('console-message', { level: 'warning', message: 'just a warning' })
      contents.emit('console-message', { level: 'error', message: 'Failed to load resource: the server responded with a status of 404 (Not Found)', sourceId: 'http://127.0.0.1:5000/ext/abc/fonts/caveat.woff2' })
      contents.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'https://example.com/logo.png', false)
    })
    const result = await renderExtensionScreenshot(request(new Promise(() => {}), { timeoutMs: 20 }), deps)
    expect(result).toMatchObject({
      timedOut: true, path: '/tmp/notes-420.png',
      errors: [{ message: 'TypeError: Cannot read properties of undefined (reading \'x\')', line: 212 }],
      loadFailures: ['fonts/caveat.woff2 (404)', 'https://example.com/logo.png (ERR_NAME_NOT_RESOLVED)'],
      outline: expect.stringContaining('+ Note'),
    })
    expect(window.destroy).toHaveBeenCalled()
  })

  it('T-U-072 a panel whose page fails to load, or crashes, is reported without waiting out the timeout', async () => {
    const failing = fakeWindow(contents => { contents.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', PANEL_URL, true) })
    const started = Date.now()
    const failed = await renderExtensionScreenshot(request(new Promise(() => {}), { timeoutMs: 5000 }), failing.deps)
    expect(failed).toMatchObject({ timedOut: false, errors: [{ message: 'The panel failed to load: ERR_FILE_NOT_FOUND' }] })
    expect(Date.now() - started).toBeLessThan(2000)

    const crashing = fakeWindow(contents => { contents.emit('render-process-gone', {}, { reason: 'crashed' }) })
    await expect(renderExtensionScreenshot(request(new Promise(() => {}), { timeoutMs: 5000 }), crashing.deps)).resolves.toMatchObject({ errors: [{ message: 'The panel crashed (crashed)' }] })
    expect(crashing.window.destroy).toHaveBeenCalled()
  })

  it('T-U-072 the window is destroyed even when the capture fails', async () => {
    const { window, contents, deps } = fakeWindow()
    contents.capturePage.mockRejectedValueOnce(new Error('no surface'))
    await expect(renderExtensionScreenshot(request(Promise.resolve()), deps)).rejects.toThrow('no surface')
    expect(window.destroy).toHaveBeenCalled()
  })
})
