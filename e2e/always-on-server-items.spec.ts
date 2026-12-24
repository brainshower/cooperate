// Remote works like local — boards, maps, artifacts and search on a joined screen are the server's, Keep / Move choose the server's folder, and Download… saves a server file here — Phase: 23, sub-phase 4 (REQ-001, REQ-002, REQ-003, REQ-004, REQ-006, REQ-036, REQ-041)
// Test Plans: remote-works-like-local §4.1.1–§4.1.4, §4.1.6, §4.5.16, §4.7.1, map-board-nav-open §2
// Two built copies on this machine (fixtures/server-pair.ts `serverPair`): the server copy
// opens `<server root>/workspace` and the joining copy joins it over the loopback
// (fixtures/remote-connection.ts `connectLoopback`), which gives the joining copy control; the
// server window's sleep offer is answered "Leave it as it is". The agent is a coding-agent
// terminal the server window opens before the join (a plain shell bound to its agent under
// e2e), named with a real `cooperate agent name` before the join; its changes are raw
// first-party COOPERATE_API calls with the endpoint, token and actor token read out of that
// terminal, as its `cooperate` commands send them (typing in the server window is refused
// once it watches). The agent's board or map create opens its panel on the joining copy, as on a
// local workspace; where a test opens the item itself, that panel is closed on the joining copy
// first (harness, arrange), so each open is a new panel. The joining copy opens a board or map from
// its toolbar's Board or Map menu (a native menu, answered in main: fixtures/nativeMenu.ts), and a
// person's changes are
// real clicks and keys in the panel. What the server copy shows is read through its own window
// (its `boardState`, `mapState` and `artifactList` calls, which read its own CoOperate) and
// from the files in its folder. "Within about a second" is a poll that reads every 100 ms and
// gives up 1.5 s after the change was made. The local-only refusals a joined workspace showed
// before the server kept its boards, maps and artifacts are matched by their English text. A watching copy is the joining copy after the server window took control
// back with its control strip's Take control button; the refusal's flash is the strip's nudge
// (`data-nudge`). The window's own guard stops the click; the server's refusal is read by
// sending the add the panel ends in (`boardOp`) from the watching page. Search (T-E-23.4.05)
// is the overlay opened through the harness with the word typed in (as board-map-search.spec.ts);
// the extension note is the notes fixture's (fixtures/extensions.ts), installed and written by
// the agent's `cooperate extension add` and `data` commands in the server window before the
// join. T-E-23.4.06's extension is the server fixture's variant c (fixtures/extensions.ts), installed
// the same way: its page's Open link button opens the link in its Link field (`links.open`); the
// link is put in the field by script (arrange) and the button is a real press (`pressInPanel`).
// T-E-23.4.26's item is a notes-fixture note made by the server window's agent before the join;
// Keep and Move are picked from the Files row's native menu (answered in main; each step reads
// the menu's label for the item it picks, since the stub answers whatever is queued), and the
// folder is made and chosen in CoOperate's folder browser on the joining copy. The artifact is
// kept, then moved from its kept row, so Move… runs on a kept thing. An artifact's browser starts
// in the workspace's `artifacts/` folder when there is one, else at the top: the artifact is kept
// with none (the browser opens at the top), then `artifacts/` is made in the server copy's folder
// (arrange) and Move…'s browser opens in it; the person goes back to the top by its breadcrumb and
// makes the new folder there. Where the server copy keeps them is read from its folder and its own
// artifact list; where the joining copy shows them is its Files section: out of Unfiled, each a
// row whose folder (`data-filepath`) is the one chosen. T-E-23.4.28's Download… and Export HTML… are picked from native menus (the
// tree row's, the editor tab's, the viewer's ⋯), and the joining copy's save dialog is stubbed in
// main to answer with a temporary folder, recording where it was offered (this computer's
// Downloads folder); what is saved is compared with the file in the server copy's folder.
// T-E-23.4.30's terminal is one the joining copy starts in the joined folder (`seedTerminal`): its
// shell runs on the server copy, and its real `cooperate artifact create` / `open` are answered there
// (the server copy issues its CLI); the page is written into the server copy's folder (arrange).
// T-E-23.4.31 and T-E-23.4.32 use such a terminal too (a coding-agent terminal, its agent named, as
// `extension open` needs the caller's identity), for `cooperate artifact open`, `board create` and
// `extension open`; the notes fixture's items are made by the server window's agent before the
// join, and the panels their making opened are closed there (harness), so each open is a new one.
// "No window of the server copy" is Quit and Keep Server Running (the app menu item's own click
// handler); the app serves on, and only the joining copy is read from then on.
// Windows stay off screen (launchApp).
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { connectLoopback } from './fixtures/remote-connection'
import { cate, readyActorTerminal, readyTerminal, runCate, runInCateTerminal } from './fixtures/workspace-cli-terminal'
import { seedTerminal } from './fixtures/electron-app'
import { answerNativeMenus, menuIds, menusShown, pickNextMenuItem } from './fixtures/nativeMenu'
import { readBoardFolder } from './fixtures/board'
import { readMapFiles } from './fixtures/map'
import { createArtifact, frameText, viewer, viewerPanels, type CreatedArtifact } from './fixtures/artifact'
import { cateJson, inPanel, installFromTerminal, panelData, pressInPanel, writeFixtureExtension, type ExtensionFixture } from './fixtures/extensions'
import { fixturePage, openFixturePanel } from './fixtures/server-extensions'
import { test, expect, chooseQuitAndKeepRunning, openWorkspaceFolder, windowCount, type PairCopy, type ServerPair } from './fixtures/server-pair'
import type { BoardRecord } from '../src/shared/boards'
import type { MapRecord } from '../src/shared/maps'
import { BRAND } from '../src/shared/brand'
import { ENV_NAMES } from '../src/shared/processEnvNames'
import { COOPERATE_LINK_SCHEME } from '../src/shared/cooperateLinks'
import { makeTestTemp } from '../src/test/testTempFolder'

/** "Within about a second" (REQ-001 AC2): the poll's limit after the change. */
const ABOUT_A_SECOND = 1_500

/** How often a "within about a second" poll reads: every 100 ms, up to its 1.5 s limit
 *  (Playwright's default gaps grow to 1 s, so a 1.5 s poll would last read at about 0.9 s). */
const READ_EVERY = [100]

/** The local-only refusals a joined workspace showed before the server kept its boards, maps
 *  and artifacts (boards.json `errors.board.localOnly`, `errors.map.localOnly`; panels.json
 *  `artifactService.localWorkspace`). */
const LOCAL_ONLY = /require a local workspace folder|available in local workspaces only/

/** The control strip of a window, or none. */
const strip = (page: Page) => page.locator('[data-control-strip]')

/** The agent's way in: the endpoint, token and actor token its `cooperate` commands send. */
interface AgentApi { api: string; token: string; actorToken: string }

interface Joined { workspace: string; serverWorkspaceId: string; joiningWorkspaceId: string; api: AgentApi }

/** Name the terminal's agent (its first `cooperate` command makes it an actor) and read its way in. */
async function agentApiOf(page: Page, terminal: string): Promise<AgentApi> {
  await runCate(page, terminal, 'agent', 'name', 'Planner')
  const { output } = await runInCateTerminal(page, terminal, `printf '%s|%s|%s\\n' "$${ENV_NAMES.API}" "$${ENV_NAMES.TOKEN}" "$${ENV_NAMES.ACTOR_TOKEN}"`)
  const match = /(http:\/\/127\.0\.0\.1:\d+)\|(\S+)\|(\S+)/.exec(output)
  // Deliberately not printing the output: it carries the tokens.
  expect(match, 'the terminal has the agent\'s endpoint, token and actor token').not.toBeNull()
  return { api: match![1], token: match![2], actorToken: match![3] }
}

/** The server window opens the folder and an agent terminal (the agent's way in), then the
 *  joining copy joins it, taking control. */
async function joinWithAgent({ server, joining }: ServerPair, beforeJoin?: (terminal: string) => Promise<void>): Promise<Joined> {
  const workspace = path.join(server.root, 'workspace')
  await openWorkspaceFolder(server, workspace)
  const serverWorkspaceId = await server.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId()!)
  const terminal = await readyActorTerminal(server.page, { x: 120, y: 120 })
  const api = await agentApiOf(server.page, terminal)
  await beforeJoin?.(terminal)
  const { workspaceId: joiningWorkspaceId } = await connectLoopback(joining.page, workspace)
  await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
  await expect(strip(server.page)).toBeVisible({ timeout: 15_000 })
  await answerNativeMenus(joining.app)
  return { workspace, serverWorkspaceId, joiningWorkspaceId, api }
}

/** The agent's call, sent as its `cooperate` command sends it; it must succeed. */
async function agentCall(api: AgentApi, method: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const response = await fetch(api.api, {
    method: 'POST',
    headers: { Authorization: `Bearer ${api.token}`, 'Content-Type': 'application/json', [BRAND.pinned.actorHeader]: api.actorToken },
    body: JSON.stringify({ method, args }),
  })
  const result = (await response.json() as { result?: Record<string, unknown> }).result
  expect(result !== undefined && !('error' in result) && result.ok !== false, `${method} answered ${response.status} ${JSON.stringify(result)}`).toBe(true)
  return result!
}

/** Pick `itemId` from the toolbar's `tool` menu (Board or Map) of `copy`'s window, and place
 *  the panel at the first spot offered (the canvas has the agent's terminal, so it asks). */
async function openFromToolbar(copy: PairCopy, tool: 'Board' | 'Map', itemId: string): Promise<void> {
  await pickNextMenuItem(copy.app, itemId)
  await copy.page.getByRole('button', { name: tool, exact: true }).first().click()
  await expect(copy.page.getByText('Pick a spot', { exact: false })).toBeVisible({ timeout: 15_000 })
  await copy.page.keyboard.press('1')
}

/** Card titles of `boardId` as the server window reads them from its own CoOperate. */
function serverCardTitles(server: PairCopy, workspaceId: string, boardId: string): Promise<string[]> {
  return server.page.evaluate(async ({ workspaceId, boardId }) => {
    const state = await window.electronAPI.boardState({ workspaceId })
    return (state.boards.find(entry => entry.board.id === boardId)?.columns ?? []).flatMap(column => column.cards.map(card => card.title)).sort()
  }, { workspaceId, boardId })
}

/** The ids of the `type` panels (`kanban`, `map`) `copy`'s window shows. */
function panelsOfType(copy: PairCopy, type: 'kanban' | 'map'): Promise<string[]> {
  return copy.page.evaluate(kind => window.__cateE2E!.panelIdsOfType(kind), type)
}

/** The agent's create opened a `type` panel on the joining copy: wait for it, close it there (the
 *  joining copy is in control) and wait until neither copy shows one, so the next open is a new panel. */
async function closeAgentOpened({ server, joining }: ServerPair, type: 'kanban' | 'map'): Promise<void> {
  await test.step(`the joining copy closes the ${type} panel the agent's create opened`, async () => {
    await expect.poll(() => panelsOfType(joining, type), { message: 'the agent\'s create opened its panel on the joining copy', timeout: 15_000 }).toHaveLength(1)
    for (const panelId of await panelsOfType(joining, type)) await joining.page.evaluate(id => window.__cateE2E!.closePanel(id), panelId)
    await expect.poll(() => panelsOfType(joining, type)).toEqual([])
    await expect.poll(() => panelsOfType(server, type)).toEqual([])
  }, { box: true })
}

/** The agent makes a board with one card in it; the panel its create opened is closed and the
 *  joining copy opens the board from its toolbar. */
async function openAgentBoard(pair: ServerPair, joined: Joined): Promise<BoardRecord> {
  const { board } = await agentCall(joined.api, 'cate.board.create', { name: 'Launch plan', visibility: 'workspace' }) as { board: BoardRecord }
  await agentCall(joined.api, 'cate.board.add', { board: board.id, title: 'Alpha' })
  await closeAgentOpened(pair, 'kanban')
  await openFromToolbar(pair.joining, 'Board', `tool:board:existing:${board.id}`)
  return board
}

const boardPanel = (page: Page) => page.getByRole('region', { name: 'Board', exact: true })
const todoColumn = (page: Page) => boardPanel(page).getByRole('region', { name: 'To-do', exact: true })

test('T-E-23.4.01 the joining copy opens a board made on the server copy and adds a card: the server copy has it within about a second, and the agent\'s change on the server shows on the joining copy', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const joined = await joinWithAgent(serverPair)
  const { server, joining } = serverPair
  let board: BoardRecord | undefined

  await test.step('the agent makes a board on the server: it opens on the joining copy, as on a local workspace, with the server\'s card', async () => {
    ({ board } = await agentCall(joined.api, 'cate.board.create', { name: 'Launch plan', visibility: 'workspace' }) as { board: BoardRecord })
    await agentCall(joined.api, 'cate.board.add', { board: board.id, title: 'Alpha' })
    await expect(todoColumn(joining.page).getByRole('button', { name: 'Alpha', exact: true })).toBeVisible({ timeout: 15_000 })
    await expect.poll(() => panelsOfType(joining, 'kanban'), { message: 'one board panel on the joining copy' }).toHaveLength(1)
  })

  await test.step('the person opens the agent\'s board from the joining copy\'s toolbar: a new panel shows the server\'s card, not the local-only refusal', async () => {
    await closeAgentOpened(serverPair, 'kanban')
    await openFromToolbar(joining, 'Board', `tool:board:existing:${board!.id}`)
    await expect(todoColumn(joining.page).getByRole('button', { name: 'Alpha', exact: true })).toBeVisible({ timeout: 15_000 })
    await expect.poll(() => panelsOfType(joining, 'kanban'), { message: 'the toolbar opened one board panel' }).toHaveLength(1)
    await expect(joining.page.getByText(LOCAL_ONLY)).toHaveCount(0)
  })

  await test.step('the person adds a card on the joining copy: the server copy has it within about a second, in its own folder', async () => {
    await todoColumn(joining.page).getByRole('button', { name: 'Add a card after Alpha in To-do', exact: true }).click()
    const composer = todoColumn(joining.page).getByRole('textbox', { name: 'New card in To-do', exact: true })
    await composer.fill('From the joining copy')
    await composer.press('Enter')
    await expect.poll(() => serverCardTitles(server, joined.serverWorkspaceId, board!.id), { message: 'the server window reads the new card', timeout: ABOUT_A_SECOND, intervals: READ_EVERY })
      .toEqual(['Alpha', 'From the joining copy'])
    expect(readBoardFolder(path.join(joined.workspace, board!.path)).cards.map(card => card.fields.title).sort()).toEqual(['Alpha', 'From the joining copy'])
  })

  await test.step('the agent adds a card on the server: the joining copy\'s open board shows it', async () => {
    await agentCall(joined.api, 'cate.board.add', { board: board!.id, title: 'From the agent' })
    await expect(todoColumn(joining.page).getByRole('button', { name: 'From the agent', exact: true })).toBeVisible({ timeout: 5_000 })
  })
})

test('T-E-23.4.02 a watching copy\'s board change is refused with the flash, and nothing changes on the server', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const joined = await joinWithAgent(serverPair)
  const { server, joining } = serverPair
  const board = await openAgentBoard(serverPair, joined)
  await expect(todoColumn(joining.page).getByRole('button', { name: 'Alpha', exact: true })).toBeVisible({ timeout: 15_000 })

  await test.step('the server window takes control: the joining copy is watching', async () => {
    await strip(server.page).getByRole('button', { name: 'Take control' }).click()
    await expect(strip(joining.page).getByRole('button', { name: 'Take control' })).toBeVisible({ timeout: 5_000 })
  })

  await test.step('the person on the watching copy adds a card: the strip flashes and the server keeps its one card', async () => {
    await todoColumn(joining.page).getByRole('button', { name: 'Add a card after Alpha in To-do', exact: true }).click()
    await expect(strip(joining.page)).toHaveAttribute('data-nudge', '')
    await expect(todoColumn(joining.page).getByRole('textbox', { name: 'New card in To-do', exact: true }), 'the click opened nothing to type into').toHaveCount(0)
    // Past the window's own guard, the server refuses the change too: the request the panel's
    // add ends in, sent from the watching page, comes back not in control.
    const sent = await joining.page.evaluate(({ workspaceId, board }) => window.electronAPI.boardOp({ workspaceId, operation: 'add', args: { board, title: 'Sent from the watching copy' } } as never), { workspaceId: joined.joiningWorkspaceId, board: board.id })
    expect(sent, 'the server refuses the watching copy\'s add').toMatchObject({ ok: false, code: 'not-in-control' })
    // The agent's card, sent after the person's, reaches the server: the person's never did.
    await agentCall(joined.api, 'cate.board.add', { board: board.id, title: 'From the agent' })
    await expect.poll(() => serverCardTitles(server, joined.serverWorkspaceId, board.id)).toEqual(['Alpha', 'From the agent'])
    expect(readBoardFolder(path.join(joined.workspace, board.path)).cards.map(card => card.fields.title).sort()).toEqual(['Alpha', 'From the agent'])
  })
})

/** Node titles of `mapId` as the server window reads them from its own CoOperate. */
function serverNodeTitles(server: PairCopy, workspaceId: string, mapId: string): Promise<string[]> {
  return server.page.evaluate(async ({ workspaceId, mapId }) => {
    const state = await window.electronAPI.mapState({ workspaceId })
    return (state.maps[mapId]?.nodes ?? []).map(node => node.title).sort()
  }, { workspaceId, mapId })
}

const mapPanel = (page: Page) => page.getByRole('region', { name: 'Map', exact: true })
/** A node's face in the map panel, by its exact title. */
const nodeFace = (page: Page, title: string) => mapPanel(page).locator('[data-node-face]')
  .filter({ has: page.locator('[data-node-title]', { hasText: new RegExp(`^${title}$`) }) })

test('T-E-23.4.03 the joining copy opens a map made on the server copy and adds a node: the server copy has it, and the agent\'s change on the server shows on the joining copy', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const joined = await joinWithAgent(serverPair)
  const { server, joining } = serverPair
  let map: MapRecord | undefined

  await test.step('the agent makes a map on the server: it opens on the joining copy, as on a local workspace, with the server\'s node', async () => {
    ({ map } = await agentCall(joined.api, 'cate.map.create', { name: 'Research map', visibility: 'workspace' }) as { map: MapRecord })
    await agentCall(joined.api, 'cate.map.add', { map: map.id, parent: 'root', title: 'Alpha' })
    await expect(nodeFace(joining.page, 'Alpha')).toBeVisible({ timeout: 15_000 })
    await expect.poll(() => panelsOfType(joining, 'map'), { message: 'one map panel on the joining copy' }).toHaveLength(1)
  })

  await test.step('the person opens the agent\'s map from the joining copy\'s toolbar: a new panel shows the server\'s node, not the local-only refusal', async () => {
    await closeAgentOpened(serverPair, 'map')
    await openFromToolbar(joining, 'Map', `tool:map:existing:${map!.id}`)
    await expect(nodeFace(joining.page, 'Alpha')).toBeVisible({ timeout: 15_000 })
    await expect.poll(() => panelsOfType(joining, 'map'), { message: 'the toolbar opened one map panel' }).toHaveLength(1)
    await expect(joining.page.getByText(LOCAL_ONLY)).toHaveCount(0)
  })

  await test.step('the person adds a node on the joining copy: the server copy has it, in its own folder', async () => {
    await nodeFace(joining.page, 'Alpha').getByRole('button', { name: 'Add a sibling of Alpha' }).click()
    const composer = mapPanel(joining.page).getByRole('textbox', { name: 'New node title' })
    await composer.fill('From the joining copy')
    await composer.press('Enter')
    await expect.poll(() => serverNodeTitles(server, joined.serverWorkspaceId, map!.id), { message: 'the server window reads the new node', timeout: ABOUT_A_SECOND, intervals: READ_EVERY })
      .toEqual(['Alpha', 'From the joining copy'])
    expect((await readMapFiles(path.join(joined.workspace, map!.path))).nodes.map(node => node.frontmatter.title).sort()).toEqual(['Alpha', 'From the joining copy'])
  })

  await test.step('the agent adds a node on the server: the joining copy\'s open map shows it', async () => {
    await agentCall(joined.api, 'cate.map.add', { map: map!.id, parent: 'root', title: 'From the agent' })
    await expect(nodeFace(joining.page, 'From the agent')).toBeVisible({ timeout: 5_000 })
  })
})

/** Artifact labels as the server window reads them from its own CoOperate. */
function serverArtifactLabels(server: PairCopy, workspaceId: string): Promise<string[]> {
  return server.page.evaluate(async id => (await window.electronAPI.artifactList(id)).map(item => item.label).sort(), workspaceId)
}

const artifactRow = (page: Page, id: string) => page.locator(`[data-artifact-row="${id}"]`)

/** Show the sidebar's Artifacts section (off until turned on from the Sections menu) and open it. */
async function openArtifactsSection(page: Page): Promise<void> {
  await page.evaluate(() => window.__cateE2E!.setSidebarHidden('left', false))
  await page.locator('[data-nav-sections-menu]').click()
  await page.locator('[data-nav-sections-item="artifacts"]').click()
  const section = page.locator('[data-nav-section="artifacts"]')
  await expect(section).toHaveAttribute('data-open', 'false')
  await page.locator('[data-nav-section-toggle="artifacts"]').click()
  await expect(section).toHaveAttribute('data-open', 'true')
}

test('T-E-23.4.04 the joining copy lists the server\'s artifacts, opens one and renames it: the server copy has the new name, and an artifact the agent makes appears', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const joined = await joinWithAgent(serverPair)
  const { server, joining } = serverPair
  let viewerId = ''
  const made = await agentCall(joined.api, 'cate.artifact.create', { label: 'Launch plan' }) as unknown as CreatedArtifact
  writeFileSync(path.join(joined.workspace, made.file), 'export default function A() { return <h1>Launch plan from the server</h1> }\n')
  // `show` marks what the file holds as the artifact's ready page, as the agent's write does.
  await agentCall(joined.api, 'cate.artifact.show', { artifact: made.id })

  await test.step('the joining copy\'s Artifacts section lists the server\'s artifact', async () => {
    await openArtifactsSection(joining.page)
    await expect(artifactRow(joining.page, made.id).locator('[data-artifact-title]')).toHaveText('Launch plan', { timeout: 15_000 })
  })

  await test.step('a click opens it: its page renders what the server\'s file holds, not the local-only refusal', async () => {
    const before = await viewerPanels(joining.page)
    await artifactRow(joining.page, made.id).click()
    await expect.poll(() => viewerPanels(joining.page), { timeout: 30_000 }).toHaveLength(before.length + 1)
    viewerId = (await viewerPanels(joining.page)).find(id => !before.includes(id))!
    await expect(viewer(joining.page, viewerId).locator('webview'), 'the viewer has a frame').toHaveCount(1, { timeout: 15_000 })
    await expect.poll(() => frameText(joining.app, joining.page, viewerId), { timeout: 30_000 }).toContain('Launch plan from the server')
    await expect(joining.page.getByText(LOCAL_ONLY)).toHaveCount(0)
  })

  await test.step('the person renames it from its row: the server copy has the new name', async () => {
    await pickNextMenuItem(joining.app, 'rename')
    await artifactRow(joining.page, made.id).click({ button: 'right' })
    const field = artifactRow(joining.page, made.id).locator('input[data-artifact-rename]')
    await expect(field).toHaveValue('Launch plan')
    await field.fill('Launch plan, final')
    await field.press('Enter')
    await expect.poll(() => serverArtifactLabels(server, joined.serverWorkspaceId), { message: 'the server window reads the new name', timeout: ABOUT_A_SECOND, intervals: READ_EVERY })
      .toEqual(['Launch plan, final'])
    await expect(artifactRow(joining.page, made.id).locator('[data-artifact-title]')).toHaveText('Launch plan, final')
  })

  await test.step('the agent changes the open artifact on the server: the joining copy\'s open page shows the change', async () => {
    // The person's focus is on the list row, not in the page: a page in use holds a new
    // version behind its update notice (PanelUpdateNotice), which depends on which
    // window has the system's focus. Here the page itself must change.
    await artifactRow(joining.page, made.id).focus()
    await expect(artifactRow(joining.page, made.id)).toBeFocused()
    writeFileSync(path.join(joined.workspace, made.file), 'export default function A() { return <h1>Launch plan, revised on the server</h1> }\n')
    await agentCall(joined.api, 'cate.artifact.show', { artifact: made.id })
    await expect.poll(() => frameText(joining.app, joining.page, viewerId), { message: 'the open page shows the server\'s change', timeout: 15_000 }).toContain('revised on the server')
  })

  await test.step('the agent makes another artifact on the server: the joining copy lists it', async () => {
    const second = await agentCall(joined.api, 'cate.artifact.create', { label: 'Supplier shortlist' }) as unknown as CreatedArtifact
    await expect(artifactRow(joining.page, second.id).locator('[data-artifact-title]')).toHaveText('Supplier shortlist', { timeout: 5_000 })
  })
})

test('T-E-23.4.30 `cooperate artifact open` in a terminal of the joining copy opens the viewer on the joining copy, and the server copy\'s window shows it too', async ({ serverPair }) => {
  test.setTimeout(180_000)
  // Arrange: the server window shows the folder; the joining copy joins it (in control) and
  // starts a terminal there, whose shell and `cooperate` run on the server copy.
  const joined = await joinWithAgent(serverPair)
  const { server, joining } = serverPair
  const terminal = await readyTerminal(joining.page, seedTerminal, { x: 620, y: 220 })
  const made = await createArtifact(joining.page, terminal, 'Launch notes', '--kind', 'html')
  writeFileSync(path.join(joined.workspace, made.file), '<h1>Opened from the joined terminal</h1>\n')
  const before = await viewerPanels(joining.page)
  const serverBefore = await viewerPanels(server.page)
  let viewerId = ''

  await test.step('the person runs `cooperate artifact open` in that terminal: the CLI says it opened', async () => {
    const opened = await runInCateTerminal(joining.page, terminal, cate('artifact', 'open', made.id), 30_000)
    expect(opened.code, opened.output).toBe(0)
    expect(opened.output).toContain('"opened":true')
  })

  await test.step('a viewer of that artifact opens on the joining copy and shows its page', async () => {
    await expect.poll(() => viewerPanels(joining.page), { message: 'a new viewer on the joining copy', timeout: 15_000 }).toHaveLength(before.length + 1)
    viewerId = (await viewerPanels(joining.page)).find(id => !before.includes(id))!
    await expect.poll(() => frameText(joining.app, joining.page, viewerId), { timeout: 30_000 }).toContain('Opened from the joined terminal')
  })

  await test.step('the server copy\'s window shows the same viewer, as it shows any panel of the shared layout', async () => {
    await expect.poll(() => viewerPanels(server.page), { timeout: 15_000 }).toEqual([...serverBefore, viewerId])
  })
})

/** Before the join, the server window's agent installs the notes fixture and makes `names` items;
 *  making one opens its panel there, which is closed again, so a later open makes a new panel. */
async function makeNotesItems(server: PairCopy, terminal: string, ...names: string[]): Promise<string[]> {
  return test.step(`the server window's agent makes the notes items ${names.join(', ')}`, async () => {
    const fixture = { page: server.page, app: server.app, home: server.home, terminal } as unknown as ExtensionFixture
    await installFromTerminal(fixture, writeFixtureExtension(server.home, 'notes-fixture'))
    const ids: string[] = []
    for (const name of names) ids.push((await cateJson<{ item: { id: string } }>(fixture, terminal, 'data', 'new', 'notes-fixture', name)).item.id)
    for (const panelId of await server.page.evaluate(() => window.__cateE2E!.panelIdsOfType('extension'))) await server.page.evaluate(id => window.__cateE2E!.closePanel(id), panelId)
    await expect.poll(() => server.page.evaluate(() => window.__cateE2E!.panelIdsOfType('extension'))).toEqual([])
    return ids
  }, { box: true })
}

/** A coding-agent terminal the joining copy starts in the joined folder (its shell and `cooperate`
 *  run on the server copy), its agent named: `extension open` needs the caller's identity. */
async function namedAgentTerminal(joining: PairCopy): Promise<string> {
  return test.step('the joining copy starts an agent terminal in the joined folder and names its agent', async () => {
    const terminal = await readyActorTerminal(joining.page, { x: 620, y: 220 })
    await runCate(joining.page, terminal, 'agent', 'name', 'Builder')
    return terminal
  }, { box: true })
}

/** The item each extension panel of `copy`'s window shows (its page's `data-item`). */
async function itemsShown(copy: PairCopy): Promise<string[]> {
  const panels = await copy.page.evaluate(() => window.__cateE2E!.panelIdsOfType('extension'))
  return Promise.all(panels.map(async panelId => (await panelData(copy.app, copy.page, panelId))?.item ?? ''))
}

test('T-E-23.4.31 with no window of the server copy open, `cooperate artifact open`, `board create` and `extension open` in the joining copy\'s terminal each open their panel on the joining copy', async ({ serverPair }) => {
  test.setTimeout(240_000)
  const { server, joining } = serverPair
  // Arrange: the server window's agent makes a notes item; the joining copy joins (in control) and
  // starts an agent terminal in the folder, and makes an artifact with its page; then the server copy's
  // person chooses Quit and Keep Server Running: the app serves on with no window.
  let itemId = ''
  const joined = await joinWithAgent(serverPair, async agentTerminal => { [itemId] = await makeNotesItems(server, agentTerminal, 'Supplier notes') })
  const terminal = await namedAgentTerminal(joining)
  const made = await createArtifact(joining.page, terminal, 'Launch notes', '--kind', 'html')
  writeFileSync(path.join(joined.workspace, made.file), '<h1>Opened with no server window</h1>\n')
  await chooseQuitAndKeepRunning(server)
  await expect.poll(() => windowCount(server), { message: 'every window of the server copy closes' }).toBe(0)

  await test.step('`cooperate artifact open`: the CLI says it opened, and a viewer of it opens on the joining copy, showing its page', async () => {
    const before = await viewerPanels(joining.page)
    const opened = await runInCateTerminal(joining.page, terminal, cate('artifact', 'open', made.id), 30_000)
    expect(opened.code, opened.output).toBe(0)
    expect(opened.output).toContain('"opened":true')
    await expect.poll(() => viewerPanels(joining.page), { message: 'a new viewer on the joining copy', timeout: 15_000 }).toHaveLength(before.length + 1)
    const viewerId = (await viewerPanels(joining.page)).find(id => !before.includes(id))!
    await expect.poll(() => frameText(joining.app, joining.page, viewerId), { timeout: 30_000 }).toContain('Opened with no server window')
  })

  await test.step('`cooperate board create`: the new board opens on the joining copy', async () => {
    const before = await joining.page.evaluate(() => window.__cateE2E!.panelIdsOfType('kanban'))
    const created = await runInCateTerminal(joining.page, terminal, cate('board', 'create', 'Launch plan'), 30_000)
    expect(created.code, created.output).toBe(0)
    // A board panel in the window's workspace is one on its canvas (it may sit outside the part in view).
    await expect.poll(() => joining.page.evaluate(() => window.__cateE2E!.panelIdsOfType('kanban')), { message: 'a new board on the joining copy', timeout: 15_000 }).toHaveLength(before.length + 1)
  })

  await test.step('`cooperate extension open`: the item\'s panel opens on the joining copy and shows that item', async () => {
    const opened = await runInCateTerminal(joining.page, terminal, cate('extension', 'open', itemId), 30_000)
    expect(opened.code, opened.output).toBe(0)
    await expect.poll(() => itemsShown(joining), { message: 'a panel of the item on the joining copy', timeout: 30_000 }).toEqual([itemId])
  })

  // The agent's terminal still runs on the server copy, so the fixture's quit would stop at today's
  // confirm: answer it with Quit, as the person would.
  await server.app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
  })
})

test('T-E-23.4.32 `cooperate extension open` in the joining copy\'s terminal opens the item\'s panel on the joining copy while it is in control, and the server copy\'s window shows it too', async ({ serverPair }) => {
  test.setTimeout(240_000)
  const { server, joining } = serverPair
  // Arrange: the server window's agent makes a notes item; the joining copy joins it (in control)
  // and starts an agent terminal there, whose shell and `cooperate` run on the server copy.
  let itemId = ''
  await joinWithAgent(serverPair, async agentTerminal => { [itemId] = await makeNotesItems(server, agentTerminal, 'Supplier notes') })
  const terminal = await namedAgentTerminal(joining)

  await test.step('the person runs `cooperate extension open` in that terminal: the item\'s panel opens on the joining copy, showing that item', async () => {
    const opened = await runInCateTerminal(joining.page, terminal, cate('extension', 'open', itemId), 30_000)
    expect(opened.code, opened.output).toBe(0)
    await expect.poll(() => itemsShown(joining), { message: 'a panel of the item on the joining copy', timeout: 30_000 }).toEqual([itemId])
  })

  await test.step('the server copy\'s window shows the same panel, as it shows any panel of the shared layout', async () => {
    await expect.poll(() => itemsShown(server), { timeout: 30_000 }).toEqual([itemId])
  })
})

const searchOverlay = (page: Page) => page.getByTestId('workspace-search-overlay')
/** A ranked result of `kind` whose summary is `title`. */
const searchRow = (page: Page, kind: string, title: string) => searchOverlay(page).locator(`[data-testid="search-document"][data-item-kind="${kind}"]`)
  .filter({ has: page.locator('.ws-filename', { hasText: title }) })

test('T-E-23.4.05 search on the joining copy finds the server\'s board card, map item, artifact and extension note by one word, and choosing the card opens its board', async ({ serverPair }) => {
  test.setTimeout(240_000)
  const { server, joining } = serverPair
  // Before the join, the server window's agent installs the notes extension and writes a note
  // (an extension item of the server's), as extension-search.spec.ts does at home.
  const joined = await joinWithAgent(serverPair, async terminal => {
    const fixture = { page: server.page, app: server.app, home: server.home, terminal } as unknown as ExtensionFixture
    await installFromTerminal(fixture, writeFixtureExtension(server.home, 'notes-fixture'))
    const item = (await cateJson<{ item: { id: string } }>(fixture, terminal, 'data', 'new', 'notes-fixture', 'Supplier notes')).item.id
    await cateJson(fixture, terminal, 'data', 'add', item, 'note', '--set', 'x=10', '--set', 'y=10', '--body', 'Walrus supplier call notes')
  })
  const { board } = await agentCall(joined.api, 'cate.board.create', { name: 'Launch plan', visibility: 'workspace' }) as { board: BoardRecord }
  const { card } = await agentCall(joined.api, 'cate.board.add', { board: board.id, title: 'Walrus vendor call' }) as { card: { id: string } }
  const { map } = await agentCall(joined.api, 'cate.map.create', { name: 'Research map', visibility: 'workspace' }) as { map: MapRecord }
  await agentCall(joined.api, 'cate.map.add', { map: map.id, parent: 'root', title: 'Walrus suppliers' })
  const artifact = await agentCall(joined.api, 'cate.artifact.create', { label: 'Walrus pricing' }) as unknown as CreatedArtifact
  // The agent's creates opened the board and map on the joining copy; closed, so choosing the card
  // below has to open the board itself.
  await closeAgentOpened(serverPair, 'kanban')
  await closeAgentOpened(serverPair, 'map')

  await test.step('one search for the shared word shows the server\'s card, map item, artifact and extension note', async () => {
    await joining.page.evaluate(() => window.__cateE2E!.openWorkspaceSearch('walrus'))
    await searchOverlay(joining.page).getByRole('button', { name: 'Ranked mode' }).click()
    await searchOverlay(joining.page).locator('[data-search-query]').press('Enter')
    await expect(searchOverlay(joining.page).getByTestId('search-status')).not.toContainText('Searching')
    await expect(searchRow(joining.page, 'card', 'Walrus vendor call')).toHaveCount(1)
    await expect(searchRow(joining.page, 'mapItem', 'Walrus suppliers')).toHaveCount(1)
    await expect(searchOverlay(joining.page).locator(`[data-item-kind="artifact"][data-artifact-id="${artifact.id}"] .ws-filename`)).toHaveText('Walrus pricing')
    await expect(searchRow(joining.page, 'record', 'Walrus supplier call notes')).toHaveCount(1)
  })

  await test.step('choosing the card opens its board on the joining copy, with the card selected', async () => {
    await searchRow(joining.page, 'card', 'Walrus vendor call').locator('.ws-headline').dblclick()
    await expect(searchOverlay(joining.page)).toHaveCount(0)
    await expect.poll(() => panelsOfType(joining, 'kanban'), { message: 'choosing the card opened its board', timeout: 15_000 }).toHaveLength(1)
    await expect(joining.page.locator(`[data-card-id="${card.id}"]`).first()).toHaveAttribute('data-selected', 'true', { timeout: 15_000 })
  })
})

/** The person opens `link` from the server fixture's (variant c) Open link button: the link is
 *  put in its Link field (arrange), the button is a real press. The page's answer to `links.open`. */
async function openLinkFromPanel(copy: PairCopy, panelId: string, link: string): Promise<unknown> {
  return test.step(`the person opens ${link} from the panel`, async () => {
    const asked = Number((await panelData(copy.app, copy.page, panelId))?.linkAnswers ?? 0)
    await inPanel(copy.app, copy.page, panelId, `document.querySelector("[data-link-field]").value = ${JSON.stringify(link)}`)
    await pressInPanel({ page: copy.page, app: copy.app, home: copy.home } as unknown as ExtensionFixture, panelId, '[data-open-link]')
    await expect.poll(async () => Number((await panelData(copy.app, copy.page, panelId))?.linkAnswers ?? 0), { timeout: 15_000 }).toBe(asked + 1)
    return JSON.parse((await panelData(copy.app, copy.page, panelId))!.linkResult!) as unknown
  }, { box: true })
}

test('T-E-23.4.06 an extension panel on the joining copy opens the server\'s board, map and artifact from their links, and each shows the server\'s content', async ({ serverPair }) => {
  test.setTimeout(240_000)
  const { server, joining } = serverPair
  // Arrange: before the join, the server window's agent installs the server fixture's variant c;
  // after it, the agent makes a board, a map and an artifact on the server. Its board and map
  // creates open their panels on the joining copy; they are closed there, so each link opens a new one.
  const joined = await joinWithAgent(serverPair, async terminal => {
    const fixture = { page: server.page, app: server.app, home: server.home, terminal } as unknown as ExtensionFixture
    await installFromTerminal(fixture, writeFixtureExtension(server.home, 'server-fixture-c'))
  })
  const { board } = await agentCall(joined.api, 'cate.board.create', { name: 'Launch plan', visibility: 'workspace' }) as { board: BoardRecord }
  await agentCall(joined.api, 'cate.board.add', { board: board.id, title: 'Alpha' })
  const { map } = await agentCall(joined.api, 'cate.map.create', { name: 'Research map', visibility: 'workspace' }) as { map: MapRecord }
  await agentCall(joined.api, 'cate.map.add', { map: map.id, parent: 'root', title: 'Supplier question' })
  const artifact = await agentCall(joined.api, 'cate.artifact.create', { label: 'Supplier shortlist' }) as unknown as CreatedArtifact
  writeFileSync(path.join(joined.workspace, artifact.file), 'export default function A() { return <h1>Shortlist from the server</h1> }\n')
  // `show` marks what the file holds as the artifact's ready page, as the agent's write does.
  await agentCall(joined.api, 'cate.artifact.show', { artifact: artifact.id })
  await closeAgentOpened(serverPair, 'kanban')
  await closeAgentOpened(serverPair, 'map')
  const panelId = await openFixturePanel(joining)
  expect((await fixturePage(joining, panelId)).build, 'the panel is the server\'s variant c').toBe('c')

  await test.step('the board\'s link opens the server\'s board on the joining copy, with its card', async () => {
    const answer = await openLinkFromPanel(joining, panelId, `${COOPERATE_LINK_SCHEME}board/${board.id}`)
    expect(answer).toMatchObject({ ok: true })
    await expect.poll(() => panelsOfType(joining, 'kanban'), { message: 'the link opened a board panel', timeout: 15_000 }).toHaveLength(1)
    await expect(todoColumn(joining.page).getByRole('button', { name: 'Alpha', exact: true })).toBeVisible({ timeout: 15_000 })
    await expect(joining.page.getByText(LOCAL_ONLY)).toHaveCount(0)
  })

  await test.step('the map\'s link opens the server\'s map on the joining copy, with its node', async () => {
    const answer = await openLinkFromPanel(joining, panelId, `${COOPERATE_LINK_SCHEME}map/${map.id}`)
    expect(answer).toMatchObject({ ok: true })
    await expect.poll(() => panelsOfType(joining, 'map'), { message: 'the link opened a map panel', timeout: 15_000 }).toHaveLength(1)
    await expect(nodeFace(joining.page, 'Supplier question')).toBeVisible({ timeout: 15_000 })
  })

  await test.step('the artifact\'s link opens it on the joining copy: its page renders what the server\'s file holds', async () => {
    const before = await viewerPanels(joining.page)
    const answer = await openLinkFromPanel(joining, panelId, `${COOPERATE_LINK_SCHEME}artifact/${artifact.id}`)
    expect(answer).toMatchObject({ ok: true })
    await expect.poll(() => viewerPanels(joining.page), { timeout: 30_000 }).toHaveLength(before.length + 1)
    const viewerId = (await viewerPanels(joining.page)).find(id => !before.includes(id))!
    await expect(viewer(joining.page, viewerId).locator('webview'), 'the viewer has a frame').toHaveCount(1, { timeout: 15_000 })
    await expect.poll(() => frameText(joining.app, joining.page, viewerId), { timeout: 30_000 }).toContain('Shortlist from the server')
  })
})

/** The folder browser Keep / Move opens on a joined screen: make `name` in the folder shown and choose it. */
async function makeAndChooseFolder(page: Page, name: string): Promise<void> {
  await test.step(`the person makes the folder ${name} in the folder browser and chooses it`, async () => {
    const picker = page.locator('[data-workspace-folder-picker]')
    await picker.locator('[data-folder-new]').click()
    await picker.locator('[data-folder-new-name]').fill(name)
    await picker.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(picker.locator('[data-folder-row][aria-selected="true"]')).toHaveText(name)
    await picker.locator('[data-folder-choose]').click()
    await expect(picker).toHaveCount(0)
  }, { box: true })
}

/** The label the last native menu `copy` showed for the item `id`. */
async function lastMenuLabel(copy: PairCopy, id: string): Promise<string | undefined> {
  return ((await menusShown(copy.app)).at(-1) ?? []).find(item => item.id === id)?.label
}

test('T-E-23.4.26 Keep an item and Move an artifact on the joining copy through the server folder browser: the server copy has them in the new folders and the joining copy shows them there', async ({ serverPair }) => {
  test.setTimeout(240_000)
  const { server, joining } = serverPair
  let itemId = ''
  // Arrange: before the join, the server window's agent installs the notes extension and makes an
  // item; after it, the agent makes an artifact. Both sit in Unfiled.
  const joined = await joinWithAgent(serverPair, async terminal => {
    const fixture = { page: server.page, app: server.app, home: server.home, terminal } as unknown as ExtensionFixture
    await installFromTerminal(fixture, writeFixtureExtension(server.home, 'notes-fixture'))
    itemId = (await cateJson<{ item: { id: string } }>(fixture, terminal, 'data', 'new', 'notes-fixture', 'Launch wall')).item.id
  })
  const artifact = await agentCall(joined.api, 'cate.artifact.create', { label: 'Vendor comparison' }) as unknown as CreatedArtifact
  await joining.page.evaluate(() => window.__cateE2E!.setSidebarHidden('left', false))
  await joining.page.evaluate(() => window.__cateE2E!.showNavSection('files'))
  const unfiledRow = (id: string) => joining.page.locator(`[data-unfiled] [data-thing-id="${id}"]`).first()
  // The thing's row in the folder tree (not Unfiled): a kept thing's row is its folder's, `data-filepath` its path.
  const filesRow = (id: string) => joining.page.locator(`[data-nav-section-body="files"] [data-thing-id="${id}"]:not([data-unfiled] *)`)
  await expect(unfiledRow(itemId)).toBeVisible({ timeout: 15_000 })
  await expect(unfiledRow(artifact.id)).toBeVisible({ timeout: 15_000 })

  const picker = joining.page.locator('[data-workspace-folder-picker]')

  await test.step('Keep in workspace… on the item opens the folder browser at the workspace\'s top', async () => {
    await pickNextMenuItem(joining.app, 'relocate')
    await unfiledRow(itemId).click({ button: 'right' })
    await expect(picker.locator('[data-folder-crumb]')).toHaveText(['workspace'])
    expect(await lastMenuLabel(joining, 'relocate'), 'the row\'s menu offers Keep in workspace…').toBe('Keep in workspace…')
  })

  await makeAndChooseFolder(joining.page, 'wall')

  // Assert: the server copy keeps the item in the new folder.
  await expect.poll(() => existsSync(path.join(joined.workspace, 'wall', 'item.yaml')), { message: 'the item is in wall/ on the server', timeout: 15_000 }).toBe(true)
  // Assert: the joining copy shows it there too: out of Unfiled, its Files row is the wall folder.
  await expect(unfiledRow(itemId), 'the kept item has left Unfiled on the joining copy').toHaveCount(0, { timeout: 15_000 })
  await expect(filesRow(itemId), 'the joining copy\'s Files shows the item as the wall folder').toHaveAttribute('data-filepath', /\/wall$/, { timeout: 15_000 })

  const keptAt = async () => (await server.page.evaluate(async id => (await window.electronAPI.artifactList(id)).map(item => ({ id: item.id, folder: item.folder, kept: item.kept })), joined.serverWorkspaceId)).find(item => item.id === artifact.id)

  await test.step('Keep in workspace… on the artifact opens the folder browser at the top (no kept artifacts folder)', async () => {
    await pickNextMenuItem(joining.app, 'relocate')
    await unfiledRow(artifact.id).click({ button: 'right' })
    await expect(picker.locator('[data-folder-crumb]')).toHaveText(['workspace'])
    expect(await lastMenuLabel(joining, 'relocate'), 'the row\'s menu offers Keep in workspace…').toBe('Keep in workspace…')
  })

  await makeAndChooseFolder(joining.page, 'vendor')

  // Assert: the server copy's own list has the artifact kept in the new folder.
  await expect.poll(keptAt, { message: 'the server keeps the artifact in vendor/', timeout: 15_000 })
    .toEqual({ id: artifact.id, folder: 'vendor', kept: true })

  // Assert: the joining copy shows the kept artifact out of Unfiled, its Files row the vendor folder.
  await expect(unfiledRow(artifact.id), 'the kept artifact has left Unfiled on the joining copy').toHaveCount(0, { timeout: 15_000 })
  await expect(filesRow(artifact.id), 'the joining copy\'s Files shows the artifact as the vendor folder').toHaveAttribute('data-filepath', /\/vendor$/, { timeout: 15_000 })

  // Arrange: the server's workspace now has a kept artifacts folder.
  mkdirSync(path.join(joined.workspace, 'artifacts'))

  await test.step('Move… on the kept artifact\'s Files row opens the folder browser in the artifacts folder', async () => {
    await pickNextMenuItem(joining.app, 'relocate')
    await filesRow(artifact.id).click({ button: 'right' })
    await expect(picker.locator('[data-folder-crumb]')).toHaveText(['workspace', 'artifacts'])
    expect(await lastMenuLabel(joining, 'relocate'), 'a kept thing\'s menu offers Move…').toBe('Move…')
  })

  await test.step('the person goes back to the workspace\'s top by its breadcrumb', async () => {
    await picker.locator('[data-folder-crumb]').filter({ hasText: 'workspace' }).click()
    await expect(picker.locator('[data-folder-crumb]')).toHaveText(['workspace'])
    await expect(picker.locator('[data-folder-row]').filter({ hasText: 'artifacts' })).toBeVisible()
  })

  await makeAndChooseFolder(joining.page, 'archive')

  // Assert: the server copy moved it: its list has it in archive/, its file is there, and vendor/ holds nothing of it.
  await expect.poll(keptAt, { message: 'the server moved the artifact to archive/', timeout: 15_000 })
    .toEqual({ id: artifact.id, folder: 'archive', kept: true })
  // Assert: the joining copy shows it in its new place: its Files row is now the archive folder.
  await expect(filesRow(artifact.id), 'the joining copy\'s Files shows the artifact as the archive folder').toHaveAttribute('data-filepath', /\/archive$/, { timeout: 15_000 })
  await expect(unfiledRow(artifact.id)).toHaveCount(0)
  expect(readdirSync(path.join(joined.workspace, 'archive')).length, 'the artifact\'s file is in archive/ on the server').toBeGreaterThan(0)
  expect(existsSync(path.join(joined.workspace, 'vendor')) ? readdirSync(path.join(joined.workspace, 'vendor')) : []).toEqual([])
})

/** The joining copy's save dialog answers with the next of `paths`, recording what it offered. */
async function answerSaveDialogs(copy: PairCopy, paths: string[]): Promise<void> {
  await copy.app.evaluate(({ dialog }, queue) => {
    const state = globalThis as unknown as { __saveOffered: Electron.SaveDialogOptions[] }
    state.__saveOffered = []
    dialog.showSaveDialog = (async (...args: unknown[]) => {
      state.__saveOffered.push(args.at(-1) as Electron.SaveDialogOptions)
      const filePath = queue.shift()
      return filePath ? { canceled: false, filePath } : { canceled: true, filePath: '' }
    }) as typeof dialog.showSaveDialog
  }, paths)
}

/** Where the joining copy's save dialog offered to save, in order (each full default path). */
async function saveOffered(copy: PairCopy): Promise<string[]> {
  return copy.app.evaluate(() => (globalThis as unknown as { __saveOffered: Electron.SaveDialogOptions[] }).__saveOffered.map(options => options.defaultPath ?? ''))
}

/** The item ids of the last native menu `copy` showed (the stub answers with the queued id even
 *  when the menu lacks it, so a step checks the menu offered it). */
async function lastMenuIds(copy: PairCopy): Promise<string[]> {
  return menuIds((await menusShown(copy.app)).at(-1) ?? [])
}

/** Makes an empty file at `file` and returns its path. */
function openAndClose(file: string): string {
  closeSync(openSync(file, 'w'))
  return file
}

const sha256 = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex')

test('T-E-23.4.28 Download… saves a 10 MiB file of the server copy from the joining copy\'s file tree byte for byte; an editor tab\'s Download… and an artifact\'s Download… and Export HTML… save theirs too; a long one can be cancelled', async ({ serverPair }) => {
  test.setTimeout(240_000)
  const { joining } = serverPair
  // Arrange: made-up files in the server copy's folder (10 MiB of random bytes and a short note),
  // an artifact the agent made, and the joining copy's save dialog answering with a temporary folder.
  const joined = await joinWithAgent(serverPair)
  const large = randomBytes(10 * 1024 * 1024)
  writeFileSync(path.join(joined.workspace, 'site-survey.bin'), large)
  writeFileSync(path.join(joined.workspace, 'notes.md'), '# Survey notes\nFrom the server.\n')
  const made = await agentCall(joined.api, 'cate.artifact.create', { label: 'Survey summary' }) as unknown as CreatedArtifact
  writeFileSync(path.join(joined.workspace, made.file), 'export default function A() { return <h1>Survey summary from the server</h1> }\n')
  await agentCall(joined.api, 'cate.artifact.show', { artifact: made.id })
  const saved = makeTestTemp('download-')
  const out = { large: path.join(saved, 'site-survey.bin'), note: path.join(saved, 'notes.md'), artifact: path.join(saved, 'artifact.jsx'), page: path.join(saved, 'survey-summary.html'), archive: path.join(saved, 'survey-archive.bin') }
  await answerSaveDialogs(joining, [out.large, out.note, out.artifact, out.page, out.archive])
  const rootPath = await joining.page.evaluate(id => window.__cateE2E!.workspaceList().find(item => item.id === id)!.rootPath, joined.joiningWorkspaceId)
  const treeRow = (name: string) => joining.page.locator(`[data-nav-section-body="files"] [data-filepath="${rootPath}/${name}"]`)

  try {
    await test.step('Download… on the file\'s tree row saves it where the save dialog chose, offering its name', async () => {
      await joining.page.evaluate(() => window.__cateE2E!.setSidebarHidden('left', false))
      await joining.page.evaluate(() => window.__cateE2E!.showNavSection('files'))
      await expect(treeRow('site-survey.bin')).toBeVisible({ timeout: 15_000 })
      await pickNextMenuItem(joining.app, 'download')
      await treeRow('site-survey.bin').click({ button: 'right' })
      await expect.poll(() => existsSync(out.large), { message: 'the file is saved', timeout: 60_000 }).toBe(true)
      expect(await lastMenuIds(joining), 'the row\'s menu offers Download…').toContain('download')
      expect(statSync(out.large).size).toBe(large.length)
      expect(sha256(out.large)).toBe(createHash('sha256').update(large).digest('hex'))
      // Offered in this computer's Downloads folder, with the file's name.
      const downloads = await joining.app.evaluate(({ app }) => app.getPath('downloads'))
      expect(await saveOffered(joining)).toEqual([path.join(downloads, 'site-survey.bin')])
      expect(readdirSync(saved), 'no temporary file is left beside it').toEqual(['site-survey.bin'])
    })

    await test.step('Download… in an editor tab\'s menu saves the open file', async () => {
      const before = await joining.page.evaluate(() => window.__cateE2E!.panelIdsOfType('editor'))
      await pickNextMenuItem(joining.app, 'open-as-tab')
      await treeRow('notes.md').click({ button: 'right' })
      await expect.poll(() => joining.page.evaluate(() => window.__cateE2E!.panelIdsOfType('editor')), { timeout: 15_000 }).toHaveLength(before.length + 1)
      const editorId = (await joining.page.evaluate(() => window.__cateE2E!.panelIdsOfType('editor'))).find(id => !before.includes(id))!
      await pickNextMenuItem(joining.app, 'path:download')
      await joining.page.locator(`[data-dock-panel-id="${editorId}"]`).click({ button: 'right' })
      await expect.poll(() => existsSync(out.note), { message: 'the open file is saved', timeout: 30_000 }).toBe(true)
      expect(await lastMenuIds(joining), 'the tab\'s menu offers Download…').toContain('path:download')
      expect(readFileSync(out.note, 'utf8')).toBe('# Survey notes\nFrom the server.\n')
    })

    await test.step('the artifact\'s Download… saves its own file, and Export HTML… beside it saves its page', async () => {
      await openArtifactsSection(joining.page)
      const before = await viewerPanels(joining.page)
      await artifactRow(joining.page, made.id).click()
      await expect.poll(() => viewerPanels(joining.page), { timeout: 30_000 }).toHaveLength(before.length + 1)
      const viewerId = (await viewerPanels(joining.page)).find(id => !before.includes(id))!
      await expect.poll(() => frameText(joining.app, joining.page, viewerId), { timeout: 30_000 }).toContain('Survey summary from the server')
      await pickNextMenuItem(joining.app, 'download')
      await joining.page.evaluate(id => window.__cateE2E!.focusPanel(id), viewerId)
      await joining.page.locator(`[data-panel-more="${viewerId}"]`).click()
      await expect.poll(() => existsSync(out.artifact), { message: 'the artifact\'s file is saved', timeout: 30_000 }).toBe(true)
      const offered = await lastMenuIds(joining)
      expect(offered.slice(offered.indexOf('export-html'), offered.indexOf('export-html') + 2), 'the ⋯ menu offers Download… right after Export HTML…').toEqual(['export-html', 'download'])
      expect(readFileSync(out.artifact, 'utf8')).toBe(readFileSync(path.join(joined.workspace, made.file), 'utf8'))
      await pickNextMenuItem(joining.app, 'export-html')
      await joining.page.locator(`[data-panel-more="${viewerId}"]`).click()
      await expect.poll(() => existsSync(out.page), { message: 'the exported page is saved', timeout: 30_000 }).toBe(true)
      expect(readFileSync(out.page, 'utf8')).toContain('Survey summary from the server')
      expect((await saveOffered(joining)).slice(2).map(offered => path.basename(offered))).toEqual(['artifact.jsx', path.basename(path.dirname(made.file)) + '.html'])
    })

    await test.step('a download that takes a while shows "Downloading {file}…" with Cancel; Cancel stops it and leaves nothing', async () => {
      // A 4 GiB made-up file (sparse: it takes no room on the server copy's disk), far too big to finish in 2 s.
      truncateSync(openAndClose(path.join(joined.workspace, 'survey-archive.bin')), 4 * 1024 * 1024 * 1024)
      await expect(treeRow('survey-archive.bin')).toBeVisible({ timeout: 15_000 })
      const before = readdirSync(saved).sort()
      await pickNextMenuItem(joining.app, 'download')
      await treeRow('survey-archive.bin').click({ button: 'right' })
      const notice = joining.page.getByTestId('transient-notice')
      await expect(notice).toHaveAttribute('data-state', 'progress', { timeout: 15_000 })
      await expect(notice).toContainText('Downloading survey-archive.bin…')
      await notice.getByRole('button', { name: 'Cancel' }).click()
      await expect(notice).toHaveCount(0)
      await expect.poll(() => readdirSync(saved).sort(), { message: 'nothing of the cancelled download is left', timeout: 15_000 }).toEqual(before)
    })
  } finally {
    rmSync(saved, { recursive: true, force: true })
  }
})

test('T-E-0.129.10 Keep in workspace files an Unfiled map from a joined screen', {
  annotation: { type: 'requirement', description: 'REQ-005: When a user files an Unfiled map from a joined screen, the map shall move to the selected server folder with its identity and visibility preserved.' },
}, async ({ serverPair }) => {
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  await openWorkspaceFolder(server, workspace)
  mkdirSync(path.join(workspace, 'Planning'))
  mkdirSync(path.join(workspace, 'Planning', 'field-research'))
  const created = await server.page.evaluate(() => window.electronAPI.mapOp({
    workspaceId: window.__cateE2E!.selectedWorkspaceId(), operation: 'create', args: { name: 'Field Research' },
  })) as { map: MapRecord }
  expect(created).toMatchObject({ ok: true, map: { class: 'scratch', visibility: 'private' } })
  await connectLoopback(joining.page, workspace)
  await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
  await answerNativeMenus(joining.app)
  await joining.page.evaluate(() => window.__cateE2E!.showNavSection('files'))
  const files = joining.page.getByTestId('workspace-files-tree')
  const map = files.getByTestId('unfiled-group').getByTestId('files-tree-row').filter({ hasText: 'Field Research' })
  await expect(map).toBeVisible()
  await map.click({ button: 'right' })
  expect(await lastMenuLabel(joining, 'relocate')).toBe('Keep in workspace…')

  await test.step('Choose a server folder that already contains the suggested name', async () => {
    await pickNextMenuItem(joining.app, 'relocate')
    await map.click({ button: 'right' })
    await joining.page.getByTestId('server-folder-row').filter({ hasText: 'Planning' }).click()
    await joining.page.getByTestId('server-folder-choose').click()
    await expect(map).toHaveCount(0)
    await files.getByTestId('files-tree-row').filter({ hasText: 'Planning' }).click()
    await expect(files.getByTestId('files-tree-row').filter({ hasText: 'Field Research' })).toBeVisible()
  })

  expect(readFileSync(path.join(workspace, 'Planning', 'field-research-2', 'map.yaml'), 'utf8')).toContain(created.map.id)
  await expect.poll(() => server.page.evaluate(id => window.electronAPI.mapOp({
    workspaceId: window.__cateE2E!.selectedWorkspaceId(), operation: 'list', args: {},
  }).then(value => (value as { maps: MapRecord[] }).maps.find(map => map.id === id)), created.map.id))
    .toMatchObject({ path: 'Planning/field-research-2', visibility: 'private' })
})
