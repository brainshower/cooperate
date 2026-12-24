// Chat provenance — retained page reads in quick chats — Phase 25 (REQ-001, REQ-002, REQ-004, REQ-007, REQ-008, REQ-012, REQ-015, REQ-020)
// Test Plan: provenance-foundations §4.4.7
// The scripted provider reads only the loopback fixture. Check the read and archive events in a scratch journal for references and omitted page details.
import { E2E_TIMEOUT_45000_MS, E2E_TIMEOUT_90000_MS } from './fixtures/timeouts'
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { launchApp, closeApp } from './fixtures/electron-app'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { installFauxResponder } from './fixtures/faux-pi'
import type { Chat } from '../src/shared/types'

const server = createServer((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html' })
  res.end(
    '<html><head><title>Berylmoon report</title></head><body><article><p>' +
      'Violet orbit lasts a month. '.repeat(30) +
      '</p></article></body></html>',
  )
})
let url: string
let app: ElectronApplication, page: Page, base: string, workspace: string, userData: string
async function launch() {
  ;({ electronApp: app, mainWindow: page } = await launchApp({ userDataDir: userData, start: workspace }))
}

test.beforeEach(async () => {
  base = await realpath(await mkdtemp(path.join(tmpdir(), 'orbit-quick-')))
  workspace = path.join(base, 'notes')
  userData = path.join(base, 'profile')
  await mkdir(workspace)
  await mkdir(path.join(workspace, '.cooperate'))
  await writeFile(
    path.join(workspace, '.cooperate/chats.json'),
    JSON.stringify({ version: 1, chats: [{ id: 'visible', title: 'Visible chat', createdAt: 1, updatedAt: 1 }] }),
  )
  const note = path.join(workspace, 'orbit.md')
  await writeFile(note, '# Violet orbit')
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/orbit'
  await launch()
  const journal = path.join(userData, 'journal')
  await mkdir(journal)
  await page.evaluate(async (folder) => {
    const settings = await window.electronAPI.settingsGet('optimizationCapture')
    await window.electronAPI.settingsSet('optimizationCapture', { ...settings, enabled: true, folder })
  }, journal)
  await expect.poll(() => page.evaluate(async () => (await window.electronAPI.captureGet())?.status)).toBe('recording')
  await installFauxResponder(
    { workspace, userData, app, page },
    `context => {
    const results = context.messages.filter(message => message.role === 'toolResult')
    if (!results.length) return fauxAssistantMessage([fauxToolCall('browser_open',{url:${JSON.stringify(url)}},{id:'open-orbit'})])
    if (results.length === 1) return fauxAssistantMessage([fauxToolCall('browser_read',{},{id:'read-orbit'})])
    return fauxAssistantMessage(results[1].isError ? 'Read failed' : 'Orbit complete')
  }`,
  )
  await page.evaluate((file) => window.__cateE2E!.openFile(file, { x: 150, y: 120 }), note)
})

test.afterEach(async () => {
  server.close()
  if (app) await closeApp(app)
  await rm(base, { recursive: true, force: true })
})

test('T-E-25.1.06 a closed quick chat’s search hit and stored link open the same page read', { annotation: [
  { type: 'requirement', description: 'REQ-004: When archived chats are included, the search results shall include the retained page read.' },
  { type: 'requirement', description: 'REQ-020: When a page read is opened from search or a stored link, the quick chat panel shall outline the same tool step.' },
  { type: 'requirement', description: 'REQ-012: The provenance store shall keep the source URL, title and message link for the read.' },
  { type: 'requirement', description: 'REQ-015: The journal shall reference the retained read without its URL or page title.' },
] }, async () => {
  test.setTimeout(E2E_TIMEOUT_90000_MS)
  const pane = page.getByTestId('quick-chat-floating')

  await test.step('Read a local page and close the quick chat', async () => {
    await page.getByTestId('quick-chat-open').click()
    await pane.getByTestId('chat-composer-input').fill('Read the test page')
    await pane.getByTestId('chat-composer-input').press('Enter')
    await expect(pane.getByTestId('message-role-assistant')).toContainText('Orbit complete', { timeout: E2E_TIMEOUT_45000_MS })
    await pane.getByTestId('quick-chat-floating-close').click()
    await expect(pane).toHaveCount(0)
  })

  const outlined = pane.getByTestId('quick-chat-activity')

  await test.step('Find the archived page read', async () => {
    await page.evaluate(() => window.__cateE2E!.openWorkspaceSearch('Berylmoon'))
    const overlay = page.getByTestId('workspace-search-overlay')
    await overlay.getByTestId('search-ranked-mode').click()
    await overlay.getByTestId('search-options').click()
    await overlay.getByTestId('search-include-archived').check()
    await overlay.getByTestId('search-query').press('Enter')
    const hit = overlay.getByTestId('search-document').filter({ hasText: 'Page read' })
    await expect(hit).toContainText('Archived')
    // The result headline opens the document on double-click, independent of its snippets.
    await hit.getByTestId('search-headline').dblclick()
    await expect(outlined).toBeVisible()
    await expect(outlined).toHaveAttribute('data-tool-call-id', 'read-orbit')
    await expect(outlined).toHaveAttribute('data-jump-highlight', 'true')
  })

  const entry = await outlined.getAttribute('data-entry-id')
  // eslint-disable-next-line playwright/prefer-web-first-assertions -- Validate the exact ID captured for the journal and stored link checks.
  expect(entry).toBeTruthy()

  await test.step('Verify the journal references without recording a full address', async () => {
    const runs = path.join(userData, 'journal', 'runs')
    await expect
      .poll(async () => {
        const files = (await readdir(runs, { recursive: true })).filter((name) => name.endsWith('.jsonl'))
        const lines = (await Promise.all(files.map((file) => readFile(path.join(runs, file), 'utf8')))).join('\n')
        return {
          read: lines
            .split('\n')
            .some(
              (line) =>
                line.includes('"kind":"provenance.record"') &&
                line.includes('"entry":"' + entry + '"') &&
                line.includes('"toolCall":"read-orbit"'),
            ),
          archive: lines.includes('"kind":"chat.archive"'),
          leaked: lines.includes(url) || lines.includes('Berylmoon report'),
        }
      })
      .toStrictEqual({ read: true, archive: true, leaked: false })
  })

  await test.step('Open the stored link from a reply', async () => {
    const { chats } = JSON.parse(await readFile(path.join(workspace, '.cooperate/chats.json'), 'utf8')) as {
      chats: Chat[]
    }
    const chat = chats.find((c) => c.quick)!
    const file = await readFile(path.join(workspace, '.cooperate/provenance.jsonl'), 'utf8')
    const record = JSON.parse(file.trim())
    expect(record).toMatchObject({
      source: { url, title: 'Berylmoon report' },
      activity: { entryId: entry, toolCallId: 'read-orbit' },
      chat: { id: chat.id, link: 'cooperate:chat/' + chat.id + '/' + entry },
    })
    await pane.getByTestId('quick-chat-floating-close').click()
    await expect(pane).toHaveCount(0)
    await page.evaluate(
      (link) =>
        window.__cateE2E!.seedCateAgentChat({ x: 180, y: 160 }, [
          { type: 'user', id: 'u', text: 'Recall' },
          { type: 'assistant', id: 'a', text: '[Source](' + link + ')', streaming: false },
        ]),
      record.chat.link,
    )
    await expect(outlined).toHaveCount(0)
    await page.getByTestId('chat-internal-link').click()
    await expect(outlined).toBeVisible()
    await expect(outlined).toHaveAttribute('data-entry-id', entry!)
    await expect(outlined).toHaveAttribute('data-tool-call-id', 'read-orbit')
    await expect(outlined).toHaveAttribute('data-jump-highlight', 'true')
  })
})
