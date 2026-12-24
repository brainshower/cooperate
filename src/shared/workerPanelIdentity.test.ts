import { expect, test } from 'vitest'
import type { Chat, PanelState, TeamNode, WorkerIdentity } from './types'
import { workerPanelIdentity } from './workerPanelIdentity'
import { matchingNamedPanelIds, matchingPanelIds } from './panels'

const identity: WorkerIdentity = { actorId: 'cate-agent:ws:cate-direct:chat', displayName: 'fact-finder-4', parentActorId: 'parent' }
const chat = { id: 'chat', hostPanelId: 'physical', workerManaged: true, workerIdentity: identity } as Chat
const panel = { id: 'physical', type: 'cateAgent', title: 'Custom notes' } as PanelState
const actor = (displayName = identity.displayName): TeamNode[] => [{ actor: { id: identity.actorId, displayName, kind: 'agent', color: '#123456', createdAt: 'yesterday', parentActorId: 'parent', endedAt: 'yesterday' }, children: [] }]

test('finds a completed worker by its persisted name without a live actor', () => {
  expect(workerPanelIdentity(panel, 'ws', [chat], [])).toStrictEqual(identity)
})
test('recovers legacy Pi identity from ended actors and follows registered renames', () => {
  expect(workerPanelIdentity(panel, 'ws', [{ ...chat, workerIdentity: undefined }], actor('Cate Agent 2')))
    .toStrictEqual({ ...identity, displayName: 'Cate Agent 2' })
  expect(workerPanelIdentity(panel, 'ws', [chat], actor('Renamed'))?.displayName).toBe('Renamed')
})
test('never substitutes arbitrary titles, requested names, or moved worker chats', () => {
  expect(workerPanelIdentity(panel, 'ws', [{ ...chat, hostPanelId: 'elsewhere' }], actor())).toBeUndefined()
  expect(workerPanelIdentity(panel, 'ws', [{ ...chat, workerIdentity: undefined }], [])).toBeUndefined()
})
test('restores terminal identity without activity and follows the original actor after rename', () => {
  const terminal = { ...panel, type: 'terminal', spawnedAgent: true, workerIdentity: identity } as PanelState
  expect(workerPanelIdentity(terminal, 'ws', [], [])).toStrictEqual(identity)
  expect(workerPanelIdentity(terminal, 'ws', [], actor('Renamed'))?.displayName).toBe('Renamed')
})
test('recovers legacy terminal attribution only when actor metadata identifies one worker', () => {
  const terminal = { ...panel, type: 'terminal', spawnedAgent: true, creatorActorId: 'parent', requestedActorName: 'fact-finder-4' } as PanelState
  const nodes = actor().map(node => ({ ...node, actor: { ...node.actor, host: 'terminal' as const, workspaceId: 'ws' } }))
  expect(workerPanelIdentity(terminal, 'ws', [], nodes)).toStrictEqual(identity)
  expect(workerPanelIdentity(terminal, 'ws', [], [...nodes, ...nodes])).toBeUndefined()
  expect(workerPanelIdentity({ ...terminal, spawnedAgent: false }, 'ws', [], nodes)).toBeUndefined()
})
test('resolves worker names case-insensitively before ID prefixes and refuses ambiguity', () => {
  const panels = [{ panelId: 'physical', workerIdentity: identity }, { panelId: 'fact-finder-4-prefix' }]
  expect(matchingPanelIds(panels, 'FACT-FINDER-4')).toStrictEqual(['physical'])
  expect(matchingPanelIds(panels, 'fact-finder-4')).toStrictEqual(['physical'])
  expect(matchingPanelIds([...panels, { panelId: 'duplicate', workerIdentity: identity }], 'fact-finder-4')).toStrictEqual(['physical', 'duplicate'])
})
test('preserves explicit panel-name and exact-ID precedence over worker names', () => {
  const panels = [{ panelId: 'physical', workerIdentity: identity }, { panelId: 'named', name: 'fact-finder-4' }]
  expect(matchingPanelIds(panels, 'fact-finder-4')).toStrictEqual(['named'])
  expect(matchingPanelIds([panels[0], { panelId: 'fact-finder-4' }], 'fact-finder-4')).toStrictEqual(['fact-finder-4'])
  expect(matchingPanelIds(panels, 'phys')).toStrictEqual(['physical'])
  expect(matchingNamedPanelIds(panels, 'phys')).toStrictEqual([])
})
