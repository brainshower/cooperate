// Video Support — one controller per open media panel (Requirements
// REQ-018, REQ-019). It wraps the panel's <video>/<audio> element so the app
// methods (agent and CLI) can seek, play and play a range, and so it can tell
// those programmatic changes apart from the user's own use of the built-in
// controls: a user seek, pause or play ends a playing range at once (REQ-018
// AC5).
//
// MediaViewer creates the controller and registers it under the panel id;
// mediaHostMethods looks it up.
import type { MediaKind } from '../../shared/media/mediaTypes'

export interface MediaRange {
  from: number
  to: number
  loop: boolean
}

type ExpectedEvent = 'play' | 'pause'
type ElementEvent = ExpectedEvent | 'seeked'

/** How close the playhead must be to our own seek target for a `seeked` to
 *  count as ours. Chromium lands on the requested time; this only absorbs
 *  float noise. */
const SEEK_MATCH_S = 0.05

/** How often a playing range checks for its end. The media element's own
 *  timeupdate fires only every ~250 ms, too coarse to stop near `to`. */
const RANGE_POLL_MS = 40

let rangeSeq = 0

export class MediaPlayback {
  readonly panelId: string
  readonly workspaceId: string
  readonly filePath: string
  readonly kind: MediaKind
  readonly element: HTMLMediaElement
  private range: (MediaRange & { id: string }) | null = null
  private expected: ExpectedEvent[] = []
  /** The target of our latest seek, until a `seeked` settles it. Chromium
   *  fires one `seeked` for overlapping seeks, so seeks are not counted: the
   *  event is ours when the playhead sits on our latest target. */
  private pendingSeek: number | null = null
  private poll: ReturnType<typeof setInterval> | null = null
  private readonly detach: () => void

  constructor(options: { panelId: string; workspaceId: string; filePath: string; kind: MediaKind; element: HTMLMediaElement }) {
    this.panelId = options.panelId
    this.workspaceId = options.workspaceId
    this.filePath = options.filePath
    this.kind = options.kind
    this.element = options.element
    const onUserEvent = (event: Event) => this.onElementEvent(event.type as ElementEvent)
    const onTime = () => this.checkRange()
    for (const type of ['seeked', 'play', 'pause'] as const) this.element.addEventListener(type, onUserEvent)
    this.element.addEventListener('timeupdate', onTime)
    this.detach = () => {
      for (const type of ['seeked', 'play', 'pause'] as const) this.element.removeEventListener(type, onUserEvent)
      this.element.removeEventListener('timeupdate', onTime)
    }
  }

  dispose(): void {
    this.endRange()
    this.detach()
  }

  // --- Metadata ---------------------------------------------------------------

  get hasMetadata(): boolean {
    return this.element.readyState >= 1 && Number.isFinite(this.element.duration)
  }

  /** Resolve once metadata (duration, size) is known. Rejects on a load error
   *  or after `timeoutMs`. */
  whenMetadata(timeoutMs = 15_000): Promise<void> {
    if (this.hasMetadata) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const done = (fn: () => void) => {
        clearTimeout(timer)
        this.element.removeEventListener('loadedmetadata', onLoaded)
        this.element.removeEventListener('error', onError)
        fn()
      }
      const onLoaded = () => done(resolve)
      const onError = () => done(() => reject(new Error('media-load-failed')))
      const timer = setTimeout(() => done(() => reject(new Error('media-load-timeout'))), timeoutMs)
      this.element.addEventListener('loadedmetadata', onLoaded)
      this.element.addEventListener('error', onError)
    })
  }

  // --- Programmatic operations (not user actions) ----------------------------

  private expect(event: ExpectedEvent): void {
    this.expected.push(event)
  }

  seek(time: number): void {
    const duration = this.element.duration
    this.pendingSeek = Number.isFinite(duration) ? Math.min(Math.max(0, time), duration) : Math.max(0, time)
    this.element.currentTime = time
  }

  async play(): Promise<void> {
    if (this.element.paused) this.expect('play')
    try {
      await this.element.play()
    } catch (error) {
      this.expected = this.expected.filter(e => e !== 'play')
      throw error
    }
  }

  pause(): void {
    if (!this.element.paused) this.expect('pause')
    this.element.pause()
  }

  setSpeed(rate: number): void {
    this.element.playbackRate = rate
  }

  setVolume(volume: number): void {
    this.element.volume = volume
  }

  setMuted(muted: boolean): void {
    this.element.muted = muted
  }

  // --- Ranges -----------------------------------------------------------------

  get currentRange(): MediaRange | null {
    return this.range ? { from: this.range.from, to: this.range.to, loop: this.range.loop } : null
  }

  /** Seek to `from` and play; stop (or loop) at `to`. Replaces any range. */
  async playRange(from: number, to: number, loop: boolean): Promise<string> {
    this.endRange()
    const id = `range-${++rangeSeq}`
    this.seek(from)
    this.range = { from, to, loop, id }
    this.poll = setInterval(() => this.checkRange(), RANGE_POLL_MS)
    await this.play()
    return id
  }

  endRange(): void {
    this.range = null
    if (this.poll) clearInterval(this.poll)
    this.poll = null
  }

  private checkRange(): void {
    const range = this.range
    if (!range || this.element.seeking) return
    if (this.element.currentTime < range.to) return
    if (range.loop) {
      this.seek(range.from)
      return
    }
    this.endRange()
    this.pause()
    this.seek(range.to)
  }

  private onElementEvent(type: ElementEvent): void {
    if (type === 'seeked') {
      const ours = this.pendingSeek !== null && Math.abs(this.element.currentTime - this.pendingSeek) <= SEEK_MATCH_S
      // Either way the pending seek is settled: a user seek that lands
      // elsewhere supersedes ours, whose own event will not come.
      this.pendingSeek = null
      if (!ours && this.range) this.endRange()
      return
    }
    const index = this.expected.indexOf(type)
    if (index >= 0) {
      this.expected.splice(index, 1)
      return
    }
    // Not something we asked for: the user used the built-in controls.
    if (this.range) this.endRange()
  }
}

// --- Registry ------------------------------------------------------------------

const controllers = new Map<string, MediaPlayback>()
const waiters = new Map<string, Array<(controller: MediaPlayback) => void>>()

export function registerMediaPlayback(controller: MediaPlayback): () => void {
  controllers.set(controller.panelId, controller)
  for (const resolve of waiters.get(controller.panelId) ?? []) resolve(controller)
  waiters.delete(controller.panelId)
  return () => {
    if (controllers.get(controller.panelId) === controller) controllers.delete(controller.panelId)
    controller.dispose()
  }
}

export function getMediaPlayback(panelId: string): MediaPlayback | null {
  return controllers.get(panelId) ?? null
}

/** The controller for a panel that may still be mounting (a just-opened one). */
export function waitForMediaPlayback(panelId: string, timeoutMs = 10_000): Promise<MediaPlayback> {
  const existing = controllers.get(panelId)
  if (existing) return Promise.resolve(existing)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const list = waiters.get(panelId)?.filter(w => w !== onReady) ?? []
      if (list.length) waiters.set(panelId, list)
      else waiters.delete(panelId)
      reject(new Error('media-panel-not-ready'))
    }, timeoutMs)
    const onReady = (controller: MediaPlayback) => {
      clearTimeout(timer)
      resolve(controller)
    }
    waiters.set(panelId, [...(waiters.get(panelId) ?? []), onReady])
  })
}
