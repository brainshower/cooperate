// REQ-070: a browser panel's rolling page evidence, written when the panel is flagged.
// Made-up pages and hosts only; fake guests and sessions stand in for Electron.
// Test Plan: journal-improvements §3.1
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { readdirSync, readFileSync } from 'node:fs'
import Ajv2020 from 'ajv/dist/2020'
import { describe, expect, it } from 'vitest'
import { DEFAULT_OPTIMIZATION_CAPTURE } from '../../shared/optimizationCapture'
import type { ContextEnvelope } from '../../shared/contextCapture'
import { createBrowserEvidence, EVIDENCE_WINDOW_MS, type EvidenceContents, type ObservedRequest } from './browserEvidence'
import { limitJournalEvent, makeJournalEvent, type JournalInput } from './envelope'
import { buildSchema, BROWSER_EVIDENCE_LIMITS } from './kinds'
import { JournalWriter } from './journalWriter'
import { journalRunFiles, journalRunLines } from './runRecovery'

type Listener = (details: ObservedRequest) => void

/** A guest session's webRequest: one listener per event, as Electron keeps it. */
function fakeSession() {
  const listeners: Record<string, Listener> = {}
  const registrations: string[] = []
  const register = (name: string) => (listener: Listener) => { registrations.push(name); listeners[name] = listener }
  return {
    registrations,
    webRequest: { onSendHeaders: register('send'), onCompleted: register('completed'), onErrorOccurred: register('error') },
    send: (details: ObservedRequest) => listeners.send?.(details),
    completed: (details: ObservedRequest) => listeners.completed?.(details),
    error: (details: ObservedRequest) => listeners.error?.(details),
  }
}

/** A guest's DevTools protocol client: one attachment at a time, as Electron's Debugger. */
function fakeDebugger(attachedBySomeoneElse = false) {
  let attached = attachedBySomeoneElse
  const commands: string[] = []
  const dbg = Object.assign(new EventEmitter(), {
    commands,
    attach() { if (attached) throw new Error('Another debugger is already attached'); attached = true },
    isAttached: () => attached,
    detach() { attached = false; commands.push('detach') },
    sendCommand: async (method: string) => { commands.push(method) },
    /** DevTools opened on the guest: Electron ends the session. */
    takenByDevTools() { attached = false; dbg.emit('detach', {}, 'replaced with devtools') },
  })
  return dbg
}

function fakeGuest(id: number, session: ReturnType<typeof fakeSession>, url = 'https://video.example/watch?v=private-id', dbg = fakeDebugger()) {
  const emitter = new EventEmitter()
  let destroyed = false
  const contents = Object.assign(emitter, {
    id, session, debugger: dbg, getURL: () => url, isDestroyed: () => destroyed,
    destroy() { destroyed = true; emitter.emit('destroyed') },
  })
  return contents as typeof contents & EvidenceContents
}

const envelope = (panel: string, type: string): ContextEnvelope => ({
  capturedAt: '2026-12-16T12:00:00.000Z', path: [], rendering: { windowId: 1, panel: { id: panel, type: type as 'browser' }, location: null },
})

function setUp(active = { on: true }, dbg = fakeDebugger()) {
  let time = Date.parse('2026-12-16T12:00:00.000Z')
  const recorded: JournalInput[] = []
  const evidence = createBrowserEvidence({ active: () => active.on, record: event => recorded.push(event), now: () => time, defer: work => work() })
  const session = fakeSession()
  const guest = fakeGuest(7, session, undefined, dbg)
  evidence.track(guest, () => ({ ws: 'synthetic-workspace', panel: 'synthetic-browser' }))
  const advance = (ms: number) => { time += ms }
  const snapshot = (panel = 'synthetic-browser', type = 'browser') => evidence.flagEvidence(envelope(panel, type))?.('evt_01M9EA0HV2J7V3W5X8Y9Z0A1B2')[0]
  return { evidence, session, guest, recorded, advance, snapshot, active, dbg }
}

const request = (id: number, url: string, resourceType: string, extra: Partial<ObservedRequest> = {}): ObservedRequest =>
  ({ id, url, resourceType, webContentsId: 7, ...extra })

describe('browser page evidence', () => {
  it('T-U-24.3.09 keeps console errors, failed and stuck requests (host only), play, pause and hangs', () => {
    const { session, guest, advance, snapshot } = setUp()
    guest.emit('media-started-playing')
    guest.emit('console-message', { level: 'info', message: 'Synthetic info is not kept' })
    guest.emit('console-message', { level: 'warning', message: 'Synthetic slow load from https://media.video.example/seg/42?token=abc' })
    guest.emit('console-message', { level: 'error', message: 'x'.repeat(500) })
    session.send(request(1, 'https://media.video.example/segment/9?range=1-2', 'xhr'))
    session.send(request(2, 'https://media.video.example/clip.mp4', 'media'))
    session.send(request(3, 'https://static.video.example/app.js', 'script'))
    session.send(request(4, 'https://media.video.example/segment/10', 'xhr'))
    session.send(request(99, 'https://other.example/page', 'xhr', { webContentsId: 8 }))
    advance(400)
    session.completed(request(2, 'https://media.video.example/clip.mp4', 'media', { statusCode: 503 }))
    session.completed(request(3, 'https://static.video.example/app.js', 'script', { statusCode: 200 }))
    session.error(request(4, 'https://media.video.example/segment/10', 'xhr', { error: 'net::ERR_ABORTED' }))
    session.error(request(5, 'https://api.video.example/stats?id=1', 'ping', { error: 'net::ERR_CONNECTION_RESET' }))
    guest.emit('media-paused')
    guest.emit('unresponsive')
    guest.emit('responsive')
    guest.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 11 })
    advance(11_000)

    const event = snapshot()!
    expect(event).toMatchObject({ kind: 'browser.evidence', ws: 'synthetic-workspace', panel: 'synthetic-browser' })
    const data = event.data as Record<string, any>
    expect(data.flag).toBe('evt_01M9EA0HV2J7V3W5X8Y9Z0A1B2')
    expect(data.host).toBe('video.example')
    expect(data.console).toStrictEqual([
      { ago: 11_400, level: 'warning', text: 'Synthetic slow load from https://media.video.example' },
      { ago: 11_400, level: 'error', text: 'x'.repeat(299) + '…' },
    ])
    expect(data.requests).toStrictEqual([
      { ago: 11_400, host: 'media.video.example', type: 'xhr', ms: 11_400, pending: true },
      { ago: 11_000, host: 'media.video.example', type: 'media', status: 503, ms: 400 },
      { ago: 11_000, host: 'api.video.example', type: 'ping', error: 'ERR_CONNECTION_RESET' },
    ])
    expect(data.aborted).toBe(1)
    expect(data.page).toStrictEqual([
      { ago: 11_400, event: 'play' }, { ago: 11_000, event: 'pause' }, { ago: 11_000, event: 'unresponsive' },
      { ago: 11_000, event: 'responsive' }, { ago: 11_000, event: 'gone', reason: 'crashed' },
    ])
    // Addresses are hosts only: no path, query or other page's request anywhere.
    const text = JSON.stringify(data)
    for (const leaked of ['private-id', 'segment', 'token', 'clip.mp4', 'stats', 'other.example']) expect(text).not.toContain(leaked)
    // The kind's schema allows exactly these fields.
    const validate = new Ajv2020({ strictTypes: false, keywords: ['x-cooperate'] }).compile(buildSchema())
    const line = makeJournalEvent({ id: 'evt_01M9EA0HV3K8W4X6Y9Z0A1B2C3', ts: '2026-12-16T12:00:11.400Z', run: 'run_01M9F00BP07ZQD351W9WRF2H10', seq: 2, mono: 1 } as never, event, value => value)
    expect(validate(line), JSON.stringify(validate.errors)).toBe(true)
    expect(validate({ ...line, data: { ...data, requests: [{ ago: 1, host: 'a.example', type: 'xhr', url: 'https://a.example/p' }] } })).toBe(false)
  })

  it('T-U-24.3.09 any request open 10 s or more is pending, whatever its type; one open under 10 s is not', () => {
    const { session, advance, snapshot } = setUp()
    session.send(request(1, 'https://rr1.media.video.example/videoplayback?range=0-1', 'xhr'))
    advance(1_000)
    session.send(request(2, 'https://static.video.example/app.js', 'script'))
    advance(8_000)
    expect(snapshot()!.data!.requests).toStrictEqual([])
    advance(1_000)
    expect(snapshot()!.data!.requests).toStrictEqual([{ ago: 10_000, host: 'rr1.media.video.example', type: 'xhr', ms: 10_000, pending: true }])
    advance(1_000)
    expect(snapshot()!.data!.requests).toStrictEqual([
      { ago: 11_000, host: 'rr1.media.video.example', type: 'xhr', ms: 11_000, pending: true },
      { ago: 10_000, host: 'static.video.example', type: 'script', ms: 10_000, pending: true },
    ])
  })

  it('T-U-24.3.09 drops anything older than 2 minutes and keeps each list bounded, counting what it dropped', () => {
    const { session, guest, advance, snapshot, dbg } = setUp()
    guest.emit('console-message', { level: 'error', message: 'Synthetic old failure' })
    session.error(request(1, 'https://old.example/a', 'media', { error: 'net::ERR_FAILED' }))
    guest.emit('media-started-playing')
    advance(EVIDENCE_WINDOW_MS + 1)
    expect(snapshot()!.data).toMatchObject({ console: [], requests: [], page: [], media: [] })

    for (let i = 0; i < 100; i++) {
      guest.emit('console-message', { level: 'error', message: `Synthetic failure ${i}` })
      session.completed(request(100 + i, 'https://media.video.example/s', 'media', { statusCode: 404 }))
      guest.emit(i % 2 ? 'media-paused' : 'media-started-playing')
      advance(10)
    }
    const data = snapshot()!.data as Record<string, any>
    expect(data.console).toHaveLength(BROWSER_EVIDENCE_LIMITS.console)
    expect(data.console.at(-1).text).toBe('Synthetic failure 99')
    expect(data.requests).toHaveLength(BROWSER_EVIDENCE_LIMITS.requests)
    expect(data.page).toHaveLength(BROWSER_EVIDENCE_LIMITS.page)
    expect(data.dropped).toBe(300 - 20 - 30 - 20)
    // A full buffer of the longest console and pipeline lines still fits its line uncut.
    for (let i = 0; i < 20; i++) guest.emit('console-message', { level: 'error', message: 'y'.repeat(400) })
    for (let i = 0; i < 30; i++) dbg.emit('message', {}, 'Media.playerMessagesLogged', { playerId: `p${i}`, messages: [{ level: 'error', message: 'z'.repeat(400) }] })
    for (let i = 0; i < 30; i++) dbg.emit('message', {}, 'Media.playerEventsAdded', { playerId: `p${i}`, events: [{ value: JSON.stringify({ event: 'kBufferingStateChanged', state: 'w'.repeat(200), reason: 'v'.repeat(200) }) }] })
    expect(snapshot()!.data!.media).toHaveLength(BROWSER_EVIDENCE_LIMITS.media)
    const full = makeJournalEvent({ id: 'evt_01M9EA0HV3K8W4X6Y9Z0A1B2C3', ts: '2026-12-16T12:00:11.400Z', run: 'run_01M9F00BP07ZQD351W9WRF2H10', seq: 2, mono: 1 } as never, snapshot()!, value => value)
    expect(limitJournalEvent(structuredClone(full))).toStrictEqual(full)
  })

  it('T-U-24.3.10 a flag naming a browser panel writes browser.evidence linked to the flag; a flag on another panel type does not', async () => {
    const { evidence, guest } = setUp()
    guest.emit('console-message', { level: 'error', message: 'Synthetic player failure' })
    const root = await mkdtemp(path.join(tmpdir(), 'journal-browser-evidence-'))
    const folder = path.join(root, 'journal')
    const writer = new JournalWriter({
      userData: root, onFailure: () => {}, flagEvidence: evidence.flagEvidence,
      build: { version: '1.0', commit: 'synthetic', build: 'test', pi: '1.0', computer: 'synthetic', electron: '1.0', node: '22', os: 'fixture', role: 'computer' },
    })
    try {
      await mkdir(folder)
      await writer.configure({ ...DEFAULT_OPTIMIZATION_CAPTURE, folder, enabled: true })
      await expect(writer.saveFlag('Synthetic: the video stopped', 'key', envelope('synthetic-browser', 'browser'), { ws: 'synthetic-workspace' })).resolves.toBe('written')
      await expect(writer.saveFlag('Synthetic: the editor note', 'key', envelope('synthetic-browser', 'editor'), { ws: 'synthetic-workspace' })).resolves.toBe('written')
      await expect(writer.saveFlag('Synthetic: another browser', 'key', envelope('synthetic-unknown-browser', 'browser'), { ws: 'synthetic-workspace' })).resolves.toBe('written')
      await writer.stop('quit')
      const events: Array<Record<string, any>> = []
      for await (const run of journalRunFiles(folder)) for await (const event of journalRunLines(run.file)) if (event) events.push(event)
      const kinds = events.map(event => event.kind).filter(kind => kind === 'user.flag' || kind === 'browser.evidence')
      expect(kinds).toStrictEqual(['user.flag', 'browser.evidence', 'user.flag', 'user.flag'])
      const [flag, found] = events.filter(event => event.kind === 'user.flag' || event.kind === 'browser.evidence')
      expect(found).toMatchObject({ panel: 'synthetic-browser', ws: 'synthetic-workspace', level: 'info', data: { flag: flag.id, console: [{ level: 'error', text: 'Synthetic player failure' }] } })
      expect(found.fp).toBeUndefined()
      expect(flag.panel).toBe('synthetic-browser')
    } finally {
      await writer.stop('quit')
      await rm(root, { recursive: true, force: true })
    }
  })

  it('T-U-24.3.11 an unresponsive page is recorded unflagged; its process ending is already app.crash, not recorded again here', () => {
    const { guest, recorded } = setUp()
    guest.emit('unresponsive')
    guest.emit('responsive')
    guest.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 11 })
    expect(recorded).toStrictEqual([{ kind: 'browser.unresponsive', ws: 'synthetic-workspace', panel: 'synthetic-browser', data: { host: 'video.example' } }])
  })

  it('T-U-24.3.11 a closed panel\'s buffer is gone, and a newer page of the panel keeps its own', () => {
    const { evidence, session, guest, snapshot } = setUp()
    guest.emit('console-message', { level: 'error', message: 'Synthetic failure' })
    const newer = fakeGuest(9, session, 'https://newer.example/')
    evidence.track(newer, () => ({ ws: 'synthetic-workspace', panel: 'synthetic-browser' }))
    newer.emit('console-message', { level: 'warning', message: 'Synthetic newer warning' })
    guest.destroy()
    expect(snapshot()!.data).toMatchObject({ host: 'newer.example', console: [{ text: 'Synthetic newer warning' }] })
    newer.destroy()
    expect(evidence.pages).toBe(0)
    expect(snapshot()).toBeUndefined()
  })

  it('T-U-24.3.11 nothing is buffered or recorded while capture is off, and turning it off drops what was kept', () => {
    const { evidence, session, guest, recorded, snapshot, active, advance } = setUp({ on: false })
    guest.emit('console-message', { level: 'error', message: 'Synthetic failure while off' })
    session.send(request(1, 'https://media.video.example/clip.mp4', 'media'))
    session.error(request(2, 'https://media.video.example/x', 'media', { error: 'net::ERR_FAILED' }))
    guest.emit('media-started-playing')
    guest.emit('unresponsive')
    expect(recorded).toStrictEqual([])
    expect(snapshot()).toBeUndefined()
    active.on = true
    advance(11_000)
    expect(snapshot()!.data).toMatchObject({ console: [], requests: [], page: [] })
    guest.emit('console-message', { level: 'error', message: 'Synthetic failure while on' })
    evidence.clear()
    expect(snapshot()!.data).toMatchObject({ console: [], requests: [], page: [] })
  })

  it('T-U-24.3.09 the media pipeline: its errors, warnings, buffering and seek land in the buffer and the evidence, host only', () => {
    const { dbg, advance, snapshot } = setUp()
    expect(dbg.isAttached()).toBe(true)
    expect(dbg.commands).toStrictEqual(['Media.enable'])
    dbg.emit('message', {}, 'Media.playerEventsAdded', { playerId: 'player-a', events: [
      { timestamp: 1, value: '{"event":"kSeek","time":184.2}' },
      { timestamp: 2, value: JSON.stringify({ event: 'kBufferingStateChanged', state: 'BUFFERING_HAVE_NOTHING', reason: 'DEMUXER_UNDERFLOW', url: 'https://rr1.media.video.example/videoplayback?id=private' }) },
    ] })
    dbg.emit('message', {}, 'Media.playerPropertiesChanged', { playerId: 'player-a', properties: [
      { name: 'kFrameUrl', value: 'https://video.example/watch?v=private-id' },
      { name: 'kFrameTitle', value: 'A private page title' },
      { name: 'kVideoDecoderName', value: 'VideoToolboxVideoDecoder' },
      { name: 'kResolution', value: '1920x1080' },
    ] })
    dbg.emit('message', {}, 'Media.playerMessagesLogged', { playerId: 'player-a', messages: [
      { level: 'info', message: 'Synthetic info is not kept' },
      { level: 'error', message: 'Synthetic demuxer failure at https://rr1.media.video.example/videoplayback?id=private' },
    ] })
    dbg.emit('message', {}, 'Media.playerErrorsRaised', { playerId: 'player-b', errors: [{ errorType: 'PipelineError', code: 3, stack: [], cause: [], data: {} }] })
    dbg.emit('message', {}, 'Page.screencastFrame', { data: 'not media' })
    advance(2_000)
    const data = snapshot()!.data as Record<string, any>
    expect(data.media).toStrictEqual([
      { ago: 2_000, player: 1, kind: 'event', name: 'kSeek', value: 'time=184.2' },
      { ago: 2_000, player: 1, kind: 'event', name: 'kBufferingStateChanged', value: 'state=BUFFERING_HAVE_NOTHING reason=DEMUXER_UNDERFLOW' },
      { ago: 2_000, player: 1, kind: 'property', name: 'kVideoDecoderName', value: 'VideoToolboxVideoDecoder' },
      { ago: 2_000, player: 1, kind: 'message', level: 'error', text: 'Synthetic demuxer failure at https://rr1.media.video.example' },
      { ago: 2_000, player: 2, kind: 'error', name: 'PipelineError', code: 3 },
    ])
    for (const leaked of ['private', 'title', 'videoplayback']) expect(JSON.stringify(data)).not.toContain(leaked)
  })

  it('T-U-24.3.09 a chatty player keeps its errors: a property is one line at its latest value, and events can\'t push errors out', () => {
    const { dbg, snapshot } = setUp()
    dbg.emit('message', {}, 'Media.playerErrorsRaised', { playerId: 'p', errors: [{ errorType: 'PipelineError', code: 3 }] })
    dbg.emit('message', {}, 'Media.playerEventsAdded', { playerId: 'p', events: [{ value: JSON.stringify({ event: 'kBufferingStateChanged', params: { state: 'BUFFERING_HAVE_NOTHING' } }) }] })
    expect(snapshot()!.data!.media).toContainEqual(expect.objectContaining({ name: 'kBufferingStateChanged', value: 'state=BUFFERING_HAVE_NOTHING' }))
    for (let i = 0; i < 100; i++) {
      dbg.emit('message', {}, 'Media.playerPropertiesChanged', { playerId: 'p', properties: [{ name: 'kVideoPlaybackRoughness', value: i }] })
      dbg.emit('message', {}, 'Media.playerEventsAdded', { playerId: 'p', events: [{ value: '{"event":"kDurationChanged"}' }] })
    }
    const media = snapshot()!.data!.media as Array<Record<string, unknown>>
    expect(media).toHaveLength(BROWSER_EVIDENCE_LIMITS.media - 10 + 1)
    expect(media.filter(entry => entry.kind === 'error')).toStrictEqual([expect.objectContaining({ name: 'PipelineError', code: 3 })])
    expect(media.filter(entry => entry.name === 'kVideoPlaybackRoughness')).toStrictEqual([expect.objectContaining({ value: 99 })])
  })

  it('T-U-24.3.09 a debugger someone else holds is left alone: no crash, no pipeline evidence, the rest still kept', () => {
    const held = fakeDebugger(true)
    const { guest, evidence, snapshot } = setUp(undefined, held)
    expect(held.commands).toStrictEqual([])
    guest.emit('console-message', { level: 'error', message: 'Synthetic failure' })
    expect(snapshot()!.data).toMatchObject({ console: [{ text: 'Synthetic failure' }], media: [] })
    evidence.clear()
    evidence.resume()
    expect(held.isAttached()).toBe(true)
    expect(held.commands).toStrictEqual([])
  })

  it('T-U-24.3.11 the debugger is let go on close, on capture off, to DevTools and to a served page, and taken again on capture on', () => {
    const { dbg, guest, evidence, active } = setUp()
    active.on = false
    evidence.clear()
    expect(dbg.isAttached()).toBe(false)
    evidence.resume()
    expect(dbg.isAttached()).toBe(false)
    active.on = true
    evidence.resume()
    expect(dbg.isAttached()).toBe(true)
    // DevTools takes the guest: the session just ends, and pipeline messages no longer land.
    dbg.takenByDevTools()
    expect(dbg.listenerCount('message')).toBe(0)
    evidence.resume()
    expect(dbg.isAttached()).toBe(true)
    // A served page takes the guest over for its screencast and input.
    evidence.releaseDebugger(guest)
    expect(dbg.isAttached()).toBe(false)
    evidence.resume()
    expect(dbg.isAttached()).toBe(false)

    const other = fakeDebugger()
    const page = fakeGuest(12, fakeSession(), 'https://other.example/', other)
    evidence.track(page, () => ({ panel: 'synthetic-other-browser' }))
    expect(other.isAttached()).toBe(true)
    page.destroy()
    expect(other.listenerCount('message')).toBe(0)
  })

  it('T-U-24.3.09 listens to a shared session once, and only here: no other code takes its request events', () => {
    const { evidence, session } = setUp()
    evidence.track(fakeGuest(11, session), () => ({ panel: 'synthetic-second-browser' }))
    expect(session.registrations).toStrictEqual(['send', 'completed', 'error'])
    const users = (readdirSync('src/main', { recursive: true }) as string[])
      .filter(file => file.endsWith('.ts') && !file.endsWith('.test.ts'))
      .filter(file => /webRequest\.on(SendHeaders|Completed|ErrorOccurred)\b|\bon(SendHeaders|Completed|ErrorOccurred)\(/.test(readFileSync(path.join('src/main', file), 'utf8')))
      .map(file => path.join('src/main', file))
    expect(users).toStrictEqual(['src/main/journal/browserEvidence.ts'])
  })
})
