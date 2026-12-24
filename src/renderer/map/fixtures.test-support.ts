import type { MapNodeView, MapSnapshot } from '../../shared/maps'
import type { Actor } from '../../shared/types'
export const mapActors: Actor[] = [{ id: 'agent:one', kind: 'agent', displayName: 'Ada', color: 'blue', createdAt: '' }, { id: 'human:one', kind: 'human', displayName: 'Matt', color: 'teal', createdAt: '' }]
export function node(id: string, parent: string | null = null, overrides: Partial<MapNodeView> = {}): MapNodeView {
  return { id, parent, order: id, title: id, created_at: '2026-09-16T00:00:00Z', updated_at: '2026-09-16T00:00:00Z', archived_at: null, links: [], description: 'A description', comments: [], filename: `${id}.node.md`, version: 'v1', path: `Research › ${id}`, depth: 1, hidden: false, child_count: 0, actor_count: 1, author: 'agent:one', firstUnreadIndex: null, related: [], ...overrides }
}
export function mapSnapshot(nodes = [node('alpha'), node('beta', 'alpha'), node('gamma', 'beta'), node('delta', 'gamma'), node('epsilon', 'delta'), node('zeta'), node('eta', 'epsilon')], overrides: Partial<MapSnapshot> = {}): MapSnapshot {
  return { map: { id: 'map-one', name: 'Research', slug: 'research', owner: 'agent:one', created_by: 'agent:one', created_at: '2026-09-16T00:00:00Z', updated_at: '2026-09-16T00:00:00Z', archived_at: null, visibility: 'workspace', participants: ['agent:one'], path: '/research', class: 'scratch' }, actorCount: 1, history: [], nodes: nodes.map(item => ({ ...item, child_count: nodes.filter(child => child.parent === item.id && !child.hidden).length })), ...overrides }
}
