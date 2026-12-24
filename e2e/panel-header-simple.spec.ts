// Panel Consistency — Editor and Terminal title controls, the PDF overlay, and the waiting outline on agent-owned Document and Editor windows — Phase 15b (REQ-025, REQ-026, REQ-029, REQ-016, REQ-004)
// Test Plan: panel-consistency §4.3.2, §4.5.5, §4.5.6, §4.5.9, §4.5.10
// The describe block uses the context fixture (fixtures/context-app.ts), one app per test.
// The T-E-049 tests use the team fixture (fixtures/team.ts, a held worker, so the title has
// a pause control) and a real `cooperate ask` about the window. The AUX-15b tests (Test Plan
// §4.5.10) keep the 15b design-gap fixes from coming back (Panel Consistency Design Gaps
// DGAP-035, DGAP-037), one generated test per theme. T-E-049 checks the waiting state on an owned window.
import { expect, test, type Locator } from '@playwright/test'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { launchTeamFixture } from './fixtures/team'
import { launchContextFixture, openFile, focusPanel, editorSelect, panelIdOfNode, type ContextFixture } from './fixtures/context-app'
import { bringNodeIntoView, seedTerminal } from './fixtures/electron-app'
import { cate, readyTerminal, runCate, runInCateTerminal } from './fixtures/workspace-cli-terminal'

const designThemes = ['dark-cold', 'dark-warm', 'clay-light', 'light-subtle', 'one-light'] as const
const twoPagePdf = () => readFileSync(path.resolve(__dirname, '../src/runtime/extract/fixtures/workspace-two-pages.pdf'))

/** The windows whose header icon glyphs DGAP-037 fixed, each opened by a person, with the header's icon buttons. */
const glyphWindows: { window: string; labels: string[]; open: (f: ContextFixture) => Promise<Locator> }[] = [
  {
    window: 'Editor',
    labels: ['Outline', 'Reload from disk', 'Search'],
    open: async f => {
      const opened = await openFile(f.page, f.file('docs/header.md', '# Header\nbody\n'), { x: 300, y: 180 })
      await bringNodeIntoView(f.page, opened.nodeId, { x: 320, y: 180 })
      return f.page.locator(`[data-node-id="${opened.nodeId}"] .dock-tab-bar`)
    },
  },
  {
    window: 'Terminal',
    labels: ['Search'],
    open: async f => {
      const nodeId = await readyTerminal(f.page, seedTerminal, { x: 360, y: 180 })
      await bringNodeIntoView(f.page, nodeId, { x: 320, y: 180 })
      return f.page.locator(`[data-node-id="${nodeId}"] .dock-tab-bar`)
    },
  },
]

test.describe('Window title controls and PDF overlay', () => {
  let fixture: ContextFixture

  test.beforeEach(async () => { fixture = await launchContextFixture() })

  test.afterEach(async () => { await fixture?.close() })

  test('T-E-021 the Editor title controls open the Outline, reloads from disk after the confirmation, and opens Monaco find',
    { annotation: { type: 'covers', description: 'T-I-055' } },
    async () => {
    const opened = await openFile(fixture.page, fixture.file('docs/header.md', '# Header\nbody\n'), { x: 300, y: 180 })
    await bringNodeIntoView(fixture.page, opened.nodeId, { x: 320, y: 180 })
    const panel = fixture.page.locator(`[data-panel-host="${opened.panelId}"]`)
    const header = fixture.page.locator(`[data-node-id="${opened.nodeId}"] .dock-tab-bar`)
    await expect(panel.locator('[data-panel-header]')).toHaveCount(0)
    await expect(panel.locator('[data-editor-toolbar]')).toHaveCount(0)

    await test.step('the Outline button opens the Outline', async () => {
      await header.getByRole('button', { name: 'Outline', exact: true }).click()
      await expect(header.getByRole('button', { name: 'Outline', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await expect.poll(() => fixture.page.evaluate(id => window.__cateE2E!.outlineForEditor(id), opened.panelId)).not.toBeNull()
    })

    await test.step('the Search button opens Monaco find', async () => {
      await header.getByRole('button', { name: 'Search', exact: true }).click()
      // Monaco's own find widget has no role or label; `.find-widget.visible` is its open state.
      await expect(panel.locator('.find-widget.visible')).toBeVisible()
      await fixture.page.keyboard.press('Escape')
    })

    await test.step('Reload from disk asks first, then drops the unsaved edit', async () => {
      await focusPanel(fixture.page, opened.panelId)
      await editorSelect(fixture.page, opened.panelId, { line: 1, column: 1 })
      await fixture.page.keyboard.type('changed ')
      await expect.poll(() => fixture.page.evaluate(id => window.__cateE2E!.editorText(id), opened.panelId)).toContain('changed ')
      await header.getByRole('button', { name: 'Reload from disk', exact: true }).click()
      const dialog = fixture.page.getByRole('alertdialog')
      await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
      await dialog.getByRole('button', { name: 'Reload', exact: true }).click()
      await expect(dialog).toHaveCount(0)
      await expect.poll(() => fixture.page.evaluate(id => window.__cateE2E!.editorText(id), opened.panelId)).toBe('# Header\nbody\n')
    })
  })

  test('T-E-022 cd updates the Terminal title tooltip, and the owner mark appears after an agent claims a terminal', async () => {
    const humanTerminal = await readyTerminal(fixture.page, seedTerminal, { x: 360, y: 180 })
    await bringNodeIntoView(fixture.page, humanTerminal, { x: 320, y: 180 })
    const panel = fixture.page.locator(`[data-node-id="${humanTerminal}"] [data-terminal-panel-id]`)
    const header = fixture.page.locator(`[data-node-id="${humanTerminal}"] .dock-tab-bar`)

    await test.step('cd in the person\'s terminal updates the header folder', async () => {
      await expect(header).toBeVisible()
      await expect(header.locator('[data-owner-dot]')).toHaveCount(0)
      // A fixed folder outside the fixture's temporary home shows its full path.
      await runInCateTerminal(fixture.page, humanTerminal, 'cd /usr/bin')
      await header.locator('[data-window-title] span.truncate').last().hover()
      await expect(fixture.page.getByRole('tooltip').filter({ hasText: '/usr/bin' })).toBeVisible()
    })

    await test.step('the header and its search sit outside the render box, with no old title row', async () => {
      await header.getByRole('button', { name: 'Search', exact: true }).click()
      await expect(panel.getByPlaceholder('Search terminal...')).toBeVisible()
      await expect(panel.locator('[data-terminal-render-box] [data-panel-header]')).toHaveCount(0)
      await expect(panel.locator('[data-terminal-title-row]')).toHaveCount(0)
      await expect(panel.getByText('Unclaimed', { exact: true })).toHaveCount(0)
    })

    await test.step('the terminal only the person used still shows no dot', async () => {
      await expect(header.locator('[data-owner-dot]')).toHaveCount(0)
    })

    await test.step('the agent claims its own terminal, and its header shows that agent\'s dot', async () => {
      const agentPanelId = await panelIdOfNode(fixture.page, fixture.terminal)
      // Claiming is idempotent; retry until main's panel registry knows the terminal.
      await expect(async () => {
        const claim = await runInCateTerminal(fixture.page, fixture.terminal, cate('panel', 'claim', agentPanelId))
        expect(claim.code, claim.output).toBe(0)
      }).toPass({ timeout: 10_000 })
      await bringNodeIntoView(fixture.page, fixture.terminal, { x: 320, y: 180 })
      await expect(fixture.page.locator(`[data-node-id="${fixture.terminal}"] [data-window-title] [data-owner-dot]`)).toHaveAttribute('aria-label', `Owner: ${fixture.actor.displayName}`)
    })
  })

  test('T-E-026 PDF page and zoom controls work in the floating overlay', async () => {
    const pdf = fixture.file('docs/header.pdf', twoPagePdf())
    const opened = await openFile(fixture.page, pdf, { x: 300, y: 180 })
    await bringNodeIntoView(fixture.page, opened.nodeId, { x: 320, y: 180 })
    const panel = fixture.page.locator(`[data-panel-host="${opened.panelId}"]`)
    await panel.locator('[data-pdf-controls-trigger]').hover()
    const header = panel.locator('[data-pdf-controls-overlay]')
    await expect(header.getByLabel('PDF pages', { exact: true })).toContainText('1 / 2')
    await header.getByRole('button', { name: 'Next page' }).click()
    await expect(header.getByLabel('PDF pages', { exact: true })).toContainText('2 / 2')
    // The page opens fitted to the window, at whatever zoom that takes; each zoom step is 25 points from there.
    const zoom = header.getByLabel('PDF zoom', { exact: true })
    await expect(zoom.getByRole('button', { name: 'Fit page' })).toHaveAttribute('aria-pressed', 'true')
    const fitted = Number((await zoom.textContent())?.match(/(\d+)%/)?.[1])
    await header.getByRole('button', { name: 'Zoom in' }).click()
    await expect(zoom).toContainText(`${fitted + 25}%`)
    await expect(zoom.getByRole('button', { name: 'Fit page' })).toHaveAttribute('aria-pressed', 'false')
    await header.getByRole('button', { name: 'Zoom out' }).click()
    await expect(zoom).toContainText(`${fitted}%`)
  })

  test('T-E-052 a PDF an agent opened shows that agent in the Document title', async () => {
    // Arrange: the fixture's agent terminal opens the PDF; nothing claims it.
    const pdf = fixture.file('docs/agent-header.pdf', twoPagePdf())
    const prefix = (await runCate(fixture.page, fixture.terminal, 'editor', 'open', pdf)).trim()
    expect(prefix).toMatch(/^[a-z0-9-]{8}$/i)
    await expect.poll(() => fixture.page.evaluate(id => window.__cateE2E!.nodes().some(node => node.panelId?.startsWith(id)), prefix)).toBe(true)
    const node = await fixture.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.panelId?.startsWith(id))!, prefix)
    await bringNodeIntoView(fixture.page, node.id, { x: 320, y: 180 })
    await focusPanel(fixture.page, node.panelId!)
    const header = fixture.page.locator(`[data-window-title="${node.panelId}"]`)
    await expect(fixture.page.locator(`[data-panel-host="${node.panelId}"] [data-pdf-controls-overlay]`).getByLabel('PDF pages', { exact: true })).toContainText('1 / 2')
    // Assert: within a second the header shows the agent's dot, and its card names the agent.
    await expect(header.locator('[data-owner-dot]')).toHaveAttribute('aria-label', `Owner: ${fixture.actor.displayName}`, { timeout: 1000 })
    await header.locator('[data-owner-dot]').click()
    await expect(fixture.page.getByRole('dialog', { name: 'Owner card' })).toContainText(fixture.actor.displayName)
  })

  for (const theme of designThemes) {
    test(`AUX-15b.01 the Editor's Reload confirmation wraps onto two lines inside its box in ${theme}`, async () => {
      await fixture.page.evaluate(id => window.__cateE2E!.setTheme(id), theme)
      const opened = await openFile(fixture.page, fixture.file('docs/header.md', '# Header\nbody\n'), { x: 300, y: 180 })
      await bringNodeIntoView(fixture.page, opened.nodeId, { x: 320, y: 180 })
      await focusPanel(fixture.page, opened.panelId)
      await editorSelect(fixture.page, opened.panelId, { line: 1, column: 1 })
      await fixture.page.keyboard.type('changed ')
      await expect.poll(() => fixture.page.evaluate(id => window.__cateE2E!.editorText(id), opened.panelId)).toContain('changed ')
      await fixture.page.locator(`[data-node-id="${opened.nodeId}"] .dock-tab-bar`).getByRole('button', { name: 'Reload from disk', exact: true }).click()
      const dialog = fixture.page.getByRole('alertdialog')
      await expect(dialog).toBeVisible()
      // DGAP-035: the sentence wraps (no overflow) onto two lines, and the box grows to hold it.
      await expect(dialog).toHaveCSS('white-space', 'normal')
      const text = await dialog.locator('p').evaluate((p: HTMLElement) => ({ width: p.clientWidth, scroll: p.scrollWidth, height: p.offsetHeight, line: parseFloat(getComputedStyle(p).lineHeight) }))
      expect(text.scroll).toBeLessThanOrEqual(text.width)
      expect(text.height).toBeCloseTo(text.line * 2, 0)
      expect((await dialog.boundingBox())!.height).toBeGreaterThan(80)
      await dialog.screenshot({ path: test.info().outputPath(`Editor-reload.${theme}.png`) })
    })
  }

  for (const { window: kind, labels, open } of glyphWindows) {
    for (const theme of designThemes) {
      test(`AUX-15b.02 the ${kind} title control glyphs are 13px in ${theme}`, async () => {
        await fixture.page.evaluate(id => window.__cateE2E!.setTheme(id), theme)
        const header = await open(fixture)
        await expect(header).toBeVisible()
        // DGAP-037: every icon in the header is drawn at 13px.
        for (const label of labels) {
          const svg = header.getByRole('button', { name: label, exact: true }).locator('svg')
          await expect(svg).toHaveCSS('width', '13px')
          await expect(svg).toHaveCSS('height', '13px')
        }
      })
    }
  }
})

let team: Awaited<ReturnType<typeof launchTeamFixture>> | undefined

test.afterEach(async () => { team?.release(); await team?.close(); team = undefined })

const hoverWindows: { kind: string; file: string; content: () => string | Buffer }[] = [
  { kind: 'Document', file: 'pdf', content: twoPagePdf },
  { kind: 'Editor', file: 'md', content: () => '# Hover\nbody\n' },
]

for (const { kind, file: extension, content } of hoverWindows) {
  test(`T-E-049 a waiting question keeps its outline on an agent-owned ${kind}, with owner and pause in the title strip`, async () => {
    const f = team = await launchTeamFixture('hold')
    const board = await f.create()
    const card = await f.add(board.id, 'Header layout task')
    await f.spawn(card.id, 'Layout worker')
    mkdirSync(path.join(f.workspace, 'docs'), { recursive: true })
    const file = path.join(f.workspace, `docs/hover.${extension}`)
    writeFileSync(file, content())
    const prefix = (await runCate(f.page, f.terminal, 'editor', 'open', file)).trim()
    await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.nodes().some(node => node.panelId?.startsWith(id)), prefix)).toBe(true)
    const node = await f.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.panelId?.startsWith(id))!, prefix)
    const asking = runInCateTerminal(f.page, f.terminal, cate('ask', 'Hover layout check', '--panel', node.panelId!), 100000)
    void asking.catch(() => undefined)
    await expect.poll(async () => JSON.stringify((await f.page.evaluate(() => window.electronAPI.interruptState())).pending), { timeout: 20_000 }).toContain('Hover layout check')
    await bringNodeIntoView(f.page, node.id, { x: 320, y: 180 })
    await focusPanel(f.page, node.panelId!)
    const title = f.page.locator(`[data-window-title="${node.panelId}"]`)
    for (const width of [638, 420]) {
      await f.page.evaluate(({ id, width }) => window.__cateE2E!.resizeNode(id, { width, height: 500 }), { id: node.id, width })
      await expect(title.locator('[data-owner-mark]')).toHaveCSS('width', '10px')
      await expect(title.getByRole('button', { name: 'Pause', exact: true })).toBeVisible()
      await expect(title).toHaveCSS('box-shadow', /inset/)
      await expect(title.locator('[data-panel-needs-input]')).toHaveCount(0)
    }
    const pending = await f.page.evaluate(() => window.electronAPI.interruptState())
    const request = pending.pending.find(item => item.surfaceId === node.panelId)!
    await f.page.evaluate(id => window.electronAPI.interruptClear({ id }), request.id)
    await asking
  })
}
