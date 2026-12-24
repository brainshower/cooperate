import { beforeEach, expect, vi, test } from 'vitest'
import type { Interrupt } from '../../shared/types'
import { applySharedDraft, presentAnswer, reconcileAnswers, updateAnswer, useAnswerSessions } from './answerSessions'
const q = (id: string, createdAt: number, patch: Partial<Interrupt> = {}): Interrupt => ({ id, createdAt, actor: { id, displayName: id, kind: 'agent', color: '#123' }, workspaceId: 'w', source: 'ask_user', reason: 'disambiguate-input', state: 'pending', blocking: true, reversibility: 'reversible', tier: 'active', affordances: { accept: true }, payload: { questions: [{ text: 'Question?' }] }, ...patch })
beforeEach(() => useAnswerSessions.setState({ sessions: [] }))
test('T-U-071 stores arrival-ordered groups together and keeps drafts across snapshot gaps and host changes', () => {
  presentAnswer(q('b', 2), 'w:board'); presentAnswer(q('a', 1), 'w:board')
  expect(useAnswerSessions.getState().sessions.map(s => s.record.id)).toStrictEqual(['a', 'b'])
  expect(useAnswerSessions.getState().sessions.every(s => !('active' in s) && !('hidden' in s))).toBe(true)
  const draft = { selected: [['A']], texts: ['note'], modelTouched: false }
  updateAnswer('a', { draft }); reconcileAnswers([], [])
  presentAnswer(q('a', 1), 'w:chat')
  expect(useAnswerSessions.getState().sessions.find(s => s.record.id === 'a')).toMatchObject({ host: 'w:chat', draft })
  presentAnswer(q('child', 3, { mergedInto: 'b' }), 'w:board')
  expect(useAnswerSessions.getState().sessions).toHaveLength(2)
})
test('T-U-076 retains a stopped group with a draft, removes empty and restarted groups', () => {
  const a = q('a', 1), b = q('b', 2)
  presentAnswer(a, 'w:board'); presentAnswer(b, 'w:board')
  updateAnswer('a', { draft: { selected: [[]], texts: ['keep me'], modelTouched: false } })
  reconcileAnswers([{ ...a, state: 'expired', resolution: 'timeout' }, { ...b, state: 'expired', resolution: 'timeout' }], ['a', 'b'])
  expect(useAnswerSessions.getState().sessions.map(s => s.record.id)).toStrictEqual(['a'])
  reconcileAnswers([{ ...a, state: 'cancelled', cancelledBy: 'restart' }], ['a'])
  expect(useAnswerSessions.getState().sessions).toHaveLength(0)
})

test('T-U-071 delayed draft echoes never roll back newer local typing', async () => {
  const completions: Array<() => void> = []
  vi.stubGlobal('window', { electronAPI: { interruptDraft: () => new Promise<void>(resolve => completions.push(resolve)) } })
  try {
    presentAnswer(q('a', 1), 'w:board')
    const first = { selected: [[]], texts: ['a'], modelTouched: false }
    const latest = { ...first, texts: ['ab'] }
    updateAnswer('a', { draft: first }); updateAnswer('a', { draft: latest })
    applySharedDraft('a', first)
    expect(useAnswerSessions.getState().sessions[0].draft).toStrictEqual(latest)
    completions[0](); await Promise.resolve(); await Promise.resolve()
    applySharedDraft('a', first)
    expect(useAnswerSessions.getState().sessions[0].draft).toStrictEqual(latest)
    completions[1](); await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
    const remote = { ...first, texts: ['remote edit'] }
    applySharedDraft('a', remote)
    expect(useAnswerSessions.getState().sessions[0].draft).toStrictEqual(remote)
  } finally { vi.unstubAllGlobals() }
})
