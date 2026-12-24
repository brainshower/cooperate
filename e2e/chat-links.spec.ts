// Chat links — opening messages from notes and replies — Phase 25 (REQ-007, REQ-008)
// Test Plan: provenance-foundations §4.3.2
// One scratch workspace per test. Seed the destination transcript and script the reply through the harness.
import { expect, test, type Page, type ElectronApplication } from '@playwright/test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { bringNodeIntoView, closeApp, launchApp } from './fixtures/electron-app'
import { focusPanel, openPiGate } from './fixtures/context-app'
import { lines, reply, SESSIONS_DIR, user } from '../src/runtime/workspaceSearch/chatTranscripts.test-support'
import type { BoardMutationResult } from '../src/shared/boards'

let app: ElectronApplication, page: Page, root: string
const link = 'cooperate:chat/orbit/a1000001'
const outlined = () => page.locator('[data-entry-id="a1000001"][data-jump-highlight]')
const panels = () => page.evaluate(() => window.__cateE2E!.panelIdsOfType('cateAgent'))

test.beforeEach(async () => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), 'orbit-links-')))
  mkdirSync(path.join(root, SESSIONS_DIR), { recursive: true })
  const sessionFile = path.join(root, SESSIONS_DIR, 'orbit.jsonl')
  const observations = Array.from({ length: 40 }, (_, i) =>
    user(`Observation ${i + 1}: How far did the indigo moon travel between sunrise and sunset on this orbit?`))
  writeFileSync(sessionFile, lines([
    user('Which moon?'), reply('Indigo moon', undefined, 'a1000001'), ...observations, user('Last question'),
  ]))
  writeFileSync(path.join(root, '.cooperate/chats.json'), JSON.stringify({ version: 1, chats: [
    { id: 'orbit', title: 'Moons', createdAt: 1, updatedAt: 2, sessionFile },
  ] }))
  const note = path.join(root, 'orbit.md')
  writeFileSync(note, '[Moon](' + link + ') [Deleted](cooperate:chat/gone) [Lost](cooperate:chat/orbit/missing) [Bad](cooperate:chat/a/b/c)')
  ;({ electronApp: app, mainWindow: page } = await launchApp({ start: root, env: { PI_OFFLINE: '1' } }))
  await openPiGate(app)
  await page.evaluate(file => window.__cateE2E!.openFile(file, { x: 100, y: 100 }), note)
  await page.getByRole('button', { name: 'Preview', exact: true }).click()
})

test.afterEach(async () => { if (app) await closeApp(app); rmSync(root, { recursive: true, force: true }) })

test('T-E-25.1.03 a note link outlines the linked reply', async () => {
  await page.getByText('Moon', { exact: true }).click()
  await expect(outlined()).toContainText('Indigo moon')
})

test('T-E-25.1.04 deleted chat and missing message links show different notices and a missing message opens at the end', async () => {
  await test.step('Deleted chat opens nothing', async () => {
    await page.getByText('Deleted', { exact: true }).click()
    await expect(page.getByText('This chat no longer exists.')).toBeVisible()
    expect(await panels()).toEqual([])
  })

  await test.step('Missing message leaves the end visible', async () => {
    await page.getByText('Lost', { exact: true }).click()
    await expect(page.getByText('That message is no longer in the chat.')).toBeVisible({ timeout: 10000 })
    await expect(page.getByText('Last question')).toBeInViewport()
    await expect(page.getByText('Which moon?')).not.toBeInViewport()
  })
})

test('T-E-25.1.07 a bad note link gives a notice and reply links open a board and a message', async () => {
  await test.step('Malformed link opens nothing', async () => {
    await page.getByText('Bad', { exact: true }).click()
    await expect(page.getByText("Couldn't find cooperate:chat/a/b/c")).toBeVisible()
    expect(await panels()).toEqual([])
  })

  const board = await page.evaluate(() => window.electronAPI.boardOp({ workspaceId: window.__cateE2E!.selectedWorkspaceId()!, operation: 'create', args: { name: 'Orbit tasks', visibility: 'workspace' } })) as BoardMutationResult
  const seeded = await page.evaluate(text => window.__cateE2E!.seedCateAgentChat({ x: 150, y: 110 }, [
    { type: 'user', id: 'u', text: 'Recall' }, { type: 'assistant', id: 'a', text, streaming: false },
  ]), '[Moment](' + link + ') [Tasks](cooperate:board/' + board.board!.id + ')')

  await test.step('Open the linked moment', async () => {
    await page.getByRole('link', { name: 'Moment' }).click()
    await expect(outlined()).toContainText('Indigo moon')
  })

  await test.step('Open the board', async () => {
    await focusPanel(page, seeded.panelId)
    await bringNodeIntoView(page, seeded.nodeId, { x: 330, y: 100 })
    await page.getByRole('link', { name: 'Tasks' }).click()
    await expect(page.getByText('Orbit tasks', { exact: true }).first()).toBeVisible()
    await expect.poll(() => page.evaluate(() => window.__cateE2E!.panelIdsOfType('kanban'))).toHaveLength(1)
  })
})
