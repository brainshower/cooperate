// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi, test } from 'vitest'
import { SearchResultMenu, type SearchResultMenuProps } from './SearchResultMenu'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root

function actions(): Omit<SearchResultMenuProps, 'x' | 'y'> {
  return {
    onOpenOnCanvas: vi.fn(), onOpenInNewTab: vi.fn(), onReveal: vi.fn(),
    onOpenExternally: vi.fn(), onCopyPath: vi.fn(), onClose: vi.fn(),
  }
}

const menu = (): HTMLElement => document.querySelector<HTMLElement>('[role="menu"][aria-label="Result actions"]')!

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('T-U-054 SearchResultMenu', () => {
  it('renders the six items in order with one divider after the two open actions', () => {
    act(() => root.render(<SearchResultMenu x={120} y={80} {...actions()} />))

    const children = [...menu().children].map(child => child.getAttribute('role') === 'separator' ? '—' : child.textContent!.replace('dbl-click', '').trim())
    expect(children).toStrictEqual(['Open on canvas', 'Open in new tab', '—', 'Reveal in file tree', 'Open externally', 'Copy path'])
    expect(menu().style.left).toBe('120px')
    expect(menu().style.top).toBe('80px')
    expect(menu().contains(document.activeElement)).toBe(true)
  })

  it.each([
    ['Open on canvas', 'onOpenOnCanvas'], ['Open in new tab', 'onOpenInNewTab'], ['Reveal in file tree', 'onReveal'],
    ['Open externally', 'onOpenExternally'], ['Copy path', 'onCopyPath'],
  ] as const)('%s fires its action once and closes', (label, action) => {
    const props = actions()
    act(() => root.render(<SearchResultMenu x={0} y={0} {...props} />))

    act(() => [...menu().querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent!.trim().startsWith(label))!.click())

    for (const [name, spy] of Object.entries(props)) {
      expect(spy, name).toHaveBeenCalledTimes(name === action || name === 'onClose' ? 1 : 0)
    }
  })

  it('closes on Escape without the key reaching the host surface, and on click-away, but not on a click inside', () => {
    const props = actions()
    const hostKeyDown = vi.fn()
    act(() => root.render(<div onKeyDown={hostKeyDown}><SearchResultMenu x={0} y={0} {...props} /></div>))

    act(() => { menu().dispatchEvent(new MouseEvent('mousedown', { bubbles: true })) })
    expect(props.onClose).not.toHaveBeenCalled()
    act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(props.onClose).toHaveBeenCalledExactlyOnceWith()
    expect(hostKeyDown).not.toHaveBeenCalled()
    act(() => { document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })) })
    expect(props.onClose).toHaveBeenCalledTimes(2)
  })
})

test('T-U-030 actions that are not given are left out, with no divider when none remain', async () => {
  const { act } = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { SearchResultMenu } = await import('./SearchResultMenu')
  const React = await import('react')
  const host = document.createElement('div'); document.body.appendChild(host)
  const root = createRoot(host)
  const labels = () => [...document.body.querySelectorAll('[role="menuitem"]')].map(item => item.textContent?.trim())
  act(() => root.render(React.createElement(SearchResultMenu, { x: 0, y: 0, onOpenOnCanvas: () => {}, onOpenInNewTab: () => {}, onClose: () => {} })))
  expect(labels()).toStrictEqual(['Open on canvas dbl-click', 'Open in new tab'])
  expect(document.body.querySelector('[role="separator"]')).toBeNull()
  act(() => root.render(React.createElement(SearchResultMenu, { x: 0, y: 0, onOpenOnCanvas: () => {}, onOpenInNewTab: () => {}, onReveal: () => {}, onCopyPath: () => {}, onClose: () => {} })))
  expect(labels()).toStrictEqual(['Open on canvas dbl-click', 'Open in new tab', 'Reveal in file tree', 'Copy path'])
  act(() => root.unmount()); host.remove()
})
