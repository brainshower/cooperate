// Navigation Consolidation — workspace sidebar menu placement and list behavior — Phase: none (smaller feature), Navigation Consolidation phase 3 (REQ-013)
// Test Plan: navigation-consolidation §4.1.5
import { expect } from '@playwright/test'
import { test } from './fixtures/workspace-navigation-app'

test('T-E-047 the workspace actions fit the window and leave the canvas usable', {
  annotation: { type: 'requirement', description: 'REQ-013: The workspace action menu shall dismiss when the user pans on the canvas or hides the sidebar.' },
}, async ({ navigationApp: { app, page } }) => {
  const win = await app.browserWindow(page)
  await win.evaluate(window => window.setBounds({ width: 1200, height: 720 }))
  const name = page.getByTestId('workspace-header-toggle')
  const menu = page.getByTestId('workspace-actions')
  await name.click({ button: 'right' })
  await expect(menu).toBeVisible()
  await expect(page.getByTestId('workspace-action-configuration')).toBeFocused()
  const box = (await menu.boundingBox())!
  expect(box.y + box.height).toBeLessThanOrEqual(721)

  const sidebar = (await page.getByTestId('navigation-sidebar').boundingBox())!
  const beside = { x: sidebar.x + sidebar.width + 120, y: box.y + 120 }
  const before = await page.evaluate(() => window.__cateE2E!.perfState().viewportOffset)
  await page.mouse.move(beside.x, beside.y)
  await page.mouse.down({ button: 'right' })
  await page.mouse.move(beside.x + 45, beside.y + 30, { steps: 8 })
  await page.mouse.up({ button: 'right' })
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.perfState().viewportOffset)).not.toStrictEqual(before)
  await expect(menu).toHaveCount(0)

  await name.click({ button: 'right' })
  await expect(menu).toBeVisible()
  await page.evaluate(() => window.__cateE2E!.setSidebarHidden('left', true))
  await expect(menu).toHaveCount(0)
})

test('T-E-048 expanded workspace rows remain usable with nine workspaces in both themes', {
  annotation: { type: 'requirement', description: 'REQ-013: The expanded workspace list shall show the current workspace and allow selection of the other rows.' },
}, async ({ navigationApp: { app, page, profile, primary } }) => {
  const win = await app.browserWindow(page)
  await win.evaluate(window => window.setBounds({ width: 1280, height: 720 }))
  expect(await page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), primary)).toBe(true)
  const folders = Array.from({ length: 8 }, (_, index) => profile.folder(`Workspace ${index + 2}`))
  const { first, last, themes } = await page.evaluate(async roots => {
    const harness = window.__cateE2E!
    const first = harness.selectedWorkspaceId()
    const ids = roots.map((root, index) => harness.addWorkspace(`Workspace ${index + 2}`, root))
    await harness.selectWorkspace(first)
    const themes = ['dark', 'light'].map(type => harness.themeIds().find(theme => theme.type === type)!.id)
    return { first, last: ids.at(-1)!, themes }
  }, folders)
  const list = page.getByTestId('workspace-header-list')
  await expect(list.getByTestId(/^workspace-row-/)).toHaveCount(9)
  for (const theme of themes) {
    await test.step(`Select the last workspace in ${theme}`, async () => {
      await page.evaluate(id => window.__cateE2E!.setTheme(id), theme)
      await expect(page.getByTestId(`workspace-row-${first}`)).toHaveAttribute('aria-current', 'true')
      await expect.poll(() => list.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true)
      await page.getByTestId(`workspace-row-${last}`).click()
      await expect(page.getByTestId(`workspace-row-${last}`)).toHaveAttribute('aria-current', 'true')
      await page.getByTestId(`workspace-row-${first}`).click()
      await expect(page.getByTestId(`workspace-row-${first}`)).toHaveAttribute('aria-current', 'true')
    })
  }
  await expect(page.getByTestId(`workspace-row-${first}`)).toHaveAttribute('aria-current', 'true')
})
