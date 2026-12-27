// Window Top Declutter — plain titles, docking gestures and window control visibility — Phase: none (Window Top Declutter, CP2) (REQ-005, REQ-006, REQ-007, REQ-008)
// Test Plan: window-top-declutter §4.2
// Drives the canvas and the native detached windows in isolated workspaces.
import { expect, test, type Page } from '@playwright/test'
import { readyActorTerminal, runCate } from './fixtures/workspace-cli-terminal'
import { bringNodeIntoView, getNodeOrigin } from './fixtures/electron-app'
import { launchSwitcherFixture, type SwitcherFixture } from './fixtures/switcher-app'

let fixture: SwitcherFixture

test.beforeEach(async () => { fixture = await launchSwitcherFixture() })

test.afterEach(async () => { await fixture?.close() })

const detachedInset = process.platform === 'darwin' ? 78 : 0
const windowTitle = (page: Page, panelId: string) => page.locator(`[data-window-title="${panelId}"]`)

async function detachedPage() {
  await expect.poll(() => fixture.app.windows().some(page => page.url().includes('type=dock'))).toBe(true)
  return fixture.app.windows().find(page => page.url().includes('type=dock'))!
}

test('T-E-005 a single panel has a plain title on the canvas, in tabs-only mode and in a detached window', async () => {
  const { page } = fixture
  const editor = await fixture.editor({ x: 80, y: 120 })
  const title = windowTitle(page, editor.panelId)

  await test.step('See the editor title on the canvas', async () => {
    await expect(title).toBeVisible()
    await expect(title).toHaveCSS('font-size', '12.5px')
    await expect(title).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(title.locator('[data-tab-close]')).toHaveCount(0)
  })

  await test.step('Move it to the main dock and close the canvas', async () => {
    await page.evaluate(id => {
      const h = window.__cateE2E!
      h.movePanelToZone(id, 'center')
      h.closePanel(h.panelIdsOfType('canvas')[0])
    }, editor.panelId)
    await expect(page.locator('[data-canvas-area]')).toHaveCount(0)
    const docked = page.locator('[data-dock-zone="center"]').locator(title)
    await expect(docked).toBeVisible()
    await expect(docked.locator('svg')).toHaveAttribute('width', '13')
  })

  await test.step('Open the same editor in a detached window', async () => {
    await page.evaluate(id => window.__cateE2E!.detachPanel(id), editor.panelId)
    const detached = await detachedPage()
    const detachedTitle = windowTitle(detached, editor.panelId)
    await expect(detachedTitle).toBeVisible()
    expect((await detachedTitle.boundingBox())!.x).toBeGreaterThanOrEqual(detachedInset)
    await expect(detachedTitle.locator('[data-tab-close]')).toHaveCount(0)
  })
})

test('T-E-006 dragging the plain title moves its canvas window or detaches its dock panel', async () => {
  const { page } = fixture
  const editor = await fixture.editor({ x: 80, y: 120 })
  const title = windowTitle(page, editor.panelId)
  await page.evaluate(() => window.__cateE2E!.setZoom(1))
  await bringNodeIntoView(page, editor.nodeId, { x: 340, y: 140 })

  await test.step('Drag the canvas window by its title', async () => {
    const before = (await getNodeOrigin(page, editor.nodeId))!
    const bounds = (await title.boundingBox())!
    const x = bounds.x + 20
    const y = bounds.y + bounds.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 80, y + 35, { steps: 6 })
    await page.mouse.up()
    await expect.poll(async () => (await getNodeOrigin(page, editor.nodeId))?.x).toBeGreaterThan(before.x + 55)
    await expect(title).toBeVisible()
  })

  await test.step('Drag the same title past the main window from a dock stack', async () => {
    await page.evaluate(id => window.__cateE2E!.movePanelToZone(id, 'left'), editor.panelId)
    const dockTitle = page.locator('[data-dock-zone="left"]').locator(title)
    await expect(dockTitle).toBeVisible()
    const bounds = (await dockTitle.boundingBox())!
    const x = bounds.x + bounds.width / 2
    const y = bounds.y + bounds.height / 2
    const pastRightEdge = await page.evaluate(() => window.innerWidth + 120)
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 80, y, { steps: 6 })
    await page.mouse.move(pastRightEdge, y)
    await page.mouse.up()
    await expect(windowTitle(await detachedPage(), editor.panelId)).toBeVisible()
    await expect(dockTitle).toHaveCount(0)
  })
})

test('T-E-008 an unfocused canvas window shows its status and reveals clickable window buttons on hover', async () => {
  const { page } = fixture
  // Visible canvas nodes can precede the main process's panel registry report.
  type ReportedWindow = Window & { reportedPanelIds?: string[] }
  await page.evaluate(() => {
    const state = window as ReportedWindow
    state.reportedPanelIds = []
    window.electronAPI.onWindowPanelsChanged(panels => {
      state.reportedPanelIds = panels.map(panel => panel.panelId)
    })
  })
  const first = await fixture.editor({ x: 80, y: 120 })
  const second = await fixture.editor({ x: 600, y: 120 })
  const terminal = await readyActorTerminal(page, { x: 200, y: 540 })
  await expect.poll(() => page.evaluate(id =>
    (window as ReportedWindow).reportedPanelIds?.includes(id), first.panelId),
  { message: 'The editor is in the main process panel registry' }).toBe(true)
  await runCate(page, terminal, 'panel', 'claim', first.panelId)
  await page.evaluate(({ first, second }) => {
    const h = window.__cateE2E!
    h.setZoom(1); h.resetViewport()
    h.resizeNode(first.nodeId, { width: 420, height: 350 })
    h.resizeNode(second.nodeId, { width: 420, height: 350 })
    h.seedAgentState(first.panelId, 'running')
    h.focusPanel(second.panelId)
  }, { first, second })

  const background = page.locator(`[data-node-id="${first.nodeId}"]`)
  const close = background.getByTestId('window-close')
  // A click moves the keyboard to the second window: buttons also show while the keyboard is in a window.
  await page.getByTestId(`canvas-node-${second.nodeId}`).click({ position: { x: 200, y: 200 } })
  await page.mouse.move(12, 12)
  await expect(background).toHaveAttribute('data-node-active', 'false')
  await expect(close).toHaveCSS('opacity', '0')
  await expect(close).toHaveCSS('pointer-events', 'none')
  const title = windowTitle(page, first.panelId)
  await expect(title.locator('[data-agent-status="working"]')).toBeVisible()
  await expect(title.locator('[data-owner-dot]')).toHaveCSS('opacity', '1')

  await background.hover({ position: { x: 190, y: 20 } })
  await expect(close).toHaveCSS('opacity', '1')
  await expect(close).toHaveCSS('pointer-events', 'auto')
  await page.mouse.move(12, 12)
  await expect(close).toHaveCSS('opacity', '0')
  await background.hover({ position: { x: 190, y: 20 } })
  await expect(close).toHaveCSS('opacity', '1')
  await page.evaluate(() => window.__cateE2E!.actorConfirmResponseSet(true))
  await close.click()
  await expect(background).toHaveCount(0)
})

test('T-E-009 dock zones and detached windows keep their window buttons visible away from the pointer', async () => {
  const { page } = fixture
  const editor = await fixture.editor({ x: 80, y: 120 })
  await page.evaluate(id => window.__cateE2E!.movePanelToZone(id, 'left'), editor.panelId)
  await page.mouse.move(12, 500)
  const dockButtons = page.locator('[data-dock-zone="left"]').locator('[data-window-button]')
  await expect(dockButtons).toHaveCount(3)
  await expect(dockButtons.and(page.getByTestId('quick-chat-open'))).toHaveCount(1)
  for (const button of await dockButtons.all()) {
    await expect(button).toBeVisible()
    await expect(button).toHaveCSS('opacity', '1')
    await expect(button).toHaveCSS('pointer-events', 'auto')
  }

  await page.evaluate(id => window.__cateE2E!.detachPanel(id), editor.panelId)
  const detached = await detachedPage()
  await detached.mouse.move(12, 150)
  const detachedButtons = detached.locator('[data-window-button]')
  await expect(detachedButtons).toHaveCount(3)
  await expect(detachedButtons.and(detached.getByTestId('quick-chat-open'))).toHaveCount(1)
  for (const button of await detachedButtons.all()) {
    await expect(button).toBeVisible()
    await expect(button).toHaveCSS('opacity', '1')
    await expect(button).toHaveCSS('pointer-events', 'auto')
  }
})
