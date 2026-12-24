// Sections and Arranging — clear canvas placement — Phase 1 (REQ-003, REQ-016)
// Test Plan: sections-and-arranging-execution §§4.3, 4.16
// T-E-002 runs in a disposable workspace: a drag preview and landing, windows
// opened from the canvas menu inside and beside a section, and a maximize and
// restore. Drag pointers stay over blank canvas so docking is never the intended
// destination. The canvas menu is driven through its real native template
// (chooseNativeMenu picks an item); it opens no preview ghost, so the landing is
// checked against the section frame. With the view then full of windows, an
// editor opened by an agent (the real CLI run in a terminal, no model), a search
// result, a pinned search and a pinned context readout each land clear; search
// opens and the readout are revealed (the readout without taking focus, at the same zoom), and the
// agent's background open leaves the camera alone. Last, an edge and
// a corner resize stop at contact, and a window docked as a tab, then split, and
// each time dragged out lands clear where its preview showed. A selection dragged
// with a locked window in it moves the rest and leaves that one in place. Search results are
// injected, and files are written to the disposable workspace.
import { settleCamera } from './fixtures/camera'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import { test, expect, type Page } from '@playwright/test'
import { launchApp, closeApp, seedTerminal, tabGrabPoint, getNodeRect, dragMouse } from './fixtures/electron-app'
import { chooseNativeMenu } from './fixtures/board-test'
import { readyActorTerminal, runCate } from './fixtures/workspace-cli-terminal'
import { pressAndCapture } from './fixtures/context-app'
import type { ElectronApplication } from 'playwright'

let app: ElectronApplication

test.afterEach(async () => closeApp(app))

test('T-E-002 windows land clear: a drag previews its landing, a window opened inside a section joins it, one opened just above it lands outside its frame, a restored window keeps its rectangle, opens from an agent, search and readouts land clear with the view full, resizes stop at contact, tabs docked or split and dragged out land clear, and a group drag leaves its locked window in place', async () => {
  // The agent shell lets a terminal run the real CLI the way an agent does.
  const { electronApp, mainWindow: page } = await launchApp({ env: { CATE_E2E_AGENT_SHELL: '1' } })
  app = electronApp
  // Arrange two windows with a 100-unit gap and room above and below.
  const first = await seedTerminal(page, { x: 40, y: 200 })
  const second = await seedTerminal(page, { x: 800, y: 200 })
  await page.evaluate(([a, b]) => {
    const api = window.__cateE2E!
    api.resizeNode(a, { width: 400, height: 300 })
    api.resizeNode(b, { width: 400, height: 300 })
    api.moveNode(a, { x: 40, y: 200 })
    api.moveNode(b, { x: 540, y: 200 })
    api.setZoom(0.5, true)
    api.resetViewport()
  }, [first, second])
  const neighbor = (await getNodeRect(page, second))!
  const grab = await tabGrabPoint(page, first)
  const ghost = page.locator('[data-drag-overlay-ghost]')

  await test.step('Move far enough to cover the left edge of the other terminal', async () => {
    await page.mouse.move(grab.x, grab.y)
    await page.mouse.down()
    await page.mouse.move(grab.x + 95, grab.y, { steps: 6 })
    await expect(ghost).toBeVisible()
  })

  const preview = (await ghost.boundingBox())!
  expect(preview.x + preview.width).toBeLessThanOrEqual(neighbor.x + 0.5)

  await test.step('Drop on the preview and leave the neighbor in place', async () => {
    await page.mouse.up()
    await expect(ghost).toHaveCount(0)
    await expect.poll(async () => (await getNodeRect(page, first))!.x).toBeCloseTo(preview.x, 0)
    expect(await getNodeRect(page, second)).toEqual(neighbor)
  })

  const frame = page.locator('[data-section-id]')
  const corners = page.locator('[data-section-corner]')

  await test.step('Group both terminals in a section', async () => {
    await page.evaluate((ids) => {
      const api = window.__cateE2E!
      api.setViewport({ x: 360, y: 260 })
      api.selectRelationWindows(ids)
    }, [first, second])
    const canvas = (await page.locator('[data-canvas-container]').first().boundingBox())!
    await openCanvasMenu(page, 'Create Section…', { x: canvas.x + 40, y: canvas.y + 80 })
    await page.getByRole('textbox', { name: 'Create Section' }).fill('Placement')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(frame).toHaveCount(1)
  })

  let joined = ''

  await test.step('A new editor opened from the canvas menu inside the section joins it', async () => {
    const before = await nodeIds(page)
    const box = (await frame.boundingBox())!
    // Blank canvas inside the frame: the strip between the heading and the terminals.
    await openCanvasMenu(page, 'New Document', { x: box.x + box.width * 0.75, y: box.y + 20 })
    joined = await newNode(page, before)
    await settleCamera(page)
    // Return to the overview to inspect the section and place the next window above it.
    await page.evaluate(() => {
      const api = window.__cateE2E!
      api.setZoom(0.5, true)
      api.setViewport({ x: 360, y: 260 })
    })
    const placed = (await getNodeRect(page, joined))!
    const grown = (await frame.boundingBox())!
    expect(inside(placed, grown)).toBe(true)
    await page.locator(`[data-node-id="${joined}"]`).hover()
    await expect(corners).toHaveCount(4)
  })

  let outsider = ''

  await test.step('A new editor opened just above the section lands clear of its frame and stays out of it', async () => {
    const before = await nodeIds(page)
    const box = (await frame.boundingBox())!
    const { zoom } = await page.evaluate(() => window.__cateE2E!.viewport())
    // Blank canvas above the frame. A 500-unit-tall editor with its corner here would end
    // 40 units inside the frame's top margin, clear of every window, so only the frame is in its way.
    await openCanvasMenu(page, 'New Document', { x: box.x + 100, y: box.y - 460 * zoom })
    outsider = await newNode(page, before)
    await settleCamera(page)
    await page.evaluate(() => {
      const api = window.__cateE2E!
      api.setZoom(0.5, true)
      api.setViewport({ x: 360, y: 260 })
    })
    const placed = (await getNodeRect(page, outsider))!
    expect(overlaps(placed, (await frame.boundingBox())!)).toBe(false)
    await page.locator(`[data-node-id="${joined}"]`).hover()
    await expect(corners).toHaveCount(4)
    await page.locator(`[data-node-id="${outsider}"]`).hover()
    await expect(corners).toHaveCount(0)
  })

  await test.step('A maximized window restores to its rectangle and nothing is placed into it meanwhile', async () => {
    const node = page.locator(`[data-node-id="${outsider}"]`)
    const resting = await canvasRect(page, outsider)
    // Centre it at 100%: at low zoom a maximized header sits under the window's title strip.
    await page.evaluate((r) => {
      const api = window.__cateE2E!
      api.setZoom(1, true)
      const { containerSize: c } = api.viewport()
      api.setViewport({ x: c.width / 2 - (r.x + r.width / 2), y: c.height / 2 - (r.y + r.height / 2) })
    }, resting)
    const view = await page.evaluate(() => window.__cateE2E!.viewport())
    await node.hover()
    await node.getByRole('button', { name: 'Maximize' }).click()
    await expect.poll(() => canvasRect(page, outsider)).not.toEqual(resting)
    // A program opens a terminal aimed at the restore area's corner, where nothing else is in
    // the way (no canvas menu is reachable while the maximized window covers the canvas).
    const before = await nodeIds(page)
    await page.evaluate((r) => window.__cateE2E!.createTerminal({ x: r.x, y: r.y }), resting)
    const late = await newNode(page, before)
    expect(overlaps(await canvasRect(page, late), resting)).toBe(false)
    // The new terminal is revealed by moving the camera; pan back as the person would.
    await page.evaluate((v) => {
      const api = window.__cateE2E!
      api.setZoom(v.zoom, true)
      api.setViewport(v.offset)
    }, view)
    await node.hover()
    await node.getByRole('button', { name: 'Restore' }).click()
    await expect.poll(() => canvasRect(page, outsider)).toEqual(resting)
  })

  // The opens below run in a fresh stretch of canvas to the right, filled so that no
  // window fits anywhere in view.
  const root = await page.evaluate(() => {
    const api = window.__cateE2E!
    return api.workspaceList().find((w) => w.id === api.selectedWorkspaceId())!.rootPath
  })
  const file = (name: string) => {
    const at = path.join(root, name)
    writeFileSync(at, `${name}\n`)
    return at
  }
  const fullView = () => page.evaluate(() => {
    const api = window.__cateE2E!
    api.setZoom(1, true)
    api.setViewport({ x: -6010, y: -10 })
  })
  const hits = (at: string) => ({ hits: [{ path: at, section: 'text', sectionLabel: '', snippet: 'placement', score: 1 }], stats: { indexed: 1, total: 1, failed: 0, failures: [] } })
  const overlay = page.getByRole('dialog', { name: 'Workspace search' })
  let agent = ''

  await test.step('Fill the view with windows, one of them an agent terminal', async () => {
    agent = await readyActorTerminal(page, { x: 6000, y: 0 })
    for (const at of [{ x: 6660, y: 0 }, { x: 6000, y: 420 }, { x: 6620, y: 520 }]) {
      const before = await nodeIds(page)
      await page.evaluate((p) => window.__cateE2E!.createEditor(p), at)
      await addedNode(page, before)
    }
    await fullView()
    expect(await coveredInView(page)).toBe(true)
    expect(await overlapping(page)).toEqual([])
  })

  await test.step('An editor an agent opens lands clear of every window and leaves the camera where it was', async () => {
    const view = await camera(page)
    const before = await nodeIds(page)
    await runCate(page, agent, 'editor', 'open', file('agent-note.txt'))
    await addedNode(page, before)
    expect(await overlapping(page)).toEqual([])
    expect(await camera(page)).toEqual(view)
  })

  await test.step('A search result opened with the view full lands clear and is revealed', async () => {
    await fullView()
    const before = await nodeIds(page)
    await page.evaluate((r) => window.__cateE2E!.openWorkspaceSearch('placement', r), hits(file('search-note.txt')))
    await overlay.getByText('search-note.txt', { exact: true }).dblclick()
    const opened = await addedNode(page, before)
    await expect(page.locator(`[data-node-id="${opened}"]`)).toBeInViewport()
    expect(await overlapping(page)).toEqual([])
  })

  await test.step('A search pinned with the view full lands clear and is revealed', async () => {
    await fullView()
    const before = await nodeIds(page)
    await page.evaluate((r) => window.__cateE2E!.openWorkspaceSearch('placement', r), hits(file('pinned-note.txt')))
    await overlay.getByRole('button', { name: 'Pin to canvas' }).click()
    const pinned = await addedNode(page, before)
    await expect(page.locator(`[data-node-id="${pinned}"]`)).toBeInViewport()
    expect(await overlapping(page)).toEqual([])
  })

  await test.step('A context readout pinned with the view full lands clear, is revealed at the same zoom, and leaves the previous window active', async () => {
    await fullView()
    const view = await camera(page)
    const before = await nodeIds(page)
    const previous = await activeWindow(page)
    expect(previous.active).not.toBeNull()
    await pressAndCapture(page)
    await page.getByTestId('context-readout').getByRole('button', { name: 'Pin to canvas' }).click()
    const pinned = await addedNode(page, before)
    await expect(page.locator(`[data-node-id="${pinned}"]`)).toBeInViewport()
    // The view moved just enough to show it, keeping the zoom the person chose.
    expect((await camera(page)).zoom).toBe(view.zoom)
    expect((await camera(page)).offset).not.toEqual(view.offset)
    expect(await overlapping(page)).toEqual([])
    expect(await activeWindow(page)).toEqual(previous)
  })

  // Resizing and docking run further right still: A and B side by side with a 100-unit
  // gap, C below A with a 100-unit gap.
  const trio: string[] = []
  const frameOf = (id: string, edge: string) => page.locator(`[data-resize-frame-for="${id}"] [data-resize-overlay="${edge}"]`)

  await test.step('Set out three editors with gaps between them', async () => {
    for (const at of [{ x: 9000, y: 0 }, { x: 9700, y: 0 }, { x: 9000, y: 600 }]) {
      const before = await nodeIds(page)
      await page.evaluate((p) => window.__cateE2E!.createEditor(p), at)
      trio.push(await addedNode(page, before))
    }
    await page.evaluate(() => {
      const api = window.__cateE2E!
      api.setZoom(0.5, true)
      api.setViewport({ x: -4460, y: 120 })
    })
    expect((await canvasRect(page, trio[1])).x - (await canvasRect(page, trio[0])).x).toBe(700)
  })

  await test.step('Dragging an edge into a neighbor stops at contact', async () => {
    const [a, b] = trio
    const neighbor = await canvasRect(page, b)
    const edge = (await frameOf(a, 'right').boundingBox())!
    await dragMouse(page, { x: edge.x + edge.width / 2, y: edge.y + edge.height / 2 }, { x: edge.x + 200, y: edge.y + edge.height / 2 })
    await expect.poll(async () => (await canvasRect(page, a)).width).toBeGreaterThan(600)
    const grown = await canvasRect(page, a)
    expect(grown.x + grown.width).toBe(neighbor.x)
    expect(await canvasRect(page, b)).toEqual(neighbor)
  })

  await test.step('Dragging a corner toward two neighbors stops before either is covered', async () => {
    const [a, , c] = trio
    await page.evaluate(([a]) => window.__cateE2E!.resizeNode(a, { width: 600, height: 500 }), [a])
    await expect.poll(async () => (await canvasRect(page, a)).width).toBe(600)
    const start = await canvasRect(page, a)
    const corner = (await frameOf(a, 'bottomRight').boundingBox())!
    await dragMouse(page, { x: corner.x + corner.width / 2, y: corner.y + corner.height / 2 }, { x: corner.x + 150, y: corner.y + 150 })
    await expect.poll(async () => (await canvasRect(page, a)).height).toBeGreaterThan(start.height)
    expect(await overlapping(page)).toEqual([])
    const grown = await canvasRect(page, a)
    const below = await canvasRect(page, c)
    expect(grown.y + grown.height).toBeLessThanOrEqual(below.y)
  })

  const panelOf = (id: string) => page.evaluate((id) => window.__cateE2E!.nodes().find((n) => n.id === id)!.panelId, id)
  /** Drag a panel's tab out of its window onto blank canvas above and right of C, where a
   *  window with its corner at the pointer would cover the bottom of B. */
  const tearOut = async (panel: string) => {
    const before = await nodeIds(page)
    const c = (await getNodeRect(page, trio[2]))!
    const grab = await panelTabPoint(page, panel)
    await page.mouse.move(grab.x, grab.y)
    await page.mouse.down()
    await page.mouse.move(c.x + c.width + 8, c.y - 60, { steps: 12 })
    await expect(ghost).toBeVisible()
    const preview = (await ghost.boundingBox())!
    await page.mouse.up()
    const out = await addedNode(page, before)
    await expect.poll(() => getNodeRect(page, out)).toEqual(preview)
    return out
  }
  let docked = ''

  await test.step('Dock A into B as a tab, then drag the tab out: it lands clear where its preview showed', async () => {
    const [a, b] = trio
    docked = await panelOf(a)
    const target = (await getNodeRect(page, b))!
    await dragMouse(page, await tabGrabPoint(page, a), { x: target.x + target.width / 2, y: target.y + 8 }, { steps: 20 })
    await expect(page.locator(`[data-node-id="${a}"]`)).toHaveCount(0)
    await expect(page.locator(`[data-node-id="${b}"] [data-dock-panel-id="${docked}"]`)).toBeVisible()
    const out = await tearOut(docked)
    expect(await overlapping(page)).toEqual([])
    trio[0] = out
  })

  await test.step('Split the window into B, then drag it out again: it lands clear where its preview showed', async () => {
    const [a, b] = trio
    const target = (await getNodeRect(page, b))!
    await dragMouse(page, await tabGrabPoint(page, a), { x: target.x + target.width - 10, y: target.y + target.height / 2 }, { steps: 20 })
    await expect(page.locator(`[data-node-id="${a}"]`)).toHaveCount(0)
    await expect(page.locator(`[data-node-id="${b}"] .dock-tab-bar`)).toHaveCount(2)
    await tearOut(docked)
    await expect(page.locator(`[data-node-id="${b}"] .dock-tab-bar`)).toHaveCount(1)
    expect(await overlapping(page)).toEqual([])
  })

  // A group drag further right again: two loose windows and a locked one, in a row.
  const row: string[] = []

  await test.step('Select two loose windows and a third one locked with its Lock position button', async () => {
    for (const at of [{ x: 15000, y: 0 }, { x: 15700, y: 0 }, { x: 16400, y: 0 }]) {
      const before = await nodeIds(page)
      await page.evaluate((p) => window.__cateE2E!.createEditor(p), at)
      row.push(await addedNode(page, before))
    }
    await page.evaluate(() => {
      const api = window.__cateE2E!
      api.setZoom(0.4, true)
      api.setViewport({ x: -6100, y: 150 })
    })
    const locked = page.locator(`[data-node-id="${row[2]}"]`)
    // The window's buttons show while the pointer is over its tab bar.
    await locked.locator('.dock-tab-bar').hover()
    await locked.getByRole('button', { name: 'Lock position', pressed: false }).click()
    await expect(locked.getByRole('button', { name: 'Lock position', pressed: true })).toBeVisible()
    await page.evaluate((ids) => window.__cateE2E!.selectRelationWindows(ids), row)
  })

  await test.step('Dragging the selection moves the two loose windows by the same delta and leaves the locked one in place', async () => {
    const start = await Promise.all(row.map((id) => canvasRect(page, id)))
    const grab = await tabGrabPoint(page, row[0])
    // 280 screen pixels down at 40% zoom is 700 canvas units, onto empty canvas.
    await dragMouse(page, grab, { x: grab.x, y: grab.y + 280 }, { steps: 20 })
    await expect.poll(async () => (await canvasRect(page, row[0])).y).toBeGreaterThan(start[0].y)
    const [a, b, locked] = await Promise.all(row.map((id) => canvasRect(page, id)))
    const delta = { x: a.x - start[0].x, y: a.y - start[0].y }
    expect(delta.x).toBe(0)
    expect(Math.abs(delta.y - 700)).toBeLessThanOrEqual(20)
    expect({ x: b.x - start[1].x, y: b.y - start[1].y }).toEqual(delta)
    expect(locked).toEqual(start[2])
    expect(await overlapping(page)).toEqual([])
  })
})

/** A point on a panel's own tab, clear of its buttons. */
async function panelTabPoint(page: Page, panel: string) {
  const point = await page.evaluate((id) => {
    const tab = document.querySelector(`[data-dock-panel-id="${id}"]`)!
    const r = tab.getBoundingClientRect()
    for (let frac = 0.1; frac < 0.9; frac += 0.05) {
      const el = document.elementFromPoint(r.x + r.width * frac, r.y + r.height / 2)
      if (el?.closest(`[data-dock-panel-id="${id}"]`) && !el.closest('button')) return { x: r.x + r.width * frac, y: r.y + r.height / 2 }
    }
    return null
  }, panel)
  expect(point, 'the tab has a grab point').not.toBeNull()
  return point!
}

/** The ids of the windows added since `before` (on screen or not). */
async function addedNode(page: Page, before: string[]) {
  let id = ''
  await expect.poll(async () => {
    id = (await nodeIds(page)).find((n) => !before.includes(n)) ?? ''
    return id
  }).not.toBe('')
  return id
}
/** Every pair of windows whose canvas rectangles overlap. */
function overlapping(page: Page) {
  return page.evaluate(() => {
    const nodes = window.__cateE2E!.nodes()
    const pairs: string[] = []
    nodes.forEach((p, i) => nodes.slice(i + 1).forEach((q) => {
      if (p.origin.x < q.origin.x + q.size.width && q.origin.x < p.origin.x + p.size.width &&
        p.origin.y < q.origin.y + q.size.height && q.origin.y < p.origin.y + p.size.height) pairs.push(`${p.id} × ${q.id}`)
    }))
    return pairs
  })
}
/** Whether the middle of each quarter of the view shows a window. */
function coveredInView(page: Page) {
  return page.evaluate(() => {
    const r = document.querySelector('[data-canvas-container]')!.getBoundingClientRect()
    const points = [[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]
    return points.every(([fx, fy]) => !!document.elementFromPoint(r.x + r.width * fx, r.y + r.height * fy)?.closest('[data-node-id]'))
  })
}
const camera = (page: Page) => page.evaluate(() => {
  const { zoom, offset } = window.__cateE2E!.viewport()
  return { zoom, offset }
})

/** Right-click the canvas at page point `at` and pick `label` from the native menu. */
async function openCanvasMenu(page: Page, label: string, at: { x: number; y: number }) {
  await test.step(`Choose ${label} from the canvas menu`, async () => {
    await chooseNativeMenu({ app }, label)
    await page.mouse.click(at.x, at.y, { button: 'right' })
  }, { box: true })
}
function nodeIds(page: Page) {
  return page.evaluate(() => window.__cateE2E!.nodes().map((n) => n.id))
}
/** The id of the window that appeared since `before`, once it is on screen. */
async function newNode(page: Page, before: string[]) {
  let id = ''
  await expect.poll(async () => {
    id = (await nodeIds(page)).find((n) => !before.includes(n)) ?? ''
    return id
  }).not.toBe('')
  await expect(page.locator(`[data-node-id="${id}"]`)).toBeVisible()
  return id
}
/** A window's resting rectangle in canvas units. */
async function canvasRect(page: Page, id: string): Promise<Box> {
  const n = (await page.evaluate((id) => window.__cateE2E!.nodes().find((x) => x.id === id), id))!
  return { x: n.origin.x, y: n.origin.y, width: n.size.width, height: n.size.height }
}

type Box = { x: number; y: number; width: number; height: number }
/** Whether two on-screen rectangles share more than half a pixel. */
function overlaps(p: Box, q: Box) {
  return p.x < q.x + q.width - 0.5 && q.x < p.x + p.width - 0.5 && p.y < q.y + q.height - 0.5 && q.y < p.y + p.height - 0.5
}
/** Whether `p` lies within `q`, to half a pixel. */
function inside(p: Box, q: Box) {
  return p.x >= q.x - 0.5 && p.y >= q.y - 0.5 && p.x + p.width <= q.x + q.width + 0.5 && p.y + p.height <= q.y + q.height + 0.5
}

test('T-E-013 coincident locked windows stay discoverable, a third window opened beside them lands clear, and the warning clears for good once one is unlocked', async () => {
  const { electronApp, mainWindow: page } = await launchApp()
  app = electronApp
  const a = await seedTerminal(page, { x: 40, y: 120 })
  const b = await seedTerminal(page, { x: 780, y: 120 })
  await page.evaluate(([first, second]) => window.__cateE2E!.loadLockedPair(first, second), [a, b])
  const show = page.getByRole('button', { name: 'Show conflicts' })
  const top = page.locator(`[data-node-id="${b}"]`)

  await test.step('Locate the locked pair outside the viewport', async () => {
    await expect(show).toBeVisible()
    await show.click()
    await expect(top).toBeInViewport()
    await expect(page.locator(`[data-node-id="${a}"]`)).toBeInViewport()
  })

  await test.step('The warning survives a reopen while both stay locked', async () => {
    await page.evaluate(() => window.__cateE2E!.saveAndReloadWorkspace())
    await expect(top).toBeVisible()
    await expect(show).toBeVisible()
  })

  await test.step('A window opened from the canvas menu beside the pair lands clear of both, and the warning still names the pair', async () => {
    const warning = page.locator('[data-locked-conflict]')
    await expect(warning).toContainText('Terminal 1')
    await expect(warning).toContainText('Terminal 2')
    const named = (await warning.textContent())!
    // Frame the pair at 50% with blank canvas around it.
    const pair = await canvasRect(page, b)
    await page.evaluate((r) => {
      const api = window.__cateE2E!
      api.setZoom(0.5, true)
      const { containerSize: c } = api.viewport()
      api.setViewport({ x: c.width / 2 - (r.x + r.width / 2) * 0.5, y: c.height / 2 - (r.y + r.height / 2) * 0.5 })
    }, pair)
    const box = (await top.boundingBox())!
    const before = await nodeIds(page)
    // Blank canvas up and left of the pair: an editor with its corner here would cover both.
    await openCanvasMenu(page, 'New Document', { x: box.x - 60, y: box.y - 40 })
    const third = await newNode(page, before)
    const placed = (await getNodeRect(page, third))!
    expect(overlaps(placed, (await getNodeRect(page, a))!)).toBe(false)
    expect(overlaps(placed, (await getNodeRect(page, b))!)).toBe(false)
    await expect(warning).toHaveText(named)
  })

  await test.step('Unlock the top window, check the positions and reopen without the warning', async () => {
    await show.click()
    await top.hover()
    await top.getByRole('button', { name: 'Lock position', pressed: true }).click()
    await expect(show).toHaveCount(0)
    const first = (await getNodeRect(page, a))!
    const second = (await getNodeRect(page, b))!
    expect(overlaps(first, second)).toBe(false)
    await page.evaluate(() => window.__cateE2E!.saveAndReloadWorkspace())
    await top.hover()
    await expect(top.getByRole('button', { name: 'Lock position', pressed: false })).toBeVisible()
    await expect(show).toHaveCount(0)
  })
})

/** The active canvas window and the selected ones, by node id. */
async function activeWindow(page: Page): Promise<{ active: string | null; selected: string[] }> {
  return page.evaluate(() => {
    const nodes = window.__cateE2E!.nodes()
    return { active: nodes.find((n) => n.active)?.id ?? null, selected: nodes.filter((n) => n.selected).map((n) => n.id) }
  })
}
