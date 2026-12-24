// =============================================================================
// Browsers on the server (Always-On Server REQ-023, REQ-024, REQ-025; Spec §7.5).
//
// Every browser panel of a joined workspace runs here, in the server app: its
// page belongs to the workspace (folder and panel), not to a screen, so it goes
// on when the screen that opened it leaves (REQ-023 AC1), every screen sees the
// same page (AC2) with the server's sign-ins (AC3). A joined screen gets it as
// pictures (screencast.ts) and sends input back (REQ-024); the page's HTML and
// scripts never leave this app (INV-05).
//
// The `browser` service, per screen:
//   open(panelId, { url, jar, width, height, scale, visible })  the page, made
//       here if it isn't yet; this screen gets its pictures from now on. Fails
//       `cant-run` when this app can't make pages at all (no display; Build Spec
//       C-17 "can't run", Matt 2026-12-08).
//   layout(panelId, { width, height, scale, visible })  the screen's panel: a
//       hidden one gets no pictures (AC3); the screen in control sizes the page.
//   ack(panelId, seq)       the screen has shown picture `seq` (paces the page).
//   refresh(panelId)        Try Again: a fresh picture.
//   input(panelId, event)   a click, key, text or wheel, in the page's terms.
//   command(panelId, cmd)   loadURL, reload, goBack, goForward, stop, getState.
//   copy(panelId)           the page's selection, for the screen's clipboard.
//   close(panelId)          this screen no longer shows it (the page stays).
// Input and every command that changes the page are refused `not-in-control`
// for a screen not in control (REQ-020; Spec §7.4 rule 4). Events go to the
// screen on `serve:browser`: `picture` (its bytes as the event's `bin`, a
// binary frame on the channel), `event` (navigation, title, loading, failure),
// `stopped`, `cursor` (the agent's pointer on the page, Build Spec C-17; not to
// the server's own window, which draws its own).
//
// Plain node: pages are made by an injected `ServedPages` (servedPages.ts gives
// Electron's, in a hidden window that is never shown).
// =============================================================================

import { englishT } from '../../shared/i18n'
import type { BrowserRunsOn } from '../../shared/types'
import { ScreencastPacer, type ScreencastTarget } from './screencast'
import type { PageAgentCursor } from './agentCursorBus'

export const SERVE_BROWSER_EVENT = 'serve:browser'


export interface ServedPageState {
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
}

/** A page's own events, as a window's browser view sends them. */
export interface ServedPageEvent {
  type: string
  url?: string
  title?: string
  state?: ServedPageState
  errorCode?: number
  errorDescription?: string
  isMainFrame?: boolean
  retryAttempt?: number
  reason?: string
  favicons?: string[]
  /** `password-focus`: where the page's focused password field is (REQ-038 AC2). */
  payload?: unknown
}

/** Input from a screen, in the page's coordinates (the screen maps its panel to the page). */
export type ServedInput =
  | { type: 'mouse'; action: 'down' | 'up' | 'move'; x: number; y: number; button?: 'left' | 'middle' | 'right' | 'none'; clickCount?: number; modifiers?: number }
  | { type: 'wheel'; x: number; y: number; deltaX: number; deltaY: number; modifiers?: number }
  | { type: 'key'; action: 'down' | 'up'; key: string; code?: string; text?: string; keyCode?: number; modifiers?: number }
  | { type: 'text'; text: string }

export type ServedCommand =
  | { op: 'loadURL'; url: string }
  | { op: 'reload' }
  | { op: 'goBack' }
  | { op: 'goForward' }
  | { op: 'stop' }
  | { op: 'getState' }

/** One page made here. */
export interface ServedPage {
  readonly target: ScreencastTarget
  state(): ServedPageState
  onEvent(listener: (event: ServedPageEvent) => void): () => void
  command(command: ServedCommand): Promise<unknown>
  input(event: ServedInput): Promise<void>
  /** The page's layout size (the panel of the screen in control). */
  setSize(width: number, height: number): void
  /** The page's selected text, or ''. */
  selection(): Promise<string>
  close(): void
  readonly closed: boolean
  /** The page's web contents id in this app (the server's own windows and the agent drive it). */
  readonly contentsId?: number
}

export interface ServedPageRequest {
  restoring?: boolean
  folder: string
  panelId: string
  jar: string
  url: string
  width: number
  height: number
}

export interface ServedPages {
  /** Makes the page; rejects with code `cant-run` when this app can't make pages. */
  open(request: ServedPageRequest): Promise<ServedPage>
}

/** Every screen's open pages, shared: one page per workspace panel. */
export interface ServedBrowsers {
  /** `local`: the server app's own window, which drives the page itself too (the
   *  agent's commands it draws): its open answer names the page's web contents and
   *  its navigation isn't refused (a person's input there is, as everywhere). */
  forScreen(screen: { screenId: string; folder: string; local?: boolean }, emit: (event: { channel: string; args: unknown[]; bin?: Uint8Array }) => void, mayChange: () => boolean): ScreenBrowsers
  /** The panel left the workspace: its page closes (one still being made closes when made). */
  closePanel(folder: string, panelId: string): void
  /** The page of a panel, if one runs here (agent and tests). */
  pageOf(folder: string, panelId: string): ServedPage | null
  /** The panel's page, made here if it isn't yet, with no screen (the agent with
   *  nobody there, REQ-023 AC4). Rejects `cant-run` like a screen's open. */
  hosted(request: ServedPageRequest): Promise<ServedPage>
  /** Match the picture stream to the current native view without moving that view. */
  nativeSize(folder: string, panelId: string, page: ServedPage, width: number, height: number, scale: number): void
  /** Whether any page of `folder` runs here. */
  hasPages(folder: string): boolean
  /** The panels of `folder` whose pages run here. */
  panelsOf(folder: string): string[]
  /** How many pages run here (tests: no orphans). */
  count(): number
  /** The agent acted on the page with web contents `contentsId`: its cursor goes to
   *  the joined screens showing it (the server's own window draws its own). */
  agentCursor(contentsId: number, cursor: PageAgentCursor): void
}

export interface ScreenBrowsers {
  call(method: string, args: unknown[]): Promise<unknown>
  release(): void
}

class BrowserRefusal extends Error {
  constructor(readonly code: string, message: string) { super(message) }
}

interface Entry {
  panelId: string
  page: ServedPage
  pacer: ScreencastPacer
  stopEvents: () => void
  /** Screens showing it, and what each sends its events to. */
  screens: Map<string, (event: { channel: string; args: unknown[]; bin?: Uint8Array }) => void>
  /** Of those, the server app's own windows. */
  localScreens: Set<string>
  /** The agent's cursor was sent and still shows on the joined screens. */
  cursorShown: boolean
}

export interface ServedBrowsersOptions {
  folderKey?: (folder: string) => string
  log?: { warn(message: string, ...args: unknown[]): void }
}

const num = (value: unknown, fallback: number) => typeof value === 'number' && Number.isFinite(value) ? value : fallback

export function createServedBrowsers(pages: ServedPages, opts: ServedBrowsersOptions = {}): ServedBrowsers {
  const keyOf = (folder: string, panelId: string) => `${(opts.folderKey ?? (f => f))(folder)}\u0000${panelId}`
  const entries = new Map<string, Entry>()
  const opening = new Map<string, Promise<Entry>>()
  /** Panels closed while their page was still being made: closed once made. */
  const closedWhileOpening = new Set<string>()
  const message = {
    notInControl: () => englishT('main:serve.notInControl'),
    cantRun: () => englishT('main:serve.browserCantRun'),
    badArgs: () => englishT('main:serve.browserNotOpen'),
  }

  function drop(key: string, entry: Entry): void {
    if (entries.get(key) === entry) entries.delete(key)
    entry.stopEvents()
    entry.pacer.dispose()
    if (!entry.page.closed) entry.page.close()
  }

  async function ensure(request: ServedPageRequest): Promise<Entry> {
    const key = keyOf(request.folder, request.panelId)
    const existing = entries.get(key)
    if (existing && !existing.page.closed) return existing
    if (existing) drop(key, existing)
    const pending = opening.get(key)
    if (pending) return pending
    closedWhileOpening.delete(key)
    const made = (async () => {
      let page: ServedPage
      try {
        page = await pages.open(request)
      } catch (error) {
        opts.log?.warn('[browser] could not make a page for a screen: %O', error)
        throw new BrowserRefusal('cant-run', message.cantRun())
      }
      if (closedWhileOpening.delete(key)) {
        // Its panel went while the page was being made: no page is left behind.
        page.close()
        throw new BrowserRefusal('not-open', message.badArgs())
      }
      const entry: Entry = { panelId: request.panelId, localScreens: new Set(), cursorShown: false, page, pacer: new ScreencastPacer(page.target, { log: opts.log }), stopEvents: () => {}, screens: new Map() }
      entry.stopEvents = page.onEvent(event => {
        for (const send of entry.screens.values()) send({ channel: SERVE_BROWSER_EVENT, args: [{ panelId: request.panelId, kind: 'event', event }] })
        if (event.type === 'render-process-gone' || event.type === 'destroyed') {
          for (const send of entry.screens.values()) send({ channel: SERVE_BROWSER_EVENT, args: [{ panelId: request.panelId, kind: 'stopped' }] })
        }
      })
      entries.set(key, entry)
      return entry
    })()
    opening.set(key, made)
    try { return await made } finally { opening.delete(key) }
  }

  return {
    pageOf(folder, panelId) {
      const entry = entries.get(keyOf(folder, panelId))
      return entry && !entry.page.closed ? entry.page : null
    },
    closePanel(folder, panelId) {
      const key = keyOf(folder, panelId)
      const entry = entries.get(key)
      if (entry) drop(key, entry)
      if (opening.has(key)) closedWhileOpening.add(key)
    },
    async hosted(request) {
      return (await ensure(request)).page
    },
    nativeSize(folder, panelId, page, width, height, scale) {
      const entry = entries.get(keyOf(folder, panelId))
      if (entry?.page === page && !page.closed) entry.pacer.setSize(width, height, scale)
    },
    hasPages(folder) {
      const prefix = keyOf(folder, '')
      for (const [key, entry] of entries) if (key.startsWith(prefix) && !entry.page.closed) return true
      return false
    },
    panelsOf(folder) {
      const prefix = keyOf(folder, '')
      return [...entries].filter(([key, entry]) => key.startsWith(prefix) && !entry.page.closed).map(([key]) => key.slice(prefix.length))
    },
    count() {
      return [...entries.values()].filter(entry => !entry.page.closed).length
    },
    agentCursor(contentsId, cursor) {
      for (const entry of entries.values()) {
        if (entry.page.closed || entry.page.contentsId !== contentsId) continue
        for (const [screenId, send] of entry.screens) {
          if (entry.localScreens.has(screenId)) continue
          send({ channel: SERVE_BROWSER_EVENT, args: [{ panelId: entry.panelId, kind: 'cursor', cursor }] })
          entry.cursorShown = true
        }
      }
    },
    forScreen(screen, emit, mayChange) {
      const mine = new Set<string>()
      let released = false
      const panelOf = (value: unknown): string => {
        if (typeof value !== 'string' || !value) throw new BrowserRefusal('bad-args', message.badArgs())
        return value
      }
      const entryOf = (panelId: string): Entry => {
        const entry = entries.get(keyOf(screen.folder, panelId))
        if (!entry || entry.page.closed || !mine.has(panelId)) throw new BrowserRefusal('not-open', message.badArgs())
        return entry
      }
      const refuseUnlessInControl = () => {
        if (!mayChange()) throw new BrowserRefusal('not-in-control', message.notInControl())
      }
      const sizeFrom = (entry: Entry, layout: Record<string, unknown>) => {
        const width = num(layout.width, 0)
        const height = num(layout.height, 0)
        // The page is laid out for the panel of the screen in control (REQ-024 failure modes).
        if (width > 1 && height > 1 && mayChange()) {
          entry.page.setSize(width, height)
          entry.pacer.setSize(width, height, num(layout.scale, 1))
        }
      }

      return {
        async call(method, args) {
          if (released) throw new BrowserRefusal('gone', message.badArgs())
          const panelId = panelOf(args[0])
          switch (method) {
            case 'open': {
              const options = (args[1] ?? {}) as Record<string, unknown>
              const entry = await ensure({
                ...(options.restoring === true && { restoring: true }),
                folder: screen.folder,
                panelId,
                jar: typeof options.jar === 'string' ? options.jar : 'research',
                url: typeof options.url === 'string' ? options.url : 'about:blank',
                width: num(options.width, 1280),
                height: num(options.height, 800),
              })
              mine.add(panelId)
              const sendTo = (event: { channel: string; args: unknown[]; bin?: Uint8Array }) => { if (!released) emit(event) }
              entry.screens.set(screen.screenId, sendTo)
              if (screen.local) entry.localScreens.add(screen.screenId)
              sizeFrom(entry, options)
              if (!entry.pacer.hasScreen(screen.screenId)) {
                entry.pacer.addScreen(screen.screenId, {
                  picture: (seq, bytes, info) => sendTo({ channel: SERVE_BROWSER_EVENT, args: [{ panelId, kind: 'picture', seq, width: info.width, height: info.height }], bin: bytes }),
                }, options.visible !== false)
              } else {
                entry.pacer.setVisible(screen.screenId, options.visible !== false)
              }
              return {
                state: entry.page.state(),
                runsOn: 'server' satisfies BrowserRunsOn,
                ...(screen.local && entry.page.contentsId !== undefined ? { contentsId: entry.page.contentsId } : {}),
              }
            }
            case 'layout': {
              const entry = entryOf(panelId)
              const layout = (args[1] ?? {}) as Record<string, unknown>
              sizeFrom(entry, layout)
              entry.pacer.setVisible(screen.screenId, layout.visible !== false)
              return null
            }
            case 'ack': entryOf(panelId).pacer.ack(screen.screenId, num(args[1], -1)); return null
            case 'refresh': await entryOf(panelId).pacer.refresh(screen.screenId); return null
            case 'input': {
              const entry = entryOf(panelId)
              refuseUnlessInControl()
              // A person uses the page: the agent's cursor goes from every screen (as at the server's own window).
              if (entry.cursorShown) {
                entry.cursorShown = false
                for (const send of entry.screens.values()) send({ channel: SERVE_BROWSER_EVENT, args: [{ panelId, kind: 'cursor', cursor: { kind: 'done' } }] })
              }
              await entry.page.input(args[1] as ServedInput)
              return null
            }
            case 'command': {
              const entry = entryOf(panelId)
              const command = args[1] as ServedCommand | undefined
              if (!command || typeof command.op !== 'string') throw new BrowserRefusal('bad-args', message.badArgs())
              // The server's own window draws the agent's commands whoever is in
              // control (REQ-020 AC4); a person's there are refused in the window.
              if (command.op !== 'getState' && !screen.local) refuseUnlessInControl()
              return entry.page.command(command)
            }
            case 'copy': return entryOf(panelId).page.selection()
            case 'close': {
              mine.delete(panelId)
              const entry = entries.get(keyOf(screen.folder, panelId))
              if (entry) {
                entry.screens.delete(screen.screenId)
                entry.localScreens.delete(screen.screenId)
                entry.pacer.removeScreen(screen.screenId)
              }
              return null
            }
            default: throw new BrowserRefusal('unknown', message.badArgs())
          }
        },
        release() {
          released = true
          // The pages go on (REQ-023 AC1); only this screen's pictures stop.
          for (const panelId of mine) {
            const entry = entries.get(keyOf(screen.folder, panelId))
            if (!entry) continue
            entry.screens.delete(screen.screenId)
            entry.localScreens.delete(screen.screenId)
            entry.pacer.removeScreen(screen.screenId)
          }
          mine.clear()
        },
      }
    },
  }
}
