// =============================================================================
// A browser page's pictures for joined screens (Always-On Server REQ-024,
// Spec §7.5; the Phase A trial's adjust items, Gaps "Phase A trial").
//
// Chromium's own page streaming (`Page.startScreencast`, JPEG) on the page's
// web contents, paced by the screens:
//   1. Each screen has at most one picture on its way. It acknowledges a
//      picture once it has decoded it; only then does it get the next one, and
//      always the latest (pictures it was too slow for are skipped).
//   2. Chromium sends its next picture only after it is acknowledged, and it is
//      acknowledged when the first screen has shown it: the fastest screen
//      paces the page, so a slow screen can't hold the others back.
//   3. Pictures are fitted to the link: sized to the page (which is sized to
//      the panel of the screen in control); softer (JPEG quality about 40)
//      while the page moves and the link is slow (a picture takes longer than
//      about 60 ms to be shown), and one sharp picture once it is still.
//   4. A screen whose panel is hidden or off screen gets nothing; with no
//      screen showing it, the screencast stops.
//
// Plain node: the page's debugger is injected (servedPages.ts gives Electron's).
// =============================================================================

/** What the page's debugger offers (`webContents.debugger`). */
export interface ScreencastFrame {
  data: string
  /** The screencast it belongs to: a new one each start, the same for all its pictures. */
  sessionId: number
  /** When the page was captured, in seconds. */
  metadata?: { timestamp?: number }
}

export interface ScreencastTarget {
  send(method: string, params?: Record<string, unknown>): Promise<unknown>
  /** Each `Page.screencastFrame`; returns a stop. */
  onFrame(listener: (frame: ScreencastFrame) => void): () => void
}

/** One screen's end: where its pictures go. */
export interface PictureSink {
  picture(seq: number, bytes: Buffer, info: PictureInfo): void
}

export interface PictureInfo {
  width: number
  height: number
  quality: number
}

export interface ScreencastClock {
  now(): number
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

const realClock: ScreencastClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

/** Quality while still, or on a fast link. */
export const SHARP_QUALITY = 75
/** Quality while the page moves on a slow link (the trial: a third smaller). */
export const SOFT_QUALITY = 40
/** A picture slower than this to be shown means a slow link (the trial's figure). */
export const SLOW_PICTURE_MS = 60
/** Pictures closer than this mean the page is moving. */
const MOVING_GAP_MS = 250
/** No picture for this long: still, so one sharp picture. */
const STILL_MS = 300
/** A screen that never acknowledges a picture gets the next one after this. */
const ACK_GIVE_UP_MS = 5_000
/** Pictures are never larger than this (CSS px × scale). */
const MAX_EDGE = 2560

interface Screen {
  sink: PictureSink
  visible: boolean
  /** The picture on its way and when it went, or null. */
  inFlight: { seq: number; sentAt: number } | null
  /** The latest picture it hasn't had yet. */
  waiting: { seq: number; bytes: Buffer; info: PictureInfo } | null
  /** How long its pictures take to be shown (smoothed), or null before the first. */
  pictureMs: number | null
}

export interface ScreencastOptions {
  clock?: ScreencastClock
  log?: { warn(message: string, ...args: unknown[]): void }
}

export class ScreencastPacer {
  private readonly screens = new Map<string, Screen>()
  private readonly clock: ScreencastClock
  private stopFrames: (() => void) | null = null
  private running = false
  private quality = SHARP_QUALITY
  private size = { width: 1280, height: 800, scale: 1 }
  private seq = 0
  /** Chromium's pictures not yet acknowledged to it: their session id and our seq. It may
   *  have more than one out, and stops for good if one is never acknowledged. */
  private chromiumWaiting: Array<{ sessionId: number; seq: number }> = []
  /** The newest picture of the current screencast, by when it was captured. */
  private newest: { sessionId: number; timestamp: number } | null = null
  private lastPictureAt = 0
  private stillTimer: unknown = null
  private restarting: Promise<void> | null = null

  constructor(private readonly target: ScreencastTarget, private readonly opts: ScreencastOptions = {}) {
    this.clock = opts.clock ?? realClock
  }

  /** The quality pictures are taken at now (tests). */
  get currentQuality(): number { return this.quality }

  /** A screen shows the page from now on (`visible` false: it has the panel but hidden). */
  addScreen(id: string, sink: PictureSink, visible = true): void {
    this.screens.set(id, { sink, visible, inFlight: null, waiting: null, pictureMs: null })
    void this.update(true)
  }

  removeScreen(id: string): void {
    this.screens.delete(id)
    this.releaseChromiumIfFree()
    void this.update(false)
  }

  hasScreen(id: string): boolean { return this.screens.has(id) }

  get screenCount(): number { return this.screens.size }

  /** The screen's panel was hidden or shown (REQ-024 AC3). Shown again: a fresh picture. */
  setVisible(id: string, visible: boolean): void {
    const screen = this.screens.get(id)
    if (!screen || screen.visible === visible) return
    screen.visible = visible
    screen.inFlight = null
    screen.waiting = null
    this.releaseChromiumIfFree()
    void this.update(visible)
  }

  /** The page's size (the panel of the screen in control) and that screen's pixel scale. */
  setSize(width: number, height: number, scale = 1): void {
    const next = { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)), scale: Math.min(2, Math.max(1, scale || 1)) }
    if (next.width === this.size.width && next.height === this.size.height && next.scale === this.size.scale) return
    this.size = next
    if (this.running) void this.restart(this.quality)
  }

  /** The screen has shown picture `seq` (REQ-024: acknowledged after it was decoded there). */
  ack(id: string, seq: number): void {
    const screen = this.screens.get(id)
    if (!screen || !screen.inFlight || screen.inFlight.seq !== seq) return
    const took = this.clock.now() - screen.inFlight.sentAt
    screen.pictureMs = screen.pictureMs === null ? took : screen.pictureMs * 0.6 + took * 0.4
    screen.inFlight = null
    if (screen.waiting) {
      // The latest picture it hasn't had: Chromium waits until a screen shows that one.
      const next = screen.waiting
      screen.waiting = null
      this.sendTo(screen, next.seq, next.bytes, next.info)
      return
    }
    // Chromium's picture shown on the first screen: it may take the next one.
    this.ackChromium(seq)
  }

  /** Try Again: forget what this screen was waiting for and send it a fresh picture. */
  async refresh(id: string): Promise<void> {
    const screen = this.screens.get(id)
    if (!screen) return
    screen.inFlight = null
    screen.waiting = null
    this.releaseChromiumIfFree()
    await this.restart(SHARP_QUALITY)
  }

  dispose(): void {
    this.screens.clear()
    void this.stop()
  }

  private visibleScreens(): Screen[] {
    return [...this.screens.values()].filter(screen => screen.visible)
  }

  private async update(fresh: boolean): Promise<void> {
    const showing = this.visibleScreens().length > 0
    if (showing && !this.running) await this.start(SHARP_QUALITY)
    else if (!showing && this.running) await this.stop()
    else if (showing && fresh) await this.restart(this.quality)
  }

  private params(quality: number): Record<string, unknown> {
    const scale = this.size.scale
    return {
      format: 'jpeg',
      quality,
      maxWidth: Math.min(MAX_EDGE, Math.round(this.size.width * scale)),
      maxHeight: Math.min(MAX_EDGE, Math.round(this.size.height * scale)),
      everyNthFrame: 1,
    }
  }

  private async start(quality: number): Promise<void> {
    this.running = true
    this.quality = quality
    if (!this.stopFrames) this.stopFrames = this.target.onFrame(frame => this.onFrame(frame))
    try {
      await this.target.send('Page.startScreencast', this.params(quality))
    } catch (error) {
      this.opts.log?.warn('[browser pictures] could not start the screencast: %O', error)
    }
  }

  private async stop(): Promise<void> {
    this.running = false
    this.chromiumWaiting = []
    if (this.stillTimer !== null) { this.clock.clearTimeout(this.stillTimer); this.stillTimer = null }
    try { await this.target.send('Page.stopScreencast') } catch { /* page gone */ }
  }

  /** Start again at `quality`: Chromium sends the page as it is now at once. */
  private async restart(quality: number): Promise<void> {
    if (this.restarting) await this.restarting
    if (!this.running) return
    this.restarting = (async () => {
      this.chromiumWaiting = []
      try { await this.target.send('Page.stopScreencast') } catch { /* page gone */ }
      if (this.running) await this.start(quality)
    })()
    try { await this.restarting } finally { this.restarting = null }
  }

  private onFrame(frame: ScreencastFrame): void {
    if (!this.running) return
    // Chromium encodes pictures side by side, so one captured earlier can come later: it is
    // out of date, and showing it would leave the old page up until the page next changes.
    const timestamp = frame.metadata?.timestamp
    if (timestamp !== undefined) {
      if (this.newest?.sessionId === frame.sessionId && timestamp < this.newest.timestamp) {
        this.sendAck(frame.sessionId)
        return
      }
      this.newest = { sessionId: frame.sessionId, timestamp }
    }
    const seq = ++this.seq
    const now = this.clock.now()
    const moving = this.lastPictureAt > 0 && now - this.lastPictureAt < MOVING_GAP_MS
    this.lastPictureAt = now
    const bytes = Buffer.from(frame.data, 'base64')
    const info: PictureInfo = { width: this.size.width, height: this.size.height, quality: this.quality }
    const showing = this.visibleScreens()
    this.chromiumWaiting.push({ sessionId: frame.sessionId, seq })
    let sent = false
    for (const screen of showing) {
      if (screen.inFlight && now - screen.inFlight.sentAt < ACK_GIVE_UP_MS) {
        // Latest wins: the one it hasn't had yet is replaced.
        screen.waiting = { seq, bytes, info }
        continue
      }
      this.sendTo(screen, seq, bytes, info)
      sent = true
    }
    // Every showing screen is still busy: Chromium waits for the first of them.
    if (!sent && showing.length === 0) this.ackChromium()
    this.adapt(moving)
  }

  private sendTo(screen: Screen, seq: number, bytes: Buffer, info: PictureInfo): void {
    screen.inFlight = { seq, sentAt: this.clock.now() }
    try { screen.sink.picture(seq, bytes, info) } catch (error) {
      screen.inFlight = null
      this.opts.log?.warn('[browser pictures] a screen\'s picture failed: %O', error)
    }
  }

  /** Acknowledge Chromium's pictures up to `seq` (a newer one shown stands for those before it). */
  private ackChromium(seq = Infinity): void {
    const shown = this.chromiumWaiting.filter(waiting => waiting.seq <= seq)
    this.chromiumWaiting = this.chromiumWaiting.filter(waiting => waiting.seq > seq)
    for (const waiting of shown) this.sendAck(waiting.sessionId)
  }

  private sendAck(sessionId: number): void {
    void this.target.send('Page.screencastFrameAck', { sessionId }).catch(() => { /* page gone */ })
  }

  /** A screen freed of its picture (hidden, gone, Try Again): Chromium isn't held for it. */
  private releaseChromiumIfFree(): void {
    if (!this.chromiumWaiting.length) return
    const busy = this.visibleScreens().some(screen => screen.inFlight !== null)
    if (!busy) this.ackChromium()
  }

  /** Softer while moving on a slow link; one sharp picture when still (the trial's item 3). */
  private adapt(moving: boolean): void {
    const fastest = Math.min(...this.visibleScreens().map(screen => screen.pictureMs ?? 0))
    const slow = Number.isFinite(fastest) && fastest > SLOW_PICTURE_MS
    if (moving && slow && this.quality !== SOFT_QUALITY) void this.restart(SOFT_QUALITY)
    if (this.stillTimer !== null) this.clock.clearTimeout(this.stillTimer)
    this.stillTimer = this.clock.setTimeout(() => {
      this.stillTimer = null
      if (this.running && this.quality !== SHARP_QUALITY) void this.restart(SHARP_QUALITY)
    }, STILL_MS)
  }
}

// Input from a screen, in the page's terms: shared with the screen's picture.
export { fitPicture, toPagePoint, type PictureFit } from '../../shared/pictureFit'
