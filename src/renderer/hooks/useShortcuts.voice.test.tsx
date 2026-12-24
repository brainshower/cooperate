// Voice shortcuts — dispatch and key suppression across editable surfaces
// Test Plan: voice-interface §4.2.1

import { test, expect, beforeEach, afterEach, vi } from 'vitest'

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

// Requirement: REQ-010. Voice keys shall fire once and prevent typing in the focused surface.
test.each(['canvas','input','textarea','monaco','terminal'])('T-U-045 voice keys fire once and prevent typing on %s', surface => {
  const el = document.createElement(surface === 'input' ? 'input' : surface === 'canvas' ? 'div' : 'textarea')
  if (surface === 'monaco') el.className = 'inputarea'
  if (surface === 'terminal') el.className = 'xterm-helper-textarea'
  container.appendChild(el); el.focus()
  for (const [key,action] of [['v','voiceNew'],['v','voiceContinue'],['a','dictate']]) {
    runAction.mockClear()
    for (const repeat of [false,true,true]) {
      const event = new KeyboardEvent('keydown',{key,repeat,shiftKey:action === 'voiceContinue',bubbles:true,cancelable:true,
        ...(detectShortcutPlatform() === 'darwin' ? {metaKey:true,ctrlKey:true}:{ctrlKey:true,altKey:true})})
      act(() => el.dispatchEvent(event))
      expect(event.defaultPrevented).toBe(true)
    }
    expect(runAction).toHaveBeenCalledExactlyOnceWith(action,undefined)
  }
})
