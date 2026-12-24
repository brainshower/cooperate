import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { ActivityRow } from './ActivityRow'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement, root: Root
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })
test('navigates from the subject independently of the detail chevron', () => {
  let visits = 0, expands = 0
  act(() => root.render(<ActivityRow family="file" verb="Read" subject="a.ts" path="/ws/src/a.ts" folder="src" onNavigate={() => { visits++ }} onToggle={() => { expands++ }} expanded={false} />))
  act(() => host.querySelector<HTMLElement>('[data-activity-subject]')!.click())
  expect(visits).toBe(1); expect(expands).toBe(0)
  act(() => host.querySelector<HTMLElement>('[aria-label="Expand details"]')!.click())
  expect(expands).toBe(1); expect(visits).toBe(1)
  vi.useFakeTimers()
  try {
    act(() => host.querySelector<HTMLElement>('[data-activity-subject]')!.focus())
    act(() => { vi.advanceTimersByTime(250) })
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('/ws/src/a.ts')
  } finally {
    vi.useRealTimers()
  }
})
test('keeps a completed verb while sweeping, excluding the path, icon, and meta', () => {
  act(() => root.render(<ActivityRow family="file" verb="Read" subject="a.ts" folder="src" meta="L1–4" sweep />))
  const swept = host.querySelector('.cate-notif-pulse')!
  expect(swept.textContent).toBe('Reada.ts')
  expect(swept.contains(host.querySelector('[data-activity-path]'))).toBe(false)
  expect(swept.contains(host.querySelector('[data-activity-meta]'))).toBe(false)
})
test('keeps unavailable subjects plain while allowing details and showing failures', () => {
  act(() => root.render(<ActivityRow family="file" verb="Read failed" subject="gone.ts" unavailable="File not found" failed onToggle={() => {}} expanded={false} />))
  expect(host.querySelector('button[data-activity-subject]')).toBeNull()
  expect(host.querySelector('[data-activity-subject]')!.getAttribute('title')).toBe('File not found')
  expect(host.querySelector('[data-activity-failed]')).not.toBeNull()
})

test('offers Copy path in the file context menu and dismisses it after copying', () => {
  const writeText = vi.fn(() => Promise.resolve())
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
  act(() => root.render(<ActivityRow family="file" verb="Read" subject="a.ts" path="/ws/a.ts" />))
  act(() => host.querySelector('.activity-row')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })))
  expect(writeText).not.toHaveBeenCalled()
  act(() => document.querySelector<HTMLElement>('[role="menuitem"]')!.click())
  expect(writeText).toHaveBeenCalledWith('/ws/a.ts')
  expect(document.querySelector('[role="menu"]')).toBeNull()
})
