// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { openSearchItem, type OpenItemDependencies } from './openItem'
import type { WorkspaceSearchHit, WorkspaceSearchItem } from '../../shared/workspaceSearch'

const board = { kind: 'board' as const, id: 'brd_aaaaaa', name: 'Q4' }
const map = { kind: 'map' as const, id: 'map_bbbbbb', name: 'Vendors' }
function hit(item: Partial<WorkspaceSearchItem>): WorkspaceSearchHit {
  return { path: '/ws/x', section: 'title', sectionLabel: 'Title', snippet: '', item: { kind: 'card', container: board, id: 'crd_000001', title: 'T', archived: false, folder: '.cooperate/boards/q4', part: 'title', ...item } }
}
function deps(overrides: Partial<OpenItemDependencies> = {}): OpenItemDependencies & Record<string, ReturnType<typeof vi.fn>> {
  return {
    exists: vi.fn(async () => true),
    findPanel: vi.fn(() => undefined),
    reveal: vi.fn(async () => true),
    create: vi.fn(() => 'new-panel'),
    requestReveal: vi.fn(),
    canvasPlacement: vi.fn(() => ({ target: 'canvas' as const, canvasPanelId: 'canvas-1' })),
    ...overrides,
  } as never
}

describe(openSearchItem, () => {
  it('T-U-025 reuses an open panel (this window or another) and reveals the card with its comment', async () => {
    const d = deps({ findPanel: vi.fn(() => 'open-board') })
    await expect(openSearchItem(hit({ part: 'comment', comment: { index: 3, authorId: 'a', at: '' } }), { workspaceId: 'ws' }, d)).resolves.toStrictEqual({})
    expect(d.findPanel).toHaveBeenCalledWith('ws', 'board', 'brd_aaaaaa')
    expect(d.reveal).toHaveBeenCalledWith('ws', 'open-board', { cardId: 'crd_000001', comment: 3 })
    expect(d.create).not.toHaveBeenCalled()
  })

  it('T-U-025 opens a closed map on the current canvas and reveals the item; a tab when there is no canvas or when asked', async () => {
    const d = deps()
    await openSearchItem(hit({ kind: 'mapItem', container: map, id: 'nod_000001' }), { workspaceId: 'ws' }, d)
    expect(d.canvasPlacement).toHaveBeenCalledWith('ws', 'map')
    expect(d.create).toHaveBeenCalledWith('ws', 'map', 'map_bbbbbb', { target: 'canvas', canvasPanelId: 'canvas-1' })
    expect(d.reveal).toHaveBeenCalledWith('ws', 'new-panel', { nodeId: 'nod_000001' })
    expect(d.requestReveal).not.toHaveBeenCalled()
    // A panel that cannot be located yet still gets the item when it mounts.
    const late = deps({ reveal: vi.fn(async () => false) })
    await openSearchItem(hit({ part: 'comment', comment: { index: 2, authorId: 'a', at: '' } }), { workspaceId: 'ws' }, late)
    expect(late.requestReveal).toHaveBeenCalledWith('new-panel', 'crd_000001', 2)
    const noCanvas = deps({ canvasPlacement: vi.fn(() => undefined) })
    await openSearchItem(hit({}), { workspaceId: 'ws' }, noCanvas)
    expect(noCanvas.create).toHaveBeenCalledWith('ws', 'board', 'brd_aaaaaa', { target: 'dock', zone: 'center' })
    const tab = deps()
    await openSearchItem(hit({}), { workspaceId: 'ws', target: 'tab' }, tab)
    expect(tab.canvasPlacement).not.toHaveBeenCalled()
    expect(tab.create).toHaveBeenCalledWith('ws', 'board', 'brd_aaaaaa', { target: 'dock', zone: 'center' })
  })

  it('T-U-025 a board or map hit shows the panel without revealing anything inside it', async () => {
    const open = deps({ findPanel: vi.fn(() => 'open-board') })
    await openSearchItem(hit({ kind: 'board', id: undefined, part: 'name' }), { workspaceId: 'ws' }, open)
    expect(open.reveal).toHaveBeenCalledWith('ws', 'open-board', undefined)
    const closed = deps()
    await openSearchItem(hit({ kind: 'map', container: map, id: undefined, part: 'name' }), { workspaceId: 'ws' }, closed)
    expect(closed.create).toHaveBeenCalledTimes(1)
    expect(closed.reveal).toHaveBeenCalledWith('ws', 'new-panel', undefined)
    expect(closed.requestReveal).not.toHaveBeenCalled()
  })

  it('T-U-029 a gone card, item, board or map opens nothing and gives a notice', async () => {
    const cases: Array<[Partial<WorkspaceSearchItem>, string]> = [
      [{}, 'This card no longer exists.'],
      [{ kind: 'mapItem', container: map, id: 'nod_000001' }, 'This map item no longer exists.'],
      [{ kind: 'board', id: undefined }, 'This board no longer exists.'],
      [{ kind: 'map', container: map, id: undefined }, 'This map no longer exists.'],
    ]
    for (const [item, notice] of cases) {
      const d = deps({ exists: vi.fn(async () => false), findPanel: vi.fn(() => 'open') })
      await expect(openSearchItem(hit(item), { workspaceId: 'ws' }, d)).resolves.toStrictEqual({ notice })
      expect(d.reveal).not.toHaveBeenCalled()
      expect(d.create).not.toHaveBeenCalled()
    }
  })
})
