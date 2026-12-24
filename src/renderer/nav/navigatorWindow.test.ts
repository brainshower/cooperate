// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mirrorDocument, openNavigatorWindow } from './navigatorWindow'
import { shouldForwardKey } from './navigatorKeys'

const flush = () => new Promise(resolve => setTimeout(resolve, 0))

afterEach(() => {
  document.head.querySelectorAll('[data-test-style]').forEach(node => node.remove())
  document.documentElement.removeAttribute('data-theme')
  vi.restoreAllMocks()
})

describe(mirrorDocument, () => {
  it('copies every stylesheet and the theme attributes into the Navigator document', () => {
    const style = document.createElement('style')
    style.setAttribute('data-test-style', '')
    style.textContent = ':root { --surface-1: #111 }'
    document.head.appendChild(style)
    document.documentElement.setAttribute('data-theme', 'dark')
    const child = document.implementation.createHTMLDocument('nav')
    const stop = mirrorDocument(document, child)
    expect(child.head.querySelector('[data-test-style]')?.textContent).toBe(':root { --surface-1: #111 }')
    expect(child.documentElement.getAttribute('data-theme')).toBe('dark')
    stop()
  })

  it('keeps them in step: a theme switch, a new stylesheet, and a removed one', async () => {
    const style = document.createElement('style')
    style.setAttribute('data-test-style', '')
    style.textContent = 'a { color: red }'
    document.head.appendChild(style)
    const child = document.implementation.createHTMLDocument('nav')
    const stop = mirrorDocument(document, child)
    style.textContent = 'a { color: blue }'
    document.documentElement.setAttribute('data-theme', 'light')
    const added = document.createElement('style')
    added.setAttribute('data-test-style', 'added')
    document.head.appendChild(added)
    await flush()
    expect(child.head.querySelector('[data-test-style=""]')?.textContent).toBe('a { color: blue }')
    expect(child.documentElement.getAttribute('data-theme')).toBe('light')
    expect(child.head.querySelector('[data-test-style="added"]')).not.toBeNull()
    added.remove()
    await flush()
    expect(child.head.querySelector('[data-test-style="added"]')).toBeNull()
    stop()
    document.documentElement.setAttribute('data-theme', 'dark')
    await flush()
    expect(child.documentElement.getAttribute('data-theme')).toBe('light')
  })
})

describe(openNavigatorWindow, () => {
  it('returns null when the window could not open', () => {
    vi.spyOn(window, 'open').mockReturnValue(null)
    expect(openNavigatorWindow(1, 'Navigator')).toBeNull()
  })

  it('opens the requested sidebar document and gives it a full-size root', () => {
    const child = document.implementation.createHTMLDocument('')
    const fake = { document: child, closed: false, close: vi.fn() } as unknown as Window
    const open = vi.spyOn(window, 'open').mockReturnValue(fake)
    const opened = openNavigatorWindow(7, 'Navigator')!
    expect(open).toHaveBeenCalledWith('', 'cate-navigator-7', '')
    expect(child.title).toBe('Navigator')
    expect(opened.root.parentElement).toBe(child.body)
    opened.dispose()
    expect(fake.close).toHaveBeenCalledWith()
  })

})

describe(shouldForwardKey, () => {
  const input = document.createElement('input')
  const div = document.createElement('div')
  const k = (key: string, target: EventTarget, mods: { metaKey?: boolean; ctrlKey?: boolean } = { metaKey: true }, defaultPrevented = false) =>
    shouldForwardKey({ key, target, metaKey: !!mods.metaKey, ctrlKey: !!mods.ctrlKey, defaultPrevented })

  it('forwards ⌘ and Ctrl shortcuts to the main window', () => {
    expect(k('b', div)).toBe(true)
    expect(k('A', input, { metaKey: true })).toBe(false)
    expect(k('k', input)).toBe(true)
    expect(k('p', div, { ctrlKey: true })).toBe(true)
  })

  it('keeps plain keys, editing keys in a text field, and handled keys in the Navigator', () => {
    expect(k('b', div, {})).toBe(false)
    expect(k('z', input)).toBe(false)
    expect(k('c', input)).toBe(false)
    expect(k('ArrowLeft', input)).toBe(false)
    expect(k('z', div)).toBe(true)
    expect(k('b', div, { metaKey: true }, true)).toBe(false)
  })
})
