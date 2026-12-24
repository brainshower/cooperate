// REQ-025 AC3: the readout open-state report registers the
// sender's `destroyed` cleanup once, however many reports the renderer sends.
import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  listeners: new Map<string, (...args: any[]) => unknown>(),
  registered: true,
}))

vi.mock('electron', () => ({
  ipcMain: {
    on: vi.fn((channel: string, listener: (...args: any[]) => unknown) => h.listeners.set(channel, listener)),
    handle: vi.fn((channel: string, listener: (...args: any[]) => unknown) => h.listeners.set(channel, listener)),
  },
}))
vi.mock('../windowRegistry', () => ({
  windowFromEvent: () => (h.registered ? { id: 1 } : undefined),
  getActiveMainWindow: () => ({ id: 1 }),
  getWindowWorkspaceId: () => 'ws',
  sendToWindow: vi.fn(),
  broadcastToAll: vi.fn(),
}))

import { CONTEXT_READOUT_STATE } from '../../shared/ipc-channels'
import { registerContextHandlers } from './ipc'
import { isReadoutOpen, resetReadoutState } from './readoutState'

class FakeWebContents extends EventEmitter {
  constructor(public readonly id: number) { super() }
}

beforeEach(() => {
  h.listeners.clear()
  h.registered = true
  resetReadoutState()
  registerContextHandlers()
})

describe(CONTEXT_READOUT_STATE, () => {
  it('twenty open-state reports from one sender leave at most one destroyed listener, and destroy clears the open state', () => {
    const handler = h.listeners.get(CONTEXT_READOUT_STATE)!
    expect(handler).toBeTypeOf('function')
    const sender = new FakeWebContents(7)
    for (let report = 0; report < 20; report += 1) handler({ sender }, report % 2 === 0)
    expect(sender.listenerCount('destroyed')).toBeLessThanOrEqual(1)
    handler({ sender }, true)
    expect(isReadoutOpen(7)).toBe(true)
    sender.emit('destroyed')
    expect(isReadoutOpen(7)).toBe(false)
    expect(sender.listenerCount('destroyed')).toBe(0)

    // Each sender gets its own cleanup; an unregistered window is ignored.
    const other = new FakeWebContents(8)
    handler({ sender: other }, true)
    expect(isReadoutOpen(8)).toBe(true)
    expect(other.listenerCount('destroyed')).toBe(1)
    h.registered = false
    const stranger = new FakeWebContents(9)
    handler({ sender: stranger }, true)
    expect(isReadoutOpen(9)).toBe(false)
    expect(stranger.listenerCount('destroyed')).toBe(0)
  })
})
