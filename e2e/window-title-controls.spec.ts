// Window Top Declutter — terminal Find, title ownership and board control overflow (REQ-009, REQ-010, REQ-011)
// Phase: none (Window Top Declutter, CP3)
// Test Plan: window-top-declutter §4.3
// The board fixture opens a workspace and registers a real CLI actor. The native
// overflow action is chosen at Electron's menu popup boundary.
import { test, expect, chooseNativeMenu } from './fixtures/board-test'
import { cate, readyTerminal, runInCateTerminal } from './fixtures/workspace-cli-terminal'
import { bringNodeIntoView, seedTerminal } from './fixtures/electron-app'
import { panelIdOfNode } from './fixtures/context-app'

test('T-E-010 terminal Find lives in the title strip and opens the search row', async ({ boardFixture: f }) => {
  const nodeId = await readyTerminal(f.page, seedTerminal, { x: 360, y: 150 })
  await bringNodeIntoView(f.page, nodeId, { x: 320, y: 180 })
  const node = f.page.locator(`[data-node-id="${nodeId}"]`)
  const strip = node.locator('.dock-tab-bar')
  await expect(node.locator('[data-panel-header]')).toHaveCount(0)
  await strip.getByRole('button', { name: 'Search', exact: true }).click()
  await expect(node.getByPlaceholder('Search terminal...')).toBeVisible()
})

test('T-E-011 a claimed terminal title places the owner before the name and opens the owner card', async ({ boardFixture: f }) => {
  const panelId = await panelIdOfNode(f.page, f.terminal)
  await expect(async () => {
    const claimed = await runInCateTerminal(f.page, f.terminal, cate('panel', 'claim', panelId))
    expect(claimed.code, claimed.output).toBe(0)
  }).toPass({ timeout: 10_000 })
  await bringNodeIntoView(f.page, f.terminal, { x: 320, y: 180 })
  const title = f.page.locator(`[data-window-title="${panelId}"]`)
  const owner = title.getByRole('button', { name: `Owner: ${f.actor.displayName}` })
  await expect(owner).toBeVisible()
  await expect(owner.locator('[data-owner-mark]')).toHaveCSS('width', '10px')
  expect(await owner.evaluate(button => button.closest('[data-window-title]')?.firstElementChild?.contains(button))).toBe(true)
  await owner.click()
  await expect(f.page.getByRole('dialog', { name: 'Owner card' })).toContainText(f.actor.displayName)
})

test('T-E-012 a narrow board protects its title and puts its tools in More controls', async ({ boardFixture: f }) => {
  await f.create('Research planning and prioritization')
  const { nodeId, panelId } = await f.showPanel()
  const node = f.page.locator(`[data-node-id="${nodeId}"]`)
  const strip = node.locator('.dock-tab-bar')
  const title = node.locator(`[data-window-title="${panelId}"]`)
  const tools = strip.locator('[data-title-controls]')
  const resize = (width: number) => f.page.evaluate(({ id, width }) => window.__cateE2E!.resizeNode(id, { width, height: 500 }), { id: nodeId, width })
  await resize(760)
  await expect(tools).toHaveAttribute('data-folded', 'false')
  await expect(tools.getByRole('button', { name: 'Columns' })).toBeVisible()
  await resize(330)
  const more = strip.getByRole('button', { name: 'More controls' })
  await expect(tools).toHaveAttribute('data-folded', 'true')
  await expect(tools).toHaveCSS('opacity', '0')
  await expect(more).toBeVisible()
  await expect(strip.locator('[data-title-divider]')).toHaveCount(0)
  expect(await title.evaluate(element => (element as HTMLElement).offsetWidth)).toBeGreaterThanOrEqual(120)
  await chooseNativeMenu(f, 'Swimlanes')
  await more.click()
  await resize(760)
  await expect(tools).toHaveAttribute('data-folded', 'false')
  await expect(tools.getByRole('button', { name: 'Swimlanes' })).toHaveAttribute('aria-pressed', 'true')
})
