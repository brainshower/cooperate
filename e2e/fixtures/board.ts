import { expect } from '@playwright/test'
import type { ElectronApplication, Locator, Page } from 'playwright'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parse } from 'yaml'
import type { Actor } from '../../src/shared/types'
import type { BoardConfig, BoardHistoryEvent, BoardMutationResult, BoardRecord, CardFrontmatter, CardRecord } from '../../src/shared/boards'
import { bringNodeIntoView, closeApp, launchApp, removeTempFolders } from './electron-app'
import { cate, readyActorTerminal, runCate, runInCateTerminal } from './workspace-cli-terminal'
import { makeTestTemp } from '../../src/test/testTempFolder'

export interface DiskCard { fields: CardFrontmatter; filename: string; text: string; mtimeMs: number }
export function readBoardFolder(folder: string): { board: BoardConfig; cards: DiskCard[]; history: BoardHistoryEvent[] } {
  const names = readdirSync(folder).filter(name => name.endsWith('.card.md'))
  if (existsSync(path.join(folder, 'archived'))) names.push(...readdirSync(path.join(folder, 'archived')).filter(name => name.endsWith('.card.md')).map(name => `archived/${name}`))
  const cards = names.flatMap(filename => {
    try {
      const file = path.join(folder, filename); const text = readFileSync(file, 'utf8')
      const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)
      expect(match, `card frontmatter: ${filename}`).not.toBeNull()
      return [{ fields: parse(match![1]) as CardFrontmatter, filename, text, mtimeMs: statSync(file).mtimeMs }]
    } catch (error) {
      // Polls may enumerate just before the real store renames a card. The next
      // read observes its new name; all other I/O/parse failures remain errors.
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  })
  const historyFolder = path.join(folder, '.history')
  const history = existsSync(historyFolder) ? readdirSync(historyFolder).filter(name => name.endsWith('.jsonl')).sort().flatMap(name => readFileSync(path.join(historyFolder, name), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as BoardHistoryEvent)) : []
  return { board: parse(readFileSync(path.join(folder, 'board.yaml'), 'utf8')) as BoardConfig, cards, history }
}
/** Show the sidebar with its chat list and the Windows section open. The
 *  old Agents / History tree is gone (phase 3): chats and workers are rows in
 *  the chat list, and windows are in the Windows section. */
export async function expandWorkspaceTree(page: Page): Promise<void> {
  await page.evaluate(() => { window.__cateE2E!.setSidebarHidden('left', false); window.__cateE2E!.showNavSection('windows') })
  await expect(page.locator('[data-nav-chats]')).toBeVisible()
  const windows = page.locator('[data-nav-section-body="windows"]')
  await expect(windows).toBeVisible()
  for (const toggle of await windows.getByRole('button', { name: 'Expand canvas', exact: true }).all()) await toggle.click()
}
export interface BoardFixture {
  app: ElectronApplication; page: Page; workspace: string; userData: string; terminal: string; actor: Actor
  terminalActor(name?: string): Promise<{ terminal: string; actor: Actor }>
  create(name?: string, extra?: string[]): Promise<BoardRecord>
  add(board: string, title: string, extra?: string[]): Promise<CardRecord>
  boardPanel(): Locator
  showPanel(): Promise<{ nodeId: string; panelId: string }>
  close(): Promise<void>
}
/** Open a human-owned board while letting this fixture's terminal agent contribute. */
export async function createHumanBoard(f: BoardFixture, name: string): Promise<BoardRecord> {
  const result = await f.page.evaluate(title => window.electronAPI.boardOp({
    workspaceId: window.__cateE2E!.selectedWorkspaceId()!, operation: 'create',
    args: { name: title, visibility: 'workspace' },
  }), name) as BoardMutationResult
  expect(result.ok).toBe(true)
  const board = result.board!
  const invitation = await f.page.evaluate(({ board, actor }) => window.electronAPI.boardOp({
    workspaceId: window.__cateE2E!.selectedWorkspaceId()!, operation: 'invite',
    args: { board, actor },
  }), { board: board.id, actor: f.actor.id })
  expect(invitation).toMatchObject({ ok: true })
  await runCate(f.page, f.terminal, 'board', 'open', path.join(f.workspace, board.path))
  return board
}

export async function launchBoardFixture(options: Pick<NonNullable<Parameters<typeof launchApp>[0]>, 'env' | 'chromiumArgs'> = {}): Promise<BoardFixture> {
  const userData = makeTestTemp('kanban-userdata-')
  const workspace = realpathSync(makeTestTemp('kanban-workspace-'))
  const bin = path.join(workspace, '.e2e-bin'); mkdirSync(bin)
  writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nexec /bin/sh -i\n'); chmodSync(path.join(bin, 'claude'), 0o755)
  const { electronApp: app, mainWindow: page } = await launchApp({ chromiumArgs: options.chromiumArgs, userDataDir: userData, env: { ...options.env, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`, ZDOTDIR: '/tmp/emptyzdot', CATE_E2E_AGENT_SHELL: '1', PI_OFFLINE: '1' } })
  const close = async () => { await closeApp(app); removeTempFolders(userData, workspace) }
  try {
    const native = await app.browserWindow(page); await native.evaluate(win => win.setBounds({ width: 1600, height: 1000 }))
    await expect.poll(() => page.evaluate(() => window.electronAPI.runtimeLocalStatus()), { timeout: 60_000 }).toMatchObject({ phase: 'connected' })
    const opened = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), workspace)
    await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 10_000 }).catch(() => undefined); expect(await opened).toBe(true)
    let terminalCount = 0
    async function terminalActor(name?: string) {
      const terminal = await readyActorTerminal(page, { x: 80, y: 80 + terminalCount++ * 300 })
      if (name) await runCate(page, terminal, 'agent', 'name', name)
      const actor = JSON.parse(await runCate(page, terminal, 'agent', 'whoami', '--json')) as Actor
      return { terminal, actor }
    }
    const { terminal, actor } = await terminalActor('Board Owner')
    const boardPanel = () => page.getByRole('region', { name: 'Board', exact: true })
    async function showPanel() {
      await expect(boardPanel()).toBeVisible({ timeout: 15_000 })
      const nodeId = await boardPanel().evaluate(element => element.closest('[data-node-id]')?.getAttribute('data-node-id'))
      expect(nodeId, 'Board panel is on the canvas').toBeTruthy()
      await page.waitForFunction(id => !!window.__cateE2E?.nodes().find(node => node.id === id)?.panelId, nodeId!, { timeout: 15_000 })
      const panelId = await page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)?.panelId, nodeId!)
      expect(panelId).toBeTruthy(); await bringNodeIntoView(page, nodeId!, { x: 360, y: 150 })
      // Agent-created panels intentionally do not steal focus. A human focuses
      // the canvas node before interacting with its content.
      const overlay = page.locator(`[data-node-id="${nodeId}"] [data-unfocused-overlay]`)
      if (await overlay.count() && await overlay.evaluate(element => getComputedStyle(element).pointerEvents !== 'none')) await overlay.click({ position: { x: 20, y: 20 } })
      return { nodeId: nodeId!, panelId: panelId! }
    }
    return { app, page, workspace, userData, terminal, actor, terminalActor, boardPanel, showPanel, close,
      async create(name = 'Plan', extra = []) { return (JSON.parse(await runCate(page, terminal, 'board', 'create', name, ...extra, '--json')) as { board: BoardRecord }).board },
      async add(board, title, extra = []) { return (JSON.parse(await runCate(page, terminal, 'board', 'add', board, title, ...extra, '--json')) as { card: CardRecord }).card },
    }
  } catch (error) { await close(); throw error }
}
export async function boardFailure(f: BoardFixture, terminal: string, code: string, ...args: string[]) {
  const result = await runInCateTerminal(f.page, terminal, cate('board', ...args))
  expect(result.code, result.output).toBe(1); expect(result.output).toContain(code)
}

/** Seed a viewer sidecar without changing card content or history. */
export function writeBoardReadMarks(folder: string, actor: string, marks: Record<string, number>): void {
  if (!/^[a-z]+:[A-Za-z0-9_-]+$/.test(actor)) throw new Error('Invalid fixture actor')
  const seen = path.join(folder, '.seen')
  mkdirSync(seen, { recursive: true })
  writeFileSync(path.join(seen, `${actor}.json`), JSON.stringify(marks))
}
