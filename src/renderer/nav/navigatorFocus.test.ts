// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { sidebarFocusSelector } from './navigatorFocus'

const el = (html: string, select: string) => {
  const box = document.createElement('div')
  box.innerHTML = html
  return box.querySelector(select)
}

describe(sidebarFocusSelector, () => {
  it('names a chat row, a file and a window row by their ids', () => {
    expect(sidebarFocusSelector(el('<div data-chat-row="c1"><span id="x"></span></div>', '#x'))).toBe('[data-chat-row="c1"]')
    expect(sidebarFocusSelector(el('<button data-filepath="/r/a b.md"></button>', 'button'))).toBe('[data-filepath="/r/a b.md"]')
    expect(sidebarFocusSelector(el('<div data-window-row="p9"></div>', 'div'))).toBe('[data-window-row="p9"]')
  })

  it('names the search field and a section header', () => {
    expect(sidebarFocusSelector(el('<input data-nav-search>', 'input'))).toBe('[data-nav-search]')
    expect(sidebarFocusSelector(el('<button data-nav-section-toggle="files"></button>', 'button'))).toBe('[data-nav-section-toggle="files"]')
  })

  it('Pop out and Dock back stand for each other, and so does the strip button', () => {
    expect(sidebarFocusSelector(el('<button data-nav-pop-out></button>', 'button'))).toBe('[data-nav-dock-back]')
    expect(sidebarFocusSelector(el('<button data-nav-dock-back></button>', 'button'))).toBe('[data-nav-pop-out]')
    expect(sidebarFocusSelector(el('<button data-nav-strip-dock-back></button>', 'button'))).toBe('[data-nav-pop-out]')
  })

  it('quotes values safely, and gives nothing for an element outside the sidebar or no element', () => {
    expect(sidebarFocusSelector(el('<div data-filepath=\'/r/"q".md\'></div>', 'div'))).toBe('[data-filepath="/r/\\"q\\".md"]')
    expect(sidebarFocusSelector(el('<div class="editor"></div>', 'div'))).toBeNull()
    expect(sidebarFocusSelector(null)).toBeNull()
  })
})
