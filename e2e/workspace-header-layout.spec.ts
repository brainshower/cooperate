// Navigation Consolidation — workspace actions and name fit the sidebar at different widths — Phase: none (smaller feature), Navigation Consolidation phase 3 (REQ-013)
// Test Plan: navigation-consolidation §4.1.5
import { expect } from '@playwright/test'
import { test } from './fixtures/workspace-navigation-app'

test('T-E-049 workspace actions fit at supported sidebar widths and preserve pause and rename', {
  annotation: { type: 'requirement', description: 'REQ-013: The workspace menu shall let users pause, resume and rename from the sidebar name.' },
}, async ({ navigationApp: { app, page } }) => {
  const win = await app.browserWindow(page)
  await win.evaluate(window => window.setBounds({ width: 1200, height: 720 }))
  const name = page.getByTestId('workspace-header-toggle')
  const menu = page.getByTestId('workspace-actions')
  const action = (id: string) => page.getByTestId(`workspace-action-${id}`)
  const resize = async (width: number) => {
    const grip = (await page.getByTestId('navigation-width-grip').boundingBox())!
    const sidebar = (await page.getByTestId('navigation-sidebar').boundingBox())!
    const x = grip.x + grip.width / 2
    const y = grip.y + 120
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + width - sidebar.width, y, { steps: 5 })
    await page.mouse.up()
  }

  await test.step('Pause and resume from the name while the sidebar is narrow', async () => {
    await resize(280)
    await name.click({ button: 'right' })
    await action('pause').click()
    await expect(name.getByLabel('Workspace paused')).toBeVisible()
    await resize(220)
    await name.click({ button: 'right' })
    await expect(menu).toBeInViewport({ ratio: 1 })
    await action('resume').click()
    await expect(name.getByLabel('Workspace paused')).toHaveCount(0)
  })

  await test.step('Rename in place and open the menu at both sidebar widths', async () => {
    await name.click({ button: 'right' })
    await action('rename').click()
    const field = page.getByTestId('workspace-rename')
    await expect(field).toBeFocused()
    const title = 'Renamed responsive workspace with a much longer name than fits'
    await field.fill(title)
    await field.press('Enter')
    await expect(name).toContainText(title)
    await expect(name).toBeFocused()
    expect(await name.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
    await name.click({ button: 'right' })
    await expect(menu).toBeInViewport({ ratio: 1 })
    await page.keyboard.press('Escape')
    await resize(600)
    await name.click({ button: 'right' })
    await expect(menu).toBeInViewport({ ratio: 1 })
  })
})
