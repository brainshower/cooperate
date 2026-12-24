// @vitest-environment jsdom
// The icon picker of Settings → Extensions → Edit (Extensions REQ-050.8, Build
// Spec C-19): the icon library with a filter by name; a choice is the form's
// until Save.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NotePencil, PuzzlePiece } from '@phosphor-icons/react'
import type { ExtensionEdit, ExtensionEditResult, ExtensionView } from '../../shared/extensionData'
import { ICON_NAME } from '../../shared/extensionDeclaration'
import { extensionIconNames, phosphorIconByName } from '../extensions/extensionIcon'
import { useExtensionsStore } from '../stores/extensionsStore'
import { ExtensionEntry } from './ExtensionEntry'
import { filterIconNames, ICON_MATCH_LIMIT, iconLabel, pickerIconNames } from './IconPicker'
import { SUGGESTED_ICONS } from './suggestedIcons'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function extension(overrides: Partial<ExtensionView> = {}): ExtensionView {
  return { id: 'sticky-board', name: 'Sticky Board', icon: 'note', version: 4, state: 'ready', origin: 'agent', removed: false,
    whenToUse: 'Loose notes.', howTo: null, serverBacked: false, access: [], buildChat: null, buildWorkspace: null, declared: { name: 'Sticky Board', icon: 'note', whenToUse: 'Loose notes.' },
    itemKinds: [], recordKinds: [], ...overrides }
}

let host: HTMLDivElement
let root: Root
let extensionEdit: ReturnType<typeof vi.fn<(id: string, edit: ExtensionEdit) => Promise<ExtensionEditResult>>>

function Listed() {
  const view = useExtensionsStore(state => state.installed[0])
  return view ? <ExtensionEntry extension={view} onRemove={() => {}} /> : null
}
function edit(view = extension()) {
  useExtensionsStore.setState({ installed: [view] })
  act(() => root.render(<Listed />))
  act(() => { host.querySelector<HTMLElement>('[data-extension-entry-edit]')!.click() })
}
const iconButton = () => host.querySelector<HTMLButtonElement>('[data-icon-picker-button]')!
const picker = () => document.querySelector<HTMLElement>('[data-icon-picker]')
const cells = () => [...document.querySelectorAll<HTMLButtonElement>('[data-icon-picker] [data-icon-name]')]
const cell = (name: string) => document.querySelector<HTMLButtonElement>(`[data-icon-picker] [data-icon-name="${name}"]`)!
const marked = () => cells().filter(button => button.getAttribute('aria-pressed') === 'true').map(button => button.dataset.iconName)
const filterField = () => document.querySelector<HTMLInputElement>('[data-icon-picker-filter]')!
const glyph = (element: Element) => element.querySelector('svg')!.innerHTML
const open = () => act(() => { iconButton().click() })
function filter(value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(filterField(), value)
    filterField().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
function draw(element: React.ReactElement): string {
  const box = document.createElement('div'); const drawn = createRoot(box)
  act(() => drawn.render(element))
  const html = box.querySelector('svg')!.innerHTML
  act(() => drawn.unmount())
  return html
}

beforeEach(() => {
  extensionEdit = vi.fn(async (_id, change) => ({ ok: true as const, extension: { ...useExtensionsStore.getState().installed[0], ...(change.icon !== undefined ? { icon: change.icon } : {}) } }))
  Object.defineProperty(window, 'electronAPI', { configurable: true, writable: true, value: { extensionEdit } })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('the icon library the picker offers', () => {
  it('T-U-156 every name is one an extension may declare, draws an icon, and is listed once', () => {
    const names = extensionIconNames()
    expect(names.length).toBeGreaterThan(1000)
    expect(new Set(names).size).toBe(names.length)
    for (const name of names) {
      expect(ICON_NAME.test(name), name).toBe(true)
      expect(phosphorIconByName(name), name).not.toBeNull()
    }
    for (const name of ['note', 'note-pencil', 'push-pin', 'puzzle-piece', 'arrow-u-down-left', 'x-circle']) expect(names).toContain(name)
    expect(names.some(name => name.endsWith('-icon'))).toBe(false)
  })

  it('T-U-156 the everyday set has 48 icons, each in the library and listed once', () => {
    expect(SUGGESTED_ICONS).toHaveLength(48)
    expect(new Set(SUGGESTED_ICONS).size).toBe(48)
    const library = new Set(extensionIconNames())
    expect(SUGGESTED_ICONS.filter(name => !library.has(name))).toStrictEqual([])
    expect(pickerIconNames([...library], '', 'no-such-icon')).toStrictEqual([...SUGGESTED_ICONS])
  })

  it('T-U-156 the filter keeps the names that hold every word typed, whatever the case; a cell is named in plain words', () => {
    const names = ['note', 'note-pencil', 'notepad', 'push-pin', 'pencil', 'map-pin']
    expect(filterIconNames(names, '')).toStrictEqual(names)
    expect(filterIconNames(names, '  ')).toStrictEqual(names)
    expect(filterIconNames(names, 'Note')).toStrictEqual(['note', 'note-pencil', 'notepad'])
    expect(filterIconNames(names, 'pencil note')).toStrictEqual(['note-pencil'])
    expect(filterIconNames(names, 'push-pin')).toStrictEqual(['push-pin'])
    expect(filterIconNames(names, 'pin')).toStrictEqual(['push-pin', 'map-pin'])
    expect(filterIconNames(names, 'zebra')).toStrictEqual([])
    expect(iconLabel('note-pencil')).toBe('Note pencil')
  })
})

describe('Settings → Extensions → Edit: choosing an icon (REQ-050.8)', () => {
  it('T-U-156 clicking the icon opens the picker at the document root, with the filter focused and the current icon marked', () => {
    edit()
    expect(picker()).toBeNull()
    expect(iconButton().getAttribute('aria-expanded')).toBe('false')
    open()
    expect(picker()!.getAttribute('role')).toBe('dialog')
    expect(picker()!.getAttribute('aria-label')).toBe('Choose an icon')
    expect(picker()!.parentElement).toBe(document.body)
    expect(host.contains(picker())).toBe(false)
    expect(iconButton().getAttribute('aria-expanded')).toBe('true')
    expect(filterField().getAttribute('aria-label')).toBe('Search icons')
    expect(document.activeElement).toBe(filterField())
    // The short everyday set, the extension's icon first, and exactly one cell marked.
    expect(cells().map(button => button.dataset.iconName)).toStrictEqual(['note', ...SUGGESTED_ICONS.filter(name => name !== 'note')])
    expect(cells()).toHaveLength(48)
    expect(marked()).toStrictEqual(['note'])
    expect(cell('note-pencil').getAttribute('aria-label')).toBe('Note pencil')
    expect(glyph(cell('note-pencil'))).toBe(draw(<NotePencil />))
  })

  it('T-U-156 an extension with no icon, or one the library does not have, has the puzzle piece marked', () => {
    for (const icon of [null, 'no-such-icon']) {
      edit(extension({ icon, declared: { name: 'Sticky Board', icon, whenToUse: 'Loose notes.' } }))
      open()
      expect(marked()).toStrictEqual(['puzzle-piece'])
      act(() => root.render(null))
    }
  })

  it('T-U-156 the filter narrows the cells by name, says when none match, and clearing it brings the library back', () => {
    edit()
    open()
    filter('Note')
    expect(cells().map(button => button.dataset.iconName)).toStrictEqual(extensionIconNames().filter(name => name.includes('note')))
    expect(cells().length).toBeGreaterThan(1)
    expect(cells().length).toBeLessThan(20)
    expect(marked()).toStrictEqual(['note'])
    filter('pencil note')
    expect(cells().map(button => button.dataset.iconName)).toStrictEqual(['note-pencil'])
    expect(marked()).toStrictEqual([])
    filter('zzzz')
    expect(cells()).toStrictEqual([])
    expect(document.querySelector('[data-icon-picker-empty]')!.textContent).toBe('No icon has that name.')
    filter('')
    expect(cells()).toHaveLength(48)
    expect(document.querySelector('[data-icon-picker-empty]')).toBeNull()
  })

  it('T-U-156 a current icon outside the everyday set is shown first and marked; a filter with very many matches draws the first 120', () => {
    edit(extension({ icon: 'arrow-u-down-left', declared: { name: 'Sticky Board', icon: 'arrow-u-down-left', whenToUse: 'Loose notes.' } }))
    open()
    expect(cells().map(button => button.dataset.iconName)).toStrictEqual(['arrow-u-down-left', ...SUGGESTED_ICONS])
    expect(marked()).toStrictEqual(['arrow-u-down-left'])
    filter('a')
    expect(extensionIconNames().filter(name => name.includes('a')).length).toBeGreaterThan(ICON_MATCH_LIMIT)
    expect(cells().map(button => button.dataset.iconName)).toStrictEqual(extensionIconNames().filter(name => name.includes('a')).slice(0, ICON_MATCH_LIMIT))
    // An icon far down the library is still found by name.
    filter('x-circle')
    expect(cells().map(button => button.dataset.iconName)).toContain('x-circle')
  })

  it('T-U-156 choosing an icon closes the picker and shows it in the form without saving; Save then sends it', async () => {
    edit()
    open()
    filter('pencil')
    act(() => { cell('note-pencil').click() })
    expect(picker()).toBeNull()
    expect(glyph(iconButton())).toBe(draw(<NotePencil />))
    expect(document.activeElement).toBe(iconButton())
    expect(extensionEdit).not.toHaveBeenCalled()
    expect(useExtensionsStore.getState().installed[0].icon).toBe('note')
    // Opened again: the choice is the one marked, and the filter starts empty.
    open()
    expect(filterField().value).toBe('')
    expect(marked()).toStrictEqual(['note-pencil'])
    act(() => { iconButton().click() })
    expect(picker()).toBeNull()

    await act(async () => { host.querySelector<HTMLButtonElement>('[data-extension-edit-save]')!.click() })
    expect(extensionEdit).toHaveBeenCalledWith('sticky-board', { icon: 'note-pencil' })
    expect(glyph(host.querySelector('[data-extension-entry-tile]')!)).toBe(draw(<NotePencil />))
  })
})

describe('Settings → Extensions → Edit: leaving the picker (REQ-050.8, .3)', () => {
  it('T-U-157 Escape closes the picker with no change, and does not reach the Settings dialog behind it', () => {
    edit()
    const before = glyph(iconButton())
    const behind = vi.fn()
    document.addEventListener('keydown', behind)
    open()
    filter('pencil')
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    act(() => { filterField().dispatchEvent(escape) })
    document.removeEventListener('keydown', behind)
    expect(picker()).toBeNull()
    expect(escape.defaultPrevented).toBe(true)
    expect(behind).not.toHaveBeenCalled()
    expect(glyph(iconButton())).toBe(before)
    expect(document.activeElement).toBe(iconButton())
    // The form is still open, with nothing saved.
    expect(host.querySelector('[data-extension-edit-form]')).not.toBeNull()
    expect(extensionEdit).not.toHaveBeenCalled()
  })

  it('T-U-157 a click outside closes the picker with no change; a click inside it does not', () => {
    edit()
    const before = glyph(iconButton())
    open()
    act(() => { filterField().dispatchEvent(new MouseEvent('mousedown', { bubbles: true })) })
    act(() => { document.querySelector('[data-icon-picker-grid]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })) })
    expect(picker()).not.toBeNull()
    act(() => { host.querySelector('[data-extension-edit-when]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })) })
    expect(picker()).toBeNull()
    expect(glyph(iconButton())).toBe(before)
    expect(extensionEdit).not.toHaveBeenCalled()
    open()
    act(() => { document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })) })
    expect(picker()).toBeNull()
  })

  it('T-U-157 Cancel after choosing restores the saved icon: nothing is sent, and Edit opens with it again', () => {
    edit()
    open()
    act(() => { cell('puzzle-piece').click() })
    expect(glyph(iconButton())).toBe(draw(<PuzzlePiece />))
    act(() => { host.querySelector<HTMLButtonElement>('[data-extension-edit-cancel]')!.click() })
    expect(extensionEdit).not.toHaveBeenCalled()
    const saved = glyph(host.querySelector('[data-extension-entry-tile]')!)
    expect(saved).toBe(draw(React.createElement(phosphorIconByName('note')!)))
    act(() => { host.querySelector<HTMLElement>('[data-extension-entry-edit]')!.click() })
    expect(glyph(iconButton())).toBe(saved)
    open()
    expect(marked()).toStrictEqual(['note'])
  })

  it('T-U-157 closing the form while the picker is open takes the picker with it', () => {
    edit()
    open()
    act(() => root.render(null))
    expect(picker()).toBeNull()
  })
})
