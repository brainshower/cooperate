// @vitest-environment jsdom
// Shortcuts pressed in the Navigator act on the main window that draws it.
// Here `window` stands in for the Navigator window, and a separate document
// for the main window's document the keys are sent to.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { forwardShortcutKeys } from './navigatorKeys'

let target: Document
let received: KeyboardEvent[]
let stop: () => void
let field: HTMLInputElement
let plain: HTMLDivElement

const press = (el: EventTarget, init: KeyboardEventInit) => {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  el.dispatchEvent(event)
  return event
}

beforeEach(() => {
  target = document.implementation.createHTMLDocument('main')
  received = []
  target.addEventListener('keydown', event => { received.push(event) })
  field = document.createElement('input')
  plain = document.createElement('div')
  document.body.append(field, plain)
  stop = forwardShortcutKeys(window, target)
})
afterEach(() => {
  stop()
  field.remove()
  plain.remove()
})

describe('forwardShortcutKeys: normal use', () => {
  it('re-sends a ⌘ shortcut to the main document with the same key and modifiers', () => {
    press(plain, { key: 'K', code: 'KeyK', metaKey: true, shiftKey: true, altKey: true })
    expect(received).toHaveLength(1)
    const copy = received[0]
    expect(copy.key).toBe('K')
    expect(copy.code).toBe('KeyK')
    expect(copy.metaKey).toBe(true)
    expect(copy.shiftKey).toBe(true)
    expect(copy.altKey).toBe(true)
    expect(copy.ctrlKey).toBe(false)
    expect(copy.bubbles).toBe(true)
    expect(copy.cancelable).toBe(true)
  })

  it('re-sends a Ctrl shortcut', () => {
    press(plain, { key: 'p', code: 'KeyP', ctrlKey: true })
    expect(received.map(e => [e.key, e.ctrlKey, e.metaKey])).toStrictEqual([['p', true, false]])
  })

  it('keeps repeat', () => {
    press(plain, { key: 'b', metaKey: true, repeat: true })
    expect(received[0].repeat).toBe(true)
  })

  it('a main-window handler that takes the key prevents the original too', () => {
    target.addEventListener('keydown', event => event.preventDefault())
    const original = press(plain, { key: 'b', metaKey: true })
    expect(original.defaultPrevented).toBe(true)
  })

  it('a key the main window ignores leaves the original alone', () => {
    const original = press(plain, { key: 'b', metaKey: true })
    expect(received).toHaveLength(1)
    expect(original.defaultPrevented).toBe(false)
  })

  it('a non-editing shortcut in a text field is still sent', () => {
    press(field, { key: 'k', metaKey: true })
    expect(received).toHaveLength(1)
  })
})

describe('forwardShortcutKeys: exceptions', () => {
  it('plain keys stay in the Navigator', () => {
    press(plain, { key: 'b' })
    press(plain, { key: 'Enter' })
    press(field, { key: 'a', shiftKey: true })
    expect(received).toStrictEqual([])
  })

  it('editing keys in a text field stay with the field', () => {
    for (const key of ['z', 'c', 'v', 'x', 'a', 'ArrowLeft', 'Backspace']) press(field, { key, metaKey: true })
    expect(received).toStrictEqual([])
  })

  it('editing keys in a contenteditable stay with it', () => {
    const editable = document.createElement('div')
    Object.defineProperty(editable, 'isContentEditable', { value: true })
    document.body.appendChild(editable)
    press(editable, { key: 'v', metaKey: true })
    editable.remove()
    expect(received).toStrictEqual([])
  })

  it('a key the Navigator already handled is not sent', () => {
    plain.addEventListener('keydown', event => event.preventDefault(), { once: true })
    press(plain, { key: 'b', metaKey: true })
    expect(received).toStrictEqual([])
  })

  it('after stop nothing is sent', () => {
    stop()
    press(plain, { key: 'b', metaKey: true })
    expect(received).toStrictEqual([])
  })

  it('stop twice is harmless', () => {
    stop()
    expect(() => stop()).not.toThrow()
  })
})
