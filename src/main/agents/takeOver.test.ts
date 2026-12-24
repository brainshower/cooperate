// Test Plan: phase-5-multi-agent-research §4.2
import fs from 'node:fs'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { createLockStore, type Lock } from '../locks/lockStore'
import { createInterruptStore } from '../interrupts/interruptStore'
import { createTakeOver, takeoverNarrative, consumePanelNotice } from './takeOver'
import { makeTestTemp } from '../../test/testTempFolder'
const human = { id: 'human:matt', kind: 'human' as const, displayName: 'Matt', color: '#fff', createdAt: 'now' }
const agent = { ...human, id: 'agent:codex:one', kind: 'agent' as const, displayName: 'Worker' }
const caller = { actor: agent, workspaceId: 'ws', sessionKey: 'agent-session' }
let dir: string
let locks: ReturnType<typeof createLockStore>
let interrupts: ReturnType<typeof createInterruptStore>
let service: ReturnType<typeof createTakeOver>
let owner: string | null
let ended = false
const warn = vi.fn()
const deliver = vi.fn(async (_actor: string, _text: string) => {})
const wake = vi.fn(async (_actor: string, _text: string) => {})
beforeEach(() => {
  dir = makeTestTemp('takeover-')
  locks = createLockStore(); interrupts = createInterruptStore({ userData: dir }); owner = agent.id
  deliver.mockReset(); wake.mockReset(); warn.mockClear(); ended = false
  service = createTakeOver({ locks: () => locks, actor: id => id === agent.id ? { ...agent, ...(ended ? { endedAt: 'ended' } : {}) } : id === human.id ? human : undefined, human: () => human,
    warn, panel: () => ({ name: 'Sources', type: 'cateAgent' }), interrupts, deliver, wake,
    transfer: (_workspace, panel, expected, next) => { locks.transfer(`panel:${panel}`, expected, next); owner = next.actorId },
  })
})
afterEach(() => { service.dispose(); interrupts.dispose(); locks.releaseWhere(() => true); fs.rmSync(dir, { recursive: true, force: true }) })
test('asks before the first exclusive claim on an existing terminal and only claims after acceptance', async () => {
  service.dispose()
  const claimApprovedTerminal = vi.fn(async (_workspace: string, panelId: string, actorId: string, sessionKey: string) => {
    locks.acquire(`panel:${panelId}`, { actorId, sessionKey })
    return { ok: true }
  })
  service = createTakeOver({ locks: () => locks, actor: id => id === agent.id ? agent : id === human.id ? human : undefined,
    human: () => human, panel: (_workspace, panelId) => panelId === 'terminal' ? { name: 'Build', type: 'terminal' } : undefined,
    interrupts, deliver, wake, warn, claimApprovedTerminal,
    transfer: (_workspace, panel, expected, next) => { locks.transfer(`panel:${panel}`, expected, next) },
  })
  const first = service.requestClaim(caller, 'terminal', 'Run the build in Build')
  expect(service.requestClaim(caller, 'terminal', 'Run it')).toStrictEqual(first)
  expect(locks.list()).toHaveLength(0)
  expect(interrupts.get(first.interruptId)?.payload).toMatchObject({ panelId: 'terminal', initialClaim: true })
  interrupts.resolve(first.interruptId, 'decline')
  expect(claimApprovedTerminal).not.toHaveBeenCalled()
  expect(locks.list()).toHaveLength(0)
  const second = service.requestClaim(caller, 'terminal', 'Run the build in Build')
  interrupts.resolve(second.interruptId, 'accept')
  await vi.waitFor(() => expect(claimApprovedTerminal).toHaveBeenCalledOnce())
  expect(locks.list()[0]).toMatchObject({ holderActorId: agent.id, sessionKey: caller.sessionKey })
  expect(wake).toHaveBeenCalledWith(agent.id, expect.stringContaining('Re-read its screen before input'))
  service.takeOver('ws', 'terminal', 'human:window:7')
  expect(locks.list()[0].holderActorId).toBe(human.id)
  const again = service.requestClaim(caller, 'terminal', 'Continue in Build')
  interrupts.resolve(again.interruptId, 'accept')
  expect(locks.list()[0].holderActorId).toBe(agent.id)
})
test('T-U-5.2.21 transfers to the human once and records a passive pre-resolved notice', () => {
  locks.acquire('panel:p', { actorId: agent.id, sessionKey: caller.sessionKey })
  expect(service.takeOver('ws', 'p', 'human:window:7')).toMatchObject({ changed: true, owner: human.id })
  expect(locks.list()[0]).toMatchObject({ holderActorId: human.id, sessionKey: 'human:window:7' })
  expect(owner).toBe(human.id)
  expect(interrupts.list()[0]).toMatchObject({ source: 'system', reason: 'human-took-over', tier: 'passive', blocking: false, state: 'answered', recipientActorId: agent.id, payload: { panelId: 'p' }, narrative: takeoverNarrative('Sources') })
  expect(interrupts.listPending()).toHaveLength(0)
  service.takeOver('ws', 'p', 'human:window:7'); service.takeOver('ws', 'unclaimed', 'human:window:7')
  expect(interrupts.list()).toHaveLength(1)
  expect(deliver).toHaveBeenCalledExactlyOnceWith(agent.id, takeoverNarrative('Sources'))
})
test('T-U-5.2.23 deduplicates request, transfers back on accept and cancels on release', () => {
  locks.acquire('panel:p', { actorId: human.id, sessionKey: 'human:window:7' })
  const first = service.requestClaim(caller, 'p', 'Need Sources to finish')
  expect(service.requestClaim(caller, 'p', 'Need Sources again')).toStrictEqual(first)
  expect(interrupts.get(first.interruptId)).toMatchObject({ blocking: false, tier: 'active', affordances: { accept: true, decline: true, cancel: true } })
  interrupts.resolve(first.interruptId, 'accept')
  expect(locks.list()[0]).toMatchObject({ holderActorId: agent.id, sessionKey: caller.sessionKey })
  expect(wake).toHaveBeenLastCalledWith(agent.id, expect.stringContaining('cooperate panel messages p'))
  expect(wake).toHaveBeenLastCalledWith(agent.id, expect.stringContaining('Ownership has returned. Continue the original task; the transfer itself is not a request to close the panel.'))
  expect(wake).toHaveBeenLastCalledWith(agent.id, expect.stringContaining('No further human message is needed'))
  const notice = consumePanelNotice('ws', 'p', agent.id)
  expect(notice).toContain('cooperate panel messages p')
  expect(notice).not.toContain('For a close-only request')
  service.takeOver('ws', 'p', 'human:window:7')
  const second = service.requestClaim(caller, 'p', 'Need Sources again')
  locks.forceRelease('panel:p')
  expect(interrupts.get(second.interruptId)).toMatchObject({ state: 'cancelled', cancelledBy: 'human' })
})
test('T-U-5.2.23 decline keeps human ownership and nonhuman-held requests fail', () => {
  expect(() => service.requestClaim(caller, 'p', 'Need it')).toThrow('not held by the human')
  locks.acquire('panel:p', { actorId: human.id, sessionKey: 'human:window:7' })
  const request = service.requestClaim(caller, 'p', 'Need Sources')
  interrupts.resolve(request.interruptId, 'decline')
  expect(wake).toHaveBeenLastCalledWith(agent.id, expect.stringContaining('declined'))
  expect(wake).toHaveBeenLastCalledWith(agent.id, expect.stringContaining('Do not close it'))
  expect(consumePanelNotice('ws', 'p', agent.id)).toContain('declined')
  expect(locks.list()[0].holderActorId).toBe(human.id)
})
test('REQ-036 atomic transfer preserves lock id and never grants a queued waiter', async () => {
  const first = locks.acquire('panel:p', { actorId: agent.id, sessionKey: caller.sessionKey }) as Lock
  const granted = vi.fn()
  const waiting = locks.acquire('panel:p', { actorId: 'waiter', sessionKey: 'waiting' }, { waitSeconds: 30 }) as Promise<Lock>
  const completed = waiting.then(granted)
  const snapshots: Lock[][] = []; locks.subscribe(state => snapshots.push(state))
  locks.transfer('panel:p', { actorId: agent.id, sessionKey: caller.sessionKey }, { actorId: human.id, sessionKey: 'human' })
  await Promise.resolve()
  expect(granted).not.toHaveBeenCalled()
  expect(snapshots).toHaveLength(1)
  expect(snapshots[0][0]).toMatchObject({ id: first.id, holderActorId: human.id })
  locks.release(first.id, { actorId: human.id, sessionKey: 'human' })
  await completed
  expect(granted).toHaveBeenCalledOnce()
})

test.each([false, true])('T-U-5.2.23 stale Give it back logs failure and only notifies a live actor (ended=%s)', isEnded => {
  locks.acquire('panel:p', { actorId: human.id, sessionKey: 'human' })
  const request = service.requestClaim(caller, 'p', 'Need Sources')
  ended = isEnded
  // Simulate a stale snapshot at resolution without firing the cancellation watcher.
  const list = vi.spyOn(locks, 'list').mockReturnValue([])
  interrupts.resolve(request.interruptId, 'accept')
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('could not be transferred'))
  if (isEnded) expect(wake).not.toHaveBeenCalled()
  else expect(wake).toHaveBeenCalledWith(agent.id, expect.stringContaining('could not be transferred'))
  list.mockRestore()
  expect(locks.list()[0].holderActorId).toBe(human.id)
})

test('T-U-5.2.22 human holds two panels with no timed auto-return and restart creates no claims', () => {
  vi.useFakeTimers()
  try {
    locks.acquire('panel:p', { actorId: agent.id, sessionKey: 'worker' })
    locks.acquire('panel:q', { actorId: agent.id, sessionKey: 'worker' })
    service.takeOver('ws', 'p', 'human-window'); service.takeOver('ws', 'q', 'human-window')
    vi.advanceTimersByTime(3600000)
    expect(locks.list().map(lock => lock.holderActorId)).toStrictEqual([human.id, human.id])
    expect(createLockStore().list()).toStrictEqual([])
  } finally { vi.useRealTimers() }
})

test('rejects ended requesters and cannot accept their earlier pending return', () => {
  locks.acquire('panel:p', { actorId: human.id, sessionKey: 'human' })
  const request = service.requestClaim(caller, 'p', 'Need Sources')
  ended = true
  expect(() => service.requestClaim(caller, 'p', 'Need Sources')).toThrow('session ended')
  interrupts.resolve(request.interruptId, 'accept')
  expect(locks.list()[0].holderActorId).toBe(human.id)
})

test('commits ownership before waking and reports failed delivery without undoing the transfer', async () => {
  locks.acquire('panel:p', { actorId: human.id, sessionKey: 'human' })
  wake.mockImplementationOnce(async () => {
    expect(locks.list()[0].holderActorId).toBe(agent.id)
    throw new Error('RPC disconnected')
  })
  const request = service.requestClaim(caller, 'p', 'Read the conversation')
  interrupts.resolve(request.interruptId, 'accept')
  await vi.waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringContaining('RPC disconnected')))
  expect(locks.list()[0].holderActorId).toBe(agent.id)
})

test('reports a transfer exception instead of announcing ownership or losing the resolution', () => {
  locks.acquire('panel:p', { actorId: human.id, sessionKey: 'human' })
  vi.spyOn(locks, 'transfer').mockImplementationOnce(() => { throw new Error('claim changed') })
  const request = service.requestClaim(caller, 'p', 'Resume')
  interrupts.resolve(request.interruptId, 'accept')
  expect(wake).toHaveBeenCalledWith(agent.id, expect.stringContaining('could not be transferred'))
  expect(locks.list()[0].holderActorId).toBe(human.id)
})
test('does not wake an ended requester on decline', () => {
  locks.acquire('panel:p', { actorId: human.id, sessionKey: 'human' })
  const request = service.requestClaim(caller, 'p', 'Resume')
  ended = true
  interrupts.resolve(request.interruptId, 'decline')
  expect(wake).not.toHaveBeenCalled()
})
