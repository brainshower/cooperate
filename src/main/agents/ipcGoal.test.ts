// Test Plan: pi-agent-panel §4.1.3
import { expect, vi, test } from 'vitest'
const h = vi.hoisted(() => ({ handlers: new Map<string, (...args: any[]) => any>(), authenticate: vi.fn(), set: vi.fn() }))
vi.mock('electron', () => ({ ipcMain: { handle: (name: string, handler: (...args: any[]) => any) => h.handlers.set(name, handler) } }))
vi.mock('../interrupts/ipcInterrupts', () => ({ humanWindowSessionKey: h.authenticate }))
vi.mock('./agentGoalRuntime', () => ({ agentGoal: { setByHuman: h.set } }))
import { registerGoalHandlers } from './ipcGoal'
test('T-U-008 T-U-009 authenticates before forwarding a human goal edit', () => {
  registerGoalHandlers()
  const handler = h.handlers.get('agent:setGoal')!
  handler({}, 'child', 'Goal')
  expect(h.set).toHaveBeenCalledExactlyOnceWith('child', 'Goal')
  h.authenticate.mockImplementationOnce(() => { throw new Error('Not a human window') })
  expect(() => handler({}, 'child', 'Replacement')).toThrow('Not a human window')
  expect(h.set).toHaveBeenCalledTimes(1)
})
