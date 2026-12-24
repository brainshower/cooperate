// =============================================================================
// map contributor — map → node → … → node (REQ-011, REQ-004).
// The selection is read through the map panel memory's view cell; the
// ancestor chain is the breadcrumb already on screen, root first.
// =============================================================================

import type { MapSnapshot } from '../../../shared/maps'
import type { ContextContribution, ContextLevel } from '../../../shared/contextCapture'
import { getMapPanelMemory } from '../../map/panelMemory'
import { ancestors } from '../../map/presentation'
import { useMapStore } from '../../map/mapStore'
import { defineContributor, rangeWithin, selectedText, selectionAncestor } from './contributor'

export function contributeMap(
  snapshot: MapSnapshot | undefined,
  mapId: string | undefined,
  title: string,
  selected: string | null,
  selectionText = '',
): ContextContribution {
  const map: ContextLevel = { kind: 'map', id: snapshot?.map.id ?? mapId ?? null, label: snapshot?.map.name ?? title }
  const node = selected && snapshot ? snapshot.nodes.find((candidate) => candidate.id === selected) : undefined
  if (!node || !snapshot) return { levels: [{ ...map, detail: { truncated: false } }] }
  const chain = ancestors(snapshot.nodes, node.parent).map((ancestor): ContextLevel => ({ kind: 'node', id: ancestor.id, label: ancestor.title }))
  const leaf: ContextLevel = {
    kind: 'node',
    id: node.id,
    label: node.title,
    detail: { truncated: false, body: node.description, ...(selectionText ? { text: selectionText } : {}) },
    relations: { related: node.related.map((link) => ({ id: link.id, label: link.title, note: link.note ?? null })) },
  }
  return { levels: [map, ...chain, leaf] }
}

export const mapContributor = defineContributor({
  kind: 'map',
  fallbackId: (panel) => panel.mapId ?? null,
  identity: (panel, ctx) => {
    const snapshot = panel.mapId ? useMapStore.getState().workspaces[ctx.workspaceId]?.maps[panel.mapId] : undefined
    return { kind: 'map', id: snapshot?.map.id ?? panel.mapId ?? null, label: snapshot?.map.name ?? panel.title }
  },
  deepen: (panel, ctx) => {
    const snapshot = panel.mapId ? useMapStore.getState().workspaces[ctx.workspaceId]?.maps[panel.mapId] : undefined
    const memory = panel.mapId ? getMapPanelMemory(ctx.workspaceId, panel.id, panel.mapId) : undefined
    // Smart Agent Replies: text selected in the panel is kept on its node —
    // the node face it sits in, else the selected node.
    const text = rangeWithin(ctx.selection, ctx.panelElement) ? selectedText(ctx.selection).trim() : ''
    const face = text ? selectionAncestor(ctx.selection, ctx.panelElement, '[data-node-id]')?.getAttribute('data-node-id') ?? null : null
    return contributeMap(snapshot, panel.mapId, panel.title, face ?? memory?.view.value?.selected ?? null, text)
  },
})
