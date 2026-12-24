// @vitest-environment jsdom
// Video Support — the caption strip (REQ-008, REQ-010 sizes and contrast,
// Build Spec C-4). The element's clock comes from mediaElementStub.
// Test Plan: video-support §4.4.1, video-support §4.4.3
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CaptionStrip, captionStripHeight, type CaptionStripProps } from './CaptionStrip'
import { stubMediaElement, type MediaStub } from '../media/mediaElementStub'
import type { Cue } from '../../shared/media/transcript'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const cues: Cue[] = [
  { index: 0, start: 1, end: 2, speaker: 'Sam Rivera', text: 'So when I click export' },
  { index: 1, start: 3, text: 'No speaker and no end' },
  { index: 2, start: 5, end: 5.5, speaker: 'Dana', text: 'Last one' },
]

let host: HTMLDivElement
let root: Root
let media: MediaStub
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  const video = document.createElement('video')
  media = stubMediaElement(video, { duration: 6 })
  media.loaded()
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

function mount(props: Partial<CaptionStripProps> = {}) {
  act(() => {
    root.render(<CaptionStrip element={media.element} cues={cues} size="medium" highContrast={false} onOpenMenu={() => {}} {...props} />)
  })
  return host.querySelector('[data-caption-strip]') as HTMLElement
}
const seek = (seconds: number) => act(() => { media.element.currentTime = seconds })
const shown = () => host.querySelector('[data-caption-text]')!.textContent

describe('caption strip (REQ-008)', () => {
  it('T-I-014 shows the cue holding the current time, speaker first in --text-secondary at 500, then the text', () => {
    const strip = mount()
    seek(1.5)
    expect(shown()).toBe('Sam Rivera: So when I click export')
    const speaker = host.querySelector('[data-caption-speaker]') as HTMLElement
    expect(speaker.style.color).toBe('var(--text-secondary)')
    expect(speaker.style.fontWeight).toBe('500')
    expect(strip.style.background).toBe('var(--surface-0)')
    expect(strip.style.color).toBe('var(--text-primary)')
  })

  it('T-I-014 between cues the strip is empty at the same height; the height is two lines plus padding', () => {
    const strip = mount()
    seek(1.5)
    const height = strip.style.height
    seek(2.5)
    expect(shown()).toBe('')
    expect(strip.style.height).toBe(height)
    expect(height).toBe('63.5px')
    expect(captionStripHeight('small')).toBeCloseTo(57.7)
    expect(captionStripHeight('large')).toBeCloseTo(75.1)
    expect(captionStripHeight('extraLarge')).toBeCloseTo(89.6)
  })

  it('T-I-015 a cue without an end lasts until the next start; before the first cue the strip is empty', () => {
    mount()
    seek(0.5)
    expect(shown()).toBe('')
    seek(4.9)
    expect(shown()).toBe('No speaker and no end')
    expect(host.querySelector('[data-caption-speaker]')).toBeNull()
    seek(5.6)
    expect(shown()).toBe('')
  })

  it('T-I-014 follows playback within 250 ms while playing, not only on timeupdate', async () => {
    vi.useFakeTimers()
    mount()
    await act(async () => { await media.element.play() })
    // Move the clock without a timeupdate, as a decoder between events would.
    Object.defineProperty(media.element, 'currentTime', { configurable: true, get: () => 1.2, set: () => {} })
    act(() => { vi.advanceTimersByTime(150) })
    expect(shown()).toBe('Sam Rivera: So when I click export')
  })

  it('T-I-014 sizes and high contrast set the font, height and colours; contrast is the same in every theme', () => {
    const strip = mount({ size: 'extraLarge', highContrast: true })
    seek(1.5)
    expect(strip.style.fontSize).toBe('24px')
    expect(parseFloat(strip.style.height)).toBeCloseTo(89.6)
    expect(strip.style.background).toBe('rgb(0, 0, 0)')
    expect(strip.style.color).toBe('rgb(255, 255, 255)')
    expect((host.querySelector('[data-caption-speaker]') as HTMLElement).style.color).toBe('rgb(255, 216, 77)')
  })

  it('normal captions use the active theme\'s surface, text and speaker colors', () => {
    const strip = mount()
    seek(1.5)
    expect(strip.style.background).toBe('var(--surface-0)')
    expect(strip.style.color).toBe('var(--text-primary)')
    expect((host.querySelector('[data-caption-speaker]') as HTMLElement).style.color).toBe('var(--text-secondary)')
  })
})

describe('copying caption text', () => {
  it('copies only the selected plain text and releases the selection when the cue changes', () => {
    const strip = mount()
    seek(1.5)
    const text = strip.querySelector('[data-caption-text]')!
    const words = text.lastChild!
    const selection = window.getSelection()!
    const setData = vi.fn()
    const copy = () => {
      setData.mockClear()
      const event = new Event('copy', { bubbles: true, cancelable: true })
      Object.defineProperty(event, 'clipboardData', { value: { setData } })
      strip.dispatchEvent(event)
      return event.defaultPrevented
    }

    selection.setBaseAndExtent(words, 8, words, 15)
    expect(copy()).toBe(true)
    expect(setData.mock.calls).toStrictEqual([['text/plain', 'I click']])

    selection.selectAllChildren(text)
    expect(copy()).toBe(true)
    expect(setData.mock.calls).toStrictEqual([['text/plain', 'Sam Rivera: So when I click export']])

    seek(3.5)
    expect(selection.toString()).toBe('')
    expect(copy()).toBe(false)
    expect(setData).not.toHaveBeenCalled()
  })
})

describe('strip menu triggers (REQ-010 AC2)', () => {
  it('T-I-017 right-click opens the menu at the pointer; the ContextMenu key and Shift+F10 open it from the keyboard', () => {
    const onOpenMenu = vi.fn()
    const strip = mount({ onOpenMenu })
    expect(strip.tabIndex).toBe(0)
    act(() => { strip.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 300 })) })
    expect(onOpenMenu).toHaveBeenLastCalledWith(120, 300)
    act(() => { strip.dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true })) })
    act(() => { strip.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true })) })
    expect(onOpenMenu).toHaveBeenCalledTimes(3)
    expect(onOpenMenu).toHaveBeenLastCalledWith(40, 10)
    act(() => { strip.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', bubbles: true })) })
    expect(onOpenMenu).toHaveBeenCalledTimes(3)
  })
})
