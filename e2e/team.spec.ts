// Team control — fan-out, escalation, pause, take-over, forced exits and restart for terminal-hosted workers — Phase 5.2 (REQ-027–REQ-031, REQ-033–REQ-038)
// Test Plan: phase-5-multi-agent-research §4.2
// Each test launches its own app, workspace and profile through launchTeamFixture
// (fixtures/team.ts): an Orchestrator terminal running the real `cooperate` CLI, and a
// `fixture-worker` role whose workers are real terminals running fixtures/worker.sh →
// team-worker.cjs, held until the test writes the control folder's `release` file. The
// CLI's output, the board folder on disk and the Needs Input list, board panel, sidebar and
// panel badges are checked. T-I-5.2.13 runs here because it needs a real terminal agent.
// T-E-5.2.01 is in cooperate-cli.spec.ts. Apps close in afterEach so a failure keeps its evidence.

import { currentWorkspaceButton } from './fixtures/switcher-app'
import { BRAND } from '../src/shared/brand'
import { SLIDEOUT_GAP } from '../src/renderer/questionSlideout/placement'
import { test, expect } from '@playwright/test'
import path from 'node:path'
import http from 'node:http'
import { bringNodeIntoView, closeApp, focusHiddenWindow, launchApp, removeTempFolders } from './fixtures/electron-app'
import { existsSync, writeFileSync, readFileSync } from 'node:fs'
import type { ElectronApplication, Page } from 'playwright'
import { launchTeamFixture } from './fixtures/team'
import { readBoardFolder } from './fixtures/board'
import { cate, runCate, runInCateTerminal } from './fixtures/workspace-cli-terminal'

test.use({ actionTimeout: 10000 })

type TeamFixture = Awaited<ReturnType<typeof launchTeamFixture>>
let fixture: TeamFixture | undefined
let server: http.Server | undefined
let restarted: ElectronApplication | undefined
let originalQuit = false

async function launch(...args: Parameters<typeof launchTeamFixture>): Promise<TeamFixture> {
  fixture = await launchTeamFixture(...args)
  return fixture
}

test.afterEach(async () => {
  if (restarted) await closeApp(restarted)
  // An app that already quit for a restart only leaves its folders behind.
  if (fixture && originalQuit) removeTempFolders(fixture.userData, fixture.workspace)
  else await fixture?.close()
  if (server) { const open = server; await new Promise<void>(resolve => open.close(() => resolve())) }
  fixture = undefined; server = undefined; restarted = undefined; originalQuit = false
})

/** Since a32ef57d a click in a browser is inspection and leaves the agent's
 *  claim alone; a trusted human write (here typing into a field) takes the panel over.
 *  The guest page is found by its URL and driven with real input events.
 *  sendInputEvent is asynchronous, so the click may not have focused the
 *  field when the next call runs; text inserted then lands nowhere and no write is
 *  reported. The helper waits for the page to be on screen before clicking, then until
 *  the field holds focus, and checks the text arrived. */
async function humanEditsBrowser(f: { app: ElectronApplication }, url: string): Promise<void> {
  // Every call into the guest is bounded and named, so a guest that stops answering
  // fails the step that stalled instead of running out the whole test's time.
  const inGuest = <T>(step: string, action: 'eval' | 'click' | 'insert', value: string) => f.app.evaluate(async ({ webContents }, { target, step, action, value }) => {
    const guest = webContents.getAllWebContents().find(contents => contents.getURL().startsWith(target))
    if (!guest) throw new Error(`${step}: no guest page at ${target}`)
    const work = (async () => {
      if (action === 'eval') return await guest.executeJavaScript(value) as unknown
      if (action === 'insert') return void await guest.insertText(value)
      guest.focus()
      const center = await guest.executeJavaScript(`(() => { const r = document.querySelector(${JSON.stringify(value)}).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })()`)
      // Native input takes zoomed coordinates, while the field bounds are CSS pixels.
      const zoom = guest.getZoomFactor()
      const point = { x: Math.round(center.x * zoom), y: Math.round(center.y * zoom) }
      guest.sendInputEvent({ type: 'mouseDown', ...point, button: 'left', clickCount: 1 })
      guest.sendInputEvent({ type: 'mouseUp', ...point, button: 'left', clickCount: 1 })
    })()
    return await Promise.race([work, new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error(`${step}: the guest page did not answer in 10 s (loading: ${guest.isLoading()}, destroyed: ${guest.isDestroyed()}, crashed: ${guest.isCrashed()})`)), 10_000))])
  }, { target: url, step, action, value }) as Promise<T>
  // The page is drawn (live) only once its node is focused, a frame or an IPC round trip after the
  // focusing click; until then its viewport is 0 × 0 and a click lands nowhere. Click once it is on screen.
  await expect.poll(() => inGuest<boolean>('read the page\'s viewport', 'eval', 'innerWidth > 0 && innerHeight > 0'), { message: 'the browser page is on screen' }).toBe(true)
  await inGuest('click the field', 'click', '#edit')
  await expect.poll(() => inGuest<string>('read the focused element', 'eval', 'document.activeElement ? document.activeElement.id : ""'), { message: 'the click focuses the field' }).toBe('edit')
  await inGuest('type into the field', 'insert', 'Human edit')
  await expect.poll(() => inGuest<string>('read the field', 'eval', 'document.querySelector("#edit").value'), { message: 'the typed text reaches the field' }).toBe('Human edit')
}

/** Run one of the current workspace's actions from the workspace name’s context menu. */
async function workspaceAction(page: Page, action: 'pause' | 'resume'): Promise<void> {
  await currentWorkspaceButton(page).click({ button: 'right' })
  const button = page.getByTestId(`workspace-action-${action}`)
  await expect(button).toBeEnabled()
  await button.click()
}

test('T-I-5.2.13 real terminal first fan-out asks and persists a grant reused by a second session', async () => {
  test.setTimeout(180000)
  const f = await launch('done', false)
  const first = runInCateTerminal(f.page, f.terminal, cate('agent', 'spawn', '--goal', 'Verify the first source', '--role', 'fixture-worker', '--task', 'Check first source', '--name', 'First Worker', '--narrative', 'Delegate the independent source check'), 60000)
  const region = f.page.getByRole('region', { name: 'Needs Input' })
  const row = region.locator('[data-interrupt-id]').filter({ hasText: 'authorize' })
  await expect(row).toHaveCount(1)
  await expect(row).toContainText('Orchestrator')
  await row.getByRole('button', { name: /^Reveal/ }).click()
  await expect(f.page.getByText('Orchestrator wants to spawn 1 worker(s)', { exact: false })).toBeVisible()
  const kind = f.actor.id.split(':')[1]
  await f.page.getByRole('radio', { name: `Allow ${kind} to spawn in this workspace`, exact: true }).click()
  await f.page.getByRole('button', { name: 'Send', exact: true }).click()
  const firstResult = await first
  expect(firstResult.code, firstResult.output).toBe(0)
  const firstWorker = JSON.parse(firstResult.output)
  await expect.poll(() => f.info().some(info => info.actorId === firstWorker.actorId)).toBe(true)
  const workspaceId = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
  await expect.poll(() => JSON.parse(readFileSync(path.join(f.userData, 'actor-capabilities.json'), 'utf8')).spawnScopes).toEqual(expect.arrayContaining([{ agentKind: kind, workspaceId }]))
  await expect(row).toHaveCount(0)
  const second = await f.terminalActor('Second Orchestrator')
  expect(second.actor.id.split(':')[1]).toBe(kind)
  expect(second.actor.id).not.toBe(f.actor.id)
  const secondWorker = JSON.parse(await runCate(f.page, second.terminal, 'agent', 'spawn', '--goal', 'Verify the second source', '--role', 'fixture-worker', '--task', 'Check second source', '--name', 'Second Worker'))
  await expect.poll(() => f.info().some(info => info.actorId === secondWorker.actorId)).toBe(true)
  await expect(row).toHaveCount(0)
  f.release()
})

test('T-E-5.2.02 real CLI fan-out appears in the CLI tree and the team view and returns typed card results', async () => {
  test.setTimeout(180000)
  const f = await launch()
  const board = await f.create('Team research', ['--at', 'team-board'])
  const cards = [await f.add(board.id, 'First source'), await f.add(board.id, 'Second source')]
  const a = await f.spawn(cards[0].id, 'Researcher One')
  const b = await f.spawn(cards[1].id, 'Researcher Two')
  const tree = await runCate(f.page, f.terminal, 'agent', 'list', '--tree')
  expect(tree).toMatch(/Orchestrator[\s\S]*\n\s+Researcher One/)
  expect(tree).toMatch(/Orchestrator[\s\S]*\n\s+Researcher Two/)
  // The app's team: each worker sits under the orchestrator, and its terminal is a
  // window listed in the sidebar's Windows section (terminal workers aren't chat rows).
  const state = await f.page.evaluate(() => window.electronAPI.teamState(window.__cateE2E!.selectedWorkspaceId()))
  const flat = (nodes: typeof state.roots): typeof state.roots => nodes.flatMap(node => [node, ...flat(node.children)])
  const lead = flat(state.roots).find(node => node.actor.id === f.actor.id)
  expect(lead?.children.map(node => node.actor.id)).toEqual(expect.arrayContaining([a.actorId, b.actorId]))
  const windows = f.page.locator('[data-nav-section-body="windows"]')
  for (const [worker, name] of [[a, 'Researcher One'], [b, 'Researcher Two']] as const) {
    expect(flat(state.roots).find(node => node.actor.id === worker.actorId)?.actor).toMatchObject({ parentActorId: f.actor.id })
    expect(await f.page.evaluate(id => window.__cateE2E!.nodes().some(node => node.panelId === id), worker.panelId)).toBe(true)
    await expect(windows.locator('[role="button"][title]').filter({ hasText: name })).toHaveCount(1)
  }
  await expect(f.page.locator('[data-chat-row]')).toHaveCount(0)
  f.release()
  const result = JSON.parse(await runCate(f.page, f.terminal, 'agent', 'wait', a.actorId))
  expect(result).toMatchObject({ actorId: a.actorId, outcome: 'done', cards: [cards[0].id] })
  await expect.poll(() => readBoardFolder(path.join(f.workspace, 'team-board')).cards.map(card => card.fields.status)).toEqual(['done', 'done'])
})

test('T-E-5.2.03 worker escalation stays with its parent, then an explicit parent return reaches Needs Input', async () => {
  test.setTimeout(180000)
  const f = await launch('escalate')
  const board = await f.create('Escalation research', ['--at', 'team-board'])
  const card = await f.add(board.id, 'Conflicting source')
  const worker = await f.spawn(card.id, 'Source Worker')
  f.release()
  expect(JSON.parse(await runCate(f.page, f.terminal, 'agent', 'wait', worker.actorId))).toMatchObject({ outcome: 'escalate', narrative: 'Two editions disagree.' })
  const disk = readBoardFolder(path.join(f.workspace, 'team-board')).cards.find(item => item.fields.id === card.id)!
  expect(disk.fields).toMatchObject({ blocked_on: f.actor.id, status: card.status, order: card.order })
  expect(disk.text).toContain('Two editions disagree.')
  await f.showPanel()
  const face = f.boardPanel().getByRole('button', { name: 'Conflicting source', exact: true })
  await expect(face).not.toContainText('needs you')
  await face.click()
  await expect(f.page.getByRole('complementary', { name: 'Card details' })).toContainText('Two editions disagree.')
  // Phase 5B.3 adds a passive arrival notice; the worker's escalation still
  // belongs exclusively to its parent until that parent explicitly returns.
  const pending = f.page.getByRole('region', { name: 'Needs Input' })
  await expect(pending.locator('[data-reason-chip]').filter({ hasText: 'escalate' })).toHaveCount(0)
  const arrivals = (await f.page.evaluate(() => window.electronAPI.interruptState())).pending.filter(record => record.reason === 'inform')
  expect(arrivals.length).toBeGreaterThan(0)
  expect(arrivals.every(record => record.tier === 'passive' && !record.blocking)).toBe(true)
  await runCate(f.page, f.terminal, 'agent', 'return', '--outcome', 'escalate', '--summary', 'Cannot resolve the source conflict.', '--narrative', 'Please choose the authoritative edition.')
  await expect(f.page.getByText('Orchestrator could not finish: Please choose the authoritative edition.', { exact: false })).toBeVisible()
})

test('T-E-5.2.06 forced terminal close releases the card and keeps the worker browser', async () => {
  test.setTimeout(180000)
  const f = await launch('hold')
  const board = await f.create('Interrupted research', ['--at', 'team-board'])
  const card = await f.add(board.id, 'Long source')
  const worker = await f.spawn(card.id, 'Long Worker')
  const browser = f.info().find(info => info.actorId === worker.actorId)!.browser!
  expect(browser).toBeTruthy()
  // Spawn claims the worker terminal for its parent. Assert that the normal
  // claim gate is satisfied; claiming it again is intentionally refused.
  const claims = JSON.parse(await runCate(f.page, f.terminal, 'panel', 'claims', '--json')) as Array<{ panelId: string }>
  expect(claims).toContainEqual(expect.objectContaining({ panelId: worker.panelId }))
  await runCate(f.page, f.terminal, 'terminal', 'close', '--panel', worker.panelId, '--force')
  await expect.poll(() => readBoardFolder(path.join(f.workspace, 'team-board')).cards.find(item => item.fields.id === card.id)?.fields.assignee, { timeout: 20000 }).toBeNull()
  const disk = readBoardFolder(path.join(f.workspace, 'team-board'))
  expect(disk.cards[0].fields.status).toBe(card.status)
  expect(disk.cards[0].text).toContain('system:cate')
  expect(disk.history.some(event => event.action === 'worker-exited')).toBe(true)
  await f.showPanel()
  const face = f.boardPanel().getByRole('button', { name: 'Long source', exact: true })
  await expect(face).toBeVisible()
  await expect(face).not.toContainText('Unassigned')
  await expect(face).not.toContainText('Long Worker')
  await face.click()
  await expect(f.page.getByRole('complementary', { name: 'Card details' })).toContainText(BRAND.name)
  expect(await f.page.evaluate(id => window.__cateE2E!.nodes().some(node => node.panelId === id), browser)).toBe(true)
})

test('T-E-5.2.07 if-unshared refuses another live target and closes an unshared panel', async () => {
  test.setTimeout(180000)
  const f = await launch()
  const other = await f.terminalActor('Other Agent')
  const shared = JSON.parse(await runCate(f.page, f.terminal, 'browser', 'open', 'about:blank', '--json')).panelId
  await runCate(f.page, f.terminal, 'panel', 'release', shared)
  await runCate(f.page, other.terminal, 'panel', 'set', shared)
  const refused = await runInCateTerminal(f.page, f.terminal, cate('panel', 'close', shared, '--if-unshared', '--json'))
  expect(refused.code, refused.output).toBe(0)
  expect(JSON.parse(refused.output)).toMatchObject({ closed: false })
  expect(JSON.parse(refused.output).reason).toBeTruthy()
  await runCate(f.page, other.terminal, 'panel', 'clear')
  const closed = JSON.parse(await runCate(f.page, f.terminal, 'panel', 'close', shared, '--if-unshared', '--json'))
  expect(closed).toMatchObject({ closed: true })
  await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.nodes().some(node => node.panelId === id), shared)).toBe(false)
})

// The unfocused-panel overlay covers a browser only until the panel takes focus; whether it
// is still there depends on what the fixture focused last. Clicking it is arrangement.
async function clickThroughUnfocusedOverlay(overlay: ReturnType<Page['locator']>): Promise<void> {
  if (await overlay.count() && await overlay.evaluate(element => getComputedStyle(element).pointerEvents !== 'none')) await overlay.click({ position: { x: 20, y: 20 } })
}

test('T-E-5.2.05 a real human edit in the browser takes over, Give it back restores the claim, and closure removes locks', async () => {
  test.setTimeout(180000)
  const httpServer = http.createServer((_req, response) => { response.writeHead(200, { 'Content-Type': 'text/html' }); response.end(`<html><body style="height:1000px"><input id="edit"><button id="action" onclick="this.textContent='Clicked'">Click me</button></body></html>`) })
  server = httpServer
  await new Promise<void>(resolve => httpServer.listen(0, '127.0.0.1', resolve))
  const port = (httpServer.address() as { port: number }).port
  const f = await launch()
  const panel = JSON.parse(await runCate(f.page, f.terminal, 'browser', 'open', `http://127.0.0.1:${port}`, '--name', 'Src', '--json')).panelId
  await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.browserReady(id), panel)).toBe(true)
  const node = await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), panel)
  expect(node).toBeTruthy()
  const surface = f.page.locator(`[data-node-id="${node}"]`)
  const overlay = surface.locator('[data-unfocused-overlay]')
  const ownerDot = surface.locator('[data-owner-dot]')
  const human = (await f.page.evaluate(() => window.electronAPI.actorList())).find(actor => actor.kind === 'human')!

  await test.step('a real edit in the agent\'s browser hands the claim to the human', async () => {
    await bringNodeIntoView(f.page, node!, { x: 360, y: 120 })
    await clickThroughUnfocusedOverlay(overlay)
    await surface.locator('[data-browser-native-view]').click({ position: { x: 120, y: 100 } })
    await humanEditsBrowser(f, `http://127.0.0.1:${port}`)
    await expect.poll(() => f.page.evaluate(async id => (await window.electronAPI.lockState()).find(lock => lock.resource === `panel:${id}`)?.holderActorId, panel)).toMatch(/^human:/)
    expect(await runCate(f.page, f.terminal, 'panel', 'claims', '--json')).toContain('human:')
    // The visible half: the panel's owner dot now names the human, not the agent.
    await expect(ownerDot).toHaveAttribute('aria-label', `Owner: ${human.displayName}`)
  })

  await test.step('the agent\'s next browser write is refused claim-held-by-human', async () => {
    const denied = await runInCateTerminal(f.page, f.terminal, cate('browser', 'click', '#action', '--panel', panel))
    expect(denied.code).toBe(1)
    expect(denied.output).toContain('claim-held-by-human')
  })

  const request = await test.step('the agent asks for the panel back; the row and the attached approval show its narrative', async () => {
    // The requesting agent must be visible at arrival; no sidebar Reveal click.
    await bringNodeIntoView(f.page, f.terminal, { x: 360, y: 180 })
    await f.page.bringToFront()
    await focusHiddenWindow(f.app, f.page)
    await expect.poll(() => f.page.evaluate(() => document.hasFocus())).toBe(true)
    const requested = JSON.parse(await runCate(f.page, f.terminal, 'panel', 'request-claim', 'Src', '--narrative', 'need it to finish', '--json'))
    const row = f.page.locator(`[data-interrupt-id="${requested.interruptId}"]`)
    await expect(row).toContainText('claim-return-request')
    await expect(row).toContainText('need it to finish')
    return requested
  })

  const approval = f.page.locator(`[data-interrupt-floating="${request.interruptId}"]`)
  const content = f.page.locator(`[data-panel-content="${panel}"]`)
  const attached = async () => {
    const sheet = await approval.boundingBox(), bounds = await surface.boundingBox()
    expect(sheet).not.toBeNull(); expect(bounds).not.toBeNull()
    const outside = await approval.getAttribute('data-placement') === 'outside'
    // Beside the window the slide-out leaves SLIDEOUT_GAP (6 px at 100% zoom) and never overlaps it
    // (External tools REQ-025); over the window its right edge meets the window's right edge.
    const gap = SLIDEOUT_GAP * await f.page.evaluate(() => window.__cateE2E!.zoom())
    expect(Math.abs(sheet!.x - (bounds!.x + bounds!.width + (outside ? gap : -sheet!.width)))).toBeLessThan(1)
  }

  await test.step('the approval stays attached to the panel through a move and a zoom, without making the panel inert', async () => {
    await expect(approval).toBeVisible()
    await expect(content).not.toHaveAttribute('inert', '')
    await expect(attached).toPass()
    await f.page.evaluate(id => {
      const node = window.__cateE2E!.nodes().find(node => node.id === id)!
      window.__cateE2E!.moveNode(id, { x: node.origin.x + 75, y: node.origin.y + 35 })
    }, node!)
    await expect(attached).toPass()
    await f.page.evaluate(() => window.__cateE2E!.setZoom(0.8))
    await bringNodeIntoView(f.page, node!, { x: 360, y: 180 })
    await expect(attached).toPass()
  })

  for (const theme of ['dark-cold', 'dark-warm', 'clay-light', 'light-subtle', 'one-light']) {
    await test.step(`the panel reads Needs You in ${theme}`, async () => {
      await f.page.evaluate(id => window.__cateE2E!.setTheme(id), theme)
      await expect(f.page.locator(`[data-dock-panel-id="${panel}"] [data-panel-needs-input]`)).toHaveText('Needs You')
    })
  }

  await test.step('Escape keeps the approval; the panel\'s Needs You pill reopens it with Decline and Give it back', async () => {
    await approval.press('Escape')
    await expect(approval).toBeVisible()
    await expect(content).not.toHaveAttribute('inert', '')
    await clickThroughUnfocusedOverlay(overlay)
    await f.page.locator(`[data-dock-panel-id="${panel}"] [data-panel-needs-input]`).click()
    await expect(approval).toBeVisible()
    await expect(f.page.getByRole('button', { name: 'Decline', exact: true })).toBeVisible()
  })

  await test.step('Give it back lets the agent write again, and closing the panel leaves no lock', async () => {
    await f.page.getByRole('button', { name: 'Give it back', exact: true }).click()
    await expect.poll(() => f.page.evaluate(async id => (await window.electronAPI.lockState()).find(lock => lock.resource === `panel:${id}`)?.holderActorId, panel)).toBe(f.actor.id)
    await expect(ownerDot).toHaveAttribute('aria-label', 'Owner: Orchestrator')
    await runCate(f.page, f.terminal, 'browser', 'click', '#action', '--panel', panel)
    await runCate(f.page, f.terminal, 'browser', 'close', '--panel', panel)
    await expect.poll(() => f.page.evaluate(async id => (await window.electronAPI.lockState()).filter(lock => lock.resource === `panel:${id}`), panel)).toEqual([])
  })
})

test('T-E-5.2.04 workspace pause gates worker moves but leaves the pending question answerable; resume retries', {
  annotation: { type: 'requirement', description: 'REQ-035: When the user pauses from the workspace menu, the app shall gate worker moves while leaving pending questions answerable.' },
}, async () => {
  test.setTimeout(180000)
  const f = await launch()
  const board = await f.create('Paused research', ['--at', 'team-board'])
  const card = await f.add(board.id, 'Paused source')
  const worker = await f.spawn(card.id, 'Paused Worker')
  const answer = runInCateTerminal(f.page, f.terminal, cate('ask', 'Continue this research?', '--choice', 'Yes', '--choice', 'No'), 60000)
  await expect(f.page.getByRole('region', { name: 'Needs Input' })).toContainText('Continue this research?')
  // Pause the whole workspace from the workspace name’s context menu.
  await workspaceAction(f.page, 'pause')
  await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.pauseState())).toMatchObject({ workspace: true })
  // The worker terminal's header carries the team's pause control; its label is the badge.
  const pauseControl = (label: string) => f.page.locator(`[data-dock-panel-id="${worker.panelId}"]`).getByRole('button', { name: label, exact: true })
  await currentWorkspaceButton(f.page).click({ button: 'right' })
  await expect(f.page.getByTestId('workspace-action-resume')).toHaveText('Resume workspace')
  await f.page.keyboard.press('Escape')
  // Pausing doesn't hide the question: the orchestrator's window row still shows Needs You.
  const windows = f.page.locator('[data-nav-section-body="windows"]')
  await expect(windows.locator('[role="button"][title]').filter({ has: f.page.locator('[data-agent-status="needs-input"]') })).toHaveCount(1)
  f.release()
  await expect.poll(() => existsSync(path.join(f.control, 'paused')), { timeout: 20000 }).toBe(true)
  await expect.poll(() => f.page.evaluate(id => { const node = window.__cateE2E!.nodeForPanel(id); return node ? window.__cateE2E!.terminalText(node) : '' }, worker.panelId)).toContain('paused')
  // With the worker held at the gate and no turn in flight, the badge reads "paused".
  await expect(pauseControl('paused')).toBeVisible()
  expect(readBoardFolder(path.join(f.workspace, 'team-board')).cards[0].fields.status).toBe(card.status)
  const row = f.page.getByRole('region', { name: 'Needs Input' }).locator('[data-interrupt-id]').filter({ hasText: 'Continue this research?' })
  await row.getByRole('button', { name: /^Reveal/ }).click()
  await f.page.getByRole('radio', { name: 'Yes', exact: true }).click()
  await f.page.getByRole('button', { name: 'Send', exact: true }).click()
  expect((await answer).code).toBe(0)
  await workspaceAction(f.page, 'resume')
  await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.pauseState())).toMatchObject({ workspace: false })
  await expect(pauseControl('Pause')).toBeVisible()
  expect(JSON.parse(await runCate(f.page, f.terminal, 'agent', 'wait', worker.actorId))).toMatchObject({ outcome: 'done' })
  expect(readBoardFolder(path.join(f.workspace, 'team-board')).cards[0].fields.status).toBe('done')
})

test('T-E-5.2.08 restart clears pause and human claims while preserving ended worker team history', {
  annotation: [
    { type: 'requirement', description: 'REQ-035: When the app restarts, it shall clear workspace pause.' },
    { type: 'requirement', description: 'REQ-036: When the app restarts, it shall clear prior human claims.' }
  ],
}, async () => {
  test.setTimeout(240000)
  const f = await launch()

  const worker = await test.step('a worker finishes its card', async () => {
    const board = await f.create('Durable research', ['--at', 'team-board'])
    const card = await f.add(board.id, 'Finished source')
    const spawned = await f.spawn(card.id, 'Durable Worker')
    f.release()
    await runCate(f.page, f.terminal, 'agent', 'wait', spawned.actorId)
    return spawned
  })

  await test.step('the human takes over an agent browser and pauses the workspace', async () => {
    const takeoverPage = path.join(f.control, 'takeover.html'); writeFileSync(takeoverPage, '<html><body>Research page<input id="edit"></body></html>')
    const panel = JSON.parse(await runCate(f.page, f.terminal, 'browser', 'open', `file://${takeoverPage}`, '--name', 'Before restart', '--json')).panelId
    await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.browserReady(id), panel)).toBe(true)
    const node = await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), panel)
    await bringNodeIntoView(f.page, node!, { x: 360, y: 120 })
    const surface = f.page.locator(`[data-node-id="${node}"]`)
    await clickThroughUnfocusedOverlay(surface.locator('[data-unfocused-overlay]'))
    await surface.locator('[data-browser-native-view]').click({ position: { x: 120, y: 100 } })
    await humanEditsBrowser(f, `file://${takeoverPage}`)
    await expect.poll(() => f.page.evaluate(async id => (await window.electronAPI.lockState()).find(lock => lock.resource === `panel:${id}`)?.holderActorId, panel)).toMatch(/^human:/)
    const human = (await f.page.evaluate(() => window.electronAPI.actorList())).find(actor => actor.kind === 'human')!
    await expect(surface.locator('[data-owner-dot]')).toHaveAttribute('aria-label', `Owner: ${human.displayName}`)
    await workspaceAction(f.page, 'pause')
    await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.pauseState())).toMatchObject({ workspace: true })
  })

  const launched = await test.step('quit the way a user does and relaunch on the same profile', async () => {
    // Restart means quit: answer any quit question, require a clean exit, then relaunch
    // (browser-partitions.spec.ts restart()).
    const child = f.app.process()
    const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)))
    await f.app.evaluate(({ app: electronApp, dialog }) => {
      dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
      setTimeout(() => electronApp.quit(), 0)
    })
    expect(await exited, 'the app must quit cleanly').toBe(0)
    originalQuit = true
    const relaunched = await launchApp({ userDataDir: f.userData, env: { PATH: `${path.join(f.workspace, '.e2e-bin')}${path.delimiter}${process.env.PATH ?? ''}`, ZDOTDIR: '/tmp/emptyzdot', CATE_E2E_AGENT_SHELL: '1', PI_OFFLINE: '1' } })
    restarted = relaunched.electronApp
    return relaunched
  })

  await test.step('nothing is paused, no human claim remains, and the ended worker is still in the team', async () => {
    await expect.poll(() => launched.mainWindow.evaluate(() => window.__cateE2E!.pauseState())).toMatchObject({ workspace: false, teams: [] })
    await expect.poll(() => launched.mainWindow.evaluate(async () => (await window.electronAPI.lockState()).filter(lock => lock.holderActorId.startsWith('human:')))).toEqual([])
    const state = await launched.mainWindow.evaluate(() => window.electronAPI.teamState(window.__cateE2E!.selectedWorkspaceId()))
    const flat = (nodes: typeof state.roots): typeof state.roots => nodes.flatMap(node => [node, ...flat(node.children)])
    expect(flat(state.roots).find(node => node.actor.id === worker.actorId)?.actor).toMatchObject({ endedAt: expect.any(String), outcome: 'done', parentActorId: f.actor.id })
  })
})
