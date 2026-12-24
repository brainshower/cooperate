// UI Performance — a resize leaves focus, input and the cursor as they were before the cursor shield — Phase 10 Stage A.2 (REQ-023, INV-03)
// Test Plan: ui-performance §4.6.1
// INV-03: a resize leaves focus, the release targets and the cursor at rest exactly as before Sub-phase A,
// and a lost mouseup can never leave the cursor shield eating the next click. Pointerup, dblclick and a
// second button's press, release and auxclick reach the element under the pointer, as they did before the
// shield. These are the regression tests for GAP-013, GAP-014, GAP-016 and GAP-018 (UI Performance Gaps.md),
// cases T-E-039 … T-E-045; INV-03 is the invariant they hold.
// Functional spec (runs under test:e2e:ci). One app per test, closed in afterEach so a failure keeps its
// evidence. Apart from the dock divider's attribute below (added later, E2E-141), it uses only helpers that exist
// on the baseline build, so the same file run against `dd44ea26` states the baseline's behaviour.
// The dock divider is found by its contract attribute, [data-dock-resize-handle] (DockResizeHandle.tsx).
import { test, expect } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import { launchApp, closeApp } from './fixtures/electron-app'
import { seedTerminals } from './fixtures/perfSeed'

let app: ElectronApplication | undefined
async function launch() { const launched = await launchApp(); app = launched.electronApp; return launched.mainWindow }

test.afterEach(async () => { if (app) await closeApp(app); app = undefined })

async function layout(page: Page): Promise<string[]> {
  await page.evaluate(() => { const h = window.__cateE2E!; h.showCanvas(); h.clearCanvas(); h.setZoom(1); h.resetViewport() })
  const ids = await seedTerminals(page, 3)
  // ids[0] | ids[1] share a border; ids[2] stands alone with free canvas to its right
  await page.evaluate(ids => { const h = window.__cateE2E!; h.moveNode(ids[0], { x: 20, y: 80 }); h.resizeNode(ids[0], { width: 400, height: 200 }); h.moveNode(ids[1], { x: 420, y: 80 }); h.resizeNode(ids[1], { width: 400, height: 200 }); h.moveNode(ids[2], { x: 20, y: 340 }); h.resizeNode(ids[2], { width: 400, height: 200 }); h.setZoom(1); h.resetViewport() }, ids)
  await expectDrawnAsStored(page)
  return ids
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
/** No window is focused once clearPanelFocus has run. */
async function clearFocus(page: Page): Promise<void> {
  await page.evaluate(() => window.__cateE2E!.clearPanelFocus())
  await expect(page.locator('[data-node-active="true"]')).toHaveCount(0)
}
const snap = (page: Page, id: string) => page.evaluate(id => {
  const node = document.querySelector(`[data-node-id="${id}"]`) as HTMLElement
  const r = node.getBoundingClientRect()
  const a = document.activeElement as HTMLElement | null
  return {
    nodeActive: node.getAttribute('data-node-active'),
    activeNodes: document.querySelectorAll('[data-node-active="true"]').length,
    activeElement: `${a?.tagName}.${String(a?.className).split(' ')[0]}`,
    activeElementInNode: !!a && node.contains(a),
    cursorAtCentre: getComputedStyle(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) as HTMLElement).cursor,
  }
}, id)
/** Waits until the node's terminal has re-fit to the node's size: after a harness resize its screen keeps the
 *  old grid until the ResizeObserver's debounced fit runs (TerminalPanel.tsx runFit), and until then the screen
 *  overflows the node, so its centre can lie outside the node. */
async function expectTerminalFitted(page: Page, id: string): Promise<void> {
  await expect.poll(() => page.evaluate(id => {
    const node = document.querySelector(`[data-node-id="${id}"]`)
    const screen = node?.querySelector('.xterm-screen')
    if (!node || !screen) return `${id} has no terminal screen`
    const n = node.getBoundingClientRect(), s = screen.getBoundingClientRect()
    const inside = s.width > 0 && s.height > 0 && s.left >= n.left - 1 && s.top >= n.top - 1 && s.right <= n.right + 1 && s.bottom <= n.bottom + 1
    return inside ? '' : `screen ${[s.left, s.top, s.width, s.height].map(Math.round).join(',')} overflows node ${[n.left, n.top, n.width, n.height].map(Math.round).join(',')}`
  }, id), { message: 'the terminal has re-fit to its node' }).toBe('')
}
async function focusNode(page: Page, id: string): Promise<void> {
  await clearFocus(page)
  await expectDrawnAsStored(page)
  await expectTerminalFitted(page, id)
  const c = (await page.locator(`[data-node-id="${id}"] .xterm-screen`).boundingBox())!
  await page.mouse.click(c.x + c.width / 2, c.y + c.height / 2)
  // the node is active and its terminal holds keyboard focus
  await expect.poll(() => page.evaluate(id => { const n = document.querySelector(`[data-node-id="${id}"]`); return n?.getAttribute('data-node-active') === 'true' && n.contains(document.activeElement) }, id)).toBe(true)
}
/** The right dock zone's divider: the horizontal handle placed just before that zone (MainWindowShell.tsx). */
const rightDockDivider = (page: Page) => page.locator('[data-dock-resize-handle="horizontal"]:has(+ [data-dock-zone="right"])')
const shieldUp = (page: Page) => page.evaluate(() => document.body.classList.contains('canvas-interacting'))
async function edgeCentre(page: Page, id: string, edge: string): Promise<{ x: number; y: number }> {
  const b = (await page.locator(`[data-resize-frame-for="${id}"] [data-resize-overlay="${edge}"]`).boundingBox())!
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
}
const recordEvents = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { __ev: string[] }
  w.__ev = []
  const name = (t: EventTarget | null): string => { const e = t as HTMLElement | null; if (!e?.tagName) return String(t); if (e.hasAttribute('data-cate-cursor-shield')) return 'SHIELD'; if (e === document.body) return 'BODY'; return e.closest('[data-node-id]') ? 'in-node' : e.closest('[data-canvas-container]') ? 'in-canvas' : 'elsewhere' }
  for (const t of ['mousedown', 'mouseup', 'click']) window.addEventListener(t, e => w.__ev.push(`${t}:${name(e.target)}`), true)
})
const events = (page: Page) => page.evaluate(() => { const w = window as unknown as { __ev: string[] }; const out = w.__ev.slice(); w.__ev.length = 0; return out })

// Each event of these kinds, as a listener on `document` sees it, and whether its target is the element under
// the pointer (the topmost element there other than the cursor shield) when it arrives.
const recordTargets = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { __tg: { type: string; button: number; underPointer: boolean; target: string }[]; __focusMoves: number }
  w.__tg = []; w.__focusMoves = 0
  const under = (x: number, y: number) => document.elementsFromPoint(x, y).find(el => !el.hasAttribute('data-cate-cursor-shield')) ?? null
  const label = (t: EventTarget | null) => { const e = t as HTMLElement | null; return !e?.tagName ? String(t) : e.hasAttribute('data-cate-cursor-shield') ? 'SHIELD' : e === document.body ? 'BODY' : `${e.tagName}.${String(e.className).split(' ')[0]}` }
  for (const t of ['pointerup', 'mousedown', 'mouseup', 'click', 'auxclick', 'dblclick']) {
    document.addEventListener(t, e => { const m = e as MouseEvent; w.__tg.push({ type: t, button: m.button, underPointer: m.target === under(m.clientX, m.clientY), target: label(m.target) }) })
  }
  document.addEventListener('focusout', () => { w.__focusMoves++ }, true)
})
// What was recorded since the last call, which clears it; `keep` reads without clearing (for polling).
const targets = (page: Page, keep = false) => page.evaluate(keep => { const w = window as unknown as { __tg: { type: string; button: number; underPointer: boolean; target: string }[]; __focusMoves: number }; const out = { events: w.__tg.slice(), focusMoves: w.__focusMoves }; if (!keep) { w.__tg.length = 0; w.__focusMoves = 0 } return out }, keep)
const summary = (ev: { type: string; button: number; underPointer: boolean; target: string }[]) => ev.map(e => `${e.type}/${e.button}:${e.target}${e.underPointer ? '' : '(NOT under pointer)'}`).join(' ')

test.describe('focus and input after a resize', () => {
  // One test per kind of resize: ids[2] has free canvas to its right; ids[1] shares its left border with ids[0].
  for (const [label, index, edge] of [['an edge resize', 2, 'right'], ['a shared-border resize', 1, 'left']] as const) {
    test(`T-E-039 after ${label}, focus state, active element, release targets and the cursor at rest are the baseline's`, async () => {
      const page = await launch()
      const ids = await layout(page)
      await recordEvents(page)
      const id = ids[index]
      await focusNode(page, id)
      const before = await snap(page, id)
      expect(before, label).toMatchObject({ nodeActive: 'true', activeNodes: 1, activeElementInNode: true })
      const widthBefore = await page.evaluate(id => window.__cateE2E!.nodes().find(n => n.id === id)!.size.width, id)
      const p = await edgeCentre(page, id, edge)
      await page.mouse.move(p.x, p.y); await events(page)
      await page.mouse.down(); await page.mouse.move(p.x + 40, p.y, { steps: 6 })
      expect((await snap(page, id)).nodeActive, `${label}: focused during the gesture`).toBe('true')
      await page.mouse.up()
      await expect.poll(async () => { const s = await snap(page, id); return { nodeActive: s.nodeActive, activeNodes: s.activeNodes } }, { message: `${label}: the node loses focus` }).toEqual({ nodeActive: 'false', activeNodes: 0 })
      const after = await snap(page, id)
      expect(await page.evaluate(id => window.__cateE2E!.nodes().find(n => n.id === id)!.size.width, id), `${label}: the resize happened`).not.toBe(widthBefore)
      // Baseline: the release lands on what is under the pointer, the click on the world layer, and that click unfocuses the node.
      const ev = await events(page)
      expect(ev.filter(e => e.startsWith('click:')), `${label}: one click, on the world layer, none on the body — ${ev.join(' ')}`).toEqual(['click:in-canvas'])
      expect(ev.filter(e => e.startsWith('mouseup:') && e !== 'mouseup:SHIELD' && e !== 'mouseup:BODY'), `${label}: the release reaches what is under the pointer — ${ev.join(' ')}`).toHaveLength(1)
      expect(after.activeElement, `${label}: keyboard focus stays where it was`).toBe(before.activeElement)
      expect(after.activeElementInNode, label).toBe(true)
      expect(after.cursorAtCentre, `${label}: the unfocused node shows the default cursor`).toBe('default')
      await expect.poll(() => page.evaluate(() => [...document.body.classList].filter(c => /^cate-cursor-|^canvas-interacting$/.test(c))), { message: `${label}: no pin class is left` }).toEqual([])
    })
  }

  test('T-E-040 a swallowed mouseup during a node-edge resize: once the watchdog has cleared the lock, the next click reaches a panel', async () => {
    const page = await launch()
    const ids = await layout(page)
    await clearFocus(page)
    const p = await edgeCentre(page, ids[2], 'right')
    await page.mouse.move(p.x, p.y)
    await page.mouse.down(); await page.mouse.move(p.x + 30, p.y, { steps: 5 })
    expect(await shieldUp(page)).toBe(true)
    await page.evaluate(() => window.addEventListener('mouseup', e => e.stopImmediatePropagation(), { capture: true, once: true }))
    await page.mouse.up()
    await page.mouse.move(p.x + 31, p.y) // an idle pointer with no button down
    await expect.poll(() => shieldUp(page), { timeout: 5_000, message: 'the watchdog released the lock' }).toBe(false)
    const c = (await page.locator(`[data-node-id="${ids[0]}"] .xterm-screen`).boundingBox())!
    const point = { x: c.x + c.width / 2, y: c.y + c.height / 2 }
    expect(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('[data-node-id]'), point), 'nothing covers the panel').toBe(true)
    await page.mouse.click(point.x, point.y)
    await expect.poll(() => page.evaluate(id => document.querySelector(`[data-node-id="${id}"]`)?.getAttribute('data-node-active'), ids[0])).toBe('true')
  })

  test('T-E-041 the dock resize handle: a drag resizes, releases cleanly, and a swallowed mouseup never leaves the shield to take the next click', async () => {
    const page = await launch()
    const ids = await layout(page)
    // dock the third terminal on the right: the shell puts a DockResizeHandle between the canvas and that zone
    await page.evaluate(id => { const h = window.__cateE2E!; h.movePanelToZone(h.nodes().find(n => n.id === id)!.panelId, 'right') }, ids[2])
    const handle = rightDockDivider(page)
    await expect(handle).toBeVisible()
    const pinned = () => page.evaluate(() => [...document.body.classList].filter(c => /^cate-cursor-|^canvas-interacting$/.test(c)).sort())
    const at = async () => { const b = (await handle.boundingBox())!; return { x: b.x + b.width / 2, y: b.y + b.height / 2 } }
    // a driven drag
    let h = await at()
    await page.mouse.move(h.x, h.y); await page.mouse.down(); await page.mouse.move(h.x - 40, h.y, { steps: 5 })
    expect(await pinned()).toEqual(['canvas-interacting', 'cate-cursor-col-resize'])
    expect(await page.evaluate(() => getComputedStyle(document.elementFromPoint(60, innerHeight - 60) as HTMLElement).cursor), 'the resize cursor holds far from the handle').toBe('col-resize')
    await page.mouse.up()
    await expect.poll(pinned, { message: 'the release clears every pin class' }).toEqual([])
    expect(Math.abs((await at()).x - h.x), 'the handle moved').toBeGreaterThan(20)
    // a swallowed mouseup
    h = await at()
    await page.mouse.move(h.x, h.y); await page.mouse.down(); await page.mouse.move(h.x - 20, h.y, { steps: 4 })
    await page.evaluate(() => window.addEventListener('mouseup', e => e.stopImmediatePropagation(), { capture: true, once: true }))
    await page.mouse.up()
    await page.mouse.move(h.x - 21, h.y)
    await expect.poll(() => shieldUp(page), { timeout: 5_000, message: 'the watchdog released the lock' }).toBe(false)
    expect(await pinned(), 'no pin class is left').toEqual([])
    expect(await page.evaluate(() => getComputedStyle(document.querySelector('[data-cate-cursor-shield]') as HTMLElement).display), 'the shield is hidden').toBe('none')
    // The swallowed release leaves the handle's own drag live until the next mouseup, so the divider follows the
    // pointer wherever it goes (it would on the baseline too) and no panel can be reached by moving to it. What the
    // shield must not do is take that next click: the press lands on the divider (which begins a drag of its own,
    // so its release passes through the shield and is handed on), and the click is not the body's.
    await recordEvents(page)
    await page.mouse.down(); await page.mouse.up()
    await expect.poll(pinned, { message: 'the release ends the stale drag and leaves no pin class' }).toEqual([])
    const ev = await events(page)
    expect(ev.filter(e => e.startsWith('mousedown:')), ev.join(' ')).toEqual(['mousedown:elsewhere'])
    expect(ev.filter(e => e.startsWith('click:')), ev.join(' ')).toEqual(['click:elsewhere'])
    // that release ended the stale drag; the click after it reaches a panel
    const id = ids[0]
    const c = (await page.locator(`[data-node-id="${id}"] .xterm-screen`).boundingBox())!
    await page.mouse.click(c.x + 40, c.y + c.height / 2)
    await expect.poll(() => page.evaluate(id => document.querySelector(`[data-node-id="${id}"]`)?.getAttribute('data-node-active'), id)).toBe('true')
  })

  // One test per kind of resize, as in T-E-039.
  for (const [label, index, edge] of [['an edge resize', 2, 'right'], ['a shared-border resize', 1, 'left']] as const) {
    test(`T-E-042 at the end of ${label}, one pointerup and one mouseup arrive and the pointerup reaches the element under the pointer`, async () => {
      const page = await launch()
      const ids = await layout(page)
      await recordTargets(page)
      const id = ids[index]
      await focusNode(page, id)
      const p = await edgeCentre(page, id, edge)
      await page.mouse.move(p.x, p.y); await targets(page)
      await page.mouse.down(); await page.mouse.move(p.x + 40, p.y, { steps: 6 })
      expect(await shieldUp(page), 'the shield is up').toBe(true)
      await page.mouse.up()
      await expect.poll(() => shieldUp(page), { message: 'the release lowers the shield' }).toBe(false)
      const { events } = await targets(page)
      const ups = events.filter(e => e.type === 'pointerup')
      expect(ups, `${edge}: one pointerup — ${summary(events)}`).toHaveLength(1)
      expect(ups[0].underPointer, `${edge}: the pointerup reaches the element under the pointer — ${summary(events)}`).toBe(true)
      expect(events.filter(e => e.type === 'mouseup'), `${edge}: one mouseup — ${summary(events)}`).toHaveLength(1)
    })
  }

  test('T-E-043 a double click on a node\'s resize edge reaches the edge, not the body', async () => {
    const page = await launch()
    const ids = await layout(page)
    await recordTargets(page)
    await focusNode(page, ids[2])
    const e = await edgeCentre(page, ids[2], 'right')
    await page.mouse.move(e.x, e.y); await targets(page)
    await page.mouse.dblclick(e.x, e.y)
    await expect.poll(async () => (await targets(page, true)).events.filter(x => x.type === 'dblclick').map(x => x.underPointer), { message: 'node edge: one dblclick, on the edge' }).toEqual([true])
    const ev = (await targets(page)).events
    expect(ev.filter(x => x.type === 'dblclick')[0].target, summary(ev)).not.toBe('BODY')
  })

  test('T-E-044 a middle button pressed and released mid-resize reaches the element under the pointer and moves no keyboard focus', async () => {
    const page = await launch()
    const ids = await layout(page)
    await recordTargets(page)
    // a middle button pressed and released during a left-button resize: its press, release and auxclick reach the
    // node under the pointer, and keyboard focus does not move
    await focusNode(page, ids[2])
    const m = await edgeCentre(page, ids[2], 'right')
    await page.mouse.move(m.x, m.y)
    await page.mouse.down(); await page.mouse.move(m.x - 60, m.y, { steps: 6 })
    expect(await shieldUp(page), 'the shield is up').toBe(true)
    await targets(page)
    await page.mouse.down({ button: 'middle' }); await page.mouse.up({ button: 'middle' })
    await expect.poll(async () => (await targets(page, true)).events.filter(x => x.button === 1 && x.type !== 'pointerup').map(x => x.type), { message: 'the middle button\'s press, release and auxclick arrive' }).toEqual(['mousedown', 'mouseup', 'auxclick'])
    const mid = await targets(page)
    const middle = mid.events.filter(x => x.button === 1)
    expect(middle.every(x => x.underPointer), `the middle button's events reach the element under the pointer — ${summary(mid.events)}`).toBe(true)
    expect(mid.focusMoves, 'keyboard focus does not move').toBe(0)
    await page.mouse.up()
  })

  test('T-E-045 a double click on a dock divider reaches the divider, and every pointerup reaches the element under the pointer', async () => {
    const page = await launch()
    const ids = await layout(page)
    await recordTargets(page)
    await page.evaluate(id => { const h = window.__cateE2E!; h.movePanelToZone(h.nodes().find(n => n.id === id)!.panelId, 'right') }, ids[2])
    const handle = rightDockDivider(page)
    await expect(handle).toBeVisible()
    const b = (await handle.boundingBox())!
    const h = { x: b.x + b.width / 2, y: b.y + b.height / 2 }
    await page.mouse.move(h.x, h.y); await targets(page)
    await page.mouse.dblclick(h.x, h.y)
    await expect.poll(async () => (await targets(page, true)).events.filter(x => x.type === 'dblclick').map(x => x.underPointer), { message: 'dock divider: one dblclick, on the divider' }).toEqual([true])
    const ev = (await targets(page)).events
    expect(await page.evaluate(({ x, y }) => (document.elementFromPoint(x, y) as HTMLElement).closest('[data-dock-resize-handle]') !== null, h), 'the element under the pointer is the divider').toBe(true)
    expect(ev.filter(x => x.type === 'pointerup').every(x => x.underPointer), summary(ev)).toBe(true)
  })
})
