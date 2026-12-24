// Canvas windows and main tabs — Phase none (REQ-001, REQ-002)
// Test Plan: canvas-and-tabs §1–2
// Real drags in a hidden Electron window. The native-menu fixture records and answers the actual menu.
import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import { bringNodeIntoView, closeApp, dragMouse, getNodeOrigin, launchApp, seedTerminal, tabGrabPoint } from './fixtures/electron-app'
import { answerNativeMenus, menusShown, pickNextMenuItem } from './fixtures/nativeMenu'

let app: ElectronApplication
let page: Page

test.beforeEach(async () => {
  ;({ electronApp: app, mainWindow: page } = await launchApp())
})

test.afterEach(async () => closeApp(app))

const mainTab = (id: string) => page.locator(`[data-dock-panel-id="${id}"]:not([data-node-id] *)`)
const canvasTab = (id: string) => page.locator(`[data-node-id] [data-dock-panel-id="${id}"]`)
const panelOf = (nodeId: string) => page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)!.panelId, nodeId)

async function dragCanvasWindowToMain(zone: 'center' | 'bottom') {
  const targetId = await page.evaluate(zone => {
    const harness = window.__cateE2E!
    return zone === 'center' ? harness.createDockCanvas() : harness.createDockEditor(zone)
  }, zone)
  const nodeId = await seedTerminal(page, { x: 350, y: 240 })
  await bringNodeIntoView(page, nodeId)
  const sourceId = await panelOf(nodeId)
  const before = await getNodeOrigin(page, nodeId)
  await expect(mainTab(targetId)).toBeVisible()
  const target = await mainTab(targetId).boundingBox()

  await dragMouse(page, await tabGrabPoint(page, nodeId), {
    x: target!.x + target!.width / 2, y: target!.y + target!.height / 2,
  })

  return { nodeId, sourceId, before }
}

test('T-E-791 dropping onto the main center tabs keeps the canvas window where it was', {
  annotation: { type: 'requirement', description: 'REQ-001: When a user releases a canvas window on the main tab strip, the app shall leave the window in its original canvas position.' },
}, async () => {
  const { nodeId, sourceId, before } = await dragCanvasWindowToMain('center')
  await expect(canvasTab(sourceId)).toBeVisible()
  await expect(mainTab(sourceId)).toHaveCount(0)
  expect(await getNodeOrigin(page, nodeId)).toStrictEqual(before)
})

test('T-E-792 dropping onto the main bottom tabs keeps the canvas window where it was', {
  annotation: { type: 'requirement', description: 'REQ-001: When a user releases a canvas window on the bottom dock, the app shall leave the window in its original canvas position.' },
}, async () => {
  const { nodeId, sourceId, before } = await dragCanvasWindowToMain('bottom')
  await expect(canvasTab(sourceId)).toBeVisible()
  await expect(mainTab(sourceId)).toHaveCount(0)
  expect(await getNodeOrigin(page, nodeId)).toStrictEqual(before)
})

test('T-E-793 dragging a main tab over the canvas background keeps it in the main dock', {
  annotation: { type: 'requirement', description: 'REQ-001: When a user releases a main tab over the canvas background, the app shall keep the panel in its main tab.' },
}, async () => {
  const ids = await page.evaluate(() => {
    const harness = window.__cateE2E!
    const canvas = harness.createDockCanvas()
    return { canvas, editor: harness.createDockEditor() }
  })
  await mainTab(ids.canvas).click()
  const target = page.locator(`[data-canvas-panel-id="${ids.canvas}"]`)
  await expect(target).toBeVisible()
  await expect(mainTab(ids.editor)).toBeVisible()
  const bounds = await target.boundingBox()
  const tab = await mainTab(ids.editor).boundingBox()

  await dragMouse(page, { x: tab!.x + 8, y: tab!.y + tab!.height / 2 }, {
    x: bounds!.x + bounds!.width / 2, y: bounds!.y + bounds!.height / 2,
  })

  await expect(mainTab(ids.editor)).toBeVisible()
  await expect(canvasTab(ids.editor)).toHaveCount(0)
})

test('T-E-794 Move to Tab and Move to Canvas relocate the same panel', {
  annotation: [
    { type: 'requirement', description: 'REQ-002: When a user chooses Move to Tab, the app shall show the original panel in the main tab strip.' },
    { type: 'requirement', description: 'REQ-002: When a user chooses a canvas from the moved tab’s context menu, the app shall open the chosen canvas and show the original panel there.' },
  ],
}, async () => {
  await answerNativeMenus(app)
  const canvases = await page.evaluate(async () => {
    const harness = window.__cateE2E!
    const destination = harness.createDockCanvas()
    await harness.renamePanel(destination, 'Research')
    const source = harness.createDockCanvas()
    await harness.renamePanel(source, 'Planning')
    return { source, destination }
  })
  await mainTab(canvases.source).click()
  const nodeId = await seedTerminal(page, { x: 350, y: 240 })
  await bringNodeIntoView(page, nodeId)
  const panelId = await panelOf(nodeId)

  await pickNextMenuItem(app, 'move-to-tab')
  await canvasTab(panelId).click({ button: 'right' })
  expect((await menusShown(app)).at(-1)).toContainEqual(expect.objectContaining({ label: 'Move to Tab' }))
  await expect(mainTab(panelId)).toBeVisible()
  await expect(page.locator(`[data-node-id="${nodeId}"]`)).toHaveCount(0)

  await pickNextMenuItem(app, 'main-tab-move-to-canvas:' + canvases.destination)
  await mainTab(panelId).click({ button: 'right' })
  expect((await menusShown(app)).at(-1)).toContainEqual(expect.objectContaining({
    label: 'Move to Canvas', submenu: expect.arrayContaining([expect.objectContaining({ label: 'Research' })]),
  }))
  await expect(mainTab(panelId)).toHaveCount(0)
  await expect(page.locator(`[data-canvas-panel-id="${canvases.destination}"]`).locator(canvasTab(panelId))).toBeVisible()
})

test('T-E-795 a single open canvas is a direct menu action', {
  annotation: { type: 'requirement', description: 'REQ-002: When a workspace has one open canvas, the app shall offer a direct Move to Canvas action for its main tabs.' },
}, async () => {
  await answerNativeMenus(app)
  const editor = await page.evaluate(() => window.__cateE2E!.createDockEditor())
  await mainTab(editor).click({ button: 'right' })
  const item = (await menusShown(app)).at(-1)?.find(item => item.label === 'Move to Canvas')
  expect(item).toBeDefined()
  expect(item?.submenu).toBeUndefined()

  await pickNextMenuItem(app, item!.id!)
  await mainTab(editor).click({ button: 'right' })
  await expect(canvasTab(editor)).toBeVisible()
  await expect(mainTab(editor)).toHaveCount(0)
})

test('T-E-796 a tabs-only workspace has no Move to Canvas command', {
  annotation: { type: 'requirement', description: 'REQ-002: While a workspace has no open canvases, the app shall omit Move to Canvas from its main tab menus.' },
}, async () => {
  await answerNativeMenus(app)
  const editor = await page.evaluate(() => window.__cateE2E!.createDockEditor())
  const canvasTabBeforeClose = page.locator(`[data-dock-zone="center"] [data-dock-panel-id]:not([data-dock-panel-id="${editor}"])`)
  await expect(canvasTabBeforeClose).toHaveAttribute('data-dock-panel-id', /.+/)
  const canvas = await canvasTabBeforeClose.getAttribute('data-dock-panel-id')
  await page.evaluate(id => window.__cateE2E!.closePanel(id!), canvas)
  await expect(mainTab(canvas!)).toHaveCount(0)

  await mainTab(editor).click({ button: 'right' })
  expect((await menusShown(app)).at(-1)).not.toContainEqual(expect.objectContaining({ label: 'Move to Canvas' }))
  await expect(mainTab(editor)).toBeVisible()
})
