// File date and time — optional modification timestamps in Files — Phase: none (smaller feature), REQ-001 to REQ-003
// Test Plan: file-date-time
import { test, expect, type Page } from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication } from 'playwright'
import { closeApp, launchApp } from './fixtures/electron-app'
import { makeTestTemp } from '../src/test/testTempFolder'

const READY_TIMEOUT = 20_000
const WIDE_NAV_WIDTH = 520
const NARROW_NAV_WIDTH = 280
const INITIAL_DATE = new Date('2026-12-18T14:35:00Z')
const EDITED_DATE = new Date('2026-12-20T17:18:00Z')

let temp: string
let workspace: string
let file: string
let app: ElectronApplication | undefined

test.beforeEach(async () => {
  temp = await fs.realpath(makeTestTemp('file-date-time-'))
  workspace = path.join(temp, 'workspace')
  file = path.join(workspace, 'notes.md')
  await fs.mkdir(workspace)
  await fs.writeFile(file, '# Notes')
  await fs.utimes(file, INITIAL_DATE, INITIAL_DATE)
})

test.afterEach(async () => {
  try {
    if (app) await closeApp(app)
  } finally {
    app = undefined
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

async function quitCleanly(running: ElectronApplication) {
  const child = running.process()
  const exited = new Promise<number | null>(resolve => child.once('exit', resolve))
  await running.evaluate(({ app, dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
    setTimeout(() => app.quit(), 0)
  })
  expect(await exited).toBe(0)
}

async function openWorkspace(page: Page) {
  const opened = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), workspace)
  const trust = page.getByRole('button', { name: 'Trust and open', exact: true })
  const needsTrust = await Promise.race([
    opened.then(() => false),
    trust.waitFor({ state: 'visible', timeout: READY_TIMEOUT }).then(() => true),
  ])
  if (needsTrust) await trust.click()
  if (!await opened) throw new Error('The fixture workspace did not open')
}

async function launchFiles() {
  const launched = await launchApp({ userDataDir: path.join(temp, 'profile'), env: { PI_OFFLINE: '1' } })
  app = launched.electronApp
  const page = launched.mainWindow
  await openWorkspace(page)
  await page.evaluate(width => {
    window.__cateE2E!.setSidebarHidden('left', false)
    window.__cateE2E!.showNavSection('files')
    window.__cateE2E!.setNavSidebarWidth(width)
  }, WIDE_NAV_WIDTH)
  const files = page.getByRole('tree', { name: 'Workspace files', exact: true })
  const row = files.getByRole('treeitem', { name: 'notes.md', exact: true })
  await expect(row).toBeVisible({ timeout: READY_TIMEOUT })
  await row.hover()
  return { page, files, row, toggle: page.getByRole('button', { name: 'Show last-updated times', exact: true }) }
}

function formatted(page: Page, date: Date) {
  return page.evaluate(ms => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(ms), date.valueOf())
}

test('T-E-0.1.04 Files timestamps stay off by default, follow edits, and persist across restarts', {
  annotation: { type: 'requirement', description: 'REQ-001: When the user enables last-updated times in Files, the app shall show each file modification time, refresh it after edits, and restore the preference on relaunch.' },
}, async () => {
  const started = await launchFiles()
  const before = await formatted(started.page, INITIAL_DATE)
  const after = await formatted(started.page, EDITED_DATE)

  await test.step('enable timestamps from the Files header', async () => {
    await expect(started.row).toHaveText('notes.md')
    await expect(started.toggle).toHaveAttribute('aria-pressed', 'false')
    await started.toggle.click()
    await expect(started.row).toContainText(before)
  })

  await test.step('edit the file outside the app', async () => {
    await fs.writeFile(file, '# Revised notes')
    await fs.utimes(file, EDITED_DATE, EDITED_DATE)
    await expect(started.row).toContainText(after, { timeout: READY_TIMEOUT })
  })

  await test.step('relaunch and turn timestamps off', async () => {
    await quitCleanly(app!)
    await closeApp(app!)
    app = undefined
    const reopened = await launchFiles()
    await expect(reopened.toggle).toHaveAttribute('aria-pressed', 'true')
    await expect(reopened.row).toContainText(after)
    await reopened.toggle.click()
    await expect(reopened.row).toHaveText('notes.md')
  })
})

test('T-E-0.1.06 narrow Files rows reveal timestamps without growing taller', {
  annotation: { type: 'requirement', description: 'REQ-002: While timestamps are enabled, the Files tree shall reveal narrow-row timestamps on hover or keyboard navigation and preserve the row height.' },
}, async () => {
  const { page, files, row, toggle } = await launchFiles()
  const date = await formatted(page, INITIAL_DATE)
  const tooltip = page.getByRole('tooltip', { name: `Last updated ${date}`, exact: true })
  const root = files.getByRole('treeitem', { name: 'workspace', exact: true })
  const height = await row.evaluate(element => element.getBoundingClientRect().height)

  await test.step('read the timestamp inline in a wide sidebar', async () => {
    await toggle.click()
    await expect(row.getByText(date, { exact: true })).toBeVisible()
    await row.hover()
    await expect(tooltip).toBeHidden()
  })

  await test.step('reveal the timestamp on hover in a narrow sidebar', async () => {
    await root.hover()
    await page.evaluate(width => window.__cateE2E!.setNavSidebarWidth(width), NARROW_NAV_WIDTH)
    await expect(row.getByText(date, { exact: true })).toBeHidden()
    await expect.poll(() => row.evaluate(element => element.getBoundingClientRect().height)).toBe(height)
    await expect(tooltip).toBeHidden()
    await row.hover()
    await expect(tooltip).toBeVisible()
  })

  await test.step('reveal and dismiss the timestamp with the tree keyboard controls', async () => {
    await root.hover()
    await expect(tooltip).toBeHidden()
    await files.press('ArrowDown')
    await files.press('ArrowDown')
    await expect(row).toHaveAttribute('aria-selected', 'true')
    await expect(tooltip).toBeVisible()
    await files.press('Escape')
    await expect(tooltip).toBeHidden()
  })

  await test.step('hide hover timestamps with the clock off', async () => {
    await toggle.click()
    await row.hover()
    await expect(tooltip).toBeHidden()
  })
})
