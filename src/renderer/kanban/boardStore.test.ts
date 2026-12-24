// @vitest-environment jsdom
// Test Plan: phase-5-multi-agent-research §4.1
import { afterEach, expect, vi, test } from 'vitest'
import { dispatchBoardOperation, projectBoardState, subscribeToBoardState, useBoardStore } from './boardStore'
import { payload } from './fixtures.test-support'
let stop: (() => void) | undefined
afterEach(() => { stop?.(); stop = undefined; vi.unstubAllGlobals(); useBoardStore.setState({ workspaces: {} }) })
test('T-U-5.1.55 projects broadcasts, does not overwrite them with stale initial state, and cleans up', async () => {
  let receive!: (value: ReturnType<typeof payload>) => void
  let initial!: (value: ReturnType<typeof payload>) => void
  const unsubscribe = vi.fn()
  vi.stubGlobal('electronAPI', {})
  window.electronAPI = { onBoardState: vi.fn(callback => { receive = callback; return unsubscribe }), boardState: vi.fn(() => new Promise(resolve => { initial = resolve })) } as never
  stop = subscribeToBoardState('ws')
  await Promise.resolve(); await Promise.resolve()
  const latest = payload([])
  receive(latest); initial(payload()); await Promise.resolve()
  expect(useBoardStore.getState().workspaces.ws).toStrictEqual(latest)
  receive({ ...payload(), workspaceId: 'other' }); expect(useBoardStore.getState().workspaces.other).toBeUndefined()
  stop(); receive(payload()); expect(unsubscribe).toHaveBeenCalledExactlyOnceWith(); expect(useBoardStore.getState().workspaces.ws).toStrictEqual(latest)
})
test('T-U-5.1.55 replaces complete workspace snapshots and sends every mutation to board:op', async () => {
  const op = vi.fn().mockResolvedValue({ ok: true })
  window.electronAPI = { boardOp: op } as never
  projectBoardState(payload()); projectBoardState({ ...payload(), boards: [] })
  expect(useBoardStore.getState().workspaces.ws.boards).toStrictEqual([])
  const request = { workspaceId: 'ws', operation: 'comment' as const, args: { card: 'c', text: 'finding' } }
  await dispatchBoardOperation(request); expect(op).toHaveBeenCalledExactlyOnceWith(request)
  op.mockResolvedValue({ ok: false, message: 'not-participant' }); await expect(dispatchBoardOperation(request)).rejects.toThrow('not-participant')
})
