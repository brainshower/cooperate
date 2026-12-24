// What each window is loading, so that no window starts work that can wait while another is still showing its windows.
import { app, BrowserWindow, ipcMain } from 'electron'
import { busiest, type WindowLoading } from '../shared/windowLoading'
import { WINDOW_LOADING_OTHERS, WINDOW_LOADING_REPORT } from '../shared/ipc-channels'

/** Input in a page inside a window (an extension, an artifact, a browser page) isn't seen by the window: how long it counts as being used. */
const PAGE_INPUT_MS = 1_500
const INPUTS = new Set(['keyDown', 'rawKeyDown', 'mouseDown', 'mouseWheel'])

/** A window made at launch counts as loading until it says otherwise, for at most this long. */
const FIRST_REPORT_MS = 10_000

export interface LoadingWindow { id: number; on(event: 'destroyed' | 'render-process-gone', listener: () => void): unknown; isDestroyed(): boolean; send(channel: string, state: WindowLoading): void }

export function createWindowLoading() {
  interface Known { window: LoadingWindow; state: WindowLoading; told: WindowLoading; limit?: ReturnType<typeof setTimeout> }
  const windows = new Map<number, Known>()
  let inPages: WindowLoading = 'quiet'
  function tell() {
    for (const [id, entry] of windows) {
      const others = busiest([inPages, ...[...windows].filter(([other]) => other !== id).map(([, other]) => other.state)])
      if (others === entry.told || entry.window.isDestroyed()) continue
      entry.told = others
      entry.window.send(WINDOW_LOADING_OTHERS, others)
    }
  }
  function join(window: LoadingWindow) {
    const known = windows.get(window.id)
    if (known) return known
    const entry: Known = { window, state: 'quiet', told: 'quiet' }
    windows.set(window.id, entry)
    window.on('destroyed', () => { clearTimeout(entry.limit); windows.delete(window.id); tell() })
    window.on('render-process-gone', () => { entry.state = 'quiet'; tell() })
    return entry
  }
  let still: ReturnType<typeof setTimeout> | undefined
  return {
    /** The user did something in a page inside a window. Every window counts it as another's. */
    pageInput(type: string) {
      if (!INPUTS.has(type)) return
      clearTimeout(still)
      still = setTimeout(() => { inPages = 'quiet'; tell() }, PAGE_INPUT_MS)
      if (inPages === 'working') return
      inPages = 'working'
      tell()
    },
    report(window: LoadingWindow, state: WindowLoading) {
      const entry = join(window)
      clearTimeout(entry.limit)
      entry.state = state
      tell()
    },
    /** A window was made whose page has yet to load. */
    opening(window: LoadingWindow) {
      const entry = join(window)
      entry.state = 'loading'
      entry.limit = setTimeout(() => { entry.state = 'quiet'; tell() }, FIRST_REPORT_MS)
      tell()
    },
  }
}

export const windowLoading = createWindowLoading()

export function registerWindowLoading(): void {
  app.on('web-contents-created', (_event, contents) => {
    let isWindow: boolean | undefined
    contents.on('input-event', (_input, { type }) => {
      isWindow ??= BrowserWindow.getAllWindows().some(window => window.webContents === contents)
      if (!isWindow) windowLoading.pageInput(type)
    })
  })
  ipcMain.on(WINDOW_LOADING_REPORT, (event, state: unknown) => {
    if (state === 'loading' || state === 'working' || state === 'quiet') windowLoading.report(event.sender, state)
  })
}
