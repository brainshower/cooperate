// Navigation Consolidation — Files lists what the user made: Unfiled, single entries, filing by drag, Show Contents, Move…, folders that follow a rename, the Artifacts section off by default — Phase: none (smaller feature), Navigation Consolidation (REQ-021)
// Test Plans: navigation-consolidation §4.1.13, stacked-navigation
// Artifacts and extension items not yet in a workspace folder sit in Unfiled; one in a folder is one
// entry there, opened by a click like a file. Dragging one onto a folder files it through its own Keep;
// Changes then shows it as one entry. Show Contents shows its files on request. The Artifacts section is
// hidden by default (Artifacts REQ-025 AC 1, amended 2026-11-15).
// One app per test (extension fixture, closed in afterEach so a failure keeps its evidence), seeded with
// the folders planning/ and docs/, two boards and one artifact. The filing journey (git, drag, Changes,
// Move…, Rename) is one test with named steps. Drags are real pointer drags (Playwright dragTo).
import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { ElectronApplication } from 'playwright'
import { cateJson, closePanels, extensionPanels, installFixture, launchExtensionFixture, newPanel, type ExtensionFixture } from './fixtures/extensions'
import { createArtifact, viewerPanels } from './fixtures/artifact'
import { runCate } from './fixtures/workspace-cli-terminal'
import { answerNativeMenus, menuIds, menusShown, pickNextMenuItem } from './fixtures/nativeMenu'

let f: ExtensionFixture
/** The seeded boards' and artifact's ids (fresh for each test). */
let q4 = ''
let wall = ''
let chart = { id: '', folder: '' }

const files = () => f.page.locator('[data-nav-section-body="files"]')
const unfiled = () => f.page.locator('[data-unfiled]')
const row = (selector: string) => f.page.locator(selector).first()
const git = (...args: string[]) => execFileSync('git', args, { cwd: f.workspace }).toString().trim()

/** What the next folder picker answers. */
async function answerFolderPicker(app: ElectronApplication, chosen: string): Promise<void> {
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [folder] })) as typeof dialog.showOpenDialog
  }, chosen)
}

test.beforeEach(async () => {
  f = await launchExtensionFixture()
  await answerNativeMenus(f.app)
  await installFixture(f, 'notes-fixture')
  mkdirSync(path.join(f.workspace, 'planning'))
  mkdirSync(path.join(f.workspace, 'docs'))
  writeFileSync(path.join(f.workspace, 'planning', 'launch-plan.md'), '# Launch plan\n')
  writeFileSync(path.join(f.workspace, 'docs', 'notes.md'), '# Notes\n')
  const before = await extensionPanels(f.page)
  q4 = (await cateJson<{ item: { id: string } }>(f, f.terminal, 'data', 'new', 'notes-fixture', 'Q4 planning')).item.id
  wall = (await cateJson<{ item: { id: string } }>(f, f.terminal, 'data', 'new', 'notes-fixture', 'Launch wall')).item.id
  await cateJson(f, f.terminal, 'data', 'add', wall, 'note', '--set', 'x=10', '--set', 'y=10', '--body', 'Countdown banner')
  // Whatever the new boards opened is closed, so each test starts with none.
  await closePanels(f.page, ...(await extensionPanels(f.page)).filter(id => !before.includes(id)))
  const made = await createArtifact(f.page, f.terminal, 'Vendor comparison')
  chart = { id: made.id, folder: made.folder }
  await closePanels(f.page, ...await viewerPanels(f.page))
  await f.page.evaluate(() => window.__cateE2E!.showNavSection('files'))
})

test.afterEach(async () => { await f?.close() })

test('T-E-008 revealing the Files controls keeps the next section under the pointer', {
  annotation: [
    { type: 'plan', description: 'stacked-navigation' },
    { type: 'requirement', description: 'REQ-013: When the narrow Files toolbar appears, the next section shall remain in place.' },
  ],
}, async () => {
  await f.page.evaluate(() => window.__cateE2E!.setNavSidebarWidth(220))
  const filesHeader = f.page.getByTestId(/^nav-header-files$/)
  const windowsHeader = f.page.getByTestId(/^nav-header-windows$/)
  await windowsHeader.hover()
  const start = (await windowsHeader.boundingBox())!.y
  await filesHeader.hover()
  await expect(filesHeader.getByRole('button', { name: 'Pinned Folders' })).toBeVisible()
  await expect(filesHeader.getByRole('button', { name: 'Reload' })).toBeVisible()
  expect((await windowsHeader.boundingBox())!.y).toBe(start)
})

test('T-E-007 Unfiled scrolls with the stack and can be collapsed from its sticky header', {
  annotation: [
    { type: 'plan', description: 'stacked-navigation' },
    { type: 'requirement', description: 'REQ-008: When Files shares a column, the Unfiled group shall scroll with the other files.' },
    { type: 'requirement', description: 'REQ-011: While scrolling through loose items, the Unfiled header shall remain visible.' },
    { type: 'requirement', description: 'REQ-012: When activated, the Unfiled header shall collapse it and reveal the following tree.' },
  ],
}, async () => {
  for (let i = 0; i < 40; i++) writeFileSync(path.join(f.workspace, `note-${i}.md`), 'Notes')
  await f.page.evaluate(async () => {
    const workspaceId = window.__cateE2E!.selectedWorkspaceId()
    for (let i = 0; i < 37; i++) {
      await window.electronAPI.boardOp({ workspaceId, operation: 'create', args: { name: `Backlog ${i}`, at: `.cooperate/boards/backlog-${i}` } })
    }
  })
  const group = f.page.getByTestId('unfiled-group')
  const rows = group.getByTestId('files-tree-row')
  await expect(rows).toHaveCount(40)
  await expect(group).toHaveCSS('overflow-y', 'visible')
  const header = group.getByTestId('unfiled-header')
  await expect(header).toHaveCSS('position', 'sticky')
  const stack = f.page.getByTestId('navigation-column')
  await stack.hover()
  await f.page.mouse.wheel(0, 450)
  await expect.poll(() => stack.evaluate(el => el.scrollTop)).toBeGreaterThan(250)
  await expect(header).toBeInViewport()
  await header.click()
  await expect(rows).toHaveCount(0)
  await expect(header).toBeFocused()
  await expect(header).toBeInViewport()
  await expect(f.page.getByTestId('files-tree-row').filter({ hasText: 'planning' })).toBeInViewport()
  await header.press('Space')
  await expect(rows).toHaveCount(40)
})

test('T-E-040 outside a git repo: Unfiled lists every item and artifact by name, without "(not in git)"; there is no Changes section', async () => {
  await expect(unfiled().locator('[data-thing-name]')).toHaveText(['Launch wall', 'Q4 planning', 'Vendor comparison'], { timeout: 15_000 })
  await expect(unfiled().locator('[data-unfiled-count]')).toHaveText('3')
  await expect(unfiled().locator('[data-unfiled-not-in-git]')).toHaveCount(0)
  await expect(f.page.locator('[data-nav-section="changes"]')).toHaveCount(0)
  // The raw .cooperate folders are not what Files shows.
  await expect(files().getByText('item.yaml')).toHaveCount(0)
})

test('T-E-041 the Artifacts section is hidden by default and comes back from the Sections menu, showing where each artifact lives', async () => {
  await expect(f.page.locator('[data-nav-section="artifacts"]')).toHaveCount(0)
  await f.page.locator('[data-nav-sections-menu]').click()
  const item = f.page.locator('[data-nav-sections-item="artifacts"]')
  await expect(item).toHaveAttribute('aria-checked', 'false')
  await item.click()
  await expect(f.page.locator('[data-nav-section="artifacts"]')).toHaveCount(1)
  await f.page.locator('[data-nav-section-toggle="artifacts"]').click()
  await expect(f.page.locator(`[data-artifact-row="${chart.id}"] [data-artifact-place]`)).toHaveText('Unfiled')
})

test('T-E-042 a click on an unfiled board opens the board; on the artifact, its viewer', async () => {
  const before = await extensionPanels(f.page)
  await row(`[data-unfiled] [data-thing-id="${q4}"]`).click()
  const panel = await newPanel(f.page, before)
  await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.panelIdentity(id)?.title, panel)).toBe('Q4 planning')
  await closePanels(f.page, panel)
  await row(`[data-unfiled] [data-thing-id="${chart.id}"]`).click()
  await expect.poll(() => viewerPanels(f.page)).toHaveLength(1)
})

test('T-E-043 Show Contents opens an item like a folder in place; Hide Contents folds it again', { annotation: [
  { type: 'requirement', description: 'REQ-021: When Show Contents is chosen, the file tree shall display the item files until Hide Contents is chosen.' },
] }, async () => {
  const entry = f.page.getByTestId('unfiled-group').getByTestId('files-tree-row').filter({ hasText: 'Launch wall' })
  await expect(entry).toHaveAttribute('data-thing-id', wall)
  const folder = await entry.getAttribute('data-filepath')
  const metadata = f.page.getByTestId('files-tree-row').filter({ hasText: 'item.yaml' })
  const records = f.page.getByTestId('files-tree-row').filter({ hasText: 'records' })

  await test.step('Inspect the item folder and menu', async () => {
    await pickNextMenuItem(f.app, 'show-contents')
    await entry.click({ button: 'right' })
    await expect(metadata).toBeVisible()
    await expect(metadata).toHaveAttribute('data-filepath', `${folder}/item.yaml`)
    await expect(records).toBeVisible()
    await expect(records).toHaveAttribute('data-filepath', `${folder}/records`)
    const shown = (await menusShown(f.app)).at(-1)!
    expect(menuIds(shown)).toStrictEqual(['open-on-canvas', 'open-as-tab', 'rename', 'show-contents', 'relocate', 'copy-name', 'copy-path', 'copy-rel-path', 'reveal', 'archive', 'delete'])
  })

  await test.step('Hide the item contents again', async () => {
    await pickNextMenuItem(f.app, 'hide-contents')
    await entry.click({ button: 'right' })
    await expect(metadata).toHaveCount(0)
  })
})

test('T-E-044 a board dragged onto a folder is filed there as one entry, listed once in Changes, moved by Move…, and renamed with its folder', async () => {
  test.setTimeout(180_000)
  const planning = path.join(f.workspace, 'planning')
  const filed = path.join(planning, 'launch-wall')
  const moved = path.join(f.workspace, 'docs', 'wall')

  await test.step('in a git repo, Unfiled says "(not in git)"', async () => {
    writeFileSync(path.join(f.workspace, '.gitignore'), '.e2e-bin/\n')
    git('init', '-q'); git('add', '-A'); git('-c', 'user.email=e2e@test', '-c', 'user.name=e2e', 'commit', '-q', '-m', 'init')
    // The repo was made outside the app, which reads git status again when its window
    // gains focus (gitStatusStore.ts:218); this is that focus event.
    await f.page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(unfiled().locator('[data-unfiled-not-in-git]')).toHaveText('(not in git)', { timeout: 20_000 })
  })

  await test.step('dragging the board onto planning/ files it as one entry named for it, which a click opens', async () => {
    await row(`[data-unfiled] [data-thing-id="${wall}"]`).dragTo(row(`[data-filepath="${planning}"]`))
    // Its folder is named for the board, not its id.
    await expect.poll(() => existsSync(path.join(filed, 'item.yaml')), { timeout: 15_000 }).toBe(true)
    expect(existsSync(path.join(planning, wall))).toBe(false)
    await expect(unfiled().locator('[data-thing-name]')).toHaveText(['Q4 planning', 'Vendor comparison'], { timeout: 15_000 })
    // In its folder: one entry with the board's name, not a folder of files.
    await row(`[data-filepath="${planning}"]`).click()
    const entry = row(`[data-filepath="${filed}"]`)
    await expect(entry).toHaveAttribute('data-thing', 'item')
    await expect(entry.locator('[data-thing-name]')).toHaveText('Launch wall')
    await expect(f.page.locator(`[data-filepath="${path.join(filed, 'item.yaml')}"]`)).toHaveCount(0)
    // A click opens the board.
    const before = await extensionPanels(f.page)
    await entry.click()
    const panel = await newPanel(f.page, before)
    await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.panelIdentity(id)?.title, panel)).toBe('Launch wall')
    await closePanels(f.page, panel)
  })

  await test.step('Changes lists it once, and Show contents lists its files', async () => {
    // The board is one entry, under Untracked, however many files it holds.
    await f.page.evaluate(() => window.__cateE2E!.showNavSection('changes'))
    const changes = f.page.locator('[data-nav-section-body="changes"]')
    await changes.getByText('Untracked', { exact: false }).first().click()
    const changed = changes.locator(`[data-change-thing="${wall}"]`)
    await expect(changed).toBeVisible({ timeout: 15_000 })
    await expect(changed.locator('[data-change-thing-name]')).toHaveText('Launch wall')
    await expect(changes.locator('[data-change-row^="planning/launch-wall/"]')).toHaveCount(0)
    // Show contents lists the files the commit takes.
    await pickNextMenuItem(f.app, 'show-contents')
    await changed.click({ button: 'right' })
    await expect(changes.locator('[data-change-in-thing][data-change-row="planning/launch-wall/item.yaml"]')).toBeVisible()
  })

  await test.step('Move… moves it to docs/wall and nothing is left behind', async () => {
    await f.page.evaluate(() => window.__cateE2E!.showNavSection('files'))
    await answerFolderPicker(f.app, moved)
    await pickNextMenuItem(f.app, 'relocate')
    await row(`[data-filepath="${filed}"]`).click({ button: 'right' })
    await expect.poll(() => existsSync(path.join(moved, 'item.yaml')), { timeout: 15_000 }).toBe(true)
    expect(existsSync(filed)).toBe(false)
    await expect.poll(async () => (await cateJson<{ path: string }>(f, f.terminal, 'data', 'show', wall)).path).toBe('docs/wall')
    await row(`[data-filepath="${path.join(f.workspace, 'docs')}"]`).click()
    await expect(row(`[data-filepath="${moved}"]`)).toHaveAttribute('data-thing-id', wall)
  })

  await test.step('Rename… renames its folder to match', async () => {
    await pickNextMenuItem(f.app, 'rename')
    await row(`[data-filepath="${moved}"]`).click({ button: 'right' })
    await f.page.locator('[data-extension-rename-field]').fill('Launch countdown: Nov/Dec')
    await f.page.locator('[data-extension-rename-dialog] button[type="submit"]').click()
    const renamed = path.join(f.workspace, 'docs', 'launch-countdown-nov-dec')
    await expect.poll(() => existsSync(path.join(renamed, 'item.yaml')), { timeout: 15_000 }).toBe(true)
    expect(existsSync(moved)).toBe(false)
    await expect.poll(async () => (await cateJson<{ path: string; name: string }>(f, f.terminal, 'data', 'show', wall))).toMatchObject({ name: 'Launch countdown: Nov/Dec', path: 'docs/launch-countdown-nov-dec' })
    await expect(row(`[data-filepath="${renamed}"] [data-thing-name]`)).toHaveText('Launch countdown: Nov/Dec', { timeout: 15_000 })
  })
})

test('T-E-045 an unfiled artifact dragged onto the workspace root is filed there, and its folder follows when the agent renames it', async () => {
  // Drag the artifact's row onto the workspace's root row.
  await row(`[data-unfiled] [data-thing-id="${chart.id}"]`).dragTo(row('[data-explorer-root]'))
  const kept = path.join(f.workspace, 'vendor-comparison')
  await expect.poll(() => existsSync(kept), { timeout: 15_000 }).toBe(true)
  await expect(unfiled().locator('[data-thing-name]')).toHaveText(['Launch wall', 'Q4 planning'], { timeout: 15_000 })

  // The agent relabels it: the folder takes the new name.
  await runCate(f.page, f.terminal, 'artifact', 'rename', chart.id, 'Supplier comparison')
  await expect.poll(() => existsSync(path.join(f.workspace, 'supplier-comparison')), { timeout: 15_000 }).toBe(true)
  expect(existsSync(kept)).toBe(false)
  await expect(row(`[data-filepath="${path.join(f.workspace, 'supplier-comparison')}"] [data-thing-name]`)).toHaveText('Supplier comparison', { timeout: 15_000 })
})

test('T-E-046 an unfiled board dragged onto the canvas opens there and stays unfiled', async () => {
  const before = await extensionPanels(f.page)
  // Dropped in the canvas's empty space: right of the agent terminal at (80, 80) and
  // above the canvas toolbar along the bottom.
  const canvas = row('[data-canvas-container]')
  const box = (await canvas.boundingBox())!
  await row(`[data-unfiled] [data-thing-id="${q4}"]`).dragTo(canvas, { targetPosition: { x: box.width - 200, y: box.height - 250 } })
  const panel = await newPanel(f.page, before)
  await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.panelLocation(id)?.kind, panel)).toBe('canvas')
  await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.panelIdentity(id)?.title, panel)).toBe('Q4 planning')
  // Opening is not filing: it is still unfiled.
  await expect(unfiled().locator('[data-thing-name]')).toHaveText(['Launch wall', 'Q4 planning', 'Vendor comparison'])
})
