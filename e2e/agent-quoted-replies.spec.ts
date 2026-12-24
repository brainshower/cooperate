// Smart Agent Replies — quote successive passages in a canvas Agent — Phase: none, a smaller feature (REQ-004)
// Test Plan: smart-agent-replies §3.1
// One seeded Agent chat in an off-screen window. Uses real mouse drags and keyboard input.

import { selectPassage } from './fixtures/passage'
import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { bringNodeIntoView, closeApp, focusHiddenWindow, getNodeOrigin, launchApp, removeTempFolders } from './fixtures/electron-app'
import { openPiGate } from './fixtures/context-app'
import { trustAndOpenWorkspace } from './fixtures/workspace-trust'

let app: ElectronApplication | undefined
let page: Page
let folders: string[]

test.beforeEach(async () => {
  folders = []
  const userData = mkdtempSync(path.join(tmpdir(), 'cate-quoted-replies-user-'))
  folders.push(userData)
  const workspace = realpathSync(mkdtempSync(path.join(tmpdir(), 'cate-quoted-replies-workspace-')))
  folders.push(workspace)
  const launched = await launchApp({ userDataDir: userData })
  app = launched.electronApp
  page = launched.mainWindow
  const native = await app.browserWindow(page)
  await native.evaluate(window => { window.setSize(1500, 900) })
  await native.dispose()
  await focusHiddenWindow(app, page)
  await openPiGate(app)
  await trustAndOpenWorkspace(page, workspace)
})

test.afterEach(async () => {
  if (app) await closeApp(app)
  removeTempFolders(...folders)
  app = undefined
  folders = []
})

test('T-E-002 quotes a second passage while keeping the Agent in place and preserving the first draft', { annotation: { type: 'requirement', description: 'REQ-004: When the user queues successive quotes from an active canvas Agent, the system shall keep the Agent active and in place while retaining both quotes and the first draft.' } }, async () => {
  // Arrange one visible Agent with two selectable passages and no model process.
  const firstQuote = 'First passage for a reply.'
  const secondQuote = 'Second passage for another reply.'
  const draft = 'Please expand on the first point.'
  const secondDraft = 'Another point.'
  const { nodeId } = await page.evaluate(({ firstQuote, secondQuote }) => window.__cateE2E!.seedCateAgentChat(
    { x: 20, y: 40 },
    [{ id: 'answer', type: 'assistant', text: `${firstQuote}\n\n${secondQuote}`, streaming: false }],
  ), { firstQuote, secondQuote })
  await bringNodeIntoView(page, nodeId, { x: 380, y: 150 })
  const agent = page.getByTestId(`canvas-node-${nodeId}`)
  const transcript = agent.getByTestId('pi-transcript')
  const reply = page.getByRole('toolbar').getByRole('button', { name: 'Reply', exact: true })
  const cards = agent.getByTestId('reply-card')
  await expect(agent).toHaveAttribute('data-node-active', 'true')
  await expect(transcript.getByText(firstQuote, { exact: true })).toBeVisible()
  const origin = await getNodeOrigin(page, nodeId)
  expect(origin).not.toBeNull()

  // Act through the same gestures used to queue separate replies in one draft.
  await test.step('Quote the first passage and type in its reply field', async () => {
    await selectPassage(page, transcript.getByText(firstQuote, { exact: true }))
    await reply.click()
    const field = page.getByPlaceholder('Add your reply')
    await expect(field).toBeFocused()
    await page.keyboard.insertText(draft)
    await expect(field).toHaveValue(draft)
    await page.getByRole('button', { name: 'Add to replies' }).click()
  })

  await test.step('Drag-select and quote the second passage directly from the transcript', async () => {
    await selectPassage(page, transcript.getByText(secondQuote, { exact: true }))
    expect(await getNodeOrigin(page, nodeId), 'the second drag leaves the Agent in place').toStrictEqual(origin)
    await reply.click()
    await expect(page.getByPlaceholder('Add your reply')).toBeVisible()
    await page.getByPlaceholder('Add your reply').fill(secondDraft)
    await page.getByRole('button', { name: 'Add to replies' }).click()
  })

  // Assert that both quotes are queued and the first draft is still there.
  expect(await getNodeOrigin(page, nodeId), 'adding the second reply leaves the Agent in place').toStrictEqual(origin)
  await expect(agent).toHaveAttribute('data-node-active', 'true')
  await expect(cards).toHaveCount(2)
  await expect(cards).toContainText([firstQuote, secondQuote])
  const firstCard = cards.filter({ has: page.getByText(firstQuote, { exact: true }) })
  const secondCard = cards.filter({ has: page.getByText(secondQuote, { exact: true }) })
  await expect(firstCard).toHaveCount(1)
  await expect(firstCard.getByText(firstQuote, { exact: true })).toBeVisible()
  await expect(firstCard.getByRole('button', { name: draft, exact: true })).toBeVisible()
  await expect(secondCard).toHaveCount(1)
  await expect(secondCard.getByText(secondQuote, { exact: true })).toBeVisible()
  const secondReply = secondCard.getByRole('textbox', { name: 'Reply 2' })
  await expect(secondReply).toBeFocused()
  await expect(secondReply).toHaveValue(secondDraft)
})
