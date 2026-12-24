// Test Plan: phase-5-multi-agent-research §4.3
import fs from 'node:fs'
import path from 'node:path'
import { expect, vi, test } from 'vitest'
vi.mock('electron', () => ({ app: { getPath: () => '/tmp' } }))
vi.mock('../logger', () => ({ default: { error: vi.fn(), warn: vi.fn() } }))
import { startRecordNotificationDelivery } from '../ipc/notifications'
import { createInterruptStore } from './interruptStore'
import { makeTestTemp } from '../../test/testTempFolder'

test('T-U-5.3.07 durably suppresses passive records during another agent work and logs every suppression', () => {
  const dir = makeTestTemp('suppression-')
  let working = true
  const actor = { id: 'one', displayName: 'One', kind: 'agent' as const, color: '#123456' }
  const store = createInterruptStore({ userData: dir,
    isOtherAgentWorking: (workspaceId, actorId) => working && workspaceId === 'w' && actorId === 'one',
    validateAcquire: () => ({ surfaceId: 'browser', site: 'example.com' }),
  })
  const showNotification = vi.fn()
  const stop = startRecordNotificationDelivery(store, { notificationsEnabled: () => true,
    showNotification, revealInterrupt: vi.fn(), hasFocusedWindow: () => false })
  try {
    const notify = store.create({ actor, workspaceId: 'w', source: 'notify', reason: 'inform', payload: { message: 'Done' } })
    const stalled = store.create({ actor, workspaceId: 'w', source: 'system', reason: 'stalled', payload: { message: 'Idle', cardId: 'card', boardId: 'board', idleMinutes: 5 } })
    expect(showNotification).not.toHaveBeenCalled()
    const acquire = store.create({ actor, workspaceId: 'w', source: 'cate-ask', reason: 'acquire', surfaceId: 'browser', payload: { message: 'Login' } })
    expect(showNotification).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ action: { type: 'revealInterrupt', interruptId: acquire.id } }))
    const active = store.create({ actor, workspaceId: 'w', source: 'cate-ask', payload: { message: 'Which?' } })
    expect(notify.suppressed).toBe(true); expect(stalled.suppressed).toBe(true)
    expect(acquire.suppressed).toBeUndefined(); expect(active.suppressed).toBeUndefined()
    working = false
    const later = store.create({ actor, workspaceId: 'w', source: 'notify', reason: 'inform', payload: { message: 'Later' } })
    expect(later.suppressed).toBeUndefined()
    expect(store.get(notify.id)?.suppressed).toBe(true)
    const log = fs.readFileSync(path.join(dir, 'agent/interrupts.log.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
    expect(log.filter(entry => entry.event === 'suppressed').map(entry => entry.id)).toStrictEqual([notify.id, stalled.id])
  } finally { stop(); store.dispose(); fs.rmSync(dir, { recursive: true, force: true }) }
})
