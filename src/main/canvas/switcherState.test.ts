// Phase 13 REQ-009.3 — the per-host switcher-open flag and its IPC handler.
// Test Plan: canvas-keyboard-navigation §4.2.2
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi, test } from 'vitest'

const { ipcHandlers, windows } = vi.hoisted(() => ({
  ipcHandlers: {} as Record<string, (event: unknown, ...args: unknown[]) => void>,
  windows: { valid: true, focus: vi.fn(), hostFocus: vi.fn() },
}))
vi.mock('electron', () => ({ ipcMain: { on: (channel: string, cb: (event: unknown, ...args: unknown[]) => void) => { ipcHandlers[channel] = cb } } }))
vi.mock('../windowRegistry', () => ({ windowFromEvent: () => (windows.valid ? { id: 1, focus: windows.focus, webContents: { focus: windows.hostFocus } } : undefined) }))

import { CANVAS_CLAIM_KEYBOARD, CANVAS_SWITCHER_STATE } from '../../shared/ipc-channels'
import { isSwitcherOpen, resetSwitcherState, setSwitcherOpen } from './switcherState'
import { registerSwitcherHandlers } from './switcherIpc'

afterEach(() => { resetSwitcherState(); windows.valid = true; vi.clearAllMocks() })

describe('switcherState', () => {
  it('T-U-024 setSwitcherOpen / isSwitcherOpen work per host, and the flag clears when the host is destroyed', () => {
    expect(isSwitcherOpen(7)).toBe(false)
    expect(isSwitcherOpen(undefined)).toBe(false)
    setSwitcherOpen(7, true)
    expect(isSwitcherOpen(7)).toBe(true)
    expect(isSwitcherOpen(8)).toBe(false)
    setSwitcherOpen(8, true)
    setSwitcherOpen(7, false)
    expect(isSwitcherOpen(7)).toBe(false)
    expect(isSwitcherOpen(8)).toBe(true)

    // The IPC handler sets the sender's flag and hooks its destruction once.
    registerSwitcherHandlers()
    const handler = ipcHandlers[CANVAS_SWITCHER_STATE]
    expect(handler).toBeTypeOf('function')
    const destroyed: Array<() => void> = []
    const sender = { id: 42, on: vi.fn(), once: (event: string, cb: () => void) => { if (event === 'destroyed') destroyed.push(cb) } }
    handler({ sender }, true)
    expect(isSwitcherOpen(42)).toBe(true)
    handler({ sender }, true)
    handler({ sender }, false)
    expect(isSwitcherOpen(42)).toBe(false)
    handler({ sender }, true)
    expect(destroyed).toHaveLength(1)
    destroyed[0]()
    expect(isSwitcherOpen(42)).toBe(false)

    // A sender that is not a registered Cate window is ignored.
    windows.valid = false
    handler({ sender: { id: 99, once: vi.fn() } }, true)
    expect(isSwitcherOpen(99)).toBe(false)
  })
})

test('CANVAS_CLAIM_KEYBOARD focuses only the event sender', () => {
  registerSwitcherHandlers()
  const claim = ipcHandlers[CANVAS_CLAIM_KEYBOARD]
  const sender = { id: 41, focus: vi.fn() }
  const other = { id: 42, focus: vi.fn() }
  claim({ sender })
  expect(sender.focus).toHaveBeenCalledTimes(1)
  expect(other.focus).not.toHaveBeenCalled()
  claim({ sender: other })
  expect(sender.focus).toHaveBeenCalledTimes(1)
  expect(other.focus).toHaveBeenCalledTimes(1)
  expect(windows.focus).not.toHaveBeenCalled()
  expect(windows.hostFocus).not.toHaveBeenCalled()
})

test('CANVAS_CLAIM_KEYBOARD ignores a sender with no registered window', () => {
  registerSwitcherHandlers()
  windows.valid = false
  const sender = { id: 99, focus: vi.fn() }
  ipcHandlers[CANVAS_CLAIM_KEYBOARD]({ sender })
  expect(sender.focus).not.toHaveBeenCalled()
  expect(windows.focus).not.toHaveBeenCalled()
  expect(windows.hostFocus).not.toHaveBeenCalled()
})

test('T-U-024 clears after crash and main-frame navigation, including repeated reloads, but not subframes', () => {
  registerSwitcherHandlers()
  const sender = Object.assign(new EventEmitter(), { id: 77 })
  const report = ipcHandlers[CANVAS_SWITCHER_STATE]
  report({ sender }, true)
  sender.emit('render-process-gone', {}, { reason: 'crashed' })
  expect(isSwitcherOpen(77)).toBe(false)
  for (let i = 0; i < 2; i++) {
    report({ sender }, true)
    sender.emit('did-start-navigation', {}, 'about:blank', false, false)
    expect(isSwitcherOpen(77)).toBe(true)
    sender.emit('did-start-navigation', {}, 'file:///index.html', false, true)
    expect(isSwitcherOpen(77)).toBe(false)
  }
})
