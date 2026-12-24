import { it, expect } from 'vitest'
import { detachedNodes, retainedGroups, diffGroups } from './heap.mjs'
it('counts detached native nodes from metadata without counting attached nodes', () => {
  const snapshot = { snapshot: { meta: { node_fields: ['type', 'name', 'detachedness'], node_types: [['object', 'native']] } }, nodes: [1, 0, 2, 1, 0, 1, 0, 1, 0], strings: ['HTMLDivElement', 'Object'] }
  expect(detachedNodes(snapshot)).toMatchObject({ count: 1, method: 'detachedness' })
})
it('does not pass unsupported detached-node metadata off as zero', () => {
  expect(detachedNodes({ snapshot: { meta: { node_fields: ['type', 'name'], node_types: [['object', 'native']] } }, nodes: [1, 0], strings: ['HTMLDivElement'] }).count).toBeNull()
})
it('unions retained subtrees per constructor and includes count deltas', () => {
  const parent = { id: 1, type: 'object', name: 'Control', retainedSize: 100, dominatorNode: null }
  const child = { id: 2, type: 'object', name: 'Control', retainedSize: 50, dominatorNode: parent }
  const other = { id: 3, type: 'object', name: 'Other', retainedSize: 20, dominatorNode: child }
  const groups = retainedGroups({ nodes: [parent, child, other] })
  expect(groups.Control).toStrictEqual({ count: 2, retainedBytes: 100 })
  expect(diffGroups({ Control: { count: 1, retainedBytes: 10 } }, groups)[0]).toMatchObject({ constructor: 'Control', countGrowth: 1, retainedGrowthBytes: 90 })
})
it('does not count constructor function closures as instances of that constructor', () => {
  const groups = retainedGroups({ nodes: [{ id: 1, type: 'object', name: 'Control', retainedSize: 100, dominatorNode: null }, { id: 2, type: 'closure', name: 'Control', retainedSize: 50, dominatorNode: null }] })
  expect(groups.Control.count).toBe(1)
  expect(groups['(closure) Control'].count).toBe(1)
})
