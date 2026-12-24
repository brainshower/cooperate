// =============================================================================
// useShortcuts — context chord auto-repeat (REQ-023 AC1, INV-07).
//
// A held readout chord fires the action once. Every keydown of the chord —
// the first press and each auto-repeat — is default-prevented and stopped, so
// the focused surface (Monaco, xterm, a page) never sees the repeats either.
// =============================================================================

import { describe, it, expect, beforeEach, afterEach, vi, test } from 'vitest'

vi.mock('../lib/terminal/terminalRegistry', () => ({
  terminalRegistry: { release: vi.fn(), setPendingTransfer: vi.fn() },
}))
vi.mock('../lib/logger', () => ({
  default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() },
}))
const runAction = vi.hoisted(() => vi.fn(() => Promise.resolve()))
vi.mock('../lib/runAction', () => ({ runAction, ensureWorkspaceFolder: vi.fn() }))

import * as React from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react-dom/test-utils'
import { Section } from '../../agent/renderer/sections/Section'
import { isHandToolActive, useUIStore } from '../stores/uiStore'
import { useShortcuts } from './useShortcuts'
import { useSettingsStore } from '../stores/settingsStore'
import { detectShortcutPlatform } from '../../shared/types'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function Harness(): null {
  useShortcuts()
  return null
}

let container: HTMLDivElement
let root: Root

/** The host platform's default readout chord as a KeyboardEvent init. */
function readoutChord(repeat: boolean): KeyboardEventInit & { key: string } {
  const platform = detectShortcutPlatform()
  return platform === 'darwin'
    ? { key: 'e', metaKey: true, ctrlKey: true, repeat }
    : { key: 'e', ctrlKey: true, altKey: true, repeat }
}

beforeEach(() => {
  ;(window as unknown as { electronAPI: unknown }).electronAPI = {
    onMenuTriggerAction: () => () => {},
    onMenuLoadLayout: () => () => {},
  }
  useSettingsStore.setState({ customShortcuts: {} })
  runAction.mockClear()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => { root.render(<Harness />) })
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
})

describe('useShortcuts — held context chord', () => {
  it.skipIf(detectShortcutPlatform() === 'win32')('T-U-041 runs the action once and prevents the first press and every auto-repeat', () => {
    const first = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...readoutChord(false) })
    act(() => { document.dispatchEvent(first) })
    expect(first.defaultPrevented).toBe(true)
    expect(runAction).toHaveBeenCalledTimes(1)
    expect(runAction).toHaveBeenCalledWith('contextReadout', undefined)

    for (let i = 0; i < 3; i += 1) {
      const held = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...readoutChord(true) })
      act(() => { document.dispatchEvent(held) })
      // The repeat leaks to no surface (INV-07) …
      expect(held.defaultPrevented).toBe(true)
    }
    // … and captures nothing more.
    expect(runAction).toHaveBeenCalledTimes(1)

    // A chord that is not a context binding is untouched by this branch.
    const other = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'e', repeat: true })
    act(() => { document.dispatchEvent(other) })
    expect(other.defaultPrevented).toBe(false)
  })
})

test('T-I-016 Space on an overview section toggles only that section', () => {
  useUIStore.setState({ activeTool: 'select' })
  act(() => root.render(<><Harness /><div data-cate-agent-host="panel"><Section kind="files" title="Files" count={1}><span>file</span></Section></div></>))
  const button = container.querySelector('button')!
  const before = button.getAttribute('aria-expanded')
  button.focus()
  act(() => { button.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true })) })
  expect(button.getAttribute('aria-expanded')).not.toBe(before)
  expect(isHandToolActive(useUIStore.getState())).toBe(false)
})

test.each(['body', 'button', 'tab'])('T-I-016 holding Space temporarily activates Hand from %s outside the Pi host', target => {
  useUIStore.setState({ activeTool: 'select' })
  act(() => root.render(<><Harness /><button role={target === 'tab' ? 'tab' : undefined}>Canvas control</button></>))
  const element = target === 'body' ? document.body : container.querySelector('button')!
  element.focus()
  const down = new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true })
  act(() => { element.dispatchEvent(down) })
  expect(isHandToolActive(useUIStore.getState())).toBe(true)
  expect(down.defaultPrevented).toBe(true)
  act(() => { element.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', code: 'Space', bubbles: true })) })
  expect(isHandToolActive(useUIStore.getState())).toBe(false)
})
