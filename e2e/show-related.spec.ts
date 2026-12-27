// Agent activity — the all-agents mode: what every agent on the canvas is touching, as pulses — Phase 14 (REQ-001–REQ-022)
// Test Plan: window-relations §4
// The pulse cases T-E-028–032 come from Amendment A1, the A-E-… titles from the Window
// Relations Update, and T-E-033 is the Update's A.4 opaque-base case renumbered from the
// shared T-E-027 (E2E-266); the plan's §4 notes bind all of these over it.
import { test, expect } from '@playwright/test'
import { launchSwitcherFixture, type SwitcherFixture } from './fixtures/switcher-app'
import { addAccess, injectOverviews, overview, resource, file, relations, openView, pulsesOf, AGENT_COLORS } from './fixtures/show-related'
import { openInstead } from './fixtures/workspace-switch'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
let f: SwitcherFixture

test.afterEach(async () => { if (f) await f.close() })

type Point = { x: number; y: number }
type Box = { origin: Point; size: { width: number; height: number } }
const rgb = (hex: string) => `rgb(${[1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`
const nodeRect = async (nodeId: string): Promise<Box> => (await f.page.evaluate(() => window.__cateE2E!.nodes())).find(n => n.id === nodeId)!
/** Which side of the rect a point lies on, within ±1 world unit; null when it is not on the border. */
function sideOf(p: Point, r: Box): 'left' | 'right' | 'top' | 'bottom' | null {
  const left = r.origin.x, right = left + r.size.width, top = r.origin.y, bottom = top + r.size.height
  const inX = p.x >= left - 1 && p.x <= right + 1, inY = p.y >= top - 1 && p.y <= bottom + 1
  if (inY && Math.abs(p.x - left) <= 1) return 'left'
  if (inY && Math.abs(p.x - right) <= 1) return 'right'
  if (inX && Math.abs(p.y - top) <= 1) return 'top'
  if (inX && Math.abs(p.y - bottom) <= 1) return 'bottom'
  return null
}
const centre = (r: Box): Point => ({ x: r.origin.x + r.size.width / 2, y: r.origin.y + r.size.height / 2 })
/** The concept's edge(): where the line from r's centre toward p crosses r's border. */
function edgePoint(r: Box, p: Point): Point {
  const c = centre(r), dx = p.x - c.x, dy = p.y - c.y
  const t = Math.min(dx ? r.size.width / 2 / Math.abs(dx) : Infinity, dy ? r.size.height / 2 / Math.abs(dy) : Infinity)
  return { x: c.x + dx * t, y: c.y + dy * t }
}
const close = (a: Point, b: Point, within = 1) => Math.hypot(a.x - b.x, a.y - b.y) <= within

test('T-E-014 / A-E-01 two Pi windows and a Pi sub-agent window: turned on with nothing selected, each one\'s write pulses from its own window in its own colour; the parent → child spawn link exists', async () => {
  f = await launchSwitcherFixture()
  const parent = await f.page.evaluate(() => window.__cateE2E!.seedCateAgentChat({ x: 60, y: 60 }, []))
  const child = await f.page.evaluate(() => window.__cateE2E!.seedCateAgentChat({ x: 600, y: 60 }, []))
  const other = await f.page.evaluate(() => window.__cateE2E!.seedCateAgentChat({ x: 1140, y: 60 }, []))
  const editors = [await f.editor({ x: 60, y: 560 }), await f.editor({ x: 600, y: 560 }), await f.editor({ x: 1140, y: 560 })]
  const ws = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
  const id = (chatId: string) => `cate-agent:${ws}:cate-direct:${chatId}`
  const childOverview = overview(id(child.chatId), child.panelId, ws, { resources: [resource(editors[1].panelId, { type: 'editor', access: 'write' })] }, AGENT_COLORS[1])
  childOverview.actor.parentId = id(parent.chatId)
  const parentOverview = overview(id(parent.chatId), parent.panelId, ws, { resources: [resource(editors[0].panelId, { type: 'editor', access: 'write' })],
    subAgents: [{ actor: childOverview.actor, status: 'working', goal: null, activity: null, activityKind: null, since: '', startedAt: '', stalled: false, windowOpen: true, canReopen: false }] }, AGENT_COLORS[0])
  const otherOverview = overview(id(other.chatId), other.panelId, ws, { resources: [resource(editors[2].panelId, { type: 'editor', access: 'write' })] }, AGENT_COLORS[2])
  await injectOverviews(f.app, ws, [parentOverview, childOverview, otherOverview])
  await f.page.evaluate(() => { window.__cateE2E!.clearPanelFocus(); window.__cateE2E!.selectRelationWindows([]) })
  await openView(f.page)
  await expect.poll(() => relations(f.page).then(v => v?.connections.length)).toBe(4)
  const nodeOf = (panelId: string) => f.page.evaluate(p => window.__cateE2E!.nodeForPanel(p), panelId)
  const spawn = (await relations(f.page))!.connections.find(c => c.kind === 'spawn')!
  expect([spawn.agentNodeId, spawn.otherNodeId]).toEqual([await nodeOf(parent.panelId), await nodeOf(child.panelId)])
  expect(await pulsesOf(f.page)).toEqual([])
  const agents = [[parentOverview, parent, editors[0], AGENT_COLORS[0]], [childOverview, child, editors[1], AGENT_COLORS[1]], [otherOverview, other, editors[2], AGENT_COLORS[2]]] as const
  for (const [o, , editor] of agents) await addAccess(f.app, ws, o.actor.id, `panel:${editor.panelId}`, 'write')
  await expect.poll(async () => (await pulsesOf(f.page)).length).toBe(3)
  const pulses = await pulsesOf(f.page)
  for (const [o, chat, editor, color] of agents) {
    const p = pulses.find(x => x.actorId === o.actor.id)!
    expect(p).toMatchObject({ verb: 'wrote', from: await nodeOf(chat.panelId), to: editor.nodeId, color })
    await expect(f.page.locator(`[data-relation-pulse="${p.id}"] circle:nth-of-type(2)`)).toHaveCSS('fill', rgb(color))
  }
})

/** An agent-created (always live) browser opened by a real actor terminal, placed by the test. */
async function liveBrowser(name: string, origin: Point, size: { width: number; height: number }) {
  const url = f.pageUrl(name)
  const { readyActorTerminal, runCate } = await import('./fixtures/workspace-cli-terminal')
  const terminal = await readyActorTerminal(f.page, { x: 80, y: 1400 })
  const browser = JSON.parse(await runCate(f.page, terminal, 'browser', 'open', url, '--json')) as { panelId: string }
  await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.browserReady(id), browser.panelId), { timeout: 30_000 }).toBe(true)
  const nodeId = (await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), browser.panelId))!
  await f.page.evaluate(({ id, origin, size }) => { window.__cateE2E!.resizeNode(id, size); window.__cateE2E!.moveNode(id, origin) }, { id: nodeId, origin, size })
  // Park the actor terminal away from the scene.
  await f.page.evaluate(id => window.__cateE2E!.moveNode(id, { x: 80, y: 3000 }), terminal)
  await f.page.evaluate(() => { window.__cateE2E!.setZoom(1); window.__cateE2E!.resetViewport() })
  const live = () => f.page.evaluate(id => window.__cateE2E!.browserLivePages().find(p => p.panelId === id) ?? null, browser.panelId)
  await expect.poll(async () => (await live())?.live, { timeout: 15_000 }).toBe(true)
  return { panelId: browser.panelId, nodeId, live }
}
const livePages = () => f.page.evaluate(() => window.__cateE2E!.browserLivePages().map(p => ({ panelId: p.panelId, live: p.live })))

const viewport = () => f.page.evaluate(() => window.__cateE2E!.viewport())
const settled = () => expect.poll(() => f.page.evaluate(() => window.__cateE2E!.cameraAnimating())).toBe(false)
async function seedView() {
  f = await launchSwitcherFixture()
  const a = await f.editor({ x: 60, y: 100 }), b = await f.editor({ x: 530, y: 100 }), c = await f.editor({ x: 1000, y: 100 })
  await f.page.evaluate(ids => { for (const id of ids) window.__cateE2E!.resizeNode(id, { width: 380, height: 300 }); window.__cateE2E!.setZoom(1); window.__cateE2E!.resetViewport() }, [a.nodeId,b.nodeId,c.nodeId])
  const ws = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
  const actor = overview('fixture:agent', a.panelId, ws, { resources: [resource(b.panelId, { access: 'write' })] })
  await injectOverviews(f.app, ws, [actor])
  await f.page.evaluate(id => window.__cateE2E!.focusPanel(id), a.panelId)
  await settled()
  return { a,b,c,ws,actor }
}
/** Turn the mode on with the chord; selection plays no part (item 1). */
async function turnOn() {
  await openView(f.page)
  await expect.poll(() => relations(f.page)).not.toBeNull()
  await settled()
  // eslint-disable-next-line playwright/no-wait-for-timeout -- Allow the view entry transition to finish before sampling live pulse geometry; it exposes no settled event.
  await f.page.waitForTimeout(170)
}
const headOf = (id: string) => f.page.locator(`[data-relation-pulse="${id}"] circle:nth-of-type(2)`)
/** A write from the fixture agent (window a) to window w, which sends one pulse a → w. */
const write = (ws: string, w: { panelId: string }) => addAccess(f.app, ws, 'fixture:agent', `panel:${w.panelId}`, 'write')
/** Functional E2E zeroes CSS transitions (e2eAnimations.ts); timing tests restore real CSS. */
const realTransitions = () => f.page.evaluate(() => document.querySelector('[data-cate-e2e-no-animations]')?.remove())

test('T-E-015 / A-E-02 two agents read and drive one live browser: their pulses end on its edge, take candidate 0 unmasked, and the page stays live', async () => {
  const { a, c, ws } = await seedView()
  const browser = await liveBrowser('Shared page', { x: 470, y: 520 }, { width: 420, height: 320 })
  await injectOverviews(f.app, ws, [
    overview('fixture:driver', a.panelId, ws, { resources: [resource(browser.panelId, { access: 'write' })] }, AGENT_COLORS[0]),
    overview('fixture:reader', c.panelId, ws, { resources: [resource(browser.panelId, { access: 'read' })] }, AGENT_COLORS[1]),
  ])
  const before = await livePages()
  await turnOn()
  expect((await relations(f.page))!.connections.map(x => x.otherNodeId)).toEqual([browser.nodeId, browser.nodeId])
  await addAccess(f.app, ws, 'fixture:driver', `panel:${browser.panelId}`, 'write')
  await addAccess(f.app, ws, 'fixture:reader', `panel:${browser.panelId}`, 'read')
  await expect.poll(async () => (await pulsesOf(f.page)).filter(p => p.ends).length).toBe(2)
  const rect = await nodeRect(browser.nodeId)
  const pulses = await pulsesOf(f.page)
  const drove = pulses.find(p => p.actorId === 'fixture:driver')!, read = pulses.find(p => p.actorId === 'fixture:reader')!
  expect(drove).toMatchObject({ verb: 'drove', to: browser.nodeId, candidate: 0, masked: false })
  expect(read).toMatchObject({ verb: 'read', from: browser.nodeId, candidate: 0, masked: false })
  expect(sideOf(drove.ends!.to, rect)).not.toBeNull()
  expect(sideOf(read.ends!.from, rect)).not.toBeNull()
  expect(await livePages()).toEqual(before)
})

test('T-E-006 / A-E-03 turning on with nothing selected works; with no Pi window nothing is drawn and no window changes look; no pill', async () => {
  const { ws } = await seedView()
  await injectOverviews(f.app, ws, [])
  await f.page.evaluate(() => { window.__cateE2E!.clearPanelFocus(); window.__cateE2E!.selectRelationWindows([]) })
  const looks = () => f.page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-node-id]')].map(el => [el.dataset.nodeId, getComputedStyle(el).opacity, getComputedStyle(el).filter]))
  const before = { view: await viewport(), looks: await looks() }
  await turnOn()
  expect((await relations(f.page))!.connections).toEqual([])
  await expect(f.page.locator('[data-relation-layer] path, [data-relation-layer] circle, [data-relation-label], [data-relation-marker]')).toHaveCount(0)
  await expect(f.page.getByTestId('show-related-pill')).toHaveCount(0)
  expect(await looks()).toEqual(before.looks)
  expect(await viewport()).toEqual(before.view)
})

test('T-E-007 / A-E-04 turning on and off keeps the selection and keyboard focus', async () => {
  const { a,b,c } = await seedView()
  const editorInput = f.page.locator(`[data-node-id="${a.nodeId}"] .monaco-editor textarea`).first()
  await editorInput.focus()
  await f.page.evaluate(ids => window.__cateE2E!.selectRelationWindows(ids), [a.nodeId,b.nodeId,c.nodeId])
  await expect(editorInput).toBeFocused()
  const before = await f.page.evaluate(() => { Object.assign(window, { relationFocusBefore: document.activeElement }); return window.__cateE2E!.nodes() })
  const activeBefore = await f.page.evaluate(() => window.__cateE2E!.activePanelId())
  expect(activeBefore).toBeTruthy()
  for (const expected of [true, false]) {
    await openView(f.page)
    await expect.poll(async () => (await relations(f.page)) !== null).toBe(expected)
    await expect(editorInput).toBeFocused()
    expect(await f.page.evaluate(() => document.activeElement === (window as unknown as { relationFocusBefore: Element }).relationFocusBefore)).toBe(true)
    expect(await f.page.evaluate(() => window.__cateE2E!.activePanelId())).toBe(activeBefore)
    expect(await f.page.evaluate(() => window.__cateE2E!.nodes())).toEqual(before)
  }
})

test('T-E-008 / A-E-05 turning on with a Pi window off screen does not move the camera; zooming out shows its pulse', async () => {
  const { a, b, ws } = await seedView()
  await f.page.evaluate(id => window.__cateE2E!.moveNode(id, { x: 3000, y: 200 }), a.nodeId)
  await f.page.evaluate(id => window.__cateE2E!.focusPanel(id), b.panelId)
  await settled()
  const before = await viewport()
  await turnOn()
  // eslint-disable-next-line playwright/no-wait-for-timeout -- Observe that the view and camera remain unchanged after the gesture; absence has no completion event.
  await f.page.waitForTimeout(400)
  expect(await viewport()).toEqual(before)
  await f.page.evaluate(() => { window.__cateE2E!.setZoom(0.3); window.__cateE2E!.resetViewport() })
  await settled()
  await write(ws, b)
  await expect.poll(async () => (await pulsesOf(f.page)).length).toBe(1)
  const id = (await pulsesOf(f.page))[0].id
  await expect(headOf(id)).toBeVisible()
  const area = (await f.page.locator('[data-canvas-container]').first().boundingBox())!
  const head = (await headOf(id).boundingBox())!
  expect(head.x).toBeGreaterThanOrEqual(area.x); expect(head.x + head.width).toBeLessThanOrEqual(area.x + area.width)
  expect(head.y).toBeGreaterThanOrEqual(area.y); expect(head.y + head.height).toBeLessThanOrEqual(area.y + area.height)
})

test('T-E-009 / A-E-06 with the mode on, clicks focus windows, clear the selection, open the context menu and work in the sidebars; the mode stays on after each', async () => {
  const { c } = await seedView()
  await turnOn()
  const before = await viewport()
  await f.page.locator(`[data-node-id="${c.nodeId}"]`).first().click({ position: { x: 30, y: 70 } })
  await expect.poll(async () => (await f.page.evaluate(() => window.__cateE2E!.nodes())).find(n => n.id === c.nodeId)?.active).toBe(true)
  expect(await relations(f.page)).not.toBeNull()
  const area = (await f.page.locator('[data-canvas-container]').first().boundingBox())!
  await f.page.mouse.click(area.x + area.width / 2, area.y + area.height * 0.7)
  await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.perfState().selection)).toEqual([])
  expect(await relations(f.page)).not.toBeNull()
  // The bottom-right corner belongs to the minimap pill — chrome docked outside
  // [data-canvas-container], so a real right-click there never reaches the menu
  // handler (the old synthetic dispatchEvent bypassed the pill and hid this).
  // Right-click a point the canvas itself receives, verified by hit-test.
  const point = await f.page.evaluate(() => {
    const container = document.querySelector('[data-canvas-container]')
    if (!(container instanceof HTMLElement)) throw new Error('canvas container missing')
    const r = container.getBoundingClientRect()
    for (const [fx, fy] of [[0.35, 0.75], [0.5, 0.6], [0.2, 0.85]] as const) {
      const x = r.x + r.width * fx, y = r.y + r.height * fy
      const el = document.elementFromPoint(x, y)
      if (el && container.contains(el) && !el.closest('[data-node-id]') && !el.closest('button')) return { x, y }
    }
    throw new Error('no empty canvas point for the right-click')
  })
  await f.page.mouse.click(point.x, point.y, { button: 'right' })
  await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.lastContextMenuLabels())).not.toHaveLength(0)
  await f.page.keyboard.press('Escape')
  expect(await relations(f.page)).not.toBeNull()
  await f.page.evaluate(() => window.__cateE2E!.setSidebarHidden('left', false))
  await f.page.locator('[data-nav-search]').click()
  // eslint-disable-next-line playwright/no-wait-for-timeout -- Observe that the gesture produces no delayed view change; absence has no completion event.
  await f.page.waitForTimeout(200)
  expect(await relations(f.page)).not.toBeNull()
  expect((await viewport()).zoom).toBe(before.zoom)
})

test('T-E-010 pan, zoom, right drag, window drag, terminal typing and Escape keep view open', async () => {
  const { a } = await seedView()
  const terminal = await f.terminal({ x: 80, y: 480 })
  await f.page.evaluate(id => { window.__cateE2E!.resizeNode(id, { width: 400, height: 270 }); window.__cateE2E!.focusPanel(window.__cateE2E!.nodes().find(n => n.id === id)!.panelId) }, terminal.nodeId)
  // Let the resize reach the shell before typing.
  const grid = () => f.page.evaluate(id => window.__cateE2E!.terminalSize(id), terminal.nodeId)
  // eslint-disable-next-line playwright/no-wait-for-timeout -- Require the PTY grid to remain unchanged across a resize settling interval; there is no renderer-to-PTY resize acknowledgement.
  await expect.poll(async () => { const before = JSON.stringify(await grid()); await f.page.waitForTimeout(250); return before === JSON.stringify(await grid()) && before !== 'null' }).toBe(true)
  await f.page.locator(`[data-node-id="${terminal.nodeId}"] .xterm-helper-textarea`).focus()
  await openView(f.page)
  await f.page.keyboard.type('relation-typing-probe')
  await f.page.keyboard.press('Escape')
  await expect.poll(async () => (await f.page.evaluate(id => window.__cateE2E!.terminalText(id), terminal.nodeId))?.replace(/\s+/g, '')).toContain('relation-typing-probe')
  const area = (await f.page.locator('[data-canvas-container]').first().boundingBox())!
  await f.page.mouse.move(area.x + 700, area.y + 600)
  await f.page.mouse.wheel(30, 40)
  expect(await relations(f.page)).not.toBeNull()
  await f.page.keyboard.down('Control'); await f.page.mouse.wheel(0, -100); await f.page.keyboard.up('Control')
  expect(await relations(f.page)).not.toBeNull()
  await f.page.mouse.down({ button: 'right' }); await f.page.mouse.move(area.x + 760, area.y + 650, { steps: 5 }); await f.page.mouse.up({ button: 'right' })
  expect(await relations(f.page)).not.toBeNull()
  const box = (await f.page.locator(`[data-node-id="${a.nodeId}"]`).first().boundingBox())!
  await f.page.mouse.move(box.x + 100, box.y + 10); await f.page.mouse.down(); await f.page.mouse.move(box.x + 150, box.y + 35, { steps: 5 }); await f.page.mouse.up()
  expect(await relations(f.page)).not.toBeNull()
})

test('T-E-011 / A-E-07 a human press inside a live browser page leaves the mode on', async () => {
  await seedView()
  const url = f.pageUrl('Live press')
  const { readyActorTerminal, runCate } = await import('./fixtures/workspace-cli-terminal')
  const terminal = await readyActorTerminal(f.page, { x: 80, y: 500 })
  const browser = JSON.parse(await runCate(f.page, terminal, 'browser', 'open', url, '--json')) as { panelId: string }
  await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.browserReady(id), browser.panelId)).toBe(true)
  await turnOn()
  const { clickIntoGuest } = await import('./fixtures/context-app')
  expect(await clickIntoGuest(f.app, url)).toBe(true)
  // eslint-disable-next-line playwright/no-wait-for-timeout -- Observe that the view and camera remain unchanged after the gesture; absence has no completion event.
  await f.page.waitForTimeout(400)
  expect(await relations(f.page)).not.toBeNull()
})

test('T-E-012 chord close fades layers away within 300ms without camera movement', async () => {
  const { c } = await seedView(); await turnOn()
  const before = await viewport()
  await f.page.evaluate(() => document.querySelector('[data-cate-e2e-no-animations]')?.remove())
  await f.page.evaluate(nodeId => {
    const timing: { start?: number; end?: number } = {}
    Object.assign(window, { relationCloseTiming: timing })
    window.addEventListener('keydown', () => { timing.start ??= performance.now() }, { capture: true, once: true })
    const node = document.querySelector<HTMLElement>(`[data-node-id="${nodeId}"]`)!
    const frame = () => {
      const gone = !document.querySelector('[data-relation-layer]') && getComputedStyle(node).opacity === '1'
      if (timing.start !== undefined && gone) timing.end = performance.now()
      else requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
  }, c.nodeId)
  await openView(f.page)
  const elapsed = await f.page.waitForFunction(() => {
    const timing = (window as unknown as { relationCloseTiming: { start?: number; end?: number } }).relationCloseTiming
    return timing.end !== undefined && timing.end - timing.start!
  }).then(handle => handle.jsonValue() as Promise<number>)
  expect(elapsed).toBeLessThanOrEqual(300)
  expect(await relations(f.page)).toBeNull()
  await expect(f.page.locator(`[data-node-id="${c.nodeId}"]`).first()).toHaveCSS('filter', 'none')
  expect(await viewport()).toEqual(before)
})

test('T-E-013 / A-E-08 closing a Pi window leaves the mode on and its pulses fade; closing the workspace, a change of canvas and canvas unmount each turn it off', async () => {
  const { a, b, ws } = await seedView(); await turnOn()
  await write(ws, b)
  await expect.poll(async () => (await pulsesOf(f.page)).length).toBe(1)
  await f.page.evaluate(id => window.__cateE2E!.closePanel(id), a.panelId)
  await expect(f.page.locator('[data-relation-pulse]')).toHaveCount(0, { timeout: 1000 })
  expect(await relations(f.page)).not.toBeNull()
  const other = path.join(f.userData, 'other-workspace')
  mkdirSync(other)
  await openInstead(f.page, other, { name: 'Other' })
  await expect.poll(() => relations(f.page)).toBeNull()
  await openInstead(f.page, f.workspace, { id: ws })
  expect(await relations(f.page)).toBeNull()
  await turnOn()
  const canvas = await f.page.evaluate(() => window.__cateE2E!.createCanvasPanel({ x: 700, y: 450 }))
  await f.page.evaluate(id => window.__cateE2E!.focusPanel(id), canvas)
  await expect.poll(() => relations(f.page)).toBeNull()
  await f.page.evaluate(() => window.__cateE2E!.showCanvas())
  await turnOn()
  const active = await f.page.evaluate(() => window.__cateE2E!.activeCanvasPanelId())
  await f.page.evaluate(id => window.__cateE2E!.closePanel(id!), active)
  await expect.poll(() => relations(f.page)).toBeNull()
})

test('T-E-020 / A-E-09 a pulse in flight follows a real mouse drag of either end window before release; an off-screen pulse label stays wholly inset', async () => {
  const { a, b, ws } = await seedView(); await turnOn()
  expect(await f.page.locator('[data-relation-layer="arrows"]').evaluate(el => el.parentElement!.contains(document.querySelector('[data-node-id]')))).toBe(true)
  // Drag each end in turn with the real mouse; mid-drag, write so a pulse is on screen.
  for (const [name, dragged, other, end] of [['the receiving window', b, a, 'to'], ['the sending window', a, b, 'from']] as const) {
    await test.step(`a pulse in flight follows a real mouse drag of ${name} before release`, async () => {
      const start = await nodeRect(dragged.nodeId)
      const grab = (await f.page.locator(`[data-node-id="${dragged.nodeId}"]`).first().boundingBox())!
      await f.page.mouse.move(grab.x + 60, grab.y + 10); await f.page.mouse.down()
      await f.page.mouse.move(grab.x + 110, grab.y + 70, { steps: 4 })
      await write(ws, b)
      await expect.poll(async () => (await pulsesOf(f.page)).some(p => p.ends)).toBe(true)
      await f.page.mouse.move(grab.x + 160, grab.y + 130, { steps: 4 })
      // eslint-disable-next-line playwright/no-wait-for-timeout -- Sample the pulse while the pointer is still held during the drag; there is no mid-drag settled event.
      await f.page.waitForTimeout(100)
      const mid = (await pulsesOf(f.page)).at(-1)!.ends!
      // Still mid-drag: the stored position has not moved yet.
      expect((await nodeRect(dragged.nodeId)).origin).toEqual(start.origin)
      await f.page.mouse.up()
      await expect.poll(async () => (await nodeRect(dragged.nodeId)).origin.y).toBeGreaterThan(start.origin.y + 60)
      const dropped = await nodeRect(dragged.nodeId), fixed = await nodeRect(other.nodeId)
      // Before release the end already sat on the edge of the window where it was dropped.
      expect(close(mid[end], edgePoint(dropped, centre(fixed)), 2)).toBe(true)
      expect(sideOf(mid[end], dropped)).not.toBeNull()
      expect(await relations(f.page)).not.toBeNull()
      await expect.poll(async () => (await pulsesOf(f.page)).length, { timeout: 5000 }).toBe(0)
    })
  }
  // Off-screen: the next pulse's label sits wholly inside the 28-inset canvas.
  await f.page.evaluate(n => window.__cateE2E!.moveNode(n, { x: 4000, y: 150 }), b.nodeId)
  await write(ws, b)
  const label = f.page.locator('[data-relation-label]').first()
  await expect(label).toBeVisible()
  // eslint-disable-next-line playwright/no-wait-for-timeout -- Observe the label/live-view geometry after the view transition; the native-view compositor has no settled event.
  await f.page.waitForTimeout(300)
  const area = (await f.page.locator('[data-canvas-container]').first().boundingBox())!
  const box = (await label.boundingBox())!
  const s = (await relations(f.page))!.scale
  expect(box.x).toBeGreaterThanOrEqual(area.x + 28 * s - 1)
  expect(box.x + box.width).toBeLessThanOrEqual(area.x + area.width - 28 * s + 1)
  expect(box.y).toBeGreaterThanOrEqual(area.y + 28 * s - 1)
  expect(box.y + box.height).toBeLessThanOrEqual(area.y + area.height - 28 * s + 1)
})

test('T-E-021 pulse labels have constant screen size through zoom and use current display scale', async () => {
  const { b, ws } = await seedView(); await turnOn()
  const heights: number[] = []
  for (const zoom of [0.45,1.5]) {
    await f.page.evaluate(z => window.__cateE2E!.setVisualTestZoom(z), zoom)
    await write(ws, b)
    const label = f.page.locator('[data-relation-label]').first()
    await expect(label).toBeVisible()
    heights.push((await label.boundingBox())!.height)
    const vp = await viewport()
    expect((await relations(f.page))!.scale).toBeCloseTo(Math.max(0.85, Math.min(2, vp.containerSize.width / 1200, vp.containerSize.height / 760)), 4)
  }
  expect(Math.abs(heights[0] - heights[1])).toBeLessThan(1)
})

test('T-E-031 / A-E-10 in every theme a pulse head\'s fill is its agent\'s colour, and its label\'s text and background are the theme\'s label colours', async () => {
  const { b, ws } = await seedView(); await turnOn()
  for (const theme of await f.page.evaluate(() => window.__cateE2E!.themeIds())) {
    await test.step(`in the ${theme.id} theme`, async () => {
      await f.page.evaluate(id => window.__cateE2E!.setTheme(id), theme.id)
      await write(ws, b)
      await expect(f.page.locator('[data-relation-pulse]')).toHaveCount(1)
      await expect(f.page.locator('[data-relation-label]')).toBeVisible()
      const colors = await f.page.evaluate(() => {
        const head = document.querySelector('[data-relation-pulse] circle:nth-of-type(2)')!, label = document.querySelector('[data-relation-label]')!
        const probe = document.createElement('span'); document.body.append(probe)
        probe.style.color = 'var(--text-primary)'; probe.style.background = 'color-mix(in srgb, var(--surface-3) 92%, transparent)'
        const theme = { color: getComputedStyle(probe).color, background: getComputedStyle(probe).backgroundColor }
        probe.remove()
        return { fill: getComputedStyle(head).fill, label: { color: getComputedStyle(label).color, background: getComputedStyle(label).backgroundColor }, theme }
      })
      expect(colors.fill).toBe(rgb(AGENT_COLORS[0]))
      expect(colors.label).toEqual(colors.theme)
      await expect.poll(async () => (await pulsesOf(f.page)).length, { timeout: 5000 }).toBe(0)
    })
  }
})

test('T-E-023 / A-E-11 with the mode on, no window\'s computed opacity, filter or status glow changes', async () => {
  const { b, c, ws, actor } = await seedView()
  await f.page.evaluate(id => window.__cateE2E!.seedAgentState(id, 'running'), b.panelId)
  const looks = () => f.page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-node-id], [data-glow-for]')].map(el => [el.dataset.nodeId ?? el.dataset.glowFor, getComputedStyle(el).opacity, getComputedStyle(el).filter, getComputedStyle(el).boxShadow]))
  const before = await looks()
  await turnOn()
  expect(await looks()).toEqual(before)
  actor.resources.push(resource(c.panelId))
  await injectOverviews(f.app, ws, [actor])
  await expect.poll(() => relations(f.page).then(v => v?.connections.length)).toBe(2)
  expect(await looks()).toEqual(before)
})

test('T-E-025 switcher and palette operate above relations; cancelling switcher preserves view', async () => {
  await seedView(); await turnOn()
  // Hit-test with a huge hit-testable probe painted at each layer's stacking level.
  const topAt = (selector: string) => f.page.evaluate(sel => {
    const probes = [...document.querySelectorAll('[data-relation-layer]')].map(layer => {
      const probe = layer instanceof SVGElement ? document.createElementNS('http://www.w3.org/2000/svg', 'rect') : document.createElement('div')
      if (probe instanceof SVGElement) for (const [name, value] of Object.entries({ x: -1e5, y: -1e5, width: 2e5, height: 2e5, fill: 'transparent', 'pointer-events': 'all' })) probe.setAttribute(name, String(value))
      else Object.assign((probe as HTMLElement).style, { position: 'absolute', left: '-100000px', top: '-100000px', width: '200000px', height: '200000px', pointerEvents: 'auto' })
      layer.append(probe)
      return probe
    })
    try {
      const box = document.querySelector(sel)!.getBoundingClientRect()
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)
      const under = document.elementsFromPoint(box.left + box.width / 2, box.top + box.height / 2)
      return { inside: !!hit?.closest(sel), relation: !!hit?.closest('[data-relation-layer]'), probed: probes.length === 2 && probes.every(probe => under.includes(probe as Element)) }
    } finally { probes.forEach(probe => probe.remove()) }
  }, selector)
  await f.page.keyboard.down('Control'); await f.page.keyboard.press('Tab')
  await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.switcher()?.overlayShown)).toBe(true)
  expect(await topAt('[data-testid="window-switcher"]')).toEqual({ inside: true, relation: false, probed: true })
  await f.page.keyboard.press('Escape'); await f.page.keyboard.up('Control')
  expect(await relations(f.page)).not.toBeNull()
  const activeBefore = await f.page.evaluate(() => window.__cateE2E!.activePanelId())
  await f.page.keyboard.down('Control'); await f.page.keyboard.press('Tab')
  await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.switcher()?.overlayShown)).toBe(true)
  await f.page.keyboard.up('Control')
  await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.activePanelId())).not.toBe(activeBefore)
  expect(await relations(f.page)).not.toBeNull()
  await f.page.keyboard.press('ControlOrMeta+k'); await f.page.keyboard.type('activity')
  const row = f.page.locator('[data-palette-command="showRelated"]')
  await expect(row).toBeVisible()
  const palette = await row.evaluate(el => { const box = el.getBoundingClientRect(); const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2); return !!hit && el.contains(hit) })
  expect(palette).toBe(true)
  // The palette works: Enter runs its command, which here turns the mode off.
  await f.page.keyboard.press('Enter')
  await expect.poll(() => relations(f.page)).toBeNull()
})

// --- Live activity (comet pulses, Amendment A1) -------------------------------------------------

test('T-E-028 a write sends one pulse agent → window that is gone by 3600 ms; a read on the same pair travels the other way', async () => {
  const { a, b, ws } = await seedView()
  await turnOn()
  expect(await pulsesOf(f.page)).toEqual([])
  await expect(f.page.locator('[data-relation-layer] path, [data-relation-label]')).toHaveCount(0)
  await realTransitions()
  const sent = await f.page.evaluate(() => performance.now())
  await addAccess(f.app, ws, 'fixture:agent', `panel:${b.panelId}`, 'write')
  await expect.poll(() => pulsesOf(f.page)).toEqual([expect.objectContaining({ verb: 'wrote', from: a.nodeId, to: b.nodeId, count: 1 })])
  await expect(f.page.locator('[data-relation-pulse-verb="wrote"]')).toHaveCount(1)
  await expect(f.page.locator('[data-relation-label]')).toHaveText('wrote')
  await expect(f.page.locator('[data-relation-pulse]')).toHaveCount(0, { timeout: 5000 })
  const gone = await f.page.evaluate(() => performance.now())
  expect(gone - sent).toBeLessThanOrEqual(3600 + 400)
  expect(gone - sent).toBeGreaterThanOrEqual(3400 - 150)
  await expect(f.page.locator('[data-relation-label]')).toHaveCount(0)
  await addAccess(f.app, ws, 'fixture:agent', `panel:${b.panelId}`, 'read')
  await expect.poll(() => pulsesOf(f.page)).toEqual([expect.objectContaining({ verb: 'read', from: b.nodeId, to: a.nodeId })])
})

test('T-E-029 three writes within 300 ms merge into one pulse labelled wrote ×3', async () => {
  const { b, ws } = await seedView()
  await turnOn()
  // eslint-disable-next-line playwright/no-wait-for-timeout -- Space three real writes within the specified 300ms coalescing window; the interval is the test input.
  for (let i = 0; i < 3; i++) { await addAccess(f.app, ws, 'fixture:agent', `panel:${b.panelId}`, 'write'); await f.page.waitForTimeout(80) }
  await expect.poll(async () => (await pulsesOf(f.page)).map(p => [p.verb, p.count])).toEqual([['wrote', 3]])
  await expect(f.page.locator('[data-relation-pulse]')).toHaveCount(1)
  await expect(f.page.locator('[data-relation-label]')).toHaveText('wrote×3')
})

test('T-E-030 a window under a travelling pulse takes a scrim while the head crosses it, and loses it after', async () => {
  const { a, b, c, ws } = await seedView()
  await f.page.evaluate(ids => ids.forEach((id, i) => window.__cateE2E!.moveNode(id, { x: 60 + i * 470, y: 100 })), [a.nodeId, b.nodeId, c.nodeId])
  await injectOverviews(f.app, ws, [overview('fixture:agent', a.panelId, ws, { resources: [resource(b.panelId, { access: 'write' }), resource(c.panelId, { access: 'write' })] })])
  await turnOn()
  await realTransitions()
  await f.page.evaluate(node => {
    const probe = { scrims: new Set<string>(), crossing: new Set<string>(), opacities: new Set<string>() }
    Object.assign(window, { crossProbe: probe })
    const el = document.querySelector(`[data-node-id="${node}"]`) as HTMLElement
    const tick = () => {
      document.querySelectorAll('[data-relation-scrim]').forEach(s => probe.scrims.add(s.getAttribute('data-relation-scrim')!))
      for (const p of window.__cateE2E!.relations()?.pulses ?? []) p.crossing.forEach(id => probe.crossing.add(id))
      probe.opacities.add(getComputedStyle(el).opacity)
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, b.nodeId)
  await addAccess(f.app, ws, 'fixture:agent', `panel:${c.panelId}`, 'write')
  const probe = () => f.page.evaluate(() => { const p = (window as unknown as { crossProbe: { scrims: Set<string>; crossing: Set<string>; opacities: Set<string> } }).crossProbe; return { scrims: [...p.scrims], crossing: [...p.crossing], opacities: [...p.opacities] } })
  await expect.poll(async () => (await probe()).crossing).toEqual([b.nodeId])
  await expect(f.page.locator('[data-relation-scrim]')).toHaveCount(0, { timeout: 3000 })
  expect(await probe()).toEqual({ scrims: [b.nodeId], crossing: [b.nodeId], opacities: ['1'] })
})

test('T-E-019 / A-E-12 an in-flight pulse to an editor that closes fades within 450 ms; reopening sends no pulse', async () => {
  const { a, ws } = await seedView()
  const target = path.join(f.workspace, 'relation-target.md')
  writeFileSync(target, '# Relation target\n')
  const open = async () => {
    const panelId = await f.page.evaluate(file => window.__cateE2E!.openFile(file, { x: 530, y: 520 }), target)
    await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), panelId)).toBeTruthy()
    return { panelId, nodeId: (await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), panelId))! }
  }
  const first = await open()
  await injectOverviews(f.app, ws, [overview('fixture:agent', a.panelId, ws, { files: [file(target, { marker: 'write' })] })])
  await turnOn()
  await addAccess(f.app, ws, 'fixture:agent', target, 'write')
  await expect.poll(async () => (await pulsesOf(f.page)).length).toBe(1)
  await f.page.evaluate(() => {
    const times: { pulse?: number; closed: number } = { closed: 0 }
    Object.assign(window, { closeTimes: times })
    new MutationObserver(() => {
      if (times.pulse === undefined && !document.querySelector('[data-relation-pulse]')) times.pulse = performance.now() - times.closed
    }).observe(document.body, { subtree: true, childList: true })
  })
  await f.page.evaluate(id => { (window as unknown as { closeTimes: { closed: number } }).closeTimes.closed = performance.now(); window.__cateE2E!.closePanel(id) }, first.panelId)
  await expect(f.page.locator('[data-relation-pulse]')).toHaveCount(0)
  const times = await f.page.evaluate(() => (window as unknown as { closeTimes: { pulse: number } }).closeTimes)
  expect(times.pulse).toBeLessThanOrEqual(450)
  expect(await relations(f.page)).not.toBeNull()
  const second = await open()
  await expect.poll(async () => (await relations(f.page))?.connections.some(c => c.otherNodeId === second.nodeId)).toBe(true)
  // eslint-disable-next-line playwright/no-wait-for-timeout -- Observe that opening a resource creates no pulse for earlier work; absence has no completion event.
  await f.page.waitForTimeout(500)
  expect(await pulsesOf(f.page)).toEqual([])
})

test('T-E-026 / A-E-13 an agent-created live browser between windows stays live; a pulse bends around it where it can, else hides under it; its label stays off the page; a pulse ending on the browser itself clears route choice', async () => {
  const { a, b, c, ws } = await seedView()
  await f.page.evaluate(id => window.__cateE2E!.moveNode(id, { x: 530, y: 560 }), b.nodeId)
  const browser = await liveBrowser('Crossing page', { x: 470, y: 60 }, { width: 480, height: 400 })
  await injectOverviews(f.app, ws, [overview('fixture:agent', a.panelId, ws, { resources: [resource(c.panelId, { access: 'write' }), resource(browser.panelId, { access: 'write' })] })])
  const before = await livePages()
  expect(before.find(p => p.panelId === browser.panelId)?.live).toBe(true)
  await turnOn()
  expect(await livePages()).toEqual(before)
  // The page covers every candidate route from a to c: candidate 0, masked by one cut.
  await addAccess(f.app, ws, 'fixture:agent', `panel:${c.panelId}`, 'write')
  await expect.poll(async () => (await pulsesOf(f.page))[0]?.candidate ?? null).not.toBeNull()
  expect((await pulsesOf(f.page))[0]).toMatchObject({ candidate: 0, masked: true })
  expect(await f.page.locator('[data-relation-pulses]').getAttribute('mask')).toMatch(/^url\(#relation-mask-/)
  await expect(f.page.locator('mask [data-relation-mask-cut]')).toHaveCount(1)
  const page = (await f.page.locator(`[data-node-id="${browser.nodeId}"] [data-browser-native-view]`).first().boundingBox())!
  const label = f.page.locator('[data-relation-label]')
  const overlapsPage = await label.evaluateAll((labels, page) => labels.some(label => {
    const box = label.getBoundingClientRect()
    return box.x < page.x + page.width && box.x + box.width > page.x && box.y < page.y + page.height && box.y + box.height > page.y
  }), page)
  expect(overlapsPage).toBe(false)
  await expect.poll(() => pulsesOf(f.page), { timeout: 5000 }).toEqual([])
  // A pulse whose end is the live browser: its own page is left out, so the route is clear.
  await addAccess(f.app, ws, 'fixture:agent', `panel:${browser.panelId}`, 'write')
  await expect.poll(async () => (await pulsesOf(f.page))[0]?.candidate ?? null).not.toBeNull()
  expect((await pulsesOf(f.page))[0]).toMatchObject({ to: browser.nodeId, candidate: 0, masked: false })
  expect(sideOf((await pulsesOf(f.page))[0].ends!.to, await nodeRect(browser.nodeId))).not.toBeNull()
  await expect.poll(() => pulsesOf(f.page), { timeout: 5000 }).toEqual([])
  // Shorten the browser so its page covers only the band the first route bows through: the pulse takes the mirror.
  await f.page.evaluate(id => window.__cateE2E!.resizeNode(id, { width: 480, height: 180 }), browser.nodeId)
  await expect.poll(async () => (await browser.live())?.live, { timeout: 15_000 }).toBe(true)
  await addAccess(f.app, ws, 'fixture:agent', `panel:${c.panelId}`, 'write')
  await expect.poll(async () => (await pulsesOf(f.page))[0]?.candidate ?? null).not.toBeNull()
  expect((await pulsesOf(f.page))[0]).toMatchObject({ candidate: 1, masked: false })
  expect(await livePages()).toEqual(before)
  await openView(f.page)
  await expect.poll(() => relations(f.page)).toBeNull()
  // eslint-disable-next-line playwright/no-wait-for-timeout -- Observe the label/live-view geometry after the view transition; the native-view compositor has no settled event.
  await f.page.waitForTimeout(300)
  expect((await livePages()).filter(p => p.panelId === browser.panelId)).toEqual(before.filter(p => p.panelId === browser.panelId))
})

test('T-E-027 / A-E-14 with the mode on, a live browser keeps its normal look and stays live', async () => {
  const { a } = await seedView()
  const live = await liveBrowser('Unrelated page', { x: 470, y: 520 }, { width: 420, height: 320 })
  await f.page.evaluate(id => window.__cateE2E!.focusPanel(id), a.panelId)
  await expect.poll(async () => (await livePages()).find(p => p.panelId === live.panelId)?.live).toBe(true)
  const before = await livePages()
  await turnOn()
  const container = f.page.locator(`[data-node-id="${live.nodeId}"]`).first()
  await expect(container).toHaveCSS('opacity', '1')
  await expect(container).toHaveCSS('filter', 'none')
  expect(await livePages()).toEqual(before)
  await openView(f.page)
  await expect.poll(() => relations(f.page)).toBeNull()
  // eslint-disable-next-line playwright/no-wait-for-timeout -- Observe the label/live-view geometry after the view transition; the native-view compositor has no settled event.
  await f.page.waitForTimeout(300)
  expect(await livePages()).toEqual(before)
})

// The fixture page paints no background. Its native view must be
// opaque. Guest captures prove opacity, not composited appearance.
test('T-E-033 an unrelated native view paints an opaque white base while the mode is on', async () => {
  await seedView()
  const live = await liveBrowser('Plain page', { x: 470, y: 520 }, { width: 420, height: 320 })
  const url = f.pageUrl('Plain page')
  expect(await f.app.evaluate(async ({ webContents }, url) => webContents.getAllWebContents().find(c => !c.isDestroyed() && c.getURL() === url)!
    .executeJavaScript('[getComputedStyle(document.documentElement).backgroundColor, getComputedStyle(document.body).backgroundColor]'), url))
    .toEqual(['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)'])
  const pagePixels = () => f.app.evaluate(async ({ webContents }, url) => {
    const guest = webContents.getAllWebContents().find(c => !c.isDestroyed() && c.getURL() === url)!
    const image = await guest.capturePage()
    const bitmap = image.toBitmap()
    let minAlpha = 255, white = 0
    for (let i = 0; i < bitmap.length; i += 4) {
      minAlpha = Math.min(minAlpha, bitmap[i + 3])
      if (bitmap[i] === 255 && bitmap[i + 1] === 255 && bitmap[i + 2] === 255 && bitmap[i + 3] === 255) white++
    }
    return { size: image.getSize(), pixels: bitmap.length / 4, minAlpha, white }
  }, url)
  await turnOn()
  expect((await livePages()).find(p => p.panelId === live.panelId)?.live).toBe(true)
  const pixels = await pagePixels()
  expect(pixels.pixels).toBeGreaterThan(10_000)
  expect(pixels.minAlpha).toBe(255)
  expect(pixels.white / pixels.pixels).toBeGreaterThan(0.8)
  await openView(f.page)
  await expect.poll(() => relations(f.page)).toBeNull()
})

// eslint-disable-next-line e2e/case-id -- Preserve the immutable acceptance ID from Window Relations Update.md during portability triage.
test('A-E-19 with the mode on, dragging a window, typing in a terminal and panning keep the mode on; a later write reaches the window at its new place', async () => {
  const { a, b, ws } = await seedView()
  const terminal = await f.terminal({ x: 80, y: 520 })
  await turnOn()
  const grab = (await f.page.locator(`[data-node-id="${b.nodeId}"]`).first().boundingBox())!
  await f.page.mouse.move(grab.x + 60, grab.y + 10); await f.page.mouse.down()
  await f.page.mouse.move(grab.x + 260, grab.y + 380, { steps: 8 }); await f.page.mouse.up()
  await expect.poll(async () => (await nodeRect(b.nodeId)).origin.y).toBeGreaterThan(300)
  expect(await relations(f.page)).not.toBeNull()
  await f.page.locator(`[data-node-id="${terminal.nodeId}"] .xterm-helper-textarea`).focus()
  await f.page.keyboard.type('still-on')
  expect(await relations(f.page)).not.toBeNull()
  const area = (await f.page.locator('[data-canvas-container]').first().boundingBox())!
  await f.page.mouse.move(area.x + 600, area.y + 300)
  await f.page.mouse.wheel(40, 30)
  expect(await relations(f.page)).not.toBeNull()
  await write(ws, b)
  await expect.poll(async () => (await pulsesOf(f.page)).some(p => p.ends)).toBe(true)
  const ends = (await pulsesOf(f.page))[0].ends!
  const moved = await nodeRect(b.nodeId)
  expect(close(ends.to, edgePoint(moved, centre(await nodeRect(a.nodeId))))).toBe(true)
})

// eslint-disable-next-line e2e/case-id -- Preserve the immutable acceptance ID from Window Relations Update.md during portability triage.
test('A-E-20 turning on, off and on again with the chord: each turn-on draws no pulse for earlier work', async () => {
  const { b, ws } = await seedView()
  for (let round = 0; round < 2; round++) {
    await write(ws, b)
    // eslint-disable-next-line playwright/no-wait-for-timeout -- Observe that the gesture produces no delayed view change; absence has no completion event.
    await f.page.waitForTimeout(200)
    await turnOn()
    // eslint-disable-next-line playwright/no-wait-for-timeout -- Observe that the view and camera remain unchanged after the gesture; absence has no completion event.
    await f.page.waitForTimeout(400)
    expect(await pulsesOf(f.page)).toEqual([])
    await expect(f.page.locator('[data-relation-pulse]')).toHaveCount(0)
    await openView(f.page)
    await expect.poll(() => relations(f.page)).toBeNull()
  }
})

// eslint-disable-next-line e2e/case-id -- Preserve the immutable acceptance ID from Window Relations Update.md during portability triage.
test('A-E-21 windows left, right, above and below a Pi window each receive a pulse that ends on the facing edge', async () => {
  f = await launchSwitcherFixture()
  const hub = await f.editor({ x: 1000, y: 800 })
  const around = { left: await f.editor({ x: 300, y: 800 }), right: await f.editor({ x: 1700, y: 800 }), above: await f.editor({ x: 1000, y: 250 }), below: await f.editor({ x: 1000, y: 1350 }) }
  await f.page.evaluate(ids => { for (const id of ids) window.__cateE2E!.resizeNode(id, { width: 380, height: 300 }); window.__cateE2E!.setZoom(0.4); window.__cateE2E!.resetViewport() }, [hub, ...Object.values(around)].map(w => w.nodeId))
  const ws = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
  await injectOverviews(f.app, ws, [overview('fixture:agent', hub.panelId, ws, { resources: Object.values(around).map(w => resource(w.panelId, { type: 'editor', access: 'write' })) })])
  await turnOn()
  for (const w of Object.values(around)) await write(ws, w)
  await expect.poll(async () => (await pulsesOf(f.page)).filter(p => p.ends).length).toBe(4)
  const pulses = await pulsesOf(f.page)
  const facing = { left: 'right', right: 'left', above: 'bottom', below: 'top' } as const
  for (const [where, w] of Object.entries(around) as Array<[keyof typeof around, { nodeId: string }]>) {
    const p = pulses.find(x => x.to === w.nodeId)!
    expect(sideOf(p.ends!.to, await nodeRect(w.nodeId))).toBe(facing[where])
  }
})

// eslint-disable-next-line e2e/case-id -- Preserve the immutable acceptance ID from Window Relations Update.md during portability triage.
test('A-E-24 a window opened while on, on a file the agent wrote earlier, sends no pulse; the next write does', async () => {
  f = await launchSwitcherFixture()
  const pi = await f.page.evaluate(() => window.__cateE2E!.seedCateAgentChat({ x: 60, y: 60 }, []))
  const ws = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
  const notes = path.join(f.workspace, 'notes.md')
  writeFileSync(notes, '# Notes\n')
  const actor = overview(`cate-agent:${ws}:cate-direct:${pi.chatId}`, pi.panelId, ws, {
    files: [file(notes, { marker: 'write', history: [{ kind: 'write', at: new Date(Date.now() - 60 * 60_000).toISOString(), via: { tool: 'test' } }] })],
  })
  await injectOverviews(f.app, ws, [actor])
  await openView(f.page)
  await expect.poll(() => relations(f.page)).not.toBeNull()
  // The editor opens after turning on: its connection is new, its history an hour old.
  const editor = await f.page.evaluate(file => window.__cateE2E!.openFile(file, { x: 700, y: 60 }), notes)
  const editorNode = await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), editor)
  await expect.poll(() => relations(f.page).then(v => v?.connections.map(c => c.otherNodeId))).toContain(editorNode)
  // eslint-disable-next-line playwright/no-wait-for-timeout -- Observe that opening the earlier-written file creates no pulse; absence has no completion event.
  await f.page.waitForTimeout(600)
  expect(await pulsesOf(f.page)).toEqual([])
  await addAccess(f.app, ws, actor.actor.id, notes, 'write')
  await expect.poll(async () => (await pulsesOf(f.page)).map(p => [p.verb, p.to])).toEqual([['wrote', editorNode]])
})
