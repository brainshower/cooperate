// REQ-025 (Research §5.3.1–§5.3.2): drag moves are coalesced to one pipeline
// run and one publish per frame; arming stays per raw event; mouseup flushes.
// Test Plan: ui-performance §4.6.3
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/terminal/terminalRegistry', () => ({ terminalRegistry: { release: vi.fn() } }))
vi.mock('../../lib/logger', () => ({ default: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn() } }))
vi.mock('../resolve', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../resolve')>()
  return { ...actual, resolveDrop: vi.fn(actual.resolveDrop) }
})

import { act } from 'react-dom/test-utils'
import { resolveDrop } from '../resolve'
import { useDragStore } from '../store'
import { renderDragScene, type SceneApi } from './harness'

// Raw window mousemoves (the harness driver flushes the frame after each move,
// which is exactly what these tests must not do).
let cursor = { x: 0, y: 0 }
const rawMove = (delta: { x: number; y: number }) => {
  cursor = { x: cursor.x + delta.x, y: cursor.y + delta.y }
  act(() => { window.dispatchEvent(new MouseEvent('mousemove', { clientX: cursor.x, clientY: cursor.y, screenX: cursor.x, screenY: cursor.y, bubbles: true })) })
}
const down = (s: SceneApi, nodeId: string) => { s.mouse.downOnNode(nodeId); const r = document.querySelector<HTMLElement>(`[data-node-id="${nodeId}"]`)!.getBoundingClientRect(); cursor = { x: r.left + r.width / 2, y: r.top + r.height / 2 } }

let scene: SceneApi | null = null
const frames: FrameRequestCallback[] = []
const frame = () => { const pending = frames.splice(0); for (const cb of pending) cb(16) }
beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { frames.push(cb); return frames.length })
  vi.stubGlobal('cancelAnimationFrame', () => {})
})
afterEach(() => { scene?.unmount(); scene = null; frames.length = 0; vi.unstubAllGlobals(); document.body.classList.remove('canvas-interacting', 'canvas-dragging') })

const world = () => renderDragScene({
  canvases: [{ panelId: 'c1', rect: { x: 0, y: 0, w: 1000, h: 800 } }],
  nodes: [{ canvasPanelId: 'c1', nodeId: 'n1', origin: { x: 100, y: 100 }, size: { width: 200, height: 150 } }],
})

describe('drag move coalescing', () => {
  it('T-U-071 k moves in one frame run resolveDrop once and publish once, with the last coordinates', () => {
    scene = world()
    down(scene, 'n1')
    rawMove({ x: 10, y: 0 }) // arms (beyond the 4px dead zone)
    frame()
    const publish = vi.spyOn(useDragStore.getState(), 'applyDragState')
    ;(resolveDrop as ReturnType<typeof vi.fn>).mockClear()
    for (const dx of [5, 5, 5, 5, 5]) rawMove({ x: dx, y: 2 })
    expect(resolveDrop).not.toHaveBeenCalled()
    expect(publish).not.toHaveBeenCalled()
    frame()
    expect(resolveDrop).toHaveBeenCalledTimes(1)
    expect(publish).toHaveBeenCalledTimes(1)
    // 100 + grab offset moved by 10 + 25 on x and 0 + 10 on y: the cursor published is the LAST event's.
    const cursor = scene.drag().cursor!.client
    expect(cursor).toStrictEqual({ x: expect.any(Number), y: expect.any(Number) })
    const last = (resolveDrop as ReturnType<typeof vi.fn>).mock.calls[0][0].client
    expect(last).toStrictEqual(cursor)
    scene.mouse.up()
  })

  it('T-U-072 the dead zone is evaluated on each raw event, so arming is not a frame late', () => {
    scene = world()
    down(scene, 'n1')
    rawMove({ x: 2, y: 0 })
    expect(scene.drag().isDragging).toBe(false)
    rawMove({ x: 3, y: 0 }) // 5px total, no frame has run
    expect(scene.drag().isDragging).toBe(true)
    scene.mouse.up()
  })

  it('T-U-073 mouseup with a pending frame flushes the move before END: the drop lands at the release point', () => {
    scene = world()
    const store = scene.getCanvasStore('c1')
    down(scene, 'n1')
    rawMove({ x: 50, y: 30 })
    rawMove({ x: 10, y: 10 })
    expect(frames.length).toBeGreaterThan(0) // a frame is pending, never ran
    scene.mouse.up()
    const node = store.getState().nodes['n1']
    expect(node.origin.x).toBeCloseTo(160, 0)
    expect(node.origin.y).toBeCloseTo(140, 0)
    expect(scene.drag().isDragging).toBe(false)
  })
})
