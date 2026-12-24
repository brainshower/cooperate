// Global Settings sections and settings.json — Phase 17 (REQ-008, REQ-018)
// Test Plan: settings-reorg §4.2
// Every test launches its own hidden profile: the section sweep opens every section from a folder-less launch with a main-side IPC spy; the settings.json test isolates its profile directory.
import { test, expect } from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'
import { launchApp, closeApp } from './fixtures/electron-app'
// The list Settings builds its Global navigation from, so a section added later is opened here too.
import { GLOBAL_SECTION_IDS } from '../src/renderer/settings/settingsSections'
import { makeTestTemp } from '../src/test/testTempFolder'

test('T-E-006 every Global section opens with no workspace folder, '
  + 'without console errors or workspace-config calls', async () => {
  const { electronApp, mainWindow: page } = await launchApp({ env: { PI_OFFLINE: '1' } })
  try {
    // A workspace with no folder is chosen: no workspace folder is open. (A test copy
    // starts on a folder, Remote Works Like Local REQ-020; choosing another workspace
    // drops it as it dropped the untitled one.)
    await page.evaluate(async () => window.__cateE2E!.selectWorkspace(window.__cateE2E!.addWorkspace()))
    const workspaces = await page.evaluate(() => window.__cateE2E!.workspaceList())
    expect(workspaces.every(workspace => !workspace.rootPath)).toBe(true)
    // Spy on both workspace-config channels in main: wrap each registered handler so a call
    // is counted and still answered by the real handler.
    await electronApp.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as unknown as {
        _invokeHandlers: Map<string, (...args: unknown[]) => unknown>
      })._invokeHandlers
      const calls: string[] = []
      ;(globalThis as Record<string, unknown>).__workspaceConfigCalls = calls
      for (const channel of ['workspace-config:get', 'workspace-config:change']) {
        const original = handlers.get(channel)
        if (!original) throw new Error(`no handler registered for ${channel}`)
        handlers.set(channel, (...args: unknown[]) => { calls.push(channel); return original(...args) })
      }
    })
    const errors: string[] = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
    for (const section of GLOBAL_SECTION_IDS) {
      await page.evaluate(
        section => window.__cateE2E!.openSettings({ screen: 'global', section }),
        section,
      )
      await expect(page.locator('[data-section-id]')).toHaveAttribute('data-section-id', section)
      await expect(page.locator('.settings-nav button')).toHaveCount(GLOBAL_SECTION_IDS.length)
    }
    expect(errors).toEqual([])
    const calls = await electronApp.evaluate(
      () => (globalThis as Record<string, unknown>).__workspaceConfigCalls,
    )
    expect(calls).toEqual([])
  } finally { await closeApp(electronApp) }
})

test('T-E-008 Advanced → Open settings.json closes the dialog '
  + "and opens the profile's settings.json in an editor", async () => {
  const userData = makeTestTemp('settings-json-')
  const { electronApp, mainWindow: page } = await launchApp({
    userDataDir: userData, env: { PI_OFFLINE: '1' },
  })
  try {
    await page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'advanced' }))
    await page.locator('[data-anchor="open-settings-json"] button').click()
    await expect(page.locator('[data-settings-dialog]')).toHaveCount(0)
    await expect(page.locator('.monaco-editor').first()).toBeVisible()
    const expected = await fs.realpath(path.join(userData, 'settings.json'))
    await expect.poll(async () => {
      const opened = await page.evaluate(() => window.__cateE2E!.editorPaths())
      return Promise.all(opened.map(file => fs.realpath(file).catch(() => file)))
    }).toContain(expected)
  } finally {
    await closeApp(electronApp)
    await fs.rm(userData, { recursive: true, force: true })
  }
})
