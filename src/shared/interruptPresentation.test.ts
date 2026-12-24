import { describe, expect, it, test } from 'vitest'
import type { Interrupt } from './types'
import { hasSharedAnswer, interruptPresentationPanel } from './interruptPresentation'
const record = (patch: Partial<Interrupt> = {}): Interrupt => ({ id: 'q', actor: { id: 'joe', displayName: 'Joe', kind: 'agent', color: '#123' }, workspaceId: 'w', source: 'ask_user', reason: 'disambiguate-input', state: 'pending', blocking: true, reversibility: 'reversible', tier: 'active', affordances: { accept: true }, payload: { questions: [{ text: 'Which?' }] }, createdAt: 1, askerPanelId: 'chat', ...patch })
describe('presentation window', () => {
  it.each(['board', 'map', 'browser', 'editor', 'document', 'terminal'])('T-U-066 presents %s questions on the concerned window', surfaceId => {
    expect(interruptPresentationPanel(record({ surfaceId }), () => true)).toBe(surfaceId)
  })
  it('T-U-066 uses the asker for its own work and panel for a claim return', () => {
    expect(interruptPresentationPanel(record(), () => true)).toBe('chat')
    expect(interruptPresentationPanel(record({ reason: 'claim-return-request', surfaceId: 'browser' }), () => true)).toBe('browser')
  })
  it('T-U-067 falls back only when the concerned window is closed, never to two windows', () => {
    const q = record({ surfaceId: 'board' })
    expect(interruptPresentationPanel(q, id => id === 'chat')).toBe('chat')
    expect(interruptPresentationPanel(q, () => false)).toBeUndefined()
    expect(interruptPresentationPanel(q, () => true)).toBe('board')
  })
  it('T-I-098 includes acquire and excludes passive terminal and inform records', () => {
    expect(hasSharedAnswer(record({ reason: 'acquire' }))).toBe(true)
    expect(hasSharedAnswer(record({ source: 'terminal-hook' }))).toBe(false)
    expect(hasSharedAnswer(record({ reason: 'inform' }))).toBe(false)
  })
})

test('T-U-066 card and resource identity select the concerned board/map, preferring the focused copy', () => {
  const panels = [
    { panelId: 'board-copy', boardId: 'b', workspaceId: 'w' },
    { panelId: 'board-active', boardId: 'b', workspaceId: 'w', focused: true },
    { panelId: 'map', mapId: 'm', workspaceId: 'w' },
  ]
  expect(interruptPresentationPanel(record({ workspaceId: 'w', sourceBoardId: 'b' }), () => true, panels)).toBe('board-active')
  expect(interruptPresentationPanel(record({ workspaceId: 'w', payload: { boardId: 'b', boardName: 'Board' } }), () => true, panels)).toBe('board-active')
  expect(interruptPresentationPanel(record({ workspaceId: 'w', payload: { mapId: 'm', mapName: 'Map' } }), () => true, panels)).toBe('map')
})

// Requirement: REQ-043: When an agent requests terminal ownership, its chat shall present the request.
test('T-U-15.6.01 a terminal ownership request follows its asker across windows', () => {
  const terminal = { panelId: 'build', workspaceId: 'w', type: 'terminal' as const }
  const request = record({
    actor: { ...record().actor, id: 'cate-agent:w:chat' },
    source: 'cate-ask', reason: 'claim-return-request', surfaceId: terminal.panelId,
    payload: { panelId: terminal.panelId },
  })
  expect(interruptPresentationPanel(request, () => true, [terminal])).toBe('chat')
  expect(interruptPresentationPanel(request, id => id === terminal.panelId, [terminal])).toBe(terminal.panelId)
})
