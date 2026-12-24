// Test Plan: phase-5-multi-agent-research §4.1
import { afterEach, expect, vi, test } from 'vitest'

const mocks = vi.hoisted(() => ({ handle: vi.fn(), authorize: vi.fn(), broadcast: vi.fn() }))
vi.mock('electron', () => ({ ipcMain: { handle: mocks.handle } }))
vi.mock('../interrupts/ipcInterrupts', () => ({ humanWindowSessionKey: mocks.authorize }))
vi.mock('../windowRegistry', () => ({ broadcastToAll: mocks.broadcast }))
import { registerLockHandlers } from './ipcLocks'
import { getWorkspaceLockStore } from './lockStore'

let stop: (() => void) | undefined
afterEach(() => { stop?.(); vi.clearAllMocks() })

test('T-U-5.1.03 publishes lock state across windows and authenticates snapshot reads', () => {
  stop = registerLockHandlers()
  const handler = mocks.handle.mock.calls.find(([channel]) => channel === 'lock:state')![1]
  const store = getWorkspaceLockStore('ipc-lock-test')
  const holder = { actorId: 'agent:a:one', sessionKey: 'ipc-test' }
  const lock = store.acquire('card:one', holder)
  expect(mocks.broadcast).toHaveBeenLastCalledWith('lock:state', { workspaceId: 'ipc-lock-test', locks: [lock] })
  const event = { sender: {} }
  expect(handler(event, 'ipc-lock-test')).toStrictEqual([lock])
  expect(mocks.authorize).toHaveBeenCalledWith(event)
  mocks.authorize.mockImplementationOnce(() => { throw new Error('Not a human window') })
  expect(() => handler(event, 'ipc-lock-test')).toThrow('Not a human window')
  expect(() => handler(event, 7)).toThrow('Invalid workspace id')
  store.releaseWhere(entry => entry.sessionKey === holder.sessionKey)
  expect(mocks.broadcast).toHaveBeenLastCalledWith('lock:state', { workspaceId: 'ipc-lock-test', locks: [] })
})
