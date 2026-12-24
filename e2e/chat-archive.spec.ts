// Chat menu — Archive, Stop and archive, Undo and Delete — Phase 25 (REQ-017)
// Test Plan: provenance-foundations §4.5.1
// Each test opens a fresh local workspace. Choose the real native menu item at
// Electron's popup boundary. The offline provider streams until interrupted.
import { expect, test, type Locator } from '@playwright/test'
import { chooseNativeMenu } from './fixtures/board-test'
import { closeApp, launchApp, removeTempFolders } from './fixtures/electron-app'
import { installFauxResponder, overviewOf, startPiPanel, writeRole } from './fixtures/faux-pi'
import { seededFolders, typedChat } from './fixtures/nav-voice'
import { E2E_TIMEOUT_60000_MS } from './fixtures/timeouts'

const noticeCheckpoint = 5_000
async function launch() {
  const folders = seededFolders([
    typedChat({ id: 'newest', title: 'Budget', minutesAgo: 1 }),
    typedChat({ id: 'middle', title: 'Roadmap', minutesAgo: 2 }),
    typedChat({ id: 'oldest', title: 'Notes', minutesAgo: 3 }),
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

const choose = (row: Locator, action: 'Archive' | 'Delete…') =>
  test.step(`Choose ${action} in the chat menu`, async () => {
    await chooseNativeMenu(f, action)
    await row.click({ button: 'right' })
  }, { box: true })

async function workingTeam() {
  await installFauxResponder(f, `context => {
    const prompt = JSON.stringify(context.messages.find(m => m.role === 'user'))
    if (prompt.includes('Compare markets') && !context.messages.some(m => m.role === 'toolResult')) {
      return fauxAssistantMessage([fauxToolCall('spawn_agent', { timeoutMs: 50, workers: [
        { name: 'North', role: 'market-reader', goal: 'Read north', task: 'Check northern demand' },
        { name: 'South', role: 'market-reader', goal: 'Read south', task: 'Check southern demand' },
      ] }, { id: 'market-check' })])
    }
    return fauxAssistantMessage('Reviewing the regional report. '.repeat(2000))
  }`)
  await writeRole(f, 'market-reader')
  const team = await startPiPanel(f, { x: 400, y: 80 }, 'Compare markets', async actorId => {
    await f.page.evaluate(id => window.__cateE2E!.actorCapabilityGrant(id, 'spawn'), actorId)
  })
  await expect.poll(async () => (await overviewOf(f, team.actorId))?.subAgents.map(worker => worker.status),
    { timeout: E2E_TIMEOUT_60000_MS }).toStrictEqual(['working', 'working'])
  return { row: f.page.getByTestId(`chat-row-${team.chatId}`), actorId: team.actorId }
}

test('T-E-25.2.01 Archive removes an idle chat immediately and Undo restores its place after five seconds', { annotation: [
  { type: 'requirement', description: 'REQ-017: When the user archives an idle chat, the list shall remove it without confirmation.' },
  { type: 'requirement', description: 'REQ-017: When a chat is archived, the notice shall still name it and offer Undo after five seconds.' },
  { type: 'requirement', description: 'REQ-017: When the user chooses Undo, the list shall restore the chat in its original position.' },
] }, async () => {
  const { page } = f
  const rows = page.getByTestId(/^chat-row-/)
  const order = [/Budget/, /Roadmap/, /Notes/]
  await expect(rows).toHaveText(order)
  await choose(page.getByTestId('chat-row-middle'), 'Archive')
  await expect(rows).toHaveText([/Budget/, /Notes/])
  const notice = page.getByTestId('transient-notice')
  await expect(notice).toContainText('“Roadmap” archived')
  await expect(page.getByTestId('confirm-dialog')).toHaveCount(0)

  await test.step('Use Undo five seconds into the notice', async () => {
    // eslint-disable-next-line playwright/no-wait-for-timeout -- The plan measures visibility after five real seconds.
    await page.waitForTimeout(noticeCheckpoint)
    await expect(notice).toBeVisible()
    await expect(notice).toContainText('“Roadmap” archived')
    const undo = notice.getByTestId('transient-notice-action')
    await expect(undo).toHaveText('Undo')
    await undo.click()
  })

  await expect(rows).toHaveText(order)
})

test('T-E-25.2.02 Delete explains what remains with and without workers, focuses Cancel and removes only on confirmation', { annotation: [
  { type: 'requirement', description: 'REQ-017: When the user chooses Delete, the dialog shall name the chat, count its workers and explain the retained reading list and permanent conversation loss.' },
  { type: 'requirement', description: 'REQ-017: When the Delete dialog opens, the Cancel button shall have focus.' },
  { type: 'requirement', description: 'REQ-017: When the user cancels deletion, the chat shall remain listed.' },
  { type: 'requirement', description: 'REQ-017: When the user confirms deletion, the chat shall disappear.' },
] }, async () => {
  const { page } = f
  const solo = page.getByTestId('chat-row-middle')
  const body = page.getByTestId('confirm-body')
  const cancel = page.getByTestId('confirm-cancel')
  await choose(solo, 'Delete…')

  await test.step('Cancel deletion of a chat without workers', async () => {
    await expect(cancel).toBeFocused()
    await expect(page.getByTestId('confirm-title')).toHaveText('Delete “Roadmap”?')
    await expect(body).toContainText('This deletes “Roadmap” and its conversation. You can’t bring it back.')
    await expect(body).toContainText('CoOperate keeps only a list of what it read, such as files and web pages, not what was said.')
    await cancel.click()
    await expect(body).toBeHidden()
    await expect(solo).toBeVisible()
  })

  const { row } = await test.step('Start a chat with two workers', workingTeam)

  await choose(row, 'Delete…')

  await test.step('Confirm deletion of the team', async () => {
    await expect(cancel).toBeFocused()
    await expect(page.getByTestId('confirm-title')).toHaveText('Delete “Compare markets”?')
    await expect(body).toContainText('This deletes “Compare markets”, its 2 workers and their conversations. You can’t bring them back.')
    await expect(body).toContainText('CoOperate keeps only a list of what they read, such as files and web pages, not what was said.')
    const confirm = page.getByTestId('confirm-action')
    await expect(confirm).toHaveText('Delete')
    await confirm.click()
    await expect(body).toBeHidden()
  })

  await expect(row).toHaveCount(0)
  await expect(solo).toBeVisible()
})

test('T-E-25.2.07 Archive warns about active work, Cancel keeps it running and Undo restores a stopped team without restarting it', { annotation: [
  { type: 'requirement', description: 'REQ-017: While the agent is working, the Archive action shall ask before stopping it and count running workers.' },
  { type: 'requirement', description: 'REQ-017: When the user cancels archiving, the chat shall stay listed and working.' },
  { type: 'requirement', description: 'REQ-017: When the user chooses Stop and archive, the app shall stop the team and archive its chat.' },
  { type: 'requirement', description: 'REQ-017: When the user undoes Stop and archive, the app shall restore the chat without restarting the team.' },
] }, async () => {
  const { page } = f

  const { row, actorId } = await test.step('Start a chat with two working agents under it', workingTeam)

  const cancel = page.getByTestId('confirm-cancel')
  const body = page.getByTestId('confirm-body')
  const tone = row.getByTestId('chat-tone')

  await test.step('Cancel Archive while only the agent in another chat is working', async () => {
    const solo = await startPiPanel(f, { x: 1100, y: 80 }, 'Check prices')
    const alone = page.getByTestId(`chat-row-${solo.chatId}`)
    await expect(alone.getByTestId('chat-tone')).toHaveAttribute('data-chat-tone', 'working', { timeout: E2E_TIMEOUT_60000_MS })
    await choose(alone, 'Archive')
    await expect(cancel).toBeFocused()
    await expect(body).toHaveText('The agent is still working. Archiving this chat will stop it.')
    await cancel.click()
    await expect(body).toBeHidden()
    await expect(alone.getByTestId('chat-tone')).toHaveAttribute('data-chat-tone', 'working')
  })

  await choose(row, 'Archive')

  await test.step('Cancel Archive while the team is working', async () => {
    await expect(cancel).toBeFocused()
    await expect(page.getByTestId('confirm-title')).toHaveText('Archive “Compare markets”?')
    await expect(body).toHaveText('The agent and 2 workers are still working. Archiving this chat will stop them.')
    await cancel.click()
    await expect(body).toBeHidden()
    await expect(row).toBeVisible()
    await expect(tone).toHaveAttribute('data-chat-tone', 'working')
    await expect.poll(async () => (await overviewOf(f, actorId))?.subAgents.map(agent => agent.status)).toStrictEqual(['working', 'working'])
  })

  await choose(row, 'Archive')

  await test.step('Stop and archive the team', async () => {
    const stop = page.getByTestId('confirm-action')
    await expect(stop).toHaveText('Stop and archive')
    await stop.click()
    await expect(page.getByTestId('transient-notice')).toContainText('“Compare markets” archived')
    await expect(row).toHaveCount(0)
  })

  await test.step('Undo the archive', async () => {
    await page.getByTestId('transient-notice-action').click()
    await expect(row).toBeVisible()
  })

  const stopped = expect.stringMatching(/^(idle|closed)$/)
  await expect.poll(async () => {
    const team = await overviewOf(f, actorId)
    return [team?.status, ...(team?.subAgents.map(agent => agent.status) ?? [])]
  }).toStrictEqual([stopped, stopped, stopped])
  await expect(tone).toHaveCount(0)
})
