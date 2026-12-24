// @vitest-environment jsdom
// PDF Thumbnails Test Plan §4.2.2 — the child-window module shared by the Navigator and the page window (Spec §6.2.2 REQ-010 AC1, AC4).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { childWindowFeatures, openChildWindow } from './childWindow'
import { openNavigatorWindow } from '../nav/navigatorWindow'

const flush = () => new Promise(resolve => setTimeout(resolve, 0))
afterEach(() => {
  document.head.querySelectorAll('[data-test-style]').forEach(node => node.remove())
  document.documentElement.removeAttribute('data-theme')
  vi.restoreAllMocks()
})

describe('openChildWindow (REQ-010)', () => {
  it('T-I-017 opens the named window, builds a full-size root, mirrors styles and theme and keeps them in step; the Navigator uses the same module', async () => {
    const style = document.createElement('style')
    style.setAttribute('data-test-style', '')
    style.textContent = ':root { --surface-0: #000 }'
    document.head.appendChild(style)
    document.documentElement.setAttribute('data-theme', 'dark')
    const child = document.implementation.createHTMLDocument('')
    child.body.appendChild(child.createElement('p'))
    const fake = { document: child, closed: false, close: vi.fn() } as unknown as Window
    const open = vi.spyOn(window, 'open').mockReturnValue(fake)

    const opened = openChildWindow('cate-pdf-pages:p1', childWindowFeatures({ x: 5, y: 6, width: 700, height: 500 }, { width: 760, height: 600 }), 'deck.pdf · Pages', 'data-pdf-pages-root')!
    expect(open).toHaveBeenCalledWith('', 'cate-pdf-pages:p1', 'width=700,height=500,left=5,top=6')
    expect(child.title).toBe('deck.pdf · Pages')
    expect(child.body.children).toHaveLength(1)
    expect(opened.root.hasAttribute('data-pdf-pages-root')).toBe(true)
    expect(child.head.querySelector('[data-test-style]')?.textContent).toBe(':root { --surface-0: #000 }')
    expect(child.documentElement.getAttribute('data-theme')).toBe('dark')
    // REQ-010 AC4: a theme switch reaches the open window.
    document.documentElement.setAttribute('data-theme', 'light')
    await flush()
    expect(child.documentElement.getAttribute('data-theme')).toBe('light')
    opened.dispose()
    expect(fake.close).toHaveBeenCalledWith()
    document.documentElement.setAttribute('data-theme', 'dark')
    await flush()
    expect(child.documentElement.getAttribute('data-theme')).toBe('light')

    // Defaults, and a window that can't open.
    expect(childWindowFeatures(undefined, { width: 760, height: 600 })).toBe('width=760,height=600')
    open.mockReturnValue(null)
    expect(openChildWindow('cate-pdf-pages:p1', 'width=1,height=1', '', 'x')).toBeNull()

    // The Navigator opens through the same module, unchanged.
    const navDoc = document.implementation.createHTMLDocument('')
    open.mockReturnValue({ document: navDoc, closed: false, close: vi.fn() } as unknown as Window)
    const nav = openNavigatorWindow(1, 'Navigator')!
    expect(open).toHaveBeenLastCalledWith('', 'cate-navigator-1', '')
    expect(nav.root.hasAttribute('data-navigator-root')).toBe(true)
    nav.dispose()
  })
})
