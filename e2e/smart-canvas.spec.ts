// Smart canvas — organize related windows from the canvas menu — Phase 19 (REQ-001)
// Test Plan: smart-canvas §Cases
// The fixture seeds activity; the real native menu and canvas render the resulting layout.
import { test, expect } from '@playwright/test'
import { launchSwitcherFixture, type SwitcherFixture } from './fixtures/switcher-app'
import { injectOverviews, overview, resource } from './fixtures/show-related'
import { getNodeOrigin, tabGrabPoint } from './fixtures/electron-app'
import { chooseNativeMenu } from './fixtures/board-test'

let f: SwitcherFixture

test.afterEach(async () => { if (f) await f.close() })

test('T-E-19.1.01 organizing from the canvas menu gathers related windows and undo restores them', async () => {
  f = await launchSwitcherFixture()
  const agent = await f.editor({ x: 100, y: 100 })
  const unrelated = await f.editor({ x: 1500, y: 100 })
  const related = await f.editor({ x: 3000, y: 100 })
  const ws = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
  await injectOverviews(f.app, ws, [overview('agent', agent.panelId, ws, { resources: [resource(related.panelId)] })])
  await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.agentOverview('agent')?.resources.length)).toBe(1)
  const canvas = f.page.locator('[data-canvas-container]').first()
  const openCanvasMenu = () => canvas.click({ button: 'right', position: { x: 25, y: 75 } })

  // Related is offered in the whole-canvas submenu once the canvas has a section.
  await f.page.evaluate(id => window.__cateE2E!.selectRelationWindows([id]), unrelated.nodeId)
  await chooseNativeMenu(f, 'Create Section…')
  await openCanvasMenu()
  await f.page.getByRole('textbox', { name: 'Create Section' }).fill('Unrelated')
  await f.page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(canvas.locator('[data-section-id]')).toHaveCount(1)
  await f.page.evaluate(() => {
    window.__cateE2E!.selectRelationWindows([])
    window.__cateE2E!.setZoom(1)
    window.__cateE2E!.resetViewport()
  })
  await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.cameraAnimating())).toBe(false)

  const nodes = () => f.page.evaluate(() => window.__cateE2E!.nodes())
  const before = await nodes()
  await chooseNativeMenu(f, 'Related')
  await openCanvasMenu()
  await f.page.getByRole('dialog', { name: 'Related — Arrange Entire Canvas?' })
    .getByRole('button', { name: 'Arrange', exact: true }).click()
  await expect.poll(async () => (await nodes()).find(n => n.id === related.nodeId)?.origin).not.toEqual(before.find(n => n.id === related.nodeId)?.origin)
  const arranged = await nodes()
  const position = (id: string) => arranged.find(n => n.id === id)!.origin
  const distance = (a: string, b: string) => Math.hypot(position(a).x - position(b).x, position(a).y - position(b).y)
  expect(distance(agent.nodeId, related.nodeId)).toBeLessThan(distance(agent.nodeId, unrelated.nodeId))
  await f.page.keyboard.press(process.platform === 'darwin' ? 'Meta+z' : 'Control+z')
  await expect.poll(async () => (await nodes()).map(n => ({ id: n.id, origin: n.origin })).sort((a, b) => a.id.localeCompare(b.id)))
    .toEqual(before.map(n => ({ id: n.id, origin: n.origin })).sort((a, b) => a.id.localeCompare(b.id)))
})

test('T-E-19.1.02 organizing preserves the positions within a manually dragged group', { annotation: { type: 'requirement', description: 'REQ-001: When Organize Related Windows runs from the palette, the layout shall preserve manually grouped positions.' } }, async () => {
  f = await launchSwitcherFixture()
  const first = await f.editor({ x: 80, y: 100 })
  const second = await f.editor({ x: 800, y: 100 })
  const unrelated = await f.editor({ x: 2000, y: -650 })
  await f.page.evaluate(() => { window.__cateE2E!.setZoom(1); window.__cateE2E!.resetViewport() })
  await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.cameraAnimating())).toBe(false)
  await f.page.evaluate(ids => window.__cateE2E!.selectRelationWindows(ids), [first.nodeId, second.nodeId])
  const relative = () => f.page.evaluate(([a, b]) => {
    const nodes = window.__cateE2E!.nodes()
    const firstNode = nodes.find(n => n.id === a)!
    const secondNode = nodes.find(n => n.id === b)!
    return { x: secondNode.origin.x - firstNode.origin.x, y: secondNode.origin.y - firstNode.origin.y }
  }, [first.nodeId, second.nodeId])
  const before = await relative()

  await test.step('Drag both selected windows together', async () => {
    const origin = await getNodeOrigin(f.page, first.nodeId)
    const grab = await tabGrabPoint(f.page, first.nodeId)
    await f.page.mouse.move(grab.x, grab.y)
    await f.page.mouse.down()
    await f.page.mouse.move(grab.x + 100, grab.y + 80, { steps: 8 })
    await f.page.mouse.up()
    await expect.poll(() => getNodeOrigin(f.page, first.nodeId)).not.toEqual(origin)
    await expect.poll(relative).toEqual(before)
  })

  await test.step('Organize the canvas and check the group moved as a unit', async () => {
    await f.page.evaluate(() => window.__cateE2E!.selectRelationWindows([]))
    const firstOrigin = await getNodeOrigin(f.page, first.nodeId)
    const unrelatedOrigin = await getNodeOrigin(f.page, unrelated.nodeId)
    await f.page.keyboard.press('ControlOrMeta+k')
    await f.page.getByTestId('palette-input').fill('Organize Related Windows')
    await f.page.getByTestId('palette-command').filter({ hasText: /^Organize Related Windows/ }).click()
    await expect.poll(() => getNodeOrigin(f.page, unrelated.nodeId)).not.toEqual(unrelatedOrigin)
    expect(await getNodeOrigin(f.page, first.nodeId)).not.toEqual(firstOrigin)
    expect(await relative()).toEqual(before)
  })
})
