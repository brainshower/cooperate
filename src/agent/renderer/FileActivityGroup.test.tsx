import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import type { ToolMessage } from './codingStore'
import { highlightChatRow } from './chatJump'
import { FileActivityGroup } from './FileActivityGroup'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement, root: Root
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })
const read = (id: string, path: string): ToolMessage => ({ type: 'tool', id, toolCallId: `${id}-call`, name: 'read', args: { path, offset: 10, limit: 2 }, status: 'success', result: 'code' })
it('keeps the expanded group open as new calls arrive, retaining message jump targets', () => {
  const a = read('a', '/ws/a.ts'), b = read('b', '/ws/b.ts'), c = read('c', '/ws/c.ts')
  act(() => root.render(<FileActivityGroup messages={[a, b]} rootPath="/ws" />))
  expect(host.querySelector('[data-activity-subject]')!.textContent).toBe('2 files')
  expect(host.querySelector('[data-tool-call-id="b-call"]')).not.toBeNull()
  act(() => host.querySelector<HTMLElement>('[aria-label="Expand details"]')!.click())
  act(() => root.render(<FileActivityGroup messages={[a, b, c]} rootPath="/ws" />))
  expect(host.querySelector('[aria-label="Collapse details"]')).not.toBeNull()
  expect(host.querySelector('[data-message-id="c"]')!.textContent).toContain('c.ts')
})
it('reveals a collapsed group when a hidden message is targeted', () => {
  act(() => root.render(<FileActivityGroup messages={[read('a', '/ws/a.ts'), read('b', '/ws/b.ts')]} rootPath="/ws" />))
  act(() => host.querySelector('[data-message-id="b"]')!.dispatchEvent(new Event('cate-activity-reveal', { bubbles: true })))
  expect(host.querySelector('[aria-label="Collapse details"]')).not.toBeNull()
})
it('shows repeated reads as one filename with all calls available in detail', () => {
  act(() => root.render(<FileActivityGroup messages={[read('a', '/ws/a.ts'), read('b', '/ws/a.ts')]} rootPath="/ws" />))
  expect(host.querySelector('[data-activity-subject]')!.textContent).toBe('a.ts')
  expect(host.querySelector('[data-activity-meta]')!.textContent).toContain('2 reads')
})

it('retains open detail when a single call becomes a group', () => {
  const a = read('a', '/ws/a.ts'), b = read('b', '/ws/b.ts')
  act(() => root.render(<FileActivityGroup messages={[a]} rootPath="/ws" />))
  act(() => host.querySelector<HTMLElement>('[aria-label="Expand details"]')!.click())
  act(() => root.render(<FileActivityGroup messages={[a, b]} rootPath="/ws" />))
  expect(host.querySelector('.activity-children')!.hasAttribute('hidden')).toBe(false)
  expect(host.querySelector('[data-message-id="a"] [aria-label="Collapse details"]')).not.toBeNull()
})

it('expands and then scrolls a hidden transcript target through the actual jump helper', () => {
  let frame: FrameRequestCallback | undefined
  const schedule = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => { frame = callback; return 1 })
  act(() => root.render(<FileActivityGroup messages={[read('a', '/ws/a.ts'), read('b', '/ws/b.ts')]} rootPath="/ws" />))
  const target = host.querySelector<HTMLElement>('[data-message-id="b"]')!
  target.scrollIntoView = vi.fn()
  act(() => highlightChatRow(target))
  expect(target.closest('[hidden]')).toBeNull()
  act(() => frame?.(0))
  expect(target.scrollIntoView).toHaveBeenCalled()
  expect(target.dataset.jumpHighlight).toBe('true')
  schedule.mockRestore()
})

it('keeps repeated call detail open when a new unique file joins the group', () => {
  const a = read('a', '/ws/a.ts'), b = read('b', '/ws/a.ts'), c = read('c', '/ws/c.ts')
  act(() => root.render(<FileActivityGroup messages={[a, b]} rootPath="/ws" />))
  act(() => host.querySelector<HTMLElement>('[aria-label="Expand details"]')!.click())
  act(() => host.querySelector<HTMLElement>('[data-message-id="a"] [aria-label="Expand details"]')!.click())
  act(() => root.render(<FileActivityGroup messages={[a, b, c]} rootPath="/ws" />))
  const detail = host.querySelector('[data-message-id="a"] [aria-label="Collapse details"]')!
  expect(detail).not.toBeNull()
  expect(detail.closest('[hidden]')).toBeNull()
})

it('keeps visible repeated reads open when another file joins, without requiring a call detail to be open', () => {
  const a = read('a', '/ws/a.ts'), b = read('b', '/ws/a.ts'), c = read('c', '/ws/c.ts')
  act(() => root.render(<FileActivityGroup messages={[a, b]} rootPath="/ws" />))
  act(() => host.querySelector<HTMLElement>('[aria-label="Expand details"]')!.click())
  act(() => root.render(<FileActivityGroup messages={[a, b, c]} rootPath="/ws" />))
  expect(host.querySelector('[data-message-id="a"]')!.closest('[hidden]')).toBeNull()
  expect(host.querySelector('[data-message-id="b"]')!.closest('[hidden]')).toBeNull()
})
