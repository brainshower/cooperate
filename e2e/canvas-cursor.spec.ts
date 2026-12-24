// UI Performance — gesture-boundary cursors and body classes on the canvas — Phase 10 Stage A.2 (REQ-023, INV-06)
// Test Plan: ui-performance §4.6.1
// T-E-019…T-E-022, T-E-037, T-E-038. Functional spec (runs under test:e2e:ci). One app per test, closed in afterEach so a
// failure keeps its evidence. Nodes are arranged through the harness (__cateE2E); gestures are real mouse
// and wheel input. Cursors are read as the computed cursor of the element under each point.
// T-E-037 and T-E-038 are the regression tests for GAP-001 (grab over unfocused nodes) and GAP-002
// (the resize cursor across the whole window) in UI Performance Gaps.md.
// "Focused or not" includes a focused editor, which stays hit-testable for wheel scrolling under the
// Hand tool (a879eb674): it still shows grab (Matt, 2026-12-10).
import { test, expect } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import { launchApp, closeApp, tabGrabPoint, bringNodeIntoView, getNodeOrigin } from './fixtures/electron-app'
import { settleCamera } from './fixtures/camera'
import { seedTerminals } from './fixtures/perfSeed'

let app: ElectronApplication | undefined
async function launch() { const launched = await launchApp(); app = launched.electronApp; return launched.mainWindow }

test.afterEach(async () => { if (app) await closeApp(app); app = undefined })

/** The cursor the pointer would SHOW at each point of a grid: the computed cursor of the topmost element there. */
async function cursorsAt(page: Page, region: { x: number; y: number; width: number; height: number }, step = 16, onlyOverNodes = false): Promise<Record<string, number>> {
  return page.evaluate(({ region, step, onlyOverNodes }) => {
    const out: Record<string, number> = {}
    for (let y = region.y + 2; y < region.y + region.height - 2; y += step) for (let x = region.x + 2; x < region.x + region.width - 2; x += step) {
      const el = document.elementFromPoint(x, y) as HTMLElement | null
      if (!el) continue
      if (onlyOverNodes) {
        // geometric test: the point lies inside some node's box, whatever canvas element is on top
        const inside = [...document.querySelectorAll('[data-node-id]')].some((n) => { const r = n.getBoundingClientRect(); return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom })
        if (!inside) continue
        // App chrome floating over the canvas (the Workspace / Explorer flyout since 7f8f41cd)
        // is not the canvas: the hand tool does not govern its cursor.
        if (!el.closest('[data-canvas-container]')) continue
      }
      const c = getComputedStyle(el).cursor
      out[c] = (out[c] ?? 0) + 1
    }
    return out
  }, { region, step, onlyOverNodes })
}

/** Waits until the canvas draws every node where the store holds it: each node's resize frame sits at the
 *  store's origin and size under the current zoom and offset (±1px). The signal for a harness layout. */
async function expectDrawnAsStored(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => {
    const h = window.__cateE2E!
    const { zoom, offset } = h.viewport()
    return h.nodes().flatMap(n => {
      const frame = document.querySelector(`[data-resize-frame-for="${n.id}"]`)
      const base = (frame?.closest('[data-canvas-world]') as HTMLElement | null)?.offsetParent
      if (!frame || !(base instanceof HTMLElement)) return [`${n.id} is not drawn`]
      const b = base.getBoundingClientRect(), r = frame.getBoundingClientRect()
      const want = [b.left + base.clientLeft + offset.x + n.origin.x * zoom, b.top + base.clientTop + offset.y + n.origin.y * zoom, n.size.width * zoom, n.size.height * zoom]
      const got = [r.left, r.top, r.width, r.height]
      return got.some((v, i) => Math.abs(v - want[i]) > 1) ? [`${n.id} drawn at ${got.join(',')}, held at ${want.join(',')}`] : []
    })
  }), { message: 'the canvas draws each node where the store holds it' }).toEqual([])
}

/** An unobstructed background point of the canvas (the corners hold the toolbar and the minimap toggle). */
async function freeBackgroundPoint(page: Page): Promise<{ x: number; y: number }> {
  const canvas = (await page.locator('[data-canvas-container]').first().boundingBox())!
  return page.evaluate(box => {
    for (let y = box.y + box.height - 80; y > box.y + 20; y -= 40) for (let x = box.x + box.width - 80; x > box.x + 20; x -= 40) {
      const el = document.elementFromPoint(x, y)
      if (el?.closest('[data-canvas-container]') && !el.closest('[data-node-id], [data-resize-frame-for], button, input, [data-testid="minimap-toggle"]')) return { x, y }
    }
    throw new Error('No unobstructed canvas background')
  }, canvas)
}

const nodeEl = (page: Page, id: string) => page.locator(`[data-node-id="${id}"]`)

test.describe('canvas cursor at the gesture boundary', () => {
  test('T-E-019 a node-edge resize over a terminal shows the resize cursor on .xterm-screen throughout and restores it after mouseup', async () => {
    const page = await launch()
    await page.evaluate(() => { const h = window.__cateE2E!; h.showCanvas(); h.clearCanvas(); h.setZoom(1); h.resetViewport() })
    const ids = await seedTerminals(page, 2)
    await page.evaluate(ids => { const h = window.__cateE2E!; h.moveNode(ids[0], { x: 20, y: 80 }); h.resizeNode(ids[0], { width: 320, height: 200 }); h.moveNode(ids[1], { x: 340, y: 80 }); h.resizeNode(ids[1], { width: 320, height: 200 }) }, ids)
    await expectDrawnAsStored(page)
    await bringNodeIntoView(page, ids[0], { x: 40, y: 120 })
    const grab = await tabGrabPoint(page, ids[1]); await page.mouse.click(grab.x, grab.y)
    await expect(nodeEl(page, ids[1])).toHaveAttribute('data-node-active', 'true')
    const edge = await page.locator(`[data-resize-frame-for="${ids[1]}"] [data-resize-overlay="left"]`).boundingBox()
    expect(edge).not.toBeNull()
    const ex = edge!.x + edge!.width / 2, ey = edge!.y + edge!.height / 2
    const screen = `[data-node-id="${ids[0]}"] .xterm-screen`
    const cursorOf = (sel: string) => page.evaluate(sel => getComputedStyle(document.querySelector(sel) as HTMLElement).cursor, sel)
    const before = await cursorOf(screen)
    await page.mouse.move(ex, ey); await page.mouse.down()
    for (const dx of [10, 20, -20, 30]) { await page.mouse.move(ex + dx, ey, { steps: 3 }); expect(await cursorOf(screen)).toBe('ew-resize') }
    // no per-gesture cursor stylesheet: no <style> whose rule coerces the cursor from a universal selector
    expect(await page.evaluate(() => [...document.head.querySelectorAll('style')].some(s => /\*,\s*\*::before,\s*\*::after\s*\{[^}]*cursor:/.test(s.textContent ?? '')))).toBe(false)
    await page.mouse.up()
    await expect.poll(() => cursorOf(screen)).toBe(before)
  })

  test('T-E-020 hand tool: grab over nodes, grabbing while panning', async () => {
    const page = await launch()
    await page.evaluate(() => { const h = window.__cateE2E!; h.showCanvas(); h.clearCanvas(); h.setZoom(1); h.resetViewport() })
    const [id] = await seedTerminals(page, 1)
    await page.evaluate(() => window.__cateE2E!.setCanvasTool('hand'))
    const box = (await page.locator(`[data-node-id="${id}"]`).boundingBox())!
    const cx = box.x + box.width / 2, cy = box.y + box.height / 2
    await page.mouse.move(cx, cy)
    const under = () => page.evaluate(({ x, y }) => getComputedStyle(document.elementFromPoint(x, y) as HTMLElement).cursor, { x: cx, y: cy })
    await expect.poll(under, { message: 'the hand tool shows grab over the node' }).toBe('grab')
    await page.mouse.down(); await page.mouse.move(cx + 40, cy + 10, { steps: 5 })
    expect(await under()).toBe('grabbing')
    await page.mouse.up()
    await expect.poll(under).toBe('grab')
    await page.evaluate(() => window.__cateE2E!.setCanvasTool('select'))
  })

  test('T-E-021 a click into a terminal 150ms after the last wheel event lands in the terminal (INV-06)', async () => {
    const page = await launch()
    await page.evaluate(() => { const h = window.__cateE2E!; h.showCanvas(); h.clearCanvas(); h.setZoom(1); h.resetViewport() })
    const [id] = await seedTerminals(page, 1)
    // placement scrolls the camera to the new terminal: let it finish before picking a background point
    await settleCamera(page)
    const bg = await freeBackgroundPoint(page)
    await page.mouse.move(bg.x, bg.y)
    for (let i = 0; i < 20; i++) await page.mouse.wheel(0.5, 2)
    expect(await page.evaluate(() => document.body.classList.contains('canvas-interacting'))).toBe(true)
    const t0 = Date.now()
    // eslint-disable-next-line playwright/no-wait-for-timeout -- the 150 ms after the last wheel event is the objective (INV-06), not a wait for a signal
    await page.waitForTimeout(150)
    // INV-06: the class must have lifted by 150ms after the last wheel event (timer granularity: ≤ 20ms late).
    await expect.poll(() => page.evaluate(() => document.body.classList.contains('canvas-interacting')), { timeout: 100 }).toBe(false)
    expect(Date.now() - t0).toBeLessThanOrEqual(150 + 60)
    const screen = (await page.locator(`[data-node-id="${id}"] .xterm-screen`).boundingBox())!
    const point = { x: screen.x + 30, y: screen.y + 30 }
    // The terminal accepts pointer input again: the hit-test lands on xterm, not on an inert overlay.
    expect(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.xterm'), point)).toBe(true)
    // The terminal was created focused, so focus alone cannot show the click arrived: record where the press lands.
    await page.evaluate(id => { const w = window as unknown as { __down: boolean[] }; w.__down = []; window.addEventListener('mousedown', e => w.__down.push(!!(e.target as HTMLElement).closest(`[data-node-id="${id}"] .xterm`)), { capture: true, once: true }) }, id)
    await page.mouse.click(point.x, point.y)
    expect(await page.evaluate(() => (window as unknown as { __down: boolean[] }).__down), 'the press lands in the terminal').toEqual([true])
    await expect.poll(() => page.evaluate(id => { const a = document.activeElement; return !!a && !!a.closest(`[data-node-id="${id}"]`) }, id)).toBe(true)
  })

  test('T-E-022 after every gesture type the canvas-interacting and canvas-zooming refcounts return to 0', async () => {
    const page = await launch()
    await page.evaluate(() => { const h = window.__cateE2E!; h.showCanvas(); h.clearCanvas(); h.setZoom(1); h.resetViewport() })
    const ids = await seedTerminals(page, 2)
    await page.evaluate(ids => { const h = window.__cateE2E!; h.moveNode(ids[0], { x: 20, y: 80 }); h.resizeNode(ids[0], { width: 320, height: 200 }); h.moveNode(ids[1], { x: 340, y: 80 }); h.resizeNode(ids[1], { width: 320, height: 200 }) }, ids)
    await expectDrawnAsStored(page)
    const counts = () => page.evaluate(() => ({ interacting: window.__cateE2E!.bodyClassRefCount('canvas-interacting'), zooming: window.__cateE2E!.bodyClassRefCount('canvas-zooming'), pinned: window.__cateE2E!.bodyClassRefCount('cate-cursor-ew-resize') }))
    const settled = (label: string) => expect.poll(counts, { message: `${label}: no class is left after the release` }).toEqual({ interacting: 0, zooming: 0, pinned: 0 })
    // Each gesture starts from the same view (zoom 1, both nodes in view), so one cannot push the next off screen.
    // Placed from the canvas's own corner, not the window's: a point 40 px into the window is app chrome over a
    // node there, so its tab has no pressable point.
    const canvasBox = (await page.locator('[data-canvas-container]').first().boundingBox())!
    const home = async () => {
      await page.evaluate(() => window.__cateE2E!.setZoom(1))
      await bringNodeIntoView(page, ids[0], { x: canvasBox.x + 40, y: canvasBox.y + 120 })
      await settleCamera(page)
    }
    const width = (id: string) => page.evaluate(id => window.__cateE2E!.nodes().find(n => n.id === id)!.size.width, id)

    // Each gesture is first seen to run (it holds its class, or moves the view, a node or an edge), then to release.
    await test.step('a wheel pan holds canvas-interacting, then releases it', async () => {
      await home(); const bg = await freeBackgroundPoint(page)
      await page.mouse.move(bg.x, bg.y); for (let i = 0; i < 20; i++) await page.mouse.wheel(0.5, 2)
      expect((await counts()).interacting, 'the wheel pan holds canvas-interacting').toBeGreaterThan(0)
      await settled('wheel-pan')
    })

    await test.step('a Meta+wheel zoom changes the zoom, then releases canvas-zooming', async () => {
      await home(); const bg = await freeBackgroundPoint(page)
      const zoom = (await page.evaluate(() => window.__cateE2E!.viewport())).zoom
      await page.mouse.move(bg.x, bg.y)
      await page.keyboard.down('Meta'); for (let i = 0; i < 10; i++) await page.mouse.wheel(0, -3); await page.keyboard.up('Meta')
      await expect.poll(async () => (await page.evaluate(() => window.__cateE2E!.viewport())).zoom, { message: 'the wheel zoomed in' }).toBeGreaterThan(zoom)
      await settled('wheel-zoom')
    })

    await test.step('a right-button pan holds canvas-interacting while held, then releases it', async () => {
      await home(); const bg = await freeBackgroundPoint(page)
      await page.mouse.move(bg.x, bg.y); await page.mouse.down({ button: 'right' }); await page.mouse.move(bg.x - 100, bg.y, { steps: 10 })
      expect((await counts()).interacting, 'the right-button pan holds canvas-interacting').toBeGreaterThan(0)
      await page.mouse.up({ button: 'right' })
      await settled('drag-pan')
    })

    await test.step('a marquee holds canvas-interacting while held, then releases it', async () => {
      await home(); const bg = await freeBackgroundPoint(page)
      await page.mouse.move(bg.x, bg.y); await page.mouse.down(); await page.mouse.move(bg.x - 150, bg.y - 120, { steps: 10 })
      expect((await counts()).interacting, 'the marquee holds canvas-interacting').toBeGreaterThan(0)
      await page.mouse.up()
      await settled('marquee')
    })

    await test.step('a node drag moves the node, then leaves no class', async () => {
      await home()
      const origin = await getNodeOrigin(page, ids[0])
      const grab = await tabGrabPoint(page, ids[0]); await page.mouse.move(grab.x, grab.y); await page.mouse.down(); await page.mouse.move(grab.x + 60, grab.y + 40, { steps: 10 }); await page.mouse.up()
      await expect.poll(() => getNodeOrigin(page, ids[0]), { message: 'the node moved' }).not.toEqual(origin)
      await settled('node-drag')
    })

    await test.step('a node-edge resize pins the resize cursor while held and changes the width, then releases', async () => {
      await home()
      const widthBefore = await width(ids[1])
      const g1 = await tabGrabPoint(page, ids[1]); await page.mouse.click(g1.x, g1.y)
      await expect(nodeEl(page, ids[1])).toHaveAttribute('data-node-active', 'true')
      // The free right edge, dragged outward: the node is at the terminal's minimum width (320), so pulling an
      // edge inward would clamp and change nothing, and ids[0] lies at its left edge.
      const edge = (await page.locator(`[data-resize-frame-for="${ids[1]}"] [data-resize-overlay="right"]`).boundingBox())!
      const ex = edge.x + edge.width / 2, ey = edge.y + edge.height / 2
      await page.mouse.move(ex, ey); await page.mouse.down(); await page.mouse.move(ex + 40, ey, { steps: 5 })
      expect((await counts()).pinned, 'the resize pins its cursor').toBeGreaterThan(0)
      await page.mouse.up()
      await expect.poll(() => width(ids[1]), { message: 'the resize widened the node' }).toBeGreaterThan(widthBefore)
      await settled('resize')
    })
  })

  test('T-E-037 the hand tool shows grab at every point over every node, focused or not, and grabbing while panning', async () => {
    const page = await launch()
    await page.evaluate(() => { const h = window.__cateE2E!; h.showCanvas(); h.clearCanvas(); h.setZoom(1); h.resetViewport() })
    const ids = await seedTerminals(page, 4)
    await page.evaluate(() => { window.__cateE2E!.createEditor({ x: 80, y: 520 }) })
    // The canvas holds five nodes; it mounts only those near the view (CanvasPanel.tsx viewport cull), and
    // placement has scrolled to the editor, so the first terminal is not drawn yet.
    await expect.poll(() => page.evaluate(() => window.__cateE2E!.nodes().length), { message: 'the canvas holds four terminals and an editor' }).toBe(5)
    // placement stacks new panels and scrolls to them: lay all five out inside the viewport
    await page.evaluate(() => { const h = window.__cateE2E!; h.nodes().forEach((n, i) => { h.moveNode(n.id, { x: 20 + (i % 3) * 280, y: 60 + Math.floor(i / 3) * 240 }); h.resizeNode(n.id, { width: 260, height: 200 }) }); h.setZoom(1); h.resetViewport() })
    await expectDrawnAsStored(page)
    await expect(page.locator('[data-node-id]'), 'all five nodes are drawn').toHaveCount(5)
    const canvas = (await page.locator('[data-canvas-container]').first().boundingBox())!
    expect(await page.locator('[data-unfocused-overlay]').count(), 'several unfocused nodes on the canvas').toBeGreaterThanOrEqual(3)
    await page.evaluate(() => window.__cateE2E!.setCanvasTool('hand'))
    let idle: Record<string, number> = {}
    await expect.poll(async () => { idle = await cursorsAt(page, canvas, 16, true); return Object.keys(idle) }, { message: 'every point over a node shows grab' }).toEqual(['grab'])
    // Five 260 × 200 nodes at a 16 px grid are ~1,000 points; most of them must really be probed.
    expect(idle.grab, 'points probed over nodes').toBeGreaterThan(800)
    // pan with the hand tool from a point over an unfocused node
    const box = (await page.locator(`[data-node-id="${ids[0]}"]`).boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down(); await page.mouse.move(box.x + box.width / 2 + 30, box.y + box.height / 2 + 10, { steps: 4 })
    const panning = await cursorsAt(page, canvas, 16, true)
    await page.mouse.up()
    expect(Object.keys(panning), JSON.stringify(panning)).toEqual(['grabbing'])
    await page.evaluate(() => window.__cateE2E!.setCanvasTool('select'))
  })

  test('T-E-038 during an edge resize the resize cursor holds at every point of the window', async () => {
    const page = await launch()
    await page.evaluate(() => { const h = window.__cateE2E!; h.showCanvas(); h.clearCanvas(); h.setZoom(1); h.resetViewport() })
    const ids = await seedTerminals(page, 4)
    await page.evaluate(ids => { const h = window.__cateE2E!; h.moveNode(ids[0], { x: 20, y: 80 }); h.resizeNode(ids[0], { width: 400, height: 200 }); h.moveNode(ids[1], { x: 420, y: 80 }); h.resizeNode(ids[1], { width: 400, height: 200 }); h.moveNode(ids[2], { x: 20, y: 340 }); h.moveNode(ids[3], { x: 420, y: 340 }); h.setZoom(1); h.resetViewport() }, ids)
    await expectDrawnAsStored(page)
    const grab = await tabGrabPoint(page, ids[1]); await page.mouse.click(grab.x, grab.y)
    await expect(nodeEl(page, ids[1])).toHaveAttribute('data-node-active', 'true')
    const edge = (await page.locator(`[data-resize-frame-for="${ids[1]}"] [data-resize-overlay="left"]`).boundingBox())!
    const viewport = await page.evaluate(() => ({ x: 0, y: 0, width: innerWidth, height: innerHeight }))
    await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2); await page.mouse.down()
    await page.mouse.move(edge.x + 30, edge.y + edge.height / 2, { steps: 4 })
    const during = await cursorsAt(page, viewport, 16)
    // the gesture still works with whatever carries the cursor in place
    await page.mouse.move(edge.x + 60, edge.y + edge.height / 2, { steps: 4 })
    await page.mouse.up()
    expect(Object.keys(during), JSON.stringify(during)).toEqual(['ew-resize'])
    await expect.poll(async () => {
      const after = await cursorsAt(page, viewport, 16)
      return (after['ew-resize'] ?? 0) / Object.values(after).reduce((a, b) => a + b, 0)
    }, { message: 'released after mouseup: only the edge bands keep a resize cursor' }).toBeLessThan(0.05)
    const widths = await page.evaluate(ids => ids.slice(0, 2).map(id => window.__cateE2E!.nodes().find(n => n.id === id)!.size.width), ids)
    expect(widths[0]).toBeGreaterThan(440); expect(widths[1]).toBeLessThan(360)
  })
})
