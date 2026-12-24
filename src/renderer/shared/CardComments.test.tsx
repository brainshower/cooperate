// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, vi, test } from 'vitest'
import CardComments from './CardComments'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
test('identical comments UI shifts unread boundary after removal and guards every delete identity', () => {
  const host = document.createElement('div'), root = createRoot(host), onDelete = vi.fn()
  const previousScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView'), scroll = vi.fn()
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scroll })
  const comments = ['Read', 'First unread', 'Last unread'].map((text, i) => ({ text, author: 'system:cate', timestamp: `2026-09-17T12:0${i}:00Z` }))
  const render = (items: typeof comments) => act(() => root.render(<CardComments comments={items} actors={[]} firstUnreadIndex={1} writable onDelete={onDelete} />))
  try {
    render(comments)
    expect(scroll).toHaveBeenCalledTimes(1)
    render(comments.map(comment => ({ ...comment })))
    expect(scroll).toHaveBeenCalledTimes(1) // A snapshot refresh must not move a pending native click.
    expect(host.querySelectorAll('h3')).toHaveLength(0)
    const mouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    act(() => host.querySelector('button')!.dispatchEvent(mouseDown))
    expect(mouseDown.defaultPrevented).toBe(true) // A blur-collapsing related picker must not move the delete target.
    act(() => (host.querySelector('button') as HTMLElement).click())
    expect(onDelete).toHaveBeenCalledExactlyOnceWith(0, comments[0].timestamp, 'system:cate', 'Read')
    render(comments.slice(1))
    expect(host.querySelector('[data-unread-divider]')?.nextElementSibling?.textContent).toContain('First unread')
    render(comments.slice(2))
    expect(host.querySelector('[data-unread-divider]')?.nextElementSibling?.textContent).toContain('Last unread')
    render([]); expect(host.querySelector('[data-unread-divider]')).toBeNull()
  } finally { act(() => root.unmount()); if (previousScroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', previousScroll); else delete (HTMLElement.prototype as unknown as { scrollIntoView?: unknown }).scrollIntoView }
})

test('T-U-027 a focused comment scrolls into view and is highlighted briefly; an index past the end does nothing', () => {
  vi.useFakeTimers()
  const host = document.createElement('div'), root = createRoot(host)
  const previousScroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
  const scrolled: Array<string | null> = []
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value(this: HTMLElement) { scrolled.push(this.getAttribute('data-comment-index')) } })
  const comments = Array.from({ length: 12 }, (_, i) => ({ text: `Comment ${i}`, author: 'system:cate', timestamp: `2026-09-17T12:${String(i).padStart(2, '0')}:00Z` }))
  try {
    act(() => root.render(<CardComments comments={comments} actors={[]} focus={{ index: 7, token: 1 }} />))
    expect(scrolled.at(-1)).toBe('7')
    expect(host.querySelector('[data-comment-focused]')?.getAttribute('data-comment-index')).toBe('7')
    act(() => { vi.advanceTimersByTime(2000) })
    expect(host.querySelector('[data-comment-focused]')).toBeNull()
    // The same request again (new token) shows it again.
    act(() => root.render(<CardComments comments={comments} actors={[]} focus={{ index: 7, token: 2 }} />))
    expect(host.querySelector('[data-comment-focused]')?.getAttribute('data-comment-index')).toBe('7')
    scrolled.length = 0
    act(() => root.render(<CardComments comments={comments} actors={[]} focus={{ index: 40, token: 3 }} />))
    expect(scrolled).toStrictEqual([])
  } finally {
    act(() => root.unmount()); vi.useRealTimers()
    if (previousScroll) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', previousScroll); else delete (HTMLElement.prototype as unknown as { scrollIntoView?: unknown }).scrollIntoView
  }
})
