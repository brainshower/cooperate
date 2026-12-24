// Mermaid diagrams — rendering in the Markdown preview and agent chats: offline, source controls, themes, fit, untrusted input, streaming and gantt width — Phase: none, a smaller feature (REQ-001 – REQ-008)
// Test Plan: mermaid-diagrams §4.1
// Real Mermaid in the built app: an editor's Markdown preview and a seeded agent
// chat, on the canvas, in a dock tab and in a detached window. Each test has its
// own app and workspace (beforeEach / afterEach).
import { expect, test, type Page } from '@playwright/test'
import type { ElectronApplication } from 'playwright'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { detachToWindow, focusPanel, openFile, openPiGate } from './fixtures/context-app'
import { bringNodeIntoView, closeApp, launchApp } from './fixtures/electron-app'
import { makeTestTemp } from '../src/test/testTempFolder'

let fixture: { app: ElectronApplication; page: Page; workspace: string; userData: string; file: (name: string, content: string) => string }
const flowchart = 'flowchart TD\nAlpha --> Beta'
const fence = (source: string) => '```mermaid\n' + source + '\n```'
const host = (page: Page, panelId: string) => page.locator(`[data-panel-host="${panelId}"]`)

test.beforeEach(async () => {
  const userData = makeTestTemp('mermaid-user-')
  const workspace = realpathSync(makeTestTemp('mermaid-workspace-'))
  const { electronApp: app, mainWindow: page } = await launchApp({ userDataDir: userData, env: { PI_OFFLINE: '1' } })
  fixture = { app, page, workspace, userData, file: (name, content) => {
    const filePath = path.join(workspace, name)
    writeFileSync(filePath, content)
    return filePath
  } }
  const native = await app.browserWindow(page)
  await native.evaluate((win) => win.setBounds({ width: 1600, height: 1000 }))
  await native.dispose()
  await expect.poll(() => page.evaluate(() => window.electronAPI.runtimeLocalStatus()), { timeout: 60_000 }).toMatchObject({ phase: 'connected' })
  const opened = page.evaluate((root) => window.__cateE2E!.setWorkspaceRoot(root), workspace)
  await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 10_000 }).catch(() => undefined)
  expect(await opened).toBe(true)
})

test.afterEach(async () => {
  const current = fixture
  // A failed launch in the next beforeEach must not close this app twice.
  fixture = undefined as unknown as typeof fixture
  if (!current) return
  await closeApp(current.app)
  for (const folder of [current.workspace, current.userData]) rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

async function openPreview(content: string) {
  const editor = await openFile(fixture.page, fixture.file('mermaid.md', content), { x: 300, y: 180 })
  await bringNodeIntoView(fixture.page, editor.nodeId, { x: 320, y: 160 })
  await focusPanel(fixture.page, editor.panelId)
  await fixture.page.evaluate((id) => window.__cateE2E!.setMarkdownPreview(id, true), editor.panelId)
  await expect(host(fixture.page, editor.panelId).locator('[data-markdown-preview]')).toBeVisible()
  return editor
}

test('T-E-001 real flowchart, sequence and class diagrams render offline with source controls and theme changes', async () => {
  await fixture.page.evaluate(() => window.__cateE2E!.setTheme('dark-warm'))
  await fixture.page.context().setOffline(true)
  const { panelId } = await openPreview([
    '# Diagrams', fence(flowchart),
    fence('sequenceDiagram\nAlice->>Bob: Hello'),
    fence('classDiagram\nAnimal <|-- Duck'),
    fence('this is invalid'), 'The document still works.',
  ].join('\n\n'))
  const editor = host(fixture.page, panelId)
  const svg = editor.locator('[data-mermaid-diagram] svg')
  await expect(svg).toHaveCount(3, { timeout: 20_000 })
  await expect(editor.getByRole('alert')).toContainText('Unable to render')
  await expect(editor.locator('h1')).toHaveText('Diagrams')
  await expect(editor.locator('p')).toHaveText('The document still works.')
  const diagram = editor.locator('[data-mermaid-diagram]').first()
  await diagram.getByRole('button', { name: 'Show source' }).click()
  await expect(diagram.locator('pre')).toHaveText(flowchart)
  await diagram.getByRole('button', { name: 'Copy source' }).click()
  await expect(diagram.getByRole('button', { name: 'Copied' })).toBeVisible()
  expect(await fixture.app.evaluate(({ clipboard }) => clipboard.readText())).toBe(flowchart + '\n')
  await diagram.getByRole('button', { name: 'Hide source' }).click()
  await expect(diagram.locator('pre')).toHaveCount(0)

  const oldId = await svg.first().getAttribute('id')
  const oldColor = await svg.first().evaluate((element) => getComputedStyle(element.querySelector('.node rect')!).fill)
  await fixture.page.evaluate(() => window.__cateE2E!.setTheme('one-light'))
  await expect.poll(() => svg.first().getAttribute('id')).not.toBe(oldId)
  await expect(svg).toHaveCount(3)
  const lightColor = await svg.first().evaluate((element) => getComputedStyle(element.querySelector('.node rect')!).fill)
  expect(lightColor).not.toBe(oldColor)
  await expect(fixture.page.locator('[data-mermaid-render-container]')).toHaveCount(0)
  await expect(editor.locator('pre svg')).toHaveCount(0)
})

test('T-E-002 diagrams fit resized canvas panels, dock tabs and detached windows', async () => {
  const { panelId, nodeId } = await openPreview(fence(flowchart))
  const diagram = (page: Page) => host(page, panelId).locator('[data-mermaid-diagram]')
  /** Waits for the diagram to be drawn, then measures it and its block. */
  const widths = (page: Page) => test.step('the diagram is drawn', async () => {
    await expect(diagram(page).locator('svg')).toBeVisible({ timeout: 20_000 })
    return diagram(page).evaluate((element) => ({
      diagram: element.getBoundingClientRect().width,
      svg: element.querySelector('svg')!.getBoundingClientRect().width,
    }))
  }, { box: true })

  await test.step('in a canvas panel', async () => {
    const size = await widths(fixture.page)
    expect(size.svg).toBeGreaterThan(0)
    expect(size.svg).toBeLessThanOrEqual(size.diagram)
  })

  await test.step('in the canvas panel resized to 400 px', async () => {
    await fixture.page.evaluate((id) => window.__cateE2E!.resizeNode(id, { width: 400, height: 500 }), nodeId)
    const size = await widths(fixture.page)
    expect(size.svg).toBeGreaterThan(0)
    expect(size.svg).toBeLessThanOrEqual(size.diagram)
  })

  await test.step('in a dock tab', async () => {
    expect(await fixture.page.evaluate((id) => window.__cateE2E!.movePanelToZone(id, 'right'), panelId)).toBe(true)
    const size = await widths(fixture.page)
    expect(size.svg).toBeGreaterThan(0)
    expect(size.svg).toBeLessThanOrEqual(size.diagram)
  })

  await test.step('in a detached window', async () => {
    const detached = await detachToWindow(fixture.app, fixture.page, panelId)
    const size = await widths(detached)
    expect(size.svg).toBeGreaterThan(0)
    expect(size.svg).toBeLessThanOrEqual(size.diagram)
  })
})

test('T-E-003 untrusted labels and directives cannot enable HTML, clicks or override edge limits', async () => {
  const unsafe = `%%{init: {"securityLevel":"loose","htmlLabels":true,"flowchart":{"htmlLabels":true}}}%%
flowchart TD
Alpha["<img src=x onerror=alert(1)>"] --> Beta
click Alpha "javascript:alert(1)"`
  const excessive = '%%{init: {"maxEdges":1000,"suppressErrorRendering":false}}%%\nflowchart TD\n' +
    Array.from({ length: 501 }, (_, i) => `N${i} --> N${i + 1}`).join('\n')
  const { panelId } = await openPreview(fence(unsafe) + '\n\n' + fence(excessive))
  const editor = host(fixture.page, panelId)
  const diagram = editor.locator('[data-mermaid-diagram]').first()
  await expect(diagram.locator('svg')).toBeVisible({ timeout: 20_000 })
  await expect(diagram.locator('svg img, svg script, svg foreignObject, svg a')).toHaveCount(0)
  await expect(editor.getByRole('alert')).toHaveCount(1, { timeout: 20_000 })
  await expect(editor.locator('[data-mermaid-diagram]').nth(1).locator('pre')).toContainText('N500 --> N501')
  await expect(fixture.page.locator('[data-mermaid-render-container]')).toHaveCount(0)
})

test('T-E-004 an agent chat renders diagrams in completed messages and keeps them as later text streams', async () => {
  await openPiGate(fixture.app)
  const { panelId, nodeId, chatId } = await fixture.page.evaluate((text) => window.__cateE2E!.seedCateAgentChat(
    { x: 300, y: 180 }, [{ id: 'answer', type: 'assistant', text, streaming: true }],
  ), fence(flowchart))
  await bringNodeIntoView(fixture.page, nodeId, { x: 320, y: 160 })
  await focusPanel(fixture.page, panelId)
  const chat = host(fixture.page, panelId)
  await expect(chat.locator('pre code.language-mermaid')).toContainText('Alpha --> Beta')
  await expect(chat.locator('[data-mermaid-diagram]')).toHaveCount(0)
  await fixture.page.evaluate(({ id, text }) => window.__cateE2E!.setCateAgentChatMessages(id, [
    { id: 'answer', type: 'assistant', text, streaming: false },
  ]), { id: chatId, text: fence(flowchart) })
  const svg = chat.locator('[data-mermaid-diagram] svg')
  await expect(svg).toBeVisible({ timeout: 20_000 })
  const diagramId = await svg.getAttribute('id')
  await fixture.page.evaluate(({ id, text }) => window.__cateE2E!.setCateAgentChatMessages(id, [
    { id: 'answer', type: 'assistant', text, streaming: false },
    { id: 'later', type: 'assistant', text: 'More text is arriving', streaming: true },
  ]), { id: chatId, text: fence(flowchart) })
  await expect(chat).toContainText('More text is arriving')
  await expect(svg).toHaveAttribute('id', diagramId!)
})

// A phase-review timeline: 22 bars over
// ~57 days. Before cabc796e it rendered at ~0 width and was unreadable.
const phaseGantt = `gantt
  title Product development phases, 2026
  dateFormat YYYY-MM-DD
  axisFormat %m-%d
  section Foundations
  1 Reading & Search         :done, p1, 2026-08-16, 2026-08-25
  2 Actors & Ownership       :done, p2, 2026-08-24, 2026-09-07
  3 Attribution              :done, p3, 2026-09-07, 2026-09-12
  3b Pi Runtime              :done, p3b, 2026-09-11, 2026-09-13
  4 Ask Channel              :done, p4, 2026-09-12, 2026-09-14
  section Collaboration
  5 Multi-Agent Research     :done, p5, 2026-09-13, 2026-09-16
  5B Map Panel               :done, p5b, 2026-09-15, 2026-09-19
  6 Workspace Search         :done, p6, 2026-09-18, 2026-09-22
  7 Context Service          :done, p7, 2026-09-21, 2026-09-24
  8 Outline Panel            :done, p8, 2026-09-23, 2026-09-25
  9 Pi Agent Panel           :done, p9, 2026-09-25, 2026-09-29
  section Quality and interaction
  10 UI Performance (open)   :active, p10, 2026-09-28, 2026-09-30
  11 Voice Interface         :done, p11, 2026-09-29, 2026-10-01
  12 Agent Guidance          :done, p12, 2026-09-30, 2026-10-02
  13 Keyboard Navigation     :done, p13, 2026-10-01, 2026-10-03
  14 Window Relations        :done, p14, 2026-09-30, 2026-10-03
  15 Panel Consistency       :done, p15, 2026-10-02, 2026-10-06
  16 Workspace Skills        :done, p16, 2026-10-07, 2026-10-09
  section Smaller features
  Activity & error rows      :done, s1, 2026-10-06, 2026-10-08
  Sidebar switcher           :done, s2, 2026-10-08, 1d
  Perf profiling + optimise  :done, s3, 2026-10-09, 2026-10-11
  Name-change audit          :s4, 2026-10-12, 1d`

/** Layout numbers for a rendered gantt. Ratios between bounding rects are
 * independent of canvas zoom; clientWidth and viewBox are unscaled px. */
function ganttLayout(diagram: ReturnType<Page['locator']>) {
  return diagram.evaluate((element) => {
    const svg = element.querySelector('svg')!
    const bars = [...svg.querySelectorAll<SVGRectElement>('rect.task')]
    const left = Math.min(...bars.map((bar) => bar.x.baseVal.value))
    const right = Math.max(...bars.map((bar) => bar.x.baseVal.value + bar.width.baseVal.value))
    return {
      available: element.clientWidth - 24,
      viewBoxWidth: svg.viewBox.baseVal.width,
      fill: svg.getBoundingClientRect().width / (element.getBoundingClientRect().width - 24 * (element.getBoundingClientRect().width / element.clientWidth)),
      bars: bars.length,
      barSpan: (right - left) / svg.viewBox.baseVal.width,
    }
  })
}

async function expectGanttFills(diagram: ReturnType<Page['locator']>) {
  await expect(diagram.locator('svg rect.task').first()).toBeAttached({ timeout: 20_000 })
  await expect.poll(async () => {
    const layout = await ganttLayout(diagram)
    // Drawn for the panel's width (not ~0), shown at that width, and the
    // bars spread across the chart rather than bunched in a sliver.
    return layout.bars === 22
      && Math.abs(layout.viewBoxWidth - layout.available) <= layout.available * 0.1
      && layout.fill > 0.9 && layout.fill <= 1.01
      && layout.barSpan > 0.5
  }, { timeout: 10_000, message: 'gantt fills its panel' }).toBe(true)
  return ganttLayout(diagram)
}

test('T-E-005 gantt renders at the editor preview width and follows panel resizes', async () => {
  const { panelId, nodeId } = await openPreview([
    fence(phaseGantt),
    // Size-to-content types near gantt in style; they must still render and fit.
    fence('journey\ntitle Day\nsection Work\nCode: 5: Me\nReview: 3: Me'),
    fence('timeline\ntitle Phases\n2026-08 : Reading\n2026-09 : Agents\n2026-10 : Skills'),
    fence('xychart-beta\nx-axis [a, b, c]\ny-axis 0 --> 10\nbar [3, 7, 5]'),
    fence('quadrantChart\nx-axis Low --> High\ny-axis Low --> High\nA: [0.3, 0.6]'),
  ].join('\n\n'))
  const editor = host(fixture.page, panelId)
  await fixture.page.evaluate((id) => window.__cateE2E!.resizeNode(id, { width: 500, height: 900 }), nodeId)
  const gantt = editor.locator('[data-mermaid-diagram]').first()
  const narrow = await expectGanttFills(gantt)
  await test.info().attach('gantt-preview-narrow', { body: await gantt.screenshot(), contentType: 'image/png' })

  await expect(editor.locator('[data-mermaid-diagram] svg')).toHaveCount(5, { timeout: 20_000 })
  for (const diagram of await editor.locator('[data-mermaid-diagram]').all()) {
    const size = await diagram.evaluate((element) => ({
      diagram: element.getBoundingClientRect().width,
      svg: element.querySelector('svg')!.getBoundingClientRect().width,
    }))
    expect(size.svg).toBeGreaterThan(0)
    expect(size.svg).toBeLessThanOrEqual(size.diagram)
  }

  // Widening the panel re-draws the gantt at the new width instead of
  // leaving it capped at the old one. The preview column stops at max-w-3xl.
  await fixture.page.evaluate((id) => window.__cateE2E!.resizeNode(id, { width: 1300, height: 900 }), nodeId)
  const wide = await expectGanttFills(gantt)
  expect(wide.viewBoxWidth).toBeGreaterThan(narrow.viewBoxWidth + 200)
  await test.info().attach('gantt-preview-wide', { body: await gantt.screenshot(), contentType: 'image/png' })
})

test('T-E-006 gantt renders at the agent chat width', async () => {
  await openPiGate(fixture.app)
  const { panelId, nodeId } = await fixture.page.evaluate((text) => window.__cateE2E!.seedCateAgentChat(
    { x: 300, y: 180 }, [{ id: 'answer', type: 'assistant', text, streaming: false }],
  ), 'Here is the timeline:\n\n' + fence(phaseGantt))
  await bringNodeIntoView(fixture.page, nodeId, { x: 320, y: 160 })
  await focusPanel(fixture.page, panelId)
  const gantt = host(fixture.page, panelId).locator('[data-mermaid-diagram]')
  const layout = await expectGanttFills(gantt)
  expect(layout.available).toBeGreaterThan(200)
  await test.info().attach('gantt-chat', { body: await gantt.screenshot(), contentType: 'image/png' })
})
