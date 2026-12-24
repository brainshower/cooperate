// Test helper: jsdom has no media pipeline, so this gives a real <video> or
// <audio> element a working clock, play/pause and the events the viewer and
// MediaPlayback listen for (Video Support Test Plan §2.2). Used only by tests.
//
// Events fire synchronously. A test plays the user by setting `currentTime`
// or calling play()/pause() on the element itself; MediaPlayback's own
// operations go through the same element, so the difference the controller
// draws (expected vs unexpected events) is exercised for real.

export interface MediaStub {
  /** Report metadata: sets readyState and fires loadedmetadata. */
  loaded(): void
  /** Move the playhead as playback would, firing timeupdate. */
  advance(seconds: number): void
  /** Fire a media error with this MediaError code. */
  fail(code: number): void
  /** With `deferSeeks`, finish every pending seek with one `seeked`, as
   *  Chromium does when seeks overlap. */
  settleSeeks(): void
  readonly element: HTMLMediaElement
}

export function stubMediaElement(
  element: HTMLMediaElement,
  options: { duration: number; videoWidth?: number; videoHeight?: number; deferSeeks?: boolean },
): MediaStub {
  let time = 0
  let paused = true
  let readyState = 0
  let rate = 1
  let volume = 1
  let muted = false
  let error: { code: number } | null = null
  let seeking = false
  const fire = (type: string) => element.dispatchEvent(new Event(type))
  const define = (name: string, descriptor: PropertyDescriptor) =>
    Object.defineProperty(element, name, { configurable: true, ...descriptor })

  define('duration', { get: () => (readyState >= 1 ? options.duration : Number.NaN) })
  define('readyState', { get: () => readyState })
  define('seeking', { get: () => seeking })
  define('paused', { get: () => paused })
  define('error', { get: () => error })
  define('videoWidth', { get: () => (readyState >= 1 ? options.videoWidth ?? 320 : 0) })
  define('videoHeight', { get: () => (readyState >= 1 ? options.videoHeight ?? 180 : 0) })
  define('currentTime', {
    get: () => time,
    set: (value: number) => {
      time = Math.max(0, Math.min(value, options.duration))
      fire('seeking')
      if (options.deferSeeks) seeking = true
      else fire('seeked')
    },
  })
  define('playbackRate', { get: () => rate, set: (v: number) => { rate = v; fire('ratechange') } })
  define('volume', { get: () => volume, set: (v: number) => { volume = v; fire('volumechange') } })
  define('muted', { get: () => muted, set: (v: boolean) => { muted = v; fire('volumechange') } })
  define('play', {
    value: async () => {
      if (paused) {
        paused = false
        fire('play')
        fire('playing')
      }
    },
  })
  define('pause', {
    value: () => {
      if (!paused) {
        paused = true
        fire('pause')
      }
    },
  })

  return {
    element,
    loaded() {
      readyState = 1
      fire('loadedmetadata')
    },
    advance(seconds: number) {
      time = Math.min(seconds, options.duration)
      fire('timeupdate')
    },
    fail(code: number) {
      error = { code }
      fire('error')
    },
    settleSeeks() {
      if (!seeking) return
      seeking = false
      fire('seeked')
    },
  }
}
