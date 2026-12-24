// Reopened sub-agent — Reopen window gives a read-only panel; Continue makes it live — Phase 9.2 (REQ-035, REQ-036)
// Test Plan: pi-agent-panel §4.2.10
// A scripted real Pi (faux provider, fixtures/faux-pi.ts) spawns one worker that reads a
// file and returns. Its window is closed through the harness, then reopened from the
// parent's Sub-agents row the way a person does. A failed Continue is unit-tested
// (T-U-080).

import { E2E_TIMEOUT_15000_MS, E2E_TIMEOUT_180000_MS, E2E_TIMEOUT_20000_MS, E2E_TIMEOUT_30000_MS, E2E_TIMEOUT_60000_MS } from './fixtures/timeouts'
import { test, expect } from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'
import { launchBoardFixture, type BoardFixture } from './fixtures/board'
import { windowTab } from './fixtures/window-tabs'
import { focusPanel, installFauxResponder, overviewOf, startPiPanel, writeRole } from './fixtures/faux-pi'

let f: BoardFixture

test.afterEach(async () => { await f?.close() })

const RESPONDER = `(context) => {
  const firstUser = JSON.stringify(context.messages.find(message => message.role === 'user') ?? '')
  const results = context.messages.filter(message => message.role === 'toolResult')
  if (firstUser.includes('REOPEN_WORK')) {
    if (results.length === 0) return fauxAssistantMessage([fauxToolCall('read', { path: 'alpha.md' }, { id: 'read-1' })])
    return fauxAssistantMessage('Checked the alpha notes.')
  }
  if (firstUser.includes('REOPEN')) {
    if (results.length === 0) return fauxAssistantMessage([fauxToolCall('spawn_agent', { workers: [
      { name: 'Reopen Worker', role: 'reopen-worker', goal: 'Check the alpha notes', task: 'REOPEN_WORK alpha' },
    ] }, { id: 'spawn-1' })])
    return fauxAssistantMessage('The worker finished.')
  }
  return fauxAssistantMessage('Ready.')
}`

test('T-E-015 Reopen window on a closed worker gives a read-only panel; Continue brings back the composer and the parent row goes live', { annotation: { type: 'requirement', description: 'REQ-035: When the user reopens a closed worker, the system shall give a read-only panel. REQ-036: When the user continues, the system shall bring back the composer and the parent row goes live.' } }, async () => {
  test.setTimeout(E2E_TIMEOUT_180000_MS)
  f = await launchBoardFixture()
  await f.page.evaluate(() => window.electronAPI.settingsSet('agentDetailsDefault', 'shown'))
  await installFauxResponder(f, RESPONDER)
  await writeRole(f, 'reopen-worker', 'read')
  await fs.writeFile(path.join(f.workspace, 'alpha.md'), '# Alpha notes\n')
  const grantSpawn = async (actorId: string) => { await f.page.evaluate(id => window.__cateE2E!.actorCapabilityGrant(id, 'spawn'), actorId) }
  const { panelId, actorId, surface } = await startPiPanel(f, { x: 400, y: 80 }, 'REOPEN check the notes', grantSpawn)
  await expect.poll(async () => (await overviewOf(f, actorId))?.subAgents[0]?.status, { timeout: E2E_TIMEOUT_60000_MS }).toBe('closed')
  const worker = (await overviewOf(f, actorId))!.subAgents[0]
  expect(worker.windowOpen).toBe(true)
  const workerActor = worker.actor.id

  const reopened = await test.step('close the finished worker\'s window and reopen it from the parent\'s row', async () => {
    await f.page.evaluate(id => window.__cateE2E!.closePanel(id), worker.actor.panelId!)
    await expect.poll(async () => { const row = (await overviewOf(f, actorId))?.subAgents[0]; return [row?.windowOpen, row?.canReopen] }, { timeout: E2E_TIMEOUT_20000_MS }).toStrictEqual([false, true])
    await focusPanel(f, panelId)
    await surface.getByTestId('slideout-button').click()
    const row = surface.getByTestId('sub-agent-row-' + String(workerActor))
    await row.locator('[role="button"]').first().click({ position: { x: 60, y: 12 } })
    await expect(row.getByTestId('go-to-button')).toHaveText('Reopen window')
    const before = new Set((await f.page.evaluate(() => window.__cateE2E!.nodes())).map(node => node.panelId))
    await row.getByTestId('go-to-button').click()
    await expect.poll(async () => (await f.page.evaluate(() => window.__cateE2E!.nodes())).find(node => !before.has(node.panelId))?.panelId ?? null, { timeout: E2E_TIMEOUT_15000_MS }).not.toBeNull()
    return (await f.page.evaluate(() => window.__cateE2E!.nodes())).find(node => !before.has(node.panelId))!
  })

  const view = await focusPanel(f, reopened.panelId)
  const cont = view.getByRole('button', { name: 'Continue this agent' })

  await test.step('the reopened panel is read-only: banner, transcript, Continue, no composer, no pause, no status glow, its file', async () => {
    await expect(view.getByTestId('reopened-banner')).toHaveText('Reopened read-only — this agent session ended. Continuing starts it again with its history.')
    await expect(view.locator('[data-status-chip]')).toContainText('Closed')
    await expect(windowTab(f.page, reopened.panelId)).toContainText('Check the alpha notes')
    await expect(view.getByTestId('pi-transcript')).toContainText('Checked the alpha notes.')
    await expect(view.getByTestId('read-only-composer')).toContainText('Read-only')
    await expect(cont).toBeEnabled()
    await expect(view.getByRole('textbox', { name: /Message|Ask/ })).toHaveCount(0)
    await expect(view.locator('textarea')).toHaveCount(0)
    // Give this worker its own child: without the read-only guard Pause would render.
    // The same message leaves the parent with no team, so its own Pause team going
    // away is the positive sign the renderer took the injected state.
    const teamPause = /^(Pause|Resume)( team)?$/
    const parentPause = surface.getByRole('button', { name: teamPause })
    await expect(parentPause.first()).toBeVisible()
    const workspaceId = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
    await f.app.evaluate(({ BrowserWindow }, { workspaceId, parentId, actorId }) => {
      const roots = [
        { actor: { id: parentId, displayName: 'Parent' }, children: [] },
        { actor: { id: actorId, displayName: 'Reopen Worker' }, children: [{ actor: { id: 'fixture-grandchild', displayName: 'Grandchild' }, children: [] }] },
      ]
      for (const win of BrowserWindow.getAllWindows()) win.webContents.send('team:state', { workspaceId, roots })
    }, { workspaceId, parentId: actorId, actorId: workerActor })
    await expect(parentPause).toHaveCount(0)
    await expect(view.getByRole('button', { name: teamPause })).toHaveCount(0)
    await expect(view.locator('[data-header-goal], [data-goal-pencil]')).toHaveCount(0)
    // The node keeps its focus/selection halo; it carries no status colour.
    const glow = f.page.getByTestId('glow-for-' + String(reopened.id))
    await expect(glow).toHaveCount(1)
    expect(await glow.evaluate(element => (element as HTMLElement).style.boxShadow)).not.toContain('--status-')
    // Persisted lists: its slide-out still lists the file it read.
    await view.getByTestId('slideout-button').click()
    await expect(view.getByTestId('file-row')).toHaveAttribute('data-file-row', path.join(f.workspace, 'alpha.md'))
  })

  await test.step('Continue brings back the composer, the worker goes idle, and the parent\'s row shows it live', async () => {
    await cont.click()
    await expect(view.getByTestId('reopened-banner')).toHaveCount(0, { timeout: E2E_TIMEOUT_30000_MS })
    await expect(view.locator('textarea').first()).toBeVisible()
    await expect.poll(async () => (await overviewOf(f, workerActor))?.status, { timeout: E2E_TIMEOUT_30000_MS }).toBe('idle')
    await expect.poll(async () => (await overviewOf(f, actorId))?.subAgents.find(item => item.actor.id === workerActor)?.status, { timeout: E2E_TIMEOUT_30000_MS }).toBe('idle')
    await focusPanel(f, panelId)
    // The parent's overview was left open; its open state belongs to the panel.
    await expect(surface.locator('[data-slideout]')).toBeVisible()
    await expect(surface.locator(`[data-sub-agent-row="${workerActor}"] [data-agent-status]`).first()).toHaveAttribute('data-agent-status', 'idle')
  })
})
