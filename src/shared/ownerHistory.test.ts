import { expect, test } from 'vitest'
import { ownerHistory } from './ownerHistory'
import type { Actor } from './types'
const actors = ['Matt', 'Joe', 'Scout', 'Reader'].map((id, i) => ({ id, displayName: id, kind: i ? 'agent' : 'human', color: '#123456', createdAt: '', ...(i > 1 ? { parentActorId: 'Joe' } : {}) })) as Actor[]
test('T-U-016 recorded transfers and release have ownership wording, newest first capped at 20', () => {
  expect(ownerHistory([{ actor: 'system:cate', action: 'map-settings-changed', via: 'worker-finished', from: 'Scout', to: 'Joe', ts: '2026-10-01' }, { actor: 'Matt', action: 'handoff-released', previousOwner: 'Matt', delivery: 'sent', to: 'Scout', ts: '2026-10-02' }], actors).map(row => row.label)).toStrictEqual(['New owner Scout (released)', 'Moved to Joe (Scout finished)'])
  expect(ownerHistory(Array.from({ length: 25 }, (_, i) => ({ actor: 'Joe', action: 'participant-added' as const, ts: String(i).padStart(2, '0') })), actors).map(row => row.timestamp)).toStrictEqual(Array.from({ length: 20 }, (_, i) => String(24 - i).padStart(2, '0')))
})

test('ordinary releases are one handoff row; replacement releases have one ownership row', () => {
  const pair = (previousOwner?: string) => ['pending', 'sent'].map(delivery => ({ actor: 'Matt', action: 'handoff-released' as const, to: 'Joe', ts: '2026-10-01', delivery, ...(previousOwner ? { previousOwner } : {}) }))
  expect(ownerHistory(pair(), actors).map(row => row.label)).toStrictEqual(['Matt · handoff released'])
  expect(ownerHistory(pair('Scout'), actors).map(row => row.label)).toStrictEqual(['New owner Joe (released)'])
})
test('committed replacement remains visible when wake fails before a sent record', () => {
  expect(ownerHistory([{ actor: 'Matt', action: 'handoff-released', previousOwner: 'Scout', to: 'Joe', delivery: 'pending', through: 'cursor', marker: 'start', ts: '2026-10-01' }], actors).map(row => row.label)).toStrictEqual(['New owner Joe (released)'])
})

test('T-U-014 finish transfer names both owners and legacy claim/release rows are suppressed', () => {
  const panel = { actorId: 'Matt', targetId: 'p', targetKind: 'panel' as const, delegatedFrom: null, timestamp: '2026-10-04', previousOwner: 'Scout', nextOwner: 'Matt' }
  expect(ownerHistory([{ ...panel, action: 'transferred' }, { ...panel, action: 'claimed' }, { ...panel, action: 'released' }], actors).map(row => row.label)).toStrictEqual(['Moved to Matt (Scout finished)'])
})
