// Phase 18 — Extension transfer in Settings (REQ-001–REQ-019).
// Test Plan: extension-import-export §3
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { type Page } from '@playwright/test'
import { test, expect } from './fixtures/server-pair'
import { connectLoopback } from './fixtures/remote-connection'
import { installServerFixture } from './fixtures/server-extensions'
import { cateJson, installFixture, installFromTerminal, launchExtensionFixture, newPanel, panelLoaded, writeFixtureExtension, type ExtensionFixture } from './fixtures/extensions'
import { NOTES_MANIFEST } from '../src/shared/__fixtures__/declarations'

const TWO_PROFILES_TIMEOUT = 180_000
const settings = (page: Page) => page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'extensions' }))
async function pick(f: ExtensionFixture, file: string | null) {
  await f.app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = async () => ({ canceled: !chosen, filePaths: chosen ? [chosen] : [] })
    dialog.showSaveDialog = async () => ({ canceled: !chosen, filePath: chosen ?? '' })
  }, file)
}
function sample(f: ExtensionFixture, extra: Record<string, string> = {}) {
  const file = path.join(f.home, 'Notes.cooperate-extension')
  const files = Object.entries({
    'manifest.json': JSON.stringify({ ...NOTES_MANIFEST, name: 'New Notes', version: 2 }),
    'index.html': '<title>New Notes</title>', 'sample/item.yaml': 'name: Sample\nkind: board\n', ...extra,
  }).map(([name, value]) => [name, Buffer.from(value).toString('base64')])
  writeFileSync(file, gzipSync(JSON.stringify({ format: 'cooperate-extension', version: 1, files })))
  return file
}

test.describe('local transfer', () => {
  let f: ExtensionFixture

  test.beforeEach(async () => { f = await launchExtensionFixture() })

  test.afterEach(async () => { await f?.close() })

  test('T-E-18.90.01 a second instance runs an imported dashboard after archive deletion and restart', {
    annotation: { type: 'requirement', description: 'REQ-016: The imported extension shall work after archive deletion and restart.' },
  }, async () => {
    test.setTimeout(TWO_PROFILES_TIMEOUT)
    const file = path.join(f.home, 'Área de trabalho.cooperate-extension')
    const sender = await launchExtensionFixture()
    try {
      await installFixture(sender, 'notes-fixture')
      const dashboard = writeFixtureExtension(sender.home, 'dashboard-fixture')
      const records = path.join(dashboard, 'sample', 'records')
      mkdirSync(records, { recursive: true })
      writeFileSync(path.join(records, '.keep'), '')
      await installFromTerminal(sender, dashboard)
      await pick(sender, file)
      await settings(sender.page)
      await sender.page.getByTestId('extension-card').filter({ hasText: /^Dashboard Fixture/ }).getByTestId('extension-export').click()
      await expect(sender.page.getByTestId('extension-transfer-status')).toContainText('Exported')
      expect(readFileSync(file).subarray(0, 2)).toStrictEqual(Buffer.from([31, 139]))
    } finally { await sender.close() }
    await pick(f, file)
    await settings(f.page)
    await f.page.getByTestId('extension-import').click()
    await f.page.getByTestId('confirm-action').click()
    await expect(f.page.getByTestId('extension-card').filter({ hasText: /^Dashboard Fixture/ }).getByTestId('extension-export')).toBeVisible()
    rmSync(file)
    await f.relaunch()
    await cateJson(f, f.terminal, 'extension', 'open', 'dashboard-fixture')
    expect(await panelLoaded(f.app, f.page, await newPanel(f.page, []))).toBeTruthy()
  })

  test('T-E-18.90.02 native cancellation and Escape leave the list unchanged and allow keyboard retry', {
    annotation: { type: 'requirement', description: 'REQ-005: When a user cancels a picker or confirmation, the app shall leave installed extensions unchanged.' },
  }, async () => {
    await installFixture(f, 'dashboard-fixture')
    const open = f.page.getByTestId('extension-import')

    await test.step('Cancel both native pickers and the review', async () => {
      await pick(f, null)
      await settings(f.page)
      await f.page.getByTestId('extension-card').filter({ hasText: /^Dashboard Fixture/ }).getByTestId('extension-export').click()
      await open.click()
      await expect(open).toBeEnabled()
      await expect(f.page.getByTestId('confirm-dialog')).toHaveCount(0)
      await pick(f, sample(f))
      await open.press('Enter')
      await expect(f.page.getByTestId('confirm-cancel')).toBeFocused()
      await f.page.keyboard.press('Escape')
      await expect(open).toBeEnabled()
      await expect(open).toBeFocused()
      await expect(f.page.getByTestId('extension-card').filter({ hasText: /^New Notes/ }).getByTestId('extension-export')).toHaveCount(0)
    })

    await test.step('Retry using the keyboard', async () => {
      await open.press('Enter')
      await f.page.getByTestId('confirm-action').press('Enter')
      await expect(f.page.getByTestId('extension-card').filter({ hasText: /^New Notes/ }).getByTestId('extension-export')).toBeVisible()
    })
  })

  test('T-E-18.90.03 replacing an extension requires a separate decision', {
    annotation: { type: 'requirement', description: 'REQ-017: The replacement shall require explicit confirmation.' },
  }, async () => {
    await installFixture(f, 'notes-fixture')
    await pick(f, sample(f))
    await settings(f.page)
    const open = f.page.getByTestId('extension-import')
    await open.click()
    await expect(f.page.getByTestId('confirm-action')).toHaveText('Replace')
    await f.page.getByTestId('confirm-cancel').click()
    await expect(f.page.getByTestId('extension-card')).toContainText('Version 1')
    await open.click()
    await f.page.getByTestId('confirm-action').click()
    await expect(f.page.getByTestId('extension-card')).toContainText('New Notes')
    await expect(f.page.getByTestId('extension-card')).toContainText('Version 2')
  })

  test('T-E-18.90.04 an unreadable archive offers a retry', {
    annotation: { type: 'requirement', description: 'REQ-019: The failed inspection shall leave Settings usable for another import.' },
  }, async () => {
    const file = sample(f)
    writeFileSync(file, 'not an archive')
    await pick(f, file)
    await settings(f.page)
    await f.page.getByTestId('extension-import').click()
    await expect(f.page.getByTestId('extension-transfer-error')).toBeVisible()
    sample(f)
    await f.page.getByTestId('extension-import').click()
    await f.page.getByTestId('confirm-action').click()
    await expect(f.page.getByTestId('extension-card').filter({ hasText: /^New Notes/ }).getByTestId('extension-export')).toBeVisible()
  })

  test('AUX-18.90.04 a refused archive names the file that stops it', {
    annotation: { type: 'requirement', description: 'REQ-012: If an archive holds a file that cannot be transferred, then the app shall name that file.' },
  }, async () => {
    await pick(f, sample(f, { 'assets/.env': 'KEY=1' }))
    await settings(f.page)
    await f.page.getByTestId('extension-import').click()
    await expect(f.page.getByTestId('extension-transfer-error')).toContainText('“assets/.env”')
    await expect(f.page.getByTestId('extension-card')).toHaveCount(0)
  })
})

test('T-E-18.90.05 a joined extension list stays read-only', {
  annotation: { type: 'requirement', description: 'REQ-003: The server list shall offer no transfer controls.' },
}, async ({ serverPair: { server, joining } }) => {
  await installServerFixture(server, 'a', path.join(server.root, 'own-folder'))
  const folder = path.join(server.root, 'workspace')
  mkdirSync(folder, { recursive: true })
  await connectLoopback(joining.page, folder)
  await settings(joining.page)
  await expect(joining.page.getByTestId('served-extension')).toBeVisible()
  await expect(joining.page.getByTestId('extension-import')).toHaveCount(0)
  await expect(joining.page.getByTestId('extension-export')).toHaveCount(0)
})
