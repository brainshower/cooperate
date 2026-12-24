// Video Support — MediaViewer (REQ-004 element and no autoplay, REQ-005
// can't-play states, REQ-006 position writes and restore). jsdom has no media
// pipeline, so the element is driven through mediaElementStub.
// Test Plan: video-support §4.2.2–§4.2.4
import { t } from '../../shared/i18n'
import { fileManagerLabel } from '../lib/fileManagerLabel'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MediaViewer, MEDIA_TIME_WRITE_MS, type MediaViewerProps } from './MediaViewer'
import { stubMediaElement, type MediaStub } from '../media/mediaElementStub'
import { getMediaPlayback } from '../media/mediaPlayback'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

function mount(props: Partial<MediaViewerProps> = {}): void {
  act(() => {
    root.render(<MediaViewer panelId="p-1" workspaceId="ws-1" filePath="/workspace/rec/colors.mp4" kind="video" {...props} />)
  })
}

function stub(options: { duration?: number; videoWidth?: number } = {}): MediaStub {
  const element = host.querySelector('video, audio') as HTMLMediaElement
  return stubMediaElement(element, { duration: options.duration ?? 6, videoWidth: options.videoWidth })
}

async function flush(): Promise<void> {
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
}

describe('MediaViewer element (REQ-004)', () => {
  it('T-I-003 the video element streams from cooperate-media: with native controls and CORS', () => {
    mount()
    const video = host.querySelector('video')!
    expect(video.hasAttribute('controls')).toBe(true)
    expect(video.getAttribute('controlslist')).toBe('nodownload')
    expect(video.getAttribute('preload')).toBe('metadata')
    expect(video.getAttribute('crossorigin')).toBe('anonymous')
    expect(video.getAttribute('src')).toBe(`cooperate-media://media/ws-1?p=${encodeURIComponent('/workspace/rec/colors.mp4')}`)
    const stage = host.querySelector('[data-media-stage]')!
    expect(stage.classList.contains('media-preview-backdrop')).toBe(true)
    expect(video.className).toContain('object-contain')
    expect(stage.children).toHaveLength(1)
  })

  it('T-I-003 a remote file uses its runtime locator in the URL', () => {
    mount({ filePath: 'cooperate-runtime://srv-1/home/me/call.mp4' })
    expect(host.querySelector('video')!.getAttribute('src')).toBe(`cooperate-media://media/ws-1?p=${encodeURIComponent('cooperate-runtime://srv-1/home/me/call.mp4')}`)
  })

  it('T-I-004 audio renders <audio controls> with no picture area and no strip', () => {
    mount({ kind: 'audio', filePath: '/workspace/rec/tone.m4a' })
    const audio = host.querySelector('audio')!
    expect(audio.hasAttribute('controls')).toBe(true)
    expect(audio.getAttribute('controlslist')).toBe('nodownload')
    expect(audio.getAttribute('preload')).toBe('metadata')
    expect(host.querySelector('video')).toBeNull()
    expect(host.querySelector('[data-media-stage]')).toBeNull()
    expect(host.querySelector('[data-caption-strip]')).toBeNull()
  })

  it('T-I-005 neither a fresh mount nor a restore calls play()', () => {
    mount()
    const media = stub()
    const play = vi.spyOn(media.element, 'play')
    act(() => media.loaded())
    expect(play).not.toHaveBeenCalled()
    act(() => root.unmount())
    root = createRoot(host)
    mount({ initialTime: 3 })
    const restored = stub()
    const playAgain = vi.spyOn(restored.element, 'play')
    act(() => restored.loaded())
    expect(restored.element.currentTime).toBe(3)
    expect(restored.element.paused).toBe(true)
    expect(playAgain).not.toHaveBeenCalled()
  })

  it('T-I-005 registers a playback controller for the panel and removes it on unmount', () => {
    mount()
    expect(getMediaPlayback('p-1')?.kind).toBe('video')
    act(() => root.unmount())
    root = createRoot(host)
    expect(getMediaPlayback('p-1')).toBeNull()
  })
})

describe('MediaViewer can\'t-play states (REQ-005)', () => {
  it('T-I-006 an unsupported format shows the can\'t-play message with file-manager reveal when given', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true })))
    const onRevealInFileManager = vi.fn()
    const onStatusChange = vi.fn()
    mount({ onRevealInFileManager, onStatusChange })
    act(() => stub().fail(4))
    await flush()
    expect(host.textContent).toContain("This video's format can't be played in")
    expect(host.querySelector('video')).toBeNull()
    const finder = [...host.querySelectorAll('button')].find(b => b.textContent === fileManagerLabel(t))!
    act(() => finder.click())
    expect(onRevealInFileManager).toHaveBeenCalled()
    expect(onStatusChange).toHaveBeenLastCalledWith('cantPlay')
    // Build Spec C-7: a wrapped message stays centred, inset 16px, 40ch wide at most.
    const message = [...host.querySelectorAll('span')].find(s => s.textContent?.includes("can't be played"))!
    expect(message.className).toContain('max-w-[40ch]')
    // DGAP-006: theme colours, so the message and link read on light themes.
    expect(message.className).toContain('text-status-failed')
    expect(finder.className).toStrictEqual(expect.stringContaining('text-secondary'))
    expect(finder.className).toStrictEqual(expect.stringContaining('hover:text-primary'))
    expect(host.innerHTML).not.toMatch(/red-400|neutral-400|hover:text-white/)
    expect(message.parentElement!.className).toStrictEqual(expect.stringContaining('text-center'))
    expect(message.parentElement!.className).toStrictEqual(expect.stringContaining('p-4'))
  })

  it('T-I-006 a decode error shows the message; without a Finder handler (remote) there is no link', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true })))
    mount({ kind: 'audio', filePath: 'cooperate-runtime://srv-1/a/memo.flac' })
    act(() => stub().fail(3))
    await flush()
    expect(host.textContent).toContain("This audio file's format can't be played in")
    expect([...host.querySelectorAll('button')].some(b => b.textContent === fileManagerLabel(t))).toBe(false)
  })

  it('T-I-007 a video with no picture after loadedmetadata shows the can\'t-play message', () => {
    const onStatusChange = vi.fn()
    mount({ onStatusChange })
    act(() => stub({ videoWidth: 0 }).loaded())
    expect(host.textContent).toContain("This video's format can't be played in")
    expect(onStatusChange).toHaveBeenLastCalledWith('cantPlay')
    expect(onStatusChange).not.toHaveBeenCalledWith('ready')
  })

  it('T-I-008 a network error shows load-failed with Try again, and Try again reloads the source', () => {
    const onStatusChange = vi.fn()
    mount({ onStatusChange })
    act(() => stub().fail(2))
    expect(host.textContent).toContain('Failed to load file')
    expect(onStatusChange).toHaveBeenLastCalledWith('loadFailed')
    const retry = [...host.querySelectorAll('button')].find(b => b.textContent === 'Try Again')!
    // DGAP-006: theme colours on the load-failed state too.
    expect(host.innerHTML).toContain('text-status-failed')
    expect(retry.className).toStrictEqual(expect.stringContaining('text-secondary'))
    expect(host.innerHTML).not.toMatch(/red-400|neutral-400|hover:text-white/)
    act(() => retry.click())
    const video = host.querySelector('video')!
    expect(video.getAttribute('src')).toContain('cooperate-media://media/ws-1')
    act(() => stubMediaElement(video, { duration: 6 }).loaded())
    expect(onStatusChange).toHaveBeenLastCalledWith('ready')
  })

  it('T-I-008 a format error whose source is unreachable (404/503) is a load failure, not can\'t-play', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404 })))
    mount()
    act(() => stub().fail(4))
    await flush()
    expect(host.textContent).toContain('Failed to load file')
    expect(host.textContent).not.toContain("can't be played")
  })
})

describe('MediaViewer position (REQ-006)', () => {
  it('T-I-009 timeupdate writes at most every 2 s; pause, seek and unmount write at once', () => {
    let now = 10_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const onTimeChange = vi.fn()
    mount({ onTimeChange })
    const media = stub()
    act(() => media.loaded())
    act(() => media.advance(0.5))
    expect(onTimeChange).toHaveBeenCalledTimes(1)
    now += MEDIA_TIME_WRITE_MS - 1
    act(() => media.advance(1.0))
    expect(onTimeChange).toHaveBeenCalledTimes(1)
    now += 1
    act(() => media.advance(1.5))
    expect(onTimeChange).toHaveBeenCalledTimes(2)
    expect(onTimeChange).toHaveBeenLastCalledWith(1.5)

    void media.element.play()
    act(() => media.element.pause())
    expect(onTimeChange).toHaveBeenCalledTimes(3)
    act(() => { media.element.currentTime = 4 })
    expect(onTimeChange).toHaveBeenLastCalledWith(4)
    const before = onTimeChange.mock.calls.length
    act(() => root.unmount())
    root = createRoot(host)
    expect(onTimeChange.mock.calls.length).toBe(before + 1)
  })

  it('T-I-010 mediaTime 3 restores to 3 s, paused', () => {
    mount({ initialTime: 3 })
    const media = stub()
    act(() => media.loaded())
    expect(media.element.currentTime).toBe(3)
    expect(media.element.paused).toBe(true)
  })

  it.each([[60, 'beyond the duration'], [-2, 'negative'], [Number.NaN, 'not a number'], ['12' as unknown as number, 'a string']])(
    'T-I-010 a saved time of %s (%s) starts at 0',
    (saved) => {
      mount({ initialTime: saved })
      const media = stub()
      act(() => media.loaded())
      expect(media.element.currentTime).toBe(0)
    },
  )
})

// Video Support Test Plan §4.4.4 (REQ-011, Build Spec C-9).
describe('fullscreen keeps the strip (REQ-011)', () => {
  const cues = [{ index: 0, start: 0, end: 6, speaker: 'Sam', text: 'hello' }]
  let fullscreenElement: Element | null = null
  const fullscreen = new Set<Element>()
  let requests: Element[]
  beforeEach(() => {
    fullscreenElement = null
    fullscreen.clear()
    requests = []
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => fullscreenElement })
    HTMLElement.prototype.requestFullscreen = vi.fn(function (this: HTMLElement) { requests.push(this); return Promise.resolve() })
    // jsdom has no :fullscreen; stand it in for the stack, as Chromium's removal steps would.
    const matches = Element.prototype.matches
    vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector: string) {
      return selector === ':fullscreen' ? fullscreen.has(this) : matches.call(this, selector)
    })
  })
  afterEach(() => {
    delete (document as unknown as { fullscreenElement?: unknown }).fullscreenElement
    delete (HTMLElement.prototype as unknown as { requestFullscreen?: unknown }).requestFullscreen
    vi.restoreAllMocks()
  })
  const enterFullscreen = (element: Element | null) => act(() => {
    if (element) fullscreen.add(element)
    else fullscreen.clear()
    fullscreenElement = element
    document.dispatchEvent(new Event('fullscreenchange'))
  })

  it('T-I-018 with captions on, the video going fullscreen moves to the player container, with the strip using the theme surface', () => {
    mount({ captions: { cues, size: 'medium', highContrast: false, onOpenMenu: () => {} } })
    act(() => stub().loaded())
    const video = host.querySelector('video')!
    const container = host.querySelector('[data-media-player]') as HTMLElement
    enterFullscreen(video)
    expect(requests).toStrictEqual([container])
    // The video is taken out of the fullscreen stack by re-inserting it in place, without pausing.
    act(() => { void video.play() })
    const reinsert = vi.spyOn(video.parentNode!, 'insertBefore')
    enterFullscreen(container)
    expect(reinsert).toHaveBeenCalledWith(video, null)
    expect(host.querySelector('video')).toBe(video)
    expect(video.paused).toBe(false)
    const strip = host.querySelector('[data-caption-strip]') as HTMLElement
    expect(strip.style.background).toBe('var(--surface-0)')
    expect(container.lastElementChild).toBe(strip)
    // Leaving fullscreen keeps the strip and its palette.
    enterFullscreen(null)
    expect((host.querySelector('[data-caption-strip]') as HTMLElement).style.background).toBe('var(--surface-0)')
  })

  it('T-I-018 with captions off the video itself stays fullscreen', () => {
    mount({ captions: null })
    act(() => stub().loaded())
    enterFullscreen(host.querySelector('video')!)
    expect(requests).toStrictEqual([])
    expect(host.querySelector('[data-caption-strip]')).toBeNull()
  })
})
