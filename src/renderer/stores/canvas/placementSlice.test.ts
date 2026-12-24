// Test Plans: hotkey-review §4.4.1, sections-and-arranging-execution §4.3, sections-and-arranging-execution §4.10
// NO-TRACE: Existing picker transaction, suggestions, callbacks, hover and free-mode checks.
// Placement slice — behavioral tests for the interactive ghost-placement
// transaction: beginPlacement snapshots the viewport and zooms out;
// commit/cancel must resolve the transaction exactly once (place the node OR
// restore the viewport + roll back the orphan panel record via onCancelled);
// free "click-anywhere" mode and hover are transaction-scoped sub-state.
// Driven end-to-end through the real composed canvas store — no mocks.
// =============================================================================

import { describe, it, expect, vi } from 'vitest'
import { createCanvasStore } from '../canvasStore'
import { focusedNodeId } from './selectionModel'
import { ZOOM_MIN, PANEL_DEFAULT_SIZES } from '../../../shared/types'
import { rectsOverlap } from '../../canvas/layoutEngine'

const SEED_SIZE = { width: 640, height: 400 }
const CONTAINER = { width: 1200, height: 800 }

/** Store with one focused 640x400 node at the origin — the canonical
 *  "place a second panel" scenario that triggers the interactive picker. */
function storeWithSeed(zoom = 1, offset = { x: 0, y: 0 }) {
  const store = createCanvasStore()
  store.getState().setContainerSize(CONTAINER)
  const seed = store.getState().addNode('seed-panel', 'terminal', { x: 0, y: 0 }, SEED_SIZE)
  store.getState().focusNode(seed)
  store.getState().setZoomAndOffset(zoom, offset)
  return { store, seed }
}

function nodeCount(store: ReturnType<typeof createCanvasStore>) {
  return Object.keys(store.getState().nodes).length
}

describe('beginPlacement', () => {
  it('calls onPlaced only after a successful placement, including the empty canvas path', () => {
    const empty = createCanvasStore()
    const onEmptyPlaced = vi.fn()
    empty.getState().beginPlacement('first', 'editor', undefined, undefined, onEmptyPlaced)
    expect(onEmptyPlaced).toHaveBeenCalledWith('first', empty.getState().nodeForPanel('first'))

    const { store } = storeWithSeed()
    const onPlaced = vi.fn()
    const onCancelled = vi.fn()
    store.getState().beginPlacement('next', 'editor', onCancelled, undefined, onPlaced)
    expect(onPlaced).not.toHaveBeenCalled()
    const nodeId = store.getState().commitPlacement(0)
    expect(onPlaced).toHaveBeenCalledOnce()
    expect(onPlaced).toHaveBeenCalledWith('next', nodeId)
    expect(onCancelled).not.toHaveBeenCalled()
  })

  it('does not call onPlaced when a placement is cancelled', () => {
    const { store } = storeWithSeed()
    const onPlaced = vi.fn()
    const onCancelled = vi.fn()
    store.getState().beginPlacement('next', 'editor', onCancelled, undefined, onPlaced)
    store.getState().cancelPlacement()
    expect(onPlaced).not.toHaveBeenCalled()
    expect(onCancelled).toHaveBeenCalledWith('next')
  })

  it('on an empty canvas skips the picker and drops the panel at the viewport centre', () => {
    const store = createCanvasStore()
    store.getState().setContainerSize(CONTAINER)
    const onCancelled = vi.fn()

    const shown = store.getState().beginPlacement('p1', 'terminal', onCancelled)

    expect(shown).toBe(true)
    expect(store.getState().pendingPlacement).toBeNull() // no transaction opened
    const nodes = Object.values(store.getState().nodes)
    expect(nodes).toHaveLength(1)
    // 640x400 terminal centred on the view centre (600,400) → top-left (280,200).
    expect(nodes[0].origin).toStrictEqual({ x: 280, y: 200 })
    expect(nodes[0].size).toStrictEqual(PANEL_DEFAULT_SIZES.terminal)
    expect(focusedNodeId(store.getState())).toBe(nodes[0].id)
    expect(onCancelled).not.toHaveBeenCalled()
  })

  it('on an empty canvas with an unmeasured container falls back to the default origin', () => {
    const store = createCanvasStore() // containerSize stays 0x0

    const shown = store.getState().beginPlacement('p1', 'editor')

    expect(shown).toBe(true)
    const nodes = Object.values(store.getState().nodes)
    expect(nodes).toHaveLength(1)
    expect(nodes[0].origin).toStrictEqual({ x: 100, y: 100 }) // findFreePosition default
  })

  it('snapshots zoom/offset, zooms out to fit the ghosts, and populates candidate state', () => {
    const { store } = storeWithSeed(1.5, { x: 120, y: -40 })

    const shown = store.getState().beginPlacement('p2', 'terminal')

    expect(shown).toBe(true)
    const pending = store.getState().pendingPlacement
    expect(pending).not.toBeNull()
    // Snapshot is the viewport at begin time, byte-exact.
    expect(pending!.prevZoom).toBe(1.5)
    expect(pending!.prevOffset).toStrictEqual({ x: 120, y: -40 })
    // The ghosts around a 640x400 node can't fit at 1.5x in a 1200x800 view →
    // the camera zoomed OUT (never below the floor) and recentred.
    expect(store.getState().zoomLevel).toBeLessThan(1.5)
    expect(store.getState().zoomLevel).toBeGreaterThanOrEqual(ZOOM_MIN)
    expect(store.getState().viewportOffset).not.toStrictEqual({ x: 120, y: -40 })
    // Fresh transaction sub-state.
    expect(pending!.candidates.length).toBeGreaterThanOrEqual(1)
    expect(pending!.candidates.length).toBeLessThanOrEqual(6)
    expect(pending!.hoveredIndex).toBeNull()
    expect(pending!.freeArmed).toBe(false)
    expect(pending!.freeGhost).toBeNull()
    expect(pending!.size).toStrictEqual(PANEL_DEFAULT_SIZES.terminal)
    // The node itself is NOT created yet — only the ghost transaction.
    expect(nodeCount(store)).toBe(1)
  })

  it('only ever zooms OUT — already zoomed out further than the fit, zoom is untouched', () => {
    const { store } = storeWithSeed(ZOOM_MIN, { x: 0, y: 0 })

    store.getState().beginPlacement('p2', 'terminal')

    expect(store.getState().pendingPlacement).not.toBeNull()
    expect(store.getState().zoomLevel).toBe(ZOOM_MIN)
  })

  it('honors an explicit size override for the ghosts and the placed node', () => {
    const { store } = storeWithSeed()
    const size = { width: 400, height: 300 }

    store.getState().beginPlacement('p2', 'terminal', undefined, size)

    const pending = store.getState().pendingPlacement!
    expect(pending.size).toStrictEqual(size)
    const id = store.getState().commitFreePlacement({ x: 5000, y: 5000 })!
    expect(store.getState().nodes[id].size).toStrictEqual(size)
  })

  it('anchors recommendations to the last pointer position when nothing is focused', () => {
    // The pure mirror grid only offers a spot big enough to host a full-size mirror
    // of the seed (640x400), so give the viewport room around the seed on every
    // side — otherwise the pointer-side region is too small for a tile and is
    // skipped. With room, the best ghost still lands on the pointer's side.
    const ROOMY = { width: 2600, height: 2000 }
    const make = (pointer: { x: number; y: number }) => {
      const store = createCanvasStore()
      store.getState().setContainerSize(ROOMY)
      store.getState().setZoomAndOffset(1, { x: 700, y: 500 }) // seed centred with margin
      store.getState().addNode('seed', 'terminal', { x: 0, y: 0 }, SEED_SIZE) // not focused
      store.getState().setPlacementPointer(pointer)
      store.getState().beginPlacement('p2', 'terminal')
      return store.getState().pendingPlacement!.candidates[0]
    }

    const towardRight = make({ x: 1100, y: 200 })
    const towardBottom = make({ x: 300, y: 700 })

    // Best ghost lands on the pointer's side of the seed node.
    expect(towardRight.point.x).toBeGreaterThanOrEqual(640)
    expect(towardBottom.point.y).toBeGreaterThanOrEqual(400)
    expect(towardRight.point).not.toStrictEqual(towardBottom.point)
  })
})

describe('refreshPlacement (re-target on focus change)', () => {
  // Two panels both kept on-screen so the picker can cluster around whichever is
  // focused. Mirrors the real bug: ghosts are pending around A, the user clicks B.
  const ROOMY = { width: 2400, height: 1600 }
  const VIEW = { zoom: 1, offset: { x: 600, y: 500 } } // A and B both visible
  function storeWithTwo() {
    const store = createCanvasStore()
    store.getState().setContainerSize(ROOMY)
    const a = store.getState().addNode('a', 'terminal', { x: 0, y: 0 }, SEED_SIZE)
    const b = store.getState().addNode('b', 'terminal', { x: 900, y: 0 }, SEED_SIZE)
    store.getState().setZoomAndOffset(VIEW.zoom, VIEW.offset)
    return { store, a, b }
  }
  const distTo = (c: { point: { x: number; y: number }; size: { width: number; height: number } }, cx: number, cy: number) =>
    Math.hypot(c.point.x + c.size.width / 2 - cx, c.point.y + c.size.height / 2 - cy)

  it('recomputes candidates around the newly focused node, preserving the transaction', () => {
    const { store, a, b } = storeWithTwo()
    store.getState().focusNode(a)
    store.getState().beginPlacement('p3', 'terminal')
    const pendingA = store.getState().pendingPlacement!
    const bestA = pendingA.candidates[0]

    // Reproduce the click on B: restore the user's view (both panels visible),
    // then focus B and let the focus-change refresh run.
    store.getState().setZoomAndOffset(VIEW.zoom, VIEW.offset)
    store.getState().focusNode(b)
    store.getState().refreshPlacement()

    const pendingB = store.getState().pendingPlacement!
    // The transaction itself is preserved — only the candidates re-target.
    expect(pendingB.panelId).toBe('p3')
    expect(pendingB.prevZoom).toBe(pendingA.prevZoom)
    expect(pendingB.prevOffset).toStrictEqual(pendingA.prevOffset)
    expect(pendingB.hoveredIndex).toBeNull()
    // The best ghost now hugs B (center 1220,200), not A (center 320,200).
    const bestB = pendingB.candidates[0]
    expect(bestB.point).not.toStrictEqual(bestA.point)
    expect(distTo(bestB, 1220, 200)).toBeLessThan(distTo(bestA, 1220, 200))
    // No node was created by the re-target.
    expect(nodeCount(store)).toBe(2)
  })

  it('is a no-op when no placement is pending', () => {
    const { store } = storeWithTwo()
    store.getState().refreshPlacement()
    expect(store.getState().pendingPlacement).toBeNull()
    expect(nodeCount(store)).toBe(2)
  })

  it('does not disturb an armed free placement', () => {
    const { store, a } = storeWithTwo()
    store.getState().focusNode(a)
    store.getState().beginPlacement('p3', 'terminal')
    store.getState().setFreeArmed(true)
    const before = store.getState().pendingPlacement!

    store.getState().refreshPlacement()

    expect(store.getState().pendingPlacement).toBe(before) // untouched while armed
  })
})

describe('commitPlacement', () => {
  it('places the node exactly once at the chosen candidate, restores zoom, and recentres on the node', () => {
    const { store } = storeWithSeed(1.5, { x: 120, y: -40 })
    const onCancelled = vi.fn()
    store.getState().beginPlacement('p2', 'terminal', onCancelled)
    const candidate = store.getState().pendingPlacement!.candidates[0]

    const nodeId = store.getState().commitPlacement(0)

    expect(nodeId).not.toBeNull()
    const s = store.getState()
    expect(s.pendingPlacement).toBeNull()
    // Exactly one new node, exactly at the candidate rect.
    expect(nodeCount(store)).toBe(2)
    expect(s.nodes[nodeId!].origin).toStrictEqual(candidate.point)
    expect(s.nodes[nodeId!].size).toStrictEqual(candidate.size)
    expect(s.nodes[nodeId!].dockLayout).toMatchObject({ panelIds: ['p2'] })
    // Zoom is restored to the snapshot; the offset is intentionally NOT the
    // snapshot — commit recentres the camera on the freshly placed node.
    expect(s.zoomLevel).toBe(1.5)
    const cx = candidate.point.x + candidate.size.width / 2
    const cy = candidate.point.y + candidate.size.height / 2
    expect(s.viewportOffset.x).toBeCloseTo(CONTAINER.width / 2 - cx * 1.5)
    expect(s.viewportOffset.y).toBeCloseTo(CONTAINER.height / 2 - cy * 1.5)
    expect(focusedNodeId(s)).toBe(nodeId)
    // Commit is the success path — the rollback callback must never fire.
    expect(onCancelled).not.toHaveBeenCalled()
  })

  it('rejects an out-of-range candidate index and keeps the transaction pending', () => {
    const { store } = storeWithSeed()
    store.getState().beginPlacement('p2', 'terminal')
    const pendingBefore = store.getState().pendingPlacement!
    const zoomBefore = store.getState().zoomLevel

    expect(store.getState().commitPlacement(99)).toBeNull()
    expect(store.getState().commitPlacement(-1)).toBeNull()

    // Nothing placed, nothing restored, transaction object untouched.
    expect(nodeCount(store)).toBe(1)
    expect(store.getState().pendingPlacement).toBe(pendingBefore)
    expect(store.getState().zoomLevel).toBe(zoomBefore)
    // A valid commit still succeeds afterwards.
    expect(store.getState().commitPlacement(0)).not.toBeNull()
    expect(nodeCount(store)).toBe(2)
  })

  it('called twice only places once — the second commit is a rejected no-op', () => {
    const { store } = storeWithSeed()
    store.getState().beginPlacement('p2', 'terminal')

    const first = store.getState().commitPlacement(0)
    const second = store.getState().commitPlacement(0)

    expect(first).not.toBeNull()
    expect(second).toBeNull()
    expect(nodeCount(store)).toBe(2)
  })

  it('is a no-op when no placement is pending', () => {
    const { store } = storeWithSeed()
    expect(store.getState().commitPlacement(0)).toBeNull()
    expect(nodeCount(store)).toBe(1)
  })
})

describe('cancelPlacement', () => {
  it('restores the snapshotted zoom/offset exactly and fires onCancelled with the panel id', () => {
    const { store } = storeWithSeed(1.5, { x: 120, y: -40 })
    const onCancelled = vi.fn()
    store.getState().beginPlacement('p2', 'terminal', onCancelled)
    expect(store.getState().zoomLevel).not.toBe(1.5) // sanity: we actually zoomed out

    store.getState().cancelPlacement()

    const s = store.getState()
    expect(s.pendingPlacement).toBeNull()
    expect(s.zoomLevel).toBe(1.5)
    expect(s.viewportOffset).toStrictEqual({ x: 120, y: -40 })
    expect(nodeCount(store)).toBe(1) // no node was placed
    expect(onCancelled).toHaveBeenCalledTimes(1)
    expect(onCancelled).toHaveBeenCalledWith('p2')
  })

  it('cancel mid-placement with the free ghost armed still restores and rolls back cleanly', () => {
    const { store } = storeWithSeed(1.2, { x: 7, y: 13 })
    const onCancelled = vi.fn()
    store.getState().beginPlacement('p2', 'terminal', onCancelled)
    store.getState().setFreeArmed(true)
    store.getState().updatePlacementCursor({ x: 2000, y: 2000 })
    expect(store.getState().pendingPlacement!.freeGhost).not.toBeNull()

    store.getState().cancelPlacement() // Escape

    expect(store.getState().pendingPlacement).toBeNull()
    expect(store.getState().zoomLevel).toBe(1.2)
    expect(store.getState().viewportOffset).toStrictEqual({ x: 7, y: 13 })
    expect(onCancelled).toHaveBeenCalledTimes(1)
  })

  it('after a commit is a no-op — no double restore, no spurious rollback', () => {
    const { store } = storeWithSeed(1.5, { x: 120, y: -40 })
    const onCancelled = vi.fn()
    store.getState().beginPlacement('p2', 'terminal', onCancelled)
    store.getState().commitPlacement(0)
    const zoomAfterCommit = store.getState().zoomLevel
    const offsetAfterCommit = store.getState().viewportOffset

    store.getState().cancelPlacement()

    expect(store.getState().zoomLevel).toBe(zoomAfterCommit)
    expect(store.getState().viewportOffset).toBe(offsetAfterCommit)
    expect(nodeCount(store)).toBe(2) // placed node survives
    expect(onCancelled).not.toHaveBeenCalled()
  })

  it('double cancel only restores and rolls back once', () => {
    const { store } = storeWithSeed(1.5, { x: 0, y: 0 })
    const onCancelled = vi.fn()
    store.getState().beginPlacement('p2', 'terminal', onCancelled)

    store.getState().cancelPlacement()
    store.getState().setZoom(0.8) // user moves on
    store.getState().cancelPlacement() // stray second Escape

    expect(store.getState().zoomLevel).toBe(0.8) // not yanked back to 1.5
    expect(onCancelled).toHaveBeenCalledTimes(1)
  })
})

describe('free "place anywhere" mode', () => {
  it('arming, previewing, and disarming are transaction-scoped', () => {
    const { store } = storeWithSeed()
    store.getState().beginPlacement('p2', 'terminal')

    store.getState().setFreeArmed(true)
    expect(store.getState().pendingPlacement!.freeArmed).toBe(true)

    // Cursor centred on the seed node → ghost is nudged to a free, non-
    // overlapping spot rather than previewing an overlap.
    store.getState().updatePlacementCursor({ x: 320, y: 200 })
    const ghost = store.getState().pendingPlacement!.freeGhost
    expect(ghost).not.toBeNull()
    expect(
      rectsOverlap(
        { origin: ghost!.point, size: ghost!.size },
        { origin: { x: 0, y: 0 }, size: SEED_SIZE },
      ),
    ).toBe(false)

    // Re-sending the same cursor position must not churn state objects.
    const before = store.getState().pendingPlacement
    store.getState().updatePlacementCursor({ x: 320, y: 200 })
    expect(store.getState().pendingPlacement).toBe(before)

    // Disarming clears the ghost preview.
    store.getState().setFreeArmed(false)
    expect(store.getState().pendingPlacement!.freeArmed).toBe(false)
    expect(store.getState().pendingPlacement!.freeGhost).toBeNull()
  })

  it('commitFreePlacement places once at the nudged spot, restores zoom, and ends the transaction', () => {
    const { store } = storeWithSeed(1.5, { x: 0, y: 0 })
    const onCancelled = vi.fn()
    store.getState().beginPlacement('p2', 'terminal', onCancelled)

    // Click directly on top of the seed node — the drop must be nudged free.
    const nodeId = store.getState().commitFreePlacement({ x: 320, y: 200 })

    expect(nodeId).not.toBeNull()
    const s = store.getState()
    expect(s.pendingPlacement).toBeNull()
    expect(nodeCount(store)).toBe(2)
    const placed = s.nodes[nodeId!]
    expect(
      rectsOverlap(
        { origin: placed.origin, size: placed.size },
        { origin: { x: 0, y: 0 }, size: SEED_SIZE },
      ),
    ).toBe(false)
    expect(s.zoomLevel).toBe(1.5)
    expect(focusedNodeId(s)).toBe(nodeId)
    expect(onCancelled).not.toHaveBeenCalled()
    // Transaction is closed: a second free commit does nothing.
    expect(store.getState().commitFreePlacement({ x: 9000, y: 9000 })).toBeNull()
    expect(nodeCount(store)).toBe(2)
  })

  it('free-mode actions are no-ops while no placement is pending', () => {
    const { store } = storeWithSeed()
    const before = store.getState()

    store.getState().setFreeArmed(true)
    store.getState().updatePlacementCursor({ x: 50, y: 50 })
    store.getState().setPlacementHover(1)

    expect(store.getState().pendingPlacement).toBeNull()
    expect(store.getState().nodes).toBe(before.nodes)
    expect(store.getState().commitFreePlacement({ x: 50, y: 50 })).toBeNull()
  })
})

describe('setPlacementHover', () => {
  it('sets and clears the hovered candidate without disturbing the rest of the transaction', () => {
    const { store } = storeWithSeed()
    store.getState().beginPlacement('p2', 'terminal')
    const candidates = store.getState().pendingPlacement!.candidates

    store.getState().setPlacementHover(1)
    expect(store.getState().pendingPlacement!.hoveredIndex).toBe(1)
    expect(store.getState().pendingPlacement!.candidates).toBe(candidates)

    // Same value → no state churn.
    const before = store.getState().pendingPlacement
    store.getState().setPlacementHover(1)
    expect(store.getState().pendingPlacement).toBe(before)

    store.getState().setPlacementHover(null)
    expect(store.getState().pendingPlacement!.hoveredIndex).toBeNull()
  })
})

describe('re-entrant beginPlacement (placement pending → begin again)', () => {
  // Covers: T-I-27C.7.02
  // Requirement: REQ-021: When the user cancels a replacement picker, the view shall restore the camera from before the first picker.
  it('rolls back the previous pending panel and preserves the original view on cancel', () => {
    const { store } = storeWithSeed(1.5, { x: 120, y: -40 })
    const firstCancelled = vi.fn()
    const secondCancelled = vi.fn()
    store.getState().beginPlacement('p2', 'terminal', firstCancelled)
    expect(store.getState().zoomLevel).toBeLessThan(1.5)

    store.getState().beginPlacement('p3', 'editor', secondCancelled)

    // First transaction's orphan panel was rolled back immediately.
    expect(firstCancelled).toHaveBeenCalledExactlyOnceWith('p2')
    expect(secondCancelled).not.toHaveBeenCalled()
    const pending = store.getState().pendingPlacement!
    expect(pending.panelId).toBe('p3')
    expect(pending.panelType).toBe('editor')

    store.getState().cancelPlacement()
    expect(store.getState().zoomLevel).toBe(1.5)
    expect(store.getState().viewportOffset).toStrictEqual({ x: 120, y: -40 })
    expect(secondCancelled).toHaveBeenCalledExactlyOnceWith('p3')
  })

  it('re-triggering with the SAME panel id does not roll the panel back', () => {
    const { store } = storeWithSeed()
    const onCancelled = vi.fn()
    store.getState().beginPlacement('p2', 'terminal', onCancelled)

    store.getState().beginPlacement('p2', 'terminal', onCancelled)

    expect(onCancelled).not.toHaveBeenCalled()
    expect(store.getState().pendingPlacement!.panelId).toBe('p2')
    // The panel is still placeable exactly once.
    expect(store.getState().commitPlacement(0)).not.toBeNull()
    expect(nodeCount(store)).toBe(2)
  })
})

// Sections and Arranging — placement respects sections (REQ-003 AC1–2, REQ-010 AC1).
describe('placement around sections', () => {
  const section = {
    id: 's', name: 'Study', memberNodeIds: [] as string[], bounds: { x: 700, y: -100, w: 900, h: 700 },
    colorKey: 'blue' as const, appearance: 'outline' as const,
  }
  const sectionBox = { origin: { x: 700, y: -100 }, size: { width: 900, height: 700 } }

  // Covers: T-U-004
  // Requirement: REQ-003: When the picker suggests a position, it shall stay clear of existing sections.
  it('no picker suggestion overlaps a section beside the focused window', () => {
    const { store, seed } = storeWithSeed(0.5)
    store.setState({ sections: [section] })
    store.getState().focusNode(seed)
    expect(store.getState().beginPlacement('next', 'editor')).toBe(true)
    const candidates = store.getState().pendingPlacement!.candidates
    expect(candidates.length).toBeGreaterThan(0)
    for (const c of candidates) expect(rectsOverlap({ origin: c.point, size: c.size }, sectionBox)).toBe(false)
  })

  // Covers: T-U-004
  // Requirement: REQ-003: When the picker suggests a position, it shall stay clear of a maximized window’s restore rectangle.
  it('no picker suggestion overlaps a maximized window\'s restore rectangle', () => {
    const { store, seed } = storeWithSeed(0.5)
    const s = store.getState()
    const big = s.addNode('big', 'editor', { x: 700, y: 0 }, { width: 500, height: 300 }, true)
    // Maximized in place: its live rectangle is small, its restore rectangle is not.
    store.setState({
      nodes: { ...store.getState().nodes, [big]: { ...store.getState().nodes[big], origin: { x: 5000, y: 5000 }, size: { width: 10, height: 10 },
        preMaximizeOrigin: { x: 700, y: 0 }, preMaximizeSize: { width: 500, height: 300 } } },
    })
    store.getState().focusNode(seed)
    expect(store.getState().beginPlacement('next', 'editor')).toBe(true)
    for (const c of store.getState().pendingPlacement!.candidates)
      expect(rectsOverlap({ origin: c.point, size: c.size }, { origin: { x: 700, y: 0 }, size: { width: 500, height: 300 } })).toBe(false)
  })

  // Covers: T-I-008
  // Requirement: REQ-010: When a user places a window inside a section, it shall join the section at the preview position.
  it('a free placement inside a section joins it, and its ghost is where the window lands', () => {
    const { store } = storeWithSeed(0.5)
    store.setState({ sections: [section] })
    store.getState().beginPlacement('inside', 'editor')
    store.getState().setFreeArmed(true)
    store.getState().updatePlacementCursor({ x: 1150, y: 250 })
    const ghost = store.getState().pendingPlacement!.freeGhost!
    const id = store.getState().commitFreePlacement({ x: 1150, y: 250 })!
    expect(store.getState().nodes[id].origin).toStrictEqual(ghost.point)
    expect(store.getState().sections[0].memberNodeIds).toStrictEqual([id])
  })

  // Covers: T-I-009
  // Requirement: REQ-010: When a user places a window outside a section, it shall stay clear of the section at the preview position.
  it('a free placement outside a section stays clear of it, joins nothing and lands on its ghost', () => {
    const { store } = storeWithSeed(0.5)
    store.setState({ sections: [section] })
    store.getState().beginPlacement('outside', 'editor')
    store.getState().setFreeArmed(true)
    // Just left of the section: a window centred here would overlap its edge.
    store.getState().updatePlacementCursor({ x: 680, y: 300 })
    const ghost = store.getState().pendingPlacement!.freeGhost!
    expect(rectsOverlap({ origin: ghost.point, size: ghost.size }, sectionBox)).toBe(false)
    const id = store.getState().commitFreePlacement({ x: 680, y: 300 })!
    expect(store.getState().nodes[id].origin).toStrictEqual(ghost.point)
    expect(store.getState().sections[0].memberNodeIds).toStrictEqual([])
  })
})
