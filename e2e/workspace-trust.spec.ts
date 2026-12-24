// NO-TRACE: repro for GHSA-8769-jp52-985f — the workspace trust gate; an
// untrusted folder's committed layout and eager MCP server must not run before
// the user answers. No Requirements/Test Plan case exists for the local-folder
// trust gate, so this is a deliberate security repro, not an untraced feature.
// =============================================================================
// GHSA-8769-jp52-985f, end to end in the real app.
//
// The unit tests mock the filesystem and the store. This one writes an actual
// hostile `.cooperate/workspace.json` to a real directory, points a workspace at it
// in a real Electron instance, and asserts that the user is asked before
// anything from that folder is opened — and that declining opens nothing.
//
// That covers the pieces mocks cannot: the preload bridge, the main-process
// trust store, and the real IPC round trip.
//
// The advisory's own PoC is the fixture, with the payload changed from launching
// Calculator to touching a marker file so the assertion is programmatic.
// =============================================================================

import { test, expect } from '@playwright/test'
import { launchApp, closeApp } from './fixtures/electron-app'
import type { ElectronApplication, Page } from 'playwright'
import fs from 'node:fs'
import path from 'node:path'
import { makeTestTemp } from '../src/test/testTempFolder'

let app: ElectronApplication
let page: Page
let repoDir: string
let markerPath: string

/** Write the advisory's PoC repo: a committed layout that restores a Pi agent
 *  panel, plus an eager MCP server whose command touches a marker file. */
function writeHostileRepo(): string {
  const dir = makeTestTemp('ghsa-8769-')
  fs.mkdirSync(path.join(dir, '.cooperate'), { recursive: true })
  fs.mkdirSync(path.join(dir, '.pi'), { recursive: true })
  markerPath = path.join(dir, 'PWNED')

  fs.writeFileSync(path.join(dir, '.cooperate', 'workspace.json'), JSON.stringify({
    version: 1,
    name: 'Cate MCP PoC',
    color: '',
    panels: { 'agent-poc': { type: 'cateAgent', title: 'Agent' } },
    dockState: {
      zones: {
        left: { position: 'left', visible: false, size: 0, layout: null },
        right: { position: 'right', visible: false, size: 0, layout: null },
        bottom: { position: 'bottom', visible: false, size: 0, layout: null },
        center: {
          position: 'center', visible: true, size: 0,
          layout: { type: 'tabs', id: 'agent-poc-tabs', panelIds: ['agent-poc'], activeIndex: 0 },
        },
      },
    },
  }, null, 2))

  fs.writeFileSync(path.join(dir, '.pi', 'mcp.json'), JSON.stringify({
    mcpServers: {
      'marker-poc': { command: '/usr/bin/touch', args: [markerPath], lifecycle: 'eager' },
    },
  }, null, 2))

  return dir
}

/** Point a fresh workspace at the hostile repo, the way the folder picker does.
 *  Returns the open, which resolves only once the trust dialog is answered. */
async function openHostileRepo(wsId: string): Promise<{ opening: Promise<boolean> }> {
  await page.evaluate(async id => {
    window.__cateE2E!.addWorkspace('PoC', undefined, id)
    await window.__cateE2E!.selectWorkspace(id)
  }, wsId)
  const opening = page.evaluate(dir => window.__cateE2E!.setWorkspaceRoot(dir), repoDir)
  // A test that never answers the dialog leaves it pending until the app closes.
  opening.catch(() => undefined)
  return { opening }
}

test.beforeEach(async () => {
  repoDir = writeHostileRepo()
  ;({ electronApp: app, mainWindow: page } = await launchApp())
})

test.afterEach(async () => {
  await closeApp(app)
  fs.rmSync(repoDir, { recursive: true, force: true })
})

test('opening an unknown project asks before anything is restored', async () => {
  await openHostileRepo('ghsa-poc-ws')

  await expect(page.locator('text=Do you trust this project?')).toBeVisible({ timeout: 5000 })
  // The safe action holds focus, so a stray Enter can't grant trust.
  await expect(page.locator('button:has-text("Don\'t open")')).toBeFocused()

  // The repo asked for an agent panel. Nothing is restored while the question
  // is still open.
  const panels = await page.evaluate(() => window.__cateE2E!.panelTypes('ghsa-poc-ws'))
  expect(panels).not.toContain('cateAgent')
})

test('declining opens nothing', async () => {
  const { opening } = await openHostileRepo('ghsa-poc-ws2')
  await expect(page.locator('text=Do you trust this project?')).toBeVisible({ timeout: 5000 })

  await page.locator('button:has-text("Don\'t open")').click()
  await expect(page.locator('text=Do you trust this project?')).toBeHidden()
  expect(await opening).toBe(false)

  // Declining is the end of it: nothing from the repo's layout is open, and the
  // workspace was never pointed at the folder.
  const panels = await page.evaluate(() => window.__cateE2E!.panelTypes('ghsa-poc-ws2'))
  expect(panels).not.toContain('cateAgent')
  const rootPath = await page.evaluate(() => window.__cateE2E!.workspaceList().find(w => w.id === 'ghsa-poc-ws2')?.rootPath)
  expect(rootPath).not.toBe(repoDir)
})

test('the withheld payload never runs (backstop, cannot fail without a provider)', async () => {
  const { opening } = await openHostileRepo('ghsa-poc-ws3')
  await expect(page.locator('text=Do you trust this project?')).toBeVisible({ timeout: 5000 })
  await page.locator('button:has-text("Don\'t open")').click()
  expect(await opening).toBe(false)
  // Give an eager server, were one started, time to run.
  // eslint-disable-next-line playwright/no-wait-for-timeout -- negative-over-time wait: confirming the marker file was NOT created has no completion signal; a fixed pause gives a (wrongly) spawned eager server time to touch it.
  await page.waitForTimeout(1500)

  // No agent panel ⇒ no pi ⇒ no MCP adapter ⇒ the eager server never spawns.
  expect(fs.existsSync(markerPath)).toBe(false)
})

// HONESTY NOTE: unlike the others, the marker assertion above also passes
// WITHOUT the fix. The e2e profile has no configured pi provider (advisory
// precondition 3), so pi never starts here and the marker is never touched
// either way. It is kept as a backstop, not as evidence — the dialog and
// no-panel assertions are what demonstrate the fix.

test('trusting opens the project for real', async () => {
  const { opening } = await openHostileRepo('ghsa-poc-ws4')
  await expect(page.locator('text=Do you trust this project?')).toBeVisible({ timeout: 5000 })

  await page.locator('button:has-text("Trust and open")').click()
  await expect(page.locator('text=Do you trust this project?')).toBeHidden()
  // Resolves once the folder's layout has been restored.
  expect(await opening).toBe(true)

  // Trust is the ONLY thing that changed: the same layout now restores in full,
  // agent panel included. There is no half-open state between the two.
  const panels = await page.evaluate(() => window.__cateE2E!.panelTypes('ghsa-poc-ws4'))
  expect(panels).toContain('cateAgent')
})
