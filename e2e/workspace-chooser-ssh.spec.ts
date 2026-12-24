// Workspace Chooser over SSH with a space in the profile path — a saved server workspace opens, and a saved server's list loads and opens — Phase 23.4 (REQ-011, REQ-022)
// Test Plan: remote-works-like-local §4.2.4
// fixtures/ssh-chooser.ts: a stand-in `ssh` on PATH has the real OpenSSH client parse every command
// line offline (the shared connection's check and start, and each channel), and the server copy
// serves the workspace over its local bridge.
import { expect } from '@playwright/test'
import { SSH_CHOOSER_HOST, test } from './fixtures/ssh-chooser'
import { chooser } from './fixtures/workspace-chooser'

// eslint-disable-next-line playwright/no-skipped-test -- OpenSSH socket sharing is disabled on Windows.
test.skip(process.platform === 'win32', 'Windows uses no shared SSH control socket')

test('T-E-23.4.37 a saved server workspace opens from the chooser with a space in the profile path', async ({ sshChooser: page, serverCopy }) => {
  const list = chooser(page)
  await list.row('reports').click()
  await list.openButton.click()

  // The joining copy can show a saved workspace before it has reached the server.
  await expect(serverCopy.page.locator('[data-control-strip]')).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('[data-canvas-panel-id]').first()).toBeVisible()
  await expect(list.card).toBeHidden()
  await expect(page.getByText('reports', { exact: true }).first()).toBeVisible()
})

test('T-E-23.4.38 a saved server\'s workspace list loads over SSH with a space in the profile path, and its workspace opens from it', async ({ sshServerChooser: { page, sshRuns }, serverCopy }) => {
  // Arrange: the server is a saved server only; nothing of it is in the history.
  const list = chooser(page)
  const heading = page.locator('[data-chooser-group]').filter({ hasText: SSH_CHOOSER_HOST })
  const serverRow = page.locator('[role="group"]').filter({ has: heading })
    .locator('[data-chooser-row][data-row-kind="server"]')
    .filter({ has: page.locator('[data-chooser-row-name]', { hasText: /^reports$/ }) })

  // Act + Assert: the chooser asks the server for its list, and the server's workspace is under its name.
  await expect(serverRow).toBeVisible({ timeout: 30_000 })
  // OpenSSH read the shared connection's check and start and the list's channel.
  expect(sshRuns()).toEqual(expect.arrayContaining(['-O check', 'start', 'channel']))
  // Asking for the list joins nothing: no screen is in control on the server yet.
  await expect(serverCopy.page.locator('[data-control-strip]')).toBeHidden()

  await test.step('open the workspace from the server\'s list', async () => {
    await serverRow.click()
    await list.openButton.click()
  })

  // The joining copy took control on the server and shows the workspace.
  await expect(serverCopy.page.locator('[data-control-strip]')).toBeVisible({ timeout: 15_000 })
  await expect(page.locator('[data-canvas-panel-id]').first()).toBeVisible()
  await expect(list.card).toBeHidden()
})
