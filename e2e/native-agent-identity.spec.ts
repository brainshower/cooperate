// Native agent identity — chat goals, window tabs and Navigator renaming — Phase Navigation Consolidation (REQ-001–REQ-003) and Window Top Declutter (REQ-021)
// Test Plan: navigation-consolidation §4.1
// Test Plan: window-top-declutter §4.5.3
// Auxiliary cross-surface contract for the agent identity and goal; the plan's native-menu case is covered in agent-row-menu.spec.ts.
// A scripted provider in one isolated workspace keeps both agent identities available to inspect.
import { expect, test } from '@playwright/test'
import { expandWorkspaceTree, launchBoardFixture, type BoardFixture } from './fixtures/board'
import { focusPanel, installFauxResponder, overviewOf, startPiPanel } from './fixtures/faux-pi'
import { addSiblingWindowTab, windowTab } from './fixtures/window-tabs'
import { answerNativeMenus, pickNextMenuItem } from './fixtures/nativeMenu'

let f: BoardFixture

test.afterEach(async () => { await f?.close() })

test('AUX-native-agent-identity native panel, Windows row and chat rows follow the selected chat actor through goal rename, Windows-row rename, external rename and a closed chat', async () => {
  test.setTimeout(150_000)
  f = await launchBoardFixture()
  await answerNativeMenus(f.app)
  await installFauxResponder(f, `(context) => fauxAssistantMessage('Checked the requested task.')`)
  const first = await startPiPanel(f, { x: 1000, y: 80 }, 'Investigate a failing build')
  const workspaceId = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
  const registered = (actorId: string) => f.page.evaluate(async ({ workspaceId, actorId }) => (await window.electronAPI.actorList(workspaceId)).some(actor => actor.id === actorId), { workspaceId, actorId })
  await expect.poll(() => registered(first.actorId), { timeout: 30_000 }).toBe(true)
  const panelTab = windowTab(f.page, first.panelId)
  const chatRow = (chatId: string) => f.page.locator(`[data-chat-row="${chatId}"]`)
  const agentName = async (actorId: string) => (await overviewOf(f, actorId))?.actor.name
  const goalOf = async (actorId: string) => (await overviewOf(f, actorId))?.goal
  // Rename from the chat row sets that chat's goal.
  const renameRow = async (chatId: string, name: string) => {
    await pickNextMenuItem(f.app, 'rename')
    await chatRow(chatId).click({ button: 'right' })
    const field = f.page.locator('[data-chat-rename]')
    await field.fill(name)
    await field.press('Enter')
    await expect(field).toHaveCount(0)
  }
  await expandWorkspaceTree(f.page)
  // The agent's overview arrives a moment after the chat registers: wait for its name before
  // taking it as the one a rename must leave alone.
  await expect.poll(() => agentName(first.actorId), { timeout: 15_000 }).toBeTruthy()
  const firstName = await agentName(first.actorId)
  await renameRow(first.chatId, 'Cate Investigation')
  await expect.poll(() => goalOf(first.actorId)).toBe('Cate Investigation')
  await expect(chatRow(first.chatId)).toContainText('Cate Investigation')
  await expect(panelTab).toContainText('Cate Investigation')
  await expect(panelTab).not.toContainText('Agent:')
  expect(await agentName(first.actorId)).toBe(firstName)

  await focusPanel(f, first.panelId)
  const secondPanel = await addSiblingWindowTab(f.page, first.panelId, 'New Agent Chat')
  const second = f.page.locator(`[data-panel-host="${secondPanel}"]`)
  await second.locator('textarea').fill('Review the test results')
  await second.locator('textarea').press('Enter')
  let secondChat = ''
  await expect.poll(async () => (secondChat = await f.page.evaluate(id => window.__cateE2E!.activeCateAgentChatId(id), secondPanel) ?? '')).not.toBe('')
  const secondActor = `cate-agent:${workspaceId}:cate-direct:${secondChat}`
  await expect.poll(() => registered(secondActor), { timeout: 30_000 }).toBe(true)
  await renameRow(secondChat, 'Test Review')
  await expect.poll(() => goalOf(secondActor)).toBe('Test Review')
  await expect(chatRow(secondChat)).toContainText('Test Review')
  // Each rename lands on its own chat; the window is titled by its selected chat.
  await expect(chatRow(first.chatId)).toContainText('Cate Investigation')
  expect(await goalOf(first.actorId)).toBe('Cate Investigation')
  await expect(windowTab(f.page, secondPanel)).toContainText('Test Review')

  // The Windows row is named by the selected chat's goal alone. Renaming it sets
  // that goal, leaves the agent's name alone, and refuses a name that is too long.
  await expect.poll(() => agentName(secondActor), { timeout: 15_000 }).toBeTruthy()
  const secondName = (await agentName(secondActor))!
  const workspaceRow = f.page.locator(`[data-window-row="${secondPanel}"]`)
  await expect(workspaceRow).toHaveAttribute('title', 'Test Review')
  await expect(workspaceRow).not.toContainText('Agent')
  await workspaceRow.locator('span.truncate').last().dblclick()
  const field = workspaceRow.locator('input')
  await expect(field).toHaveValue('Test Review')
  await field.fill('x'.repeat(111))
  await field.press('Enter')
  await expect(field).toHaveAttribute('aria-invalid', 'true')
  await expect(workspaceRow.getByRole('alert')).toContainText('1–110 characters')
  await field.fill('Review the failing tests')
  await field.press('Enter')
  await expect(field).toHaveCount(0)
  await expect.poll(() => goalOf(secondActor)).toBe('Review the failing tests')
  await expect(workspaceRow).toHaveAttribute('title', 'Review the failing tests')
  await expect(windowTab(f.page, secondPanel)).toContainText('Review the failing tests')
  await expect(chatRow(secondChat)).toContainText('Review the failing tests')
  expect(await agentName(secondActor)).toBe(secondName)

  // An outside agent rename changes the agent's name but not the chat's goal.
  await f.page.evaluate(({ actorId }) => window.electronAPI.actorRename(actorId, 'External Investigation'), { actorId: first.actorId })
  await expect.poll(() => agentName(first.actorId)).toBe('External Investigation')
  expect(await goalOf(first.actorId)).toBe('Cate Investigation')
  await expect(chatRow(first.chatId)).toContainText('Cate Investigation')

  // Closing a chat's tab ends its agent; the chat can still be renamed.
  await panelTab.click()
  await f.page.evaluate(() => window.__cateE2E!.actorConfirmResponseSet(true))
  await panelTab.locator('[data-tab-close]').click()
  await expect.poll(() => registered(first.actorId), { timeout: 30_000 }).toBe(false)
  await renameRow(first.chatId, 'Revisited Investigation')
  await expect.poll(() => goalOf(first.actorId)).toBe('Revisited Investigation')
  await expect(chatRow(first.chatId)).toContainText('Revisited Investigation')
  await expect(f.page.getByTestId('transient-notice')).toHaveCount(0)
})

test('T-E-025 naming a new window before its first prompt registers the session under that name', {
  annotation: { type: 'plan', description: 'window-top-declutter' },
}, async () => {
  f = await launchBoardFixture()
  await installFauxResponder(f, `() => fauxAssistantMessage('Reviewed the notes.')`)
  const panelId = await f.page.evaluate(() => window.__cateE2E!.createCateAgentPanel({ x: 1000, y: 80 }))
  const surface = await focusPanel(f, panelId)
  const title = windowTab(f.page, panelId)
  await expect(title).toContainText('Agent 1')
  await title.locator('.truncate').last().dblclick()
  const field = title.getByRole('textbox', { name: 'Rename' })
  await field.fill('Launch Researcher')
  await field.press('Enter')
  await expect(title).toContainText('Launch Researcher')

  const composer = surface.locator('textarea').first()
  await composer.fill('Review the launch notes')
  await composer.press('Enter')
  await expect(surface.getByText('Reviewed the notes.')).toBeVisible({ timeout: 30_000 })
  const name = await f.page.evaluate(async id => {
    const chatId = window.__cateE2E!.activeCateAgentChatId(id)
    const ws = window.__cateE2E!.selectedWorkspaceId()
    const [actor] = await window.electronAPI.actorList(ws, `cate-agent:${ws}:cate-direct:${chatId}`)
    return actor?.displayName
  }, panelId)
  expect(name).toBe('Launch Researcher')
  await expect(title.locator('[data-owner-dot]')).toHaveAttribute('aria-label', 'Owner: Launch Researcher')
})
