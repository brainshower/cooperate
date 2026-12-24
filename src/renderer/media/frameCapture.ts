// Video Support — capturing frames (Requirements REQ-022, REQ-023).
//
// Agent frames come from a hidden, off-DOM <video> on the same cate-media: URL,
// never the visible player, so the user's playback is untouched (INV-05) and
// no strip or control is ever in a frame (INV-04). Calls for the same file
// queue and share one hidden element, released 30 s after the last capture.
// The capture button draws the visible player's own current frame instead.
import { mediaUrl } from '../../shared/media/mediaTypes'
import { PROJECT_DIR } from '../../shared/brandFolders'

export const MAX_FRAMES = 10
const METADATA_TIMEOUT_MS = 15_000
const SEEK_TIMEOUT_MS = 10_000
/** After `seeked`, wait for the frame to be presented, at most this long. */
const FRAME_WAIT_MS = 1_000
export const HIDDEN_RELEASE_MS = 30_000

export interface CapturedFrame {
  requested: number
  /** The frame's real time, which may differ slightly from the request. */
  time: number
  width: number
  height: number
  png: Uint8Array
}

export type FrameOutcome = CapturedFrame | { requested: number; error: string }

// --- Naming (REQ-023) -----------------------------------------------------------

const baseName = (path: string) => path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
const stem = (name: string) => (name.lastIndexOf('.') > 0 ? name.slice(0, name.lastIndexOf('.')) : name)
const dirOf = (path: string) => path.slice(0, Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')))

/** `h-mm-ss` from a time, always with the hour (`0-14-32`). */
export function frameTimeStamp(seconds: number): string {
  const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0))
  return `${Math.floor(total / 3600)}-${String(Math.floor(total / 60) % 60).padStart(2, '0')}-${String(total % 60).padStart(2, '0')}`
}

/** The default name: `<media base name> <h-mm-ss>.png`. */
export function defaultFrameName(mediaPath: string, seconds: number): string {
  return `${stem(baseName(mediaPath))} ${frameTimeStamp(seconds)}.png`
}

export interface FrameTarget {
  dir: string
  /** The file name for a frame at `time` (its real time). */
  name(time: number): string
}

/**
 * Where frames go (REQ-023 AC2). `savePath` is already resolved inside the
 * workspace (absolute); `isDirectory` says whether it names an existing folder.
 */
export function frameTarget(options: {
  mediaPath: string
  root: string
  savePath?: string
  savePathIsDirectory?: boolean
  chatId?: string
  count: number
}): FrameTarget {
  const { mediaPath, root, savePath, savePathIsDirectory, chatId, count } = options
  const byDefault = (time: number) => defaultFrameName(mediaPath, time)
  if (!savePath) return { dir: `${root}/${PROJECT_DIR}/frames/${chatId || 'cli'}`, name: byDefault }
  const trimmed = savePath.replace(/[\\/]+$/, '')
  if (savePathIsDirectory || /[\\/]$/.test(savePath) || !/\.png$/i.test(savePath)) return { dir: trimmed, name: byDefault }
  const fileName = baseName(trimmed)
  if (count === 1) return { dir: dirOf(trimmed), name: () => fileName }
  return { dir: dirOf(trimmed), name: time => `${stem(fileName)} ${frameTimeStamp(time)}.png` }
}

// --- Drawing --------------------------------------------------------------------

/** The element's current frame as a PNG at native size, from the decoded picture only. */
export async function drawFrame(video: HTMLVideoElement): Promise<{ png: Uint8Array; width: number; height: number }> {
  const width = video.videoWidth
  const height = video.videoHeight
  if (!width || !height) throw new Error('no-picture')
  const canvas = video.ownerDocument.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('no-canvas')
  context.drawImage(video, 0, 0, width, height)
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('encode-failed')
  return { png: new Uint8Array(await blob.arrayBuffer()), width, height }
}

function once(element: HTMLMediaElement, event: string, timeoutMs: number, failOn: string[] = ['error']): Promise<void> {
  return new Promise((resolve, reject) => {
    const done = (fn: () => void) => {
      clearTimeout(timer)
      element.removeEventListener(event, onEvent)
      for (const name of failOn) element.removeEventListener(name, onFail)
      fn()
    }
    const onEvent = () => done(resolve)
    const onFail = () => done(() => reject(new Error('media-load-failed')))
    const timer = setTimeout(() => done(() => reject(new Error(`${event}-timeout`))), timeoutMs)
    element.addEventListener(event, onEvent)
    for (const name of failOn) element.addEventListener(name, onFail)
  })
}

/** Resolve on the next presented frame, or after `FRAME_WAIT_MS`. */
function nextFrame(video: HTMLVideoElement): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, FRAME_WAIT_MS)
    const rvfc = (video as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number }).requestVideoFrameCallback
    if (typeof rvfc === 'function') rvfc.call(video, () => { clearTimeout(timer); resolve() })
  })
}

// --- The hidden element and its queue ---------------------------------------------

interface Hidden {
  video: HTMLVideoElement
  ready: Promise<void>
  queue: Promise<unknown>
  release: ReturnType<typeof setTimeout> | null
}

const hidden = new Map<string, Hidden>()

/** For tests: the hidden element a file is using, if any. */
export function hiddenElementFor(workspaceId: string, mediaPath: string): HTMLVideoElement | null {
  return hidden.get(`${workspaceId}\0${mediaPath}`)?.video ?? null
}

/** Makes the hidden element; tests replace it with a stubbed one. */
export type CreateHiddenVideo = (src: string) => HTMLVideoElement

const defaultCreate: CreateHiddenVideo = (src) => {
  const video = document.createElement('video')
  video.crossOrigin = 'anonymous'
  video.muted = true
  video.preload = 'auto'
  video.src = src
  return video
}

function hiddenFor(workspaceId: string, mediaPath: string, create: CreateHiddenVideo): Hidden {
  const key = `${workspaceId}\0${mediaPath}`
  const existing = hidden.get(key)
  if (existing) {
    if (existing.release) clearTimeout(existing.release)
    existing.release = null
    return existing
  }
  const video = create(mediaUrl(workspaceId, mediaPath))
  const ready = video.readyState >= 1 ? Promise.resolve() : once(video, 'loadedmetadata', METADATA_TIMEOUT_MS)
  const entry: Hidden = { video, ready, queue: Promise.resolve(), release: null }
  hidden.set(key, entry)
  return entry
}

function scheduleRelease(workspaceId: string, mediaPath: string): void {
  const key = `${workspaceId}\0${mediaPath}`
  const entry = hidden.get(key)
  if (!entry) return
  if (entry.release) clearTimeout(entry.release)
  entry.release = setTimeout(() => {
    hidden.delete(key)
    entry.video.removeAttribute('src')
    entry.video.load()
  }, HIDDEN_RELEASE_MS)
}

/**
 * Capture the frames at `times` (seconds, already validated) from a hidden
 * element. Throws `no-picture` when the file has no decodable picture; a
 * single frame that fails is reported in its own outcome.
 */
export function captureFrames(workspaceId: string, mediaPath: string, times: number[], create: CreateHiddenVideo = defaultCreate): Promise<FrameOutcome[]> {
  const entry = hiddenFor(workspaceId, mediaPath, create)
  const run = entry.queue.then(async () => {
    try {
      await entry.ready
    } catch {
      throw new Error('no-picture')
    }
    const video = entry.video
    if (!video.videoWidth || !video.videoHeight) throw new Error('no-picture')
    const duration = Number.isFinite(video.duration) ? video.duration : Number.POSITIVE_INFINITY
    const outcomes: FrameOutcome[] = []
    for (const requested of times) {
      try {
        // The last frame sits just before the end; seeking to the end shows nothing new.
        const target = Math.max(0, Math.min(requested, duration - 0.001))
        const seeked = once(video, 'seeked', SEEK_TIMEOUT_MS)
        video.currentTime = target
        await seeked
        await nextFrame(video)
        const frame = await drawFrame(video)
        outcomes.push({ requested, time: video.currentTime, ...frame })
      } catch (error) {
        outcomes.push({ requested, error: error instanceof Error ? error.message : String(error) })
      }
    }
    return outcomes
  })
  entry.queue = run.catch(() => undefined)
  return run.finally(() => scheduleRelease(workspaceId, mediaPath))
}
