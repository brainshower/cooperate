// Navigation Consolidation — workspace sidebar menu placement and list behavior — Phase: none (smaller feature), Navigation Consolidation phase 3 (REQ-013)
// Test Plan: navigation-consolidation §4.1.5
import { expect } from '@playwright/test'
import { test } from './fixtures/workspace-navigation-app'
import { openInNewWindow } from './fixtures/workspace-switch'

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

test('T-E-048 the name switches windows and the caret opens current workspace actions in both themes', {
  annotation: [
    { type: 'requirement', description: 'REQ-005: The sidebar shall show one workspace header, for the workspace of its window.' },
    { type: 'requirement', description: 'REQ-013: The caret shall open actions for the current workspace.' },
    { type: 'requirement', description: 'REQ-006: When the user chooses another workspace from the name dropdown, the app shall activate its existing window.' },
  ],
}, async ({ navigationApp: { app, page, profile, primary } }) => {
  const win = await app.browserWindow(page)
  await win.evaluate(window => window.setBounds({ width: 1280, height: 720 }))
  expect(await page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), primary)).toBe(true)
  const other = await openInNewWindow(app, page, profile.folder('Other workspace'))
  const header = page.getByTestId('workspace-header-toggle')
  await expect(other.getByTestId('workspace-header-toggle')).toContainText('Other workspace')
  const caret = page.getByTestId('workspace-actions-toggle')
  await expect(caret).toBeVisible()
  const themes = await page.evaluate(() =>
    ['dark', 'light'].map(type => window.__cateE2E!.themeIds().find(theme => theme.type === type)!.id))
  for (const theme of themes) {
    await test.step(`Open the workspace's actions in ${theme}`, async () => {
      await page.evaluate(id => window.__cateE2E!.setTheme(id), theme)
      await expect(header).toContainText('Primary workspace')
      await expect(page.getByTestId('navigation-sidebar')).not.toContainText('Other workspace')
      await caret.click()
      await expect(page.getByTestId('workspace-actions')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('workspace-actions')).toHaveCount(0)
    })
  }
  await expect(caret).toBeFocused()

  const activation = await other.evaluateHandle(() => {
    const current = window.__cateE2E!.selectedWorkspaceId()
    const received: string[] = []
    window.electronAPI.onWorkspaceSelect(id => received.push(id))
    return { current, received }
  })
  await header.click()
  const rows = page.getByTestId('workspace-switch-row')
  await expect(rows).toHaveCount(2)
  await header.click()
  await expect(rows).toHaveCount(0)
  await header.click()
  await expect(rows).toHaveCount(2)
  await rows.filter({ hasText: 'Other workspace' }).click()
  await expect.poll(() => activation.evaluate(({ current, received }) => received.includes(current))).toBe(true)
  await expect(rows).toHaveCount(0)
  await expect(header).toContainText('Primary workspace')
  await expect(other.getByTestId('workspace-header-toggle')).toContainText('Other workspace')
})
