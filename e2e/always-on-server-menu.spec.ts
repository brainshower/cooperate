// Phase 23, sub-phase 2 — Always-on server (REQ-009 AC8)
// Test Plan: always-on-server §4.2.4
import { chooseQuitAndKeepRunning, expect, serverTrayState, test, windowCount } from './fixtures/server-pair'
import { chooser } from './fixtures/workspace-chooser'

test.use({ serverEnv: { CATE_E2E_SLEEP_SETTING: 'never' } })

test('T-E-23.2.58 keep-running explains setup and works as soon as connections are enabled', {
  annotation: [
    { type: 'requirement', description: 'REQ-009: When connections are off, the menu command shall offer to open the local connection switch without quitting.' },
    { type: 'requirement', description: 'REQ-009: When connections are enabled, the same command shall close the windows and keep the server running.' },
  ],
}, async ({ serverCopy: server }) => {
  const { page } = server
  await page.evaluate(() => window.electronAPI.settingsSet('acceptConnections', false))
  const settings = page.getByTestId('settings-dialog')
  const dialog = page.getByTestId('confirm-dialog')

  await test.step('Cancel the instructions and keep the window open', async () => {
    await chooseQuitAndKeepRunning(server)
    await expect(dialog.getByTestId('confirm-title')).toHaveText('Allow other computers to connect')
    await expect(dialog.getByTestId('confirm-body')).toContainText('Global Settings → General')
    await expect(dialog.getByTestId('confirm-body')).toContainText('Let other computers connect to this one through')
    await expect(dialog.getByTestId('confirm-action')).toHaveText('Open Global Settings')
    await expect(dialog.getByTestId('confirm-cancel')).toBeInViewport({ ratio: 1 })
    await expect(dialog.getByTestId('confirm-action')).toBeInViewport({ ratio: 1 })
    await dialog.getByTestId('confirm-cancel').click()
    await expect(dialog).toBeHidden()
    await expect(settings).toBeHidden()
    expect(await windowCount(server)).toBe(1)
  })

  await test.step('Open the local switch, revisit it and enable connections', async () => {
    await chooseQuitAndKeepRunning(server)
    await dialog.getByTestId('confirm-action').click()
    const toggle = settings.getByTestId('accept-connections')
    await expect(toggle).toBeInViewport()
    await expect(toggle).not.toBeChecked()
    // A targeted request must not toggle an already open Settings dialog closed.
    await chooseQuitAndKeepRunning(server)
    await dialog.getByTestId('confirm-action').click()
    await expect(toggle).toBeInViewport()
    await toggle.click()
    await expect.poll(() => page.evaluate(() => window.electronAPI.settingsGet('acceptConnections'))).toBe(true)
    await page.keyboard.press('Escape')
    await expect(settings).toBeHidden()
  })

  await test.step('Leave the server running with no windows', async () => {
    await chooseQuitAndKeepRunning(server)
    await expect.poll(() => windowCount(server)).toBe(0)
    await expect.poll(async () => (await serverTrayState(server)).visible).toBe(true)
  })
})

test('AUX-23.2.58 keep-running explains setup at the Workspace Chooser and with no window open', {
  annotation: [
    { type: 'requirement', description: 'REQ-009: When connections are off and the Workspace Chooser is showing, the menu command shall offer to open the local connection switch.' },
    { type: 'requirement', description: 'REQ-009: When connections are off and no window is open, the menu command shall open a window that explains how to allow connections.' },
  ],
}, async ({ serverCopy: server }) => {
  const closeWindow = () => server.app.evaluate(({ BrowserWindow }) => { for (const win of BrowserWindow.getAllWindows()) win.close() })
  await server.page.evaluate(() => window.electronAPI.settingsSet('acceptConnections', false))

  await test.step('Close the last window and use the command at the chooser it leaves', async () => {
    await closeWindow()
    await expect(chooser(server.page).card).toBeVisible()
    await chooseQuitAndKeepRunning(server)
    await expect(server.page.getByTestId('confirm-title')).toHaveText('Allow other computers to connect')
    await server.page.getByTestId('confirm-cancel').click()
    await expect(server.page.getByTestId('confirm-dialog')).toBeHidden()
  })

  await test.step('Close the chooser and use the command with no window', async () => {
    await closeWindow()
    await expect.poll(() => windowCount(server)).toBe(0)
    const opened = server.app.waitForEvent('window')
    await chooseQuitAndKeepRunning(server)
    const page = await opened
    await page.getByTestId('confirm-action').click()
    const toggle = page.getByTestId('settings-dialog').getByTestId('accept-connections')
    await expect(toggle).toBeInViewport()
    await toggle.click()
    await expect(toggle).toBeChecked()
    expect(await windowCount(server)).toBe(1)
  })
})

test.describe('Linux connection settings', () => {
  test.use({ serverEnv: { CATE_E2E_SERVE_PLATFORM: 'linux', CATE_E2E_REMOTE_LOGIN: 'refused' } })

  test('T-E-23.2.59 Linux separates the app switch from SSH and omits macOS Remote Login guidance', {
    annotation: { type: 'requirement', description: 'REQ-009: When the SSH server is stopped on Linux, the setup flow shall give Linux instructions without macOS Remote Login guidance.' },
  }, async ({ serverCopy: server }) => {
    const { page } = server
    await page.evaluate(() => window.electronAPI.settingsSet('acceptConnections', false))
    await chooseQuitAndKeepRunning(server)
    const dialog = page.getByTestId('confirm-dialog')
    await expect(dialog).toContainText('Global Settings → General')
    await expect(dialog).not.toContainText(/Remote Login|System Settings|SSH/i)
    await dialog.getByTestId('confirm-action').click()
    const settings = page.getByTestId('settings-dialog')
    const toggle = settings.getByTestId('accept-connections')
    await expect(toggle).not.toBeChecked()
    await toggle.click()
    await expect(settings).toContainText('Install and run openssh-server.')
    await expect(settings).not.toContainText('Remote Login')
  })
})
