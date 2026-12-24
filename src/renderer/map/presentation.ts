import type { MapNodeView, MapSnapshot } from '../../shared/maps'
import { t } from '../../shared/i18n'
export const INDENT_STEP = 15
export type Levels = 1 | 2 | 3
export interface MapViewState { root: string | null; levels: Levels; opened: Set<string>; closed: Set<string>; selected: string | null }
export interface PresentedNode { node: MapNodeView; depth: number; chrome: 'section' | 'card' | 'outline'; expanded: boolean }
export function childrenOf(nodes: MapNodeView[], parent: string | null, archived = false) {
  return nodes.filter(node => node.parent === parent && (archived || !node.hidden)).sort((a, b) => a.order < b.order ? -1 : a.order > b.order ? 1 : a.id.localeCompare(b.id))
}
export function ancestors(nodes: MapNodeView[], id: string | null): MapNodeView[] {
  const path: MapNodeView[] = [], visited = new Set<string>()
  while (id && !visited.has(id)) { visited.add(id); const node = nodes.find(node => node.id === id); if (!node) break; path.unshift(node); id = node.parent }
  return path
}
export function presentMap(snapshot: MapSnapshot, view: MapViewState, archived = false): PresentedNode[][] {
  function walk(node: MapNodeView, depth: number): PresentedNode[] {
    const expanded = !view.closed.has(node.id) && (depth < view.levels || view.opened.has(node.id))
    return [{ node, depth, chrome: depth === 1 ? 'section' : depth === 2 ? 'card' : 'outline', expanded }, ...(expanded ? childrenOf(snapshot.nodes, node.id, archived).flatMap(child => walk(child, depth + 1)) : [])]
  }
  return childrenOf(snapshot.nodes, view.root, archived).map(node => walk(node, 1))
}
export function linkRefusal(nodes: MapNodeView[], source: string, target: string): string | undefined {
  if (source === target) return t('boards:map.linkRefusal.self')
  if (ancestors(nodes, source).some(node => node.id === target) || ancestors(nodes, target).some(node => node.id === source)) return t('boards:map.linkRefusal.ancestor')
}
export function ancestorPath(path: string) { return path.split(' › ').slice(0, -1).join(' › ') }

export function foldedAncestorPath(path: string) { const segments = ancestorPath(path).split(' › '); return segments.length > 4 ? [segments[0], '…', ...segments.slice(-2)].join(' › ') : segments.join(' › ') }
