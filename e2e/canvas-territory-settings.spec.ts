// UI Performance — the worktree terrace without WebGL2, and its Settings reason line — Phase 10 Stage A.2 (REQ-033)
// Test Plan: ui-performance §4.7.5
// T-E-031: with WebGL2 unavailable (the forceWebGL2Available test hook) a workspace with 2+ worktrees shows
// no terrace, and Settings shows why (AC 2, AC 5). Turning the setting on then renders the terrace on the CPU
// (AC 3). Last, with WebGL2 back and the choice reset to default, the GL terrace shows. One app, closed in
// afterEach so a failure keeps its evidence. Settings is opened through the harness; the switch is clicked.
import { test, expect } from '@playwright/test'
import type { ElectronApplication } from 'playwright'
import { launchApp, closeApp } from './fixtures/electron-app'
import { seedWorktreeWorld } from './fixtures/perfSeed'

let app: ElectronApplication | undefined
async function launch() {
  // Xvfb may have no GPU. Chromium's bundled software driver still exercises the WebGL2 renderer.
  const chromiumArgs = process.platform === 'linux' ? ['--use-gl=angle', '--use-angle=swiftshader'] : []
  const launched = await launchApp({ chromiumArgs })
  app = launched.electronApp
  return launched.mainWindow
}

test.afterEach(async () => { if (app) await closeApp(app); app = undefined })

test('T-E-031 no WebGL2: no terrace with 2+ worktrees, Settings shows the auto-disabled reason; an explicit on renders on the CPU', async () => {
  const page = await launch()
  await page.evaluate(() => { const h = window.__cateE2E!; h.showCanvas(); h.clearCanvas(); h.setZoom(1); h.resetViewport(); h.forceWebGL2Available(false) })
  await seedWorktreeWorld(page, 4, 2, false)
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.worktreeDebug().distinctGroups)).toBeGreaterThanOrEqual(2)
  await expect(page.locator('[data-worktree-territory]'), 'terrace layer not mounted').toHaveCount(0)
  await page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'advanced' }))
  const reason = page.locator('[data-territory-auto-disabled]')
  await expect(reason).toBeVisible()
  await expect(reason).toContainText(/hardware acceleration/)
  // An explicit "on" without WebGL2 renders the terrace on the CPU.
  const row = page.locator('[data-srow]', { hasText: 'Worktree territories' })
  await expect(row.getByRole('switch')).toHaveAttribute('aria-checked', 'false')
  await row.getByRole('switch').click()
  await expect(reason).toHaveCount(0)
  await page.evaluate(() => window.__cateE2E!.closeSettings())
  // Settings can unmount the last worktree subscriber, disposing the
  // synthetic git snapshot. Restore the fixture's live list after remount;
  // real repositories are re-read from disk by the new subscription.
  await page.evaluate(() => window.__cateE2E!.seedWorktrees([
    { color: '#e5484d', label: 'wt-0' }, { color: '#30a46c', label: 'wt-1' },
  ]))
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.worktreeDebug().liveWorktrees)).toBe(2)
  await expect.poll(() => page.evaluate(() => (document.querySelector('[data-worktree-territory-cpu]') as HTMLElement | null)?.style.display ?? 'missing')).toBe('block')
  // WebGL2 back (next launch, in reality): the explicit choice stays; a reset to default with WebGL2 shows the GL terrace.
  await page.evaluate(async () => { window.__cateE2E!.forceWebGL2Available(null); await window.electronAPI.settingsSet('worktreeTerritoryChoice', 'default') })
  await expect.poll(() => page.evaluate(() => (document.querySelector('[data-worktree-territory]') as HTMLElement | null)?.style.display ?? 'missing')).toBe('block')
})
