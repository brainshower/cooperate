// @vitest-environment jsdom
import { afterEach, expect, vi, test } from 'vitest'
import { subscribeToInterruptState, useInterruptStore } from './interruptStore'
import type { Interrupt } from '../../shared/types'
let cleanup: (() => void) | undefined
const pending = [{ id: 'durable' }] as Interrupt[]
afterEach(() => { cleanup?.(); cleanup = undefined; useInterruptStore.setState({ pending: [], resolvedIds: [] }) })
test('AUX-4.1.22 subscribes once, projects initial snapshot and broadcasts without resolving locally', async () => {
  let receive!: (snapshot: { pending: Interrupt[]; resolvedIds: string[] }) => void
  const stop = vi.fn(), onInterruptState = vi.fn(callback => { receive = callback; return stop }), interruptState = vi.fn().mockResolvedValue({ pending, resolvedIds: [] })
  Object.assign(globalThis, { window: { electronAPI: { onInterruptState, interruptState } } })
  cleanup = subscribeToInterruptState(); expect(subscribeToInterruptState()).toBe(cleanup); await Promise.resolve()
  expect(onInterruptState).toHaveBeenCalledTimes(1); expect(interruptState).toHaveBeenCalledTimes(1); expect(useInterruptStore.getState().pending).toStrictEqual(pending)
  receive({ pending: [], resolvedIds: ['durable'] }); expect(useInterruptStore.getState()).toStrictEqual({ pending: [], resolvedIds: ['durable'] }); cleanup(); cleanup = undefined; expect(stop).toHaveBeenCalledTimes(1)
})
test('AUX-4.1.23 a delayed initial snapshot cannot resurrect resolved broadcasts or update after teardown', async () => {
  let receive!: (snapshot: { pending: Interrupt[]; resolvedIds: string[] }) => void
  let resolve!: (snapshot: { pending: Interrupt[]; resolvedIds: string[] }) => void
  Object.assign(globalThis, { window: { electronAPI: { onInterruptState: (callback: typeof receive) => { receive = callback; return vi.fn() }, interruptState: () => new Promise(done => { resolve = done }) } } })
  cleanup = subscribeToInterruptState(); receive({ pending: [], resolvedIds: ['durable'] }); resolve({ pending, resolvedIds: [] }); await Promise.resolve(); expect(useInterruptStore.getState()).toStrictEqual({ pending: [], resolvedIds: ['durable'] })
  cleanup(); cleanup = subscribeToInterruptState(); cleanup(); cleanup = undefined; resolve({ pending, resolvedIds: [] }); await Promise.resolve(); receive({ pending, resolvedIds: [] }); expect(useInterruptStore.getState().pending).toStrictEqual([])
})
test('T-I-030 partial failure reports the exact notice and leaves questions pending', async () => {
  const { dismissNeedsYou } = await import('./interruptStore')
  const { useTransientNoticeStore } = await import('../ui/transientNoticeStore')
  const needsYouDismiss = vi.fn().mockResolvedValue({ seen: ['one'], failed: ['two'] })
  Object.assign(globalThis, { window: { electronAPI: { needsYouDismiss } } })
  useInterruptStore.setState({ pending })
  await dismissNeedsYou('panel')
  expect(needsYouDismiss).toHaveBeenCalledExactlyOnceWith('panel')
  expect(useTransientNoticeStore.getState().notice?.text).toBe("Couldn't dismiss 1 of 2")
  expect(useInterruptStore.getState().pending).toStrictEqual(pending)
})
test('T-I-073 seen questions remain readable while alert readers exclude them', async () => {
  const { panelInterrupts, panelNeedsInput } = await import('./interruptStore')
  const { useAppStore } = await import('../stores/appStore')
  useAppStore.setState({ workspaces: [{ id: 'ws', panels: { panel: { id: 'panel', type: 'terminal' } } } as never] })
  const record = { id: 'seen', state: 'pending', workspaceId: 'ws', askerPanelId: 'panel', seenAt: 10 } as Interrupt
  expect(panelInterrupts([record], 'ws', 'panel')).toStrictEqual([record])
  expect(panelNeedsInput([record], 'ws', 'panel')).toBe(false)
  expect(panelNeedsInput([{ ...record, seenAt: undefined }], 'ws', 'panel')).toBe(true)
})
test('T-U-023 detector dismiss suppression lasts through repeated polls and clears on a real state transition', async () => {
  const { useStatusStore } = await import('../stores/statusStore')
  const store = useStatusStore.getState()
  store.setAgentState('ws', 'panel', 'waitingForInput', 'Ada')
  store.suppressNeedsInput('panel')
  store.setAgentState('ws', 'panel', 'waitingForInput', 'Ada')
  expect(useStatusStore.getState().workspaces.ws.terminals.panel.needsInputSuppressed).toBe(true)
  expect(store.isAnimating('ws')).toBe(false)
  store.setAgentState('ws', 'panel', 'running', 'Ada')
  store.setAgentState('ws', 'panel', 'waitingForInput', 'Ada')
  expect(useStatusStore.getState().workspaces.ws.terminals.panel.needsInputSuppressed).toBe(false)
  expect(store.isAnimating('ws')).toBe(true)
  useStatusStore.setState({ workspaces: {} })
})

test.each(['map', 'board'] as const)('%s arrivals stay readable without attention, including beside a real question', async kind => {
  const { panelInterrupts, panelAlertInterrupts, panelNeedsInput } = await import('./interruptStore')
  const { useAppStore } = await import('../stores/appStore')
  useAppStore.setState({ workspaces: [{ id: 'ws', panels: { panel: { id: 'panel', type: kind === 'map' ? 'map' : 'kanban' } } } as never] })
  const arrival: Interrupt = {
    id: 'arrival', workspaceId: 'ws', surfaceId: 'panel',
    actor: { id: 'agent', displayName: 'Ada', kind: 'agent', color: '#123456' },
    source: 'ask_user', reason: 'inform', tier: 'passive', blocking: false,
    reversibility: 'reversible', affordances: {}, createdAt: 1, state: 'pending',
    payload: { message: 'Changes ready', handoffCursor: 'cursor-1', [kind === 'map' ? 'mapId' : 'boardId']: 'store' },
  }
  const question: Interrupt = { ...arrival, id: 'question', reason: 'disambiguate-input', tier: 'active', blocking: true, affordances: { accept: true }, payload: { questions: [{ text: 'Which source?' }] } }
  expect(panelInterrupts([arrival], 'ws', 'panel')).toStrictEqual([arrival])
  expect(panelAlertInterrupts([arrival], 'ws', 'panel')).toStrictEqual([])
  expect(panelNeedsInput([arrival], 'ws', 'panel')).toBe(false)
  expect(panelAlertInterrupts([arrival, question], 'ws', 'panel')).toStrictEqual([question])
  expect(panelNeedsInput([arrival, question], 'ws', 'panel')).toBe(true)
  expect(panelNeedsInput([arrival, { ...question, seenAt: 10 }], 'ws', 'panel')).toBe(false)
  expect(panelNeedsInput([arrival, { ...question, state: 'answered' }], 'ws', 'panel')).toBe(false)
  // Informational records stay quiet regardless of their cursor.
  for (const payload of [{ message: 'Please review' }, { message: 'Please review', handoffCursor: '' }]) {
    expect(panelNeedsInput([{ ...arrival, payload }], 'ws', 'panel')).toBe(false)
  }
})
