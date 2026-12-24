// Test Plans: phase-5-multi-agent-research §4.2, pi-agent-panel §4.1.11
import { expect, vi, test } from 'vitest'
vi.mock('../actorStore', () => ({ actorStore: { getActor: vi.fn(), listActors: () => [], subscribe: vi.fn() } }))
import { createPauseStore, pauseBlocksMethod, MAP_ACCESS } from './pauseStore'
import type { Actor } from '../../shared/types'
const actor = (id: string) => ({ id, kind: id === 'human' ? 'human' : 'agent', workspaceId: 'ws' }) as Actor
test('T-U-5.2.18 workspace and team flags are independent, human exempt, session-local', () => {
  const deps = { actor, root: () => 'lead' }; const store = createPauseStore(deps)
  store.set('ws', { team: 'lead' }, true); store.set('ws', 'workspace', true)
  expect(store.isPaused('worker')).toBe(true); expect(store.isPaused('human')).toBe(false)
  store.set('ws', 'workspace', false); expect(store.isPaused('worker')).toBe(true)
  store.set('ws', { team: 'lead' }, false); expect(store.isPaused('worker')).toBe(false)
  store.set('ws', 'workspace', true); expect(createPauseStore(deps).isPaused('worker')).toBe(false)
})
test('T-U-5.2.18 blocks writes and navigation but allows reads and all Interrupt operations', () => {
  for (const method of ['cate.ui.notify','cate.board.move','cate.board.assign','cate.lock.acquire','cate.agent.spawn','cate.panel.claim','cate.panel.close','cate.browser.open','cate.terminal.type','cate.terminal.press','cate.editor.write']) expect(pauseBlocksMethod(method, {}), method).toBe(true)
  for (const method of ['cate.board.list','cate.board.show','cate.board.readCard','cate.lock.list','cate.agent.wait','cate.actor.whoami','cate.terminal.read','cate.ask.create','cate.ask.wait','cate.notify','cate.panel.requestClaim','cate.agent.return']) expect(pauseBlocksMethod(method, {}), method).toBe(false)
  expect(pauseBlocksMethod('cate.browser.readCommand', { command: ['click', '@e1'] })).toBe(true)
})
test('T-U-024 actor pause includes descendants but no siblings and composes with team pause', () => {
  const parents: Record<string, string> = { A: 'P', B: 'P', A1: 'A' }
  const store = createPauseStore({ actor: id => ({ ...actor(id), parentActorId: parents[id] }), root: () => 'P' })
  store.set('ws', { actor: 'A' }, true)
  expect(['P', 'A', 'B', 'A1'].map(id => store.isPaused(id))).toStrictEqual([false, true, false, true])
  expect(store.state('ws').actors).toStrictEqual(['A'])
  store.set('ws', { team: 'P' }, true)
  store.set('ws', { actor: 'A' }, false)
  expect(store.isPaused('A1')).toBe(true)
})

test('T-U-12.D5.05 the to-do board lookup reads; asking for the board may create it, so pause blocks it', () => {
  expect(pauseBlocksMethod('cate.board.todo', { create: false })).toBe(false)
  expect(pauseBlocksMethod('cate.board.todo', {})).toBe(true)
  // Video Support: media state and transcript reads stay available; opening, playing and frames are writes.
  for (const method of ['cate.media.state', 'cate.media.transcript']) expect(pauseBlocksMethod(method, {}), method).toBe(false)
  for (const method of ['cate.media.open', 'cate.media.control', 'cate.media.playRange', 'cate.media.frame']) expect(pauseBlocksMethod(method, {}), method).toBe(true)
})

test('T-U-033 column reorder is a paused write', () => { expect(pauseBlocksMethod('cate.board.columnReorder', {})).toBe(true) })

test('map relocation is explicitly classified as a paused write', () => {
  expect(MAP_ACCESS.relocate).toBe('write')
  expect(pauseBlocksMethod('cate.map.relocate', { map: 'map_123abc', path: 'docs/research' })).toBe(true)
})
