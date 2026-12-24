// Test Plan: phase-5-multi-agent-research §4.3
import fs from 'node:fs/promises'
import path from 'node:path'
import { afterEach, expect, vi, test } from 'vitest'
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
vi.mock('../logger', () => ({ default: { error: vi.fn(), warn: vi.fn() } }))
import { createWorkspaceBoardStore } from './boardRegistry'
import { createLockStore } from '../locks/lockStore'
import { startRecordNotificationDelivery } from '../ipc/notifications'
import { createInterruptStore } from '../interrupts/interruptStore'
import { connectBoardInterrupts } from './boardInterrupts'
import { readHistory } from './history'
import { boardOps } from './boardOps'
import { observeStalled, stalledIdleMinutes } from './stalled'
import type { Actor } from '../../shared/types'
import { makeTestTemp, testTempFolder } from '../../test/testTempFolder'

const actor = { id: 'agent:pi:alice', kind: 'agent', displayName: 'Alice', color: '#123456' } as Actor
const caller = { actor, sessionKey: 'alice' }
afterEach(() => vi.useRealTimers())
test('T-U-5.3.01 evaluates writes and 30s ticks, excludes nonworking actors, and records once per activity episode', async () => {
  const root = makeTestTemp('stalled-')
  let time = Date.parse('2026-09-15T00:00:00Z')
  const store = createWorkspaceBoardStore({ workspaceId: 'ws', workspacePath: root, locks: createLockStore(), clock: () => time })
  const interrupts = createInterruptStore({ userData: root, now: () => time })
  const showOsNotification = vi.fn()
  const stopNotifications = startRecordNotificationDelivery(interrupts, { notificationsEnabled: () => true, showNotification: showOsNotification, revealInterrupt: vi.fn() })
  await store.load()
  const board = (await boardOps.create(caller, store, { name: 'Research' })).board!
  const card = (await boardOps.add(caller, store, { board: board.id, title: 'Read sources', assign: actor.id })).card!
  const links = connectBoardInterrupts(interrupts, { workspace: async () => store, human: () => ({ actor: { id: 'human:one', kind: 'human', displayName: 'Human' }, sessionKey: 'human' }), logger: console })
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  let state = 'working'
  const publish = vi.fn()
  let monitor = observeStalled({ store, actor: () => actor, isWorking: a => !a.endedAt && state === 'working', interrupts, publish, now: () => time })
  try {
    const initialPublishes = publish.mock.calls.length
    vi.advanceTimersByTime(30_000)
    expect(publish).toHaveBeenCalledTimes(initialPublishes + 1)
    vi.advanceTimersByTime(30_000)
    expect(publish).toHaveBeenCalledTimes(initialPublishes + 2)
    time += 4 * 60_000; vi.advanceTimersByTime(30_000)
    expect(interrupts.list()).toHaveLength(0)
    time += 2 * 60_000
    for (const excluded of ['waiting', 'settled', 'ended']) {
      state = excluded; vi.advanceTimersByTime(30_000); expect(interrupts.list()).toHaveLength(0)
    }
    state = 'working'; vi.advanceTimersByTime(30_000)
    expect(interrupts.list()).toHaveLength(1)
    expect(interrupts.list()[0]).toMatchObject({ source: 'system', reason: 'stalled', tier: 'passive', blocking: false, affordances: {}, state: 'answered', sourceCard: card.id,
      payload: { message: 'Alice has had no activity on "Read sources" for 6 min', boardId: board.id, cardId: card.id, idleMinutes: 6 }, narrative: 'Alice has had no activity on "Read sources" for 6 min' })
    await links.flush()
    const observed = await store.resolveCard(card.id).readCard(card.id)
    expect(observed.last_activity_at).toBe(card.last_activity_at)
    expect(observed.linked_interrupts).toStrictEqual([interrupts.list()[0].id])
    expect(observed.comments[0].author).toBe('system:cate')
    expect(observed.comments[0].text).toBe('Observed inactivity: Alice has had no activity on "Read sources" for 6 min')
    const history = await readHistory(store.resolveBoard(board.id).folder)
    expect(history.filter(event => event.interrupt === interrupts.list()[0].id).map(event => event.action)).toStrictEqual(['interrupt-raised', 'interrupt-resolved'])
    vi.advanceTimersByTime(90_000); expect(interrupts.list()).toHaveLength(1)
    monitor.dispose()
    monitor = observeStalled({ store, actor: () => actor, isWorking: () => true, interrupts, publish, now: () => time })
    expect(interrupts.list()).toHaveLength(1)
    time += 1
    await boardOps.comment(caller, store, { card: card.id, text: 'Progress' })
    expect(stalledIdleMinutes(store.resolveCard(card.id).read().cards[0], false, 5, true, time)).toBeUndefined()
    time += 5 * 60_000
    await boardOps.rename(caller, store, { board: board.id, name: 'Research updated' })
    expect(interrupts.list()).toHaveLength(2)
    expect(interrupts.listPending()).toStrictEqual([])
    expect(showOsNotification).not.toHaveBeenCalled()
    const log = (await fs.readFile(path.join(root, 'agent', 'interrupts.log.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(log.filter(entry => entry.event === 'created' && entry.reason === 'stalled')).toHaveLength(2)
    expect(log.some(entry => entry.event === 'notified')).toBe(false)
    const lifecycleSource = await fs.readFile(path.resolve('src/agent/main/agentLifecycle.ts'), 'utf8')
    expect(lifecycleSource.split('export type CateAgentLifecycleState =')[1].split('\n')[0]).not.toContain('stalled')
    expect(publish).toHaveBeenCalled()
  } finally { monitor.dispose(); await links.flush(); links.dispose(); stopNotifications(); interrupts.dispose(); await store.close(); await fs.rm(root, { recursive: true, force: true }) }
})

test('failed stalled persistence is logged, retries later, continues other cards, and disposes its timer', async () => {
  const root = await fs.mkdtemp(path.join(testTempFolder(), 'stalled-failure-'))
  const logger = { warn: vi.fn(), error: vi.fn() }
  const store = createWorkspaceBoardStore({ workspaceId: 'ws', workspacePath: root, locks: createLockStore(), logger })
  await store.load()
  const board = (await boardOps.create(caller, store, { name: 'Research' })).board!
  await boardOps.add(caller, store, { board: board.id, title: 'First', assign: actor.id })
  await boardOps.add(caller, store, { board: board.id, title: 'Second', assign: actor.id })
  const fail = () => { throw new Error('Disk unavailable') }
  const create = vi.fn().mockImplementationOnce(fail).mockReturnValueOnce({}).mockImplementationOnce(fail).mockImplementationOnce(fail).mockReturnValue({})
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const monitor = observeStalled({ store, actor: () => actor, isWorking: () => true,
    interrupts: { create, list: () => [] }, publish: vi.fn(), now: () => Date.now() + 6 * 60_000 })
  try {
    expect(create).toHaveBeenCalledTimes(2)
    expect(logger.error).toHaveBeenCalledWith('Could not record stalled card', expect.any(String), expect.any(Error))
    expect(() => vi.advanceTimersByTime(30_000)).not.toThrow()
    expect(create).toHaveBeenCalledTimes(3)
    await expect(boardOps.rename(caller, store, { board: board.id, name: 'Renamed' })).resolves.toHaveProperty('ok', true)
    expect(create).toHaveBeenCalledTimes(4)
    vi.advanceTimersByTime(30_000); expect(create).toHaveBeenCalledTimes(5)
    monitor.dispose(); vi.advanceTimersByTime(60_000)
    expect(create).toHaveBeenCalledTimes(5)
  } finally { monitor.dispose(); await store.close(); await fs.rm(root, { recursive: true, force: true }) }
})

test('publishes despite a throwing actor lookup and evaluates later cards', async () => {
  const root = await fs.mkdtemp(path.join(testTempFolder(), 'stalled-lookup-'))
  const logger = { warn: vi.fn(), error: vi.fn() }
  const store = createWorkspaceBoardStore({ workspaceId: 'ws', workspacePath: root, locks: createLockStore(), logger })
  const interrupts = createInterruptStore({ userData: root })
  await store.load()
  const board = (await boardOps.create(caller, store, { name: 'Research' })).board!
  await boardOps.add(caller, store, { board: board.id, title: 'First', assign: actor.id })
  const second = (await boardOps.add(caller, store, { board: board.id, title: 'Second', assign: actor.id })).card!
  const lookup = vi.fn().mockImplementationOnce(() => { throw new Error('Lifecycle unavailable') }).mockReturnValue(actor)
  const publish = vi.fn()
  const monitor = observeStalled({ store, actor: lookup, isWorking: () => true, interrupts, publish, now: () => Date.now() + 6 * 60_000 })
  try {
    expect(publish).toHaveBeenCalledOnce()
    expect(interrupts.list().map(record => record.sourceCard)).toStrictEqual([second.id])
    vi.spyOn(store, 'list').mockImplementation(() => { throw new Error('Board unavailable') })
    monitor.evaluate()
    expect(publish).toHaveBeenCalledTimes(2)
  } finally { monitor.dispose(); interrupts.dispose(); await store.close(); await fs.rm(root, { recursive: true, force: true }) }
})
