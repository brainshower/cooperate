// Board and Map Search — board and map items found by the CLI and in the workspace search overlay, and opened at the card, item or comment — Phase 18, stage 1-search (REQ-009, REQ-012, REQ-014–REQ-018)
// Test Plan: board-and-map-search §4.2.3, §4.2.6, §4.3
// Boards and maps are created through the real board and map operations so
// they are registered, as they would be in use. One app and workspace per test,
// closed in afterEach. The overlay is opened through the harness with the query
// typed in; the mode, Enter, the kind filter and opening a result are real clicks.

import { test, expect } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { launchApp, closeApp, seedTerminal } from './fixtures/electron-app'
import { readyTerminal, runCate } from './fixtures/workspace-cli-terminal'
import type { BoardMutationResult } from '../src/shared/boards'
import { makeTestTemp } from '../src/test/testTempFolder'

let app: ElectronApplication
let page: Page
let workspace: string

interface Seeded { boardId: string; cardId: string; privateCardId: string; mapId: string; itemId: string }

async function workspaceId(): Promise<string> { return page.evaluate(() => window.__cateE2E!.selectedWorkspaceId()) }
async function boardOp<T = BoardMutationResult>(operation: string, args: Record<string, unknown>): Promise<T> {
  const id = await workspaceId()
  return page.evaluate(({ id, operation, args }) => window.electronAPI.boardOp({ workspaceId: id, operation, args } as never), { id, operation, args }) as Promise<T>
}
async function mapOp<T = Record<string, any>>(operation: string, args: Record<string, unknown>): Promise<T> {
  const id = await workspaceId()
  return page.evaluate(({ id, operation, args }) => window.electronAPI.mapOp({ workspaceId: id, operation, args } as never), { id, operation, args }) as Promise<T>
}

/** A shared board in .cooperate, a private one beside it, and a map in .cooperate. */
async function seed(): Promise<Seeded> {
  const board = await boardOp('create', { name: 'Quarter planning', at: '.cooperate/boards/quarter', visibility: 'workspace', description: 'Hiring and walrus renewals' })
  const boardId = board.board!.id
  const card = await boardOp('add', { board: boardId, title: 'Call the walrus vendor', description: 'The renewal date moved to December.' })
  const cardId = card.card!.id
  // Comments before and after the matching one, so it is out of view until it is brought there.
  for (let index = 0; index < 30; index += 1) await boardOp('comment', { card: cardId, text: `Filler note ${index}` })
  await boardOp('comment', { card: cardId, text: 'They confirmed the narwhal price.' })
  for (let index = 30; index < 60; index += 1) await boardOp('comment', { card: cardId, text: `Filler note ${index}` })
  const secret = await boardOp('create', { name: 'Hidden list', at: '.cooperate/boards/hidden', visibility: 'private' })
  const privateCard = await boardOp('add', { board: secret.board!.id, title: 'Private walrus plan' })
  const map = await mapOp('create', { name: 'Supplier map', at: '.cooperate/maps/suppliers', visibility: 'workspace', description: 'Where the walrus parts come from' })
  const mapId = map.map.id as string
  const parent = await mapOp('add', { map: mapId, parent: null, title: 'Contracts' })
  const item = await mapOp('add', { map: mapId, parent: parent.node.id, title: 'Acme walrus supply' })
  await mapOp('comment', { map: mapId, id: item.node.id, text: 'Narwhal pricing is fixed until March.' })
  return { boardId, cardId, privateCardId: privateCard.card!.id, mapId, itemId: item.node.id }
}

test.beforeEach(async () => {
  workspace = realpathSync(makeTestTemp('board-map-search-e2e-'))
  writeFileSync(path.join(workspace, 'notes.txt'), 'walrus notes in a plain file\n')
  ;({ electronApp: app, mainWindow: page } = await launchApp({ env: { CATE_E2E_AGENT_SHELL: '1', CATE_E2E_SHELL_OBSERVE: '1', ZDOTDIR: '/tmp/emptyzdot' } }))
  const opened = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), workspace)
  await page.getByRole('button', { name: 'Trust and open' }).click()
  expect(await opened).toBe(true)
})

test.afterEach(async () => { await closeApp(app); rmSync(workspace, { recursive: true, force: true }) })

test('T-E-001 the CLI finds a card in a .cooperate board with item details and a named comment author, but not a private board', async () => {
  const seeded = await seed()
  const terminal = await readyTerminal(page, seedTerminal, { x: 100, y: 100 })
  const result = JSON.parse(await runCate(page, terminal, 'workspace', 'search', 'narwhal', '--json'))
  const comment = result.hits.find((hit: { item?: { id?: string } }) => hit.item?.id === seeded.cardId)
  expect(comment).toMatchObject({ item: { kind: 'card', part: 'comment', title: 'Call the walrus vendor', container: { kind: 'board', name: 'Quarter planning' }, comment: { index: 30 } } })
  expect(comment.item.comment.author).toBeTruthy()
  expect(comment.item.comment.author).not.toContain(':')
  expect(comment.sectionLabel).toMatch(/^Comment · .+ · \d{4}-\d{2}-\d{2}$/)
  expect(result.hits.some((hit: { item?: { id?: string } }) => hit.item?.id === seeded.itemId)).toBe(true)
  const walrus = JSON.parse(await runCate(page, terminal, 'workspace', 'search', 'walrus', '--json'))
  expect(walrus.hits.some((hit: { item?: { id?: string } }) => hit.item?.id === seeded.privateCardId)).toBe(false)
  expect(walrus.hits.some((hit: { path: string }) => hit.path.endsWith('notes.txt'))).toBe(true)
  expect(walrus.hits.some((hit: { path: string }) => hit.path.includes('board.yaml') && !('item' in hit))).toBe(false)
})

const overlay = () => page.getByTestId('workspace-search-overlay')
const rows = () => overlay().locator('[data-testid="search-document"]')
async function search(query: string, mode: 'ranked' | 'text' = 'ranked'): Promise<void> {
  await page.evaluate(q => window.__cateE2E!.openWorkspaceSearch(q), query)
  await overlay().getByRole('button', { name: mode === 'text' ? 'Text mode' : 'Ranked mode' }).click()
  await overlay().locator('[data-search-query]').press('Enter')
  await expect(overlay().getByTestId('search-status')).not.toContainText('Searching')
}
const panelsOf = (type: string) => page.evaluate(t => window.__cateE2E!.panelIdsOfType(t), type)

test('T-E-002 ranked results show boards, cards, maps and map items among files, and a kind narrows them', { annotation: { type: 'covers', description: 'T-E-004' } }, async () => {
  await seed()
  await search('walrus')
  await expect(rows().filter({ has: page.locator('.ws-filename', { hasText: 'Call the walrus vendor' }) })).toHaveAttribute('data-item-kind', 'card')
  await expect(overlay().locator('[data-item-kind="board"] .ws-filename')).toHaveText('Quarter planning')
  await expect(overlay().locator('[data-item-kind="map"] .ws-filename')).toHaveText('Supplier map')
  await expect(overlay().locator('[data-item-kind="mapItem"] .ws-location')).toHaveText('Supplier map › Contracts')
  await expect(rows().filter({ has: page.locator('.ws-filename', { hasText: 'notes.txt' }) })).toHaveCount(1)
  await expect(overlay().locator('[data-item-kind="card"] .ws-filename', { hasText: 'Private walrus plan' })).toHaveCount(1)
  await expect(overlay().getByTestId('search-kinds')).toBeVisible()
  await overlay().locator('[data-kind="board"]').click()
  // The chip is checked once the narrowed results are shown (SearchStatus.tsx, resultSession).
  await expect(overlay().locator('[data-kind="board"]')).toHaveAttribute('aria-checked', 'true')
  await expect(overlay().locator('[data-item-kind="card"]').first()).toBeVisible()
  await expect(rows().filter({ has: page.locator('.ws-filename', { hasText: 'notes.txt' }) })).toHaveCount(0)
  await expect(overlay().locator('[data-item-kind="mapItem"]')).toHaveCount(0)
  // A comment match says whose comment it is.
  await search('narwhal')
  await expect(overlay().locator('[data-item-kind="card"] .ws-chip').first()).toContainText('Comment · ')
})

test('T-E-003 text mode shows a card with its matching part', async () => {
  await seed()
  await search('renewal date', 'text')
  const group = overlay().locator('[data-testid="search-file"][data-item-kind="card"]')
  await expect(group).toContainText('Call the walrus vendor')
  await expect(group).toContainText('Quarter planning › To-do')
  await expect(overlay().locator('[data-testid="search-line"]').filter({ hasText: 'Description' })).toHaveCount(1)
})

test('T-E-005 a card opens with its board, selected with details open; reopening reuses the panel; a comment is brought into view on a board and a map', { annotation: { type: 'covers', description: 'T-E-007' } }, async () => {
  const seeded = await seed()
  expect(await panelsOf('kanban')).toEqual([])
  await search('walrus vendor')
  await overlay().locator('[data-item-kind="card"] .ws-headline').filter({ hasText: 'Call the walrus vendor' }).dblclick()
  await expect(overlay()).toHaveCount(0)
  await expect(page.locator(`[data-card-id="${seeded.cardId}"]`).first()).toHaveAttribute('data-selected', 'true')
  await expect(page.getByRole('complementary', { name: 'Card details' })).toBeVisible()
  expect(await panelsOf('kanban')).toHaveLength(1)
  await search('narwhal')
  await overlay().locator('[data-item-kind="card"] .ws-headline').dblclick()
  await expect(page.locator('[data-comment-index="30"][data-comment-focused]')).toBeInViewport()
  expect(await panelsOf('kanban')).toHaveLength(1)
  await search('narwhal')
  await overlay().locator('[data-item-kind="mapItem"] .ws-headline').dblclick()
  await expect(page.getByRole('complementary', { name: 'Node details' })).toBeVisible()
  await expect(page.locator(`[data-node-id="${seeded.itemId}"]`).first()).toHaveAttribute('aria-selected', 'true')
  await expect(page.locator('[data-comment-index="0"][data-comment-focused]')).toBeVisible()
})

test('T-E-006 with no canvas, a map item opens the map as a tab with the item revealed', async () => {
  const seeded = await seed()
  // A tab first, so closing the canvas leaves the window tabs-only.
  await search('plain file')
  await overlay().locator('[data-testid="search-document"]').first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Open in new tab' }).click()
  await app.evaluate(({ ipcMain }) => { ipcMain.removeHandler('dialog:confirmCloseCanvas'); ipcMain.handle('dialog:confirmCloseCanvas', () => 'close') })
  for (const canvas of await panelsOf('canvas')) await page.evaluate(id => window.__cateE2E!.closePanel(id), canvas)
  await expect.poll(() => panelsOf('canvas')).toEqual([])
  await search('acme')
  await overlay().locator('[data-item-kind="mapItem"] .ws-headline').dblclick()
  await expect.poll(() => panelsOf('map')).toHaveLength(1)
  const [mapPanel] = await panelsOf('map')
  expect((await page.evaluate(id => window.__cateE2E!.panelLocation(id), mapPanel))?.kind).toBe('dock')
  await expect(page.locator(`[data-node-id="${seeded.itemId}"]`).first()).toHaveAttribute('aria-selected', 'true')
})
