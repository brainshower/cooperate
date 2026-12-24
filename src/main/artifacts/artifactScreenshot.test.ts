import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ BrowserWindow: vi.fn(), ipcMain: { on: vi.fn(), removeListener: vi.fn() } }))
vi.mock('../logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))
const { restrictWebRTC } = vi.hoisted(() => ({ restrictWebRTC: vi.fn() }))
vi.mock('./artifactFrameProtocol', () => ({ getArtifactFramePreloadPath: () => '/preload.js', takeArtifactLoadFailures: () => [], restrictArtifactFrameWebRTC: restrictWebRTC }))

import { ArtifactScreenshotError, renderArtifactScreenshot, validateScreenshotWidth, type ScreenshotDeps } from './artifactScreenshot'

const theme = { type: 'dark' as const, vars: { '--background': '#141d31' } }

function fakeWindow(behaviour: { reply?: unknown; consoleErrors?: string[] } = {}) {
  const contents = Object.assign(new EventEmitter(), {
    id: 7,
    sent: [] as unknown[],
    send(_channel: string, message: unknown) {
      contents.sent.push(message)
      if ((message as { type: string }).type === 'source' && behaviour.reply) queueMicrotask(() => frameListener?.({ sender: { id: 7 } } as never, behaviour.reply))
    },
    executeJavaScript: vi.fn(async (code: string): Promise<unknown> => code.startsWith('Math.ceil') ? 900 : 'h2: Vendors'),
    capturePage: vi.fn(async () => {
      const image = { getSize: () => ({ width: 720, height: 900 }), resize: vi.fn(() => image), toPNG: () => Buffer.from('png') }
      return image
    }),
    loadURL: vi.fn(async () => {
      for (const message of behaviour.consoleErrors ?? []) contents.emit('console-message', { level: 'error', message, lineNumber: 3, sourceId: '' })
      contents.emit('did-finish-load')
    }),
  })
  const window = { webContents: contents, setContentSize: vi.fn(), destroyed: false, isDestroyed() { return window.destroyed }, destroy: vi.fn(() => { window.destroyed = true }) }
  let frameListener: ((event: never, message: unknown) => void) | null = null
  const deps: ScreenshotDeps = {
    createWindow: () => window as never,
    onFrameMessage: listener => { frameListener = listener; return () => { frameListener = null } },
    writeFile: vi.fn(async () => {}),
    takeLoadFailures: () => ['https://example.com/logo.png'],
    delay: ms => new Promise(resolve => setTimeout(resolve, Math.min(ms, 5))),
  }
  return { window, contents, deps }
}

describe('artifact screenshots', () => {
  it('T-U-033 an invalid width is refused with invalid-width before any window opens', async () => {
    for (const width of [0, 199, 2401, 420.5, Number.NaN]) expect(() => validateScreenshotWidth(width)).toThrow(ArtifactScreenshotError)
    const { deps } = fakeWindow()
    const create = vi.spyOn(deps, 'createWindow')
    await expect(renderArtifactScreenshot({ kind: 'jsx', text: '', width: 50, theme, outPath: '/tmp/x.png' }, deps)).rejects.toMatchObject({ code: 'invalid-width' })
    expect(create).not.toHaveBeenCalled()
  })

  it('T-U-033 a frame that never answers times out with the errors captured so far, and the window is destroyed', async () => {
    const { window, deps } = fakeWindow({ consoleErrors: ['Uncaught TypeError: x is not a function', 'Blocked: https://example.com/api'] })
    const result = await renderArtifactScreenshot({ kind: 'jsx', text: 'export default () => null', width: 720, theme, outPath: '/tmp/x.png', timeoutMs: 20 }, deps)
    expect(result.timedOut).toBe(true)
    expect(result.errors).toStrictEqual([{ message: 'Uncaught TypeError: x is not a function' }])
    expect(result.loadFailures).toStrictEqual(['https://example.com/logo.png', 'https://example.com/api'])
    expect(window.destroy).toHaveBeenCalled()
  })

  it('sends the theme before the source and returns the PNG path, size and outline once ready', async () => {
    const { contents, deps } = fakeWindow({ reply: { type: 'ready' } })
    const result = await renderArtifactScreenshot({ kind: 'html', text: '<h2>Vendors</h2>', width: 720, theme, outPath: '/tmp/out.png' }, deps)
    expect(contents.sent.map(message => (message as { type: string }).type)).toStrictEqual(['theme', 'source'])
    expect(result).toMatchObject({ path: '/tmp/out.png', width: 720, height: 900, outline: 'h2: Vendors', timedOut: false, errors: [] })
    expect(result.blank).toBeUndefined()
    expect(deps.writeFile).toHaveBeenCalledWith('/tmp/out.png', Buffer.from('png'))
  })

  it('T-I-001 the screenshot frame gets the same WebRTC restriction as a viewer, before it loads', async () => {
    restrictWebRTC.mockClear()
    const { contents, deps } = fakeWindow({ reply: { type: 'ready' } })
    contents.loadURL.mockImplementationOnce(async () => { expect(restrictWebRTC).toHaveBeenCalledWith(contents); contents.emit('did-finish-load') })
    await renderArtifactScreenshot({ kind: 'jsx', text: 'x', width: 720, theme, outPath: '/tmp/w.png' }, deps)
    expect(restrictWebRTC).toHaveBeenCalledTimes(1)
  })

  it('reports a compile error with its line, and flags a blank render', async () => {
    const { contents, deps } = fakeWindow({ reply: { type: "error", kind: "compile", message: "Unexpected token", line: 14 } })
    contents.executeJavaScript.mockImplementation(async (code: string) => code.startsWith('Math.ceil') ? 0 : '')
    const result = await renderArtifactScreenshot({ kind: 'jsx', text: 'x', width: 420, theme, outPath: '/tmp/b.png' }, deps)
    expect(result.errors[0]).toStrictEqual({ message: 'Unexpected token', line: 14 })
    expect(result.blank).toBe(true)
    expect(result.timedOut).toBe(false)
  })

  it('T-U-017 a render error that blanks the artifact after ready is listed once, from the console', async () => {
    const { contents, deps } = fakeWindow()
    let listener: ((event: never, message: unknown) => void) | null = null
    deps.onFrameMessage = l => { listener = l; return () => {} }
    contents.executeJavaScript.mockImplementation(async (code: string) => code.startsWith('Math.ceil') ? 0 : '')
    const pending = renderArtifactScreenshot({ kind: 'jsx', text: 'x', width: 720, theme, outPath: '/tmp/d.png', timeoutMs: 1000 }, deps)
    await new Promise(resolve => setTimeout(resolve, 1))
    listener!({ sender: { id: 7 } } as never, { type: 'ready' })
    contents.emit('console-message', { level: 'error', message: 'Artifact error: effect failed' })
    listener!({ sender: { id: 7 } } as never, { type: 'error', kind: 'render', message: 'effect failed', blank: true })
    const result = await pending
    expect(result.timedOut).toBe(false)
    expect(result.errors).toStrictEqual([{ message: 'Artifact error: effect failed' }])
    expect(result.blank).toBe(true)
  })

  it('ignores frame messages from other windows', async () => {
    const { deps } = fakeWindow()
    let listener: ((event: never, message: unknown) => void) | null = null
    deps.onFrameMessage = l => { listener = l; return () => {} }
    const pending = renderArtifactScreenshot({ kind: 'jsx', text: 'x', width: 720, theme, outPath: '/tmp/c.png', timeoutMs: 30 }, deps)
    await new Promise(resolve => setTimeout(resolve, 1))
    listener!({ sender: { id: 99 } } as never, { type: 'error', kind: 'render', message: 'not mine' })
    const result = await pending
    expect(result.timedOut).toBe(true)
    expect(result.errors).toStrictEqual([])
  })
})
