// Panel owner zone — the owner dot and card, recolor, inviting and removing contributors, Needs You in the Kanban header, the team pause, and ownership history — Phase 15 (REQ-004, REQ-005, REQ-007, REQ-008, REQ-009, REQ-010, REQ-013, REQ-015, REQ-041)
// Test Plan: panel-consistency §4.2, §4.3.1
// The board fixture (fixtures/board-test.ts), one app per test; T-E-006 uses the team
// fixture (fixtures/team.ts) for a team of two, closed in afterEach. Agent work is real
// `cooperate` CLI runs in the fixture's actor terminal ("Board Owner").

import { panelTitle, windowTab } from './fixtures/window-tabs'
import { test, expect } from './fixtures/board-test'
import { createHumanBoard, expandWorkspaceTree, readBoardFolder } from './fixtures/board'
import { answerNativeMenus, menusShown, pickNextMenuItem } from './fixtures/nativeMenu'
import path from 'node:path'
import { readFileSync, writeFileSync } from 'node:fs'
import { parse, stringify } from 'yaml'
import { cate, runCate, runInCateTerminal } from './fixtures/workspace-cli-terminal'
import { getNodeRect } from './fixtures/electron-app'
import { launchTeamFixture } from './fixtures/team'
import { ACCENT_COLORS } from '../src/shared/colors'
import type { BoardMutationResult } from '../src/shared/boards'

let team: Awaited<ReturnType<typeof launchTeamFixture>> | undefined

test.afterEach(async () => { team?.release(); await team?.close(); team = undefined })

test('T-E-003 recoloring an agent from its Navigator window row recolors its owner dot and its mark in the owner card', async ({ boardFixture: f }) => {
  await f.create(); await f.showPanel()
  const dot = panelTitle(f.boardPanel()).locator('[data-owner-dot]')
  const card = f.page.getByRole('dialog', { name: 'Owner card' })
  await expect(dot).toHaveAttribute('aria-label', 'Owner: Board Owner')
  // Agents are recolored from the Navigator: the agent's terminal row in
  // Windows offers Change color while the terminal is bound to the agent.
  expect(ACCENT_COLORS).toContain('#d05c5c')
  const terminalPanel = await f.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)?.panelId ?? id, f.terminal)
  await expandWorkspaceTree(f.page)
  await answerNativeMenus(f.app)
  await pickNextMenuItem(f.app, 'color:#d05c5c')
  await f.page.locator(`[data-nav-section-body="windows"] [data-window-row="${terminalPanel}"]`).click({ button: 'right' })
  await expect.poll(() => menusShown(f.app).then(menus => menus.length)).toBe(1)
  const workspaceId = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
  await expect.poll(async () => (await f.page.evaluate(id => window.electronAPI.actorList(id), workspaceId))
    .find(actor => actor.id === f.actor.id)?.color).toBe('#d05c5c')
  await expect(dot.locator('[data-owner-mark]')).toHaveCSS('background-color', 'rgb(208, 92, 92)')
  await dot.click()
  await expect(card.locator('[data-owner-section="Owner"] [data-owner-mark]').first()).toHaveCSS('background-color', 'rgb(208, 92, 92)')
})

test('T-E-009 removing a contributor with an assigned card unassigns the card after confirming', async ({ boardFixture: f }) => {
  // Arrange: Scout is invited from the owner card and has a card assigned.
  const board = await f.create(); const guest = await f.terminalActor('Scout'); await f.showPanel()
  const dot = panelTitle(f.boardPanel()).locator('[data-owner-dot]')
  await dot.click()
  const card = f.page.getByRole('dialog', { name: 'Owner card' })
  await card.getByRole('button', { name: '＋ Invite', exact: true }).click()
  await card.getByRole('button', { name: 'Scout', exact: true }).click()
  await expect.poll(() => readBoardFolder(path.join(f.workspace, board.path)).board.participants).toContain(guest.actor.id)
  const assigned = await f.add(board.id, 'Assigned work', ['--assign', guest.actor.id])
  // Act: remove Scout; the card says what happens to the assigned card before it is confirmed.
  await card.getByRole('button', { name: 'Remove contributor Scout', exact: true }).click()
  await expect(card).toContainText('1 card becomes unassigned')
  await card.getByRole('button', { name: 'Remove', exact: true }).click()
  // Assert: Scout is no longer a contributor and the card has no assignee.
  await expect.poll(() => readBoardFolder(path.join(f.workspace, board.path)).board.participants).not.toContain(guest.actor.id)
  await expect.poll(() => readBoardFolder(path.join(f.workspace, board.path)).cards.find(card => card.fields.id === assigned.id)?.fields.assignee).toBeNull()
})

test('T-E-002 a user-created board opens contributor management from its owner mark, and a user-only Editor has no mark',
  { annotation: { type: 'covers', description: 'T-E-008' } }, async ({ boardFixture: f }) => {
  const workspaceId = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId()!)
  const result = await f.page.evaluate(workspaceId => window.electronAPI.boardOp({ workspaceId, operation: 'create', args: { name: 'Human board', visibility: 'workspace' } }), workspaceId) as BoardMutationResult
  expect(result.ok).toBe(true)
  await runCate(f.page, f.terminal, 'board', 'open', path.join(f.workspace, result.board!.path))
  const { panelId } = await f.showPanel()
  const dot = windowTab(f.page, panelId).locator('[data-owner-dot]')
  const card = f.page.getByRole('dialog', { name: 'Owner card' })
  const humanName = await f.page.evaluate(async workspaceId => (await window.electronAPI.boardState({ workspaceId })).actors.find(actor => actor.kind === 'human')!.displayName, workspaceId)
  await expect(dot).toHaveAttribute('aria-label', `Owner: ${humanName}`)
  await dot.click()
  await card.getByRole('button', { name: '＋ Invite', exact: true }).click()
  await card.getByRole('button', { name: 'Board Owner', exact: true }).click()
  await expect.poll(() => readBoardFolder(path.join(f.workspace, result.board!.path)).board.participants).toContain(f.actor.id)
  // `.group` is each contributor row in the card (OwnerCard.tsx:66); rows have no role or data attribute.
  await expect(card.locator('[data-owner-section="Contributors"] .group').filter({ hasText: 'Board Owner' })).toContainText('invited')
  await runCate(f.page, f.terminal, 'board', 'add', 'Human board', 'Agent contribution')
  await expect(dot).toHaveCount(1)
  await expect(dot).toHaveAttribute('aria-label', `Owner: ${humanName}`)
  // An Editor only the user has used shows nothing in the Owner zone (REQ-004 c1, c4).
  const editorNode = await f.page.evaluate(() => window.__cateE2E!.createEditor({ x: 900, y: 120 }))
  const editorHeader = f.page.locator(`[data-node-id="${editorNode}"] [data-window-title]`)
  await expect(editorHeader).toBeVisible()
  await expect(editorHeader.locator('[data-owner-dot]')).toHaveCount(0)
  await expect(editorHeader.getByRole('button', { name: 'Invite contributors', exact: true })).toHaveCount(0)
})

test('T-E-011 a question puts one pill in a human-owned board title and reveals the half-hidden board with its slideout', async ({ boardFixture: f }) => {
  const board = await createHumanBoard(f, 'Question board')
  const { nodeId, panelId } = await f.showPanel()
  const created = await f.page.evaluate(board => window.electronAPI.boardOp({ workspaceId: window.__cateE2E!.selectedWorkspaceId()!, operation: 'add', args: { board, title: 'Question card' } }), board.id) as BoardMutationResult
  expect(created.ok).toBe(true); const card = created.card!
  // The renderer's panel list can lead main's debounced registry publication.
  await expect.poll(() => f.page.evaluate(panelId => window.electronAPI.panelAttribution(window.__cateE2E!.selectedWorkspaceId()!, panelId), panelId), { timeout: 20000 }).toMatchObject({ ok: true })
  const pill = windowTab(f.page, panelId).locator('[data-panel-needs-input]')
  const form = f.page.getByRole('dialog').filter({ hasText: 'Which source for this card?' })
  const nodeRect = () => getNodeRect(f.page, nodeId)
  const windowHeight = await f.page.evaluate(() => window.innerHeight)
  let asking!: ReturnType<typeof runInCateTerminal>

  await test.step('an agent asks about the card: one pill in the Kanban header, no strip above the board, and the slideout already out', async () => {
    asking = runInCateTerminal(f.page, f.terminal, cate('ask', 'Which source for this card?', '--card', card.id, '--panel', panelId), 100000)
    let completed: { code: number; output: string } | undefined
    void asking.then(result => { completed = result }).catch(() => undefined)
    await expect.poll(async () => {
      if (completed) throw new Error(`Ask exited before presenting a question: ${completed.output}`)
      return JSON.stringify((await f.page.evaluate(() => window.electronAPI.interruptState())).pending)
    }, { timeout: 20000 }).toContain('Which source for this card?')
    await expect(pill).toBeVisible()
    await expect(pill).toHaveCount(1)
    await expect(f.page.locator(`[data-panel-host="${panelId}"] > [data-panel-needs-input]`)).toHaveCount(0)
    // Precondition: the question shows as soon as it is asked (REQ-030), so the click below must bring the board back.
    await expect(form).toBeVisible()
  })

  await test.step('the board is moved half below the bottom edge of the window, its header still showing', async () => {
    const shown = (await nodeRect())!
    const origin = await f.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)!.origin, nodeId)
    const zoom = await f.page.evaluate(() => window.__cateE2E!.zoom())
    await f.page.evaluate(({ id, x, y }) => window.__cateE2E!.moveNode(id, { x, y }), { id: nodeId, x: origin.x, y: origin.y + (windowHeight - shown.height / 2 - shown.y) / zoom })
    await expect.poll(async () => { const rect = (await nodeRect())!; return rect.y + rect.height }).toBeGreaterThan(windowHeight)
    await expect(pill).toBeVisible()
  })

  await test.step('clicking the pill brings the whole board into view with the question beside it', async () => {
    await pill.click()
    await expect.poll(async () => { const rect = (await nodeRect())!; return rect.y >= 0 && rect.y + rect.height <= windowHeight }).toBe(true)
    await expect(form).toBeVisible()
  })

  await test.step('the answer is sent from the slideout and reaches the agent', async () => {
    await form.getByRole('textbox').first().fill('Use the first source')
    await form.getByRole('button', { name: 'Send', exact: true }).click()
    expect((await asking).code).toBe(0)
    await expect(form).toHaveCount(0)
    await expect.poll(async () => JSON.stringify((await f.page.evaluate(() => window.electronAPI.interruptState())).pending)).not.toContain('Which source for this card?')
  })
})

test('T-E-006 in a team of two, the header pause on a board a sub-agent owns pauses the whole team and then offers Resume', async () => {
  team = await launchTeamFixture('hold')
  const f = team
  const board = await f.create(); const card = await f.add(board.id, 'Team task')
  const worker = await f.spawn(card.id, 'Header worker')
  const folder = path.join(f.workspace, board.path)
  const configPath = path.join(folder, 'board.yaml')
  const config = parse(readFileSync(configPath, 'utf8'))
  config.owner = worker.actorId; config.participants = [...new Set([...config.participants, worker.actorId])]
  writeFileSync(configPath, stringify(config))
  const first = await f.showPanel()
  await f.page.evaluate(id => window.__cateE2E!.closePanel(id), first.panelId)
  await expect(f.boardPanel()).toHaveCount(0)
  await runCate(f.page, f.terminal, 'board', 'open', folder)
  await f.showPanel()
  await expect(panelTitle(f.boardPanel()).locator('[data-owner-dot]')).toHaveAttribute('aria-label', /Header worker/)
  await expect(panelTitle(f.boardPanel()).locator('[data-owner-parent]')).toHaveCount(1)
  const pause = panelTitle(f.boardPanel()).getByRole('button', { name: 'Pause', exact: true })
  await expect(pause).toHaveCount(1); await pause.click()
  await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.pauseState())).toMatchObject({ teams: [f.actor.id] })
  await panelTitle(f.boardPanel()).getByRole('button', { name: /^Resume ·/ }).click()
  await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.pauseState())).toMatchObject({ teams: [] })
})

test('T-E-004 an agent-owned terminal\'s dot opens its owner card with its owner and creator, and the dot and card follow typing to take over, Give it back, release and Force release claim within one second',
  { annotation: { type: 'covers', description: 'T-E-005' } }, async ({ boardFixture: f }) => {
  // Arrange: the agent claims its own terminal, which sits alone on screen.
  const panelId = await f.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)!.panelId!, f.terminal)
  expect(panelId).toBeTruthy()
  await runCate(f.page, f.terminal, 'panel', 'claim', panelId)
  const nodeId = await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id)!, panelId)
  await f.page.evaluate(id => { window.__cateE2E!.resetViewport(); window.__cateE2E!.moveNode(id, { x: 360, y: 180 }) }, nodeId)
  const panel = f.page.locator(`[data-panel-host="${panelId}"]`)
  const dot = windowTab(f.page, panelId).locator('[data-owner-dot]')
  const ownerCard = f.page.getByRole('dialog', { name: 'Owner card' })
  const workspaceId = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId()!)
  const actors = await f.page.evaluate(id => window.electronAPI.actorList(id), workspaceId)
  const human = actors.find(actor => actor.kind === 'human')!
  const creatorId = (await f.page.evaluate(id => window.__cateE2E!.panelIdentity(id), panelId))!.creatorActorId
  // The renderer's actor list carries no ids; the fixture's terminal is created by the person.
  expect(creatorId).toMatch(/^human:/)
  const creatorName = human.displayName
  await expect(dot).toHaveAttribute('aria-label', `Owner: ${f.actor.displayName}`, { timeout: 1000 })

  await test.step('the dot opens the owner card: the agent as owner, and who created the terminal', async () => {
    await f.page.evaluate(id => window.__cateE2E!.focusPanel(id), panelId)
    await dot.click()
    await expect(ownerCard.locator('[data-owner-section="Owner"]')).toContainText(f.actor.displayName)
    await expect(ownerCard.locator('[data-owner-section="Owner"]')).toContainText('Owner · agent')
    await expect(ownerCard.locator('[data-owner-section="Owner"]')).toContainText(`Created by ${creatorName}`)
    await dot.click()
    await expect(ownerCard).toHaveCount(0)
  })

  await test.step('the person types in the terminal and takes it over', async () => {
    // `.xterm` is xterm.js's own root element (no role or test id); clicking it gives the terminal keyboard focus.
    await panel.locator('.xterm').click()
    // A space before the next command line does not change what the shell runs.
    await f.page.keyboard.type(' ')
    await expect(dot).toHaveAttribute('aria-label', `Owner: ${human.displayName}`, { timeout: 1000 })
    await dot.click()
    await expect(ownerCard).toContainText(`${human.displayName} took over from ${f.actor.displayName}`, { timeout: 1000 })
    await dot.click()
    await expect(ownerCard).toHaveCount(0)
  })

  await test.step('the agent asks for it back and the person clicks Give it back', async () => {
    await runCate(f.page, f.terminal, 'panel', 'request-claim', panelId, '--narrative', 'Continue the owner-card test')
    const request = f.page.locator('[data-question-slideout]').filter({ hasText: 'Continue the owner-card test' })
    await request.getByRole('button', { name: 'Give it back', exact: true }).click()
    await expect(dot).toHaveAttribute('aria-label', `Owner: ${f.actor.displayName}`, { timeout: 1000 })
    await dot.click()
    await expect(ownerCard).toContainText(`Returned to ${f.actor.displayName}`, { timeout: 1000 })
    await dot.click()
    await expect(ownerCard).toHaveCount(0)
  })

  await test.step('the agent releases it: released, with an agent among its contributors, it is the person\'s (REQ-004 c5)', async () => {
    await runCate(f.page, f.terminal, 'panel', 'release', panelId)
    await expect(dot).toHaveAttribute('aria-label', `Owner: ${human.displayName}`, { timeout: 1000 })
  })

  await test.step('the agent claims it again, and the person picks Force release claim from the window\'s tab menu', async () => {
    await runCate(f.page, f.terminal, 'panel', 'claim', panelId)
    await expect(dot).toHaveAttribute('aria-label', `Owner: ${f.actor.displayName}`, { timeout: 1000 })
    // An idle agent is released without the confirmation an active one gets.
    await f.page.evaluate(id => window.__cateE2E!.actorActivitySet(id, 'idle'), f.actor.id)
    await answerNativeMenus(f.app)
    await pickNextMenuItem(f.app, 'force-release')
    await f.page.locator(`[data-node-id="${nodeId}"] [data-dock-panel-id="${panelId}"]`).click({ button: 'right' })
    await expect.poll(async () => (await menusShown(f.app)).flat().map(item => item.id)).toContain('force-release')
    await expect(dot).toHaveAttribute('aria-label', `Owner: ${human.displayName}`, { timeout: 1000 })
    await dot.click()
    await expect(ownerCard).toContainText(`New owner ${human.displayName} (released)`, { timeout: 1000 })
    await expect(panel.locator('[data-panel-owner-badge], [data-terminal-title-row]')).toHaveCount(0)
  })
})
