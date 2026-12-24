// Phase 13 REQ-014 — the combined zoom-and-pan camera move, driven by a fake rAF.
// Test Plan: canvas-keyboard-navigation §4.4.2
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCanvasStore } from '../canvasStore'
import { cameraEaseForElapsed } from '../../lib/canvas/zoomAnimation'

type Frame = (now: number) => void
let queue: Array<{ id: number; cb: Frame }>
let nextId: number
let now: number

/** Run every queued frame once, `dt` ms after the previous frame. */
function step(dt: number): void {
  now += dt
  const frames = queue
  queue = []
  for (const frame of frames) frame.cb(now)
}

function installFakeRaf(): void {
  queue = []
  nextId = 1
  now = 1000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  ;(globalThis as unknown as { requestAnimationFrame: (cb: Frame) => number }).requestAnimationFrame = (cb) => {
    const id = nextId++
    queue.push({ id, cb })
    return id
  }
  ;(globalThis as unknown as { cancelAnimationFrame: (id: number) => void }).cancelAnimationFrame = (id) => {
    queue = queue.filter((frame) => frame.id !== id)
  }
}

function removeFakeRaf(): void {
  vi.restoreAllMocks()
  delete (globalThis as unknown as { requestAnimationFrame?: unknown }).requestAnimationFrame
  delete (globalThis as unknown as { cancelAnimationFrame?: unknown }).cancelAnimationFrame
}

function makeStore() {
  const store = createCanvasStore()
  store.setState({ containerSize: { width: 1000, height: 800 }, zoomLevel: 1, viewportOffset: { x: 0, y: 0 } })
  return store
}

describe('animateCameraTo', () => {
  beforeEach(installFakeRaf)
  afterEach(removeFakeRaf)

  it.each(['zoom', 'viewport'] as const)('T-U-045 camera cancels a running %s tween independently', (kind) => {
    const store = makeStore()
    if (kind === 'zoom') store.getState().animateZoomTo(3)
    else store.getState().animateViewportTo({ x: 500, y: 500 })
    expect(queue).toHaveLength(1)
    store.getState().animateCameraTo({ zoom: 1.5, offset: { x: -50, y: -50 } })
    expect(queue).toHaveLength(1)
    step(16)
    expect(store.getState().zoomLevel).toBeGreaterThan(1)
    expect(store.getState().zoomLevel).toBeLessThan(1.5)
    expect(store.getState().viewportOffset.x).toBeLessThan(0)
  })

  it('T-U-043 zoom and offset both progress every frame and the move ends exactly at the target', () => {
    const store = makeStore()
    const target = { zoom: 2.5, offset: { x: -300, y: -120 } }
    store.getState().animateCameraTo(target)
    // Nothing moved synchronously; the first frame moves both.
    expect(store.getState().zoomLevel).toBe(1)
    let prev = { zoom: 1, x: 0, y: 0 }
    let frames = 0
    while (queue.length > 0 && frames < 500) {
      step(1000 / 60)
      frames += 1
      const s = store.getState()
      if (queue.length > 0) {
        expect(s.zoomLevel).not.toBe(prev.zoom)
        expect(s.viewportOffset.x).not.toBe(prev.x)
        expect(s.viewportOffset.y).not.toBe(prev.y)
        // Monotone toward the target.
        expect(s.zoomLevel).toBeGreaterThan(prev.zoom)
        expect(s.viewportOffset.x).toBeLessThan(prev.x)
      }
      prev = { zoom: s.zoomLevel, x: s.viewportOffset.x, y: s.viewportOffset.y }
    }
    expect(frames).toBeGreaterThan(5)
    expect(queue).toHaveLength(0)
    expect(store.getState().zoomLevel).toBe(2.5)
    expect(store.getState().viewportOffset).toStrictEqual({ x: -300, y: -120 })
  })

  it('T-U-044 easing is time-corrected: two frame rates give the same state after the same elapsed time', () => {
    const target = { zoom: 2, offset: { x: -500, y: -200 } }
    const run = (dt: number, total: number) => {
      installFakeRaf()
      const store = makeStore()
      store.getState().animateCameraTo(target)
      // Step by count so float accumulation can't add a frame at one rate.
      for (let i = 0; i < Math.round(total / dt); i += 1) step(dt)
      const s = store.getState()
      removeFakeRaf()
      return { zoom: s.zoomLevel, x: s.viewportOffset.x, y: s.viewportOffset.y }
    }
    const at60 = run(1000 / 60, 200)
    const at30 = run(1000 / 30, 200)
    expect(at30.zoom).toBeCloseTo(at60.zoom, 3)
    expect(at30.x).toBeCloseTo(at60.x, 1)
    expect(at30.y).toBeCloseTo(at60.y, 1)
    // The per-frame fraction is the glide's 0.18 at 60 Hz.
    expect(cameraEaseForElapsed(1000 / 60)).toBeCloseTo(0.18, 6)
  })

  it('T-U-045 starting the camera cancels a running animateZoomTo / animateViewportTo, and a setViewportOffset or setZoom cancels the camera', () => {
    const store = makeStore()
    store.getState().animateZoomTo(2)
    store.getState().animateViewportTo({ x: 100, y: 100 })
    const before = queue.length
    expect(before).toBeGreaterThan(0)
    store.getState().animateCameraTo({ zoom: 1.5, offset: { x: -50, y: -50 } })
    // Only the camera's frame remains queued.
    expect(queue).toHaveLength(1)
    step(16)
    const mid = store.getState()
    expect(mid.zoomLevel).toBeGreaterThan(1)
    expect(mid.zoomLevel).toBeLessThan(1.5)

    // A user pan cancels the tween: no further frames run.
    store.getState().setViewportOffset({ x: 7, y: 7 })
    expect(queue).toHaveLength(0)
    step(16)
    expect(store.getState().viewportOffset).toStrictEqual({ x: 7, y: 7 })

    store.getState().animateCameraTo({ zoom: 2, offset: { x: 0, y: 0 } })
    step(16)
    expect(queue).toHaveLength(1)
    store.getState().setZoom(1.2)
    expect(queue).toHaveLength(0)
    expect(store.getState().zoomLevel).toBe(1.2)

    // The gesture hook's cancelZoomAnimation also stops it.
    store.getState().animateCameraTo({ zoom: 2, offset: { x: 0, y: 0 } })
    expect(queue).toHaveLength(1)
    store.getState().cancelZoomAnimation()
    expect(queue).toHaveLength(0)
  })

  it('T-U-046 with no rAF it applies instantly', () => {
    removeFakeRaf()
    const store = makeStore()
    store.getState().animateCameraTo({ zoom: 0.5, offset: { x: 12, y: 34 } })
    expect(store.getState().zoomLevel).toBe(0.5)
    expect(store.getState().viewportOffset).toStrictEqual({ x: 12, y: 34 })
    installFakeRaf()
  })
})
