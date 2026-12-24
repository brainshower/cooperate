import { beforeEach, expect, vi, test } from 'vitest'
import type { Actor } from '../../shared/types'
import type { ChatEvent, EventMessage } from '../../shared/chatEvents'
import type { CodingManager } from '../../agent/main/codingManager'

const f = vi.hoisted(() => ({ actors: new Map<string, Actor>(), rows: [] as EventMessage[], native: '', handle: vi.fn(), onEnded: vi.fn() }))
vi.mock('electron', () => ({ ipcMain: { handle: f.handle, removeHandler: vi.fn() } }))
vi.mock('../actorStore', () => ({ actorStore: {
  getActor: (id: string) => f.actors.get(id), listActors: () => [...f.actors.values()], onActorEnded: f.onEnded,
  updateMetadata: (id: string, patch: Partial<Actor>) => f.actors.set(id, { ...f.actors.get(id)!, ...patch }),
} }))
vi.mock('../../agent/main/codingManager', () => ({ codingManager: {} }))
vi.mock('../../agent/main/authManager', () => ({ authManager: { listProviders: async () => [] } }))
vi.mock('../../agent/main/chatEvents', () => ({
  readChatEvents: async () => f.rows.map(row => JSON.stringify({ id: row.id, data: row.event })).join('\n'), updateChatEvent: vi.fn(),
}))
vi.mock('../runtime/runtimeManager', () => ({ runtimes: { resolve: () => ({ file: { readFile: async () => f.native } }) } }))
vi.mock('../windowRegistry', () => ({ broadcastToAll: vi.fn() }))
vi.mock('../interrupts/ipcInterrupts', () => ({ humanWindowSessionKey: vi.fn() }))
vi.mock('./chatEventRecording', () => ({ closedOutcome: (outcome?: string) => outcome ?? 'incomplete' }))
import { finalStats, persistActorStats, registerStatsHandlers } from './statsRuntime'
const id = 'cate-agent:ws:chat'
function manager() {
  return { getSessionStats: vi.fn(async () => null), appendActorChatEvent: vi.fn(async (_id: string, event: ChatEvent) => {
    const row: EventMessage = { type: 'event', id: String(f.rows.length), event }; f.rows.push(row); return row
  }) } as unknown as CodingManager
}
const native = (prompt: string) => [
  { type: 'message', id: prompt, message: { role: 'user' } },
  { type: 'message', id: `reply-${prompt}`, message: { role: 'assistant', usage: { input: 7, output: 3, cacheRead: 2, cacheWrite: 1 } } },
].map(row => JSON.stringify(row)).join('\n')
beforeEach(() => {
  f.actors.clear(); f.rows = []; f.native = native('prompt-1'); vi.clearAllMocks()
  f.actors.set(id, { id, kind: 'agent', host: 'pi', color: 'blue', displayName: 'Agent', createdAt: '2026-11-03T10:00:00Z', workspaceId: 'ws', chatSessionFile: '/session.jsonl' })
})
test('saves complete totals silently over repeated cleanup/restart cycles and does not subscribe to generic actor ends', async () => {
  registerStatsHandlers()
  expect(f.onEnded).not.toHaveBeenCalled()
  for (let cycle = 0; cycle < 4; cycle++) {
    await persistActorStats(id, manager())
    expect(f.actors.get(id)?.finalStats?.tokens?.total).toBe(13)
    expect(f.actors.get(id)?.usage?.total).toBe(13)
    expect(f.rows).toStrictEqual([])
  }
})
test('deduplicates concurrent endings and a fresh service after restart, then records a new prompt even with unchanged tokens', async () => {
  const first = manager()
  const [a, b] = await Promise.all([
    finalStats(id, { cause: 'assignment-ended' }, 'done', first), finalStats(id, { cause: 'window-closed' }, 'stopped', first),
  ])
  expect(a?.id).toBe(b?.id)
  expect(f.rows).toHaveLength(1)
  expect(f.rows[0].event).toMatchObject({ trigger: 'final', outcome: 'done', ending: { cause: 'assignment-ended', workKey: '/session.jsonl:prompt-1' } })
  expect((await finalStats(id, { cause: 'terminated' }, 'stopped', manager()))?.id).toBe(a?.id)
  expect(f.rows).toHaveLength(1)
  f.native = native('prompt-2')
  await finalStats(id, { cause: 'process-exited' }, 'failed', manager())
  expect(f.rows).toHaveLength(2)
  expect(f.rows[1].event).toMatchObject({ ending: { cause: 'process-exited', workKey: '/session.jsonl:prompt-2' }, previous: { tokens: 13 } })
})
test('does not publish a summary for a launch failure without a native prompt', async () => {
  f.native = ''
  await expect(finalStats(id, { cause: 'process-exited' }, 'failed', manager())).resolves.toBeUndefined()
  expect(f.rows).toStrictEqual([])
})
