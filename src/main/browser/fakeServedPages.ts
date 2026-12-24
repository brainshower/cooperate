// A stand-in for the server's browser pages in tests (servedPages.ts makes the
// real ones in Electron): records what reaches the page and sends pictures on
// demand, as Chromium's screencast would.

import type { ServedCommand, ServedInput, ServedPage, ServedPageEvent, ServedPageRequest, ServedPages } from './serverBrowser'

export interface FakePage extends ServedPage {
  request: ServedPageRequest
  inputs: ServedInput[]
  commands: ServedCommand[]
  size: { width: number; height: number }
  screencast: Array<{ method: string; params?: Record<string, unknown> }>
  /** Chromium sends a picture (`bytes`); false when its screencast isn't running. */
  picture(bytes: Buffer): boolean
  emit(event: ServedPageEvent): void
  selectionText: string
}

export function fakeServedPages(opts: { cantRun?: () => boolean; made?: () => Promise<void> } = {}): ServedPages & { pages: FakePage[] } {
  const pages: FakePage[] = []
  return {
    pages,
    async open(request) {
      if (opts.cantRun?.()) throw new Error()
      // A page that takes a while to make (a panel can go meanwhile).
      if (opts.made) await opts.made()
      let frameListener: ((frame: { data: string; sessionId: number }) => void) | null = null
      let running = false
      let session = 0
      const listeners = new Set<(event: ServedPageEvent) => void>()
      const page: FakePage = {
        request,
        inputs: [],
        commands: [],
        size: { width: request.width, height: request.height },
        screencast: [],
        selectionText: '',
        closed: false,
        contentsId: 1000 + pages.length,
        target: {
          async send(method, params) {
            page.screencast.push({ method, params })
            if (method === 'Page.startScreencast') running = true
            if (method === 'Page.stopScreencast') running = false
            return null
          },
          onFrame(listener) { frameListener = listener; return () => { frameListener = null } },
        },
        picture(bytes) {
          if (!running || !frameListener) return false
          frameListener({ data: bytes.toString('base64'), sessionId: ++session })
          return true
        },
        emit(event) { for (const listener of listeners) listener(event) },
        state: () => ({ url: request.url, title: request.panelId, loading: false, canGoBack: false, canGoForward: false }),
        onEvent(listener) { listeners.add(listener); return () => listeners.delete(listener) },
        async command(command) { page.commands.push(command); return command.op === 'getState' ? page.state() : null },
        async input(event) { page.inputs.push(event) },
        setSize(width, height) { page.size = { width, height } },
        async selection() { return page.selectionText },
        close() { (page as { closed: boolean }).closed = true },
      }
      pages.push(page)
      return page
    },
  }
}
