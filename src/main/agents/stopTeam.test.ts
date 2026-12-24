// Test Plan: phase-5-multi-agent-research §4.2
import { expect, vi, test } from 'vitest'
const production = vi.hoisted(() => ({ choose: vi.fn(async () => ({ response: 1 })), terminate: vi.fn(async () => {}), release: vi.fn(), human: { id: 'human:matt', kind: 'human', displayName: 'Matt' } }))
vi.mock('electron', () => ({ dialog: { showMessageBox: production.choose }, BrowserWindow: { fromWebContents: () => null } }))
vi.mock('../actorStore', () => ({ actorStore: { actorForSession: () => production.human } }))
vi.mock('../interrupts/ipcInterrupts', () => ({ humanWindowSessionKey: () => 'human-window' }))
vi.mock('./termination', () => ({ terminateTeamActor: production.terminate }))
vi.mock('./workerResults', async original => ({ ...await original<typeof import('./workerResults')>(), getWorkerResults: async () => ({ isWaiting: () => true, yieldToHuman: production.release }) }))
import { stopWithTeamChoice, stopPanelWithTeamChoice } from './stopTeam'
test('T-U-5.2.35 Stop on a held wait defaults to leaving workers running', async () => {
  const end = vi.fn(); const stop = vi.fn(async () => 'stopped')
  await expect(stopWithTeamChoice({ waiting: () => true, choose: async () => 'leave', end, stop, releaseWait: vi.fn() })).resolves.toBe('stopped')
  expect(end).not.toHaveBeenCalled(); expect(stop).toHaveBeenCalledOnce()
})
test('T-U-5.2.35 explicit end-team cascades before stopping; ordinary Stop has no prompt', async () => {
  const order: string[] = []
  const choose = vi.fn(async () => 'end' as const)
  const deps = { releaseWait: vi.fn(), waiting: () => true, choose, end: async () => { order.push('end') }, stop: async () => { order.push('stop') } }
  await stopWithTeamChoice(deps); expect(order).toStrictEqual(['end', 'stop'])
  choose.mockClear(); await stopWithTeamChoice({ ...deps, waiting: () => false }); expect(choose).not.toHaveBeenCalled()
})

test('T-U-5.2.34 T-U-5.2.35 Stop releases the host wait before stopping so late results are delivered', async () => {
  const { createWorkerResults } = await import('./workerResults')
  const caller = { actor: { id: 'lead', kind: 'agent' as const, displayName: 'Lead', color: '#123456', createdAt: 'now' }, workspaceId: 'ws', sessionKey: 'lead' }
  const deliver = vi.fn(async () => {})
  const results = createWorkerResults({ actor: () => caller.actor, cards: async () => [], disposition: async () => ({ cardsReleased: [], panelsKept: [] }), persist: () => {}, deliver, escalate: async () => {}, now: Date.now })
  results.registerWorker(caller, { goal: 'Research the assigned sources', role: 'researcher', task: 'Read', taskText: 'Read', host: 'pi', lifetime: 'one-shot', tools: ['read'], grants: [], systemPrompt: 'Rules' }, { actorId: 'worker', displayName: 'Worker', panelId: 'worker' })
  const wait = results.waitForWorkers(caller, ['worker'])
  await stopWithTeamChoice({ waiting: () => results.isWaiting('lead'), choose: async () => 'leave', end: vi.fn(), releaseWait: () => results.yieldToHuman('lead'), stop: async () => { expect(results.isWaiting('lead')).toBe(false) } })
  await expect(wait).resolves.toMatchObject({ pending: true })
  const result = await results.settleWorker('worker')
  expect(deliver).toHaveBeenCalledWith('lead', result)
})

test('T-U-5.2.35 production End team dialog defaults to Leave and passes cascade true before stop', async () => {
  const stop = vi.fn(async () => {})
  await stopPanelWithTeamChoice({ sender: {} } as never, 'panel', { callerForPanel: () => ({ actorId: 'lead', workspaceId: 'ws' }), stop, recordPersonAbort: vi.fn() } as never)
  expect(production.choose).toHaveBeenCalledWith(expect.objectContaining({ buttons: ['Leave workers running', 'End team'], defaultId: 0, cancelId: 0 }))
  expect(production.terminate).toHaveBeenCalledExactlyOnceWith({ actor: production.human, sessionKey: 'human-window', workspaceId: 'ws' }, 'lead', true)
  expect(production.release).toHaveBeenCalledExactlyOnceWith('lead')
  expect(stop).toHaveBeenCalledExactlyOnceWith('panel')
  expect(production.terminate.mock.invocationCallOrder[0]).toBeLessThan(stop.mock.invocationCallOrder[0])
})
