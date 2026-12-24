import { readFileSync } from 'node:fs'
export function detachedNodes(heap) {
  const meta = heap.snapshot.meta, fields = meta.node_fields, stride = fields.length
  const type = fields.indexOf('type'), name = fields.indexOf('name'), detached = fields.indexOf('detachedness')
  if (type < 0 || name < 0) return { count: null, method: 'unavailable: missing node metadata' }
  let count = 0
  for (let i = 0; i < heap.nodes.length; i += stride) {
    if (meta.node_types[type][heap.nodes[i + type]] !== 'native') continue
    if (detached >= 0 ? heap.nodes[i + detached] === 2 : /^Detached /.test(heap.strings[heap.nodes[i + name]])) count++
  }
  return { count: detached >= 0 || count > 0 ? count : null, method: detached >= 0 ? 'detachedness' : count ? 'Detached native name' : 'unavailable: snapshot has no detachedness field' }
}
export function readDetached(file) { return detachedNodes(JSON.parse(readFileSync(file, 'utf8'))) }
const groupName = node => `${node.type === 'closure' ? '(closure) ' : ''}${node.name || `(${node.type})`}`
export function retainedGroups(heap) {
  const groups = Object.create(null)
  heap.nodes.forEach(node => {
    if (!['object', 'native', 'closure', 'array'].includes(node.type)) return
    const name = groupName(node)
    const group = groups[name] ??= { count: 0, retainedBytes: 0 }
    group.count++
    // Same-constructor dominator subtrees overlap: count their retained union once.
    const visited = new Set([node.id]); let parent = node.dominatorNode, overlapping = false
    while (parent && !visited.has(parent.id)) {
      visited.add(parent.id)
      if (groupName(parent) === name && ['object', 'native', 'closure', 'array'].includes(parent.type)) { overlapping = true; break }
      parent = parent.dominatorNode
    }
    if (!overlapping) group.retainedBytes += node.retainedSize
  })
  return groups
}
export function diffGroups(first, last) {
  return [...new Set([...Object.keys(first), ...Object.keys(last)])].map(constructor => ({
    constructor, startCount: first[constructor]?.count ?? 0, endCount: last[constructor]?.count ?? 0,
    countGrowth: (last[constructor]?.count ?? 0) - (first[constructor]?.count ?? 0),
    retainedGrowthBytes: (last[constructor]?.retainedBytes ?? 0) - (first[constructor]?.retainedBytes ?? 0),
  })).sort((a, b) => b.retainedGrowthBytes - a.retainedGrowthBytes).slice(0, 25)
}
export async function retentionDiff(first, last) {
  const { getFullHeapFromFile } = await import('@memlab/heap-analysis')
  async function groups(file) { return retainedGroups(await getFullHeapFromFile(file)) }
  return diffGroups(await groups(first), await groups(last))
}
