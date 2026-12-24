// Reading archives — restored chats, floating quick chats and workers — Phase 25 (REQ-020)
// Test Plan: provenance-foundations §4.5.3
// Each test opens a scratch workspace offline and reads saved transcripts without a model.
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, writeFileSync, unlinkSync } from 'node:fs'
import path from 'node:path'
import { launchApp, closeApp, removeTempFolders } from './fixtures/electron-app'
import { seededFolders, typedChat } from './fixtures/nav-voice'
import { lines, reply, SESSIONS_DIR, user } from '../src/runtime/workspaceSearch/chatTranscripts.test-support'

let app: ElectronApplication, page: Page, workspace: string, userData: string

test.beforeEach(async () => {
  ;({ workspace, userData } = seededFolders([]))
  mkdirSync(path.join(workspace, SESSIONS_DIR), { recursive: true })
  const file = path.join(workspace, 'survey.md')
  writeFileSync(file, '# Survey')
  const team = archived('team', 'Survey team', '[Field notes](cooperate:chat/notes/a1000001)')
  const quick = archived('notes', 'Field notes', 'Kingfishers nest here')
  writeFileSync(path.join(workspace, '.cooperate/chats.json'), JSON.stringify({ version: 1, chats: [
    team, { ...quick, quick: true, quickSubject: { kind: 'file', id: file, name: 'survey.md' } },
  ] }))
  ;({ electronApp: app, mainWindow: page } = await launchApp({ start: workspace, userDataDir: userData, env: { PI_OFFLINE: '1' } }))
  await page.evaluate(() => window.__cateE2E!.setSidebarHidden('left', false))
})

test.afterEach(async () => {
  if (app) await closeApp(app)
  removeTempFolders(workspace, userData)
})

function archived(id: string, title: string, answer: string) {
  const sessionFile = path.join(workspace, SESSIONS_DIR, id + '.jsonl')
  writeFileSync(sessionFile, lines([user('What did you find?'), reply(answer, undefined, 'a1000001')]))
  return { ...typedChat({ id, title, minutesAgo: 10 }), sessionFile, archivedAt: Date.now() }
}

async function searchArchive(query: string) {
  await test.step('Include archived results and open ' + query, async () => {
    await page.evaluate(q => window.__cateE2E!.openWorkspaceSearch(q), query)
    const overlay = page.getByTestId('workspace-search-overlay')
    await overlay.getByTestId('search-ranked-mode').click()
    await overlay.getByTestId('search-options').click()
    await overlay.getByTestId('search-include-archived').check()
    await overlay.getByTestId('search-query').press('Enter')
    await overlay.getByTestId('search-headline').dblclick()
    await expect(overlay).toBeHidden()
  }, { box: true })
}

test('T-E-25.2.05 Restore brings back the message box and search and links open a quick chat beside its file or alone', { annotation: [
  { type: 'requirement', description: 'REQ-020: When the user opens an archived chat, the transcript shall show an archived bar with Restore in place of the message box.' },
  { type: 'requirement', description: 'REQ-020: When the user chooses Restore, the message box shall return.' },
  { type: 'requirement', description: 'REQ-020: When a link or search opens an archived quick chat, the read-only panel shall appear beside its open window or alone if the window is closed or the file deleted.' },
] }, async () => {
  await page.setViewportSize({ width: 2000, height: 960 })
  const file = path.join(workspace, 'survey.md')
  const bar = page.getByTestId('archived-bar')
  const panel = page.getByTestId('quick-chat-floating')
  const line = page.getByTestId('quick-chat-line')
  const agents = () => page.evaluate(() => window.__cateE2E!.panelIdsOfType('cateAgent'))

  await test.step('Read the archived transcript before restoring it', async () => {
    await page.getByTestId('archived-entry').click()
    await page.getByTestId('archived-row-team').getByTestId('archived-title').click()
    await expect(page.getByTestId('chat-internal-link')).toHaveText('Field notes')
    await expect(bar).toContainText('This chat is archived')
    await expect(page.getByTestId('chat-composer-input')).toHaveCount(0)
    const [agent] = await agents()
    await expect(page.getByTestId(`panel-host-${agent}`)).toContainText('Field notes')
    await expect(page.getByTestId(`panel-host-${agent}`)).not.toContainText('Connect an AI model to start chatting.')
    await bar.getByTestId('archived-restore-chat').click()
    await expect(page.getByTestId('chat-composer-input')).toBeVisible()
    await expect(bar).toHaveCount(0)
  })

  await test.step('Follow the link with the file closed', async () => {
    await page.getByTestId('chat-internal-link').click()
    await expect(panel.getByTestId('message-role-assistant')).toHaveAttribute('data-jump-highlight', 'true')
    await expect(panel).toContainText('Kingfishers nest here')
    await expect(panel.getByTestId('archived-bar')).toHaveText('This is an archived quick chat.')
    await expect(panel.getByTestId('archived-restore-chat')).toHaveCount(0)
    await expect(panel.getByTestId('chat-composer-input')).toHaveCount(0)
    await expect(panel).toBeInViewport()
    await expect(line).toHaveCount(0)
    expect(await agents()).toHaveLength(1)
    await panel.getByTestId('quick-chat-floating-close').click()
    await expect(panel).toBeHidden()
  })

  const owner = await page.evaluate(path => window.__cateE2E!.openFile(path, { x: 150, y: 120 }), file)

  await test.step('Open the match alongside its open file', async () => {
    await expect(page.getByTestId(`panel-host-${owner}`)).toBeVisible()
    // Leave room for the 420px panel even when revealing the file recenters the canvas.
    await page.evaluate(id => {
      const canvas = window.__cateE2E!
      canvas.resizeNode(canvas.nodeForPanel(id)!, { width: 480, height: 480 })
    }, owner)
    await searchArchive('Kingfishers')
    await expect(panel.getByTestId('quick-chat-floating-title')).toContainText('survey.md')
    await expect(panel).toContainText('Kingfishers nest here')
    const nodeId = await page.evaluate(id => window.__cateE2E!.nodeForPanel(id), owner)
    const fileBox = (await page.getByTestId(`canvas-node-${nodeId}`).boundingBox())!
    const panelBox = (await panel.boundingBox())!
    expect(panelBox.x).toBeGreaterThan(fileBox.x + fileBox.width)
    // A horizontal SVG path has zero bounding-box height even with a painted stroke.
    await expect(line).toHaveCount(1)
    expect(await line.evaluate(el => (el as unknown as SVGPathElement).getTotalLength())).toBeGreaterThan(0)
    await expect(line).toHaveAttribute('stroke-width', '2')
    expect(await agents()).toHaveLength(1)
    await panel.getByTestId('quick-chat-floating-close').click()
    await expect(panel).toBeHidden()
  })

  await test.step('Close and delete the file, then reopen the saved match on its own', async () => {
    await page.evaluate(id => window.__cateE2E!.closePanel(id), owner)
    await expect(page.getByTestId(`panel-host-${owner}`)).toHaveCount(0)
    unlinkSync(file)
    await searchArchive('Kingfishers')
    await expect(panel).toContainText('Kingfishers nest here')
    await expect(panel.getByTestId('quick-chat-floating-title')).toContainText('survey.md')
    await expect(panel.getByTestId('archived-bar')).toHaveText('This is an archived quick chat.')
    await expect(panel).toBeInViewport()
    await expect(line).toHaveCount(0)
    expect(await agents()).toHaveLength(1)
  })
})

test('T-E-25.2.09 an archived worker offers Restore instead of Continue this agent and restores the whole team', { annotation: [
  { type: 'requirement', description: 'REQ-020: While a worker is archived, the transcript shall show the archived bar without a message box or Continue this agent.' },
  { type: 'requirement', description: 'REQ-020: When the user restores an archived worker, the top-level chat and all its workers shall return together.' },
] }, async () => {
  // Arrange the family using the workspace ID assigned at launch.
  const east = archived('east', 'East', 'Cormorants sighted')
  const west = archived('west', 'West', 'Swans sighted')
  await page.evaluate(async ({ root, east, west }) => {
    const chats = await window.electronAPI.projectChatsLoad(root)
    const parentActorId = `cate-agent:${window.__cateE2E!.selectedWorkspaceId()}:cate-direct:team`
    return window.electronAPI.projectChatsSave(root, [...chats, ...[east, west].map(worker => ({
      ...worker, workerManaged: true, workerIdentity: { actorId: worker.id, displayName: worker.title, parentActorId },
    }))], true)
  }, { root: workspace, east, west })
  await page.reload()
  await page.waitForFunction(() => !!window.__cateE2E?.selectedWorkspaceId())
  await page.evaluate(() => window.__cateE2E!.setSidebarHidden('left', false))

  await test.step('Read the archived worker from its matching reply', async () => {
    await expect(page.getByTestId('archived-entry')).toBeVisible()
    await expect(page.getByTestId('chat-row-team')).toHaveCount(0)
    await searchArchive('Cormorants')
    await expect(page.getByTestId('message-role-assistant')).toContainText('Cormorants sighted')
    await expect(page.getByTestId('archived-bar')).toContainText('This chat is archived')
    await expect(page.getByTestId('chat-composer-input')).toHaveCount(0)
    await expect(page.getByTestId('read-only-composer')).toHaveCount(0)
  })

  await test.step('Restore from East and expand the returned team to find both workers', async () => {
    await page.getByTestId('archived-restore-chat').click()
    await expect(page.getByTestId('chat-row-team')).toBeVisible()
    await expect(page.getByTestId('archived-bar')).toHaveCount(0)
    await page.getByTestId('chat-row-team').press('ArrowRight')
    await expect(page.getByTestId('chat-row-east')).toBeVisible()
    await expect(page.getByTestId('chat-row-west')).toBeVisible()
  })
})
