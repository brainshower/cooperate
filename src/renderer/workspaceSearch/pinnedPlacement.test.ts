// Test Plan: panel-links §4.1
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Node = { id: string; origin: { x: number; y: number }; size: { width: number; height: number }; creationIndex: number; panelId: string }
const canvas = vi.hoisted(() => ({
  nodes: {} as Record<string, Node>,
  containerSize: { width: 1600, height: 1000 },
  viewportOffset: { x: 0, y: 0 },
  zoomLevel: 1,
  viewToCanvas: (point: { x: number; y: number }) => point,
  nodeForPanel(panelId: string) { return Object.values(this.nodes).find(node => node.panelId === panelId)?.id ?? null },
}))
const canvases = vi.hoisted(() => ({ ids: ['canvas'] }))
vi.mock('../stores/appStore', () => ({
  useAppStore: { getState: () => ({ selectedWorkspaceId: 'ws' }) },
  getActiveCanvasPanelId: () => canvases.ids[0] ?? null,
  getWorkspaceCanvasPanelId: () => canvases.ids[0] ?? null,
  getCanvasOpsById: () => ({ storeApi: { getState: () => canvas } }),
}))
vi.mock(import('../lib/workspace/canvasAccess'), () => ({ getWorkspaceCanvasPanelIds: () => canvases.ids }))
import { linkTargetPlacement, searchHitPlacement, showTargetPlacement } from './pinnedPlacement'

const overlaps = (a: { x: number; y: number; width: number; height: number }, b: Node) =>
  a.x < b.origin.x + b.size.width && a.x + a.width > b.origin.x && a.y < b.origin.y + b.size.height && a.y + a.height > b.origin.y

beforeEach(() => {
  canvases.ids = ['canvas']
  canvas.nodes = { board: { id: 'board', origin: { x: 740, y: 300 }, size: { width: 600, height: 400 }, creationIndex: 0, panelId: 'board-panel' } }
})

describe('placement for showing a target', () => {
  it.each(['kanban', 'map'] as const)('keeps search placement preferred but lets the canvas avoid overlaps for %s', type => {
    const search = searchHitPlacement('ws', type)
    const show = showTargetPlacement('ws', type)
    expect(search).toMatchObject({ target: 'canvas', exact: true })
    expect(show).toEqual({ ...search, exact: false })
  })
})

// Panel Links (panel-links §4.1)
describe('linkTargetPlacement — a panel opened from a link goes beside the link\'s panel', () => {
  it.each(['browser', 'editor', 'document'] as const)('T-U-020 a %s opens beside the panel the link is in, not over it', type => {
    const placement = linkTargetPlacement('ws', 'board-panel', type)
    expect(placement).toMatchObject({ target: 'canvas', canvasPanelId: 'canvas', exact: true })
    const at = placement as { position: { x: number; y: number }; size: { width: number; height: number } }
    expect(overlaps({ ...at.position, ...at.size }, canvas.nodes.board)).toBe(false)
  })

  it('T-U-020 it also stays clear of the other panels around the link\'s panel', () => {
    canvas.nodes.right = { id: 'right', origin: { x: 1380, y: 300 }, size: { width: 600, height: 400 }, creationIndex: 1, panelId: 'right-panel' }
    canvas.nodes.below = { id: 'below', origin: { x: 740, y: 740 }, size: { width: 600, height: 400 }, creationIndex: 2, panelId: 'below-panel' }
    const at = linkTargetPlacement('ws', 'board-panel', 'browser') as { position: { x: number; y: number }; size: { width: number; height: number } }
    for (const node of Object.values(canvas.nodes)) expect(overlaps({ ...at.position, ...at.size }, node), node.id).toBe(false)
  })

  it('T-U-021 without a link panel on a canvas it goes where a search hit goes', () => {
    expect(linkTargetPlacement('ws', 'docked-panel', 'browser')).toEqual(searchHitPlacement('ws', 'browser'))
    expect(linkTargetPlacement('ws', undefined, 'editor')).toEqual(searchHitPlacement('ws', 'editor'))
  })

  it('T-U-021 a workspace without a canvas gets no canvas placement (the caller opens a tab)', () => {
    canvases.ids = []
    expect(linkTargetPlacement('ws', 'board-panel', 'browser')).toBeUndefined()
  })
})
