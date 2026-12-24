// PPTX presentations — reloading a document panel, by its button and by the agent — Phase: none, a smaller feature (REQ-015, REQ-016)
// Test Plan: pptx-presentations §4.4.1, §4.4.2
// Two PDFs of different lengths are made from colors.pptx with `cooperate pptx pdf` (3 pages, and 4
// with the hidden slide), so a file can be swapped on disk for one with more pages. The agent's
// reload is sent the way the agent's extension sends any method: an authorised POST to the
// app's API from a terminal, whose environment carries its address and token. One app per test.
import { test, expect } from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'
import { panelTitle } from './fixtures/window-tabs'
import { runInCateTerminal } from './fixtures/workspace-cli-terminal'
import { cleanupPptxApps, launchPptxApp, pptxJson } from './fixtures/pptx-app'

test.afterEach(async () => {
  await cleanupPptxApps()
})

async function twoPdfs(app: Awaited<ReturnType<typeof launchPptxApp>>): Promise<{ three: string; four: string }> {
  await pptxJson(app, 'pdf', 'decks/colors.pptx', '--out', 'decks/three.pdf', '--no-open')
  await pptxJson(app, 'pdf', 'decks/colors.pptx', '--out', 'decks/four.pdf', '--hidden', '--no-open')
  return { three: path.join(app.workspace, 'decks', 'three.pdf'), four: path.join(app.workspace, 'decks', 'four.pdf') }
}

async function openAt(app: Awaited<ReturnType<typeof launchPptxApp>>, file: string): Promise<string> {
  const panelId = await app.page.evaluate(target => window.__cateE2E!.openFile(target, { x: 200, y: 160 }), file)
  await expect(label(app, panelId)).toContainText('1 / ')
  return panelId
}

const label = (app: Awaited<ReturnType<typeof launchPptxApp>>, panelId: string) => app.page.locator(`[data-panel-host="${panelId}"] [data-pdf-controls]`).getByLabel('PDF pages')

test('T-E-009 the Reload button shows the file as it is now on disk, on the same page', async () => {
  const app = await launchPptxApp(['colors.pptx', 'logo.png'])
  const { three, four } = await twoPdfs(app)
  const panelId = await openAt(app, three)
  await app.page.locator(`[data-panel-host="${panelId}"] [data-pdf-viewer]`).focus()
  await app.page.keyboard.press('ArrowRight')
  await expect(label(app, panelId)).toContainText('2 / 3')

  await fs.copyFile(four, three)
  const reload = app.page.locator(`[data-panel-host="${panelId}"] [data-document-reload]`)
  await expect(reload).toHaveAttribute('aria-label', 'Reload')
  await app.page.locator(`[data-panel-host="${panelId}"] [data-pdf-controls-trigger]`).hover()
  await reload.click()
  await expect(label(app, panelId)).toContainText('2 / 4')

  await test.step('an image panel has the button too', async () => {
    const image = await app.page.evaluate(target => window.__cateE2E!.openFile(target, { x: 900, y: 600 }), path.join(app.workspace, 'decks', 'logo.png'))
    await expect(panelTitle(app.page.locator(`[data-panel-host="${image}"]`)).getByRole('button', { name: 'Reload', exact: true })).toBeVisible()
  })
})

test('T-E-010 the agent\'s reload re-reads an open PDF and lands on the page it asks for', async () => {
  const app = await launchPptxApp(['colors.pptx'])
  const { three, four } = await twoPdfs(app)
  const panelId = await openAt(app, three)
  await fs.copyFile(four, three)

  // The window reports its panels to main shortly after they open; the reload finds panels there.
  await expect.poll(async () => (await runInCateTerminal(app.page, app.terminal, 'cooperate panel list --json')).output.replace(/\n/g, '')).toContain(panelId)
  const body = JSON.stringify({ method: 'cate.document.reload', args: { path: three, page: 4 } })
  const sent = await runInCateTerminal(app.page, app.terminal, `curl -s -X POST "$COOPERATE_API" -H "Authorization: Bearer $COOPERATE_TOKEN" -H 'Content-Type: application/json' -d '${body}'`)
  expect(sent.code, sent.output).toBe(0)
  expect(sent.output.replace(/\n/g, '')).toContain('"reloaded":1')
  await expect(label(app, panelId)).toContainText('4 / 4')
})
