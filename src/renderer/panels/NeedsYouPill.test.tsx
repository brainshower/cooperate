// @vitest-environment jsdom
// Test Plan: window-top-declutter §4.1.1
import { act } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { HandPalm } from '@phosphor-icons/react'
import { createRoot } from 'react-dom/client'
import { expect, vi, test } from 'vitest'
import { NeedsYouPill } from './NeedsYouPill'
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
test('T-I-003 shows the hand and reveals the question on click', () => {
  const container = document.createElement('div'); const root = createRoot(container); const reveal = vi.fn()
  act(() => root.render(<NeedsYouPill onClick={reveal} />))
  const button = container.querySelector('button')!
  expect(button.style.height).toBe('24px'); expect(button.style.fontWeight).toBe('650')
  expect(button.style.fontSize).toBe('12px')
  const icon = document.createElement('span')
  icon.innerHTML = renderToStaticMarkup(<HandPalm weight="bold" />)
  expect(button.querySelector('svg')?.innerHTML).toBe(icon.firstElementChild?.innerHTML)
  expect(button.querySelector('svg')?.getAttribute('width')).toBe('14')
  expect(button.textContent).toBe('Needs You')
  act(() => button.click()); expect(reveal).toHaveBeenCalledOnce()
  act(() => root.unmount())
})
test('T-I-003 hover exposes Dismiss and its click does not reveal or move the reserved pill width', () => {
  const container = document.createElement('div'); const root = createRoot(container); const reveal = vi.fn(); const dismiss = vi.fn()
  act(() => root.render(<NeedsYouPill onClick={reveal} onDismiss={dismiss} header />))
  const wrapper = container.querySelector('[data-needs-you-pill]')!
  const close = container.querySelector<HTMLButtonElement>('[data-needs-you-dismiss]')!
  expect(close.style.display).toBe('none')
  act(() => wrapper.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
  expect(close.style.display).toBe('inline-flex')
  expect(close.getAttribute('aria-label')).toBe('Dismiss')
  expect(close.style.position).toBe('absolute')
  expect(wrapper.firstElementChild!.getAttribute('style')).toContain('translateX(-20px)')
  act(() => close.click()); expect(dismiss).toHaveBeenCalledOnce(); expect(reveal).not.toHaveBeenCalled()
  act(() => root.unmount())
})

test('status-line placement preserves the left edge and reserves the right dismiss segment on hover and focus', () => {
  const container = document.createElement('div'); document.body.append(container)
  const root = createRoot(container)
  act(() => root.render(<NeedsYouPill placement="status-line" onClick={() => {}} />))
  const wrapper = container.querySelector<HTMLElement>('[data-needs-you-pill]')!
  const pill = container.querySelector<HTMLButtonElement>('[data-panel-needs-input]')!
  const close = container.querySelector<HTMLButtonElement>('[data-needs-you-dismiss]')!
  act(() => wrapper.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
  expect((wrapper.firstElementChild as HTMLElement).style.transform).toBe('')
  expect(wrapper.style.paddingRight).toBe('22px')
  expect(close.style.left).toBe('100%')
  expect(close.style.display).toBe('inline-flex')
  act(() => wrapper.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })))
  expect(wrapper.style.paddingRight).toBe('')
  act(() => pill.focus())
  expect(wrapper.style.paddingRight).toBe('22px')
  act(() => close.focus())
  expect(close.style.display).toBe('inline-flex')
  act(() => close.blur())
  expect(wrapper.style.paddingRight).toBe('')
  act(() => root.unmount()); container.remove()
})
