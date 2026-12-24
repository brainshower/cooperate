// @vitest-environment jsdom
// Video Support — the frame capture engine (REQ-022) and frame naming
// (REQ-023). The hidden element is a stubbed <video>; jsdom has no canvas, so
// drawing records what it was asked to draw and encodes a tiny fake PNG.
// Test Plan: video-support §4.6.1, video-support §4.6.2
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { captureFrames, defaultFrameName, frameTarget, frameTimeStamp, HIDDEN_RELEASE_MS, hiddenElementFor } from './frameCapture'
import { stubMediaElement } from './mediaElementStub'
import { BRAND } from '../../shared/brand'
const TEST_PROJECT_DIR = BRAND.pinned.projectDirName

const drawn: Array<{ width: number; height: number; time: number }> = []
let created: HTMLVideoElement[] = []

beforeEach(() => {
  drawn.length = 0
  created = []
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return { drawImage: (video: HTMLVideoElement, _x: number, _y: number, w: number, h: number) => drawn.push({ width: w, height: h, time: video.currentTime }) } as unknown as CanvasRenderingContext2D
  })
  HTMLCanvasElement.prototype.toBlob = function (callback: BlobCallback) { callback(new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' })) }
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** A hidden element that loads at once, with a picture of the given size. */
function factory(options: { duration?: number; videoWidth?: number; fail?: boolean } = {}) {
  return (src: string) => {
    const video = document.createElement('video')
    video.setAttribute('src', src)
    const media = stubMediaElement(video, { duration: options.duration ?? 6, videoWidth: options.videoWidth ?? 320, videoHeight: 180 })
    // The frame is presented right after the seek.
    Object.assign(video, { requestVideoFrameCallback: (callback: () => void) => { queueMicrotask(callback); return 1 } })
    created.push(video)
    queueMicrotask(() => (options.fail ? media.fail(4) : media.loaded()))
    return video
  }
}

let seq = 0
const file = () => `/ws/rec/clip-${++seq}.mp4`

describe('capture engine (REQ-022)', () => {
  it('T-I-023 seeks to each time, draws at native size and returns the real time', async () => {
    const path = file()
    const outcomes = await captureFrames('ws', path, [0.5, 2.5, 4.5], factory())
    expect(outcomes).toStrictEqual([0.5, 2.5, 4.5].map(t => ({ requested: t, time: t, width: 320, height: 180, png: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) })))
    expect(drawn).toStrictEqual([0.5, 2.5, 4.5].map(time => ({ width: 320, height: 180, time })))
    // One hidden element, off the document, on the same cooperate-media: URL.
    expect(created).toHaveLength(1)
    expect(created[0].isConnected).toBe(false)
    expect(created[0].getAttribute('src')).toBe(`cooperate-media://media/ws?p=${encodeURIComponent(path)}`)
  })

  it('T-I-023 a time past the end draws the last frame; the visible player is never used', async () => {
    const visible = document.createElement('video')
    stubMediaElement(visible, { duration: 6 }).loaded()
    const outcomes = await captureFrames('ws', file(), [99], factory())
    expect(outcomes[0]).toStrictEqual(expect.objectContaining({ requested: 99 }))
    expect((outcomes[0] as { time: number }).time).toBeCloseTo(6, 2)
    expect(visible.currentTime).toBe(0)
  })

  it('T-I-023 a file with no picture, or one that fails to load, gives no-picture', async () => {
    await expect(captureFrames('ws', file(), [1], factory({ videoWidth: 0 }))).rejects.toThrow('no-picture')
    await expect(captureFrames('ws', file(), [1], factory({ fail: true }))).rejects.toThrow('no-picture')
  })

  it('T-I-023 calls for one file queue on one hidden element, released 30 s after the last capture', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const path = file()
    const make = factory()
    const order: string[] = []
    const first = captureFrames('ws', path, [1, 2], make).then(r => { order.push('first'); return r })
    const second = captureFrames('ws', path, [3], make).then(r => { order.push('second'); return r })
    await Promise.all([first, second])
    expect(order).toStrictEqual(['first', 'second'])
    expect(drawn.map(d => d.time)).toStrictEqual([1, 2, 3])
    expect(created).toHaveLength(1)
    expect(hiddenElementFor('ws', path)).toBe(created[0])
    vi.advanceTimersByTime(HIDDEN_RELEASE_MS - 1)
    expect(hiddenElementFor('ws', path)).toBe(created[0])
    vi.advanceTimersByTime(1)
    expect(hiddenElementFor('ws', path)).toBeNull()
  })
})

describe('naming (REQ-023)', () => {
  it('T-U-049 the default name is `<base> h-mm-ss.png`, from the real time', () => {
    expect(frameTimeStamp(872.4)).toBe('0-14-32')
    expect(frameTimeStamp(3725)).toBe('1-02-05')
    expect(defaultFrameName('/ws/recordings/Client review call.mp4', 872.4)).toBe('Client review call 0-14-32.png')
    expect(defaultFrameName('/ws/rec/colors.mp4', 2.5)).toBe('colors 0-00-02.png')
  })

  it('T-U-049 with no savePath frames go to .cooperate/frames/<chatId>, or .cooperate/frames/cli', () => {
    const chat = frameTarget({ mediaPath: '/ws/rec/colors.mp4', root: '/ws', chatId: 'chat-7', count: 2 })
    expect(chat.dir).toBe(`/ws/${TEST_PROJECT_DIR}/frames/chat-7`)
    expect(chat.name(2.5)).toBe('colors 0-00-02.png')
    expect(frameTarget({ mediaPath: '/ws/rec/colors.mp4', root: '/ws', count: 1 }).dir).toBe(`/ws/${TEST_PROJECT_DIR}/frames/cli`)
  })

  it('T-U-049 a savePath folder keeps the default names; a .png file names one frame or prefixes several', () => {
    const folder = frameTarget({ mediaPath: '/ws/rec/colors.mp4', root: '/ws', savePath: '/ws/shots/', count: 2 })
    expect([folder.dir, folder.name(4.5)]).toStrictEqual(['/ws/shots', 'colors 0-00-04.png'])
    const existing = frameTarget({ mediaPath: '/ws/rec/colors.mp4', root: '/ws', savePath: '/ws/shots', savePathIsDirectory: true, count: 1 })
    expect([existing.dir, existing.name(1)]).toStrictEqual(['/ws/shots', 'colors 0-00-01.png'])
    const one = frameTarget({ mediaPath: '/ws/rec/colors.mp4', root: '/ws', savePath: '/ws/shots/export bug.png', count: 1 })
    expect([one.dir, one.name(1)]).toStrictEqual(['/ws/shots', 'export bug.png'])
    const several = frameTarget({ mediaPath: '/ws/rec/colors.mp4', root: '/ws', savePath: '/ws/shots/export bug.png', count: 3 })
    expect([several.dir, several.name(65)]).toStrictEqual(['/ws/shots', 'export bug 0-01-05.png'])
  })
})
