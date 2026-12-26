// Multi-canvas regressions — several canvas tabs in the center dock zone.
//
// Bug 1 (remount): DockTabStack rendered the active tab's content without a
// React key, so switching between two canvas tabs REUSED the same mounted
// Canvas instance with a swapped panelId prop. Canvas wires its world-transform
// subscription, wheel handling, and observers in mount-only effects, so the
// visible canvas kept rendering/zooming through the PREVIOUS canvas's store:
// zoom appeared dead, panels created on the hidden store never appeared, and
// the world transform showed another canvas's viewport.
//
// Bug 2 (placement routing): an unpinned panel create (keyboard shortcut,
// programmatic create) routed to the workspace's PRIMARY canvas (first canvas
// tab) instead of the ACTIVE one, so with a secondary canvas tab active the new
// panel landed on a hidden canvas.
import { test, expect } from '@playwright/test'
import { launchApp, closeApp } from './fixtures/electron-app'
import type { ElectronApplication, Page } from 'playwright'

let app: ElectronApplication
let page: Page

const EXTRA_CANVASES = 6

test.beforeEach(async () => {
  ;({ electronApp: app, mainWindow: page } = await launchApp())
  await page.evaluate(() => window.__cateE2E!.setActiveLeftSidebarView(null))
  // Seed: 6 extra canvas tabs beside the default one. Each create activates
  // the new tab, so the LAST canvas ends up active/mounted.
  for (let i = 0; i < EXTRA_CANVASES; i++) {
    await page.evaluate(() => void window.__cateE2E!.createCanvasPanel({ x: 100, y: 100 }))
  }
  const tabs = await canvasTabIds(page)
  await expect.poll(() => mountedCanvas(page)).toMatchObject({ id: tabs.at(-1), zoom: 1, transform: expect.stringContaining('scale(1)') })
})
test.afterEach(async () => closeApp(app))

/** The single mounted canvas: its panel id, its world div's CSS transform, and
 *  its store zoom (the harness resolves the store by the mounted DOM id). */
function mountedCanvas(p: Page) {
  return p.evaluate(() => {
    const el = document.querySelector('[data-canvas-panel-id]') as HTMLElement | null
    const world = el?.querySelector('div[style*="transform-origin"]') as HTMLElement | null
    return {
      id: el?.getAttribute('data-canvas-panel-id') ?? null,
      transform: world?.style.transform ?? null,
      zoom: window.__cateE2E!.zoom(),
    }
  })
}

/** Create a terminal and return its node id on the active canvas. createTerminal
 *  returns the panel id when the node is not registered yet, so resolve it. */
async function createTerminalNode(p: Page, point: { x: number; y: number }): Promise<string> {
  const hint = await p.evaluate((pt) => window.__cateE2E!.createTerminal(pt), point)
  let nodeId: string | null = null
  await expect.poll(async () => {
    nodeId = await p.evaluate((h) => window.__cateE2E!.nodes().find((n) => n.id === h || n.panelId === h)?.id ?? null, hint)
    return nodeId
  }, { message: 'the new terminal is a node on the active canvas' }).not.toBeNull()
  return nodeId!
}

/** Ids of all canvas tabs in the center tab strip, in order. */
function canvasTabIds(p: Page) {
  return p.evaluate(() =>
    Array.from(document.querySelectorAll('.dock-tab-bar [data-tab-panel-id]')).map(
      (el) => el.getAttribute('data-tab-panel-id')!,
    ),
  )
}

test('exactly one canvas is mounted and it is the last-created tab', async () => {
  const tabs = await canvasTabIds(page)
  expect(tabs.length).toBe(EXTRA_CANVASES + 1)

  const mountedIds = await page.evaluate(() =>
    Array.from(document.querySelectorAll('[data-canvas-panel-id]')).map((el) =>
      el.getAttribute('data-canvas-panel-id'),
    ),
  )
  expect(mountedIds).toEqual([tabs[tabs.length - 1]])
})

test('unpinned create lands on the ACTIVE canvas, not the hidden primary one', async () => {
  const nodeId = await createTerminalNode(page, { x: 300, y: 300 })
  await expect(page.locator(`[data-canvas-panel-id] [data-node-id="${nodeId}"]`)).toBeVisible()
  expect(await page.evaluate(() => window.__cateE2E!.nodes().length)).toBe(1)
})

test('zoom drives the mounted canvas: store and world transform stay in lock-step', async () => {
  // Store-level zoom (toolbar/shortcut path) must move THIS canvas's world div.
  await page.evaluate(() => window.__cateE2E!.setZoom(2))
  await expect.poll(() => mountedCanvas(page)).toMatchObject({
    zoom: 2, transform: expect.stringContaining('scale(2)'),
  })
})

test('ctrl+wheel zooms the mounted canvas store (not a previous tab)', async () => {
  const before = await page.evaluate(() => {
    const el = document.querySelector('[data-canvas-panel-id]') as HTMLElement
    const r = el.getBoundingClientRect()
    const before = window.__cateE2E!.zoom()
    el.dispatchEvent(
      new WheelEvent('wheel', {
        deltaY: -120,
        clientX: r.left + r.width / 2,
        clientY: r.top + r.height / 2,
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    )
    return before
  })
  expect(before).toBe(1)
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.zoom())).toBeGreaterThan(1)
})

test('switching canvas tabs remounts: each canvas shows its OWN viewport', async () => {
  const tabs = await canvasTabIds(page)
  const last = tabs[tabs.length - 1]
  const secondToLast = tabs[tabs.length - 2]

  await page.evaluate(() => window.__cateE2E!.setZoom(3))
  await expect.poll(() => mountedCanvas(page)).toMatchObject({ id: last, zoom: 3, transform: expect.stringContaining('scale(3)') })

  await page.click(`.dock-tab-bar [data-tab-panel-id="${secondToLast}"]`)
  await expect.poll(() => mountedCanvas(page)).toMatchObject({ id: secondToLast, zoom: 1, transform: expect.stringContaining('scale(1)') })

  await page.evaluate(() => window.__cateE2E!.setZoom(2))
  await expect.poll(() => mountedCanvas(page)).toMatchObject({ id: secondToLast, zoom: 2, transform: expect.stringContaining('scale(2)') })

  await page.click(`.dock-tab-bar [data-tab-panel-id="${last}"]`)
  await expect.poll(() => mountedCanvas(page)).toMatchObject({ id: last, zoom: 3, transform: expect.stringContaining('scale(3)') })
})

test('panels created across several canvas tabs land on their own canvas', async () => {
  const tabs = await canvasTabIds(page)
  // On each of the last three canvas tabs: activate, create, assert isolation.
  for (const tabId of tabs.slice(-3)) {
    await page.click(`.dock-tab-bar [data-tab-panel-id="${tabId}"]`)
    await expect.poll(() => mountedCanvas(page)).toMatchObject({ id: tabId, transform: expect.stringContaining('scale(1)') })
    const nodeId = await createTerminalNode(page, { x: 200, y: 200 })
    await expect(page.locator(`[data-canvas-panel-id="${tabId}"] [data-node-id="${nodeId}"]`)).toBeVisible()
    expect(await page.evaluate(() => window.__cateE2E!.nodes().length)).toBe(1)
  }
})

// NO-TRACE: Regression for the canvas tab X offering to move or delete windows.
test('AUX-canvas-reopen closing a canvas tab keeps all six windows in place for sidebar reopening', {
  annotation: { type: 'requirement', description: 'When a canvas tab closes, the workspace shall retain its windows in place for reopening.' },
}, async () => {
  const [canvas] = await canvasTabIds(page)
  await page.locator(`[data-dock-panel-id="${canvas}"]`).click()
  await expect.poll(() => mountedCanvas(page)).toMatchObject({ id: canvas })
  for (let i = 0; i < 6; i++) await createTerminalNode(page, { x: 50 + i * 100, y: 100 })
  const nodes = () => page.evaluate(() => window.__cateE2E!.nodes())
  const before = await nodes()
  const terminal = () => page.evaluate(id => window.__cateE2E!.terminalPtyId(id), before[0].id)
  await expect.poll(terminal).toBeTruthy()
  const pty = await terminal()
  await page.evaluate(() => window.__cateE2E!.setZoom(1.5))
  await expect.poll(() => mountedCanvas(page)).toMatchObject({ zoom: 1.5 })
  const viewport = await mountedCanvas(page)
  expect(before).toHaveLength(6)
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('dialog:confirmCloseCanvas')
    ipcMain.handle('dialog:confirmCloseCanvas', () => 'cancel')
  })
  const tab = page.locator(`[data-dock-panel-id="${canvas}"]`)
  await tab.hover()
  await tab.getByTestId('window-tab-close').click()
  await expect(tab).toHaveCount(0)
  await page.evaluate(() => {
    window.__cateE2E!.setSidebarHidden('left', false)
    window.__cateE2E!.showNavSection('windows')
  })
  await page.getByTestId('window-row-' + canvas).click()
  await expect(tab).toBeVisible()
  await expect(page.locator(`[data-canvas-panel-id="${canvas}"]`)).toBeVisible()
  await expect.poll(() => mountedCanvas(page)).toStrictEqual(viewport)
  expect(await nodes()).toStrictEqual(before)
  expect(await terminal()).toBe(pty)
})
