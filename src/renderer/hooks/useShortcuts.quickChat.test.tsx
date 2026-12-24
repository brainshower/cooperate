// useShortcuts — the quick chat key runs from wherever focus is, once per press
// Test Plan: agent-ui-redesign §4.7.5
// runAction is replaced: it opens windows and chats, and this file proves only that the key reaches it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import { useShortcuts } from './useShortcuts'
import { useSettingsStore } from '../stores/settingsStore'
import { detectShortcutPlatform } from '../../shared/types'

const runAction = vi.hoisted(() => vi.fn<(action: string, canvas?: unknown) => Promise<void>>(() => Promise.resolve()))
vi.mock(import('../lib/runAction'), async importOriginal => ({ ...await importOriginal(), runAction }))

function Harness(): null {
  useShortcuts()
  return null
}

function quickChatChord(repeat: boolean): KeyboardEventInit & { key: string } {
  return detectShortcutPlatform() === 'darwin'
    ? { key: 'k', metaKey: true, ctrlKey: true, repeat }
    : { key: 'k', ctrlKey: true, altKey: true, repeat }
}

function textField(): HTMLElement {
  return document.createElement('textarea')
}

function terminalInput(): HTMLElement {
  const helper = document.createElement('textarea')
  helper.className = 'xterm-helper-textarea'
  return helper
}

beforeEach(() => {
  vi.stubGlobal('electronAPI', { onMenuTriggerAction: () => () => {}, onMenuLoadLayout: () => () => {} })
  useSettingsStore.setState({ customShortcuts: {} })
})

afterEach(() => { runAction.mockClear() })

describe('useShortcuts quick chat key', () => {
  // Requirement: REQ-037: The quick chat shortcut shall work wherever focus is inside the window, a text field or a terminal included, and one press, held or not, shall open one quick chat.
  it.skipIf(detectShortcutPlatform() === 'win32').each([
    ['a text field', textField],
    ['a terminal', terminalInput],
  ])('T-U-26.2.27 runs once from %s, and a held key runs it no more', (_, make) => {
    render(<Harness />)
    const target = make()
    document.body.append(target)
    target.focus()
    const first = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...quickChatChord(false) })
    const held = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...quickChatChord(true) })
    target.dispatchEvent(first)
    target.dispatchEvent(held)
    target.remove()
    expect([first.defaultPrevented, held.defaultPrevented]).toStrictEqual([true, true])
    expect(runAction).toHaveBeenCalledExactlyOnceWith('quickChat', undefined)
  })
})
