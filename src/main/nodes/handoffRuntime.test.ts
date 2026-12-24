// Test Plan: map-panel §4.3.8
import fs from 'fs/promises'
import { beforeEach, afterEach, expect, vi, test } from 'vitest'
const state = vi.hoisted(() => ({
  actor: { id: 'agent:pi:owner', kind: 'agent', displayName: 'Owner', color: '#000000', createdAt: '' },
  human: { id: 'human:matt', kind: 'human', displayName: 'Matt', color: '#000000', createdAt: '' },
  panels: [] as Array<{ workspaceId: string; focused: boolean; mapId?: string; boardId?: string }>,
  interrupts: undefined as ReturnType<typeof import('../interrupts/interruptStore').createInterruptStore> | undefined,
}))
vi.mock('../actorStore', () => ({ actorStore: { actorForSession: () => state.human, getActor: (id: string) => id === state.human.id ? state.human : state.actor } }))
vi.mock('../windowPanels', () => ({ getWindowPanels: () => state.panels }))
vi.mock('../interrupts/ipcInterrupts', () => ({ getInterruptStore: () => state.interrupts }))
import { createInterruptStore } from '../interrupts/interruptStore'
import { clearHandoffArrival, informArrival } from './handoffRuntime'
import { appendHistory } from './history'
import { makeTestTemp } from '../../test/testTempFolder'
let folder: string
beforeEach(async () => { folder = makeTestTemp('arrival-'); state.panels = []; state.interrupts = createInterruptStore({ userData: folder, resolveSourceCard: () => 'assigned-card' }); state.interrupts.load() })
afterEach(async () => { state.interrupts?.dispose(); await fs.rm(folder, { recursive: true, force: true }) })
test.each(['map', 'board'] as const)('T-U-5B.3.45 T-U-5B.3.46 T-U-5B.3.47 %s arrival joins existing pending list as passive inform', async kind => {
  const config = { id: folder, name: 'Research', owner: state.actor.id }
  state.interrupts!.create({ actor: state.actor as never, workspaceId: 'ws', source: 'ask_user', reason: 'inform', payload: { message: 'Earlier' }, affordances: {} })
  await appendHistory(folder, { actor: state.actor.id, action: 'comment-added', [kind === 'map' ? 'node' : 'card']: 'one' })
  await appendHistory(folder, { actor: state.actor.id, action: 'comment-added', [kind === 'map' ? 'node' : 'card']: 'two' })
  await informArrival('ws', kind, folder, config, state.actor.id)
  const pending = state.interrupts!.listPending()
  expect(pending).toHaveLength(2)
  expect(pending.at(-1)).toMatchObject({ reason: 'inform', tier: 'passive', blocking: false, payload: { message: 'Research: 2 changes ready to review' } })
  expect(pending.at(-1)?.sourceCard).toBeUndefined()
  await informArrival('ws', kind, folder, config, state.actor.id)
  expect(state.interrupts!.listPending()).toHaveLength(2)
  const payload = pending.at(-1)!.payload
  expect('handoffCursor' in payload).toBe(true)
  if (!('handoffCursor' in payload) || !payload.handoffCursor) throw new Error('Missing arrival cursor')
  await clearHandoffArrival('another-workspace', kind, config.id, payload.handoffCursor)
  expect(state.interrupts!.listPending()).toHaveLength(2)
  await clearHandoffArrival('ws', kind, config.id, payload.handoffCursor)
  expect(state.interrupts!.listPending().map(record => record.payload)).toStrictEqual([{ message: 'Earlier' }])
})
test('T-U-5B.3.48 human mutations and focused arrivals raise nothing', async () => {
  const config = { id: folder, name: 'Research', owner: state.actor.id }
  await appendHistory(folder, { actor: state.human.id, action: 'comment-added', node: 'one' })
  await informArrival('ws', 'map', folder, config, state.human.id)
  expect(state.interrupts!.listPending()).toStrictEqual([])
  state.panels = [{ workspaceId: 'ws', mapId: folder, focused: true }]
  await appendHistory(folder, { actor: state.actor.id, action: 'comment-added', node: 'one' })
  await informArrival('ws', 'map', folder, config, state.actor.id)
  expect(state.interrupts!.listPending()).toStrictEqual([])
})

test.each(['map', 'board'] as const)('marking %s changes seen leaves its question unanswered and unseen', async kind => {
  const config = { id: folder, name: 'Research', owner: state.actor.id }
  const question = state.interrupts!.create({ actor: state.actor as never, workspaceId: 'ws', source: 'ask_user', reason: 'disambiguate-input', payload: { questions: [{ text: 'Which source?' }] } })
  await appendHistory(folder, { actor: state.actor.id, action: 'comment-added', [kind === 'map' ? 'node' : 'card']: 'one' })
  await informArrival('ws', kind, folder, config, state.actor.id)
  const arrival = state.interrupts!.listPending().find(record => record.reason === 'inform')!
  if (!('handoffCursor' in arrival.payload) || !arrival.payload.handoffCursor) throw new Error('Missing arrival cursor')
  await clearHandoffArrival('ws', kind, config.id, arrival.payload.handoffCursor)
  expect(state.interrupts!.listPending()).toStrictEqual([question])
  expect(question.state).toBe('pending')
  expect(question.seenAt).toBeUndefined()
})
