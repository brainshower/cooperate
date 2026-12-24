// Panel Consistency — the window title strip carries panel controls, and the Kanban settings sheet closes the card pane — Phase 15 (REQ-001, REQ-019)
// Test Plan: panel-consistency §4.1.1, §4.4.1
// The board (fixtures/board-test.ts) and the map (fixtures/map-test.ts) are seeded through the
// real `cooperate` CLI; the Editor, Terminal, Document, Browser and agent windows use the context
// fixture (fixtures/context-app.ts), one window per test. The Kanban test also opens the
// settings sheet over an open card (REQ-019 c1, c6).
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test, expect } from '@playwright/test'
import { test as boardTest } from './fixtures/board-test'
import { test as mapTest } from './fixtures/map-test'
import { launchContextFixture, nodeIdOf, openFile, seedTerminalPanel, type ContextFixture } from './fixtures/context-app'
import { bringNodeIntoView } from './fixtures/electron-app'

let fixture: ContextFixture | undefined

test.afterEach(async () => { await fixture?.close(); fixture = undefined })

boardTest('T-E-001 the Kanban title strip carries its settings, and opening its settings sheet closes the card pane',
  { annotation: { type: 'covers', description: 'T-I-038' } },
  async ({ boardFixture: f }) => {
  await f.create(); await f.add('Plan', 'Read sources'); const { nodeId } = await f.showPanel()
  const strip = f.page.locator(`[data-node-id="${nodeId}"] .dock-tab-bar`)
  const panel = f.boardPanel()
  await expect(panel.locator('[data-panel-header]')).toHaveCount(0)
  await expect(strip.locator('[data-window-title]')).toBeVisible()
  await panel.locator('[data-card-id]').first().click()
  await expect(panel.getByRole('complementary', { name: 'Card details' })).toBeVisible()
  await strip.getByRole('button', { name: 'Board settings', exact: true }).click()
  await expect(panel.getByRole('complementary', { name: 'Card details' })).toHaveCount(0)
  await expect(panel.locator('[data-settings-sheet]')).toBeVisible()
  await expect(panel.locator('[data-settings-sheet]')).toHaveCSS('width', '330px')
})

mapTest('T-E-001 the Map title strip carries Levels and Settings in order', async ({ mapFixture: f }) => {
  await f.create()
  await f.showPanel()
  const panel = f.mapPanel()
  const nodeId = await panel.evaluate(element => element.closest('[data-node-id]')?.getAttribute('data-node-id'))
  const strip = f.page.locator(`[data-node-id="${nodeId}"] .dock-tab-bar`)
  await expect(panel.locator('[data-panel-header]')).toHaveCount(0)
  const controls = strip.locator('[data-title-controls] > [data-title-choices] button, [data-title-controls] > span > button')
  await expect.poll(() => controls.evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')))).toEqual(['1', '2', '3', 'Map settings'])
})

const point = { x: 300, y: 180 }

/** Each window opened the way a person (or, for the agent window, the New Agent action) opens it; returns its panel id. */
const windows: { kind: string; open: (f: ContextFixture) => Promise<string> }[] = [
  { kind: 'Editor', open: async f => (await openFile(f.page, f.file('docs/header.md', '# Header\nbody\n'), point)).panelId },
  { kind: 'Terminal', open: async f => (await seedTerminalPanel(f.page, point)).panelId },
  { kind: 'Document', open: async f => (await openFile(f.page, f.file('docs/header.pdf', readFileSync(path.resolve(__dirname, '../src/runtime/extract/fixtures/workspace-two-pages.pdf'))), point)).panelId },
  { kind: 'Browser', open: async f => f.page.evaluate(({ at, url }) => window.__cateE2E!.createBrowser(at, url), { at: point, url: `file://${f.file('header.html', '<html><title>Header</title><body><h1>Page</h1></body></html>')}` }) },
  { kind: 'agent', open: async f => f.page.evaluate(at => window.__cateE2E!.createCateAgentPanel(at), point) },
]

for (const { kind, open } of windows) {
  test(`T-E-001 the ${kind} window uses the shared title strip`, async () => {
    const f = fixture = await launchContextFixture()
    const panelId = await open(f)
    const nodeId = await nodeIdOf(f.page, panelId)
    await bringNodeIntoView(f.page, nodeId, { x: 320, y: 180 })
    const panel = f.page.locator(`[data-panel-host="${panelId}"]`)
    const strip = f.page.locator(`[data-node-id="${nodeId}"] .dock-tab-bar`)
    await expect(strip.locator(`[data-window-title="${panelId}"]`)).toBeVisible()
    await expect(panel.locator('[data-panel-header]')).toHaveCount(0)
  })
}
