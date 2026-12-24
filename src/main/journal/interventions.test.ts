// Test Plan: optimization-capture §4.2.9
import { expect, test } from 'vitest'
import type { Interrupt, PanelWriteHistoryRecord, WindowPanelInfo } from '../../shared/types'
import { interruptJournalEvent, panelOwnershipEvent } from './interventions'

test('T-U-24.1.30 records human answers, declines, dismissals and tool decisions without responses', () => {
  const at = Date.parse('2026-12-11T12:00:00Z')
  const asker = { id: 'agent-fixture', displayName: 'Fixture agent', kind: 'agent' as const, color: '#777' }
  const base: Interrupt = {
    id: 'fixture', actor: asker, workspaceId: 'workspace', askerPanelId: 'chat-panel', source: 'ask_user',
    reason: 'question', blocking: true, reversibility: 'reversible', tier: 'active',
    affordances: {}, payload: { questions: [{ text: 'Private question fixture' }] },
    createdAt: at - 245, resolvedAt: at, state: 'answered', resolution: 'accept',
    answeredBy: 'human:fixture', answer: { text: 'Private answer fixture' }
  }
  const events = [
    interruptJournalEvent(base),
    interruptJournalEvent({ ...base, state: 'declined', resolution: 'decline' }),
    interruptJournalEvent({ ...base, state: 'cancelled', resolution: 'cancel', cancelledBy: 'human' }),
    interruptJournalEvent({ ...base, state: 'cancelled', resolution: 'cancel', cancelledBy: 'stop' }),
    interruptJournalEvent({ ...base, state: 'expired', resolution: 'timeout', answeredBy: undefined })
  ]
  expect(events.map(event => event && [event.kind, event.data])).toStrictEqual([
    ['user.ask.answer', { waitedMs: 245 }],
    ['user.ask.decline', { waitedMs: 245 }],
    ['user.ask.dismiss', { waitedMs: 245 }],
    undefined,
    undefined
  ])
  expect(events[0]).toMatchObject({ panel: 'chat-panel', ws: 'workspace', actor: asker.id, srcTs: new Date(at).toISOString() })
  const approval: Interrupt = { ...base, reason: 'authorize', source: 'external-tool', payload: {
    toolApproval: { toolId: 'connector-fixture', service: 'Fixture', action: 'act', group: 'changes', catchAll: false, callerKind: 'agent', items: [] }
  } }
  expect(interruptJournalEvent(approval)).toMatchObject({ kind: 'user.approval', data: { tool: 'connector-fixture', decision: 'allowed' } })
  expect(interruptJournalEvent({ ...approval, resolution: 'decline' })).toMatchObject({ kind: 'user.approval', data: { tool: 'connector-fixture', decision: 'refused' } })
  expect(JSON.stringify(events)).not.toContain('Private')
})

test('T-I-24.1.10 captures actual transfers with both principals and no panel content', () => {
  const panel = { workspaceId: 'workspace', panelId: 'panel', type: 'terminal' } as WindowPanelInfo
  const transfer: PanelWriteHistoryRecord = {
    kind: 'ownership-change', action: 'take-over', actorId: 'human-fixture', previousOwner: 'agent-fixture', nextOwner: 'human-fixture',
    delegatedFrom: null, targetId: 'panel', targetKind: 'panel', timestamp: '2026-12-11T12:00:00.000Z'
  }
  expect(panelOwnershipEvent(panel, transfer, 'spn_fixture')).toStrictEqual({
    kind: 'panel.takeover', ws: 'workspace', panel: 'panel', actor: 'human-fixture', parent: 'spn_fixture', srcTs: transfer.timestamp,
    data: { type: 'terminal', from: 'agent-fixture', by: 'human-fixture' },
  })
  expect(panelOwnershipEvent(panel, { ...transfer, action: 'returned', actorId: 'agent-fixture', previousOwner: 'human-fixture', nextOwner: 'agent-fixture' }))
    .toMatchObject({ kind: 'panel.release', actor: 'human-fixture', data: { to: 'agent-fixture' } })
  expect(panelOwnershipEvent(panel, { ...transfer, action: 'rename', kind: undefined })).toBeUndefined()
})
