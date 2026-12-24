// Window Top Declutter — file and terminal title paths, Navigator selection,
// clipboard, and the file actions in the title context menu (REQ-012, REQ-013)
// Phase: none (Window Top Declutter, CP3)
// Test Plan: window-top-declutter §4.3
// Uses a workspace with real files and a live shell. Native menu choices are
// answered at Electron's popup boundary and shell reveals are observed in main.
import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { launchContextFixture, openFile, panelIdOfNode, type ContextFixture } from './fixtures/context-app'
import { runInCateTerminal } from './fixtures/workspace-cli-terminal'
import { bringNodeIntoView } from './fixtures/electron-app'
import { chooseNativeMenu } from './fixtures/board-test'

let fixture: ContextFixture
const point = { x: 320, y: 160 }
const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'
const fileManager = process.platform === 'darwin' ? 'Reveal in Finder' : process.platform === 'win32' ? 'Reveal in File Explorer' : 'Open Containing Folder'
type RecordedMenuItem = { label: string; enabled: boolean; type: string }
type ShellReveal = { action: string; path: string }

test.beforeEach(async () => {
  fixture = await launchContextFixture({ env: { CATE_E2E_SHELL_OBSERVE: '1' } })
})

test.afterEach(async () => { await fixture?.close() })

async function openTitle(relative: string, contents: string | Buffer = '# Shared notes\n') {
  const absolute = fixture.file(relative, contents)
  const { nodeId, panelId } = await openFile(fixture.page, absolute, point)
  await bringNodeIntoView(fixture.page, nodeId, point)
  return { absolute, panelId, title: fixture.page.locator(`[data-window-title="${panelId}"]`) }
}

async function recordNextMenu() {
  await fixture.app.evaluate(({ Menu }) => {
    const popup = Menu.prototype.popup
    const state = globalThis as typeof globalThis & { __windowTitleMenu?: RecordedMenuItem[] }
    delete state.__windowTitleMenu
    Menu.prototype.popup = function (options) {
      Menu.prototype.popup = popup
      state.__windowTitleMenu = this.items.map(({ label, enabled, type }) => ({ label, enabled, type }))
      options?.callback?.()
    }
  })
}

function lastMenu() {
  return fixture.app.evaluate(() => (globalThis as typeof globalThis & { __windowTitleMenu?: RecordedMenuItem[] }).__windowTitleMenu)
}

test('T-E-013 editor hover shows its path and Reveal in Navigator selects the file', async () => {
  const { absolute, title } = await openTitle('documents/notes.md')
  await title.getByText('notes.md', { exact: true }).hover()
  await expect(fixture.page.getByRole('tooltip').filter({ hasText: absolute })).toBeVisible()
  await chooseNativeMenu(fixture, 'Reveal in Navigator')
  await title.click({ modifiers: [modifier] })
  const files = fixture.page.locator('[data-nav-section-body="files"]')
  await expect(files.locator('[data-filepath]').filter({ hasText: 'notes.md' })).toHaveAttribute('aria-selected', 'true')

  await test.step('the detached title opens Files in the main Navigator', async () => {
    const sibling = fixture.file('documents/next.md', '# Next')
    await files.locator(`[data-filepath="${absolute}"]`).click()
    const next = await openTitle('documents/next.md')
    await expect(files.locator(`[data-filepath="${absolute}"]`)).toHaveAttribute('aria-selected', 'true')
    expect(next.absolute).toBe(sibling)
    const launching = fixture.app.waitForEvent('window')
    await fixture.page.evaluate(id => window.__cateE2E!.detachPanel(id), next.panelId)
    const detached = await launching
    const detachedTitle = detached.locator(`[data-window-title="${next.panelId}"]`)
    await chooseNativeMenu(fixture, 'Reveal in Navigator')
    await detachedTitle.click({ modifiers: [modifier] })
    await expect(files.locator(`[data-filepath="${sibling}"]`)).toHaveAttribute('aria-selected', 'true')
  })

})

test('T-E-014 title path menu copies the absolute path and reveals a folder from the chain', async () => {
  const { absolute, title } = await openTitle('briefing/plan.md')
  await chooseNativeMenu(fixture, 'Copy Path')
  await title.click({ modifiers: [modifier] })
  await expect.poll(() => fixture.app.evaluate(({ clipboard }) => clipboard.readText())).toBe(absolute)
  await chooseNativeMenu(fixture, 'briefing')
  await title.click({ modifiers: [modifier] })
  await expect.poll(() => fixture.app.evaluate(() => (globalThis as typeof globalThis & { __cateE2EShellActions?: ShellReveal[] }).__cateE2EShellActions))
    .toContainEqual(expect.objectContaining({ action: 'reveal', path: dirname(absolute) }))
})

test('T-E-015 terminal title menu follows its current working folder', async () => {
  fixture.file('working/subfolder/ready.txt', 'ready')
  const folder = join(fixture.workspace, 'working/subfolder')
  await runInCateTerminal(fixture.page, fixture.terminal, `cd "${folder}"`)
  const panelId = await panelIdOfNode(fixture.page, fixture.terminal)
  await bringNodeIntoView(fixture.page, fixture.terminal, point)
  const title = fixture.page.locator(`[data-window-title="${panelId}"]`)
  await title.locator('span.truncate').last().hover()
  await expect(fixture.page.getByRole('tooltip').filter({ hasText: folder })).toBeVisible()
  await recordNextMenu()
  await title.click({ modifiers: [modifier] })
  await expect.poll(async () => (await lastMenu())?.slice(0, 2).map(item => item.label)).toEqual(['subfolder', 'working'])
})

test('T-E-016 right-clicking a media title puts the three path actions before Rename', async () => {
  const { title } = await openTitle('video/colors.mp4', readFileSync(join(__dirname, 'fixtures/media/colors.mp4')))
  await recordNextMenu()
  await title.click({ button: 'right' })
  await expect.poll(async () => (await lastMenu())?.slice(0, 5).map(item => item.type === 'separator' ? 'separator' : item.label))
    .toEqual(['Reveal in Navigator', fileManager, 'Copy Path', 'separator', 'Rename'])
})
