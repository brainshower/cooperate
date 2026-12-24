// Archived chats — restore a team, delete a chat and open one in tabs only — Phase 25 (REQ-018, REQ-019)
// Test Plan: provenance-foundations §4.5.2
// Each test starts with its own local chat history and offline app.
import { expect, test } from '@playwright/test'
import { closeApp, launchApp, removeTempFolders } from './fixtures/electron-app'
import { seededFolders, typedChat } from './fixtures/nav-voice'
import { dockPanelTestId } from './fixtures/window-tabs'

async function launch() {
  const archivedAt = Date.now()
  const folders = seededFolders([
    typedChat({ id: 'top', title: 'Brief', minutesAgo: 10, pinned: true, pinOrder: 0 }),
    { ...typedChat({ id: 'team', title: 'Research', minutesAgo: 20, pinned: true, pinOrder: 1 }), archivedAt },
    typedChat({ id: 'new', title: 'Expenses', minutesAgo: 1 }),
    { ...typedChat({ id: 'middle', title: 'Roadmap', minutesAgo: 2 }), archivedAt },
    typedChat({ id: 'old', title: 'Estimates', minutesAgo: 3 }),
    { ...typedChat({ id: 'draft', title: 'First draft', minutesAgo: 4 }), archivedAt },
  ])
  const { electronApp: app, mainWindow: page } = await launchApp({
    userDataDir: folders.userData, start: folders.workspace, env: { PI_OFFLINE: '1' },
  })
  return { ...folders, app, page }
}

let f: Awaited<ReturnType<typeof launch>>

test.beforeEach(async () => {
  f = await launch()
  await f.page.evaluate(() => window.__cateE2E!.setSidebarHidden('left', false))
})

test.afterEach(async () => {
  await closeApp(f.app)
  removeTempFolders(f.workspace, f.userData)
})

test('T-E-25.2.03 Restore returns pins, workers and recents to their places and confirming the last deletion closes Archived', { annotation: [
  { type: 'requirement', description: 'REQ-019: When the user restores a pinned chat, the pin and workers shall return with it.' },
  { type: 'requirement', description: 'REQ-019: When the user restores an unpinned chat, the Recents list shall place it by last message time.' },
  { type: 'requirement', description: 'REQ-018: When the user chooses Delete, the app shall ask for confirmation before removing the chat.' },
  { type: 'requirement', description: 'REQ-019: When the user confirms Delete, the chat shall be removed from storage.' },
  { type: 'requirement', description: 'REQ-018: When the last row leaves Archived, the list shall close and its sidebar entry disappear.' },
] }, async () => {
  const { page, workspace } = f
  const entry = page.getByTestId('archived-entry')
  const list = page.getByTestId('archived-list')
  const rows = page.getByTestId(/^chat-row-/)
  // The worker's parent actor includes the workspace ID assigned at launch.
  await page.evaluate(async root => {
    const chats = await window.electronAPI.projectChatsLoad(root)
    const ws = window.__cateE2E!.selectedWorkspaceId()
    const team = chats.find(chat => chat.id === 'team')!
    await window.electronAPI.projectChatsSave(root, [...chats, {
      id: 'north', title: 'Northern survey', workerManaged: true, archivedAt: team.archivedAt,
      createdAt: team.createdAt, updatedAt: team.updatedAt, lastMessageAt: team.lastMessageAt,
      workerIdentity: { actorId: 'north', displayName: 'North', parentActorId: `cate-agent:${ws}:cate-direct:team` },
    }], true)
  }, workspace)

  await test.step('Restore the pinned research chat below the first pin', async () => {
    await expect(rows).toHaveText([/Brief/, /Expenses/, /Estimates/])
    await entry.click()
    const team = list.getByTestId('archived-row-team')
    await team.getByTestId('archived-restore').click()
    await expect(team).toHaveCount(0)
    await expect(rows).toHaveText([/Brief/, /Research/, /Expenses/, /Estimates/])
  })

  await test.step('Restore a recent chat between its two neighbors', async () => {
    await list.getByTestId('archived-row-middle').getByTestId('archived-restore').click()
    await expect(rows).toHaveText([/Brief/, /Research/, /Expenses/, /Roadmap/, /Estimates/])
    await expect(list.getByTestId('archived-title')).toHaveText('First draft')
  })

  await test.step('Cancel once, then confirm deletion of the last archived chat', async () => {
    const draft = list.getByTestId('archived-row-draft')
    await draft.getByTestId('archived-delete').click()
    await expect(page.getByTestId('confirm-title')).toHaveText('Delete “First draft”?')
    await page.getByTestId('confirm-cancel').click()
    await expect(draft).toBeVisible()
    await draft.getByTestId('archived-delete').click()
    await page.getByTestId('confirm-action').click()
    await expect(list).toBeHidden()
    await expect(entry).toBeHidden()
    await expect.poll(() => page.evaluate(async root =>
      (await window.electronAPI.projectChatsLoad(root)).map(chat => chat.id).sort(), workspace))
      .toStrictEqual(['middle', 'new', 'north', 'old', 'team', 'top'])
  })

  await test.step('Expand the restored team to find its worker', async () => {
    await page.getByTestId('chat-row-team').press('ArrowRight')
    await expect(page.getByTestId('chat-row-north')).toBeVisible()
  })
})

test('T-E-25.2.04 Archived opens the selected chat in a tab without a canvas', { annotation: [
  { type: 'requirement', description: 'REQ-018: When only tabs are open, the user shall be able to open the selected archived chat in a tab.' },
] }, async () => {
  const { app, page } = f
  const canvases = () => page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))

  await test.step('Keep an editor tab and close the canvas', async () => {
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('dialog:confirmCloseCanvas')
      ipcMain.handle('dialog:confirmCloseCanvas', () => 'close')
    })
    await page.evaluate(() => {
      window.__cateE2E!.createDockEditor('center')
      for (const id of window.__cateE2E!.panelIdsOfType('canvas')) window.__cateE2E!.closePanel(id)
    })
    await expect.poll(canvases).toHaveLength(0)
  })

  await test.step('Open Roadmap from the archive', async () => {
    await page.getByTestId('archived-entry').press('Enter')
    const list = page.getByTestId('archived-list')
    const title = list.getByTestId('archived-row-middle').getByTestId('archived-title')
    await expect(title).toHaveText('Roadmap')
    await title.click()
    await expect(list).toBeHidden()
    await expect(page.getByTestId('agent-header')).toBeVisible()
    const [panel] = await page.evaluate(() => window.__cateE2E!.panelIdsOfType('cateAgent'))
    await expect(page.getByTestId(dockPanelTestId(panel))).toBeVisible()
    await expect.poll(() => page.evaluate(id => window.__cateE2E!.activeCateAgentChatId(id), panel)).toBe('middle')
    await expect.poll(canvases).toHaveLength(0)
  })
})
