// User-message spacing in the Agent reading transcript — Phase 26a (REQ-001).
// Test Plan: agent-ui-redesign §4.1.1
// Seed a saved transcript and read record in an isolated workspace.
import { test, expect, type Locator } from '@playwright/test'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PROJECT_DIR } from '../src/shared/brandFolders'
import type { ReadRecord } from '../src/shared/provenance'
import type { CodingMessage } from '../src/agent/renderer/codingStore'
import { closeApp, launchApp, type LaunchResult } from './fixtures/electron-app'
import { makeTestTemp } from '../src/test/testTempFolder'

let app: LaunchResult | undefined
let workspace: string | undefined

test.afterEach(async () => {
  if (app) await closeApp(app.electronApp)
  if (workspace) await rm(workspace, { recursive: true, force: true })
})

const messages: CodingMessage[] = [
  { type: 'user', id: 'first', text: 'Create the launch board.' },
  { type: 'user', id: 'second', text: 'Call it Launch.' },
  {
    type: 'tool', id: 'board', toolCallId: 'board', name: 'board_create', status: 'success', args: {},
    result: JSON.stringify({ board: { id: 'brd_123456', name: 'Launch' } }),
  },
  { type: 'assistant', id: 'board-ready', text: 'The board is ready.', streaming: false },
  { type: 'user', id: 'after-card', text: 'Read the launch notes.' },
  { type: 'tool', id: 'read', entryId: 'read-entry', toolCallId: 'read', name: 'read', status: 'success', args: { path: 'Notes.md' }, result: 'June' },
  { type: 'assistant', id: 'notes', text: 'The notes say June.', streaming: false },
  { type: 'user', id: 'after-sources', text: 'Which day?' },
  { type: 'assistant', id: 'day', text: 'Tuesday.', streaming: false },
  { type: 'user', id: 'after-prose', text: 'Thanks.' },
]

async function gap(after: Locator, before: Locator): Promise<number> {
  const [previous, next] = await Promise.all([after.boundingBox(), before.boundingBox()])
  return previous && next ? next.y - (previous.y + previous.height) : 0
}

test('T-E-26.1.29 the next user message has room below a card and below Sources', {
  annotation: [{
    type: 'requirement',
    description: 'REQ-001: When a user message appears in the Agent reading transcript, the transcript shall reserve 3em of space above its row.',
  }],
}, async () => {
  workspace = await realpath(makeTestTemp('reading-spacing-'))
  app = await launchApp({ start: workspace })
  const page = app.mainWindow
  const { chatId, panelId } = await page.evaluate(() => {
    const api = window.__cateE2E!
    return api.seedCateAgentChat({ x: 300, y: 80 }, [])
  })
  const record: ReadRecord = {
    v: 1, type: 'used', id: 'notes-read', at: '2026-01-01T12:00:00Z', agent: 'fixture',
    source: { kind: 'file', path: 'Notes.md' },
    activity: { tool: 'read', toolCallId: 'read', entryId: 'read-entry', turn: 'after-card', model: 'fixture' },
    chat: { id: chatId, transcript: '', link: '', private: false },
  }
  await mkdir(join(workspace, PROJECT_DIR), { recursive: true })
  await writeFile(join(workspace, PROJECT_DIR, 'provenance.jsonl'), JSON.stringify(record) + '\n')
  await page.evaluate(({ chatId, panelId, messages }) => {
    const api = window.__cateE2E!
    api.setCateAgentChatMessages(chatId, messages)
    api.movePanelToZone(panelId, 'center')
  }, { chatId, panelId, messages })

  const chat = page.getByTestId(`panel-host-${panelId}`)
  const followsCard = chat.getByTestId('user-message-text').filter({ hasText: 'Read the launch notes.' })
  const followsSources = chat.getByTestId('user-message-text').filter({ hasText: 'Which day?' })
  const cardFooter = chat.getByTestId('answer-links').filter({ hasText: 'Launch' })
  const sources = chat.getByTestId('answer-sources')
  const sourceToggle = sources.getByTestId('answer-sources-toggle')

  await test.step('measure the whitespace after the last card', async () => {
    await expect(cardFooter).toBeVisible()
    await expect.poll(() => gap(cardFooter, followsCard)).toBeCloseTo(48, 0)
  })

  await test.step('measure the same gap with Sources closed and open', async () => {
    await expect(sourceToggle).toHaveAttribute('aria-expanded', 'false')
    await expect.poll(() => gap(sources, followsSources)).toBeCloseTo(48, 0)
    await sourceToggle.click()
    await expect(sourceToggle).toHaveAttribute('aria-expanded', 'true')
    await expect.poll(() => gap(sources, followsSources)).toBeCloseTo(48, 0)
  })

  await test.step('check every user row at the default and enlarged text sizes', async () => {
    const rows = chat.getByTestId('message-role-user')
    await expect(rows).toHaveCount(5)
    const margins = () => rows.evaluateAll(elements => elements.map(element => {
      const style = getComputedStyle(element)
      return parseFloat(style.marginTop) / parseFloat(style.fontSize)
    }))
    await expect.poll(margins).toStrictEqual([3, 3, 3, 3, 3])
    await page.evaluate(() => window.electronAPI.settingsSet('tabTextScale', 1.5))
    await expect.poll(() => gap(cardFooter, followsCard)).toBeCloseTo(72, 0)
    await expect.poll(margins).toStrictEqual([3, 3, 3, 3, 3])
  })
})
