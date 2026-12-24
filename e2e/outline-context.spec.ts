// Outline context captures — heading hierarchy, selected text and panel attribution in source and preview — Phase 8 (REQ-019–REQ-021, REQ-030–REQ-033).
// Test Plan: outline-panel §4
// The context fixture opens real files and uses the product capture shortcut after the user navigates via Outline.
import { openOutlineFromTitle, panelTitle } from './fixtures/window-tabs'
import { expect, test, type Page } from '@playwright/test'
import type { CaptureRecord, ContextLevel } from '../src/shared/contextCapture'
import {
  captureWithSymbols,
  editorSelect,
  focusPanel,
  kinds,
  launchContextFixture,
  leaf,
  openFile,
  pressAndCapture,
  type ContextFixture,
} from './fixtures/context-app'
import { bringNodeIntoView } from './fixtures/electron-app'

let fixture: ContextFixture

test.beforeEach(async () => { fixture = await launchContextFixture() })

test.afterEach(async () => { if (fixture) await fixture.close() })

function host(page: Page, panelId: string) {
  return page.locator(`[data-panel-host="${panelId}"]`)
}

async function openOutline(editorPanelId: string): Promise<string> {
  const nodeId = await fixture.page.evaluate((id) => window.__cateE2E!.nodeForPanel(id), editorPanelId)
  if (nodeId) await bringNodeIntoView(fixture.page, nodeId, { x: 320, y: 160 })
  await focusPanel(fixture.page, editorPanelId)
  await openOutlineFromTitle(fixture.app, host(fixture.page, editorPanelId))
  await expect.poll(() => fixture.page.evaluate((id) => window.__cateE2E!.outlineForEditor(id), editorPanelId)).not.toBeNull()
  return (await fixture.page.evaluate((id) => window.__cateE2E!.outlineForEditor(id), editorPanelId))!
}

async function setup(name: string, content = '# Root\nintro\n## Parent\nbody\n### Target\ntext\n## Sibling\n') {
  const file = fixture.file(name, content)
  const editor = await openFile(fixture.page, file, { x: 300, y: 180 })
  const outlineId = await openOutline(editor.panelId)
  const outline = host(fixture.page, outlineId).locator('[data-editor-outline]')
  await expect(outline).toBeVisible()
  return { file, editorId: editor.panelId, outlineId, outline, editor: host(fixture.page, editor.panelId) }
}

function levels(record: CaptureRecord): ContextLevel[] {
  return record.envelope.path.slice(1)
}

async function captureFromOutline(outlineId: string): Promise<CaptureRecord> {
  // The editor stays active during outline navigation. Do not
  // re-focus the canvas node here: that synthetic transition clears the DOM
  // selection the preview navigation deliberately created.
  await expect.poll(() => fixture.page.evaluate(() => window.__cateE2E!.activePanelId())).toBe(outlineId)
  return pressAndCapture(fixture.page)
}

async function enablePreview(editorId: string): Promise<void> {
  await fixture.page.evaluate((id) => window.__cateE2E!.setMarkdownPreview(id, true), editorId)
  await expect(host(fixture.page, editorId).locator('[data-markdown-preview]')).toBeVisible()
}

async function selectPreview(
  editorId: string,
  startSelector: string,
  endSelector = startSelector,
  backward = false,
): Promise<string> {
  // The plan cases name the gesture ("drag-selecting text in the preview by
  // hand"), so the selection is made with a real mouse drag — a scripted
  // Range would skip the hand-selectability the cases prove. The drag points
  // sit on the paragraphs' TEXT extents clamped to the preview's visible box,
  // not on the paragraph boxes: a box's right edge runs under floating
  // overlays, including the Context Capture readout on the preview's right
  // side after a capture. The text extent gives the drag a closer endpoint
  // while keeping the selection on the intended paragraph. Each end
  // overshoots the text by 2px so the range clamps to the full text.
  // Backward drags start at the range END and move back to START.
  const points = await fixture.page.evaluate(({ id, startQuery, endQuery }) => {
    const root = document.querySelector(`[data-panel-host="${CSS.escape(id)}"] [data-markdown-preview]`)!
    const startEl = root.querySelector(startQuery)!
    const endEl = root.querySelector(endQuery)!
    startEl.scrollIntoView({ block: 'nearest' })
    endEl.scrollIntoView({ block: 'nearest' })
    const container = root.getBoundingClientRect()
    const clamp = (rect: DOMRect) => ({
      left: Math.max(rect.left, container.left),
      right: Math.min(rect.right, container.right),
      top: Math.max(rect.top, container.top),
      bottom: Math.min(rect.bottom, container.bottom),
      height: Math.min(rect.bottom, container.bottom) - Math.max(rect.top, container.top),
    })
    const textRect = (el: Element) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      return clamp(range.getBoundingClientRect())
    }
    const s = textRect(startEl)
    const e = textRect(endEl)
    return {
      start: { x: s.left + 2, y: s.top + s.height / 2 },
      end: { x: e.right + 2, y: e.top + e.height / 2 },
    }
  }, { id: editorId, startQuery: startSelector, endQuery: endSelector })
  const from = backward ? points.end : points.start
  const to = backward ? points.start : points.end
  await fixture.page.mouse.move(from.x, from.y)
  await fixture.page.mouse.down()
  await fixture.page.mouse.move(to.x, to.y, { steps: 10 })
  await fixture.page.mouse.up()
  return fixture.page.evaluate(() => window.getSelection()?.toString() ?? '')
}

test('T-A-001 source Outline navigation captures file, heading chain, and target cursor', async () => {
  const { file, outlineId, outline } = await setup('accept-source-chain.md')
  await outline.getByRole('button', { name: 'Target' }).click()
  const record = await captureFromOutline(outlineId)
  expect(levels(record)).toEqual([
    { kind: 'file', id: file, label: 'accept-source-chain.md' },
    { kind: 'heading', id: null, label: 'Root', level: 1 },
    { kind: 'heading', id: null, label: 'Parent', level: 2 },
    { kind: 'heading', id: null, label: 'Target', level: 3 },
    { kind: 'cursor', id: null, label: 'L5:C1', position: { line: 5, column: 1 }, detail: { truncated: false } },
  ])
})

test('T-A-002 Outline navigation and direct source positioning produce deeply equal levels', async () => {
  const { editorId, outlineId, outline } = await setup('accept-source-equality.md')
  await outline.getByRole('button', { name: 'Target' }).click()
  const viaOutline = await captureFromOutline(outlineId)
  await editorSelect(fixture.page, editorId, { line: 5, column: 1 })
  await focusPanel(fixture.page, editorId)
  const direct = await pressAndCapture(fixture.page)
  expect(levels(viaOutline)).toEqual(levels(direct))
})

test('T-A-003 an H3 target preserves its H1/H2/H3 chain deepest-last', async () => {
  const { outlineId, outline } = await setup('accept-nested.md')
  await outline.getByRole('button', { name: 'Target' }).click()
  const record = await captureFromOutline(outlineId)
  expect(levels(record).filter((level) => level.kind === 'heading')).toEqual([
    { kind: 'heading', id: null, label: 'Root', level: 1 },
    { kind: 'heading', id: null, label: 'Parent', level: 2 },
    { kind: 'heading', id: null, label: 'Target', level: 3 },
  ])
})

test('T-A-004 a later shallower click does not retain stale deeper headings', async () => {
  const { outlineId, outline } = await setup('accept-no-stale.md')
  await outline.getByRole('button', { name: 'Target' }).click()
  expect(levels(await captureFromOutline(outlineId)).filter((level) => level.kind === 'heading').map((level) => level.label)).toEqual(['Root', 'Parent', 'Target'])
  await outline.getByRole('button', { name: 'Sibling' }).click()
  expect(levels(await captureFromOutline(outlineId)).filter((level) => level.kind === 'heading').map((level) => level.label)).toEqual(['Root', 'Sibling'])
})

test('T-A-005 preview Outline navigation captures the rendered heading selection and chain', async () => {
  const { editorId, outlineId, outline } = await setup('accept-preview-selection.md')
  await enablePreview(editorId)
  await outline.getByRole('button', { name: 'Target' }).click()
  const record = await captureFromOutline(outlineId)
  expect(kinds(record).slice(1)).toEqual(['file', 'heading', 'heading', 'heading', 'selection'])
  expect(leaf(record)).toMatchObject({ kind: 'selection', label: '(rendered selection)', detail: { text: 'Target' } })
})

// The preview's rendered heading nodes must survive an EditorPanel
// rerender, or the DOM selection an Outline click places on one is destroyed and
// the capture degrades to file-only — the exact loss REQ-030 exists to prevent.
// `renamePanel` is a real user action that mutates the workspace EditorPanel
// subscribes to (EditorPanel.tsx:326) without touching the document.
test('T-A-019 the preview selection survives an EditorPanel rerender before capture', async () => {
  const { editorId, outlineId, outline } = await setup('accept-preview-rerender.md')
  await enablePreview(editorId)
  await outline.getByRole('button', { name: 'Target' }).click()

  await fixture.page.evaluate((id) => window.__cateE2E!.renamePanel(id, 'Editor renamed'), outlineId)
  await expect.poll(() => fixture.page.evaluate(
    (id) => !!document.querySelector(`[data-dock-panel-id="${id}"]`), outlineId,
  )).toBe(true)

  const record = await captureFromOutline(outlineId)
  expect(kinds(record).slice(1)).toEqual(['file', 'heading', 'heading', 'heading', 'selection'])
  expect(leaf(record)).toMatchObject({ kind: 'selection', detail: { text: 'Target' } })
  expect(await fixture.page.evaluate(() => window.getSelection()?.toString())).toBe('Target')
})

test('T-A-006 preview Outline selection reports the unavailable source range', async () => {
  const { editorId, outlineId, outline } = await setup('accept-preview-range.md')
  await enablePreview(editorId)
  await outline.getByRole('button', { name: 'Target' }).click()
  expect(leaf(await captureFromOutline(outlineId))).toMatchObject({
    kind: 'selection', range: null, rangeUnavailable: 'preview-mode: sourcePos not enabled',
  })
})

test('T-A-007 a docked editor captures a preview selection from its outline', async () => {
  const file = fixture.file('accept-outline-focus.md', '# Root\n## Target\n')
  const { panelId } = await openFile(fixture.page, file, { x: 300, y: 180 })
  expect(await fixture.page.evaluate((id) => window.__cateE2E!.movePanelToZone(id, 'bottom'), panelId)).toBe(true)
  const outlineId = await openOutline(panelId)
  await enablePreview(panelId)
  await host(fixture.page, outlineId).locator('[data-editor-outline]').getByRole('button', { name: 'Target' }).click()
  const record = await captureFromOutline(outlineId)
  expect(await fixture.page.evaluate(() => window.__cateE2E!.activePanelId())).toBe(outlineId)
  expect(levels(record)).not.toEqual([])
  expect(kinds(record).slice(1)).toEqual(['file', 'heading', 'heading', 'selection'])
})

test('T-A-008 a canvas editor captures the heading chain after outline navigation', async () => {
  const { editorId, outlineId, outline } = await setup('accept-canvas-hop.md')
  expect(await fixture.page.evaluate((id) => window.__cateE2E!.nodeForPanel(id), outlineId)).toBe(
    await fixture.page.evaluate((id) => window.__cateE2E!.nodeForPanel(id), editorId),
  )
  await outline.getByRole('button', { name: 'Target' }).click()
  const record = await captureFromOutline(outlineId)
  expect(kinds(record).slice(1)).toEqual(['file', 'heading', 'heading', 'heading', 'cursor'])
  expect(record.envelope.rendering.location?.type).toBe('canvas')
})

test('T-A-009 preview navigation carries its heading cursor back to source capture', async () => {
  const { editorId, outline, editor } = await setup('accept-preview-source.md')
  await enablePreview(editorId)
  await outline.getByRole('button', { name: 'Target' }).click()
  await panelTitle(editor).getByRole('button', { name: 'Edit', exact: true }).click()
  await focusPanel(fixture.page, editorId)
  expect(levels(await pressAndCapture(fixture.page)).map((level) => level.label)).toEqual(['accept-preview-source.md', 'Root', 'Parent', 'Target', 'L5:C1'])
})

test('T-A-010 preview navigation creates a nonempty DOM selection', async () => {
  const { editorId, outlineId, outline } = await setup('accept-preview-dom-selection.md')
  await enablePreview(editorId)
  await outline.getByRole('button', { name: 'Target' }).click()
  await expect.poll(() => fixture.page.evaluate(() => window.getSelection()?.toString())).toBe('Target')
  const record = await captureFromOutline(outlineId)
  expect(leaf(record)).toMatchObject({ kind: 'selection', detail: { text: 'Target' } })
})

test('T-A-011 preview H5 and H6 rows each capture their complete heading chain', async () => {
  const { editorId, outlineId, outline } = await setup('accept-deep-preview.md', '# Root\n## Parent\n##### Fifth\n###### Sixth\n')
  await outline.getByRole('combobox', { name: 'Outline depth' }).selectOption('6')
  await enablePreview(editorId)
  for (const [name, expected] of [['Fifth', ['Root', 'Parent', 'Fifth']], ['Sixth', ['Root', 'Parent', 'Fifth', 'Sixth']]] as const) {
    await test.step(name, async () => {
      await outline.getByRole('button', { name }).click()
      const record = await captureFromOutline(outlineId)
      expect(levels(record).filter((level) => level.kind === 'heading').map((level) => level.label)).toEqual(expected)
    })
  }
})

test('T-A-012 rich preview heading text matches and captures link, code, and image alt text', async () => {
  const { editorId, outlineId, outline } = await setup('accept-rich-heading.md', '# Root\n## [Link](https://example.test) `code` ![diagram](missing.png)\n')
  await enablePreview(editorId)
  await outline.getByRole('button', { name: 'Link code diagram' }).click()
  const record = await captureFromOutline(outlineId)
  // The row's accessible name includes image alt text, proving lookup used the
  // rendered heading. A DOM Range serializes text nodes only, so the capture's
  // selected text (and heading label derived from it) excludes the image alt.
  expect(levels(record).filter((level) => level.kind === 'heading').map((level) => level.label)).toEqual(['Root', 'Link code'])
  expect(leaf(record).detail?.text).toBe('Link code')
})

test('T-A-013 a forward preview selection captures its start heading chain and exact text', async () => {
  const { editorId } = await setup('accept-forward-selection.md', '# Root\nintro\n## First\nalpha words\n## Second\nbeta words\n')
  await enablePreview(editorId)
  expect(await selectPreview(editorId, 'p:nth-of-type(2)')).toBe('alpha words')
  const record = await pressAndCapture(fixture.page)
  expect(levels(record).filter((level) => level.kind === 'heading').map((level) => level.label)).toEqual(['Root', 'First'])
  expect(leaf(record)).toMatchObject({ kind: 'selection', label: '(rendered selection)', detail: { text: 'alpha words' } })
})

test('T-A-014 a backward preview selection derives its chain from the normalized range start', async () => {
  const { editorId } = await setup('accept-backward-selection.md', '# Root\nintro\n## First\nalpha words\n## Second\nbeta words\n')
  await enablePreview(editorId)
  const selected = await selectPreview(editorId, 'p:nth-of-type(2)', 'p:nth-of-type(3)', true)
  expect(selected).toContain('alpha words')
  expect(selected).toContain('beta words')
  const record = await pressAndCapture(fixture.page)
  expect(levels(record).filter((level) => level.kind === 'heading').map((level) => level.label)).toEqual(['Root', 'First'])
  expect(leaf(record).detail?.text).toBe(selected)
})

test('T-A-015 a preview selection ending outside the preview is rejected', async () => {
  const { editorId, editor } = await setup('accept-cross-boundary.md', '# Root\n## First\nalpha words\n')
  await enablePreview(editorId)
  // Arrangement, not gesture: the plan case names the state ("a selection
  // starting inside … ending outside") and no gesture for making it, so the
  // cross-boundary Range is scripted directly rather than dragged.
  expect(await fixture.page.evaluate((id) => {
    const previewText = document.querySelector(`[data-panel-host="${CSS.escape(id)}"] [data-markdown-preview] p`)!.firstChild!
    const outside = document.querySelector(`[data-panel-host="${CSS.escape(id)}"] button[aria-label="Edit"]`)!
    const selection = window.getSelection()!
    selection.removeAllRanges()
    selection.setBaseAndExtent(previewText, 0, outside, 0)
    return selection.rangeCount === 1
  }, editorId)).toBe(true)
  await expect(panelTitle(editor).getByRole('button', { name: 'Edit', exact: true })).toBeVisible()
  const record = await pressAndCapture(fixture.page)
  expect(kinds(record).slice(1)).toEqual(['file'])
})

test('T-A-016 a TypeScript editor still captures Monaco symbols with its Outline open', async () => {
  const { editorId } = await setup('accept-symbols.ts', 'export function outer() {\n  const inner = () => {\n    return 1\n  }\n  return inner()\n}\n')
  await editorSelect(fixture.page, editorId, { line: 3, column: 5 })
  await focusPanel(fixture.page, editorId)
  const record = await captureWithSymbols(fixture.page, 'TypeScript with Outline open')
  expect(levels(record).filter((level) => level.kind === 'symbol').map((level) => level.label)).toEqual(['outer', 'inner'])
})

test('T-A-017 editor-focused source and preview captures are unchanged when an Outline opens', async () => {
  const file = fixture.file('accept-editor-unchanged.md', '# Root\nintro\n## Parent\nbody\n### Target\ntarget words\n')
  const { panelId: editorId } = await openFile(fixture.page, file, { x: 300, y: 180 })
  // Arrange the same selection in the fixture's third paragraph on both
  // sides of the comparison. T-A-013 and T-A-014 drive mouse selection.
  const selectTarget = () => fixture.page.evaluate(id => window.__cateE2E!.selectDom(
    `[data-panel-host="${CSS.escape(id)}"] [data-markdown-preview] p:nth-of-type(3)`,
  ), editorId)

  const before = await test.step('capture source and selected preview text before opening Outline', async () => {
    await focusPanel(fixture.page, editorId)
    await editorSelect(fixture.page, editorId, { line: 6, column: 1 })
    const source = await pressAndCapture(fixture.page)
    expect(leaf(source)).toMatchObject({ kind: 'cursor', position: { line: 6, column: 1 } })
    await enablePreview(editorId)
    await focusPanel(fixture.page, editorId)
    expect(await selectTarget()).toBe(true)
    const preview = await pressAndCapture(fixture.page)
    expect(leaf(preview)).toMatchObject({ kind: 'selection', detail: { text: 'target words' } })
    return { source, preview }
  })

  await test.step('open Outline and compare the same editor-focused captures', async () => {
    await openOutline(editorId)
    await fixture.page.evaluate((id) => window.__cateE2E!.setMarkdownPreview(id, false), editorId)
    await focusPanel(fixture.page, editorId)
    await editorSelect(fixture.page, editorId, { line: 6, column: 1 })
    expect(levels(await pressAndCapture(fixture.page))).toEqual(levels(before.source))

    await enablePreview(editorId)
    await focusPanel(fixture.page, editorId)
    expect(await selectTarget()).toBe(true)
    expect(levels(await pressAndCapture(fixture.page))).toEqual(levels(before.preview))
  })
})

test('T-A-018 a missing reader retains the editor file identity', async () => {
  const { editorId, outlineId } = await setup('accept-missing-reader.md')
  await focusPanel(fixture.page, outlineId)
  await fixture.page.evaluate((id) => window.__cateE2E!.unregisterEditorSelectionReader(id), editorId)
  const record = await captureFromOutline(outlineId)
  expect(levels(record)).toMatchObject([{ kind: 'file', label: 'accept-missing-reader.md', detail: { truncated: false } }])
})
