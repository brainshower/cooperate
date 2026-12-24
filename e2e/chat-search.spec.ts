// Chat Search — chats found by the CLI and in the workspace search overlay, opened at the message, hidden from agents when private or switched off — Phase 18, stage 1-search (REQ-001, REQ-002, REQ-007–REQ-009, REQ-012–REQ-017)
// Test Plan: chat-search §4.3–§4.5
// Chats are written to .cooperate/chats.json with their transcripts before the workspace
// opens, so they exist without starting the agent. The CLI runs in the seeded terminal (an agent caller); the overlay is the
// person's search. Native menus are answered in main (chooseFromNextMenu). Result rows
// are read through the overlay's slot classes (.ws-filename, .ws-chip, .ws-headline),
// which have no role or name.

import { test, expect } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { launchApp, closeApp, seedTerminal } from './fixtures/electron-app'
import { readyTerminal, runCate } from './fixtures/workspace-cli-terminal'
import { braveSearch, lines, reply, SESSIONS_DIR, user } from '../src/runtime/workspaceSearch/chatTranscripts.test-support'

let app: ElectronApplication
let page: Page
let workspace: string

interface SeedChat { id: string; title: string; entries: Record<string, unknown>[]; private?: boolean }
const CHATS: SeedChat[] = [
  { id: 'chat-vendor', title: 'Vendor renewal options', entries: [
    user('Which zebra quote holds its price longest?', '2026-10-31T10:00:00.000Z', 'u1000001'),
    reply('Acme keeps the walrus price until March.', '2026-10-31T10:01:00.000Z', 'a1000001'),
    ...braveSearch('call_fly', 'hosting', [{ title: 'Fly.io hosting plans', url: 'https://fly.io/docs/about/pricing' }]),
  ] },
  { id: 'chat-budget', title: 'Draft the budget', entries: [user('Add the zebra contract to next year', '2026-11-04T09:00:00.000Z', 'u2000001')] },
  { id: 'chat-secret', title: 'Contract call notes', private: true, entries: [user('The okapi deal is confidential', '2026-11-03T09:00:00.000Z', 'u3000001')] },
]

function writeChats(root: string): void {
  mkdirSync(path.join(root, SESSIONS_DIR), { recursive: true })
  const chats = CHATS.map((chat, index) => {
    const sessionFile = path.join(root, SESSIONS_DIR, `${chat.id}.jsonl`)
    writeFileSync(sessionFile, lines(chat.entries))
    return { id: chat.id, title: chat.title, createdAt: 1, updatedAt: 2 + index, sessionFile, ...(chat.private ? { private: true } : {}) }
  })
  writeFileSync(path.join(root, '.cooperate', 'chats.json'), JSON.stringify({ version: 1, chats }))
}

test.beforeEach(async () => {
  workspace = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'cate-chat-search-e2e-')))
  mkdirSync(path.join(workspace, '.cooperate'), { recursive: true })
  writeFileSync(path.join(workspace, 'notes.txt'), 'zebra notes in a plain file\n')
  writeChats(workspace)
  ;({ electronApp: app, mainWindow: page } = await launchApp({ env: { CATE_E2E_AGENT_SHELL: '1', CATE_E2E_SHELL_OBSERVE: '1', ZDOTDIR: '/tmp/emptyzdot' } }))
  const opened = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), workspace)
  await page.getByRole('button', { name: 'Trust and open' }).click()
  expect(await opened).toBe(true)
})

test.afterEach(async () => { await closeApp(app); rmSync(workspace, { recursive: true, force: true }) })

test('T-E-001 the CLI finds a chat by what was said, with its chat details, but not a private chat', async () => {
  const terminal = await readyTerminal(page, seedTerminal, { x: 100, y: 100 })
  const result = JSON.parse(await runCate(page, terminal, 'workspace', 'search', 'zebra', '--json'))
  const vendor = result.hits.find((hit: { chat?: { id: string } }) => hit.chat?.id === 'chat-vendor')
  expect(vendor).toMatchObject({ sectionLabel: 'You · 2026-10-31', chat: { title: 'Vendor renewal options', part: 'user', entryId: 'u1000001', author: 'You' } })
  expect(vendor.path).not.toContain('cate-agent')
  expect(result.hits.some((hit: { chat?: { id: string } }) => hit.chat?.id === 'chat-budget')).toBe(true)
  expect(result.hits.some((hit: { path: string }) => hit.path.endsWith('notes.txt'))).toBe(true)
  expect(result.kindCounts).toMatchObject({ file: 1, chat: 2 })
  const web = JSON.parse(await runCate(page, terminal, 'workspace', 'search', 'fly.io', '--json', '--limit', '5'))
  expect(web.hits[0]).toMatchObject({ chat: { id: 'chat-vendor', part: 'webResult', toolCallId: 'call_fly' } })
  const secret = JSON.parse(await runCate(page, terminal, 'workspace', 'search', 'okapi', '--json'))
  expect(secret.hits).toEqual([])
  expect(secret.kindCounts?.chat ?? 0).toBe(0)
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
const chatRow = (title: string) => overlay().locator('[data-item-kind="chat"]').filter({ has: page.locator('.ws-filename', { hasText: title }) })

test('T-E-002 chats show among files with who said it, and the Chats filter narrows to them', async () => {
  await search('zebra')
  await expect(chatRow('Vendor renewal options')).toHaveCount(1)
  await expect(chatRow('Vendor renewal options').locator('.ws-chip').first()).toContainText('You · ')
  await expect(chatRow('Draft the budget')).toHaveCount(1)
  await expect(chatRow('Contract call notes')).toHaveCount(0)
  await expect(rows().filter({ has: page.locator('.ws-filename', { hasText: 'notes.txt' }) })).toHaveCount(1)
  await overlay().locator('[data-kind="chat"]').click()
  await expect(rows().filter({ has: page.locator('.ws-filename', { hasText: 'notes.txt' }) })).toHaveCount(0)
  await expect(overlay().locator('[data-item-kind="chat"]')).toHaveCount(2)
  // The person sees private chats, with the lock.
  await search('okapi')
  await expect(chatRow('Contract call notes').locator('[data-chat-private]')).toHaveCount(1)
})

test('T-E-003 a reply opens its chat at the message; opening again reuses the window', { annotation: { type: 'covers', description: 'T-E-004' } }, async () => {
  await test.step('T-E-003: a reply hit for a closed chat opens an agent window with the reply highlighted', async () => {
    expect(await panelsOf('cateAgent')).toEqual([])
    await search('walrus')
    await chatRow('Vendor renewal options').locator('.ws-headline').dblclick()
    await expect(overlay()).toHaveCount(0)
    await expect.poll(() => panelsOf('cateAgent')).toHaveLength(1)
    await expect(page.locator('[data-entry-id="a1000001"][data-jump-highlight]')).toBeVisible()
  })

  await test.step('T-E-004: a hit in the open chat reuses its window', async () => {
    await search('zebra quote')
    await chatRow('Vendor renewal options').locator('.ws-headline').dblclick()
    await expect(page.locator('[data-entry-id="u1000001"][data-jump-highlight]')).toBeVisible()
    expect(await panelsOf('cateAgent')).toHaveLength(1)
  })
})

test('T-E-005 with no canvas, a chat opens as a tab', async () => {
  await search('plain file')
  await overlay().locator('[data-testid="search-document"]').first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Open in new tab' }).click()
  await app.evaluate(({ ipcMain }) => { ipcMain.removeHandler('dialog:confirmCloseCanvas'); ipcMain.handle('dialog:confirmCloseCanvas', () => 'close') })
  for (const canvas of await panelsOf('canvas')) await page.evaluate(id => window.__cateE2E!.closePanel(id), canvas)
  await expect.poll(() => panelsOf('canvas')).toEqual([])
  await search('walrus')
  await chatRow('Vendor renewal options').locator('.ws-headline').dblclick()
  await expect.poll(() => panelsOf('cateAgent')).toHaveLength(1)
  const [agent] = await panelsOf('cateAgent')
  expect((await page.evaluate(id => window.__cateE2E!.panelLocation(id), agent))?.kind).toBe('dock')
  await expect(page.locator('[data-entry-id="a1000001"][data-jump-highlight]')).toBeVisible()
})

/** Native menus can't be read through the page: pick the item in main. */
async function chooseFromNextMenu(label: string): Promise<void> {
  await app.evaluate(({ Menu }, label) => {
    Menu.prototype.popup = function (this: Electron.Menu, options: Electron.PopupOptions = {}) {
      const item = this.items.find(entry => entry.label === label)
      if (item?.enabled) item.click(item, null as never, {} as never)
      options.callback?.()
    }
  }, label)
}

test('T-E-006 a chat deleted after the search opens nothing and says so', {
  annotation: { type: 'requirement', description: 'REQ-017: When a search hit points to a deleted chat, the app shall show a notice without opening a window.' },
}, async () => {
  const id = await page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
  const before = await page.evaluate(id => window.electronAPI.workspaceSearch(id, { query: 'budget' }), id)
  expect(before.hits.some(hit => hit.chat?.id === 'chat-budget')).toBe(true)

  await test.step('Confirm deletion after collecting the results', async () => {
    await chooseFromNextMenu('Delete…')
    const row = page.getByTestId('chat-row-chat-budget')
    await row.click({ button: 'right' })
    await page.getByTestId('confirm-action').click()
    await expect(row).toHaveCount(0)
  })

  await test.step('Open the stale result', async () => {
    await page.evaluate(({ results }) => window.__cateE2E!.openWorkspaceSearch('budget', results), { results: before })
    await page.getByTestId('search-document').filter({ hasText: 'Draft the budget' }).getByTestId('search-headline').dblclick()
    await expect(page.getByTestId('search-notice')).toHaveText('This chat no longer exists.')
    expect(await panelsOf('cateAgent')).toStrictEqual([])
  })
})

test('T-E-007 Make private from the sidebar shows the lock and hides the chat from the CLI', async () => {
  await chooseFromNextMenu('Make private')
  await page.locator('[data-chat-row="chat-budget"]').click({ button: 'right' })
  await expect(page.locator('[data-chat-row="chat-budget"] [data-chat-private]')).toHaveCount(1)
  const saved = () => (JSON.parse(readFileSync(path.join(workspace, '.cooperate', 'chats.json'), 'utf8')) as { chats: { id: string; private?: boolean }[] }).chats.find(chat => chat.id === 'chat-budget')?.private
  await expect.poll(saved).toBe(true)
  const terminal = await readyTerminal(page, seedTerminal, { x: 100, y: 100 })
  const result = JSON.parse(await runCate(page, terminal, 'workspace', 'search', 'zebra', '--json'))
  expect(result.hits.some((hit: { chat?: { id: string } }) => hit.chat?.id === 'chat-budget')).toBe(false)
  expect(result.hits.some((hit: { chat?: { id: string } }) => hit.chat?.id === 'chat-vendor')).toBe(true)
})

test('T-E-008 turning off Agents can search past chats hides chats from the CLI, and the person still finds them', async () => {
  await test.step('the person turns off Agents can search past chats in the workspace settings', async () => {
    await page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'workspace', workspaceId: window.__cateE2E!.selectedWorkspaceId(), section: 'chats' }))
    const toggle = page.getByRole('switch', { name: 'Agents can search past chats', exact: true })
    await expect(toggle).toHaveAttribute('aria-checked', 'true')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
    const file = path.join(workspace, '.cooperate', 'workspace-config.json')
    await expect.poll(async () => JSON.parse(await readFile(file, 'utf8').catch(() => '{}')).chats).toEqual({ agentSearch: false })
    await page.evaluate(() => window.__cateE2E!.closeSettings())
  })

  await test.step('the CLI, an agent caller, finds no chats', async () => {
    const terminal = await readyTerminal(page, seedTerminal, { x: 100, y: 100 })
    const result = JSON.parse(await runCate(page, terminal, 'workspace', 'search', 'zebra', '--json'))
    expect(result.hits.some((hit: { chat?: unknown }) => hit.chat)).toBe(false)
    expect(result.kindCounts.chat).toBe(0)
  })

  await test.step('the person still finds both chats in the workspace search', async () => {
    await search('zebra')
    await expect(overlay().locator('[data-item-kind="chat"]')).toHaveCount(2)
  })
})
