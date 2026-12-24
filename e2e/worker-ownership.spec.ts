// Worker ownership — a spawned worker keeps its name, its parent's claim on its panel, the human's take-over and the claim's return, through completion, the parent's exit and a restart — Phase 5.2 (REQ-055, REQ-036–REQ-038); Phase 15 (REQ-043, T-E-040)
// Test Plans: phase-5-multi-agent-research §4.2, panel-consistency §4.6.14
// T-E-5.2.09 … T-E-5.2.15 resolve through the Phase 5 plan, T-E-040 through the Panel
// Consistency plan (phase-5-multi-agent-research §4.2 records the worker-panel contract).
// Each case launches its own app and workspace from
// launchTeamFixture (fixtures/team.ts) with a real Pi worker on an offline faux provider
// written into the workspace's extensions folder; the Pi-parent cases also script a real Pi
// parent chat. Ownership is read from lockState and checked on the panel's owner dot and in
// Needs Input; the CLI runs in the Orchestrator terminal. Run on its own with
// npm run test:workers:e2e.

import { expect, test as base } from '@playwright/test'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { launchTeamFixture } from './fixtures/team'
import type { ElectronApplication, Locator } from 'playwright'
import { bringNodeIntoView, closeApp, launchApp, removeTempFolders } from './fixtures/electron-app'
import { windowTab } from './fixtures/window-tabs'
import { cate, runCate, runInCateTerminal } from './fixtures/workspace-cli-terminal'
import { writeFauxExtension } from '../src/test/piHarness/fauxExtension'
import type { SpawnedWorker } from '../src/shared/teams'

// Each case gets a fresh app, workspace, parent and real Pi worker. Only the
// model is replaced by an offline provider; ownership uses production paths.
async function launchWorkerFixture(piParent = false) {
  const f = await launchTeamFixture()
  try {
    await f.app.evaluate(({ ipcMain, BrowserWindow }) => {
      ipcMain.removeHandler('auth:status')
      ipcMain.handle('auth:status', () => [{ id: 'faux', connected: true }])
      ipcMain.removeHandler('auth:verify')
      ipcMain.handle('auth:verify', () => ({ id: 'faux', health: 'ok' }))
      for (const window of BrowserWindow.getAllWindows()) window.webContents.send('auth:changed')
    })
    const scripts = path.join(f.workspace, '.worker-provider')
    await mkdir(scripts)
    const extension = await writeFauxExtension(scripts, [{ type: 'message', text: 'Worker finished the independent source check. '.repeat(12) }], 10, 16)
    const extensions = path.join(f.workspace, '.cooperate/agent/extensions')
    await mkdir(extensions, { recursive: true })
    let source = (await readFile(extension, 'utf8'))
      .replace("from '@earendil-works/pi-ai'", `from ${JSON.stringify(path.resolve('node_modules/@earendil-works/pi-ai/dist/index.js'))}`)
      .replace('responses.push(fauxAssistantMessage(content, { stopReason: spec.stopReason, errorMessage: spec.errorMessage }))', `responses.push(context => fauxAssistantMessage(JSON.stringify(context.messages).includes('Human follow-up') ? 'Human continuation completed' : content))`)
    if (piParent) source = source.replace('faux.setResponses(responses)', `faux.setResponses(Array.from({ length: 40 }, () => context => {
      const last = context.messages.at(-1)
      const text = typeof last?.content === 'string' ? last.content : (last?.content ?? []).filter(part => part.type === 'text').map(part => part.text).join(' ')
      if (last?.role === 'toolResult' && last.toolName === 'read_panel_messages') {
        const content = JSON.stringify(last.content)
        return fauxAssistantMessage(content.includes('Human follow-up: confirm the result') && content.includes('Human continuation completed')
          ? 'I read the human question and Larry reply after ownership returned.' : 'Conversation read failed.')
      }
      if (last?.role === 'toolResult' && last.toolName === 'close_panel') {
        if (JSON.stringify(last.content).includes('claim-held-by-human')) return fauxAssistantMessage([fauxToolCall('ask_user', { reason: 'claim-return-request', panelId: 'fact-finder-4', narrative: 'Close the retained worker panel' }, { id: 'regression-close-claim' })])
        return fauxAssistantMessage('Close-only flow completed.')
      }
      if (last?.role === 'toolResult') return fauxAssistantMessage('Tool result observed')
      if (last?.role === 'user' && text.includes('Ownership approved:') && JSON.stringify(context.messages).includes('REGRESSION:close-only')) return fauxAssistantMessage([fauxToolCall('close_panel', { panelId: 'fact-finder-4' }, { id: 'regression-close-after-claim' })])
      if (last?.role === 'user' && text.includes('Ownership approved:')) return fauxAssistantMessage([fauxToolCall('read_panel_messages', { panelId: 'fact-finder-4' }, { id: 'regression-read' })])
      if (last?.role === 'user' && text.includes('REGRESSION:close-only')) return fauxAssistantMessage([fauxToolCall('close_panel', { panelId: 'fact-finder-4' }, { id: 'regression-first-close' })])
      if (last?.role === 'user' && text.includes('REGRESSION:spawn')) return fauxAssistantMessage([fauxToolCall('spawn_agent', { workers: [{ role: 'pi-fixture', name: 'fact-finder-4', goal: 'Verify the independent source', task: 'Check the independent source' }] }, { id: 'regression-spawn' })])
      if (last?.role === 'user' && text.includes('REGRESSION:close ')) return fauxAssistantMessage([fauxToolCall('terminate_agent', { actorId: text.split('REGRESSION:close ')[1].trim(), closePanel: true }, { id: 'regression-close' })])
      if (last?.role === 'user' && text.includes('REGRESSION:request')) return fauxAssistantMessage([fauxToolCall('ask_user', { reason: 'claim-return-request', panelId: 'fact-finder-4', narrative: 'Resume coordinating the completed worker' }, { id: 'regression-return' })])
      return fauxAssistantMessage(text.includes('Human follow-up') ? 'Human continuation completed' : 'Worker finished the independent source check.')
    }))`)
    await writeFile(path.join(extensions, 'worker-faux.ts'), source)
    await writeFile(path.join(f.userData, 'agent/profile/agents/pi-fixture.md'), '---\nname: pi-fixture\ndescription: Offline Pi ownership worker\ntools: read\nspawnTools: read\nhost: pi\nmodel: faux/faux-1\n---\nComplete the assigned source check.\n')
    let parentPanelId: string | undefined
    let worker: SpawnedWorker
    if (piParent) {
      await f.page.evaluate(() => window.electronAPI.settingsSet('agentDefaultModel', { provider: 'faux', model: 'faux-1' }))
      parentPanelId = await f.page.evaluate(() => window.__cateE2E!.createCateAgent({ x: 900, y: 100 }))
      const parentActorId = await f.page.evaluate(panelId => `cate-agent:${window.__cateE2E!.selectedWorkspaceId()}:${panelId}`, parentPanelId)
      await f.page.evaluate(async ({ parentActorId, panelId }) => {
        await window.__cateE2E!.actorCapabilityGrant(parentActorId, 'spawn')
        await window.electronAPI.agentSetModel(panelId, { provider: 'faux', model: 'faux-1' })
        await window.electronAPI.agentPrompt(panelId, 'REGRESSION:spawn a worker named fact-finder-4')
      }, { parentActorId, panelId: parentPanelId })
      await expect.poll(async () => (await f.page.evaluate(root => window.electronAPI.projectChatsLoad(root), f.workspace))
        .find(chat => chat.workerIdentity?.displayName === 'fact-finder-4')?.hostPanelId, { timeout: 60_000 }).toBeTruthy()
      const chat = (await f.page.evaluate(root => window.electronAPI.projectChatsLoad(root), f.workspace)).find(chat => chat.workerIdentity?.displayName === 'fact-finder-4')!
      worker = { actorId: chat.workerIdentity!.actorId, panelId: chat.hostPanelId!, displayName: 'fact-finder-4' }
    } else {
      const spawned = await runInCateTerminal(f.page, f.terminal, cate('agent', 'spawn', '--role', 'pi-fixture', '--goal', 'Verify the independent source', '--task', 'Check the independent source', '--name', 'Named Pi Worker'), 60_000)
      expect(spawned.code, spawned.output).toBe(0)
      worker = JSON.parse(spawned.output) as SpawnedWorker
    }
    const node = await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), worker.panelId)
    expect(node).toBeTruthy()
    await bringNodeIntoView(f.page, node!, { x: 370, y: 140 })
    const surface = f.page.locator(`[data-node-id="${node}"]`)
    const holder = () => f.page.evaluate(async id => (await window.electronAPI.lockState()).find(lock => lock.resource === `panel:${id}`)?.holderActorId, worker.panelId)
    // actorList intentionally redacts ancestry and lifecycle fields. Read the
    // team snapshot when checking whether this worker is still executing.
    const workerActor = () => f.page.evaluate(async id => {
      const state = await window.electronAPI.teamState(window.__cateE2E!.selectedWorkspaceId())
      return state.roots.flatMap(root => root.children).find(child => child.actor.id === id)?.actor
    }, worker.actorId)
    return { ...f, worker, surface, holder, workerActor, parentPanelId }
  } catch (error) {
    await f.close()
    throw error
  }
}

const test = base.extend<{ workerFixture: Awaited<ReturnType<typeof launchWorkerFixture>> }>({
  // Playwright parses this parameter and requires object destructuring.
  // eslint-disable-next-line no-empty-pattern
  workerFixture: async ({}, provide) => {
    const f = await launchWorkerFixture()
    try { await provide(f) } finally { await f.close() }
  },
})

// Apps a test launches itself close here, after the test, so a failure keeps its evidence.
let opened: { userData: string; workspace: string; close(): Promise<void> } | undefined
let restarted: ElectronApplication | undefined
let originalQuit = false

test.afterEach(async () => {
  if (restarted) await closeApp(restarted)
  // An app that already quit for a restart only leaves its folders behind.
  if (opened && originalQuit) removeTempFolders(opened.userData, opened.workspace)
  else await opened?.close()
  opened = undefined; restarted = undefined; originalQuit = false
})

// The unfocused-panel overlay covers a panel only until it takes focus; whether it is still
// there depends on what was focused last. Clicking through it is arrangement.
async function clickThroughUnfocusedOverlay(overlay: Locator): Promise<void> {
  if (await overlay.count() && await overlay.evaluate(element => getComputedStyle(element).pointerEvents !== 'none')) await overlay.click({ position: { x: 20, y: 20 } })
}

test('T-E-5.2.09 a Pi parent asks by name for a finished worker the human took over; Decline keeps it, Give it back returns it', async () => {
  test.setTimeout(180_000)
  const f = await launchWorkerFixture(true)
  opened = f
  const { worker, surface, holder, workerActor } = f
  await expect.poll(async () => (await workerActor())?.endedAt, { timeout: 30_000 }).toBeTruthy()
  const parentActorId = (await workerActor())!.parentActorId!
  await expect.poll(holder).toBe(parentActorId)
  expect(JSON.parse(await runCate(f.page, f.terminal, 'panel', 'find', 'FACT-FINDER-4', '--json')).panelId).toBe(worker.panelId)
  const overlay = surface.locator('[data-unfocused-overlay]')
  await clickThroughUnfocusedOverlay(overlay)
  await surface.locator('textarea').fill('Human follow-up: confirm the result')
  await surface.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(surface.locator('[data-pi-transcript]')).toContainText('Human continuation completed', { timeout: 30_000 })
  await expect.poll(holder).toMatch(/^human:/)
  // This terminal is a different agent from the Pi parent. Reading is allowed
  // while the human owns the worker and does not transfer its claim.
  const messages = JSON.parse(await runCate(f.page, f.terminal, 'panel', 'messages', 'fact-finder-4', '--json'))
  expect(messages.messages).toEqual(expect.arrayContaining([
    expect.objectContaining({ role: 'user', text: 'Human follow-up: confirm the result' }),
    expect.objectContaining({ role: 'assistant', text: 'Human continuation completed' }),
  ]))
  await expect.poll(holder).toMatch(/^human:/)
  const request = async () => {
    await expect.poll(() => f.page.evaluate(async id => (await window.electronAPI.agentGetState(id)).isStreaming, f.parentPanelId!), { timeout: 30_000 }).toBe(false)
    await f.page.evaluate(id => window.electronAPI.agentPrompt(id, 'REGRESSION:request ownership of fact-finder-4'), f.parentPanelId!)
    const row = f.page.locator('[data-interrupt-id]').filter({ hasText: 'Resume coordinating the completed worker' })
    await expect(row).toHaveCount(1, { timeout: 30_000 })
    await row.getByRole('button', { name: /^Reveal/ }).click()
  }
  await request()
  await f.page.getByRole('button', { name: 'Decline', exact: true }).click()
  await expect.poll(holder).toMatch(/^human:/)
  await request()
  // Make the regression deterministic: approval arrives after the request
  // turn has settled, so a queue-only follow-up cannot pass this assertion.
  await expect.poll(() => f.page.evaluate(async id => (await window.electronAPI.agentGetState(id)).isStreaming, f.parentPanelId!), { timeout: 30_000 }).toBe(false)
  await f.page.getByRole('button', { name: 'Give it back', exact: true }).click()
  await expect.poll(holder).toBe(parentActorId)
  // The fixture parent is a headless session attached to a native panel;
  // inspect its real persisted reply through the public conversation API.
  await expect.poll(async () => {
    const parent = JSON.parse(await runCate(f.page, f.terminal, 'panel', 'messages', f.parentPanelId!, '--json'))
    return parent.messages.map((message: { text: string }) => message.text).join('\n')
  }, { timeout: 30_000 }).toContain('I read the human question and Larry reply after ownership returned.')
  expect((await workerActor())?.id).toBe(worker.actorId)
  // Name lookup never lends the claim to unrelated agents.
  const denied = await runInCateTerminal(f.page, f.terminal, cate('panel', 'close', 'fact-finder-4'))
  expect(denied.code).toBe(1)
  expect(await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), worker.panelId)).toBeTruthy()
  await expect.poll(() => f.page.evaluate(async id => (await window.electronAPI.agentGetState(id)).isStreaming, f.parentPanelId!), { timeout: 30_000 }).toBe(false)
  await f.page.evaluate(({ panelId, actorId }) => window.electronAPI.agentPrompt(panelId, `REGRESSION:close ${actorId}`), { panelId: f.parentPanelId!, actorId: worker.actorId })
  await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), worker.panelId), { timeout: 30_000 }).toBeFalsy()
  const retained = await f.page.evaluate(root => window.electronAPI.projectChatsLoad(root), f.workspace)
  expect(retained.some(chat => chat.workerIdentity?.actorId === worker.actorId)).toBe(true)
})

test('T-E-5.2.10 a Pi parent closes a human-owned worker by name after one claim return, with no list or transcript read', async () => {
  test.setTimeout(150_000)
  const f = await launchWorkerFixture(true)
  opened = f
  const { worker, surface, holder, workerActor } = f
  await expect.poll(async () => (await workerActor())?.endedAt, { timeout: 30_000 }).toBeTruthy()
  const overlay = surface.locator('[data-unfocused-overlay]')
  await clickThroughUnfocusedOverlay(overlay)
  await surface.locator('textarea').fill('Human continuation before closure')
  await surface.getByRole('button', { name: 'Send', exact: true }).click()
  await expect.poll(holder).toMatch(/^human:/)
  // A human target may outlive the ownership handback; it is not another agent participant.
  await f.page.evaluate(({ actorId, panelId }) => window.__cateE2E!.actorTargetSet(actorId, panelId), {
    actorId: (await holder())!, panelId: worker.panelId,
  })
  await expect.poll(() => f.page.evaluate(async id => (await window.electronAPI.agentGetState(id)).isStreaming, f.parentPanelId!), { timeout: 30_000 }).toBe(false)
  await f.page.evaluate(id => window.electronAPI.agentPrompt(id, 'REGRESSION:close-only fact-finder-4'), f.parentPanelId!)
  await expect.poll(() => f.page.evaluate(async id => (await window.electronAPI.agentGetState(id)).isStreaming, f.parentPanelId!), { timeout: 30_000 }).toBe(false)
  const row = f.page.locator('[data-interrupt-id]').filter({ hasText: 'Close the retained worker panel' })
  await expect(row).toHaveCount(1, { timeout: 30_000 })
  expect(await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), worker.panelId)).toBeTruthy()
  await row.getByRole('button', { name: /^Reveal/ }).click()
  await expect.poll(() => f.page.evaluate(async id => (await window.electronAPI.agentGetState(id)).isStreaming, f.parentPanelId!), { timeout: 30_000 }).toBe(false)
  await f.page.getByRole('button', { name: 'Give it back', exact: true }).click()
  await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), worker.panelId), { timeout: 30_000 }).toBeFalsy()
  const parent = JSON.parse(await runCate(f.page, f.terminal, 'panel', 'messages', f.parentPanelId!, '--include-tools', '--json'))
  const start = parent.messages.findIndex((message: { role: string; text: string }) => message.role === 'user' && message.text.includes('REGRESSION:close-only'))
  expect(start).toBeGreaterThanOrEqual(0)
  expect(parent.messages.slice(start).filter((message: { role: string }) => message.role === 'tool_call').map((message: { name: string }) => message.name))
    .toEqual(['close_panel', 'ask_user', 'close_panel'])
})

test("T-E-5.2.11 a worker's name stays on its panel and its parent keeps the claim after the worker finishes", async ({ workerFixture: f }) => {
  const { worker, surface, holder, workerActor } = f
  await expect(windowTab(f.page, worker.panelId)).toContainText('Verify the independent source')
  await expect(surface.locator('[data-panel-header], [data-header-goal], input[aria-label="Chat name"]')).toHaveCount(0)
  await expect.poll(holder).toBe(f.actor.id)
  await expect(windowTab(f.page, worker.panelId).locator('[data-owner-dot]')).toHaveAttribute('aria-label', 'Owner: Orchestrator › Named Pi Worker · Pi-fixture')
  await expect.poll(workerActor).toMatchObject({ displayName: 'Named Pi Worker' })
  const tree = await runCate(f.page, f.terminal, 'agent', 'list', '--tree')
  expect(tree).toMatch(/Orchestrator[\s\S]*\n\s+Named Pi Worker/)
  // Merely rendering the streaming chat must not create a second direct actor.
  expect((await f.page.evaluate(() => window.electronAPI.actorList())).filter(actor => actor.displayName === 'Named Pi Worker')).toHaveLength(1)
  const result = await runInCateTerminal(f.page, f.terminal, cate('agent', 'wait', worker.actorId), 60_000)
  expect(result.code, result.output).toBe(0)
  expect(JSON.parse(result.output)).toMatchObject({ actorId: worker.actorId, outcome: 'incomplete' })
  await expect.poll(holder).toBe(f.actor.id)
  await expect(windowTab(f.page, worker.panelId)).toContainText('Verify the independent source')
  await expect(surface.locator('[data-panel-header], [data-header-goal], input[aria-label="Chat name"]')).toHaveCount(0)
})

test('T-E-040 transcript inspection preserves ownership and composer edits block parent closure until claim return', async ({ workerFixture: f }) => {
  const { worker, surface, holder } = f
  // Transcript inspection preserves the parent claim; a composer edit takes over.
  const overlay = surface.locator('[data-unfocused-overlay]')
  await clickThroughUnfocusedOverlay(overlay)
  await surface.locator('[data-pi-transcript]').click({ position: { x: 100, y: 60 } })
  await expect.poll(holder).toBe(f.actor.id)
  await surface.locator('textarea').fill('Human draft for review')
  await expect.poll(holder).toMatch(/^human:/)
  await expect(windowTab(f.page, worker.panelId).locator('[data-owner-dot]')).toHaveAttribute('aria-label', 'Owner: Orchestrator › Named Pi Worker · Pi-fixture')
  const denied = await runInCateTerminal(f.page, f.terminal, cate('panel', 'close', worker.panelId))
  expect(denied.code, denied.output).toBe(1)
  expect(denied.output).toContain('claim-held-by-human')
  const request = JSON.parse(await runCate(f.page, f.terminal, 'panel', 'request-claim', worker.panelId, '--narrative', 'Review the worker result', '--json'))
  const row = f.page.locator(`[data-interrupt-id="${request.interruptId}"]`)
  await expect(row).toContainText('Review the worker result')
  await row.getByRole('button', { name: /^Reveal/ }).click()
  const slideout = f.page.locator('[data-question-slideout]')
  await expect(slideout).toHaveAttribute('data-question-slideout', new RegExp(worker.panelId))
  await slideout.getByRole('button', { name: 'Decline', exact: true }).click()
  await expect(slideout).toHaveCount(0)
  await expect.poll(holder).toMatch(/^human:/)
  await runCate(f.page, f.terminal, 'panel', 'request-claim', worker.panelId, '--narrative', 'Return the reviewed panel', '--json')
  await slideout.getByRole('button', { name: 'Give it back', exact: true }).click()
  await expect.poll(holder).toBe(f.actor.id)
  await expect(windowTab(f.page, worker.panelId).locator('[data-owner-dot]')).toHaveAttribute('aria-label', 'Owner: Orchestrator › Named Pi Worker · Pi-fixture')
})

test("T-E-5.2.12 the parent cannot close a running worker's panel; terminating the worker with its panel removes it", async ({ workerFixture: f }) => {
  const { worker } = f
  const running = await f.workerActor()
  expect(running).toMatchObject({ id: worker.actorId, parentActorId: f.actor.id })
  expect(running!.endedAt).toBeUndefined()
  const denied = await runInCateTerminal(f.page, f.terminal, cate('panel', 'close', worker.panelId))
  expect(denied.code, denied.output).toBe(1)
  expect(denied.output).toContain('agent-running')
  expect(await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), worker.panelId)).toBeTruthy()
  const terminated = JSON.parse(await runCate(f.page, f.terminal, 'agent', 'terminate', worker.actorId, '--close-panel'))
  expect(terminated.errors ?? []).toEqual([])
  expect(terminated.panelsClosed).toContain(worker.panelId)
  await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), worker.panelId)).toBeFalsy()
  const result = JSON.parse(await runCate(f.page, f.terminal, 'agent', 'wait', worker.actorId))
  expect(result.actorId).toBe(worker.actorId)
  expect(['aborted', 'failed']).toContain(result.outcome)
})

test('T-E-5.2.13 a finished terminal worker is found by its name, ignoring case, and its parent can close it by name', async () => {
  const f = await launchTeamFixture()
  opened = f
  const worker = JSON.parse(await runCate(f.page, f.terminal, 'agent', 'spawn', '--role', 'fixture-worker', '--goal', 'Verify the requested fact', '--task', 'Check a fact', '--name', 'terminal-fact-finder')) as SpawnedWorker
  f.release()
  const result = JSON.parse(await runCate(f.page, f.terminal, 'agent', 'wait', worker.actorId))
  expect(result).toMatchObject({ panelId: worker.panelId, outcome: 'done' })
  expect(JSON.parse(await runCate(f.page, f.terminal, 'panel', 'find', 'TERMINAL-FACT-FINDER', '--json')).panelId).toBe(worker.panelId)
  await runCate(f.page, f.terminal, 'panel', 'close', 'terminal-fact-finder')
  await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), worker.panelId)).toBeFalsy()
  expect((await runInCateTerminal(f.page, f.terminal, cate('panel', 'find', 'terminal-fact-finder'))).code).toBe(1)
})

test('T-E-5.2.14 when the parent exits, its running worker passes to the human and keeps working to its own end', async ({ workerFixture: f }) => {
  const { worker, surface, holder } = f
  expect((await f.workerActor())!.endedAt).toBeUndefined()
  const pty = await f.page.evaluate(id => window.__cateE2E!.terminalPtyId(id), f.terminal)
  expect(pty).toBeTruthy()
  await f.page.evaluate(id => window.electronAPI.terminalKill(id), pty!)
  await expect.poll(holder).toMatch(/^human:/)
  await expect(surface.locator('[data-pi-transcript]')).toContainText('Worker finished the independent source check.', { timeout: 30_000 })
  await expect.poll(async () => (await f.workerActor())?.endedAt, { timeout: 30_000 }).toBeTruthy()
  // It ran to its own end (the faux worker settles incomplete, as in the completion case),
  // not aborted by the parent's exit.
  expect((await f.workerActor())?.outcome).toBe('incomplete')
  await expect(windowTab(f.page, worker.panelId)).toContainText('Verify the independent source')
  await expect.poll(holder).toMatch(/^human:/)
})

// Keep the full interaction cycle as well: transitions can expose bugs that
// isolated cases do not, especially human continuation followed by reopening.
test("T-E-5.2.15 a worker keeps its identity through take-over, return, the parent's exit, human continuation and a restart", async () => {
  test.setTimeout(240_000)
  const f = await launchWorkerFixture()
  opened = f
  const { worker, surface, holder, workerActor } = f

  await test.step('the worker shows its name and goal, and its parent keeps the claim after the worker finishes', async () => {
    await expect(windowTab(f.page, worker.panelId)).toContainText('Verify the independent source')
    await expect(surface.locator('[data-panel-header], [data-header-goal], input[aria-label="Chat name"]')).toHaveCount(0)
    await expect.poll(holder).toBe(f.actor.id)
    await expect(windowTab(f.page, worker.panelId).locator('[data-owner-dot]')).toHaveAttribute('aria-label', 'Owner: Orchestrator › Named Pi Worker · Pi-fixture')
    await expect.poll(workerActor).toMatchObject({ displayName: 'Named Pi Worker' })
    const tree = await runCate(f.page, f.terminal, 'agent', 'list', '--tree')
    expect(tree).toMatch(/Orchestrator[\s\S]*\n\s+Named Pi Worker/)
    // Merely rendering the streaming chat must not create a second direct actor.
    expect((await f.page.evaluate(() => window.electronAPI.actorList())).filter(actor => actor.displayName === 'Named Pi Worker')).toHaveLength(1)
    const result = await runInCateTerminal(f.page, f.terminal, cate('agent', 'wait', worker.actorId), 60_000)
    expect(result.code, result.output).toBe(0)
    expect(JSON.parse(result.output)).toMatchObject({ actorId: worker.actorId, outcome: 'incomplete' })
    await expect.poll(holder).toBe(f.actor.id)
    await expect(windowTab(f.page, worker.panelId)).toContainText('Verify the independent source')
    await expect(surface.locator('[data-panel-header], [data-header-goal], input[aria-label="Chat name"]')).toHaveCount(0)
  })

  const overlay = surface.locator('[data-unfocused-overlay]')

  await test.step('reading the transcript keeps the claim; typing in the composer takes over, and Give it back returns it', async () => {
    // Transcript inspection preserves the parent claim; a composer edit takes over.
    await clickThroughUnfocusedOverlay(overlay)
    await surface.locator('[data-pi-transcript]').click({ position: { x: 100, y: 60 } })
    await expect.poll(holder).toBe(f.actor.id)
    await surface.locator('textarea').fill('Human draft for review')
    await expect.poll(holder).toMatch(/^human:/)
    await expect(windowTab(f.page, worker.panelId).locator('[data-owner-dot]')).toHaveAttribute('aria-label', 'Owner: Orchestrator › Named Pi Worker · Pi-fixture')
    const denied = await runInCateTerminal(f.page, f.terminal, cate('panel', 'close', 'Named Pi Worker'))
    expect(denied.code, denied.output).toBe(1)
    expect(denied.output).toContain('claim-held-by-human')
    const request = JSON.parse(await runCate(f.page, f.terminal, 'panel', 'request-claim', 'Named Pi Worker', '--narrative', 'Review the worker result', '--json'))
    const row = f.page.locator(`[data-interrupt-id="${request.interruptId}"]`)
    await expect(row).toContainText('Review the worker result')
    await row.getByRole('button', { name: /^Reveal/ }).click()
    await f.page.getByRole('button', { name: 'Give it back', exact: true }).click()
    await expect.poll(holder).toBe(f.actor.id)
    await expect(windowTab(f.page, worker.panelId).locator('[data-owner-dot]')).toHaveAttribute('aria-label', 'Owner: Orchestrator › Named Pi Worker · Pi-fixture')
  })

  await test.step('keyboard reading keeps the claim; typing in the composer takes over again, and Give it back returns it', async () => {
    // Keyboard transcript navigation preserves ownership; editing the composer takes over.
    await expect(f.page.getByRole('button', { name: 'Give it back', exact: true })).toHaveCount(0)
    await surface.locator('[data-pi-transcript]').focus()
    // Outlast the terminal's ~500 ms focus re-check window: a panel
    // the user moved to must keep focus, not be pulled back to the terminal.
    // eslint-disable-next-line playwright/no-wait-for-timeout -- the objective is that focus stays put past the terminal's ~500 ms re-check; no event marks the re-check having run
    await f.page.waitForTimeout(700)
    await expect(surface.locator('[data-pi-transcript]')).toBeFocused()
    await surface.locator('[data-pi-transcript]').press('Home')
    await expect.poll(holder).toBe(f.actor.id)
    await surface.locator('textarea').focus()
    await expect.poll(holder).toBe(f.actor.id)
    await surface.locator('textarea').press('End')
    await surface.locator('textarea').press('!')
    await expect.poll(holder).toMatch(/^human:/)
    const keyboardRequest = JSON.parse(await runCate(f.page, f.terminal, 'panel', 'request-claim', worker.panelId, '--narrative', 'Finish reviewing', '--json'))
    await f.page.locator(`[data-interrupt-id="${keyboardRequest.interruptId}"]`).getByRole('button', { name: /^Reveal/ }).click()
    await f.page.getByRole('button', { name: 'Give it back', exact: true }).click()
    await expect.poll(holder).toBe(f.actor.id)
  })

  await test.step('terminating a second, still-running worker with its panel removes the panel and stops it', async () => {
    // Closing an owned, still-running worker panel must stop its actual Pi host.
    const closing = JSON.parse(await runCate(f.page, f.terminal, 'agent', 'spawn', '--role', 'pi-fixture', '--goal', 'Verify another source', '--task', 'Check another source', '--name', 'Closing Pi Worker')) as SpawnedWorker
    await expect.poll(() => f.page.evaluate(async id => (await window.electronAPI.lockState()).find(lock => lock.resource === `panel:${id}`)?.holderActorId, closing.panelId)).toBe(f.actor.id)
    const running = await f.page.evaluate(async id => {
      const state = await window.electronAPI.teamState(window.__cateE2E!.selectedWorkspaceId())
      return state.roots.flatMap(root => root.children).find(child => child.actor.id === id)?.actor
    }, closing.actorId)
    expect(running).toMatchObject({ id: closing.actorId, parentActorId: f.actor.id })
    expect(running!.endedAt).toBeUndefined()
    const terminated = JSON.parse(await runCate(f.page, f.terminal, 'agent', 'terminate', closing.actorId, '--close-panel'))
    expect(terminated.errors ?? []).toEqual([])
    await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), closing.panelId)).toBeFalsy()
    const closedResult = JSON.parse(await runCate(f.page, f.terminal, 'agent', 'wait', closing.actorId))
    expect(closedResult.actorId).toBe(closing.actorId)
    expect(['aborted', 'failed']).toContain(closedResult.outcome)
  })

  await test.step('when the parent exits, the worker passes to the human, who continues the chat', async () => {
    const pty = await f.page.evaluate(id => window.__cateE2E!.terminalPtyId(id), f.terminal)
    expect(pty).toBeTruthy()
    await f.page.evaluate(id => window.electronAPI.terminalKill(id), pty!)
    await expect.poll(holder).toMatch(/^human:/)
    await expect(windowTab(f.page, worker.panelId)).toContainText('Verify the independent source')

    // Claim dialogs and the second worker can change the canvas viewport.
    // Bring the original worker back before driving its actual Send button.
    const continuationNode = await f.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), worker.panelId)
    await bringNodeIntoView(f.page, continuationNode!, { x: 370, y: 140 })
    await clickThroughUnfocusedOverlay(overlay)
    await surface.locator('textarea').fill('Human follow-up: confirm the result')
    await surface.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(surface.locator('[data-pi-transcript]')).toContainText('Human continuation completed', { timeout: 30_000 })
    await expect.poll(holder).toMatch(/^human:/)
    await expect(surface.locator('[data-panel-header], [data-header-goal], input[aria-label="Chat name"]')).toHaveCount(0)
  })

  await test.step('after a clean quit and relaunch the worker keeps its name, its goal and the human claim', async () => {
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
    const launched = await launchApp({ userDataDir: f.userData, env: { PATH: `${path.join(f.workspace, '.e2e-bin')}${path.delimiter}${process.env.PATH ?? ''}`, ZDOTDIR: '/tmp/emptyzdot', CATE_E2E_AGENT_SHELL: '1', PI_OFFLINE: '1' } })
    restarted = launched.electronApp
    await expect.poll(() => launched.mainWindow.evaluate(id => window.__cateE2E!.nodeForPanel(id), worker.panelId)).toBeTruthy()
    const restoredNode = await launched.mainWindow.evaluate(id => window.__cateE2E!.nodeForPanel(id), worker.panelId)
    await bringNodeIntoView(launched.mainWindow, restoredNode!, { x: 370, y: 140 })
    const restored = launched.mainWindow.locator(`[data-node-id="${restoredNode}"]`)
    await expect(restored).toContainText('Verify the independent source')
    await expect.poll(() => launched.mainWindow.evaluate(async id => (await window.electronAPI.lockState()).find(lock => lock.resource === `panel:${id}`)?.holderActorId, worker.panelId)).toMatch(/^human:/)
    await expect(restored.locator('[data-panel-header], [data-header-goal], input[aria-label="Chat name"]')).toHaveCount(0)
    const actors = await launched.mainWindow.evaluate(() => window.electronAPI.actorList())
    expect(actors.filter(actor => actor.displayName === 'Named Pi Worker').every(actor => actor.id === worker.actorId)).toBe(true)
  })
})
