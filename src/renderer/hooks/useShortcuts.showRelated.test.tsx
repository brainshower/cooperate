// Show Agent Activity — consume the first press and held repeats on text surfaces.
// Test Plan: window-relations §4.1.3

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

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
import { act } from 'react'
import { useShortcuts } from './useShortcuts'
import { useSettingsStore } from '../stores/settingsStore'
import { detectShortcutPlatform } from '../../shared/types'
import { useAppStore } from '../stores/appStore'
import { useActivePanelStore } from '../lib/activePanel'
import { computeTerminalHasFocus } from './useShortcuts'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function Harness(): null {
  useShortcuts()
  return null
}

let container: HTMLDivElement
let root: Root

/** The host platform's default Show Related chord as a KeyboardEvent init. */
function relatedChord(repeat: boolean): KeyboardEventInit & { key: string } {
  const platform = detectShortcutPlatform()
  return platform === 'darwin'
    ? { key: 'r', metaKey: true, ctrlKey: true, repeat }
    : { key: 'r', ctrlKey: true, altKey: true, repeat }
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
  vi.unstubAllGlobals()
})

describe('useShortcuts — held Show Related chord', () => {
  // Requirement: REQ-003. The activity key shall consume repeats in both terminal and editor inputs.
  it.each(['darwin', 'linux'].flatMap(platform => ['inputarea', 'xterm-helper-textarea'].map(target => ({ platform, target }))))('T-U-010 $platform $target consumes first press and repeats', ({ platform, target }) => {
    vi.stubGlobal('location', { search: `?platform=${platform}` })
    // The terminal case must enter the state useShortcuts reads,
    // a focused terminal panel, not only carry xterm's textarea class.
    const terminal = target === 'xterm-helper-textarea'
    useAppStore.setState({ selectedWorkspaceId: 'ws', workspaces: [{ id: 'ws', name: 'ws', rootPath: '/ws', panels: {
      term: { id: 'term', type: 'terminal', title: 'Terminal', isDirty: false },
      edit: { id: 'edit', type: 'editor', title: 'Editor', isDirty: false },
    } }] } as never)
    useActivePanelStore.setState({ activePanelId: terminal ? 'term' : 'edit' })
    expect(computeTerminalHasFocus()).toBe(terminal)
    const input = document.createElement('textarea')
    input.className = target
    container.appendChild(input)
    input.focus()
    const delivered = vi.fn()
    input.addEventListener('keydown', delivered)
    const first = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...relatedChord(false) })
    act(() => { input.dispatchEvent(first) })
    expect(first.defaultPrevented).toBe(true)
    expect(runAction).toHaveBeenCalledTimes(1)
    expect(runAction).toHaveBeenCalledWith('showRelated', undefined)

    for (let i = 0; i < 3; i += 1) {
      const held = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...relatedChord(true) })
      act(() => { input.dispatchEvent(held) })
      // The repeat leaks to no surface (INV-07) …
      expect(held.defaultPrevented).toBe(true)
    }
    expect(delivered).not.toHaveBeenCalled()
    // … and toggles nothing more.
    expect(runAction).toHaveBeenCalledTimes(1)

    // An unmodified key is untouched by this branch.
    const other = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'r', repeat: true })
    act(() => { document.dispatchEvent(other) })
    expect(other.defaultPrevented).toBe(false)
  })
})
