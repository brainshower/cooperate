// Window Top Declutter — agent conversations as window tabs — Phase Window Top Declutter (REQ-014, REQ-015)
// Test Plan: window-top-declutter §4.4.1, §4.4.2
// One isolated app per test. The provider is scripted for new chats, and restore reads two real JSONL transcripts.
import { test, expect } from '@playwright/test'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { launchBoardFixture, expandWorkspaceTree } from './fixtures/board'
import { installFauxResponder, startPiPanel } from './fixtures/faux-pi'
import { addSiblingWindowTab, launchSavedWindow, windowStack, windowTab } from './fixtures/window-tabs'
import { header, lines, SESSIONS_DIR, user } from '../src/runtime/workspaceSearch/chatTranscripts.test-support'

let running: { close(): Promise<void> } | undefined

test.afterEach(async () => { await running?.close(); running = undefined })

test('T-E-017 New Agent Chat opens a window tab and each tab keeps its own conversation', { annotation: [{ type: 'requirement', description: 'REQ-014: When the user opens New Agent Chat, the system shall open a window tab and each tab keeps its own conversation.' }, { type: 'requirement', description: 'REQ-015: When the user sends a message in each tab, the system shall keep each tab\'s own conversation.' }] }, async () => {
  const f = await launchBoardFixture()
  running = f
  await installFauxResponder(f, "() => fauxAssistantMessage('Conversation recorded.')")

  const first = await test.step('send a message in the first tab', () => startPiPanel(f, { x: 1000, y: 80 }, 'Check the orchard'))

  await expect(first.surface.getByTestId('pi-transcript')).toContainText('Conversation recorded.')

  const secondId = await addSiblingWindowTab(f.page, first.panelId, 'New Agent Chat')
  const secondBody = f.page.getByTestId('panel-host-' + String(secondId))

  await test.step('send a different message in the new tab', async () => {
    const composer = secondBody.locator('textarea')
    await composer.fill('Check the vineyard')
    await composer.press('Enter')
    await expect(secondBody.getByTestId('pi-transcript')).toContainText('Check the vineyard')
    await expect(secondBody.getByTestId('pi-transcript')).not.toContainText('Check the orchard')
  })

  await test.step('return to the first conversation', async () => {
    await windowTab(f.page, first.panelId).click()
    await expect(first.surface.getByTestId('pi-transcript')).toContainText('Check the orchard')
    await expect(first.surface.getByTestId('pi-transcript')).not.toContainText('Check the vineyard')
  })
})

test('T-E-018 the Navigator reveals an open chat in its existing window tab', { annotation: { type: 'requirement', description: 'REQ-018: When the user opens an already-open chat from the Navigator, the system shall reveal its tab instead of making another.' } }, async () => {
  const f = await launchBoardFixture()
  running = f
  await installFauxResponder(f, "() => fauxAssistantMessage('Open conversation.')")
  const first = await startPiPanel(f, { x: 1000, y: 80 }, 'Find this conversation')
  const second = await addSiblingWindowTab(f.page, first.panelId, 'New Agent Chat')
  await expandWorkspaceTree(f.page)
  await expect(f.page.getByTestId('panel-host-' + String(second))).toBeVisible()
  await expect(first.surface).toHaveCount(0)

  await f.page.getByTestId('chat-row-' + String(first.chatId)).click()
  await expect(first.surface.getByTestId('pi-transcript')).toContainText('Find this conversation')
  await expect(windowStack(f.page, first.panelId).getByTestId(/^dock-tab-panel-id-/)).toHaveCount(2)
  await expect(f.page.getByText(/Pick a spot/)).toHaveCount(0)
})

test('T-E-019 a legacy agent window opens with both conversations and the latest selected', { annotation: { type: 'requirement', description: 'REQ-019: When a workspace is saved with one agent window hosting two chats, the system shall open it with two tabs in that window; both transcripts are intact.' } }, async () => {
  const panelId = 'legacy-agent'
  const f = await launchSavedWindow(panelId, { type: 'cateAgent', title: 'Saved agent' }, async directory => {
    const root = path.dirname(directory)
    const sessions = path.join(root, SESSIONS_DIR)
    await mkdir(sessions, { recursive: true })
    const chats = await Promise.all(['Orchard inventory', 'Vineyard inventory'].map(async (goal, i) => {
      const id = `saved-chat-${i}`
      const sessionFile = path.join(sessions, `${id}.jsonl`)
      await writeFile(sessionFile, lines([
        { ...header(), id, cwd: root },
        user(`${goal} transcript`, '2026-11-19T12:00:00.000Z', `entry-0${i}`),
      ]))
      return { id, title: goal, goal, createdAt: 1, updatedAt: 2 + i, hostPanelId: panelId, sessionFile }
    }))
    await writeFile(path.join(directory, 'chats.json'), JSON.stringify({ version: 1, chats }))
  })
  running = f
  const stack = windowStack(f.page, panelId)
  const pills = stack.getByTestId(/^dock-tab-panel-id-/)
  await expect(pills).toHaveCount(2)
  await expect(pills.first()).toContainText('Orchard inventory')
  await expect(pills.last()).toContainText('Vineyard inventory')
  await expect(stack.getByTestId('pi-transcript')).toContainText('Vineyard inventory transcript')
  await windowTab(f.page, panelId).click()
  await expect(stack.getByTestId('pi-transcript')).toContainText('Orchard inventory transcript')
})
