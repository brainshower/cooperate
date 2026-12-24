// Pi Agent Panel — reopening your own closed chat from its chat row — Phase 9.2 (REQ-049)
// Test Plan: pi-agent-panel §4.2.12
// A scripted real Pi (faux provider, fixtures/faux-pi.ts) on the board fixture. The
// chat is named and closed, then reopened by clicking its row in the workspace
// sidebar, taking placement spot 1, and continued with a new message.

import { dockPanelTestId } from './fixtures/window-tabs'
import { expect, test } from '@playwright/test'
import { expandWorkspaceTree, launchBoardFixture, type BoardFixture } from './fixtures/board'
import { focusPanel, installFauxResponder, overviewOf, startPiPanel } from './fixtures/faux-pi'
import { answerNativeMenus, pickNextMenuItem } from './fixtures/nativeMenu'

let f: BoardFixture

test.afterEach(async () => { await f?.close() })

// A closed chat stays a chat row; clicking it reopens it. Your own chat reopens
// ready to type (only a worker reopens read-only: agent-reopen.spec.ts).
test('T-E-032 a closed regular chat reopens from its chat row with the same identity and transcript, ready to type', { annotation: { type: 'requirement', description: 'REQ-049: When the user reopens their closed chat from its chat row, the system shall restore the same chat with its name, transcript and editable composer, and continue with the same agent.' } }, async () => {
  f = await launchBoardFixture()
  await installFauxResponder(f, `(context) => fauxAssistantMessage(context.messages.filter(message => message.role === 'user').length > 1 ? 'Picked up where we left off.' : 'Saved investigation transcript.')`)
  const first = await startPiPanel(f, { x: 400, y: 80 }, 'Investigate History reopening')
  const workspaceId = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
  await expect(first.surface.getByTestId('pi-transcript')).toContainText('Saved investigation transcript.')
  const row = f.page.getByTestId('chat-row-' + String(first.chatId))

  const actorIds = await test.step('the user names the chat from its chat row', async () => {
    // Name it from its chat row: one name for the chat, its tab and its agent.
    await answerNativeMenus(f.app)
    await expandWorkspaceTree(f.page)
    await pickNextMenuItem(f.app, 'rename')
    await row.click({ button: 'right' })
    const field = f.page.getByTestId('chat-rename')
    await field.fill('History Investigator')
    await field.press('Enter')
    await expect(row).toContainText('History Investigator')
    await expect(f.page.getByTestId(dockPanelTestId(first.panelId))).toContainText('History Investigator')
    const ids = await f.page.evaluate(async workspaceId => (await window.electronAPI.actorList(workspaceId)).filter(actor => actor.kind === 'agent').map(actor => actor.id).sort(), workspaceId)
    expect(ids).toContain(first.actorId)
    return ids
  })

  await test.step('closing its window leaves a reopenable chat row with the name', async () => {
    await f.page.evaluate(id => window.__cateE2E!.closePanel(id), first.panelId)
    await expect.poll(async () => (await overviewOf(f, first.actorId))?.status).toBe('closed')
    await expect(row).toContainText('History Investigator')
    await expect.poll(async () => (await overviewOf(f, first.actorId))?.canReopen).toBe(true)
  })

  const view = await test.step('clicking the row reopens the same chat, with its transcript and name, ready to type', async () => {
    const before = new Set((await f.page.evaluate(() => window.__cateE2E!.nodes())).map(node => node.panelId))
    await row.click()
    // On a canvas the new window asks where to go: take spot 1.
    await expect(f.page.getByText(/Pick a spot/)).toBeVisible()
    await f.page.keyboard.press('1')
    let reopenedId = ''
    await expect.poll(async () => (reopenedId = (await f.page.evaluate(() => window.__cateE2E!.nodes())).find(node => !before.has(node.panelId))?.panelId ?? '')).not.toBe('')
    const reopened = await focusPanel(f, reopenedId)
    await expect(reopened.getByTestId('pi-transcript')).toContainText('Saved investigation transcript.')
    await expect(f.page.getByTestId(dockPanelTestId(reopenedId))).toContainText('History Investigator')
    await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.activeCateAgentChatId(id), reopenedId)).toBe(first.chatId)
    await expect(reopened.getByTestId('reopened-banner')).toHaveCount(0)
    const composer = reopened.getByTestId('chat-composer-input')
    await expect(composer).toBeVisible()
    await expect(composer).toBeEditable()
    return reopened
  })

  await test.step('the same agent continues the conversation', async () => {
    // The same agent picks up with its history: no new actor appears.
    const composer = view.getByTestId('chat-composer-input')
    await composer.fill('Carry on')
    await composer.press('Enter')
    await expect(view.getByTestId('pi-transcript')).toContainText('Picked up where we left off.')
    await expect.poll(async () => (await overviewOf(f, first.actorId))?.status).toBe('idle')
    expect(await f.page.evaluate(async workspaceId => (await window.electronAPI.actorList(workspaceId)).filter(actor => actor.kind === 'agent').map(actor => actor.id).sort(), workspaceId)).toStrictEqual(actorIds)
  })
})
