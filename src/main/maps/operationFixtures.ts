import fs from 'fs/promises'
import path from 'path'
import { createWorkspaceMapStore } from './mapRegistry'
import { mapOps } from './mapOps'
import { timestamp } from './testFixtures'
import { makeTestTemp } from '../../test/testTempFolder'
// eslint-disable-next-line messages/no-hardcoded-message -- this test fixture names a sample actor
export const human = { actor: { id: 'human:matt', kind: 'human' as const, displayName: 'Matt' }, sessionKey: 'human:window' }
// eslint-disable-next-line messages/no-hardcoded-message -- this test fixture names a sample actor
export const agent = { actor: { id: 'agent:pi:reader', kind: 'agent' as const, displayName: 'Reader' }, sessionKey: 'reader' }
export async function operationFixture() {
  const root = makeTestTemp('map-ops-')
  const store = createWorkspaceMapStore({ workspaceId: 'ws', workspacePath: root, clock: () => Date.parse(timestamp), logger: { warn() {}, error() {} } }); await store.load()
  const map = (await mapOps.create(human, store, { name: 'Research', at: 'research' })).map.id
  // eslint-disable-next-line messages/no-hardcoded-message -- this test fixture names a sample node
  const a = (await mapOps.add(human, store, { map, parent: null, title: 'Alpha' })).node!.id
  // eslint-disable-next-line messages/no-hardcoded-message -- this test fixture names a sample node
  const b = (await mapOps.add(human, store, { map, parent: null, title: 'Beta' })).node!.id
  // eslint-disable-next-line messages/no-hardcoded-message -- this test fixture names a sample node
  const child = (await mapOps.add(human, store, { map, parent: a, title: 'Child' })).node!.id
  const found = store.resolveMap(map)
  const bytes = async () => Object.fromEntries(await Promise.all((await fs.readdir(found.folder)).filter(name => name.endsWith('.node.md')).map(async name => [name, await fs.readFile(path.join(found.folder, name), 'utf8') ])))
  return { root, store, map, a, b, child, found, bytes, close: async () => { await store.close(); await fs.rm(root, { recursive: true, force: true }) } }
}
