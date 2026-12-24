// Navigation Consolidation — workspace names and the chooser — Phase: none (smaller feature), Navigation Consolidation phase 3 (REQ-013)
// Test Plan: navigation-consolidation §4.1.5
import { expect } from '@playwright/test'
import { test } from './fixtures/workspace-navigation-app'

test('T-E-050 the collapsed workspace name opens its configuration from the context menu', {
  annotation: { type: 'requirement', description: 'REQ-013: When the user right-clicks the collapsed workspace name, the menu shall offer Workspace configuration first.' },
}, async ({ navigationApp: { page } }) => {
  const name = page.getByTestId('workspace-header-toggle')
  await expect(name).toHaveAttribute('aria-expanded', 'false')
  await name.click({ button: 'right' })
  const configuration = page.getByTestId('workspace-action-configuration')
  await expect(configuration).toBeFocused()
  await configuration.click()
  await expect(page.getByTestId('settings-dialog')).toHaveAttribute('data-settings-screen', 'workspace')
})

test('T-E-051 keyboard rename on another workspace row can be canceled', {
  annotation: { type: 'requirement', description: 'REQ-013: When the user cancels inline rename, the sidebar shall keep the name and return focus to its row.' },
}, async ({ navigationApp: { page } }) => {
  const { current, other } = await page.evaluate(async () => {
    const harness = window.__cateE2E!
    const id = harness.selectedWorkspaceId()
    const other = harness.addWorkspace('Design Studio')
    await harness.selectWorkspace(id)
    return { current: id, other }
  })
  const row = page.getByTestId(`workspace-row-${other}`)
  await row.press('Shift+F10')
  await page.getByTestId('workspace-action-rename').click()
  const field = page.getByTestId('workspace-rename')
  await field.fill('Canceled title')
  await field.press('Escape')
  await expect(row).toBeFocused()
  expect(await page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())).toBe(current)
})

test('T-E-052 the header plus opens the existing workspace chooser', {
  annotation: { type: 'requirement', description: 'REQ-013: The workspace header shall offer one chooser button for opening and creating workspaces.' },
}, async ({ navigationApp: { page } }) => {
  await page.getByTestId('workspace-open').click()
  const create = page.getByTestId('workspace-chooser-new')
  await create.click()
  await expect(page.getByTestId('workspace-chooser-new-step')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(create).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(create).toHaveCount(0)
  expect(await page.evaluate(() => window.__cateE2E!.workspaceList().length)).toBe(1)
  await expect(page.getByRole('button', { name: 'Switch workspace', exact: true })).toHaveCount(0)
})
