// Move between canvas tabs — native context menus and live panel placement — Phase: none (contributor feature).
// NO-TRACE: Covers the approved Move to Canvas feature plan from the implementation request.
import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import { chooseNativeMenu, readNativeMenu } from './fixtures/board-test'
import { readyTerminal, runInCateTerminal } from './fixtures/workspace-cli-terminal'
import { bringNodeIntoView, closeApp, launchApp } from './fixtures/electron-app'

let app: ElectronApplication
let page: Page
let source: string
const point = { x: 320, y: 160 }
const shellPid = process.platform === 'win32' ? '$PID' : 'printf "%s" "$$"'

test.beforeEach(async () => {
  ;({ electronApp: app, mainWindow: page } = await launchApp())
  await page.evaluate(() => window.__cateE2E!.setActiveLeftSidebarView(null))
  source = (await page.evaluate(() => window.__cateE2E!.activeCanvasPanelId()))!
})

test.afterEach(async () => { await closeApp(app) })

// The canvas and title strip expose stable canvas/panel identity attributes.
const canvas = (id: string) => page.locator(`[data-canvas-panel-id="${id}"]`)
const canvasTab = (id: string) => page.locator(`[data-tab-panel-id="${id}"]`)
const panelTitle = (id: string) => page.locator(`[data-dock-panel-id="${id}"]`)

async function addDestination() {
  const id = await page.evaluate(() => window.__cateE2E!.createDockCanvas())
  await canvas(id).waitFor()
  const title = (await canvasTab(id).innerText()).trim()
  await canvasTab(source).click()
  await canvas(source).waitFor()
  return { id, title }
}

test('AUX-canvas-move-terminal a terminal tab moves to the chosen canvas with its shell still running', {
  annotation: { type: 'requirement', description: 'REQ-MovePanel: When the user chooses another canvas from a terminal tab menu, the app shall reveal the terminal there with its live shell and leave its sibling tab on the source canvas.' },
}, async () => {
  const nodeId = await readyTerminal(page, (p, at) => p.evaluate(p => window.__cateE2E!.createTerminal(p), at), point)
  await bringNodeIntoView(page, nodeId, point)
  const node = page.getByTestId(`canvas-node-${nodeId}`)
  // eslint-disable-next-line playwright/no-raw-locators -- the title identity supplies the terminal panel ID
  const panelId = (await node.locator('[data-window-title]').getAttribute('data-window-title'))!
  const shell = await runInCateTerminal(page, nodeId, shellPid)
  expect(shell.code).toBe(0)
  expect(shell.output.trim()).toMatch(/^\d+$/)

  await test.step('the command appears when another canvas is available', async () => {
    const original = await readNativeMenu({ app }, () => panelTitle(panelId).click({ button: 'right' }))
    expect(original.map(item => item.label)).not.toContain('Move to Canvas')
  })

  const sibling = await page.evaluate(id => window.__cateE2E!.addEditorTab(id), nodeId)
  const destination = await addDestination()

  await test.step('choose the destination from the terminal tab menu', async () => {
    const menu = await readNativeMenu({ app }, () => panelTitle(panelId).click({ button: 'right' }))
    expect(menu.find(item => item.label === 'Move to Canvas')?.submenu.map(item => item.label)).toStrictEqual([destination.title])
    await chooseNativeMenu({ app }, destination.title)
    await panelTitle(panelId).click({ button: 'right' })
    await expect(canvas(destination.id).getByTestId(/^canvas-node-/).filter({ has: panelTitle(panelId) })).toBeVisible()
    const movedNodeId = (await page.evaluate(id => window.__cateE2E!.nodeForPanel(id), panelId))!
    const movedShell = await runInCateTerminal(page, movedNodeId, shellPid)
    expect(movedShell).toStrictEqual(shell)
  })

  await test.step('the source still shows the sibling and has no second terminal tab', async () => {
    await canvasTab(source).click()
    await expect(canvas(source).locator(`[data-dock-panel-id="${sibling}"]`)).toBeVisible()
    await expect(canvas(source).locator(`[data-dock-panel-id="${panelId}"]`)).toHaveCount(0)
  })
})

test('AUX-canvas-move-split a split window moves intact and stays on its destination after reload', {
  annotation: { type: 'requirement', description: 'REQ-MoveWindow: When the user chooses another canvas from a split window menu, the app shall reveal both panes together on that canvas and restore the window there when the workspace reloads.' },
}, async () => {
  const first = await page.evaluate(at => window.__cateE2E!.createBrowser(at, 'about:blank'), point)
  const nodeId = (await page.evaluate(id => window.__cateE2E!.nodeForPanel(id), first))!
  await bringNodeIntoView(page, nodeId, point)
  const second = await page.evaluate(id => window.__cateE2E!.splitNodeWithBrowser(id, 'about:blank'), nodeId)
  const destination = await addDestination()
  const windowWithSplit = page.getByTestId(/^canvas-node-/).filter({ has: panelTitle(first) })

  const moved = canvas(destination.id).getByTestId(/^canvas-node-/).filter({ has: panelTitle(first) })

  await test.step('move the split window from its grab strip', async () => {
    // eslint-disable-next-line playwright/no-raw-locators -- the split window's draggable strip has no accessible role
    const grabStrip = windowWithSplit.locator('[data-node-grab-strip]')
    const menu = await readNativeMenu({ app }, () => grabStrip.click({ button: 'right', position: { x: 20, y: 8 } }))
    expect(menu.find(item => item.label === 'Move to Canvas')?.submenu.map(item => item.label)).toStrictEqual([destination.title])
    await chooseNativeMenu({ app }, destination.title)
    await grabStrip.click({ button: 'right', position: { x: 20, y: 8 } })
    // eslint-disable-next-line playwright/no-raw-locators -- only a split window renders this grab strip
    await expect(moved.locator('[data-node-grab-strip]')).toBeVisible()
    await expect(moved.locator(`[data-dock-panel-id="${second}"]`)).toBeVisible()
  })

  await test.step('reload the workspace and find the window only on the destination', async () => {
    await page.evaluate(() => window.__cateE2E!.saveAndReloadWorkspace())
    await canvasTab(source).click()
    await expect(canvas(source)).toBeVisible()
    await expect(canvas(source).locator(`[data-dock-panel-id="${first}"]`)).toHaveCount(0)
    await canvasTab(destination.id).click()
    await expect(moved).toHaveCount(1)
    await expect(moved.locator(`[data-dock-panel-id="${second}"]`)).toBeVisible()
  })
})

test('AUX-canvas-move-section a locked member blocks the section move and unlocking lets every window move together', {
  annotation: { type: 'requirement', description: 'REQ-MoveSection: When the user chooses a destination for a section, the app shall identify locked members or move the intact section and preserve it through reload.' },
}, async () => {
  const terminal = await readyTerminal(page, (p, at) => p.evaluate(p => window.__cateE2E!.createTerminal(p), at), point)
  await bringNodeIntoView(page, terminal, point)
  const shell = await runInCateTerminal(page, terminal, shellPid)
  expect(shell.code).toBe(0)
  expect(shell.output.trim()).toMatch(/^\d+$/)
  const first = await page.evaluate(() => window.__cateE2E!.createBrowser({ x: 910, y: 160 }, 'about:blank'))
  const browser = (await page.evaluate(id => window.__cateE2E!.nodeForPanel(id), first))!
  await page.evaluate(({ terminal, browser }) => {
    const api = window.__cateE2E!
    api.resizeNode(terminal, { width: 440, height: 310 })
    api.moveNode(terminal, { x: 160, y: 240 })
    api.resizeNode(browser, { width: 480, height: 310 })
    api.moveNode(browser, { x: 630, y: 240 })
    api.setZoom(0.7, true)
    api.resetViewport()
    api.selectRelationWindows([terminal, browser])
  }, { terminal, browser })
  const second = await page.evaluate(id => window.__cateE2E!.splitNodeWithBrowser(id, 'about:blank'), browser)
  const terminalWindow = page.getByTestId(`canvas-node-${terminal}`)
  const terminalTitle = await terminalWindow.getByText(/^Terminal \d+$/).innerText()
  const heading = (id: string) => canvas(id).getByRole('button', { name: 'Research', exact: true })

  await test.step('create a section around the two windows', async () => {
    const openMenu = () => canvas(source).click({ button: 'right', position: { x: 50, y: 95 } })
    await chooseNativeMenu({ app }, 'Create Section…')
    await openMenu()
    await page.getByRole('textbox', { name: 'Create Section' }).fill('Research')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(heading(source)).toBeVisible()
    const menu = await readNativeMenu({ app }, () => heading(source).click({ button: 'right' }))
    expect(menu.map(item => item.label)).not.toContain('Move to Canvas')
  })

  const destination = await addDestination()

  await test.step('a locked member keeps the section on its source', async () => {
    await terminalWindow.getByRole('button', { name: 'Lock position', exact: true }).press('Enter')
    const menu = await readNativeMenu({ app }, () => heading(source).click({ button: 'right' }))
    expect(menu.find(item => item.label === 'Move to Canvas')?.submenu.map(item => item.label)).toStrictEqual([destination.title])
    await chooseNativeMenu({ app }, destination.title)
    await heading(source).click({ button: 'right' })
    await expect(page.getByRole('status', { name: `Before moving the section, unlock ${terminalTitle}.`, exact: true })).toBeVisible()
    await expect(heading(source)).toBeVisible()
    await expect(terminalWindow).toBeVisible()
    await expect(canvas(source).getByTestId(/^canvas-node-/).filter({ has: panelTitle(second) })).toBeVisible()
  })

  await test.step('unlock and move both windows with the section', async () => {
    await terminalWindow.getByRole('button', { name: 'Lock position', exact: true, pressed: true }).press('Enter')
    await chooseNativeMenu({ app }, destination.title)
    await heading(source).click({ button: 'right' })
    await expect(heading(destination.id)).toBeVisible()
    await expect(canvas(destination.id).getByTestId(/^canvas-node-/).filter({ has: panelTitle(first) }).filter({ has: panelTitle(second) })).toBeVisible()
    const movedShell = await runInCateTerminal(page, terminal, shellPid)
    expect(movedShell).toStrictEqual(shell)
    await expect.poll(() => page.evaluate(() => window.__cateE2E!.sections().flatMap(section => section.memberNodeIds).sort()))
      .toStrictEqual([terminal, browser].sort())
  })

  await test.step('reload and find the intact section only on the destination', async () => {
    await page.evaluate(() => window.__cateE2E!.saveAndReloadWorkspace())
    await canvasTab(source).click()
    await expect(canvas(source)).toBeVisible()
    await expect(heading(source)).toHaveCount(0)
    await expect(terminalWindow).toHaveCount(0)
    await canvasTab(destination.id).click()
    await expect(heading(destination.id)).toHaveCount(1)
    await expect(terminalWindow).toBeVisible()
    await expect(canvas(destination.id).getByTestId(/^canvas-node-/).filter({ has: panelTitle(first) }).filter({ has: panelTitle(second) })).toBeVisible()
  })
})
