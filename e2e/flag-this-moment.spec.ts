// Flag This Moment — Phase 24a (REQ-012, REQ-036, REQ-037, REQ-038, REQ-057, REQ-058)
// Test Plan: optimization-capture §4.10.0
// Hidden Electron window and a disposable journal; uses the user's flag chord.
import path from 'node:path'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { expect, test as base, type ElectronApplication, type Page } from '@playwright/test'
import { editorSelect, focusPanel, openFile } from './fixtures/context-app'
import { closeApp, focusHiddenWindow, launchApp } from './fixtures/electron-app'
import { makeTestTemp } from '../src/test/testTempFolder'

const DEFAULT_FLAG_BINDING = { darwin: '⌃⇧⌘E', win32: 'None' } as Record<string, string>
const FLAG_CHORD = process.platform === 'darwin' ? 'Meta+Control+Shift+e' : 'Control+Alt+Shift+e'

interface FlagFixture {
  app: ElectronApplication
  page: Page
  scratch: string
  journal: string
  enable: () => Promise<void>
}

const test = base.extend<{ flagApp: FlagFixture }>({
  async flagApp({}, provide) {
    const scratch = makeTestTemp('e2e-flag-')
    const journal = path.join(scratch, 'journal')
    const home = path.join(scratch, 'home')
    const userData = path.join(scratch, 'profile')
    try {
      await Promise.all([mkdir(journal), mkdir(home), mkdir(userData)])
      const { electronApp: app, mainWindow: page } = await launchApp({
        homeDir: home, userDataDir: userData,
        env: { CATE_E2E_JOURNAL_ROOT: scratch, CATE_E2E_COMPUTER_NAME: 'Test Computer', PI_OFFLINE: '1' }
      })
      try {
        await focusHiddenWindow(app, page)
        const enable = async () => {
          await page.evaluate(async folder => {
            const settings = await window.electronAPI.settingsGet('optimizationCapture')
            await window.electronAPI.settingsSet('optimizationCapture', { ...settings, enabled: true, folder })
          }, journal)
          await expect.poll(() => page.evaluate(async () => (await window.electronAPI.captureGet())?.status)).toBe('recording')
        }
        await provide({ app, page, scratch, journal, enable })
      } finally { await closeApp(app) }
    } finally { await rm(scratch, { recursive: true, force: true }) }
  },
})

async function flagsOnDisk(root: string) {
  const runs = path.join(root, 'runs')
  const days = await readdir(runs)
  const paths = (await Promise.all(days.map(async day => {
    const folder = path.join(runs, day)
    return (await readdir(folder)).map(name => path.join(folder, name))
  }))).flat()
  const text = await Promise.all(paths.map(file => readFile(file, 'utf8')))
  return text.flatMap(file => file.split('\n').slice(0, -1).map(line => JSON.parse(line) as {
    kind: string; id: string; panel: string; data: { note: string; envelope?: unknown }
  })).filter(event => event.kind === 'user.flag')
}

test('T-E-24.1.17 a paused journal shows a link to the folder settings without opening a note', async () => {
  const scratch = makeTestTemp('e2e-paused-flag-')
  const journal = path.join(scratch, 'journal')
  const displaced = path.join(scratch, 'displaced')
  const home = path.join(scratch, 'home')
  const userData = path.join(scratch, 'profile')
  try {
    await Promise.all([mkdir(journal), mkdir(home), mkdir(userData)])
    const { electronApp, mainWindow: page } = await launchApp({
      homeDir: home, userDataDir: userData,
      env: { CATE_E2E_JOURNAL_ROOT: scratch, CATE_E2E_COMPUTER_NAME: 'Test Computer', PI_OFFLINE: '1' }
    })
    try {
      await focusHiddenWindow(electronApp, page)

      await test.step('Enable capture, then move its folder away', async () => {
        await page.evaluate(async folder => {
          const settings = await window.electronAPI.settingsGet('optimizationCapture')
          await window.electronAPI.settingsSet('optimizationCapture', { ...settings, enabled: true, folder })
        }, journal)
        await expect.poll(() => page.evaluate(async () => (await window.electronAPI.captureGet())?.status)).toBe('recording')
        await rename(journal, displaced)
        await expect.poll(() => page.evaluate(async () => (await window.electronAPI.captureGet())?.status), { timeout: 10_000 }).toBe('paused')
      })

      await test.step('Use the flag chord and follow the notice to the journal folder', async () => {
        await page.clock.install()
        await page.keyboard.press(FLAG_CHORD)
        const link = page.getByRole('button', { name: 'Open settings', exact: true })
        const notice = page.getByText("Couldn't flag this moment", { exact: true })
        await expect(notice).toBeVisible()
        await expect(page.getByText("The journal folder isn't available.", { exact: true })).toBeVisible()
        await expect(page.getByRole('dialog', { name: 'Flag this moment' })).toHaveCount(0)
        await page.clock.fastForward(5000)
        await expect(link).toBeVisible()
        await notice.hover()
        await page.clock.fastForward(6500)
        await expect(link).toBeVisible()
        await link.click()
        await expect(link).toHaveCount(0)
        await expect(page.locator('[data-anchor="optimization-capture-folder"]')).toBeInViewport()
        expect(await readdir(scratch)).not.toContain('journal')
        expect(await readdir(path.join(displaced, 'flags'))).toEqual([])
        const captureState = await readFile(path.join(userData, 'optimization-capture-state.json'), 'utf8')
        expect(captureState).not.toMatch(/user\.flag|note|envelope/i)
      })
    } finally {
      await closeApp(electronApp)
    }
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
})


test('T-E-24.1.11 a flag saves its note and editor selection, then returns focus', async ({ flagApp }) => {
  const { page, scratch, journal, enable } = flagApp
  const workspace = path.join(scratch, 'workspace')
  const selection = 'Synthetic selected text'
  const note = 'Synthetic flag: the editor selection is the clue.'
  let panel = ''

  await test.step('Select text in a disposable editor file', async () => {
    await mkdir(workspace)
    const opened = page.evaluate(folder => window.__cateE2E!.setWorkspaceRoot(folder), workspace)
    await page.getByRole('button', { name: 'Trust and open' }).click()
    expect(await opened).toBe(true)
    await enable()
    const file = path.join(workspace, 'capture-fixture.ts')
    await writeFile(file, '//' + selection + '\n')
    panel = (await openFile(page, file, { x: 370, y: 150 })).panelId
    await focusPanel(page, panel)
    await editorSelect(page, panel, { startLine: 1, startColumn: 3, endLine: 1, endColumn: selection.length + 3 })
  })

  await test.step('Flag the selection and save a note', async () => {
    const box = page.getByRole('dialog', { name: 'Flag this moment' })
    await page.keyboard.press(FLAG_CHORD)
    await expect(box).toContainText('workspace')
    await expect(box).toContainText('capture-fixture.ts')
    await expect(box).toContainText(/L1/)
    const field = box.getByRole('textbox', { name: 'What happened?' })
    await expect(field).toBeFocused()
    await field.fill(note)
    await box.getByRole('button', { name: 'Save flag' }).click()
    await expect(box).toHaveCount(0)
    await expect(page.getByText('Flag saved to the journal', { exact: true })).toBeVisible()
    await expect.poll(() => page.evaluate(() => window.__cateE2E!.activePanelId())).toBe(panel)
    await expect(page.locator(`[data-panel-host="${panel}"] textarea.inputarea`)).toBeFocused()
  })

  await test.step('The journal and its daily flag file both contain the saved note', async () => {
    const events = await flagsOnDisk(journal)
    expect(events).toEqual([expect.objectContaining({
      panel, data: expect.objectContaining({ note, envelope: expect.objectContaining({
        path: expect.arrayContaining([
          expect.objectContaining({ kind: 'selection', detail: expect.objectContaining({ text: selection }) }),
        ]),
      }) }),
    })])
    const entries = path.join(journal, 'flags')
    const [day] = await readdir(entries)
    const markdown = await readFile(path.join(entries, day), 'utf8')
    expect(markdown).toContain(events[0].id)
    expect(markdown).toContain(note)
  })
})

test('T-E-24.1.12 in tabs-only mode Escape discards the flag and an empty Save records the moment', async ({ flagApp }) => {
  const { app, page, journal, enable } = flagApp
  const box = page.getByRole('dialog', { name: 'Flag this moment' })

  await test.step('Open an editor tab and close the canvas', async () => {
    await enable()
    const panel = await page.evaluate(() => window.__cateE2E!.createDockEditor('center'))
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('dialog:confirmCloseCanvas')
      ipcMain.handle('dialog:confirmCloseCanvas', () => 'close')
    })
    for (const canvas of await page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))) {
      await page.evaluate(id => window.__cateE2E!.closePanel(id), canvas)
    }
    await expect.poll(() => page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))).toEqual([])
    await focusPanel(page, panel)
  })

  await test.step('Escape leaves no flag on disk', async () => {
    await page.keyboard.press(FLAG_CHORD)
    await box.getByRole('textbox', { name: 'What happened?' }).fill('Synthetic discarded note')
    await page.keyboard.press('Escape')
    await expect(box).toHaveCount(0)
    expect(await flagsOnDisk(journal)).toEqual([])
  })

  await test.step('Opening the box again and saving without text records one flag', async () => {
    await page.keyboard.press(FLAG_CHORD)
    await expect(box.getByRole('textbox', { name: 'What happened?' })).toHaveValue('')
    await box.getByRole('button', { name: 'Save flag' }).click()
    await expect(page.getByText('Flag saved to the journal', { exact: true })).toBeVisible()
    expect(await flagsOnDisk(journal)).toEqual([expect.objectContaining({ data: expect.objectContaining({ note: '' }) })])
  })
})

test('T-E-24.1.13 the flag shortcut and its settings row appear only while capture is on', async ({ flagApp }) => {
  const { page, journal, enable } = flagApp
  const settings = () => page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'keyboard-shortcuts' }))
  const row = page.locator('.settings-shortcut-row').filter({ hasText: 'Flag This Moment' })

  await test.step('The shortcut and its listed setting are absent while capture is off', async () => {
    await page.keyboard.press(FLAG_CHORD)
    await expect(page.getByRole('dialog', { name: 'Flag this moment' })).toHaveCount(0)
    expect(await readdir(journal)).toEqual([])
    await settings()
    await expect(page.getByText('Show Context Capture', { exact: true })).toBeVisible()
    await expect(row).toHaveCount(0)
    await page.keyboard.press('Escape')
  })

  await test.step('After enabling capture, the shortcut appears with its platform default', async () => {
    await enable()
    await settings()
    await expect(row).toBeVisible()
    const binding = DEFAULT_FLAG_BINDING[process.platform] ?? 'Ctrl+Alt+Shift+E'
    await expect(row.locator('[data-shortcut-recorder]')).toHaveText(binding)
  })
})
