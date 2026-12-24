// Mac terminal keymap — line editing and exact modifiers
// Test Plan: hotkey-review §4.1.6
// NO-TRACE: Existing VS Code parity and modifier checks predate the hotkey review.
import { describe, it, test, expect } from 'vitest'
import { resolveTerminalKeySequence, MAC_TERMINAL_KEYMAP, type TerminalKeyEvent } from './terminalKeymap'

function ev(partial: Partial<TerminalKeyEvent> & { key: string }): TerminalKeyEvent {
  return { metaKey: false, altKey: false, ctrlKey: false, shiftKey: false, ...partial }
}

describe('resolveTerminalKeySequence (macOS line-editing chords)', () => {
  const cases: Array<[string, TerminalKeyEvent, string]> = [
    ['Cmd+Backspace → Ctrl+U', ev({ key: 'Backspace', metaKey: true }), '\x15'],
    ['Option+Backspace → Ctrl+W', ev({ key: 'Backspace', altKey: true }), '\x17'],
    ['Option+Delete → ESC d', ev({ key: 'Delete', altKey: true }), '\x1bd'],
    ['Cmd+Left → Ctrl+A', ev({ key: 'ArrowLeft', metaKey: true }), '\x01'],
    ['Cmd+Right → Ctrl+E', ev({ key: 'ArrowRight', metaKey: true }), '\x05'],
    ['Option+Left → ESC b', ev({ key: 'ArrowLeft', altKey: true }), '\x1bb'],
    ['Option+Right → ESC f', ev({ key: 'ArrowRight', altKey: true }), '\x1bf'],
  ]

  it.each(cases)('%s', (_name, event, expected) => {
    expect(resolveTerminalKeySequence(event, true)).toBe(expected)
  })

  it.each(cases)('leaves %s alone outside macOS', (_name, event) => {
    expect(resolveTerminalKeySequence(event, false)).toBeNull()
  })

  it('ignores plain keys (no Cmd/Option modifier)', () => {
    expect(resolveTerminalKeySequence(ev({ key: 'Backspace' }), true)).toBeNull()
    expect(resolveTerminalKeySequence(ev({ key: 'ArrowLeft' }), true)).toBeNull()
  })

  it('does not fire when Ctrl or Shift is also held', () => {
    expect(resolveTerminalKeySequence(ev({ key: 'Backspace', metaKey: true, ctrlKey: true }), true)).toBeNull()
    expect(resolveTerminalKeySequence(ev({ key: 'Backspace', metaKey: true, shiftKey: true }), true)).toBeNull()
  })

  it('does not fire when both Cmd and Option are held (ambiguous)', () => {
    expect(resolveTerminalKeySequence(ev({ key: 'Backspace', metaKey: true, altKey: true }), true)).toBeNull()
  })

  it('leaves forward Delete with Cmd alone (only Option+Delete is mapped)', () => {
    expect(resolveTerminalKeySequence(ev({ key: 'Delete', metaKey: true }), true)).toBeNull()
  })
})

describe('MAC_TERMINAL_KEYMAP table', () => {
  it('has the 7 VS Code-parity chords, each with a non-empty send + label', () => {
    expect(MAC_TERMINAL_KEYMAP).toHaveLength(7)
    expect(MAC_TERMINAL_KEYMAP.every(entry => entry.send.length > 0 && entry.label.length > 0)).toBe(true)
  })
})

// Requirement: REQ-006: On macOS, Command Left and Right shall send line start and end by physical key across layouts.
test.each([
  ['ArrowLeft', '\x01'],
  ['ArrowRight', '\x05'],
])('T-U-27A.6.01 Command %s sends the line editing byte even with a different key label', (code, expected) => {
  const event = { ...ev({ key: 'Unidentified', metaKey: true }), code }
  expect(resolveTerminalKeySequence(event, true)).toBe(expected)
})
