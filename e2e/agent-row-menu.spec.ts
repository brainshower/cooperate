// Sidebar row menus — the Windows row's and the chat row's right-click menus, and Rename — Phase: none, Navigation Consolidation (REQ-001, REQ-002), Phase 25 (REQ-017)
// Test Plan: navigation-consolidation §4.1
// Drives the real renderer -> preload -> main native-menu path: Menu.prototype.popup is replaced
// in main to record each menu's items and click the one the test names, because OS menus cannot
// be read through the DOM. The agent is the scripted faux provider. Each menu's items in every
// state, a rejected rename and the keyboard path to the menus are unit-tested (Test Plan §4.2).

import { E2E_TIMEOUT_30000_MS } from './fixtures/timeouts'
import { expect, test } from '@playwright/test'
import type { Menu as ElectronMenu, PopupOptions } from 'electron'
import { expandWorkspaceTree, launchBoardFixture, type BoardFixture } from './fixtures/board'
import { focusPanel, installFauxResponder, overviewOf, startPiPanel } from './fixtures/faux-pi'
import { addSiblingWindowTab, windowTab } from './fixtures/window-tabs'

type MenuTest = { next: string | null; menus: string[][] }

let f: BoardFixture

test.afterEach(async () => { await f?.close() })

test('T-E-001 Windows-row and chat-row right-clicks use native menus, and Rename on a chat row sets that chat\'s goal', { annotation: [
  { type: 'requirement', description: 'REQ-001: When the user right-clicks a Windows row or chat row, the system shall use native menus.' },
  { type: 'requirement', description: 'REQ-002: When the user renames a chat row, the system shall set the goal of that chat.' },
  { type: 'requirement-source', description: 'REQ-017: provenance-foundations' },
  { type: 'requirement', description: 'REQ-017: The chat menu shall list Archive directly above Delete.' },
] }, async () => {
  f = await launchBoardFixture()
  await installFauxResponder(f, `(context) => fauxAssistantMessage('Done.')`)
  const first = await startPiPanel(f, { x: 1000, y: 80 }, 'Investigate menu behavior')
  const firstWorkspace = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
  await expect.poll(() => f.page.evaluate(async ({ workspaceId, actorId }) => (await window.electronAPI.actorList(workspaceId)).some(actor => actor.id === actorId), { workspaceId: firstWorkspace, actorId: first.actorId }), { timeout: E2E_TIMEOUT_30000_MS }).toBe(true)
  await f.page.evaluate(({ actorId }) => window.electronAPI.actorRename(actorId, 'Investigator'), { actorId: first.actorId })
  await expandWorkspaceTree(f.page)
  const panelTab = windowTab(f.page, first.panelId)
  // Until its chat has a goal, the window row reads the agent's name.
  const resource = () => f.page.getByTestId(`window-row-${first.panelId}`)
  const row = (chatId: string) => f.page.getByTestId('chat-row-' + String(chatId))
  const agentName = async (actorId: string) => (await overviewOf(f, actorId))?.actor.name
  const goalOf = async (actorId: string) => (await overviewOf(f, actorId))?.goal
  await expect.poll(() => agentName(first.actorId)).toBe('Investigator')
  // Exercise real renderer -> preload -> main Menu construction. Select native
  // items in main because OS menus cannot be queried through Playwright's DOM.
  await f.app.evaluate(({ Menu }) => {
    const state: MenuTest = { next: null, menus: [] }
    ;(globalThis as unknown as { agentMenuTest: MenuTest }).agentMenuTest = state
    Menu.prototype.popup = function(this: ElectronMenu, options: PopupOptions = {}) {
      state.menus.push(this.items.filter(item => item.type !== 'separator').map(item => item.label))
      const item = this.items.find(item => item.label === state.next)
      state.next = null
      if (item?.enabled) item.click(item, null as never, {} as never)
      options.callback?.()
    }
  })
  const choose = async (label: string | null) => f.app.evaluate((_electron, label) => {
    ;(globalThis as unknown as { agentMenuTest: MenuTest }).agentMenuTest.next = label
  }, label)
  const field = row(first.chatId).getByTestId('chat-rename')

  await test.step('the Windows row and the chat row each open their own native menu', async () => {
    await choose(null)
    await expect(resource()).toHaveAttribute('title', 'Investigator')
    await resource().click({ button: 'right' })
    await expect.poll(() => f.app.evaluate(() => (globalThis as unknown as { agentMenuTest: MenuTest }).agentMenuTest.menus.length)).toBe(1)
    // The chat row has its own menu (the old Agents row's Rename lives here now).
    await choose('Rename')
    await row(first.chatId).click({ button: 'right' })
    await expect(field).toBeFocused()
    const menus = await f.app.evaluate(() => (globalThis as unknown as { agentMenuTest: MenuTest }).agentMenuTest.menus)
    expect(menus).toStrictEqual([['Show', 'Rename', 'Move into New Window', 'Close'], ['Open on canvas', 'Open as tab', 'Rename', 'Change color', 'Pin', 'Make private', 'Spawn workers…', 'Archive', 'Delete…']])
  })

  await test.step('Rename on the chat row sets the chat\'s goal; the row and the window tab show it; the agent keeps its name', async () => {
    await field.fill('Menu Investigator'); await field.press('Enter')
    await expect.poll(() => goalOf(first.actorId)).toBe('Menu Investigator')
    await expect(row(first.chatId)).toContainText('Menu Investigator')
    await expect(panelTab).toContainText('Menu Investigator')
    await expect(panelTab).not.toContainText('Agent:')
    expect(await agentName(first.actorId)).toBe('Investigator')
  })

  const workspaceId = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())

  const { secondChat, secondActor } = await test.step('renaming the window sets its selected chat\'s goal', async () => {
    await focusPanel(f, first.panelId)
    const secondPanel = await addSiblingWindowTab(f.page, first.panelId, 'New Agent Chat')
    const second = f.page.getByTestId('panel-host-' + String(secondPanel))
    await second.getByTestId('chat-composer-input').fill('Review menu tests')
    await second.getByTestId('chat-composer-input').press('Enter')
    let secondChat = ''
    await expect.poll(async () => (secondChat = await f.page.evaluate(id => window.__cateE2E!.activeCateAgentChatId(id), secondPanel) ?? '')).not.toBe('')
    const secondActor = `cate-agent:${workspaceId}:cate-direct:${secondChat}`
    await expect.poll(() => f.page.evaluate(async ({ workspaceId, secondActor }) => (await window.electronAPI.actorList(workspaceId)).some(actor => actor.id === secondActor), { workspaceId, secondActor }), { timeout: E2E_TIMEOUT_30000_MS }).toBe(true)
    // The overview can list the agent a moment after the actor list does.
    await expect.poll(() => agentName(secondActor)).toBeTruthy()
    const secondName = await agentName(secondActor)
    // Rename from the Windows row's menu, then type in the row's inline field.
    const windowRow = f.page.getByTestId('window-row-' + String(secondPanel))
    await choose('Rename')
    await windowRow.click({ button: 'right' })
    const windowField = windowRow.getByTestId('window-row-rename')
    await expect(windowField).toHaveAccessibleName('Window name')
    await expect(windowField).toBeFocused()
    await windowField.fill('Menu Reviewer'); await windowField.press('Enter')
    await expect(windowField).toHaveCount(0)
    // Renaming the window sets its selected chat's goal, and the window is titled by it.
    await expect.poll(() => goalOf(secondActor)).toBe('Menu Reviewer')
    await expect(windowTab(f.page, secondPanel)).toContainText('Menu Reviewer')
    expect(await agentName(secondActor)).toBe(secondName)
    return { secondChat, secondActor }
  })

  await test.step('Rename on a chat row lands on that chat, not on the window\'s selected chat', async () => {
    await choose('Rename')
    await row(first.chatId).click({ button: 'right' })
    await field.fill('Previous Investigator'); await field.press('Enter')
    await expect.poll(() => goalOf(first.actorId)).toBe('Previous Investigator')
    await expect(row(first.chatId)).toContainText('Previous Investigator')
    expect(await goalOf(secondActor)).not.toBe('Previous Investigator')
    expect(await goalOf(secondActor)).toBe('Menu Reviewer')
    await expect(row(secondChat)).not.toContainText('Previous Investigator')
  })
})
