// Board and map loading — a restored board or map window loads once its workspace is registered, and a failed first load shows the error with a Retry that loads it — Phase 5B (REQ-060)
// Test Plan: map-panel §4.3.11
// Added after the phase from the fix d6da7c0c; its scope: docs/superpowers/plans/2026-10-09-panel-loading.md.
// One app per test (the map or board fixture), closed in afterEach. The main process's
// `workspace:create` and `<kind>:state` handlers are wrapped in that test's own Electron
// process to delay registration and fail the first loads.

import { test, expect } from '@playwright/test'
import { launchMapFixture } from './fixtures/map-app'
import { launchBoardFixture } from './fixtures/board'

type ResourceFixture = Awaited<ReturnType<typeof launchMapFixture>> | Awaited<ReturnType<typeof launchBoardFixture>>

const windows = [
  { kind: 'map', region: 'Map', launch: (): Promise<ResourceFixture> => launchMapFixture() },
  { kind: 'board', region: 'Board', launch: (): Promise<ResourceFixture> => launchBoardFixture() },
] as const

let fixture: ResourceFixture | undefined

test.afterEach(async () => { await fixture?.close(); fixture = undefined })

for (const { kind, region, launch } of windows) {
  test(`T-E-5B.3.11 a restored ${kind} window loads once its workspace is registered, shows a failed load with Retry, loads on Retry, and does not stick on Loading after a reload`, {
    annotation: [
      { type: 'requirement', description: 'REQ-060: When the panel window is restored, the app shall wait for workspace registration before requesting its content.' },
      { type: 'requirement', description: 'REQ-060: If the restored panel fails to load, then the app shall display the error with a Retry action.' },
      { type: 'requirement', description: 'REQ-060: When Retry succeeds, the restored panel shall display its content.' },
      { type: 'requirement', description: 'REQ-060: When the recovered panel reloads, the app shall restore its content without getting stuck on Loading.' },
    ],
  }, async () => {
    const f = fixture = await launch()
    const resource = await f.create('Loading regression')
    await f.add(resource.id, 'Restored content')
    await f.showPanel()
    const panel = f.page.getByTestId(`${kind}-panel`)
    // The persisted layout must contain this panel before renderer restart.
    await expect(panel).toContainText('Restored content')
    await f.page.evaluate(() => window.__cateE2E!.saveAndReloadWorkspace())
    await expect(panel).toContainText('Restored content')
    // Inject one initial-fetch failure into this isolated Electron process.
    await f.app.evaluate(({ ipcMain }, surface) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
      const original = handlers.get(`${surface}:state`)!
      const create = handlers.get('workspace:create')!
      let releaseRegistration!: () => void
      const holdRegistration = new Promise<void>(resolve => { releaseRegistration = resolve })
      const state = { started: false, completed: false, earlyRequests: 0, allowLoads: false, releaseRegistration }
      const g = globalThis as typeof globalThis & { __pilotRegistration?: typeof state }
      g.__pilotRegistration = state
      ipcMain.removeHandler('workspace:create')
      ipcMain.handle('workspace:create', async (...args) => {
        state.started = true
        await holdRegistration
        const result = await create(...args)
        state.completed = true
        return result
      })
      ipcMain.removeHandler(`${surface}:state`)
      ipcMain.handle(`${surface}:state`, (...args) => {
        if (!state.completed) {
          state.earlyRequests++
          throw new Error('State requested before registration finished')
        }
        if (!state.allowLoads) throw new Error('Injected initial load failure')
        return original(...args)
      })
    }, kind)
    type PilotRegistration = { started: boolean; earlyRequests: number; releaseRegistration: () => void; allowLoads: boolean }
    await f.page.reload()
    await expect.poll(() => f.app.evaluate(() =>
      (globalThis as { __pilotRegistration?: PilotRegistration }).__pilotRegistration?.started)).toBe(true)
    const loading = panel.getByTestId('resource-loading')
    // A held workspace may prevent the panel itself from mounting. Check request
    // ordering independently of which loading surface is visible at that point.
    expect(await f.app.evaluate(() =>
      (globalThis as { __pilotRegistration?: PilotRegistration }).__pilotRegistration!.earlyRequests)).toBe(0)
    await f.app.evaluate(() => (globalThis as { __pilotRegistration?: PilotRegistration }).__pilotRegistration!.releaseRegistration())
    const alert = panel.getByTestId('resource-load-error')
    await expect(alert).toHaveRole('alert')
    await expect(alert).toContainText('Injected initial load failure')
    await f.showPanel()
    await f.app.evaluate(() => { (globalThis as { __pilotRegistration?: PilotRegistration }).__pilotRegistration!.allowLoads = true })
    const retry = panel.getByTestId('resource-retry')
    await expect(retry).toHaveAccessibleName('Retry')
    await retry.click()
    await expect(panel).toContainText('Restored content')
    await expect(alert).toHaveCount(0)
    await f.page.reload()
    await expect(panel).toContainText('Restored content')
    await expect(loading).toHaveCount(0)
  })
}
