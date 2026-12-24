import { expect } from 'vitest'
import type { MapHistoryAction } from '../../shared/maps'
import { mapOps } from './mapOps'
import { operationFixture, human, agent } from './operationFixtures'
import { readJournal } from '../nodes/cursor'
import { dismissHandoff } from '../nodes/release'
export type MapFixture = Awaited<ReturnType<typeof operationFixture>>
export const mapHistoryCases: Array<[MapHistoryAction, (f: MapFixture) => Promise<unknown>, (f: MapFixture) => Record<string, unknown>]> = [
  ['map-created', async () => {}, () => ({})],
  ['node-created', async () => {}, f => ({ node: f.a })],
  ['node-edited', f => mapOps.edit(human, f.store, { id: f.a, body: 'New' }), f => ({ node: f.a, fields: ['body'] })],
  ['node-moved', f => mapOps.move(human, f.store, { id: f.a, parent: f.b }), f => ({ node: f.a, from: null, to: f.b, order: expect.any(String) })],
  ['node-reordered', f => mapOps.move(human, f.store, { id: f.a, parent: null, after: f.b }), f => ({ node: f.a, order: expect.any(String) })],
  ['node-linked', f => mapOps.link(human, f.store, { a: f.a, b: f.b, note: 'Note' }), f => ({ a: f.a, b: f.b, note: 'Note' })],
  ['node-unlinked', async f => { await mapOps.link(human, f.store, { a: f.a, b: f.b }); await mapOps.unlink(human, f.store, { a: f.a, b: f.b }) }, f => ({ a: f.a, b: f.b })],
  ['comment-removed', async f => { const added = await mapOps.comment(human, f.store, { id: f.a, text: 'Finding' }); await mapOps.uncomment(human, f.store, { id: f.a, index: 0, timestamp: added.node!.comments[0].timestamp }) }, f => ({ node: f.a, index: 0, timestamp: expect.any(String) })],
  ['comment-added', f => mapOps.comment(human, f.store, { id: f.a, text: 'Note' }), f => ({ node: f.a, index: 0 })],
  ['node-archived', f => mapOps.archive(human, f.store, { id: f.a }), f => ({ node: f.a })],
  ['node-restored', async f => { await mapOps.archive(human, f.store, { id: f.a }); await mapOps.restore(human, f.store, { id: f.a }) }, f => ({ node: f.a })],
  ['node-deleted', f => mapOps.delete(human, f.store, { id: f.child }), f => ({ node: f.child })],
  ['map-relocated', f => mapOps.relocate(human, f.store, { map: f.map, path: 'moved' }), () => ({ from: 'research', to: 'moved', visibility: 'workspace' })],
  ['map-renamed', f => mapOps.rename(human, f.store, { map: f.map, name: 'New' }), () => ({ from: 'Research', to: 'New' })],
  ['map-settings-changed', f => mapOps.settings(human, f.store, { map: f.map, visibility: 'private' }), () => ({ fields: ['visibility'] })],
  ['participant-added', f => mapOps.invite(human, f.store, { map: f.map, actor: agent.actor.id }), () => ({ participant: agent.actor.id })],
  ['participant-removed', async f => { await mapOps.invite(human, f.store, { map: f.map, actor: agent.actor.id }); await mapOps.remove(human, f.store, { map: f.map, actor: agent.actor.id }) }, () => ({ participant: agent.actor.id })],
  ['handoff-released', f => mapOps.release(human, { ...f.store, handoff: { actor: id => ({ id, kind: 'agent' }), spawn: async () => agent.actor.id, wakeActor: async () => {} } }, { map: f.map }), () => ({ marker: expect.any(String), to: human.actor.id })],
  ['handoff-dismissed', async f => {
    const found = f.store.resolveMap(f.map)
    const { cursor } = (await readJournal(found.folder)).at(-1)!
    await dismissHandoff(found.folder, human.actor.id, cursor, entry => found.appendEvent(entry))
  }, () => ({ after: expect.any(String), through: expect.any(String) })],
  ['seen', async f => { const { cursor } = await mapOps.changes(human, f.store, { map: f.map }); await mapOps.seen(human, f.store, { map: f.map, id: cursor }) }, () => ({ marker: expect.any(String), by: human.actor.id })],
  ['handoff-applied', f => mapOps.apply(human, f.store, { map: f.map, ops: [{ op: 'edit', id: f.a, body: 'Batch' }] }), () => ({ marker: expect.any(String), by: human.actor.id, ops: 1 })],
]
// REQ049: the handoff producers are exercised above.
export const reservedMapHistory = {} satisfies Partial<Record<MapHistoryAction, Record<string, unknown>>>
