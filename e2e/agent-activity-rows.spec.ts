// Agent activity rows — one row per agent action, whose name opens what it names — Phase: none, a smaller feature (REQ-001 … REQ-007); the error row is Phase 3b (REQ-015)
// Test Plans: agent-activity-rows §4.1, phase-3b-pi-runtime §4.2
// Each test seeds an agent chat with stored tool messages (the agent does not run: rows are
// derived from stored messages) and drives the rows with the mouse and keyboard: the placement
// picker, real panels and detached windows, the clipboard, reduced motion, the document viewer
// and the transcript's real scroll position. Grouping, reference resolution and the activity
// table are unit-tested (Test Plan §4.2).

import { E2E_TIMEOUT_60000_MS } from './fixtures/timeouts'
import { expect, test, type Locator, type Page } from '@playwright/test'
import type { ElectronApplication } from 'playwright'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { zipSync, strToU8 } from 'fflate'
import { activePanelId, detachToWindow, focusPanel, focusWindowOf, openFile, openPiGate } from './fixtures/context-app'
import { bringNodeIntoView, closeApp, launchApp } from './fixtures/electron-app'
import { trustAndOpenWorkspace } from './fixtures/workspace-trust'
import type { CodingMessage, ToolMessage } from '../src/agent/renderer/codingStore'
import type { BoardMutationResult } from '../src/shared/boards'
import { makeTestTemp } from '../src/test/testTempFolder'

let app: ElectronApplication, page: Page, workspace: string, userData: string
const panelHost = (id: string, owner = page) => owner.getByTestId('panel-host-' + String(id))
const tool = (id: string, name: string, args: unknown, result?: unknown, status: ToolMessage['status'] = 'success'): ToolMessage => ({ type: 'tool', id, toolCallId: `call-${id}`, name, args, status, result: typeof result === 'string' ? result : JSON.stringify(result) })
const file = (name: string, content: string | Buffer) => { const absolute = path.join(workspace, name); mkdirSync(path.dirname(absolute), { recursive: true }); writeFileSync(absolute, content); return absolute }

test.beforeEach(async () => {
  userData = makeTestTemp('activity-user-')
  workspace = realpathSync(makeTestTemp('activity-workspace-'))
  const launched = await launchApp({ userDataDir: userData, env: { PI_OFFLINE: '1' } })
  app = launched.electronApp; page = launched.mainWindow
  const native = await app.browserWindow(page)
  await native.evaluate(win => win.setBounds({ width: 1600, height: 1000 })); await native.dispose()
  await expect.poll(() => page.evaluate(() => window.electronAPI.runtimeLocalStatus()), { timeout: E2E_TIMEOUT_60000_MS }).toMatchObject({ phase: 'connected' })
  await trustAndOpenWorkspace(page, workspace)
  await openPiGate(app)
  // These tests are about each row, so keep finished work runs open
  // (the folding itself is covered in WorkRun.test.tsx).
  await page.evaluate(() => window.__cateE2E!.setVoiceSettings({ agentDetailsDefault: 'shown', agentCollapseFinishedWork: false }))
})

test.afterEach(async () => {
  if (app) await closeApp(app)
  for (const folder of [workspace, userData]) if (folder) rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

async function chat(messages: CodingMessage[]) {
  const seeded = await page.evaluate(messages => window.__cateE2E!.seedCateAgentChat({ x: 300, y: 180 }, messages), messages)
  await bringNodeIntoView(page, seeded.nodeId, { x: 320, y: 160 }); await focusPanel(page, seeded.panelId)
  const host = panelHost(seeded.panelId)
  await expect(host.getByTestId('pi-transcript')).toBeVisible()
  return { ...seeded, host }
}
async function place() {
  await test.step('choose a placement in the picker', async () => {
    await expect(page.getByTestId('canvas-placement-instructions')).toBeVisible()
    await expect.poll(() => page.getByTestId('ghost-candidate').count()).toBeGreaterThan(0)
    await page.keyboard.press('Enter')
    await expect(page.getByTestId('ghost-candidate')).toHaveCount(0)
  }, { box: true })
}

async function returnToChat(panelId: string, nodeId: string) {
  await bringNodeIntoView(page, nodeId, { x: 320, y: 160 })
  await focusPanel(page, panelId)
}

const call = (host: Locator, id: string) => host.getByTestId(`tool-call-id-call-${id}`)
const subjectLink = (row: Locator) => row.getByTestId('activity-subject')
const activityFamily = (row: Locator, family: string) => row.getByTestId(`activity-family-${family}`)
const plainSubject = (row: Locator) => row.getByTestId('activity-subject-text')
const groupFor = (host: Locator, id: string) => host.getByTestId(`activity-group-${id}`)
const groupHeader = (group: Locator) => group.getByTestId('file-activity-group-header')
const sourceEditor = (host: Locator) => host.getByTestId('editor-source')
const activePanel = () => activePanelId(page)

async function clearFocus(owner: Page, panelId: string) {
  await owner.evaluate(() => window.__cateE2E!.clearPanelFocus())
  await expect.poll(() => activePanelId(owner)).not.toBe(panelId)
}

async function fileDetail() {
  // Arrange
  const markdown = file('guide.md', '# Activity guide')
  const c = await chat([tool('md', 'read', { path: markdown }, '# Activity guide')])
  const row = call(c.host, 'md')

  // Act
  await row.getByRole('button', { name: 'Expand details' }).click()

  // Assert
  await expect(row.getByRole('button', { name: 'Collapse details' })).toBeVisible()
  await expect(page.getByTestId('ghost-candidate')).toHaveCount(0)
  await expect.poll(activePanel).toBe(c.panelId)
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.editorPaths())).toStrictEqual([])
  return row.getByRole('button', { name: 'Collapse details' })
}

async function markdownJourney() {
  // Arrange
  const markdown = file('guide.md', '# Activity guide\n\nPreview this document.')
  const c = await chat([tool('md', 'read', { path: markdown }, '# Activity guide')])
  const row = call(c.host, 'md')

  const editorId = await test.step('open the Markdown file in preview through the picker', async () => {
    await row.getByTestId('activity-subject').click()
    await place()
    const editorId = (await activePanel())!
    const preview = panelHost(editorId).getByTestId('markdown-preview')
    await expect(preview).toBeVisible()
    await expect(preview.getByRole('heading', { name: 'Activity guide', exact: true })).toBeVisible()
    return editorId
  })

  await test.step('reopen the file in its existing source editor', async () => {
    await page.evaluate(id => window.__cateE2E!.setMarkdownPreview(id, false), editorId)
    await expect.poll(() => page.evaluate(id => window.__cateE2E!.editorSelect(id, { line: 1, column: 1 }), editorId)).toBe(true)
    await expect(sourceEditor(panelHost(editorId))).toBeVisible()
    await returnToChat(c.panelId, c.nodeId)
    await row.getByTestId('activity-subject').click()
    await expect.poll(activePanel).toBe(editorId)
    await expect(panelHost(editorId).getByTestId('markdown-preview')).toHaveCount(0)
    await expect(sourceEditor(panelHost(editorId))).toBeVisible()
    await expect(page.getByTestId('ghost-candidate')).toHaveCount(0)
  })

  return test.step('reveal the same editor after detaching it', async () => {
    const detached = await detachToWindow(app, page, editorId)
    await returnToChat(c.panelId, c.nodeId)
    await expect.poll(() => detached.evaluate(id => window.__cateE2E!.editorSelect(id, { line: 1, column: 1 }), editorId)).toBe(true)
    await clearFocus(detached, editorId)
    await row.getByTestId('activity-subject').click()
    await expect.poll(() => activePanelId(detached)).toBe(editorId)
    await expect(page.getByTestId('ghost-candidate')).toHaveCount(0)
    return sourceEditor(panelHost(editorId, detached))
  })
}

async function sourceOffset() {
  // Arrange
  const source = file('src/demo.ts', Array.from({ length: 40 }, (_, i) => `// line ${i + 1}`).join('\n'))
  const c = await chat([tool('src', 'read', { path: source, offset: 12, limit: 4 }, '// code')])

  // Act
  await subjectLink(call(c.host, 'src')).click()
  await place()

  // Assert
  const editorId = (await activePanel())!
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.editorPaths())).toStrictEqual([source])
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.lastEditorReveal())).toMatchObject({ panelId: editorId, line: 12 })
  return sourceEditor(panelHost(editorId))
}

const fileScenarios = [
  { title: 'the chevron expands a file row without opening the file', run: fileDetail, annotation: [
    { type: 'requirement', description: 'REQ-002: When the user opens a file row with the chevron, the system shall expand the detail without opening the file.' },
  ] },
  { title: 'a Markdown link opens preview and reuses the same source editor across windows', run: markdownJourney, annotation: [
    { type: 'requirement', description: 'REQ-002: When the user clicks the name of an unopened Markdown file, the system shall open that file in preview through the placement picker.' },
    { type: 'requirement', description: 'REQ-002: When the user clicks the name of an open Markdown file, the system shall refocus the same editor in its existing mode without opening the placement picker.' },
    { type: 'requirement', description: 'REQ-002: When the user clicks a file name whose editor is detached, the system shall reveal that editor in its detached window without opening the placement picker.' },
  ] },
  { title: 'a file link for a source read reveals the first line read', run: sourceOffset, annotation: [
    { type: 'requirement', description: 'REQ-002: When the user opens the file named in a source read with an offset, the system shall reveal the first line read.' },
  ] },
]

for (const scenario of fileScenarios) {
  test(`T-E-001 ${scenario.title}`, { annotation: scenario.annotation }, async () => {
    await expect(await scenario.run()).toBeVisible()
  })
}

async function groupedFiles() {
  // Arrange
  const a = file('src/a.ts', 'first')
  const b = file('lib/b.ts', 'second')
  const skill = file('skills/research/SKILL.md', '# Research')
  const c = await chat([
    tool('a', 'read', { path: a, offset: 1 }, 'first'),
    tool('repeat', 'read', { path: a, offset: 2 }, 'again'),
    tool('b', 'read', { path: b }, 'second'),
    tool('skill', 'read', { path: skill }, '# Research'),
  ])
  const group = groupFor(c.host, 'a')
  const header = groupHeader(group)

  await test.step('expand a two-file group and see its repeated read count', async () => {
    await expect(header.getByTestId('activity-subject')).toHaveText('2 files')
    const skillRow = activityFamily(call(c.host, 'skill'), 'skill')
    await expect(skillRow).toBeVisible()
    await expect(skillRow).toContainText('Loaded skillresearch')
    await header.getByRole('button', { name: 'Expand details' }).click()
    await expect(group.getByTestId('activity-meta').filter({ hasText: '2 reads' })).toBeVisible()
  })

  await test.step('open b.ts from the group through the picker', async () => {
    await subjectLink(call(group, 'b')).click()
    await place()
    await expect.poll(() => page.evaluate(() => window.__cateE2E!.editorPaths())).toStrictEqual([b])
  })

  return sourceEditor(panelHost((await activePanel())!))
}

async function skillLink() {
  const skill = file('skills/research/SKILL.md', '# Research')
  const c = await chat([tool('skill', 'read', { path: skill }, '# Research')])
  await subjectLink(call(c.host, 'skill')).click()
  await place()
  const preview = panelHost((await activePanel())!).getByTestId('markdown-preview')
  await expect(preview).toBeVisible()
  return preview.getByRole('heading', { name: 'Research', exact: true })
}

async function missingFile() {
  const target = path.join(workspace, 'missing.ts')
  const c = await chat([
    tool('missing', 'read', { path: target }, 'previous contents'),
    tool('boundary', 'bash', { command: 'pwd' }, workspace),
    tool('missing-failed', 'read', { path: target }, undefined, 'error'),
  ])
  for (const id of ['missing', 'missing-failed']) {
    const row = call(c.host, id)
    await expect(plainSubject(row)).toBeVisible()
    await expect(plainSubject(row)).toHaveText('missing.ts')
    await expect(plainSubject(row)).toHaveAttribute('title', 'File not found')
    await expect(subjectLink(row)).toHaveCount(0)
  }
  return plainSubject(call(c.host, 'missing'))
}

async function failedReadLink() {
  const target = file('failed-read.md', '# Opened after a failed read')
  const c = await chat([tool('failed-read', 'read', { path: target }, undefined, 'error')])
  const row = call(c.host, 'failed-read')
  await expect(row.getByTestId('activity-verb')).toHaveText('Read failed')
  const link = subjectLink(row)
  await expect(link).toHaveText('failed-read.md')
  await link.click()
  await place()
  const preview = panelHost((await activePanel())!).getByTestId('markdown-preview')
  return preview.getByRole('heading', { name: 'Opened after a failed read', exact: true })
}

async function followEditor(entry: (b: string) => ToolMessage, searchResultsId?: string) {
  // Arrange
  const b = file('lib/b.ts', 'second')
  const editor = await openFile(page, b, { x: 1000, y: 100 })
  const message = entry(b)
  const c = await chat([message])
  const row = call(c.host, message.id)
  await expect.poll(activePanel).toBe(c.panelId)

  // Act
  if (searchResultsId) {
    await row.getByRole('button', { name: 'Expand details' }).click()
    await subjectLink(row.getByTestId(searchResultsId)).click()
  } else {
    await subjectLink(row).click()
  }

  // Assert
  await expect.poll(activePanel).toBe(editor.panelId)
  return panelHost(editor.panelId)
}

const linkScenarios = [
  { title: 'grouped reads show counts and open the chosen file while skills remain separate', run: groupedFiles, annotation: [
    { type: 'requirement', description: 'REQ-004: When adjacent reads include repeated reads of one file, the system shall count each unique file once in the file-group summary.' },
    { type: 'requirement', description: 'REQ-004: When the user expands a file group containing repeated reads, the system shall display the repeated file’s read count.' },
    { type: 'requirement', description: 'REQ-001: When the agent reads a SKILL.md next to file operations, the system shall display a separate Loaded skill row with its folder name.' },
    { type: 'requirement', description: 'REQ-002: When the user clicks an unopened file in an expanded group, the system shall open that file through the placement picker.' },
  ] },
  { title: 'a workspace search hit focuses the existing editor', run: () => followEditor(
    b => tool('search', 'workspace_search', { query: 'second' }, { hits: [{ path: b, snippet: 'second' }] }),
    'workspace-search-files',
  ), annotation: [{ type: 'requirement', description: 'REQ-004: When the user clicks a workspace-search hit for an open file, the system shall focus its existing editor.' }] },
  { title: 'an Edited row focuses the existing editor', run: () => followEditor(
    b => tool('edited', 'edit', { path: b, oldText: 'second', newText: 'updated' }, 'Edited successfully'),
  ), annotation: [{ type: 'requirement', description: 'REQ-004: When the user clicks an Edited row’s file name for an open file, the system shall focus its existing editor.' }] },
  { title: 'a grep hit focuses the existing editor', run: () => followEditor(
    b => tool('grep', 'grep', { path: b, pattern: 'second' }, 'b.ts:1: second'),
    'activity-search-results',
  ), annotation: [{ type: 'requirement', description: 'REQ-004: When the user clicks a grep hit for an open file, the system shall focus its existing editor.' }] },
  { title: 'a Loaded skill link opens its SKILL.md in preview', run: skillLink, annotation: [
    { type: 'requirement', description: 'REQ-002: When the user clicks the name of an unopened skill, the system shall open its SKILL.md in preview through the placement picker.' },
  ] },
  { title: 'read rows for a missing file display its name as plain text', run: missingFile, annotation: [
    { type: 'requirement', description: 'REQ-002: If the file named in a read row no longer exists, then the system shall display the file name as plain text.' },
  ] },
  { title: 'a failed read of an existing file keeps a link that opens it', run: failedReadLink, annotation: [
    { type: 'requirement', description: 'REQ-002: When the user clicks the file name on a failed read of an existing file, the system shall open that file.' },
  ] },
]

for (const scenario of linkScenarios) {
  test(`T-E-002 ${scenario.title}`, { annotation: scenario.annotation }, async () => {
    await expect(await scenario.run()).toBeVisible()
  })
}

async function resetArchivedBoard(details: Locator, archived: Locator) {
  // Detaching may mount a fresh board view.
  if (await details.isVisible()) await details.getByRole('button', { name: 'Close card details' }).click()
  if (await archived.getAttribute('aria-pressed') === 'true') await archived.click()
}

async function archivedCard() {
  // Arrange
  const workspaceId = await page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
  const board = await page.evaluate(workspaceId => window.electronAPI.boardOp({
    workspaceId, operation: 'create', args: { name: 'Research' },
  }), workspaceId) as BoardMutationResult
  const card = await page.evaluate(({ workspaceId, board }) => window.electronAPI.boardOp({
    workspaceId, operation: 'add', args: { board, title: 'Compare prices' },
  }), { workspaceId, board: board.board!.id }) as BoardMutationResult
  const cardId = card.card!.id
  await page.evaluate(({ workspaceId, card }) => window.electronAPI.boardOp({
    workspaceId, operation: 'archive', args: { card },
  }), { workspaceId, card: cardId })
  const c = await chat([tool('card', 'board_archive', { card: cardId }, card)])
  const subject = subjectLink(call(c.host, 'card'))
  await expect(subject).toHaveText('“Compare prices”')

  const boardPanel = await test.step('open the board through the picker with the archived card in view and its details open', async () => {
    await subject.click()
    await place()
    const id = (await activePanel())!
    const host = panelHost(id)
    const target = host.getByTestId('card-id-' + String(cardId))
    await expect(page.getByRole('button', { name: 'Archived', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await expect(target).toHaveAttribute('data-selected', 'true')
    await expect(host.getByRole('complementary', { name: 'Card details' })).toBeVisible()
    await expect(target).toBeInViewport()
    return id
  })

  return test.step('reveal the detached board and restore its archived card details', async () => {
    const detached = await detachToWindow(app, page, boardPanel)
    const host = panelHost(boardPanel, detached)
    const archived = detached.getByRole('button', { name: 'Archived', exact: true })
    const details = host.getByRole('complementary', { name: 'Card details' })
    const target = host.getByTestId('card-id-' + String(cardId))
    await resetArchivedBoard(details, archived)
    await expect(archived).toHaveAttribute('aria-pressed', 'false')
    await expect(details).toBeHidden()
    await expect(target).toBeHidden()
    await returnToChat(c.panelId, c.nodeId)
    await clearFocus(detached, boardPanel)
    await subject.click()
    await expect.poll(() => activePanelId(detached)).toBe(boardPanel)
    await expect(archived).toHaveAttribute('aria-pressed', 'true')
    await expect(target).toHaveAttribute('data-selected', 'true')
    await expect(page.getByTestId('ghost-candidate')).toHaveCount(0)
    return details
  })
}

async function mapLink() {
  // Arrange
  const workspaceId = await page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
  const map = await page.evaluate(workspaceId => window.electronAPI.mapOp({
    workspaceId, operation: 'create', args: { name: 'Pricing' },
  }), workspaceId) as { map: { id: string } }
  const c = await chat([tool('map', 'map_read', { map: map.map.id }, map)])
  const subject = subjectLink(call(c.host, 'map'))

  const mapPanel = await test.step('open the map through the picker', async () => {
    await subject.click()
    await place()
    const id = (await activePanel())!
    await expect(panelHost(id).getByRole('region', { name: 'Map', exact: true })).toBeVisible()
    return id
  })

  await test.step('focus the same map on a second click', async () => {
    await returnToChat(c.panelId, c.nodeId)
    await subject.click()
    await expect.poll(activePanel).toBe(mapPanel)
    await expect(page.getByTestId('ghost-candidate')).toHaveCount(0)
  })

  return panelHost(mapPanel).getByRole('region', { name: 'Map', exact: true })
}

const resourceScenarios = [
  { title: 'a card link shows an archived card and restores its details after detaching the board', run: archivedCard, annotation: [
    { type: 'requirement', description: 'REQ-003: When the user clicks an archived card’s title for an unopened board, the system shall open the board through the picker with the card in view and its details open.' },
    { type: 'requirement', description: 'REQ-003: When the user clicks a card link for a detached board, the system shall reveal the board with the card selected and its details open.' },
  ] },
  { title: 'a map link opens and then refocuses the same map', run: mapLink, annotation: [
    { type: 'requirement', description: 'REQ-003: When the user clicks a link for an unopened map, the system shall open that map through the placement picker.' },
    { type: 'requirement', description: 'REQ-003: When the user clicks a link for an open map, the system shall focus that same map without opening the placement picker.' },
  ] },
]

for (const scenario of resourceScenarios) {
  test(`T-E-003 ${scenario.title}`, { annotation: scenario.annotation }, async () => {
    await expect(await scenario.run()).toBeVisible()
  })
}

async function chatReading(read: (panelId: string) => ToolMessage, panelId: string) {
  const c = await chat([{ type: 'assistant', id: 'initial', text: 'Activity navigation', streaming: false }])
  await page.evaluate(({ id, messages }) => window.__cateE2E!.setCateAgentChatMessages(id, messages), {
    id: c.chatId, messages: [read(panelId)],
  })
  await returnToChat(c.panelId, c.nodeId)
  return c
}

test('T-E-004 a terminal subject reveals the live terminal', { annotation: {
  type: 'requirement',
  description: 'REQ-003: When the user clicks a terminal activity subject that names a live terminal, the system shall focus that terminal panel.',
} }, async () => {
  const terminal = await page.evaluate(() => {
    const node = window.__cateE2E!.createTerminal({ x: 900, y: 100 })
    return window.__cateE2E!.nodes().find(n => n.id === node)?.panelId ?? node
  })
  const c = await chatReading(id => tool('terminal', 'terminal_read', { panelId: id }), terminal)
  await subjectLink(call(c.host, 'terminal')).click()
  await expect.poll(activePanel).toBe(terminal)
})

test('T-E-005 a browser subject reveals the live browser and becomes plain text once it closes', { annotation: [
  { type: 'requirement', description: 'REQ-003: When the user clicks a browser activity subject that names a live browser, the system shall focus that browser panel.' },
  { type: 'requirement', description: 'REQ-003: When the browser window named by an activity row has closed, the system shall display its subject as plain text.' },
] }, async () => {
  const browser = await page.evaluate(() => window.__cateE2E!.createBrowser({ x: 900, y: 650 }, 'about:blank'))
  const c = await chatReading(id => tool('browser', 'browser_read', { panelId: id }, { title: 'Browser page' }), browser)
  const row = call(c.host, 'browser')

  await test.step('reveal the live browser', async () => {
    await expect(subjectLink(row)).toHaveText('Browser page')
    await subjectLink(row).click()
    await expect.poll(activePanel).toBe(browser)
  })

  await test.step('read the browser title as plain text after it closes', async () => {
    await page.evaluate(id => window.__cateE2E!.closePanel(id), browser)
    await returnToChat(c.panelId, c.nodeId)
    await expect(plainSubject(row)).toBeVisible()
    await expect(plainSubject(row)).toHaveText('Browser page')
    await expect(subjectLink(row)).toHaveCount(0)
  })
})

test('T-E-006 an agent subject reveals the live window and becomes plain text once it closes', { annotation: [
  { type: 'requirement', description: 'REQ-003: When the user clicks an agent activity subject that names a live agent window, the system shall focus that window.' },
  { type: 'requirement', description: 'REQ-003: When the agent window named by an activity row has closed, the system shall display its subject as plain text.' },
  { type: 'requirement', description: 'REQ-003: When the agent window named by an activity row has closed, the system shall label the row “window closed”.' },
] }, async () => {
  const agent = await page.evaluate(() => window.__cateE2E!.createCateAgentPanel({ x: 1500, y: 100 }))
  const c = await chatReading(id => tool('agent', 'read_panel_messages', { panelId: id }), agent)
  const row = call(c.host, 'agent')

  await test.step('reveal the live agent window', async () => {
    await subjectLink(row).click()
    await expect.poll(activePanel).toBe(agent)
  })

  await test.step('read the agent subject as plain text after its window closes', async () => {
    await page.evaluate(id => window.__cateE2E!.closePanel(id), agent)
    await returnToChat(c.panelId, c.nodeId)
    await expect(plainSubject(row)).toBeVisible()
    await expect(plainSubject(row)).toHaveText(agent)
    await expect(row.getByTestId('activity-meta')).toHaveText('window closed')
    await expect(subjectLink(row)).toHaveCount(0)
  })
})

test('T-E-3b.2.01 an agent error is one summary row that expands to the full raw error', { annotation: [
  { type: 'requirement', description: 'REQ-015: When a run returns an unclassified error, the system shall show one aligned error row with the “Error” verb and “Agent response stopped” summary.' },
  { type: 'requirement', description: 'REQ-015: When a run returns an unclassified error, the system shall explain the unknown reason and prompt the user to review technical details before trying again.' },
  { type: 'requirement', description: 'REQ-015: While the error row is collapsed, the system shall hide its raw provider error.' },
  { type: 'requirement', description: 'REQ-015: When the user expands the error row, the system shall display the complete provider error verbatim.' },
  { type: 'requirement', description: 'REQ-015: When the user collapses the error row, the system shall hide its technical details.' },
] }, async () => {
  const raw = '400 {"type":"error","error":{"type":"invalid_request_error","message":"Claude Code 2.1.251 does not support this model; version 2.1.280 or newer is required.","details":{"error_code":"claude_code_version_too_old"}},"request_id":"req_011CfoBGNLX5eeHxMdsmi2yn"}'
  const c = await chat([tool('ok', 'bash', { command: 'pwd' }, workspace), { type: 'system', id: 'failure', text: raw, kind: 'error' }])
  const messageId = 'failure'
  const message = c.host.getByTestId(`message-id-${messageId}`)
  const row = activityFamily(message, 'error')
  const details = message.getByTestId('activity-error-details')

  await test.step('read the aligned summary with no raw provider error', async () => {
    await expect(row).toHaveCount(1)
    await expect(row).toHaveAttribute('data-activity-failed', 'true')
    await expect(row.getByTestId('activity-verb')).toHaveText('Error')
    await expect(row.getByTestId('activity-subject')).toHaveText('Agent response stopped')
    await expect(message).toContainText('The agent stopped for an unknown reason. Review the technical details, then try again.')
    await expect(message).not.toContainText('request_id')
    const [rowBox, toolBox] = await Promise.all([row.boundingBox(), activityFamily(call(c.host, 'ok'), 'command').boundingBox()])
    expect(rowBox).not.toBeNull()
    expect(toolBox).not.toBeNull()
    expect(Math.abs(rowBox!.x - toolBox!.x)).toBeLessThan(1)
  })

  await test.step('expand and read the verbatim provider error', async () => {
    await row.getByRole('button', { name: 'Expand details' }).click()
    await expect(details).toHaveText(raw)
  })

  await test.step('collapse the row to hide the provider error', async () => {
    await row.getByRole('button', { name: 'Collapse details' }).click()
    await expect(details).toHaveCount(0)
  })
})

async function keyboardFileRow() {
  const target = file('src/deep/a-file-with-a-long-name.ts', 'content')
  const existing = await openFile(page, target, { x: 1000, y: 100 })
  const c = await chat([tool('file', 'read', { path: target, offset: 12, limit: 5 }, 'content')])
  const row = activityFamily(call(c.host, 'file'), 'file')
  return { target, existing, row, subject: row.getByTestId('activity-subject') }
}

async function keyboardChevron() {
  const { row, subject } = await keyboardFileRow()

  await test.step('focus the file subject to see its folder', async () => {
    await subject.focus()
    await expect(row.getByTestId('activity-path')).toHaveCSS('opacity', '1')
    await expect(row.getByTestId('activity-path')).toContainText('src/deep')
  })

  await test.step('Tab to the chevron and press Enter to expand the details', async () => {
    await page.keyboard.press('Tab')
    await expect(row.getByRole('button', { name: 'Expand details' })).toBeFocused()
    await page.keyboard.press('Enter')
  })

  return { actual: () => row.getByRole('button', { name: 'Collapse details' }).isVisible(), expected: true }
}

async function copyPath() {
  const { target, subject } = await keyboardFileRow()
  await focusWindowOf(app, page)
  await app.evaluate(({ clipboard }) => clipboard.writeText('previous clipboard value'))
  await subject.click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Copy path' }).click()
  return { actual: () => app.evaluate(({ clipboard }) => clipboard.readText()), expected: target }
}

async function keyboardSubject() {
  const { existing, subject } = await keyboardFileRow()
  await subject.focus()
  await page.keyboard.press('Enter')
  return { actual: activePanel, expected: existing.panelId }
}

async function fileRowFits(theme: string, width: number) {
  // Arrange
  const target = file('src/deep/a-file-with-a-long-name.ts', 'content')
  const c = await chat([tool('file', 'read', { path: target, offset: 12, limit: 5 }, 'content')])
  const row = activityFamily(call(c.host, 'file'), 'file')

  // Act
  await page.evaluate(theme => window.__cateE2E!.setTheme(theme), theme)
  await page.evaluate(({ id, width }) => window.__cateE2E!.resizeNode(id, { width, height: 650 }), { id: c.nodeId, width })

  // Assert
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe(theme === 'dark-warm' ? 'dark' : 'light')
  await expect.poll(() => page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)?.size.width, c.nodeId)).toBe(width)
  await expect(row).toBeVisible()
  return { actual: () => row.evaluate(element => element.scrollWidth <= element.clientWidth), expected: true }
}

async function reducedMotion() {
  const c = await chat([tool('running', 'bash', { command: 'npm run build' }, undefined, 'running')])
  const running = call(c.host, 'running').getByTestId('activity-text')
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect(running).not.toHaveCSS('animation-name', 'none')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await expect(running).toHaveCSS('animation-name', 'none')
  // The sweep is replaced by a static lighter verb: --text-secondary, not the resting --text-muted.
  const verb = await running.getByTestId('activity-verb').evaluate(element => {
    const probe = document.createElement('span')
    probe.style.color = 'var(--text-secondary)'
    document.body.append(probe)
    const token = getComputedStyle(probe).color
    probe.remove()
    return { color: getComputedStyle(element).color, token }
  })
  return { actual: () => verb.color, expected: verb.token }
}

const presentationScenarios = [
  { title: 'keyboard focus shows the folder and reaches the expandable chevron', run: keyboardChevron, annotation: [
    { type: 'requirement', description: 'REQ-001: When the file subject receives keyboard focus, the system shall show its folder path.' },
    { type: 'requirement', description: 'REQ-005: When the user presses Tab from the file subject, the system shall move focus to the details chevron.' },
    { type: 'requirement', description: 'REQ-005: When the user presses Enter on the details chevron, the system shall expand the row’s details.' },
  ] },
  { title: 'Copy path copies the full file path', run: copyPath, annotation: [
    { type: 'requirement', description: 'REQ-005: When the user chooses Copy path from a file subject’s context menu, the system shall copy the full file path.' },
  ] },
  { title: 'Enter on a file subject refocuses its editor', run: keyboardSubject, annotation: [
    { type: 'requirement', description: 'REQ-005: When the user presses Enter on a file subject whose file is open, the system shall focus the existing editor.' },
  ] },
  { title: 'the dark-warm file row fits the 680 px chat', run: () => fileRowFits('dark-warm', 680), annotation: [
    { type: 'requirement', description: 'REQ-001: While the chat uses dark-warm at 680 pixels, the system shall fit the file row within the chat’s width.' },
  ] },
  { title: 'the dark-warm file row fits the 360 px chat', run: () => fileRowFits('dark-warm', 360), annotation: [
    { type: 'requirement', description: 'REQ-001: While the chat uses dark-warm at 360 pixels, the system shall fit the file row within the chat’s width.' },
  ] },
  { title: 'the one-light file row fits the 680 px chat', run: () => fileRowFits('one-light', 680), annotation: [
    { type: 'requirement', description: 'REQ-001: While the chat uses one-light at 680 pixels, the system shall fit the file row within the chat’s width.' },
  ] },
  { title: 'the one-light file row fits the 360 px chat', run: () => fileRowFits('one-light', 360), annotation: [
    { type: 'requirement', description: 'REQ-001: While the chat uses one-light at 360 pixels, the system shall fit the file row within the chat’s width.' },
  ] },
  { title: 'reduced motion replaces the running sweep with a static lighter verb', run: reducedMotion, annotation: [
    { type: 'requirement', description: 'REQ-005: While reduced motion is enabled, the system shall render a running activity verb in the static lighter color without sweeping animation.' },
  ] },
]

for (const scenario of presentationScenarios) {
  test(`T-E-007 ${scenario.title}`, { annotation: scenario.annotation }, async () => {
    const { actual, expected } = await scenario.run()
    await expect.poll((): string | boolean | null | Promise<string | boolean | null> => actual()).toBe(expected)
  })
}

function pdfFile() {
  const content = 'BT /F1 18 Tf 40 100 Td (Activity PDF) Tj ET'
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${content.length} >>\nstream\n${content}\nendstream`]
  let pdf = '%PDF-1.4\n'; const offsets = [0]
  objects.forEach((object, index) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${index + 1} 0 obj\n${object}\nendobj\n` })
  const xref = Buffer.byteLength(pdf)
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`
  return file('activity.pdf', pdf)
}

function wordFile() {
  return file('activity.docx', Buffer.from(zipSync({
    '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    '_rels/.rels': strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    'word/document.xml': strToU8('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Activity Word document</w:t></w:r></w:p></w:body></w:document>'),
  })))
}

function imageFile() {
  return file('activity.png', Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a7wAAAABJRU5ErkJggg==', 'base64'))
}

const documents = [
  { format: 'a PDF', create: pdfFile, annotation: {
    type: 'requirement',
    description: 'REQ-006: When the user selects the name of a PDF in an activity row, the system shall open that file in the document viewer without mounting a text editor.',
  }, visible: (host: Locator) => host.getByTestId('document-pdf-pages') },
  { format: 'a Word document', create: wordFile, annotation: {
    type: 'requirement',
    description: 'REQ-006: When the user selects the name of a Word document in an activity row, the system shall open that file in the document viewer without mounting a text editor.',
  }, visible: (host: Locator) => host.getByText('Activity Word document', { exact: true }) },
  { format: 'an image', create: imageFile, annotation: {
    type: 'requirement',
    description: 'REQ-006: When the user selects the name of an image in an activity row, the system shall open that file in the document viewer without mounting a text editor.',
  }, visible: (host: Locator) => host.getByTestId('document-image') },
]

for (const scenario of documents) {
  test(`T-E-008 ${scenario.format} opens in the document viewer`, { annotation: scenario.annotation }, async () => {
    const target = scenario.create()
    const c = await chat([tool('doc', 'workspace_read', { path: target }, { sections: [] })])
    await subjectLink(call(c.host, 'doc')).click()
    await place()
    const host = panelHost((await activePanel())!)
    await expect(scenario.visible(host)).toBeVisible()
    await expect(sourceEditor(host)).toHaveCount(0)
  })
}

async function afterTranscriptLayout(transcript: Locator) {
  // Both the layout-effect restore and any resulting ResizeObserver restore
  // must have had a rendering turn before we sample the offset.
  return transcript.evaluate(element => new Promise<number>(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve(element.scrollTop)))
  }))
}

async function growGroup(c: Awaited<ReturnType<typeof chat>>, header: Locator, messages: CodingMessage[], source: string) {
  messages.splice(4, 0, tool('new', 'read', { path: source, offset: 3 }, 'third'))
  await page.evaluate(({ id, messages }) => window.__cateE2E!.setCateAgentChatMessages(id, messages), { id: c.chatId, messages })
  await expect(call(c.host, 'new')).toHaveCount(1)
  await expect(header.getByTestId('activity-meta')).toHaveText('3 reads')
}

async function expandGroup(c: Awaited<ReturnType<typeof chat>>, header: Locator) {
  const chevron = header.getByRole('button', { name: 'Expand details' })
  const secondRead = call(c.host, 'b')
  await expect(secondRead).toBeHidden()
  // Clicking an already visible chevron cannot scroll the transcript to the target.
  await expect(chevron).toBeInViewport()
  await chevron.click()
  await expect(header.getByRole('button', { name: 'Collapse details' })).toBeVisible()
  await expect(secondRead).toBeVisible()
}

const readerScenarios = [
  { action: 'a group gains a call', run: growGroup, annotation: {
    type: 'requirement',
    description: 'REQ-007: While the reader is scrolled up in the transcript, the system shall preserve the transcript’s scroll position when an activity group gains a call.',
  } },
  { action: 'the reader expands a group', run: expandGroup, annotation: {
    type: 'requirement',
    description: 'REQ-007: While the reader is scrolled up in the transcript, the system shall preserve the transcript’s scroll position when the reader expands a group’s detail.',
  } },
]

for (const scenario of readerScenarios) {
  test(`T-E-009 the transcript keeps its reading position when ${scenario.action}`, { annotation: scenario.annotation }, async () => {
    // Arrange
    const source = file('a.ts', 'content')
    const messages: CodingMessage[] = Array.from({ length: 25 }, (_, i) => ({
      type: 'assistant', id: `text-${i}`, text: `Paragraph ${i}. ` + 'Long content for scroll verification. '.repeat(10), streaming: false,
    }))
    messages.splice(2, 0, tool('a', 'read', { path: source }, 'content'), tool('b', 'read', { path: source, offset: 2 }, 'second'))
    const c = await chat(messages)
    const transcript = c.host.getByTestId('pi-transcript')
    const header = groupHeader(groupFor(c.host, 'a'))
    await expect(header.getByTestId('activity-meta')).toHaveText('2 reads')
    await transcript.evaluate(element => {
      element.dispatchEvent(new WheelEvent('wheel', { deltaY: -10000, bubbles: true }))
      element.scrollTop = 180
      element.dispatchEvent(new Event('scroll', { bubbles: true }))
      element.dispatchEvent(new Event('scrollend'))
    })
    const top = await afterTranscriptLayout(transcript)
    expect(top).toBeGreaterThan(0)
    expect(await transcript.evaluate(element => element.scrollHeight - element.clientHeight - element.scrollTop)).toBeGreaterThan(120)

    // Act and confirm the transcript actually changed.
    await scenario.run(c, header, messages, source)

    // Assert
    expect(await afterTranscriptLayout(transcript)).toBe(top)
  })
}
