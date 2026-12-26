// Typing focus — automatic panel activation and delayed editor retries
// @vitest-environment jsdom
// NO-TRACE: Regression for background focus changes while typing across panels.
import { afterEach, expect, test, vi } from 'vitest'
import { mayAutofocusPanel, scheduleEditorFocus } from './editorFocus'

afterEach(() => {
  document.body.replaceChildren()
  vi.useRealTimers()
})

test.each([
  ['input', {}],
  ['textarea', {}],
  ['div', { contenteditable: 'plaintext-only' }],
  ['webview', {}],
  ['iframe', {}],
  ['div', { 'data-browser-picture-box': '' }],
] as const)(
  'automatic panel focus yields to an active %s %j until the user leaves it',
  (kind, attributes) => {
    const field = document.createElement(kind)
    for (const [key, value] of Object.entries(attributes)) field.setAttribute(key, value)
    field.tabIndex = 0
    document.body.append(field)
    field.focus()
    expect(document.activeElement).toBe(field)
    expect(mayAutofocusPanel(null)).toBe(false)
    field.blur()
    expect(mayAutofocusPanel(null)).toBe(true)
  },
)

test('an editor becoming ready after typing starts leaves the draft selection untouched', () => {
  vi.useFakeTimers()
  const draft = document.createElement('textarea')
  const editor = document.createElement('textarea')
  document.body.append(draft, editor)
  let ready = false
  scheduleEditorFocus({ getState: () => ({ focusEpoch: 1 }) }, () => ready ? editor : null)
  vi.advanceTimersToNextFrame()
  draft.focus()
  draft.value = 'a draft'
  draft.setSelectionRange(2, 5)
  ready = true
  vi.advanceTimersToNextFrame()
  expect(document.activeElement).toBe(draft)
  expect([draft.selectionStart, draft.selectionEnd]).toStrictEqual([2, 5])
})
