// Terminal input — editing, clipboard and control bytes
// @vitest-environment jsdom
// Test Plan: hotkey-review §4.1.5
// NO-TRACE: Existing Mac editing and clipboard checks.
import { describe, expect, it, test, vi } from 'vitest'
import { makeTerminalKeyEventHandler } from './terminalInput'

describe('custom terminal key write path', () => {
  it('sends macOS editing chords and modified keys through the human write gate once', () => {
    const write = vi.fn<(data: string) => void>()
    const handler = makeTerminalKeyEventHandler({ hasSelection: () => false }, write, { copy: vi.fn<() => void>(), paste: vi.fn<() => void>() }, 'darwin')
    const backspace = new KeyboardEvent('keydown', { key: 'Backspace', metaKey: true, cancelable: true })
    const enter = new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, cancelable: true })
    expect(handler(backspace)).toBe(false)
    expect(handler(enter)).toBe(false)
    expect(write.mock.calls).toStrictEqual([['\x15'], ['\x1b[13;5u']])
    expect(backspace.defaultPrevented).toBe(true)
    expect(enter.defaultPrevented).toBe(true)
  })

  it('handles each macOS clipboard shortcut once and leaves shell and app shortcuts alone', () => {
    const write = vi.fn<(data: string) => void>()
    const clipboard = { copy: vi.fn<() => void>(), paste: vi.fn<() => void>() }
    const handler = makeTerminalKeyEventHandler({ hasSelection: () => true }, write, clipboard, 'darwin')
    for (const key of ['c', 'v']) {
      const event = new KeyboardEvent('keydown', { key, metaKey: true, cancelable: true })
      expect(handler(event)).toBe(false)
      expect(event.defaultPrevented).toBe(true)
      expect(handler(new KeyboardEvent('keyup', { key, metaKey: true }))).toBe(true)
      expect(handler(new KeyboardEvent('keydown', { key, ctrlKey: true }))).toBe(true)
    }
    expect(handler(new KeyboardEvent('keydown', { key: 'f', metaKey: true }))).toBe(true)
    expect(clipboard.copy).toHaveBeenCalledExactlyOnceWith()
    expect(clipboard.paste).toHaveBeenCalledExactlyOnceWith()
    expect(write).not.toHaveBeenCalled()
  })
})

function linuxTerminal() {
  const write = vi.fn<(data: string) => void>()
  const clipboard = { copy: vi.fn<() => void>(), paste: vi.fn<() => void>() }
  const hasSelection = vi.fn<() => boolean>(() => true)
  const handle = makeTerminalKeyEventHandler({ hasSelection }, write, clipboard, 'linux')
  function press(key: string, shiftKey = false) {
    const event = new KeyboardEvent('keydown', { key, ctrlKey: true, shiftKey, cancelable: true })
    return [handle(event), event.defaultPrevented]
  }
  return { write, clipboard, hasSelection, press }
}

// Requirement: REQ-005 AC4. Ctrl+Shift+C and Ctrl+Shift+V shall copy and paste once on Linux.
test('T-U-27A.5.01 uses the terminal clipboard for shifted chords', () => {
  const { press, clipboard, write } = linuxTerminal()
  expect(press('C', true)).toStrictEqual([false, true])
  expect(press('V', true)).toStrictEqual([false, true])
  expect(clipboard.copy).toHaveBeenCalledExactlyOnceWith()
  expect(clipboard.paste).toHaveBeenCalledExactlyOnceWith()
  expect(write).not.toHaveBeenCalled()
})

// Requirement: REQ-005 AC8. Linux shall send plain control bytes to the shell except copy with a selection.
test('T-U-27A.5.02 sends literal-next, interrupt, set-mark and undo without pasting', () => {
  const { press, clipboard, write, hasSelection } = linuxTerminal()
  expect(press('c')).toStrictEqual([false, true])
  expect(clipboard.copy).toHaveBeenCalledExactlyOnceWith()
  expect(write).not.toHaveBeenCalled()
  hasSelection.mockReturnValue(false)
  expect(press('v')).toStrictEqual([false, true])
  expect(press('c')).toStrictEqual([false, true])
  expect(press(' ')).toStrictEqual([false, true])
  expect(press('-')).toStrictEqual([false, true])
  expect(write.mock.calls).toStrictEqual([['\x16'], ['\x03'], ['\x00'], ['\x1f']])
  expect(clipboard.paste).not.toHaveBeenCalled()
})

test('retains Linux Ctrl+Enter encoding alongside shell control bytes', () => {
  const { press, write } = linuxTerminal()
  expect(press('Enter')).toStrictEqual([false, true])
  expect(write).toHaveBeenCalledExactlyOnceWith('\x1b[13;5u')
})
