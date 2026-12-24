// Capture handlers — a webview screenshot saved as a flattened PNG, and a native drag of a file
// NO-TRACE: no Test Plan case; the screenshot options serve the CLI/agent path (file only, kept
// in temp) and the manual button (Desktop, with a data URL for the thumbnail). The proxy
// setting is passed to the browser session the panel names.
import fs from 'node:fs'
import path from 'node:path'
import { APP_TEMP_FOLDER_NAME } from '../../shared/appTempFolder'
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { makeTestTemp } from '../../test/testTempFolder'

type Handler = (event: { sender: { id: number, startDrag?: (item: { file: string, icon: unknown }) => void } }, ...args: unknown[]) => Promise<unknown>

// The Electron side: the handler map ipcMain fills, the app folders, the windows and the page.
const electron = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  folders: { desktop: '', temp: '' },
  targetWindowId: 42 as number | null,
  callerWindowId: 42 as number | null,
  page: { destroyed: false, empty: false, hostId: undefined as number | undefined },
  // The next captures' pixels (one BGRA pixel each); a transparent pixel when none is queued.
  captures: [] as number[][],
  image: { empty: true },
  setProxy: vi.fn<(config: Electron.ProxyConfig) => Promise<void>>(),
}))

const CALLER_WINDOW = 42
const PAGE_ID = 7

vi.mock(import('electron'), () => {
  const page = {
    get hostWebContents() { return electron.page.hostId === undefined ? null : { id: electron.page.hostId } },
    isDestroyed: () => electron.page.destroyed,
    capturePage: async () => {
      const pixel = Buffer.from(electron.captures.shift() ?? [0, 0, 0, 0])
      return { isEmpty: () => electron.page.empty, toPNG: () => pixel }
    },
  }
  return {
    app: { getPath: (name: 'desktop' | 'temp') => electron.folders[name] },
    ipcMain: { handle: (channel: string, handler: Handler) => { electron.handlers.set(channel, handler) } },
    BrowserWindow: {
      fromWebContents: (contents: unknown) => {
        if (contents === page) return electron.targetWindowId === null ? null : { id: electron.targetWindowId }
        return electron.callerWindowId === null ? null : { id: electron.callerWindowId, isDestroyed: () => false }
      },
    },
    session: { fromPartition: (partition: string) => ({ partition, on: () => {}, setProxy: electron.setProxy }) },
    webContents: { fromId: (id: number) => (id === PAGE_ID ? page : undefined) },
    // flattenScreenshotPng composites the capture's bitmap onto white and encodes it again.
    nativeImage: {
      createFromBuffer: (png: Buffer) => ({ getSize: () => ({ width: 1, height: 1 }), toBitmap: () => Buffer.from(png) }),
      createFromBitmap: (bitmap: Buffer) => ({ toPNG: () => Buffer.from(`flat:${[...bitmap].join(',')}`) }),
      createFromPath: (file: string) => ({
        isEmpty: () => electron.image.empty,
        resize: (size: { width: number }) => `${path.basename(file)} at ${size.width}px`,
      }),
      createEmpty: () => 'empty icon',
    },
  } as unknown as typeof import('electron')
})

const { registerCaptureHandlers } = await import('./capture')
const { BROWSER_SET_PROXY, NATIVE_FILE_DRAG, WEBVIEW_SCREENSHOT } = await import('../../shared/ipc-channels')
const { registerBrowserViewOwner, unregisterBrowserViewOwner } = await import('../browser/browserViewOwnership')
const { validatePath } = await import('./pathValidation')
const { grantFileAccess } = await import('./pathValidation')
const { formatLocator } = await import('../../shared/runtimeLocator')

const FLAT_PNG = 'flat:255,255,255,255'
const screenshot = (...args: unknown[]) => electron.handlers.get(WEBVIEW_SCREENSHOT)!({ sender: { id: CALLER_WINDOW } }, PAGE_ID, ...args)
const filesIn = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir) : [])

let root: string

beforeAll(() => {
  registerCaptureHandlers()
})

beforeEach(() => {
  // Resolved, so it matches the resolved paths that file grants are kept under (/var → /private/var on macOS).
  root = fs.realpathSync(makeTestTemp('capture-'))
  electron.folders.desktop = path.join(root, 'desktop')
  electron.folders.temp = path.join(root, 'temp')
  fs.mkdirSync(electron.folders.desktop)
  fs.mkdirSync(electron.folders.temp)
  electron.targetWindowId = CALLER_WINDOW
  electron.callerWindowId = CALLER_WINDOW
  electron.page.destroyed = false
  electron.page.empty = false
  electron.page.hostId = undefined
  electron.image.empty = true
  electron.captures = []
  electron.setProxy.mockResolvedValue()
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

describe('WEBVIEW_SCREENSHOT', () => {
  it('saves the flattened capture to the Desktop and returns its path and a data URL by default', async () => {
    const result = await screenshot() as { filePath: string, dataUrl: string }

    expect(path.dirname(result.filePath)).toBe(electron.folders.desktop)
    expect(path.basename(result.filePath)).toMatch(/^screenshot-[\d-]+T[\d-]+\.png$/)
    expect(fs.readFileSync(result.filePath, 'utf8')).toBe(FLAT_PNG)
    expect(result.dataUrl).toBe(`data:image/png;base64,${Buffer.from(FLAT_PNG).toString('base64')}`)
  })

  it('returns only the file path when the caller does not want a data URL', async () => {
    const result = await screenshot({ wantDataUrl: false })

    expect(result).toStrictEqual({ filePath: expect.stringMatching(/screenshot-.*\.png$/) })
  })

  it('saves into the app temp folder\'s screenshots folder, creating it, when asked to save to temp', async () => {
    const result = await screenshot({ wantDataUrl: false, saveTo: 'temp' }) as { filePath: string }

    expect(path.dirname(result.filePath)).toBe(path.join(electron.folders.temp, APP_TEMP_FOLDER_NAME, 'screenshots'))
    expect(fs.readFileSync(result.filePath, 'utf8')).toBe(FLAT_PNG)
    expect(filesIn(electron.folders.desktop)).toStrictEqual([])
  })

  it('keeps using the screenshots folder once it exists', async () => {
    const first = await screenshot({ wantDataUrl: false, saveTo: 'temp' }) as { filePath: string }
    fs.rmSync(first.filePath)

    const second = await screenshot({ wantDataUrl: false, saveTo: 'temp' }) as { filePath: string }

    expect(fs.readFileSync(second.filePath, 'utf8')).toBe(FLAT_PNG)
  })

  it('keeps two screenshots taken at the same moment as two files, each with its own image', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    onTestFinished(() => { vi.useRealTimers() })
    vi.setSystemTime(new Date('2026-12-21T10:00:00.500Z'))
    electron.captures = [[10, 20, 30, 255], [40, 50, 60, 255]]

    const [first, second] = await Promise.all([
      screenshot({ wantDataUrl: false, saveTo: 'temp' }),
      screenshot({ wantDataUrl: false, saveTo: 'temp' }),
    ]) as Array<{ filePath: string }>

    expect(first.filePath).not.toBe(second.filePath)
    expect(fs.readFileSync(first.filePath, 'utf8')).toBe('flat:10,20,30,255')
    expect(fs.readFileSync(second.filePath, 'utf8')).toBe('flat:40,50,60,255')
  })

  it('allows the calling window to read the saved screenshot, and no other window', async () => {
    const { filePath } = await screenshot({ wantDataUrl: false }) as { filePath: string }

    expect(validatePath(filePath, CALLER_WINDOW)).toBe(filePath)
    expect(() => validatePath(filePath, 99)).toThrow(/outside allowed directories/)
  })

  it('refuses a page that belongs to another window, and saves nothing', async () => {
    electron.targetWindowId = 99

    await expect(screenshot()).resolves.toBeNull()
    expect(filesIn(electron.folders.desktop)).toStrictEqual([])
  })

  it('refuses a page in another window hosted by another page, and saves nothing', async () => {
    electron.targetWindowId = 99
    electron.page.hostId = CALLER_WINDOW + 1

    await expect(screenshot()).resolves.toBeNull()
    expect(filesIn(electron.folders.desktop)).toStrictEqual([])
  })

  it('captures a page the calling page hosts, even when its window is another', async () => {
    electron.targetWindowId = 99
    electron.page.hostId = CALLER_WINDOW

    const result = await screenshot({ wantDataUrl: false }) as { filePath: string }

    expect(fs.readFileSync(result.filePath, 'utf8')).toBe(FLAT_PNG)
  })

  it('captures a page the calling window shows as a native view', async () => {
    electron.targetWindowId = null
    registerBrowserViewOwner(PAGE_ID, { id: CALLER_WINDOW, isDestroyed: () => false } as Electron.BrowserWindow)
    onTestFinished(() => unregisterBrowserViewOwner(PAGE_ID))

    const result = await screenshot({ wantDataUrl: false }) as { filePath: string }

    expect(fs.readFileSync(result.filePath, 'utf8')).toBe(FLAT_PNG)
  })

  it('captures a page the caller hosts when the caller has no window, and allows the file to no window', async () => {
    electron.callerWindowId = null
    electron.page.hostId = CALLER_WINDOW

    const result = await screenshot({ wantDataUrl: false }) as { filePath: string }

    expect(fs.readFileSync(result.filePath, 'utf8')).toBe(FLAT_PNG)
    expect(() => validatePath(result.filePath, CALLER_WINDOW)).toThrow(/outside allowed directories/)
  })

  it('returns nothing for a closed page or an empty capture, and saves nothing', async () => {
    electron.page.destroyed = true
    await expect(screenshot()).resolves.toBeNull()

    electron.page.destroyed = false
    electron.page.empty = true
    await expect(screenshot()).resolves.toBeNull()
    expect(filesIn(electron.folders.desktop)).toStrictEqual([])
  })
})

describe('NATIVE_FILE_DRAG', () => {
  const drag = async (filePath: string) => {
    const startDrag = vi.fn<(item: { file: string, icon: unknown }) => void>()
    const result = await electron.handlers.get(NATIVE_FILE_DRAG)!({ sender: { id: CALLER_WINDOW, startDrag } }, filePath)
    return { result, startDrag }
  }

  it('starts a native drag of a file the window may read', async () => {
    const file = path.join(root, 'shot.png')
    fs.writeFileSync(file, 'png')
    const granted = await grantFileAccess(CALLER_WINDOW, file)

    const { startDrag } = await drag(file)

    expect(startDrag).toHaveBeenCalledExactlyOnceWith({ file: granted, icon: 'empty icon' })
  })

  it('drags an image with a 64-pixel thumbnail of it as the icon', async () => {
    const file = path.join(root, 'shot.png')
    fs.writeFileSync(file, 'png')
    const granted = await grantFileAccess(CALLER_WINDOW, file)
    electron.image.empty = false

    const { startDrag } = await drag(file)

    expect(startDrag).toHaveBeenCalledExactlyOnceWith({ file: granted, icon: 'shot.png at 64px' })
  })

  it('does nothing for a caller with no window', async () => {
    const file = path.join(root, 'shot.png')
    fs.writeFileSync(file, 'png')
    await grantFileAccess(CALLER_WINDOW, file)
    electron.callerWindowId = null

    const { result, startDrag } = await drag(file)

    expect(result).toBeUndefined()
    expect(startDrag).not.toHaveBeenCalled()
  })

  it('does nothing for a file on a remote runtime, which has no local file to drag', async () => {
    const { result, startDrag } = await drag(formatLocator({ runtimeId: 'server-1', path: '/home/ana/shot.png' }))

    expect(result).toStrictEqual({ ok: false, reason: 'remote' })
    expect(startDrag).not.toHaveBeenCalled()
  })

  it('refuses a file the window has not been given', async () => {
    const file = path.join(root, 'elsewhere.png')
    fs.writeFileSync(file, 'png')

    await expect(drag(file)).rejects.toThrow(/^Access denied: path ".*elsewhere\.png" is outside allowed directories$/)
  })
})

describe('BROWSER_SET_PROXY', () => {
  const setProxy = (partition: string, proxyUrl?: string) => electron.handlers.get(BROWSER_SET_PROXY)!({ sender: { id: CALLER_WINDOW } }, partition, proxyUrl)

  it('applies the panel\'s proxy to its browser session', async () => {
    await setProxy('persist:browser-proxy-a', 'http://proxy.test:8080')

    expect(electron.setProxy).toHaveBeenCalledExactlyOnceWith({ mode: 'fixed_servers', proxyRules: 'http://proxy.test:8080', proxyBypassRules: undefined })
  })
})
