import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { ChatThread } from './ChatThread'
import type { CodingMessage } from './codingStore'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
vi.mock(import('../../renderer/lib/perf/perfClient'), async importOriginal => ({ ...await importOriginal<typeof import('../../renderer/lib/perf/perfClient')>(), useRenderCount: () => {} }))
// Message rendering is independent of the scroll policy; jsdom has no layout.
vi.mock('./ChatMessageRow', async () => ({ MessageRow: () => <div>Message</div>, ThreadPanelContext: (await import('react')).createContext(undefined) }))
vi.mock(import('./ChatMarkdown'), () => ({ LoadingIndicator: () => <div>Loading</div> }))
Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, writable: true, value: () => {} })

let host: HTMLDivElement
let root: Root
let height: number
let viewport: number
let key: string
let serial = 0
let resize: ResizeObserverCallback
let intersect: IntersectionObserverCallback
const messages: CodingMessage[] = [{ type: 'user', id: 'one', text: 'A long conversation' }]

function scroller() { return host.querySelector<HTMLDivElement>('.overflow-y-auto')! }
function render(active = true, content = messages, scrollKey = key) {
  // The activation prop is introduced by this regression fix.
  const props = { messages: content, running: false, scrollKey, isActive: active }
  act(() => root.render(<ChatThread {...props} />))
}
function scroll(top: number, user = false) {
  act(() => {
    if (user) scroller().dispatchEvent(new WheelEvent('wheel', { deltaY: top - scroller().scrollTop, bubbles: true }))
    scroller().scrollTop = top
    scroller().dispatchEvent(new Event('scroll', { bubbles: true }))
  })
}
function resized() { act(() => resize([], {} as ResizeObserver)) }
function visible(value: boolean) {
  act(() => intersect([{ isIntersecting: value } as IntersectionObserverEntry], {} as IntersectionObserver))
}

beforeEach(() => {
  height = 1800
  viewport = 600
  key = `scroll-test-${++serial}`
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(() => height)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => viewport)
  vi.spyOn(HTMLElement.prototype, 'scrollTo').mockImplementation(function (this: HTMLElement, options) {
    const value = options as number | ScrollToOptions
    const top = typeof value === 'object' ? value.top ?? 0 : value
    this.scrollTop = Math.max(0, Math.min(top, height - viewport))
  })
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: ResizeObserverCallback) { resize = callback }
    observe() {}
    disconnect() {}
  })
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: IntersectionObserverCallback) { intersect = callback }
    observe() {}
    disconnect() {}
  })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

test('opens new conversations at the latest message', () => {
  render()
  expect(scroller().scrollTop).toBe(1200)
})

test('restores the bottom on reactivation after an inactive browser scroll reset', () => {
  render()
  render(false)
  scroll(0)
  render(true)
  expect(scroller().scrollTop).toBe(1200)
})

test('preserves deliberate reading across focus switches and ignores inactive resets', () => {
  render()
  scroll(300, true)
  render(false)
  scroll(0)
  render(true)
  expect(scroller().scrollTop).toBe(300)
})

test('follows a large content update using the position before the update', () => {
  render()
  height = 2600
  render(true, [...messages, { type: 'user', id: 'two', text: 'More output' }])
  expect(scroller().scrollTop).toBe(2000)
})

test('follows delayed content growth and viewport changes', () => {
  render()
  height = 2400
  resized()
  expect(scroller().scrollTop).toBe(1800)
  viewport = 400
  resized()
  expect(scroller().scrollTop).toBe(2000)
})

test('preserves reading position when content grows', () => {
  render()
  scroll(300, true)
  height = 2600
  render(true, [...messages, { type: 'user', id: 'two', text: 'More output' }])
  expect(scroller().scrollTop).toBe(300)
})

test('ignores automatic scroll changes when deciding whether the user is reading', () => {
  render()
  scroll(0)
  height = 2600
  render(true, [...messages, { type: 'user', id: 'two', text: 'More output' }])
  expect(scroller().scrollTop).toBe(2000)
})

test('defers hidden restoration and does not save zero-height scroll events', () => {
  render()
  scroll(300, true)
  visible(false)
  viewport = 0
  scroll(0)
  viewport = 600
  visible(true)
  expect(scroller().scrollTop).toBe(300)
})

test('restores each conversation independently after switching and remounting', () => {
  render()
  scroll(300, true)
  render(true, messages, `${key}-other`)
  expect(scroller().scrollTop).toBe(1200)
  render()
  expect(scroller().scrollTop).toBe(300)
  act(() => root.unmount())
  root = createRoot(host)
  render()
  expect(scroller().scrollTop).toBe(300)
})

test('resumes following after the bottom button and after scrolling near the bottom', () => {
  render()
  scroll(300, true)
  act(() => host.querySelector<HTMLButtonElement>('[aria-label="Scroll to bottom"]')!.click())
  expect(scroller().scrollTop).toBe(1200)
  height = 2400
  render(true, [...messages, { type: 'user', id: 'two', text: 'More output' }])
  expect(scroller().scrollTop).toBe(1800)
  scroll(300, true)
  scroll(1750, true)
  height = 2600
  resized()
  expect(scroller().scrollTop).toBe(2000)
})

test('keeps a held scrollbar gesture active through intermediate scrollend events', () => {
  render()
  vi.spyOn(scroller(), 'clientWidth', 'get').mockReturnValue(600)
  vi.spyOn(scroller(), 'offsetWidth', 'get').mockReturnValue(600)
  vi.spyOn(scroller(), 'getBoundingClientRect').mockReturnValue({ left: 0, width: 600 } as DOMRect)
  act(() => {
    scroller().dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 595, button: 0 }))
    scroller().dispatchEvent(new Event('scrollend'))
  })
  scroll(300)
  act(() => document.dispatchEvent(new MouseEvent('pointerup', { bubbles: true })))
  render(false)
  render(true)
  expect(scroller().scrollTop).toBe(300)
})

function press(key: string, modifiers: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers })
  act(() => scroller().dispatchEvent(event))
  return event
}

test('pages immediately, remembers reading and resumes following at the bottom', () => {
  render()
  expect(press('PageUp').defaultPrevented).toBe(true)
  expect(scroller().scrollTop).toBe(660)
  render(false)
  scroll(0)
  render(true)
  expect(scroller().scrollTop).toBe(660)
  expect(press('PageDown').defaultPrevented).toBe(true)
  expect(scroller().scrollTop).toBe(1200)
  height = 2400
  resized()
  expect(scroller().scrollTop).toBe(1800)
})

test('clamps repeated paging at the conversation boundaries', () => {
  render()
  for (let index = 0; index < 5; index++) press('PageUp')
  expect(scroller().scrollTop).toBe(0)
  for (let index = 0; index < 5; index++) press('PageDown')
  expect(scroller().scrollTop).toBe(1200)
})

test('keeps a paged reading position through remounting and delayed layout', () => {
  render()
  press('PageUp')
  act(() => root.unmount())
  root = createRoot(host)
  viewport = 0
  render()
  scroll(0)
  viewport = 600
  height = 2400
  resized()
  expect(scroller().scrollTop).toBe(660)
  scroll(0)
  expect(scroller().scrollTop).toBe(660)
})

test('does not consume paging while hidden or without a viewport', () => {
  render()
  visible(false)
  expect(press('PageUp').defaultPrevented).toBe(false)
  visible(true)
  viewport = 0
  expect(press('PageUp').defaultPrevented).toBe(false)
})

test('leaves modified paging and inactive conversations alone', () => {
  render()
  for (const modifier of ['ctrlKey', 'metaKey', 'altKey', 'shiftKey']) {
    expect(press('PageUp', { [modifier]: true }).defaultPrevented).toBe(false)
    expect(scroller().scrollTop).toBe(1200)
  }
  render(false)
  expect(press('PageUp').defaultPrevented).toBe(false)
  expect(scroller().scrollTop).toBe(1200)
})

test('coalesces streaming bottom measurements and cancels stale work on a chat switch', () => {
  const frames = new Map<number, FrameRequestCallback>()
  let frameId = 0
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.set(++frameId, callback)
    return frameId
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  const stream = (id = key) => act(() => root.render(<ChatThread messages={[...messages]} running scrollKey={id} />))
  stream()
  const reads = vi.spyOn(scroller(), 'scrollHeight', 'get').mockImplementation(() => height)
  height = 2200
  stream(); resized(); stream(); resized()
  expect(reads).not.toHaveBeenCalled()
  expect(frames.size).toBe(1)
  act(() => { const pending = [...frames.values()]; frames.clear(); pending.forEach(callback => callback(16)) })
  expect(reads).toHaveBeenCalledExactlyOnceWith()
  expect(scroller().scrollTop).toBe(1600)
  height = 2500
  stream()
  stream(`${key}-switched`)
  expect(scroller().scrollTop).toBe(1900)
  expect(frames.size).toBe(0)
})

test('repairs a streaming follower immediately when visibility returns after activation', () => {
  const frames = new Map<number, FrameRequestCallback>()
  let frameId = 0
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++frameId, callback); return frameId })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  const stream = (isActive: boolean) => act(() => root.render(<ChatThread messages={messages} running scrollKey={key} isActive={isActive} />))
  stream(true)
  visible(false)
  stream(false)
  scroll(0)
  stream(true)
  visible(true)
  expect(scroller().scrollTop).toBe(1200)
  expect(frames.size).toBe(0)
})

test.each(['wheel', 'cate-chat-jump'])('cancels pending streaming bottom work before a %s scroll event arrives', (event) => {
  const frames = new Map<number, FrameRequestCallback>()
  let frameId = 0
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++frameId, callback); return frameId })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id))
  const stream = () => act(() => root.render(<ChatThread messages={[...messages]} running scrollKey={key} />))
  stream(); stream()
  expect(frames.size).toBe(1)
  act(() => {
    scroller().dispatchEvent(event === 'wheel' ? new WheelEvent('wheel', { deltaY: -900, bubbles: true }) : new Event('cate-chat-jump'))
    // Native scrolling changes the offset before delivering its scroll event.
    scroller().scrollTop = 300
    const pending = [...frames.values()]; frames.clear()
    pending.forEach(callback => callback(16))
  })
  expect(scroller().scrollTop).toBe(300)
})

test('remembers the native endpoint when scrollend precedes the final scroll callback', () => {
  render()
  press('Home')
  scroll(169)
  // Linux Chromium reports the native endpoint before its last queued scroll.
  act(() => {
    scroller().scrollTop = 0
    scroller().dispatchEvent(new Event('scrollend'))
    scroller().dispatchEvent(new Event('scroll', { bubbles: true }))
  })
  expect(scroller().scrollTop).toBe(0)
  render(false)
  render(true)
  expect(scroller().scrollTop).toBe(0)
})
