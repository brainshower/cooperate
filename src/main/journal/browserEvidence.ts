// A browser panel's page evidence (REQ-070): a short rolling buffer per panel, kept in memory
// only, that a flag on the panel writes as `browser.evidence`. It holds the page's console
// errors and warnings, failed and stuck requests, play and pause, and the page hanging or its
// process ending. Addresses are reduced to the host; nothing else from the page is kept.
//
// Requests are seen through the guest session's `webRequest` onSendHeaders, onCompleted and
// onErrorOccurred. Electron keeps one listener per event per session, so these three are
// registered once per session, here and nowhere else (onBeforeRequest, onBeforeSendHeaders
// and onHeadersReceived belong to webSecurity.ts and challengeSignals.ts), and one dispatcher
// routes each request to its page by `webContentsId`. A session shared by several panels, or
// with pages that aren't browser panels, is fine: an untracked page's requests are ignored.
//
// The media pipeline (what chrome://media-internals shows) comes from the DevTools protocol's
// Media domain on the guest's own `contents.debugger`, attached only while capture is on. A
// guest has one debugger client: one already attached (a served page's screencast and input,
// servedPages.ts) is left alone and that guest has no pipeline evidence; one that DevTools takes
// over just stops; a served page that adopts the guest releases ours first (releaseDebugger).
import type { WebContents } from 'electron'
import type { ContextEnvelope } from '../../shared/contextCapture'
import { journalBrowserHost, journalHostOnlyText } from './browserHost'
import type { JournalInput } from './envelope'
import { BROWSER_EVIDENCE_LIMITS } from './kinds'

/** How far back the buffer reaches. */
export const EVIDENCE_WINDOW_MS = 120_000
/** A request still open this long is stuck, whatever its type (a streaming player fetches
 *  its video as `xhr`, so the stuck request of a hung seek is rarely of type `media`). */
export const PENDING_AFTER_MS = 10_000
/** The longest console text kept. */
export const CONSOLE_TEXT_LIMIT = 300
/** Requests a page may have open before the oldest is forgotten. */
export const IN_FLIGHT_LIMIT = 200
/** At most this many stuck requests in one evidence event; the rest of the list is failures. */
const PENDING_SHOWN = 10
/** The media pipeline's properties kept: its state, buffering, errors, decoders and freezes.
 *  Never the frame's address or title. */
const MEDIA_PROPERTY = /State|Error|Decoder|Renderer|Freezing|Roughness|Streaming|Duration/
const MEDIA_PROPERTY_EXCLUDED = /Url|Title/i
/** The fields of a media event kept besides its name. */
const MEDIA_STATE_KEPT = 20
const MEDIA_EVENT_FIELDS = ['state', 'pipeline_state', 'buffering_state', 'reason', 'duration', 'seek_target', 'time', 'error']
const BUCKET_MS = 10_000

type Scope = () => { ws?: string; panel?: string }
type PageEvent = 'play' | 'pause' | 'unresponsive' | 'responsive' | 'gone'

interface Timed<T> { at: number; value: T }
interface ConsoleEntry { level: 'warning' | 'error'; text: string }
interface RequestEntry { host: string; type: string; status?: number; error?: string; ms?: number }
interface PageEntry { event: PageEvent; reason?: string }
interface InFlight { at: number; host: string; type: string }
interface MediaEntry { player: number; kind: 'event' | 'property' | 'message' | 'error'; name?: string; value?: string | number | boolean; level?: 'warning' | 'error'; text?: string; code?: number }

/** The guest's DevTools protocol client (Electron's `Debugger`), as far as evidence uses it. */
export interface EvidenceDebugger {
  attach(protocolVersion?: string): void
  isAttached(): boolean
  detach(): void
  sendCommand(method: string, params?: object): Promise<unknown>
  on(event: string, listener: (...args: any[]) => void): unknown
  removeListener(event: string, listener: (...args: any[]) => void): unknown
}

/** The request details the dispatcher reads (Electron's OnSendHeaders/OnCompleted/OnErrorOccurred details). */
export interface ObservedRequest { id: number; url: string; resourceType: string; webContentsId?: number; statusCode?: number; error?: string }
interface RequestSource {
  onSendHeaders(listener: (details: ObservedRequest) => void): void
  onCompleted(listener: (details: ObservedRequest) => void): void
  onErrorOccurred(listener: (details: ObservedRequest) => void): void
}
/** What evidence needs from a guest: its events, address and session. */
export type EvidenceContents = Pick<WebContents, 'id' | 'on' | 'getURL' | 'isDestroyed'> & { session: { webRequest: unknown }; debugger?: EvidenceDebugger }

/** A count over the last 2 minutes, in 10-second buckets. */
class RecentCount {
  private readonly buckets = new Map<number, number>()
  add(at: number): void {
    const bucket = Math.floor(at / BUCKET_MS)
    this.buckets.set(bucket, (this.buckets.get(bucket) ?? 0) + 1)
    for (const key of this.buckets.keys()) if (key < bucket - EVIDENCE_WINDOW_MS / BUCKET_MS) this.buckets.delete(key)
  }
  within(now: number): number {
    const from = Math.floor((now - EVIDENCE_WINDOW_MS) / BUCKET_MS)
    let total = 0
    for (const [key, count] of this.buckets) if (key >= from) total += count
    return total
  }
}

/** The newest entries of one list, at most `limit`, none older than the window. */
class RecentList<T> {
  readonly entries: Timed<T>[] = []
  constructor(private readonly limit: number, private readonly dropped: RecentCount) {}
  push(at: number, value: T): void {
    this.expire(at)
    this.entries.push({ at, value })
    if (this.entries.length > this.limit) { this.entries.shift(); this.dropped.add(at) }
  }
  expire(now: number): void {
    while (this.entries.length && this.entries[0].at < now - EVIDENCE_WINDOW_MS) this.entries.shift()
  }
}

class PageBuffer {
  dropped = new RecentCount()
  aborted = new RecentCount()
  console = new RecentList<ConsoleEntry>(BROWSER_EVIDENCE_LIMITS.console, this.dropped)
  requests = new RecentList<RequestEntry>(BROWSER_EVIDENCE_LIMITS.requests, this.dropped)
  page = new RecentList<PageEntry>(BROWSER_EVIDENCE_LIMITS.page, this.dropped)
  /** The pipeline's events and properties, and apart from them its messages and errors, so a
   *  chatty player can't push its errors out. */
  mediaState = new RecentList<MediaEntry>(MEDIA_STATE_KEPT, this.dropped)
  mediaProblems = new RecentList<MediaEntry>(BROWSER_EVIDENCE_LIMITS.media - MEDIA_STATE_KEPT, this.dropped)
  inFlight = new Map<number, InFlight>()
  players = new Map<string, number>()
  lastPlayer = 0
  /** Our attachment to the guest's debugger; `released` once a served page took it over. */
  pipeline?: { off: () => void }
  released = false
  constructor(readonly contents: EvidenceContents, readonly scope: Scope, readonly panel: string | undefined) {}
}

function consoleText(message: unknown, limit = CONSOLE_TEXT_LIMIT): string {
  const text = journalHostOnlyText(String(message ?? ''))
  return text.length <= limit ? text : text.slice(0, limit - 1) + '…'
}

const mediaName = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,60}$/.test(value) ? value : undefined
const mediaValue = (value: unknown): string | number | boolean | undefined =>
  typeof value === 'number' || typeof value === 'boolean' ? value
    : typeof value === 'string' ? consoleText(value, 80) : undefined

/** One of the pipeline's events (`{"event":"kBufferingStateChanged","state":…}` or plain text):
 *  its name and the few fields that tell its state. */
function mediaEvent(raw: unknown): { name: string; value?: string } | undefined {
  let parsed: unknown = raw
  if (typeof raw === 'string') { try { parsed = JSON.parse(raw) } catch { parsed = raw } }
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    // An event's fields may sit one level down (`{"event":…,"params":{"state":…}}`).
    const top = parsed as Record<string, unknown>
    const nested = [top.params, top.data].find(value => value && typeof value === 'object' && !Array.isArray(value)) as Record<string, unknown> | undefined
    const fields = { ...nested, ...top }
    const name = mediaName(fields.event) ?? mediaName(fields.name)
    if (!name) return undefined
    const kept = MEDIA_EVENT_FIELDS.flatMap(field => {
      const value = mediaValue(fields[field])
      return value === undefined ? [] : [`${field}=${value}`]
    })
    return { name, ...(kept.length && { value: consoleText(kept.join(' '), 80) }) }
  }
  const text = typeof parsed === 'string' ? parsed.trim() : ''
  const name = mediaName(text.split(/\s/, 1)[0])
  return name ? { name } : undefined
}

/** `net::ERR_CONNECTION_RESET` → `ERR_CONNECTION_RESET`. */
function errorCode(error: string | undefined): string {
  return (error ?? 'unknown').replace(/^net::/, '').slice(0, 80)
}

export interface BrowserEvidenceOptions {
  /** Whether capture is on: nothing is buffered while it's off. */
  active: () => boolean
  record: (event: JournalInput) => unknown
  now?: () => number
  /** Runs the debugger's attachment after the guest's other setup (a served page attaches its
   *  own debugger in the same tick it is tracked). */
  defer?: (work: () => void) => void
}

export function createBrowserEvidence(options: BrowserEvidenceOptions) {
  const now = options.now ?? (() => Date.now())
  const byContents = new Map<number, PageBuffer>()
  const byPanel = new Map<string, PageBuffer>()
  const sessions = new WeakSet<object>()
  const defer = options.defer ?? (work => { setImmediate(work) })

  function pushMedia(buffer: PageBuffer, playerId: unknown, entry: Omit<MediaEntry, 'player'>): void {
    if (!options.active() || byContents.get(buffer.contents.id) !== buffer) return
    const key = String(playerId ?? '')
    let player = buffer.players.get(key)
    if (player === undefined) {
      player = ++buffer.lastPlayer
      // A page that makes many players keeps numbering; its map stays small.
      if (buffer.players.size >= 50) buffer.players.clear()
      buffer.players.set(key, player)
    }
    const at = now()
    if (entry.kind === 'message' || entry.kind === 'error') { buffer.mediaProblems.push(at, { player, ...entry }); return }
    // A property keeps its latest value only: a periodic one (roughness, freezes) is one line.
    if (entry.kind === 'property') {
      const older = buffer.mediaState.entries.findIndex(item => item.value.kind === 'property' && item.value.player === player && item.value.name === entry.name)
      if (older >= 0) buffer.mediaState.entries.splice(older, 1)
    }
    buffer.mediaState.push(at, { player, ...entry })
  }

  function onMediaMessage(buffer: PageBuffer, method: string, params: Record<string, any> | undefined): void {
    const player = params?.playerId
    if (method === 'Media.playerEventsAdded') {
      for (const item of Array.isArray(params?.events) ? params.events : []) {
        const event = mediaEvent(item?.value)
        if (event) pushMedia(buffer, player, { kind: 'event', ...event })
      }
    } else if (method === 'Media.playerPropertiesChanged') {
      for (const item of Array.isArray(params?.properties) ? params.properties : []) {
        const name = mediaName(item?.name)
        if (!name || !MEDIA_PROPERTY.test(name) || MEDIA_PROPERTY_EXCLUDED.test(name)) continue
        const value = mediaValue(item?.value)
        pushMedia(buffer, player, { kind: 'property', name, ...(value !== undefined && { value }) })
      }
    } else if (method === 'Media.playerMessagesLogged') {
      for (const item of Array.isArray(params?.messages) ? params.messages : []) {
        if (item?.level !== 'warning' && item?.level !== 'error') continue
        pushMedia(buffer, player, { kind: 'message', level: item.level, text: consoleText(item.message) })
      }
    } else if (method === 'Media.playerErrorsRaised') {
      for (const item of Array.isArray(params?.errors) ? params.errors : []) {
        const name = mediaName(item?.errorType) ?? 'unknown'
        pushMedia(buffer, player, { kind: 'error', name, ...(Number.isInteger(item?.code) && { code: item.code }) })
      }
    }
  }

  /** Attaches the guest's debugger for the media pipeline, if it's free and capture is on. */
  function attachPipeline(buffer: PageBuffer): void {
    const { contents } = buffer
    if (buffer.pipeline || buffer.released || !options.active() || byContents.get(contents.id) !== buffer) return
    let dbg: EvidenceDebugger | undefined
    try {
      if (contents.isDestroyed()) return
      dbg = contents.debugger
      // Someone else's (a served page's screencast and input): left alone, no pipeline evidence.
      if (!dbg || dbg.isAttached()) return
      dbg.attach('1.3')
    } catch { return }
    const attached = dbg
    const message = (_event: unknown, method: string, params: Record<string, any> | undefined) => onMediaMessage(buffer, method, params)
    // DevTools opened on the guest, or the guest closing, ends the session.
    const detached = () => stop(false)
    const stop = (detach: boolean) => {
      attached.removeListener('message', message)
      attached.removeListener('detach', detached)
      buffer.pipeline = undefined
      if (detach && !contents.isDestroyed()) { try { if (attached.isAttached()) attached.detach() } catch { /* already gone */ } }
    }
    attached.on('message', message)
    attached.on('detach', detached)
    buffer.pipeline = { off: () => stop(true) }
    void attached.sendCommand('Media.enable').catch(() => { buffer.pipeline?.off() })
  }

  const bufferOf = (contentsId: number | undefined) => {
    if (contentsId === undefined || !options.active()) return undefined
    return byContents.get(contentsId)
  }

  function observeSession(source: RequestSource): void {
    if (sessions.has(source)) return
    sessions.add(source)
    source.onSendHeaders(details => {
      const buffer = bufferOf(details.webContentsId)
      if (!buffer) return
      buffer.inFlight.set(details.id, { at: now(), host: journalBrowserHost(details.url), type: details.resourceType })
      if (buffer.inFlight.size > IN_FLIGHT_LIMIT) buffer.inFlight.delete(buffer.inFlight.keys().next().value!)
    })
    source.onCompleted(details => {
      const buffer = bufferOf(details.webContentsId)
      if (!buffer) return
      const started = buffer.inFlight.get(details.id)
      buffer.inFlight.delete(details.id)
      if ((details.statusCode ?? 0) < 400) return
      const at = now()
      buffer.requests.push(at, {
        host: journalBrowserHost(details.url), type: details.resourceType, status: details.statusCode,
        ...(started && { ms: at - started.at }),
      })
    })
    source.onErrorOccurred(details => {
      const buffer = bufferOf(details.webContentsId)
      if (!buffer) return
      const started = buffer.inFlight.get(details.id)
      buffer.inFlight.delete(details.id)
      const at = now()
      // A cancelled request (a seek, a navigation) is normal: counted, not listed.
      if (details.error === 'net::ERR_ABORTED') { buffer.aborted.add(at); return }
      buffer.requests.push(at, {
        host: journalBrowserHost(details.url), type: details.resourceType, error: errorCode(details.error),
        ...(started && { ms: at - started.at }),
      })
    })
  }

  function forget(buffer: PageBuffer): void {
    buffer.pipeline?.off()
    if (byContents.get(buffer.contents.id) === buffer) byContents.delete(buffer.contents.id)
    if (buffer.panel && byPanel.get(buffer.panel) === buffer) byPanel.delete(buffer.panel)
  }

  function track(contents: EvidenceContents, scope: Scope): void {
    const panel = scope().panel
    const buffer = new PageBuffer(contents, scope, panel)
    byContents.set(contents.id, buffer)
    // The newest guest of a panel is the one its flag means.
    if (panel) byPanel.set(panel, buffer)
    // A guest without a session's request events (a stand-in) still keeps its page's own evidence.
    const requests = (contents.session as { webRequest?: unknown } | undefined)?.webRequest
    if (requests && typeof requests === 'object') observeSession(requests as RequestSource)
    defer(() => { try { attachPipeline(buffer) } catch { /* The page works without its pipeline evidence. */ } })
    const pageEvent = (event: PageEvent, reason?: string) => {
      if (!options.active() || byContents.get(contents.id) !== buffer) return
      buffer.page.push(now(), { event, ...(reason && { reason: reason.slice(0, 40) }) })
    }
    const on = contents.on.bind(contents) as (event: string, listener: (...args: any[]) => void) => unknown
    on('console-message', (details: { level?: string; message?: string }) => {
      if (!options.active() || byContents.get(contents.id) !== buffer) return
      if (details?.level !== 'warning' && details?.level !== 'error') return
      buffer.console.push(now(), { level: details.level, text: consoleText(details.message) })
    })
    on('media-started-playing', () => pageEvent('play'))
    on('media-paused', () => pageEvent('pause'))
    on('responsive', () => pageEvent('responsive'))
    on('unresponsive', () => {
      pageEvent('unresponsive')
      // Recorded as it stops answering, flagged or not: a page that never recovers is still in
      // the journal (REQ-070 AC3). Its process ending is app.crash, from crashCapture.ts.
      if (!options.active()) return
      const { ws, panel: current } = scope()
      try {
        options.record({ kind: 'browser.unresponsive', ...(ws && { ws }), ...(current && { panel: current }),
          data: { host: journalBrowserHost(contents.isDestroyed() ? undefined : contents.getURL()) } })
      } catch { /* The page's own listeners must keep running whatever the journal does. */ }
    })
    on('render-process-gone', (_event: unknown, details: { reason?: string }) => pageEvent('gone', details?.reason))
    on('destroyed', () => forget(buffer))
  }

  /** The panel's evidence as of now, for the flag that is being saved; undefined for a flag
   *  that doesn't name a browser panel, or a panel with no page here. */
  function flagEvidence(envelope: ContextEnvelope | undefined): ((flag: string) => JournalInput[]) | undefined {
    const named = envelope?.rendering?.panel
    if (!named || named.type !== 'browser' || !options.active()) return undefined
    const buffer = byPanel.get(named.id)
    if (!buffer) return undefined
    const at = now()
    const ago = (time: number) => Math.max(0, at - time)
    for (const list of [buffer.console, buffer.requests, buffer.page, buffer.mediaState, buffer.mediaProblems]) list.expire(at)
    const pending = [...buffer.inFlight.values()]
      .filter(request => at - request.at >= PENDING_AFTER_MS)
      .slice(-PENDING_SHOWN)
      .map(request => ({ at: request.at, value: { host: request.host, type: request.type, ms: at - request.at, pending: true as const } }))
    const failed = buffer.requests.entries.slice(-(BROWSER_EVIDENCE_LIMITS.requests - pending.length))
    const requests = [...pending, ...failed].sort((a, b) => a.at - b.at).map(entry => ({ ago: ago(entry.at), ...entry.value }))
    const aborted = buffer.aborted.within(at)
    const dropped = buffer.dropped.within(at)
    const { ws } = buffer.scope()
    const host = journalBrowserHost(buffer.contents.isDestroyed() ? undefined : buffer.contents.getURL())
    const data = {
      host,
      console: buffer.console.entries.map(entry => ({ ago: ago(entry.at), ...entry.value })),
      requests,
      page: buffer.page.entries.map(entry => ({ ago: ago(entry.at), ...entry.value })),
      media: [...buffer.mediaState.entries, ...buffer.mediaProblems.entries].sort((a, b) => a.at - b.at)
        .map(entry => ({ ago: ago(entry.at), ...entry.value })),
      ...(aborted && { aborted }),
      ...(dropped && { dropped }),
    }
    return flag => [{ kind: 'browser.evidence', ...(ws && { ws }), panel: named.id, data: { flag, ...data } }]
  }

  /** Capture turned off: everything buffered goes, and the debuggers are let go (REQ-070 AC5). */
  function clear(): void {
    for (const buffer of new Set(byContents.values())) {
      buffer.pipeline?.off()
      const fresh = new PageBuffer(buffer.contents, buffer.scope, buffer.panel)
      Object.assign(buffer, {
        dropped: fresh.dropped, aborted: fresh.aborted, console: fresh.console, requests: fresh.requests,
        page: fresh.page, mediaState: fresh.mediaState, mediaProblems: fresh.mediaProblems, inFlight: fresh.inFlight, players: fresh.players, lastPlayer: 0,
      })
    }
  }

  /** Capture turned on again: the pages' debuggers are attached where they're free. */
  function resume(): void {
    for (const buffer of new Set(byContents.values())) attachPipeline(buffer)
  }

  /** A served page is about to attach this guest's debugger for its screencast and input: ours
   *  goes first, and this guest keeps no pipeline evidence. */
  function releaseDebugger(contents: Pick<EvidenceContents, 'id'>): void {
    const buffer = byContents.get(contents.id)
    if (!buffer) return
    buffer.released = true
    buffer.pipeline?.off()
  }

  return {
    track, flagEvidence, clear, resume, releaseDebugger,
    /** How many pages are buffered (for tests). */
    get pages() { return byContents.size },
  }
}

export type BrowserEvidence = ReturnType<typeof createBrowserEvidence>
