// Explorer sidebar file operations, Git colors and native window chrome updates.
// NO-TRACE: existing Explorer integration contracts without dedicated case rows.
// An isolated workspace drives the real sidebar. Fullscreen state is delivered
// through the regular Electron event without changing the macOS Space.
import { test, expect } from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { launchApp, closeApp } from './fixtures/electron-app'
import { makeTestTemp } from '../src/test/testTempFolder'

async function seedExclusions(root:string,excluded:string[]):Promise<void>{
  await fs.mkdir(path.join(root,'.cooperate'),{recursive:true})
  await fs.writeFile(path.join(root,'.cooperate/workspace-config.json'),JSON.stringify({version:1,files:{excluded}}))
}

// eslint-disable-next-line no-empty-pattern -- Playwright requires destructuring to request only testInfo.
test('AUX-explorer-git-colors Explorer Git colors follow themes on normal, hovered, and selected rows', async ({}, info) => {
  const folder = makeTestTemp('explorer-git-theme-')
  const workspace = await fs.realpath(folder)
  execFileSync('git', ['init', '--quiet', workspace])
  await fs.writeFile(path.join(workspace, 'overview.md'), '# Overview\n')
  await fs.mkdir(path.join(workspace, 'skills'))
  await fs.writeFile(path.join(workspace, 'skills/SKILL.md'), '# Theme fixture\n')
  await seedExclusions(workspace,['.cooperate','.git','userdata'])
  const { electronApp: app, mainWindow: page } = await launchApp({ userDataDir: path.join(folder, 'userdata') })
  try {
    const opened = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), workspace)
    await page.getByRole('button', { name: 'Trust and open' }).click()
    expect(await opened).toBe(true)
    await page.evaluate(() => {
      window.__cateE2E!.setSidebarHidden('left', false)
      window.__cateE2E!.openSidebarView('explorer')
    })
    const panel = page.locator('[data-nav-section-body="files"]')
    const overview = panel.locator(`[data-filepath="${workspace}/overview.md"]`)
    const directory = panel.locator(`[data-filepath="${workspace}/skills"]`)
    await directory.click()
    const row = panel.locator(`[data-filepath="${workspace}/skills/SKILL.md"]`)
    const name = row.getByText('SKILL.md', { exact: true })
    const badge = row.locator('[title="Git: Untracked"]')
    await expect(badge).toHaveText('U')
    const colors: string[] = []
    for (const theme of ['clay-light', 'clay-dark', 'clay-light']) {
      await page.evaluate(id => window.__cateE2E!.setTheme(id), theme)
      const expected = await page.evaluate(() => {
        const probe = document.createElement('span')
        probe.style.color = 'var(--git-untracked)'
        document.body.append(probe)
        const color = getComputedStyle(probe).color
        probe.remove()
        return color
      })
      colors.push(expected)
      // The previous theme left SKILL.md open. Pick a different current file
      // before comparing the normal, hovered and selected presentations.
      await overview.click()
      await directory.click()
      await expect(row).toHaveCount(0)
      await directory.click()
      await expect(row).toBeVisible()
      await page.mouse.move(1, 1)
      await expect(row).not.toHaveClass(/bg-surface-selected/)
      await expect(name).toHaveCSS('color', expected)
      await expect(badge).toHaveCSS('color', expected)
      await expect(directory.getByText('skills', { exact: true })).toHaveCSS('color', expected)
      await row.hover()
      await expect(name).toHaveCSS('color', expected)
      await row.click()
      await expect(row).toHaveClass(/bg-surface-selected/)
      await expect(name).toHaveCSS('color', expected)
      await expect(badge).toHaveCSS('color', expected)
      await page.screenshot({ path: info.outputPath(`git-${theme}.png`) })
    }
    expect(colors[0]).toBe('rgb(58, 106, 144)')
    expect(colors[1]).not.toBe(colors[0])
    expect(colors[2]).toBe(colors[0])
  } finally {
    await closeApp(app)
    await fs.rm(folder, { recursive: true, force: true })
  }
})

// eslint-disable-next-line no-empty-pattern -- Playwright requires destructuring to request only testInfo.
test('AUX-explorer-sidebar Files remains available while opening files, resizing the section and changing fullscreen state', async ({}, info) => {
  const folder = makeTestTemp('explorer-sidebar-')
  await fs.mkdir(path.join(folder, 'workspace'))
  const workspace = await fs.realpath(path.join(folder, 'workspace'))
  await seedExclusions(workspace,['.cooperate'])
  const { electronApp: app, mainWindow: page } = await launchApp({ userDataDir: path.join(folder, 'userdata') })
  try {
    const win = await app.browserWindow(page)
    await win.evaluate(window => window.setBounds({ width: 1200, height: 720 }))
    // Workspace bootstrap creates .cooperate asynchronously; exclude it so the
    // empty-tree assertion does not depend on that installation's timing.
    // A workspace with no folder (a test copy starts on a folder, REQ-020 of Remote
    // Works Like Local; choosing another workspace drops it as it did the untitled one).
    await page.evaluate(async () => window.__cateE2E!.selectWorkspace(window.__cateE2E!.addWorkspace()))
    await page.evaluate(() => {
      window.__cateE2E!.setSidebarHidden('left', false)
      window.__cateE2E!.openSidebarView('explorer')
    })
    const section = page.locator('[data-nav-section="files"]')
    const panel = page.locator('[data-nav-section-body="files"]')
    // The Explorer's own buttons sit in the section header, shown on hover.
    const headerButton = async (name: string) => { await section.hover(); return section.getByRole('button', { name, exact: true }) }
    await expect(panel).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Open Folder', exact: true })).toBeVisible()
    const opened = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), workspace)
    await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 10_000 }).catch(() => undefined)
    expect(await opened).toBe(true)
    await expect(panel.getByText('No files found', { exact: true })).toBeVisible()
    await fs.mkdir(path.join(workspace, 'docs'))
    await fs.writeFile(path.join(workspace, 'hello.txt'), 'Hello\n')
    for (let index = 0; index < 40; index++) await fs.writeFile(path.join(workspace, `docs/nested-${String(index).padStart(2, '0')}.txt`), 'Nested file\n')
    await (await headerButton('Reload')).click()
    const docs = panel.locator(`[data-filepath="${workspace}/docs"]`)
    await expect(docs).toBeVisible()
    await expect(page.locator('[data-sidebar-view="search"], [data-sidebar-view="explorer"]')).toHaveCount(0)
    await docs.click()
    const list = panel.locator('[data-explorer-list]')
    await expect.poll(() => list.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true)
    await (await headerButton('Filter Files')).click()
    const filter = panel.getByPlaceholder('Filter by name')
    await filter.fill('nested-00')
    await expect(panel.locator(`[data-filepath="${workspace}/docs/nested-00.txt"]`)).toBeVisible()
    await expect(panel.locator(`[data-filepath="${workspace}/docs/nested-01.txt"]`)).toHaveCount(0)
    await filter.press('Escape')
    await expect(panel.locator(`[data-filepath="${workspace}/docs/nested-01.txt"]`)).toBeVisible()
    await docs.click()
    await (await headerButton('New File')).click()
    await panel.locator('input').press('Escape')
    // The section grows from its top edge, and the sidebar from its right edge.
    const before = (await panel.boundingBox())!
    const grip = (await page.locator('[data-nav-section-grip="files"]').boundingBox())!
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
    await page.mouse.down()
    await page.mouse.move(grip.x + grip.width / 2, grip.y - 60, { steps: 8 })
    await page.mouse.up()
    await expect.poll(async () => (await panel.boundingBox())!.height).toBeGreaterThan(before.height + 40)
    await panel.locator(`[data-filepath="${workspace}/hello.txt"]`).dblclick()
    await expect(page.getByRole('textbox', { name: 'Editor content', exact: true })).toBeVisible()
    await expect(panel).toBeVisible()

    await test.step('handle fullscreen notifications without changing the native window', async () => {
      const sidebar = page.locator('[data-nav-sidebar]')
      const inset = await sidebar.evaluate(el => getComputedStyle(el).paddingTop)
      await win.evaluate(window => { window.emit('enter-full-screen') })
      await expect(sidebar).toHaveCSS('padding-top', '0px')
      await expect(panel).toBeVisible()
      await win.evaluate(window => { window.emit('leave-full-screen') })
      await expect(sidebar).toHaveCSS('padding-top', inset)
      expect(await win.evaluate(window => window.isFullScreen())).toBe(false)
    })

    await page.screenshot({ path: info.outputPath('explorer-sidebar.png') })
    await page.locator('[data-nav-section-toggle="files"]').click()
    await expect(panel).toHaveCount(0)
    await page.locator('[data-nav-section-toggle="files"]').click()
    await expect(panel).toBeVisible()
    await page.evaluate(() => window.__cateE2E!.setSidebarHidden('left', true))
    await expect.poll(async () => (await page.locator('[data-nav-sidebar]').boundingBox())?.width ?? 0).toBe(0)
  } catch (error) {
    await page.screenshot({ path: info.outputPath('explorer-failure.png') }).catch(() => undefined)
    throw error
  } finally {
    await closeApp(app)
    await fs.rm(folder, { recursive: true, force: true })
  }
})

{
  const side = 'left'

  // eslint-disable-next-line no-empty-pattern -- Playwright requires destructuring to request only testInfo.
  test('AUX-explorer-root Explorer root creates, moves, and stays pinned in the Files section', async ({}, info) => {
    const folder = makeTestTemp('explorer-root-')
    const workspace = await fs.realpath(folder)
    await fs.mkdir(path.join(workspace, 'docs/deep'), { recursive: true })
    await fs.writeFile(path.join(workspace, 'docs/deep/keep.txt'), 'Keep me\n')
    for (let index = 0; index < 45; index++) {
      await fs.writeFile(path.join(workspace, `item-${String(index).padStart(2, '0')}.txt`), 'Scroll fixture\n')
    }
    await seedExclusions(workspace,['.cooperate','.git','userdata'])
    const { electronApp: app, mainWindow: page } = await launchApp({ userDataDir: path.join(folder, 'userdata') })
    try {
      const opened = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), workspace)
      await page.getByRole('button', { name: 'Trust and open' }).click()
      expect(await opened).toBe(true)
      await page.evaluate(() => {
        window.__cateE2E!.setSidebarHidden('left', false)
        window.__cateE2E!.openSidebarView('explorer')
      })
      const section = page.locator('[data-nav-section="files"]')
      const panel = page.locator('[data-nav-section-body="files"]')
      const root = panel.locator('[data-explorer-root]')
      const list = panel.locator('[data-explorer-list]')
      const docs = panel.locator(`[data-filepath="${workspace}/docs"]`)
      await expect(root).toBeVisible()
      await expect(root).toHaveAttribute('title', workspace)
      await docs.click()
      const deep = panel.locator(`[data-filepath="${workspace}/docs/deep"]`)
      await deep.click()
      await root.locator('[data-root-name]').click()
      await section.hover()
      await section.getByRole('button', { name: 'New Folder', exact: true }).click()
      const edit = panel.getByPlaceholder('folder name')
      await edit.fill('root-created')
      await edit.press('Enter')
      await expect(panel.locator(`[data-filepath="${workspace}/root-created"]`)).toBeVisible()
      expect((await fs.stat(path.join(workspace, 'root-created'))).isDirectory()).toBe(true)
      expect(await fs.stat(path.join(workspace, 'docs/deep/root-created')).catch(() => null)).toBeNull()

      // Real dragstart from the folder row writes the same payload a user drag sends.
      await deep.dragTo(root)
      await expect(panel.locator(`[data-filepath="${workspace}/deep"]`)).toBeVisible()
      await expect(deep).toHaveCount(0)
      expect(await fs.readFile(path.join(workspace, 'deep/keep.txt'), 'utf8')).toBe('Keep me\n')
      expect(await fs.stat(path.join(workspace, 'docs/deep')).catch(() => null)).toBeNull()

      const pinned = (await root.boundingBox())!
      await list.evaluate(element => { element.scrollTop = element.scrollHeight })
      await expect.poll(() => list.evaluate(element => element.scrollTop)).toBeGreaterThan(0)
      await expect(root).toBeVisible()
      expect((await root.boundingBox())!.y).toBe(pinned.y)
      for (const theme of ['clay-light', 'clay-dark']) {
        await page.evaluate(id => window.__cateE2E!.setTheme(id), theme)
        await root.locator('[data-root-name]').click()
        await expect(root).toHaveAttribute('aria-selected', 'true')
        await page.screenshot({ path: info.outputPath(`root-${side}-${theme}.png`) })
      }
      await root.getByRole('button', { name: /^Collapse / }).click()
      await expect(root).toHaveAttribute('aria-expanded', 'false')
      await expect(docs).toHaveCount(0)
      await root.getByRole('button', { name: /^Expand / }).click()
      await expect(root).toHaveAttribute('aria-expanded', 'true')
      await expect(docs).toHaveCount(1)
    } catch (error) {
      await page.screenshot({ path: info.outputPath('root-failure.png') }).catch(() => undefined)
      throw error
    } finally {
      await closeApp(app)
      await fs.rm(folder, { recursive: true, force: true })
    }
  })
}
