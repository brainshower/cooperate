// Open maps and boards from Navigator Files — Phase: none (Plan §1)
// Test Plans: map-board-nav-open §1–§2, file-date-time §1

import fs from 'node:fs/promises'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import { closeApp, launchApp } from './fixtures/electron-app'
import { answerNativeMenus, menuIds, menusShown, pickNextMenuItem } from './fixtures/nativeMenu'
import { trustAndOpenWorkspace } from './fixtures/workspace-trust'
import { makeTestTemp } from '../src/test/testTempFolder'

const READY = 30_000
const DISPLAY = 5_000
const RESOURCE_DESCRIPTOR = JSON.stringify({
  id: 'map_129003', name: 'Field Research', slug: 'field-research', owner: 'human:fixture',
  created_by: 'human:fixture', created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
  participants: [], visibility: 'workspace', archived_at: null,
})

let temp: string
let workspace: string
let app: ElectronApplication | undefined
let page: Page
const files = () => page.getByTestId('workspace-files-tree')
const fileRow = (name: string) => files().getByTestId('files-tree-row').and(files().getByRole('treeitem', { name, exact: true }))

test.beforeEach(async () => {
  temp = await fs.realpath(makeTestTemp('nav-resources-'))
  workspace = path.join(temp, 'workspace')
  const folder = path.join(workspace, 'map')
  await fs.mkdir(folder, { recursive: true })
  await fs.writeFile(path.join(folder, 'map.yaml'), RESOURCE_DESCRIPTOR)
  await fs.writeFile(path.join(workspace, 'Notes.md'), '# Field notes\n')
  await fs.writeFile(path.join(workspace, 'Budget.xlsx'), Buffer.from([0x50, 0x4b, 0x03, 0x04]))
  const launched = await launchApp({
    userDataDir: path.join(temp, 'profile'),
    env: { PI_OFFLINE: '1', CATE_E2E_SHELL_OBSERVE: '1' },
  })
  app = launched.electronApp
  page = launched.mainWindow
  await expect.poll(() => page.evaluate(() => window.electronAPI.runtimeLocalStatus()), { timeout: READY })
    .toMatchObject({ phase: 'connected' })
  await trustAndOpenWorkspace(page, workspace)
  await answerNativeMenus(app)
  await page.evaluate(() => window.__cateE2E!.showNavSection('files'))
})

test.afterEach(async () => {
  try {
    if (app) await closeApp(app)
  } finally {
    app = undefined
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
})

test('T-E-0.129.03 one Files click starts canvas placement for an unopened map', {
  annotation: { type: 'requirement', description: 'REQ-001: When a new map is clicked with a populated canvas in view, the Files tree shall offer numbered placement spots.' },
}, async () => {
  const map = fileRow('Field Research')
  const picker = page.getByTestId('canvas-placement-instructions')
  // The first item on an empty canvas is auto-placed, just as it is for documents.
  await fileRow('Notes.md').click()
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.panelIdsOfType('editor').length)).toBe(1)

  await test.step('Cancel placement from a single click', async () => {
    await expect(map).toBeVisible({ timeout: DISPLAY })
    await expect(map.getByTestId('thing-collapse')).toHaveCount(0)
    await map.click()
    await expect(picker).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(picker).toBeHidden()
    await expect.poll(() => page.evaluate(() => window.__cateE2E!.panelIdsOfType('map'))).toStrictEqual([])
  })

  await test.step('Place the map and reveal the same panel on a second open', async () => {
    await map.click()
    await expect(picker).toBeVisible()
    await page.keyboard.press('1')
    await expect(picker).toBeHidden()
    await expect.poll(() => page.evaluate(() => window.__cateE2E!.panelIdsOfType('map').length)).toBe(1)
    const [id] = await page.evaluate(() => window.__cateE2E!.panelIdsOfType('map'))
    await map.click()
    await expect.poll(() => page.evaluate(() => window.__cateE2E!.activePanelId())).toBe(id)
    expect(await page.evaluate(() => window.__cateE2E!.panelIdsOfType('map'))).toStrictEqual([id])
  })
})

test('T-E-0.129.04 Unfiled board contents open via the menu and the board opens as a tab', {
  annotation: { type: 'requirement', description: 'REQ-003: While a board is Unfiled, the Files tree shall offer folder browsing through its menu and opening as a tab by Option-click.' },
}, async () => {
  const created = await page.evaluate(() => window.electronAPI.boardOp({
    workspaceId: window.__cateE2E!.selectedWorkspaceId(), operation: 'create',
    args: { name: 'Launch Board', at: '.cooperate/boards/launch-board' },
  }))
  expect(created).toMatchObject({ ok: true, board: { class: 'scratch' } })
  const unfiled = files().getByTestId('unfiled-group')
  const board = unfiled.getByTestId('files-tree-row').and(fileRow('Launch Board'))
  const yaml = unfiled.getByTestId('files-tree-row').and(fileRow('board.yaml'))

  await expect(board).toBeVisible({ timeout: DISPLAY })
  await expect(board.getByTestId('thing-collapse')).toHaveCount(0)
  await pickNextMenuItem(app!, 'show-contents')
  await board.click({ button: 'right' })
  await expect(yaml).toBeVisible()
  await board.getByTestId('thing-collapse').click()
  await expect(yaml).toHaveCount(0)
  await board.click({ modifiers: ['Alt'] })
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.panelIdsOfType('kanban').length)).toBe(1)
  const [id] = await page.evaluate(() => window.__cateE2E!.panelIdsOfType('kanban'))
  expect(await page.evaluate(id => window.__cateE2E!.panelLocation(id), id)).toMatchObject({ kind: 'dock' })
})

test('T-E-0.129.05 Files offers direct external opening for a local workbook', {
  annotation: { type: 'requirement', description: 'REQ-004: When Open in Default App is selected for a local workbook, the Files tree shall hand that file to the operating system.' },
}, async () => {
  await pickNextMenuItem(app!, 'open-in-default-app')
  await fileRow('Budget.xlsx').click({ button: 'right' })
  await expect.poll(() => app!.evaluate(() => (
    globalThis as unknown as { __cateE2EShellActions: { action: string; path: string }[] }
  ).__cateE2EShellActions)).toStrictEqual([expect.objectContaining({ action: 'open', path: path.join(workspace, 'Budget.xlsx') })])
})

test('T-E-0.1.10 Files shows backing content times on Unfiled and filed rows', {
  annotation: { type: 'requirement', description: 'REQ-004: While Files timestamps are enabled, the Files tree shall display the modification time of the backing content on named rows.' },
}, async () => {
  const folder = '.cooperate/boards/timestamp-board'
  const created = await page.evaluate(at => window.electronAPI.boardOp({
    workspaceId: window.__cateE2E!.selectedWorkspaceId(), operation: 'create',
    args: { name: 'Timestamp Board', at },
  }), folder) as { board: { id: string; columns: { id: string }[] } }
  const added = await page.evaluate(({ board, column }) => window.electronAPI.boardOp({
    workspaceId: window.__cateE2E!.selectedWorkspaceId(), operation: 'add', args: { board, column, title: 'Timestamp card' },
  }), { board: created.board.id, column: created.board.columns[0].id }) as { card: { filename: string } }
  const card = path.join(workspace, folder, added.card.filename)
  const descriptor = path.join(workspace, folder, 'board.yaml')
  const before = new Date('2026-12-18T14:35:00Z')
  const after = new Date('2026-12-19T16:10:00Z')
  await fs.utimes(card, before, before)
  await fs.utimes(path.join(workspace, 'map/map.yaml'), before, before)
  await fs.utimes(descriptor, after, after)
  const format = (ms: number) => page.evaluate(value => new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium', timeStyle: 'short',
  }).format(value), ms)
  const initialDate = await format(+before)
  const editedDate = await format(+after)
  const board = fileRow('Timestamp Board')
  const map = fileRow('Field Research')
  const toggle = page.getByRole('button', { name: 'Show last-updated times' })

  await test.step('enable the clock at a wide width and read the content times', async () => {
    await page.evaluate(() => window.__cateE2E!.setNavSidebarWidth(520))
    await board.hover()
    await expect(board).toBeVisible()
    await expect(board.getByText(initialDate)).toHaveCount(0)
    await toggle.click()
    await expect(board.getByText(initialDate)).toBeVisible()
    await expect(map.getByText(initialDate)).toBeVisible()
  })

  await test.step('refresh the Unfiled board after an external card change', async () => {
    await fs.utimes(card, after, after)
    await expect(board.getByText(editedDate)).toBeVisible({ timeout: READY })
  })

  await test.step('read the same date on hover in the narrow view', async () => {
    await page.evaluate(() => window.__cateE2E!.setNavSidebarWidth(280))
    await expect(board.getByText(editedDate)).toBeHidden()
    const tooltip = page.getByRole('tooltip', { name: `Last updated ${editedDate}` })
    await board.hover()
    await expect(tooltip).toBeVisible()
    await map.hover()
    await expect(tooltip).toBeHidden()
    await files().press('ArrowDown')
    await expect(board).toHaveAttribute('aria-selected', 'true')
    await expect(tooltip).toBeVisible()
  })
})

test('T-E-0.129.09 Unfiled Delete confirms by name and permanently deletes the board when accepted', {
  annotation: { type: 'requirement', description: 'REQ-005: When a user chooses Delete on an Unfiled native board, the Files tree shall request confirmation before permanently deleting it.' },
}, async () => {
  const storage = '.cooperate/boards/retired-plans'
  const descriptor = path.join(workspace, storage, 'board.yaml')
  const created = await page.evaluate(at => window.electronAPI.boardOp({
    workspaceId: window.__cateE2E!.selectedWorkspaceId(), operation: 'create',
    args: { name: 'Retired Plans', at },
  }), storage)
  expect(created).toMatchObject({ ok: true })
  const board = files().getByTestId('unfiled-group').getByTestId('files-tree-row').filter({ hasText: 'Retired Plans' })
  await expect(board).toBeVisible({ timeout: DISPLAY })
  await board.click({ button: 'right' })
  expect(menuIds((await menusShown(app!)).at(-1)!)).toContain('delete')

  await test.step('Cancel the named confirmation', async () => {
    await pickNextMenuItem(app!, 'delete')
    const message = new Promise<string>(resolve => page.once('dialog', dialog => {
      const text = dialog.message()
      void dialog.dismiss().then(() => resolve(text))
    }))
    await board.click({ button: 'right' })
    await expect(message).resolves.toContain('Retired Plans')
    await expect(board).toBeVisible()
    expect(await fs.readFile(descriptor, 'utf8')).toContain('Retired Plans')
  })

  await test.step('Confirm and verify that the backing board was deleted', async () => {
    await pickNextMenuItem(app!, 'delete')
    page.once('dialog', dialog => { void dialog.accept() })
    await board.click({ button: 'right' })
    await expect(board).toHaveCount(0)
    await expect.poll(() => fs.stat(descriptor).then(() => 'exists', (error: NodeJS.ErrnoException) => error.code)).toBe('ENOENT')
  })
})
