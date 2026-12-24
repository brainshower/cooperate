// Workspace Search — the real CLI (search/read/outline/status), the search overlay,
// pinning to a canvas, opening results and the right-click result menu — Phase 6
// (REQ-013, REQ-014, REQ-019, REQ-020, REQ-021, REQ-023, REQ-024)
// Test Plan: workspace-search §4.1, §4.2
import { test, expect } from '@playwright/test'
import type { ElectronApplication, Locator, Page } from 'playwright'
import { mkdtempSync, realpathSync, rmSync, writeFileSync, copyFileSync, mkdirSync, symlinkSync } from 'node:fs'
import path from 'node:path'
import { bringNodeIntoView, launchApp, closeApp, seedTerminal } from './fixtures/electron-app'
import { settleCamera } from './fixtures/camera'
import { readyTerminal, runCate, runInCateTerminal, cate } from './fixtures/workspace-cli-terminal'
import { hyphenatedPdf } from '../src/runtime/extract/fixtures/hyphenatedPdf'
import { columnShapesPdf } from '../src/runtime/extract/fixtures/columnShapesPdf'
import { rectsOverlap } from '../src/shared/canvasGeometry'
import { makeTestTemp } from '../src/test/testTempFolder'
let app: ElectronApplication
let page: Page
let workspace: string
let terminal: string
let workspaceContainer: string

test.beforeEach(async () => {
  workspaceContainer = realpathSync(makeTestTemp('workspace-search-e2e-'))
  workspace = workspaceContainer
  if (test.info().title.includes('symlinked root')) {
    const actual = path.join(workspaceContainer, 'actual')
    mkdirSync(actual)
    workspace = path.join(workspaceContainer, 'alias')
    symlinkSync(actual, workspace, 'dir')
    expect(realpathSync(workspace)).not.toBe(workspace)
  }
  writeFileSync(path.join(workspace, 'notes.txt'), 'negotiation exactneedle\n')
  if (test.info().title.includes('T-E-022')) {
    writeFileSync(path.join(workspace, 'deck.pptx'), 'external boundary fixture')
    writeFileSync(path.join(workspace, 'workbook.xlsx'), 'external boundary fixture')
  }
  if (test.info().title.includes('T-E-023')) {
    mkdirSync(path.join(workspace, 'docs/deep'), { recursive: true })
    writeFileSync(path.join(workspace, 'docs/deep/nested.txt'), 'nestedneedle\n')
  }
  writeFileSync(path.join(workspace, 'legacy.doc'), 'unsupported legacy document')
  writeFileSync(path.join(workspace, '.gitignore'), 'ignored.txt\n')
  writeFileSync(path.join(workspace, 'ignored.txt'), 'ignoredfilenamefixture')
  mkdirSync(path.join(workspace, '.private'))
  writeFileSync(path.join(workspace, '.private/secret.txt'), 'secretneedle')
  copyFileSync(path.resolve(__dirname, '../src/runtime/extract/fixtures/workspace-two-pages.pdf'), path.join(workspace, 'report.pdf'))
  if (test.info().title.includes('many results')) {
    for (let index = 0; index < 28; index += 1) {
      writeFileSync(path.join(workspace, `result-${String(index).padStart(2, '0')}.txt`), `commonneedle result ${index}\n`)
    }
    for (let index = 0; index < 12; index += 1) {
      writeFileSync(path.join(workspace, `unreadable-${String(index).padStart(2, '0')}.doc`), 'unsupported legacy document')
    }
  }
  ;({ electronApp: app, mainWindow: page } = await launchApp({ env: { CATE_E2E_AGENT_SHELL: '1', CATE_E2E_SHELL_OBSERVE: '1', ZDOTDIR: '/tmp/emptyzdot' } }))
  const opened = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), workspace)
  await page.getByRole('button', { name: 'Trust and open' }).click()
  expect(await opened).toBe(true)
  terminal = await readyTerminal(page, seedTerminal, { x: 100, y: 100 })
})

test.afterEach(async () => { await closeApp(app); rmSync(workspaceContainer, { recursive: true, force: true }) })

test('T-E-001 real CLI search, whole/section read and PDF page routing',
  { annotation: { type: 'covers', description: 'T-E-002, T-E-003' } },
  async () => {
  const result = JSON.parse(await runCate(page, terminal, 'workspace', 'search', 'negotiation', '--json'))
  expect(result.stats).toMatchObject({ indexed: 2, total: 3, failed: 1 })
  const hit = result.hits.find((hit: { path: string }) => hit.path.endsWith('report.pdf'))
  expect(hit).toMatchObject({ section: 'p2', sectionLabel: 'p. 2', score: expect.any(Number) })
  const read = JSON.parse(await runCate(page, terminal, 'workspace', 'read', hit.path, '--section', hit.section, '--json'))
  expect(read.text).toContain('second page negotiation')
  expect(read.text).not.toContain('first page')
  const whole = JSON.parse(await runCate(page, terminal, 'workspace', 'read', hit.path, '--json'))
  expect(whole.text).toContain('first page')
  expect(whole.text).toContain('second page')
  for (const [target, expectedPage] of [[`${hit.path}:2`, 2], [`${hit.path}:999`, 1], [`${hit.path}:-1`, 1], [hit.path, 1]] as const) {
    const opened = JSON.parse(await runCate(page, terminal, 'editor', 'open', target, '--json'))
    const nodeId = await page.evaluate(panelId => window.__cateE2E!.nodes().find(node => node.panelId === panelId)!.id, opened.panelId)
    await expect(page.locator(`[data-node-id="${nodeId}"]`).getByText(`${expectedPage} / 2`, { exact: true })).toBeVisible()
  }
})

// Asserted through the real CLI search, never through read. Generated fixture only.
test('T-E-004 real CLI finds a word hyphenated across a PDF line break; compounds, column ends and page ends stay unjoined', async () => {
  writeFileSync(path.join(workspace, 'hyphenated.pdf'), hyphenatedPdf())
  const sections = async (...args: string[]) => JSON.parse(await runCate(page, terminal, 'workspace', 'search', ...args, '--include', 'hyphenated.pdf', '--json'))
    .hits.map((hit: { section: string }) => hit.section)
  expect(await sections('collection')).toEqual(['p1'])
  expect(await sections('serious cross-site', '--literal')).toEqual(['p1'])
  expect(await sections('site')).toEqual(['p1'])
  expect(await sections('crosssite')).toEqual([])
  expect(await sections('quartermaster')).toEqual([])
  expect(await sections('quarter')).toEqual(['p1'])
  expect(await sections('zebrafish')).toEqual([])
  expect(await sections('zebra')).toEqual(['p2'])
})

// Asserted through the real CLI search. Generated fixture only.
test('T-E-005 real CLI finds words from columns beside a figure, inside a hyphenated compound and in tightly set runs', async () => {
  writeFileSync(path.join(workspace, 'shapes.pdf'), columnShapesPdf())
  const sections = async (query: string) => JSON.parse(await runCate(page, terminal, 'workspace', 'search', query, '--literal', '--include', 'shapes.pdf', '--json'))
    .hits.map((hit: { section: string }) => hit.section)
  expect(await sections('lantern')).toEqual(['p1'])
  expect(await sections('harbour')).toEqual(['p1'])
  expect(await sections('harern')).toEqual([])
  expect(await sections('semaphore')).toEqual(['p2'])
  expect(await sections('estuaries')).toEqual(['p3'])
  expect(await sections('guided')).toEqual(['p4'])
  expect(await sections('the state-of-the-art')).toEqual(['p4'])
  expect(await sections('beacon repairs')).toEqual(['p4'])
  // A word cited by a raised marker is found whole, ranked and literal.
  const cited = async (...flags: string[]) => JSON.parse(await runCate(page, terminal, 'workspace', 'search', 'Verdigris', ...flags, '--include', 'shapes.pdf', '--json'))
    .hits.map((hit: { section: string }) => hit.section)
  expect(await cited()).toEqual(['p4'])
  expect(await cited('--literal', '--whole-word')).toEqual(['p4'])
  expect(await sections('Verdigris20')).toEqual([])
})

test('T-E-006 CLI text/filename filters, external changes, failure status and hidden directory exclusions', async () => {
  const literal = JSON.parse(await runCate(page, terminal, 'workspace', 'search', 'exactneedle', '--literal', '--json'))
  expect(literal.hits).toHaveLength(2)
  const filtered = JSON.parse(await runCate(page, terminal, 'workspace', 'search', 'exactneedle', '--regex', '--include', '*.pdf', '--json'))
  expect(filtered.hits).toHaveLength(1)
  expect(JSON.parse(await runCate(page, terminal, 'workspace', 'search', 'report', '--files', '--json')).hits).toHaveLength(1)
  expect(JSON.parse(await runCate(page, terminal, 'workspace', 'search', 'ignored', '--files', '--include', 'ignored.txt', '--json')).hits).toEqual([])
  const ignored = JSON.parse(await runCate(page, terminal, 'workspace', 'search', 'ignored', '--files', '--include', 'ignored.txt', '--no-ignore', '--json'))
  expect(ignored.hits.map((hit: { path: string }) => hit.path)).toEqual([path.join(workspace, 'ignored.txt')])
  writeFileSync(path.join(workspace, 'notes.txt'), 'changedneedle')
  const changed = JSON.parse(await runCate(page, terminal, 'workspace', 'search', 'changedneedle', '--json'))
  expect(changed.hits[0].path).toContain('notes.txt')
  const status = JSON.parse(await runCate(page, terminal, 'workspace', 'status', '--json'))
  expect(status.failures).toEqual([{ path: path.join(workspace, 'legacy.doc'), reason: 'unsupported-format' }])
  expect(JSON.parse(await runCate(page, terminal, 'workspace', 'search', 'secretneedle', '--no-ignore', '--json')).hits).toEqual([])
})

test('T-E-007 workspace permission is Read only and gates real CLI', async () => {
  await page.evaluate(() => window.electronAPI.settingsSet('cliWorkspaceReadEnabled', false))
  const rejected = await runInCateTerminal(page, terminal, cate('workspace', 'search', 'negotiation', '--json'))
  expect(rejected.code).not.toBe(0)
  expect(rejected.output).toContain('workspace-read-disabled')
  await page.evaluate(() => { window.__cateE2E!.openSettings({ screen: 'global', section: 'terminal-agents' }) })
  const row = page.getByRole('row').filter({ hasText: 'Workspace' })
  // The matrix has a single workspace setting and no acting tier.
  await expect(page.locator('[data-cli-permission="cliWorkspaceReadEnabled"]')).toHaveCount(1)
  await expect(row.locator('[data-cli-permission]')).toHaveCount(1)
  await page.evaluate(() => { window.__cateE2E!.closeSettings() })
  await page.evaluate(() => window.electronAPI.settingsSet('cliWorkspaceReadEnabled', true))
  expect(JSON.parse(await runCate(page, terminal, 'workspace', 'status', '--json')).indexed).toBe(2)
})

test('T-E-010 hotkey search is submit-only, traps focus, and restores the prior surface',
  { annotation: { type: 'covers', description: 'T-E-012' } },
  async () => {
  const terminalNode = page.locator(`[data-node-id="${terminal}"]`)
  await terminalNode.click()
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest('[data-node-id]')?.getAttribute('data-node-id'))).toBe(terminal)

  await page.keyboard.press('ControlOrMeta+Shift+f')
  const overlay = page.getByRole('dialog', { name: 'Workspace search' })
  await expect(overlay).toBeVisible()
  const query = overlay.getByRole('textbox', { name: 'Search query' })
  await expect(query).toBeFocused()
  await query.fill('negotiation')
  await expect(overlay.locator('[data-search-state="first-run"]')).toBeVisible()
  await expect(overlay.locator('[data-testid="search-document"]')).toHaveCount(0)

  await page.keyboard.press('ControlOrMeta+Shift+f')
  await expect(query).toHaveValue('negotiation')
  await expect(query).toBeFocused()

  await query.press('Enter')
  await expect(overlay.getByText('report.pdf', { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(overlay.getByText('2 of 3 indexed', { exact: true })).toBeVisible()

  await page.keyboard.press('ControlOrMeta+Shift+f')
  await expect(query).toHaveValue('negotiation')
  await expect(query).toBeFocused()
  await expect(overlay.getByTestId('search-document')).toHaveCount(2)

  const first = overlay.getByRole('button', { name: 'Text mode' })
  const focusable = overlay.locator('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])')
  const last = focusable.last()
  await last.focus()
  await page.keyboard.press('Tab')
  await expect(first).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(last).toBeFocused()

  await page.keyboard.press('Escape')
  await expect(overlay).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest('[data-node-id]')?.getAttribute('data-node-id'))).toBe(terminal)

  await page.keyboard.press('ControlOrMeta+Shift+f')
  await expect(overlay).toBeVisible()
  await overlay.click({ position: { x: 2, y: 2 } })
  await expect(overlay).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest('[data-node-id]')?.getAttribute('data-node-id'))).toBe(terminal)
})

test('T-E-018 query arrows reach and open the second ranked hit', async () => {
  await page.keyboard.press('ControlOrMeta+Shift+f')
  const overlay = page.getByRole('dialog', { name: 'Workspace search' })
  const query = overlay.getByRole('textbox', { name: 'Search query' })
  await query.fill('negotiation')
  await query.press('Enter')
  await expect(overlay.getByTestId('search-document')).toHaveCount(2)
  const second = overlay.getByTestId('search-document').nth(1)
  const secondName = (await second.locator('.ws-filename').innerText()).trim()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await expect(second.locator('[data-selected="true"]')).toHaveCount(1)
  await page.keyboard.press('Shift+Enter')
  await expect(overlay).toBeVisible()
  await expect(page.locator('[data-window-title]').filter({ hasText: secondName })).toHaveCount(1)
  await page.keyboard.press('Enter')
  await expect(overlay).toHaveCount(0)
})

test('T-E-025 open overlay keeps both rendered dimensions through a real window resize', async () => {
  await page.keyboard.press('ControlOrMeta+Shift+f')
  const card = page.getByTestId('workspace-search-overlay-card')
  const before = (await card.boundingBox())!
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setSize(800, 600) })
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(800)
  const after = (await card.boundingBox())!
  expect(after.width).toBe(before.width)
  expect(after.height).toBe(before.height)
})

test('T-E-013 many results keep sticky chrome and failures use an independent capped scroll',
  { annotation: { type: 'covers', description: 'T-E-011' } },
  async () => {
  await page.keyboard.press('ControlOrMeta+Shift+f')
  const overlay = page.getByRole('dialog', { name: 'Workspace search' })
  const query = overlay.getByRole('textbox', { name: 'Search query' })
  await query.fill('commonneedle')
  await query.press('Enter')

  const status = overlay.getByTestId('search-status')
  const results = overlay.getByTestId('search-results')
  await expect(status.getByText('30 of 43 indexed', { exact: true })).toBeVisible({ timeout: 30_000 })
  await expect(status.getByRole('button', { name: '13 unreadable' })).toHaveAttribute('aria-expanded', 'false')
  await expect(overlay.getByTestId('search-document')).toHaveCount(20)

  await expect(status.getByTestId('search-failures')).toHaveCount(0)
  const before = await Promise.all([status.boundingBox(), results.boundingBox()])
  const countsBounds = (await status.locator('.ws-counts').boundingBox())!
  expect(Math.abs(before[0]!.height - countsBounds.height)).toBeLessThanOrEqual(1)
  await results.evaluate((element) => { element.scrollTop = element.scrollHeight })
  await expect(results.getByRole('button', { name: 'Load more' })).toBeVisible()
  const afterScroll = await Promise.all([status.boundingBox(), results.boundingBox()])
  expect(afterScroll[0]?.y).toBe(before[0]?.y)
  expect(afterScroll[1]?.y).toBe(before[1]?.y)

  await status.getByRole('button', { name: '13 unreadable' }).click()
  const failures = status.getByTestId('search-failures')
  await expect(failures).toBeVisible()
  const failureMetrics = await failures.evaluate((element) => ({
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
    gutter: getComputedStyle(element).scrollbarGutter,
  }))
  expect(failureMetrics.clientHeight).toBeLessThanOrEqual(132)
  expect(failureMetrics.scrollHeight).toBeGreaterThan(failureMetrics.clientHeight)
  expect(failureMetrics.gutter).toContain('stable')
  const afterExpand = await results.boundingBox()
  // Locked B.5.2: 132px failure card plus its 10px bottom margin.
  const cap = 132 + 10
  const heightDecrease = before[1]!.height - afterExpand!.height
  expect(heightDecrease).toBeGreaterThan(0)
  expect(heightDecrease).toBeLessThanOrEqual(cap + 1)
  const failureBounds = (await failures.boundingBox())!
  expect(failureBounds.y + failureBounds.height).toBeLessThanOrEqual(afterExpand!.y)
  await results.evaluate((element) => { element.scrollTop = 0 })
  expect(await results.getByTestId('search-document').first().evaluate((element) => {
    const rect = element.getBoundingClientRect()
    return element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
  })).toBe(true)
  expect(await failures.evaluate((element) => element.scrollTop)).toBe(0)
  await results.evaluate((element) => { element.scrollTop = element.scrollHeight })
  const resultsScrollTop = await results.evaluate((element) => element.scrollTop)

  await failures.evaluate((element) => { element.scrollTop = element.scrollHeight })
  expect(await failures.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
  expect(resultsScrollTop).toBeGreaterThan(0)
  expect(await results.evaluate((element) => element.scrollTop)).toBe(resultsScrollTop)

  await status.getByRole('button', { name: '13 unreadable' }).click()
  await expect(failures).toHaveCount(0)
  const afterCollapse = (await results.boundingBox())!
  expect(afterCollapse.height).toBe(before[1]!.height)
  expect(afterCollapse.y).toBe(before[1]!.y)
})

test('T-E-014 real cold indexing signals a 3px bar; warm searches do not', async () => {
  await page.keyboard.press('ControlOrMeta+Shift+f')
  const overlay = page.getByRole('dialog', { name: 'Workspace search' })
  await overlay.evaluate(element => {
    const host = element as HTMLElement
    host.dataset.indexingEvents = '0'
    const stop = window.electronAPI.onWorkspaceSearchIndexing(() => {
      host.dataset.indexingEvents = String(Number(host.dataset.indexingEvents) + 1)
    })
    const observer = new MutationObserver(() => {
      const bar = host.querySelector<HTMLElement>('[data-testid="search-cold-index"]')
      if (bar) host.dataset.coldBarHeight = getComputedStyle(bar).height
      if (!host.isConnected) { stop(); observer.disconnect() }
    })
    observer.observe(document.body, { childList: true, subtree: true })
  })
  const query = overlay.getByRole('textbox', { name: 'Search query' })
  await query.fill('negotiation')
  await query.press('Enter')
  await expect(overlay.getByTestId('search-document')).toHaveCount(2)
  await expect(overlay).toHaveAttribute('data-indexing-events', '1')
  await expect(overlay).toHaveAttribute('data-cold-bar-height', '3px')
  await expect(overlay.getByTestId('search-cold-index')).toHaveCount(0)
  await query.fill('absenttoken')
  await query.press('Enter')
  await expect(overlay.locator('.ws-state-headline').filter({ hasText: 'No matches for' })).toBeVisible()
  await expect(overlay).toHaveAttribute('data-indexing-events', '1')
  await expect(overlay.getByTestId('search-cold-index')).toHaveCount(0)
})

test('T-E-020 pin keeps a persistent editable search panel across Escape', async () => {
  await page.keyboard.press('ControlOrMeta+Shift+f')
  const overlay = page.getByRole('dialog', { name: 'Workspace search' })
  const overlayQuery = overlay.getByRole('textbox', { name: 'Search query' })
  await overlayQuery.fill('negotiation')
  await overlayQuery.press('Enter')
  await expect(overlay.getByText('report.pdf', { exact: true })).toBeVisible({ timeout: 30_000 })
  await overlay.getByRole('button', { name: 'Pin to canvas' }).click()

  await expect(overlay).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.panelTypes())).toContain('search')
  const panel = page.getByTestId('search-panel')
  const panelQuery = panel.getByRole('textbox', { name: 'Search query' })
  await expect(page.locator('[data-node-id]').filter({ has: panel }).locator('[data-dock-panel-id]')).toHaveText('Search: negotiation')
  await expect(panelQuery).toHaveValue('negotiation')
  await expect(panelQuery).toHaveAttribute('readonly', '')

  await panelQuery.click()
  await expect(panelQuery).not.toHaveAttribute('readonly', '')
  await panelQuery.fill('exactneedle')
  await panelQuery.press('Enter')
  await expect(panel.getByText('notes.txt', { exact: true })).toBeVisible({ timeout: 30_000 })
  // REQ-021 AC2: the native title is never left on the stale query.
  const node = page.locator('[data-node-id]').filter({ has: panel })
  await expect(node.locator('[data-dock-panel-id]')).toHaveText('Search: exactneedle')
  await panelQuery.press('Escape')
  await expect(panel).toBeVisible()
  await expect(panelQuery).toHaveValue('exactneedle')
})

test('T-E-026 pinned many results reflow at real 360x360 and 1200x900 browser layouts', async () => {
  // A second kind of result, so the kind filters show beside "unreadable".
  await page.evaluate(() => window.electronAPI.boardOp({ workspaceId: window.__cateE2E!.selectedWorkspaceId(), operation: 'create', args: { name: 'commonneedle board' } }))
  await page.keyboard.press('ControlOrMeta+Shift+f')
  const overlay = page.getByRole('dialog', { name: 'Workspace search' })
  const query = overlay.getByRole('textbox', { name: 'Search query' })
  await query.fill('commonneedle')
  await query.press('Enter')
  await expect(overlay.getByTestId('search-document')).toHaveCount(20, { timeout: 30_000 })
  await overlay.getByRole('button', { name: 'Pin to canvas' }).click()

  const panel = page.getByTestId('search-panel')
  await expect(panel).toBeVisible()
  const nodeId = await panel.evaluate((element) => element.closest('[data-node-id]')!.getAttribute('data-node-id')!)
  await page.evaluate((id) => {
    window.__cateE2E!.moveNode(id, { x: 100, y: 100 })
    window.__cateE2E!.setZoom(0.5)
    window.__cateE2E!.resetViewport()
  }, nodeId)

  const handleMetrics = await page.locator(`[data-resize-frame-for="${nodeId}"]`).evaluate(frame => {
    const edge = getComputedStyle(frame.querySelector('[data-resize-overlay="right"]')!)
    const corner = getComputedStyle(frame.querySelector('[data-resize-overlay="bottomRight"]')!)
    return { edge: edge.width, corner: [corner.width, corner.height] }
  })
  // v5 concept .rz.e is 6px; .rz.se is 14px square.
  expect(handleMetrics).toEqual({ edge: '6px', corner: ['14px', '14px'] })

  const resizeTo = async (width: number, height: number, expected = { width, height }): Promise<void> => {
    const before = await page.evaluate((id) => window.__cateE2E!.nodes().find((node) => node.id === id)!.size, nodeId)
    const zoom = await page.evaluate(() => window.__cateE2E!.zoom())
    const handle = page.locator(`[data-resize-frame-for="${nodeId}"] [data-resize-overlay="bottomRight"]`)
    const box = (await handle.boundingBox())!
    const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    await page.mouse.move(
      start.x + (width - before.width) * zoom,
      start.y + (height - before.height) * zoom,
      { steps: 12 },
    )
    await page.mouse.up()
    await expect.poll(() => page.evaluate((id) => window.__cateE2E!.nodes().find((node) => node.id === id)!.size, nodeId))
      .toEqual(expected)
  }

  const layoutMetrics = async (): Promise<{ visibleRows: number; clientWidth: number; scrollWidth: number }> => {
    const results = panel.getByTestId('search-results')
    return results.evaluate((viewport) => {
      const bounds = viewport.getBoundingClientRect()
      const rows = [...viewport.querySelectorAll<HTMLElement>('[data-testid="search-document"]')]
      return {
        visibleRows: rows.filter((row) => {
          const rect = row.getBoundingClientRect()
          return rect.top >= bounds.top && rect.bottom <= bounds.bottom
        }).length,
        clientWidth: viewport.clientWidth,
        scrollWidth: viewport.scrollWidth,
      }
    })
  }

  await resizeTo(300, 200, { width: 360, height: 360 })
  const short = await layoutMetrics()
  expect(short.visibleRows).toBeGreaterThan(0)
  expect(short.scrollWidth).toBeLessThanOrEqual(short.clientWidth)
  const filters = (await panel.getByTestId('search-kinds').boundingBox())!
  const unreadable = (await panel.getByRole('button', { name: '13 unreadable' }).boundingBox())!
  const surface = (await panel.boundingBox())!
  expect(unreadable.y).toBeGreaterThanOrEqual(filters.y + filters.height)
  // A board's row: its name has the first line, its labels the second.
  const board = panel.locator('[data-testid="search-document"][data-item-kind="board"]')
  const name = (await board.locator('.ws-filename').boundingBox())!
  expect((await board.locator('[data-match-part]').boundingBox())!.y).toBeGreaterThanOrEqual(name.y + name.height)
  for (const box of [filters, unreadable]) {
    expect(box.x).toBeGreaterThanOrEqual(surface.x)
    expect(box.x + box.width).toBeLessThanOrEqual(surface.x + surface.width + 1)
  }

  await resizeTo(1400, 1100, { width: 1200, height: 900 })
  const tall = await layoutMetrics()
  expect(tall.visibleRows).toBeGreaterThan(short.visibleRows)
  expect(tall.scrollWidth).toBeLessThanOrEqual(tall.clientWidth)
})

// The tabs of Cate's own centre dock, beside the canvas tab: the "new tab" of REQ-024. A window
// with one canvas shows no tab bar (DockTabStack hideCanvasTabBar), so the canvas tab appears
// only once another tab joins it.
const centreTabIds = () => page.evaluate(() => [...document.querySelectorAll('[data-dock-panel-id]')]
  .filter(tab => !tab.closest('[data-node-id]')).map(tab => tab.getAttribute('data-dock-panel-id')!))
const centreTabs = async () => (await centreTabIds()).length
const canvasNodes = () => page.evaluate(() => window.__cateE2E!.nodes())

async function centerIsOnCanvas(nodeId: string) {
  await settleCamera(page)
  const canvas = (await page.getByTestId('canvas-container').filter({ visible: true }).boundingBox())!
  const box = (await page.getByTestId(`canvas-node-${nodeId}`).boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  return x > canvas.x && x < canvas.x + canvas.width && y > canvas.y && y < canvas.y + canvas.height
}

test('T-E-021 double-click and Enter open the hit as a panel on the current canvas, not a new tab; Shift keeps the search', {
  annotation: [
    { type: 'requirement', description: 'REQ-024: When the user double-clicks a search hit or presses Enter on a selected hit, the app shall open it as a panel on the current canvas.' },
    { type: 'requirement', description: 'REQ-024: When the user opens a PDF search hit, the document shall show the matching page.' },
    { type: 'requirement', description: 'REQ-024: When the user opens a search hit with Shift held, the search overlay shall remain open.' },
  ],
}, async () => {
  await page.keyboard.press('ControlOrMeta+Shift+f')
  const overlay = page.getByRole('dialog', { name: 'Workspace search' })
  const query = overlay.getByRole('textbox', { name: 'Search query' })
  await query.fill('second page negotiation')
  await query.press('Enter')
  const report = overlay.getByText('report.pdf', { exact: true })
  await expect(report).toBeVisible({ timeout: 30_000 })
  const tabs = await centreTabs()
  const before = await canvasNodes()
  // A single click selects and opens nothing.
  await report.click()
  await expect(overlay.locator('[data-testid="search-document"] > [data-selected="true"]')).toHaveCount(1)
  expect(await canvasNodes()).toHaveLength(before.length)
  expect(await page.evaluate(() => window.__cateE2E!.panelTypes())).not.toContain('document')

  await report.dblclick({ modifiers: ['Shift'] })
  await expect(overlay).toBeVisible()
  const pageLabel = page.getByText('2 / 2', { exact: true })
  await expect(pageLabel).toBeVisible({ timeout: 30_000 })
  // The document is a node of the current canvas, and the centre dock gained no tab.
  await expect(page.locator('[data-canvas-panel-id] [data-node-id]').filter({ has: pageLabel })).toHaveCount(1)
  const afterPdf = await canvasNodes()
  expect(afterPdf).toHaveLength(before.length + 1)
  const pdf = afterPdf.find(node => !before.some(old => old.id === node.id))!
  expect(await centerIsOnCanvas(pdf.id), 'the PDF opens in view').toBe(true)
  expect(await centreTabs()).toBe(tabs)

  await query.fill('exactneedle')
  await query.press('Enter')
  const notes = overlay.getByText('notes.txt', { exact: true })
  await expect(notes).toBeVisible({ timeout: 30_000 })

  // Select with a click, open with Enter on the selected row.
  await test.step('Open the selected text result with Enter and dismiss the search', async () => {
    await notes.click()
    await expect(overlay).toBeVisible()
    await page.keyboard.press('Enter')
    await expect(overlay).toHaveCount(0)
  })
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.panelTypes())).toContain('editor')
  await expect.poll(async () => (await canvasNodes()).length).toBe(before.length + 2)
  expect(await centreTabs()).toBe(tabs)
  // Cascading: the second panel does not stack exactly on the first.
  const created = (await canvasNodes()).filter(node => !before.some(old => old.id === node.id))
  expect(created).toHaveLength(2)
  expect(created[0].origin).not.toEqual(created[1].origin)
  const editor = created.find(node => node.id !== pdf.id)!
  expect(await centerIsOnCanvas(editor.id), 'the editor opens in view').toBe(true)
})

test('T-E-023 right-click menu opens on the canvas or in a new tab, reveals, opens externally and copies the path', async () => {
  await page.keyboard.press('ControlOrMeta+Shift+f')
  const overlay = page.getByRole('dialog', { name: 'Workspace search' })
  const query = overlay.getByRole('textbox', { name: 'Search query' })
  await query.fill('second page negotiation')
  await query.press('Enter')
  const report = overlay.getByText('report.pdf', { exact: true })
  await expect(report).toBeVisible({ timeout: 30_000 })
  const menu = page.getByRole('menu', { name: 'Result actions' })
  const tabs = await centreTabs()
  const canvasTab = await page.evaluate(() => window.__cateE2E!.activeCanvasPanelId())
  const otherTabs = (await centreTabIds()).filter(id => id !== canvasTab).length
  const nodes = (await canvasNodes()).length

  await report.click({ button: 'right' })
  await expect(menu).toBeVisible()
  expect(await menu.locator(':scope > *').evaluateAll(children => children.map(child => (
    child.getAttribute('role') === 'separator' ? '—' : child.textContent!.replace('dbl-click', '').trim()
  )))).toEqual(['Open on canvas', 'Open in new tab', '—', 'Reveal in file tree', 'Open externally', 'Copy path'])
  // Menu redline (concept §5 v6), measured in every theme the phase locks.
  for (const theme of ['dark-cold', 'dark-warm', 'clay-light', 'one-light']) {
    await page.evaluate(id => window.__cateE2E!.setTheme(id), theme)
    const measured = await menu.evaluate(el => {
      const token = (name: string, property: 'color' | 'backgroundColor' = 'backgroundColor'): string => {
        const probe = document.createElement('span')
        probe.style[property] = `var(${name})`
        document.body.append(probe)
        const value = getComputedStyle(probe)[property]
        probe.remove()
        return value
      }
      const items = [...el.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      const style = getComputedStyle(el)
      const divider = getComputedStyle(el.querySelector('[role="separator"]')!)
      return {
        box: [style.width, style.padding, style.borderRadius, style.borderTopWidth, style.fontSize, style.boxShadow],
        colours: [style.backgroundColor === token('--surface-1'), style.borderTopColor === token('--border-strong', 'color'),
          getComputedStyle(items[0].querySelector('svg')!).color === token('--focus-blue', 'color'),
          getComputedStyle(items[2]).color === token('--text-secondary', 'color'), divider.backgroundColor === token('--border-subtle')],
        items: items.map(item => [getComputedStyle(item).padding, getComputedStyle(item).borderRadius, getComputedStyle(item).gap]),
        glyphs: items.map(item => item.querySelector('svg')!.getAttribute('width')),
        divider: [divider.height, divider.margin],
      }
    })
    expect(measured.box).toEqual(['210px', '5px', '10px', '1px', '12px', 'rgba(0, 0, 0, 0.45) 0px 12px 30px 0px'])
    expect(measured.colours).toEqual([true, true, true, true, true])
    expect(measured.items).toEqual([...Array(2).fill(['7px 9px', '7px', '9px']), ...Array(3).fill(['6px 9px', '7px', '9px'])])
    expect(measured.glyphs).toEqual(Array(5).fill('14'))
    expect(measured.divider).toEqual(['1px', '4px 6px'])

    // Hover/focus on the default item adds emphasis (--surface-4) instead of
    // fading it to --surface-hover. Measured after the redline so that stays resting.
    const defaultItem = menu.getByRole('menuitem', { name: 'Open on canvas' })
    const fill = (): Promise<{ item: string; surface3: string; surface4: string }> => defaultItem.evaluate(el => {
      const token = (name: string): string => {
        const probe = document.createElement('span')
        probe.style.backgroundColor = `var(${name})`
        document.body.append(probe)
        const value = getComputedStyle(probe).backgroundColor
        probe.remove()
        return value
      }
      return { item: getComputedStyle(el).backgroundColor, surface3: token('--surface-3'), surface4: token('--surface-4') }
    })
    // Resting is --surface-3; the item also carries DOM focus on open, which may or may
    // not match :focus-visible after a pointer gesture — either emphasis fill is correct.
    const resting = await fill()
    expect([resting.surface3, resting.surface4]).toContain(resting.item)
    await defaultItem.hover()
    const hover = await fill()
    expect(hover.item).toBe(hover.surface4)
    await page.mouse.move(2, 2)
  }

  // Escape belongs to the menu: the overlay beneath stays. So does a click away.
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(overlay).toBeVisible()

  // The whole row card takes the right-click, not just the headline line.
  const card = overlay.getByTestId('search-document').filter({ hasText: 'report.pdf' }).first()
  await card.locator('.ws-snippet').click({ button: 'right' })
  await expect(menu).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  // The row padding: the card's top-left corner, outside every child line.
  await card.click({ button: 'right', position: { x: 3, y: 3 } })
  await expect(menu).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  // Playwright's default right-click lands at the card's centre — the snippet.
  await card.click({ button: 'right' })
  await expect(menu).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)

  await report.click({ button: 'right' })
  await overlay.getByRole('textbox', { name: 'Search query' }).click()
  await expect(menu).toHaveCount(0)
  await expect(overlay).toBeVisible()

  // Open on canvas, from a pinned panel: same routing as double-click, and the panel stays.
  await page.evaluate(() => window.__cateE2E!.openWorkspaceSearch('nestedneedle'))
  await overlay.getByRole('textbox', { name: 'Search query' }).press('Enter')
  await expect(overlay.getByText('nested.txt', { exact: true })).toBeVisible({ timeout: 30_000 })
  await overlay.getByRole('button', { name: 'Pin to canvas' }).click()
  const panel = page.getByTestId('search-panel')
  const nested = panel.getByText('nested.txt', { exact: true })

  // Closing the menu with Escape must not cost the panel its canvas focus,
  // or the next right-click lands on the focus cover. Every right-click must open it.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await nested.click({ button: 'right' })
    await expect(menu).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(menu).toHaveCount(0)
    await expect(page.locator('[data-node-id]').filter({ has: panel }).locator('[data-unfocused-overlay]')).toHaveCSS('pointer-events', 'none')
  }
  // Hit the card padding inside its rounded corner.
  await panel.getByTestId('search-document').first().click({ button: 'right', position: { x: 9, y: 9 } })
  await expect(menu).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)

  await nested.click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Open on canvas' }).click()
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.panelTypes())).toContain('editor')
  await expect.poll(async () => (await canvasNodes()).length).toBe(nodes + 2)
  expect(await centreTabs()).toBe(tabs)
  await expect(panel).toBeVisible()

  // The opened editor can reframe the canvas. Pan back to the pin before clicking its title.
  const pinnedNode = page.locator('[data-node-id]').filter({ has: panel })
  const pinnedNodeId = await pinnedNode.getAttribute('data-node-id')
  expect(pinnedNodeId).not.toBeNull()
  await bringNodeIntoView(page, pinnedNodeId!)
  await pinnedNode.locator('[data-dock-panel-id]').click()
  await expect(pinnedNode.locator('[data-unfocused-overlay]')).toHaveCSS('pointer-events', 'none')

  // Reveal in file tree: every folder down to the file opens and its row is selected.
  const file = path.join(workspace, 'docs/deep/nested.txt')
  await panel.getByText('nested.txt', { exact: true }).click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Reveal in file tree' }).click()
  const row = page.locator(`[data-filepath="${file}"]`)
  await expect(row).toBeVisible()
  await expect(row).toBeInViewport()
  await expect(row).toHaveClass(/bg-surface-selected/)

  await panel.getByText('nested.txt', { exact: true }).click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Open externally' }).click()
  await expect.poll(() => app.evaluate((_electron, expected) => {
    const actions = (globalThis as typeof globalThis & { __cateE2EShellActions?: Array<{ action: string; path: string }> }).__cateE2EShellActions ?? []
    return actions.filter(action => action.path === expected).map(action => action.action)
  }, file)).toEqual(['open'])

  await panel.getByText('nested.txt', { exact: true }).click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Copy path' }).click()
  await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe('docs/deep/nested.txt')

  // Open in new tab, from the overlay: the routed target (page 2) joins the centre dock
  // beside the canvas tab, and no canvas node holds it. Opening dismisses the overlay.
  await page.evaluate(() => window.__cateE2E!.openWorkspaceSearch('second page negotiation'))
  await overlay.getByRole('textbox', { name: 'Search query' }).press('Enter')
  await expect(report).toBeVisible({ timeout: 30_000 })
  await report.click({ button: 'right' })
  await menu.getByRole('menuitem', { name: 'Open in new tab' }).click()
  await expect(overlay).toHaveCount(0)
  const pageLabel = page.getByText('2 / 2', { exact: true })
  await expect(pageLabel).toBeVisible({ timeout: 30_000 })
  // Exactly one new tab joins the centre dock, beside the canvas tab.
  await expect.poll(async () => (await centreTabIds()).filter(id => id !== canvasTab)).toHaveLength(otherTabs + 1)
  await expect(page.locator('[data-node-id]').filter({ has: pageLabel })).toHaveCount(0)
  expect(await page.evaluate(() => window.__cateE2E!.panelTypes())).toEqual(expect.arrayContaining(['search', 'editor', 'document']))
})

test('T-E-024 symlinked root hit opens through the runtime locator', async () => {
  await page.keyboard.press('ControlOrMeta+Shift+f')
  const overlay = page.getByRole('dialog', { name: 'Workspace search' })
  const query = overlay.getByRole('textbox', { name: 'Search query' })
  await query.fill('exactneedle')
  await query.press('Enter')
  const notes = overlay.getByText('notes.txt', { exact: true })
  await expect(notes).toBeVisible({ timeout: 30_000 })
  await notes.dblclick()
  await expect(overlay).toHaveCount(0)
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.panelTypes())).toContain('editor')
})

// One generated test per external-format hit: the same proof (reveal + open at
// the main-process boundary) with the two modifier behaviors side by side.
const externalBoundaryHits: {
  fileName: string
  section: string
  sectionLabel: string
  modifiers: Array<'Shift'>
  what: string
  assertOverlay: (overlay: Locator) => Promise<void>
}[] = [
  {
    fileName: 'deck.pptx',
    section: 'slide-1',
    sectionLabel: 'Slide 1',
    modifiers: ['Shift'],
    what: 'Shift-held double-click on deck.pptx reveals and opens it externally at the main-process boundary and keeps the overlay open',
    assertOverlay: async (overlay) => { await expect(overlay).toBeVisible() },
  },
  {
    fileName: 'workbook.xlsx',
    section: 'sheet-1',
    sectionLabel: 'Sheet 1',
    modifiers: [],
    what: 'plain double-click on workbook.xlsx reveals and opens it externally at the main-process boundary and closes the overlay',
    assertOverlay: async (overlay) => { await expect(overlay).toHaveCount(0) },
  },
]

for (const { fileName, section, sectionLabel, modifiers, what, assertOverlay } of externalBoundaryHits) {
  test(`T-E-022 ${what}`, async () => {
    const filePath = path.join(workspace, fileName)
    await page.evaluate(({ hit }) => {
      window.__cateE2E!.openWorkspaceSearch('external fixture', {
        hits: [hit],
        stats: { indexed: 1, total: 1, failed: 0, failures: [] },
      })
    }, { hit: { path: filePath, section, sectionLabel, snippet: 'external fixture', score: 0.5 } })
    const overlay = page.getByRole('dialog', { name: 'Workspace search' })
    await expect(overlay).toBeVisible()
    await overlay.getByText(path.basename(filePath), { exact: true }).dblclick({ modifiers })
    await expect.poll(() => app.evaluate((_electron, expected) => {
      const actions = (globalThis as typeof globalThis & { __cateE2EShellActions?: Array<{ action: string; path: string }> }).__cateE2EShellActions ?? []
      return actions.filter((action) => action.path === expected).map((action) => action.action).sort()
    }, filePath)).toEqual(['open', 'reveal'])
    await assertOverlay(overlay)
  })
}

test('T-E-015 concept geometry and bound tokens resolve in all four target themes', async () => {
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setSize(1800, 1000) })
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(1800)
  await page.evaluate(() => window.__cateE2E!.openWorkspaceSearch('needle', {
    hits: Array.from({ length: 5 }, (_, i) => ({ path: '/workspace/report.pdf', section: `p${i + 1}`, sectionLabel: `p. ${i + 1}`, score: 1 - i / 10, snippet: 'needle in a section' })),
    stats: { indexed: 1, total: 2, failed: 1, failures: [{ path: '/workspace/broken.docx', reason: 'corrupt' }] },
  }))
  const overlay = page.getByRole('dialog', { name: 'Workspace search' })
  await expect(overlay).toBeVisible()
  const expectedAccents: Record<string, string> = {
    'dark-cold': '#b566a0',
    'dark-warm': '#b0568f',
    'clay-light': '#97486e',
    'one-light': '#b03a86',
  }

  for (const [theme, accent] of Object.entries(expectedAccents)) {
    await page.evaluate((id) => window.__cateE2E!.setTheme(id), theme)
    await overlay.getByRole('button', { name: '1 unreadable' }).click()
    await expect(overlay.getByTestId('search-failures')).toBeVisible()
    await expect(overlay.locator('.ws-failure-summary')).toHaveCSS('padding', '9px 12px')
    await expect(overlay.locator('.ws-failure-summary')).toHaveCSS('font-weight', '600')
    await expect(overlay.locator('.ws-failure-summary')).toHaveCSS('gap', '8px')
    await expect(overlay.locator('.ws-failures')).toHaveCSS('margin', '0px 12px 10px')
    const measured = await overlay.evaluate((element) => {
      const card = element.querySelector<HTMLElement>('[data-testid="workspace-search-overlay-card"]')!
      const close = element.querySelector<HTMLElement>('button[aria-label="Close search"]')!
      const form = element.querySelector<HTMLElement>('form')!
      const rootStyle = getComputedStyle(document.documentElement)
      const cardStyle = getComputedStyle(card)
      const closeStyle = getComputedStyle(close)
      const formStyle = getComputedStyle(form)
      const row = element.querySelector<HTMLElement>('[data-testid="search-document"]')!
      const rowStyle = getComputedStyle(row)
      const failures = element.querySelector<HTMLElement>('[data-testid="search-failures"]')!
      const failureStyle = getComputedStyle(failures)
      const swatch = document.createElement('div')
      document.body.append(swatch)
      const colour = (value: string): string => { swatch.style.color = value; return getComputedStyle(swatch).color }
      const expectedSelection = colour('color-mix(in srgb, var(--focus-blue) 16%, transparent)')
      const expectedRing = colour('color-mix(in srgb, var(--focus-blue) 35%, transparent)')
      const expectedWarningFill = colour('color-mix(in srgb, var(--activity-orange) 10%, transparent)')
      const expectedWarningBorder = colour('color-mix(in srgb, var(--activity-orange) 35%, transparent)')
      swatch.remove()
      return {
        row: { padding: rowStyle.padding, radius: rowStyle.borderRadius, gap: rowStyle.gap,
          background: rowStyle.backgroundColor, ring: rowStyle.boxShadow },
        expectedSelection, expectedRing, expectedWarningFill, expectedWarningBorder,
        failures: { tag: failures.parentElement!.tagName, background: failureStyle.backgroundColor, border: failureStyle.borderTopColor,
          radius: failureStyle.borderRadius, overflow: failureStyle.overflowY, gutter: failureStyle.scrollbarGutter,
          icons: failures.querySelectorAll('svg').length,
          caret: getComputedStyle(element.querySelector('.ws-failure-caret')!).transform },
        status: element.querySelector('[data-testid="search-status"]')!.textContent,
        snippet: { padding: getComputedStyle(row.querySelector('.ws-snippet')!).paddingLeft,
          font: getComputedStyle(row.querySelector('.ws-snippet')!).fontSize },
        accent: rootStyle.getPropertyValue('--panel-search').trim(),
        scrim: getComputedStyle(element).backgroundColor,
        cardRadius: cardStyle.borderRadius,
        cardWidth: card.getBoundingClientRect().width,
        headerButton: [close.getBoundingClientRect().width, close.getBoundingClientRect().height],
        headerPadding: formStyle.padding,
        headerButtonBackground: closeStyle.backgroundColor,
        headerButtonBorder: closeStyle.borderTopWidth,
        modeButton: (() => { const b = element.querySelector('button[aria-label="Ranked mode"]')!; return [b.getBoundingClientRect().width, b.getBoundingClientRect().height, b.textContent] })(),
        modeRadius: getComputedStyle(element.querySelector('button[aria-label="Ranked mode"]')!.parentElement!).borderRadius,
        fieldRadius: getComputedStyle(element.querySelector('input[aria-label="Search query"]')!.parentElement!).borderRadius,
        fieldPadding: getComputedStyle(element.querySelector('input[aria-label="Search query"]')!).padding,
        magnifier: element.querySelector('input[aria-label="Search query"]')!.parentElement!.querySelector('svg')?.getAttribute('width'),
      }
    })
    expect(measured).toMatchObject({
      accent,
      scrim: 'rgba(0, 0, 0, 0.45)',
      cardRadius: '14px',
      headerButton: [22, 22],
      headerPadding: '12px',
      headerButtonBackground: 'rgba(0, 0, 0, 0)',
      headerButtonBorder: '0px',
      // v5 concept .modeicons/.field; magnifier 11px is Matt's explicit disposition.
      modeButton: [28, 26, ''],
      modeRadius: '9px',
      fieldRadius: '10px',
      fieldPadding: '9px 88px 9px 32px',
      magnifier: '11',
    })
    expect(measured.row).toMatchObject({ padding: '12px 13px', radius: '11px', gap: '6px', background: measured.expectedSelection })
    expect(measured.row.ring).toContain(measured.expectedRing)
    expect(measured.row.ring).toContain('0px 0px 0px 1px inset')
    expect(measured.failures).toMatchObject({ tag: 'DETAILS', background: measured.expectedWarningFill, border: measured.expectedWarningBorder,
      radius: '10px', overflow: 'scroll', gutter: 'stable', icons: 1 })
    await expect.poll(() => overlay.locator('.ws-failure-caret').evaluate(el => getComputedStyle(el).transform)).toBe('matrix(0, 1, -1, 0, 0, 0)')
    expect(measured.status).toContain('5 matches·1 documents·1 of 2 indexed·⚠ 1 unreadable')
    expect(measured.snippet).toEqual({ padding: '25px', font: '12.5px' })
    await overlay.getByRole('button', { name: '1 unreadable' }).click()
    expect(measured.cardWidth).toBeGreaterThanOrEqual(560)
    // Card width: 46% of the window, min 560px, max 900px.
    expect(measured.cardWidth).toBe(828)
  }
  await overlay.getByRole('textbox', { name: 'Search query' }).press('ArrowDown')
  await page.keyboard.press('ArrowRight')
  await expect(overlay.getByTestId('search-section-hit')).toHaveCount(4)
  await overlay.getByRole('button', { name: 'Pin to canvas' }).click()
  for (const theme of Object.keys(expectedAccents)) {
    await page.evaluate(id => window.__cateE2E!.setTheme(id), theme)
    // C-7 revised: exactly one title bar, Cate's own, accented by the token.
    const pinned = page.getByTestId('search-panel')
    const node = page.locator('[data-node-id]').filter({ has: pinned })
    await expect(pinned.locator('header, .ws-grip, [data-pin-state], [data-testid="search-panel-title"], [aria-label="Unpin"], [aria-label="Close search"]')).toHaveCount(0)
    await expect(node.locator('[data-dock-panel-id]')).toHaveCount(1)
    await expect(node.locator('[data-dock-panel-id]')).toHaveText('Search: needle')
    const body = page.locator('[data-host="panel"]')
    await expect(body.locator('.ws-counts')).toHaveCSS('padding', '8px 12px')
    await expect(body.locator('.ws-results-list')).toHaveCSS('padding', '6px 6px 10px')
    await expect(body.locator('.ws-row').first()).toHaveCSS('padding', '10px 11px')
    await expect(body.locator('.ws-hint')).toHaveCount(0)
    const accent = await node.locator('[data-dock-panel-id] > span').first().evaluate(el => {
      const swatch = document.createElement('span')
      document.body.append(swatch)
      swatch.style.color = 'var(--panel-search)'
      const token = getComputedStyle(swatch).color
      swatch.remove()
      return { icon: getComputedStyle(el).color, token, authored: getComputedStyle(document.documentElement).getPropertyValue('--panel-search').trim() }
    })
    expect(accent.icon).toBe(accent.token)
    expect(accent.authored).toBe(expectedAccents[theme])
    // The body sits directly under the native bar.
    const gap = await node.evaluate(el => {
      const bar = el.querySelector('[data-dock-panel-id]')!.parentElement!.getBoundingClientRect()
      const surface = el.querySelector('[data-testid="workspace-search-surface"]')!.getBoundingClientRect()
      return surface.top - bar.bottom
    })
    expect(Math.abs(gap)).toBeLessThanOrEqual(2)
  }
})


test('T-E-008 workspace opened through a symlinked root supports relative/aliased read and outline', async () => {
  const result = JSON.parse(await runCate(page, terminal, 'workspace', 'search', 'exactneedle', '--json'))
  const hit = result.hits.find((hit: { path: string }) => hit.path.endsWith('notes.txt'))
  expect(hit.path).toBe(path.join(realpathSync(workspace), 'notes.txt'))
  for (const file of ['notes.txt', path.join(workspace, 'notes.txt'), hit.path]) {
    const read = JSON.parse(await runCate(page, terminal, 'workspace', 'read', file, '--json'))
    expect(read.text).toContain('exactneedle')
    expect(read.sourcePath).toBe(hit.path)
    const outline = JSON.parse(await runCate(page, terminal, 'workspace', 'outline', file, '--json'))
    expect(outline.metadata.sourcePath).toBe(hit.path)
    expect(outline.sections[0].section).toBe('document')
  }
})

test('T-E-016 locked states, directory and ranked 20→40 cap in four themes', async () => {
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setSize(1440, 1000) })
  // This also exercises the actual index/cursor with 45 matching files.
  mkdirSync(path.join(workspace, 'contracts'))
  for (let index = 0; index < 45; index += 1) {
    writeFileSync(path.join(workspace, 'contracts', `cap-${index}.txt`), `capverificationneedle document ${index}`)
  }
  await page.keyboard.press('ControlOrMeta+Shift+f')
  const realOverlay = page.getByRole('dialog', { name: 'Workspace search' })
  const realQuery = realOverlay.getByRole('textbox', { name: 'Search query' })
  await realQuery.fill('capverificationneedle')
  await realQuery.press('Enter')
  await expect(realOverlay.getByTestId('search-document')).toHaveCount(20, { timeout: 30_000 })
  await expect(realOverlay.locator('[data-search-state="searching"]')).toHaveCount(0)
  await expect(realOverlay.locator('.ws-directory').first()).toHaveText('contracts/')
  await expect(realOverlay.getByRole('button', { name: 'Load more' })).toHaveText('Load more · 20 shown · more')
  await realOverlay.getByRole('button', { name: 'Load more' }).click()
  await expect(realOverlay.getByTestId('search-document')).toHaveCount(40)
  await page.keyboard.press('Escape')
  for (const theme of ['dark-cold', 'dark-warm', 'clay-light', 'one-light']) {
    await page.evaluate(id => { window.__cateE2E!.setTheme(id); window.__cateE2E!.openWorkspaceSearch('') }, theme)
    const overlay = page.getByRole('dialog', { name: 'Workspace search' })
    const card = overlay.getByTestId('workspace-search-overlay-card')
    await expect(overlay.getByRole('textbox', { name: 'Search query' })).toHaveAttribute('placeholder', 'Search every document in the workspace…')
    await expect(overlay.locator('.ws-scope-pills span')).toHaveText(['whole workspace', 'boards and maps', 'chats', 'excludes dot-folders'])
    await expect(overlay.locator('.ws-state-icon svg')).toHaveAttribute('width', '34')
    await expect(overlay.locator('.ws-state-headline')).toHaveCSS('font-weight', '550')
    await expect(overlay.locator('.ws-state-copy')).toHaveCSS('font-size', '12.5px')
    const emptyHeight = (await card.boundingBox())!.height
    expect(emptyHeight).toBeLessThan(500)
    await expect(overlay.locator('.ws-hint')).toContainText('expand matches')
    await page.keyboard.press('Escape')
    // A settled fixture of 63 DISTINCT documents reaches the cap; no searching-state sample.
    await page.evaluate(root => window.__cateE2E!.openWorkspaceSearch('needle', {
      hits: Array.from({ length: 63 }, (_, i) => ({ path: `${root}/contracts/result-${i}.pdf`, section: 'p1', sectionLabel: 'p. 1', score: 0.9, snippet: 'needle' })),
      stats: { indexed: 63, total: 63, failed: 0, failures: [] },
    }), workspace)
    await expect(overlay.locator('[data-search-state="searching"]')).toHaveCount(0)
    await expect(overlay.getByTestId('search-document')).toHaveCount(20)
    await expect(overlay.locator('.ws-directory').first()).toHaveText('contracts/')
    await expect(overlay.locator('.ws-chip').first()).toHaveCSS('line-height', '16.5px')
    await expect(overlay.getByRole('button', { name: 'Load more' })).toHaveText('Load more · 20 of 63 · +20')
    expect((await card.boundingBox())!.height).toBeGreaterThan(emptyHeight)
    expect((await card.boundingBox())!.height).toBeLessThanOrEqual(680)
    const hintBefore = (await overlay.locator('.ws-hint').boundingBox())!.y
    await overlay.getByRole('button', { name: 'Load more' }).click()
    await expect(overlay.getByTestId('search-document')).toHaveCount(40)
    await expect(overlay.getByRole('button', { name: 'Load more' })).toHaveText('Load more · 40 of 63 · +20')
    expect((await overlay.locator('.ws-hint').boundingBox())!.y).toBe(hintBefore)
    await page.keyboard.press('Escape')
    await page.evaluate(() => window.__cateE2E!.openWorkspaceSearch('missing phrase', {
      hits: [], stats: { indexed: 1246, total: 1246, failed: 0, failures: [] },
    }))
    await expect(overlay.locator('.ws-state-headline')).toHaveText('No matches for "missing phrase"')
    await expect(overlay.locator('.ws-state-copy')).toContainText('The index is complete (1,246 of 1,246)')
    await expect(overlay.locator('.ws-state-icon[data-slashed]')).toBeVisible()
    await page.keyboard.press('Escape')
  }
  // Verify placement through actual node creation after pan/zoom, not a helper return.
  await page.evaluate(() => {
    window.__cateE2E!.setZoom(0.8)
    window.__cateE2E!.setViewport({ x: 120, y: -60 })
    window.__cateE2E!.openWorkspaceSearch('first pin')
  })
  await page.getByRole('button', { name: 'Pin to canvas' }).click()
  await expect(page.getByTestId('search-panel')).toHaveCount(1)
  const firstId = await page.getByTestId('search-panel').evaluate(el => el.closest('[data-node-id]')!.getAttribute('data-node-id')!)
  const first = await page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)!, firstId)
  const canvasBounds = (await page.locator('[data-canvas-panel-id]').first().boundingBox())!
  const firstBounds = (await page.locator(`[data-node-id="${firstId}"]`).boundingBox())!
  expect(firstBounds.x).toBeGreaterThanOrEqual(canvasBounds.x)
  expect(firstBounds.y).toBeGreaterThanOrEqual(canvasBounds.y)
  expect(firstBounds.x + firstBounds.width).toBeLessThanOrEqual(canvasBounds.x + canvasBounds.width)
  expect(firstBounds.y + firstBounds.height).toBeLessThanOrEqual(canvasBounds.y + canvasBounds.height)
  await page.evaluate(() => window.__cateE2E!.openWorkspaceSearch('second pin'))
  await page.getByRole('button', { name: 'Pin to canvas' }).click()
  await expect(page.getByTestId('search-panel')).toHaveCount(2)
  // The query is named by the native title bar, not inside the panel body.
  const secondId = await page.locator('[data-node-id]').filter({ has: page.getByTestId('search-panel') }).filter({ hasText: 'Search: second pin' })
    .evaluate(el => el.getAttribute('data-node-id')!)
  const placed = await page.evaluate(() => window.__cateE2E!.nodes())
  const second = placed.find(node => node.id === secondId)!
  expect(placed.find(node => node.id === firstId)?.origin).toEqual(first.origin)
  // Sections and Arranging REQ-003 applies to search pins too.
  expect(placed.filter(node => node.id !== secondId).some(node => rectsOverlap(node, second))).toBe(false)
  await expect(page.locator(`[data-node-id="${secondId}"]`)).toBeInViewport()
})

test('T-E-017 real relative directory glyphs paint LTR while deep paths ellipsise on the left', async () => {
  const relativeDirectory = 'contracts/archive/2024/'
  mkdirSync(path.join(workspace, relativeDirectory), { recursive: true })
  writeFileSync(path.join(workspace, relativeDirectory, 'agreement.txt'), 'bidipaintedorderneedle')
  writeFileSync(path.join(workspace, 'root-order.txt'), 'bidipaintedorderneedle')
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setSize(1800, 1000) })
  await page.keyboard.press('ControlOrMeta+Shift+f')
  const overlay = page.getByRole('dialog', { name: 'Workspace search' })
  const query = overlay.getByRole('textbox', { name: 'Search query' })
  await query.fill('bidipaintedorderneedle')
  await query.press('Enter')
  await expect(overlay.getByTestId('search-document')).toHaveCount(2, { timeout: 30_000 })
  const directory = overlay.getByTestId('search-document').filter({ hasText: 'agreement.txt' }).locator('.ws-directory')
  const rootRow = overlay.getByTestId('search-document').filter({ hasText: 'root-order.txt' })
  // DOM text alone cannot detect bidi reorder. Range geometry gives visual x order.
  const glyphs = async () => directory.evaluate(element => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    const chars: Array<{ char: string; left: number; right: number }> = []
    let node: Node | null
    while ((node = walker.nextNode())) {
      const text = node as Text
      for (let index = 0; index < text.length; index += 1) {
        const range = document.createRange()
        range.setStart(text, index)
        range.setEnd(text, index + 1)
        const rect = range.getClientRects()[0]
        chars.push({ char: text.data[index], left: rect.left, right: rect.right })
      }
    }
    const box = element.getBoundingClientRect()
    const style = getComputedStyle(element)
    return { chars, left: box.left, right: box.right, direction: style.direction, overflow: style.textOverflow }
  })
  for (const theme of ['dark-cold', 'dark-warm', 'clay-light', 'one-light']) {
    await page.evaluate(id => window.__cateE2E!.setTheme(id), theme)
    await directory.evaluate(element => { element.removeAttribute('style') })
    await expect(rootRow.locator('.ws-directory')).toHaveCount(0)
    const expanded = await glyphs()
    const paintedOrder = [...expanded.chars].sort((a, b) => a.left - b.left).map(glyph => glyph.char).join('')
    expect(paintedOrder.startsWith('/')).toBe(false)
    expect(paintedOrder).toBe(relativeDirectory)
    expect(expanded.chars.at(-1)!.right).toBeLessThanOrEqual(expanded.right + 1)
    // Force overflow on the actual result, then check which end is clipped.
    await directory.evaluate(element => { (element as HTMLElement).style.cssText = 'width:90px; max-width:90px; flex:none' })
    const clipped = await glyphs()
    expect(clipped.direction).toBe('rtl')
    expect(clipped.overflow).toBe('ellipsis')
    expect(clipped.chars[0].left).toBeLessThan(clipped.left)
    expect(clipped.chars.at(-1)!.left).toBeGreaterThan(clipped.left)
    expect(clipped.chars.at(-1)!.right).toBeLessThanOrEqual(clipped.right + 1)
  }
})
