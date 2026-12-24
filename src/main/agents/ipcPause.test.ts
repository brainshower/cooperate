// Test Plans: phase-5-multi-agent-research §4.2, pi-agent-panel §4.1.11
import { readFileSync } from 'node:fs'
import { expect, vi, test } from 'vitest'
const h = vi.hoisted(() => ({ handlers: new Map<string, (...args: any[]) => any>(), authorize: vi.fn(), set: vi.fn() }))
vi.mock('electron', () => ({ ipcMain: { handle: (name: string, handler: (...args: any[]) => any) => h.handlers.set(name, handler) } }))
vi.mock('../interrupts/ipcInterrupts', () => ({ humanWindowSessionKey: h.authorize }))
vi.mock('../windowRegistry', () => ({ broadcastToAll: vi.fn() }))
vi.mock('../actorStore', () => ({ actorStore: { listActors: () => [{ id: 'agent', kind: 'agent', workspaceId: 'ws' }, { id: 'human', kind: 'human', workspaceId: 'ws' }] } }))
vi.mock('../../agent/main/codingManager', () => ({ codingManager: { subscribeWorkerEvents: () => () => {}, getLifecycle: vi.fn() } }))
vi.mock('./pauseStore', () => ({ pauseStore: { set: h.set, state: () => ({ workspace: false, teams: [], actors: ['agent'] }), subscribe: () => () => {} } }))
import { registerPauseHandlers } from './ipcPause'
test('T-U-5.2.18 pause:set authenticates a human window before mutation and stores no pause state on disk', () => {
  const off = registerPauseHandlers()
  const handler = h.handlers.get('pause:set')!
  const event = { sender: {} }; const request = { workspaceId: 'ws', scope: 'workspace', paused: true }
  handler(event, request)
  expect(h.authorize).toHaveBeenCalledWith(event)
  expect(h.set).toHaveBeenCalledExactlyOnceWith('ws', 'workspace', true)
  h.authorize.mockImplementationOnce(() => { throw new Error('Not a human window') })
  expect(() => handler(event, request)).toThrow('Not a human window')
  expect(h.set).toHaveBeenCalledTimes(1)
  const source = readFileSync(new URL('./pauseStore.ts', import.meta.url), 'utf8')
  expect(source).not.toMatch(/(?:node:fs|settingsFile|jsonStateFile|writeFile|persist)/)
  off()
})

test('T-U-025 authenticates actor pause, rejects invalid targets, and returns actor scopes', () => {
  h.set.mockClear(); const off = registerPauseHandlers(); const handler = h.handlers.get('pause:set')!
  const request = { workspaceId: 'ws', scope: { actor: 'agent' }, paused: true }
  expect(handler({}, request).actors).toStrictEqual(['agent'])
  expect(h.set).toHaveBeenCalledExactlyOnceWith('ws', { actor: 'agent' }, true)
  h.authorize.mockImplementationOnce(() => { throw Error('Not a human window') })
  expect(() => handler({}, request)).toThrow('Not a human window')
  for (const actor of ['', 'missing', 'human']) expect(() => handler({}, { ...request, scope: { actor } })).toThrow('Invalid pause actor')
  expect(() => handler({}, { ...request, workspaceId: 'other' })).toThrow('Invalid pause actor')
  expect(h.set).toHaveBeenCalledTimes(1); off()
})
