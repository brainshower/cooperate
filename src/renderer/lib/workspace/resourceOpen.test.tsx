import { afterEach, expect, it, vi } from 'vitest'
import { pulseResourcePanel, requestDocumentPage, subscribeDocumentPage } from './resourceOpen'

afterEach(() => { document.body.innerHTML = '' })

it('pulses only the matching tab without changing focus', () => {
  vi.useFakeTimers()
  document.body.innerHTML = '<button>Focus</button><div data-dock-panel-id="target"></div><div data-dock-panel-id="other"></div>'
  const focus = document.querySelector('button')!
  focus.focus()
  const target = document.querySelector<HTMLElement>('[data-dock-panel-id="target"]')!
  const other = document.querySelector<HTMLElement>('[data-dock-panel-id="other"]')!
  target.animate = vi.fn()
  other.animate = vi.fn()
  pulseResourcePanel('target')
  vi.advanceTimersByTime(100)
  vi.useRealTimers()
  expect(target.animate).toHaveBeenCalledOnce()
  expect(other.animate).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(focus)
})

it('delivers the latest requested page after the PDF viewer mounts', () => {
  requestDocumentPage('pdf', 2)
  requestDocumentPage('pdf', 4)
  const listener = vi.fn()
  const unsubscribe = subscribeDocumentPage('pdf', listener)
  expect(listener).toHaveBeenCalledExactlyOnceWith(4)
  requestDocumentPage('pdf', 8)
  expect(listener).toHaveBeenLastCalledWith(8)
  unsubscribe()
})
