import { test as base, expect, type TestInfo } from '@playwright/test'
import type { ElectronApplication, Page, CDPSession } from 'playwright'
import { mkdtempSync, mkdirSync, openSync, closeSync, writeSync, unlinkSync, rmSync } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { launchApp, closeApp } from './electron-app'
import { environment, startTelemetry, bounded } from './telemetry'
import { writeJson } from '../../scripts/profile/artifacts.mjs'
import { makeTestTemp, testTempFolder } from '../../src/test/testTempFolder'

export type ProfileContext = {
  app: ElectronApplication; page: Page; env: any; dir: string; workspace: string; launchId: string
  errors: { source: string; message: string }[]
  capture<T>(source: string, action: () => Promise<T>, timeoutMs?: number): Promise<T | null>
  save(kind: string, value: Record<string, unknown>): string
  info: TestInfo
}
export const profileTest = base.extend<{ profile: ProfileContext; profileSeed: { prepare(userData: string): void } | undefined; profileWorkspaceId: string | undefined }>({
  profileSeed: [undefined, { option: true }],
  profileWorkspaceId: [undefined, { option: true }],
  // eslint-disable-next-line no-empty-pattern -- Playwright requires destructuring
  profile: async ({ profileSeed, profileWorkspaceId }, run, info) => {
    const lock = path.join(testTempFolder(), 'performance-run.lock')
    const fd = openSync(lock, 'wx'); writeSync(fd, `${process.pid}\n`)
    let app: ElectronApplication | undefined
    let workspace = ''
    let userData = ''
    try {
      workspace = makeTestTemp('profile-workspace-')
      if (profileSeed) { userData = makeTestTemp('profile-userdata-'); profileSeed.prepare(userData) }
      const launched = await launchApp({ visible: true, ...(userData ? { userDataDir: userData } : {}) }); app = launched.electronApp
      const page = launched.mainWindow
      const display = await app.evaluate(({ screen }) => screen.getAllDisplays().find(d => d.size.width * d.scaleFactor >= 3840 && d.size.height * d.scaleFactor >= 2160)?.bounds ?? null)
      // Environment/setup failure is distinct from a collector failure.
      if (!display) { info.annotations.push({ type: 'profile-precondition', description: 'A 4K display is required for comparable profile-lane proofs' }); base.skip(true, 'No 4K display'); return }
      if (profileWorkspaceId) await page.evaluate(async id => { window.__cateE2E!.addWorkspace('Idle history', undefined, id); await window.__cateE2E!.selectWorkspace(id) }, profileWorkspaceId)
      const opening = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), workspace)
      await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 2000 }).catch(() => {})
      await opening
      await page.evaluate(() => { window.__cateE2E!.setActiveLeftSidebarView(null); window.__cateE2E!.resetViewport() })
      // Workspace restoration can reset native window state; size only after it settles.
      await page.waitForTimeout(500)
      const native = await app.browserWindow(page)
      await native.evaluate((w, bounds) => {
        w.setBounds(bounds)
        w.show()
        w.focus()
        if (process.platform === 'darwin') w.setSimpleFullScreen(true)
        else w.setFullScreen(true)
      }, display)
      await expect.poll(() => native.evaluate(w => process.platform === 'darwin' ? w.isSimpleFullScreen() : w.isFullScreen())).toBe(true)
      await native.dispose()
      await page.waitForTimeout(800)
      const env: any = await environment(app)
      if (!env.windows.some((w: any) => (w.fullScreen || w.simpleFullScreen) && w.visible)) throw new Error('Profile precondition: full-screen state did not persist')
      const timing = await page.evaluate(() => ({ dpr: devicePixelRatio, viewport: { width: innerWidth, height: innerHeight }, windowVisible: document.visibilityState === 'visible' }))
      env.phase10 = { arch: env.arch, cpu: env.cpu, os: env.os, electron: env.electronVersion, ...timing, refreshHz: env.displays.find((d: any) => d.id === env.windows[0]?.displayId)?.refreshHz ?? null, displays: env.displayCount, machineTag: env.machineTag }
      env.note = process.env.CATE_PROFILE_NOTE ?? null
      const launchId = `${Date.now()}-${randomUUID().slice(0, 8)}`
      const dir = path.join(process.env.CATE_PROFILE_OUT ?? path.join(testTempFolder(), 'profile'), env.machineTag, env.gitSha, launchId)
      mkdirSync(dir, { recursive: true })
      const errors: ProfileContext['errors'] = []
      const context: ProfileContext = {
        app, page, env, dir, workspace, launchId, errors, info,
        async capture(source, action, timeoutMs = 15_000) {
          try { return await bounded(action(), timeoutMs) } catch (error) { const message = String(error); errors.push({ source, message }); console.warn(`[profile] ${source}: ${message}`); return null }
        },
        save(kind, value) {
          const file = path.join(dir, `${kind}.json`)
          try { writeJson(file, { schemaVersion: 1, kind, env, launchId, spec: path.basename(info.file), testTitle: info.title, errors, ...value }) }
          catch (error) { errors.push({ source: 'artifact', message: String(error) }); console.warn(`[profile] artifact: ${error}`) }
          return file
        },
      }
      await run(context)
    } finally {
      try { if (app) await closeApp(app) }
      finally {
        try { if (userData) rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); if (workspace) rmSync(workspace, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) }
        finally { closeSync(fd); unlinkSync(lock) }
      }
    }
  },
})
export function positiveNumber(name: string, fallback: number, integer = false) {
  const value = Number(process.env[name] ?? fallback)
  if (!Number.isFinite(value) || value <= 0 || (integer && !Number.isInteger(value))) throw new Error(`${name} must be a positive ${integer ? 'integer' : 'number'}`)
  return value
}
export async function collectorFor(f: ProfileContext, manual = true) {
  return startTelemetry(f.app, { enabled: true, manual, out: f.dir, intervalMs: 5000, metadata: f.env, spec: f.info.file, testTitle: f.info.title, attach: file => f.info.attach('telemetry', { path: file, contentType: 'application/json' }) })
}
export async function collectGarbage(session: CDPSession, page: Page) {
  await session.send('HeapProfiler.collectGarbage'); await page.waitForTimeout(150)
  await session.send('HeapProfiler.collectGarbage'); await page.waitForTimeout(150)
}
export { snapshot } from './profileSnapshot'
