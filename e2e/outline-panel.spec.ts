// Outline — title-strip controls, pane geometry, source and preview navigation, state restoration and detach — Phase 8 (REQ-002–REQ-010, REQ-014, REQ-017–REQ-019, REQ-021–REQ-023, REQ-025, REQ-037, REQ-038).
// Test Plan: outline-panel §5
// The context fixture launches a fresh Electron app. Documents are seeded on disk, and the cases open Outline through the window title.
import { settleCamera } from './fixtures/camera'
import { openOutlineFromTitle, panelTitle } from './fixtures/window-tabs'
import { expect, test, type Page } from '@playwright/test'
import { rmSync } from 'node:fs'
import {
  launchContextFixture,
  openFile,
  editorSelect,
  focusPanel,
  relaunchContextFixture,
  type ContextFixture,
} from './fixtures/context-app'
import { bringNodeIntoView, closeApp } from './fixtures/electron-app'

let fixture: ContextFixture

test.beforeEach(async () => { fixture = await launchContextFixture() })

// Not fixture.close(): a restart case replaces fixture.app, and close() would
// only close the first instance.
test.afterEach(async () => {
  if (!fixture) return
  await closeApp(fixture.app)
  for (const folder of [fixture.userData, fixture.workspace]) rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

function editorHost(page: Page, panelId: string) {
  return page.locator(`[data-panel-host="${panelId}"]`)
}

function outlineHost(page: Page, panelId: string) {
  return page.locator(`[data-editor-outline="${panelId}"]`)
}

async function openOutline(page: Page, editorPanelId: string): Promise<string> {
  const nodeId = await page.evaluate((panelId) => window.__cateE2E!.nodeForPanel(panelId), editorPanelId)
  if (nodeId) await bringNodeIntoView(page, nodeId, { x: 320, y: 160 })
  await focusPanel(page, editorPanelId)
  await openOutlineFromTitle(fixture.app, editorHost(page, editorPanelId))
  await expect.poll(() => page.evaluate((panelId) => window.__cateE2E!.outlineForEditor(panelId), editorPanelId)).not.toBeNull()
  return (await page.evaluate((panelId) => window.__cateE2E!.outlineForEditor(panelId), editorPanelId))!
}

async function setupOutline(name: string, content: string) {
  const file = fixture.file(name, content)
  const { panelId } = await openFile(fixture.page, file, { x: 300, y: 180 })
  const outlineId = await openOutline(fixture.page, panelId)
  const outline = outlineHost(fixture.page, outlineId)
  await expect(outline).toBeVisible()
  return { panelId, outlineId, outline, editor: editorHost(fixture.page, panelId) }
}

const sourceDocument = '# Alpha\nintro\n## Match one\nbody\n### Match two\nbody\n##### Fifth\n###### Sixth\n'

test('AUX-outline-split-width headings open at one quarter width and remain resizable', async () => {
  const { page } = fixture
  const { panelId, outline, editor } = await setupOutline('outline-width.md', sourceDocument)
  await page.evaluate(id => {
    const h = window.__cateE2E!
    h.resizeNode(h.nodeForPanel(id)!, { width: 920, height: 500 })
    h.setZoom(0.8, true)
  }, panelId)
  await bringNodeIntoView(page, (await page.evaluate(id => window.__cateE2E!.nodeForPanel(id), panelId))!, { x: 100, y: 100 })
  const divider = editor.getByRole('separator', { name: 'Resize Outline' })
  await expect.poll(async () => (await outline.boundingBox())!.width / (await editor.boundingBox())!.width).toBeCloseTo(0.25, 2)
  const initial = (await outline.boundingBox())!.width
  const box = (await divider.boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + 60)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 - 40, box.y + 60, { steps: 4 })
  await page.mouse.up()
  await expect.poll(async () => (await outline.boundingBox())!.width).toBeCloseTo(initial + 40, 0)
  const resized = await divider.getAttribute('aria-valuenow')
  await page.evaluate(() => window.__cateE2E!.saveAndReloadWorkspace())
  await expect(outline).toBeVisible()
  await expect(divider).toHaveAttribute('aria-valuenow', resized!)
  await focusPanel(page, panelId)
  await panelTitle(editor).getByRole('button', { name: 'Outline', exact: true }).click()
  await expect(outline).toHaveCount(0)
  await openOutline(page, panelId)
  await expect(divider).toHaveAttribute('aria-valuenow', resized!)
  await divider.dblclick()
  await expect.poll(async () => (await outline.boundingBox())!.width / (await editor.boundingBox())!.width).toBeCloseTo(0.25, 2)
})

test('AUX-editor-title-layout editor actions stay above source and preview content in a narrow panel, and a dirty reload asks before discarding', async () => {
  const file = fixture.file('editor-toolbar-layout.md', sourceDocument)
  const { panelId, nodeId } = await openFile(fixture.page, file, { x: 300, y: 180 })
  const editor = editorHost(fixture.page, panelId)
  const toolbar = panelTitle(editor)
  await bringNodeIntoView(fixture.page, nodeId, { x: 320, y: 160 })
  await fixture.page.evaluate(id => {
    const harness = window.__cateE2E!
    const height = harness.nodes().find(node => node.id === id)!.size.height
    harness.resizeNode(id, { width: 460, height })
  }, nodeId)
  await expect(toolbar.getByRole('button', { name: 'Reload from disk' })).toBeVisible()
  await expect(toolbar.getByRole('button', { name: 'Outline' })).toBeVisible()
  await expect(toolbar.getByRole('button', { name: 'Preview', exact: true })).toBeVisible()

  const source = editor.locator('.monaco-editor')
  await expect(source).toBeVisible()
  expect((await toolbar.boundingBox())!.y + (await toolbar.boundingBox())!.height)
    .toBeLessThanOrEqual((await source.boundingBox())!.y)
  expect(await toolbar.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)

  await toolbar.getByRole('button', { name: 'Preview', exact: true }).click()
  const preview = editor.locator('[data-markdown-preview]')
  await expect(preview).toBeVisible()
  expect((await toolbar.boundingBox())!.y + (await toolbar.boundingBox())!.height)
    .toBeLessThanOrEqual((await preview.boundingBox())!.y)

  await toolbar.getByRole('button', { name: 'Edit', exact: true }).click()
  await focusPanel(fixture.page, panelId)
  await editorSelect(fixture.page, panelId, { line: 1, column: 1 })
  await fixture.page.keyboard.type('changed ')
  await toolbar.getByRole('button', { name: 'Reload from disk' }).click()
  const dialog = fixture.page.getByRole('alertdialog', { name: 'Reload from disk?' })
  await expect(dialog).toBeVisible()
  await expect(dialog).toBeInViewport()
  expect((await dialog.boundingBox())!.y).toBeGreaterThanOrEqual((await toolbar.boundingBox())!.y)
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
})

test('AUX-editor-title-hosts editor toolbar clears content when docked, outlined, and detached', async () => {
  const file = fixture.file('editor-toolbar-hosts.md', sourceDocument)
  const { panelId } = await openFile(fixture.page, file, { x: 300, y: 180 })
  expect(await fixture.page.evaluate((id) => window.__cateE2E!.movePanelToZone(id, 'bottom'), panelId)).toBe(true)

  async function expectClear(page: Page) {
    const editor = editorHost(page, panelId)
    const toolbarBox = (await panelTitle(editor).boundingBox())!
    const sourceBox = (await editor.locator('.monaco-editor').boundingBox())!
    expect(toolbarBox.y + toolbarBox.height).toBeLessThanOrEqual(sourceBox.y)
  }

  await expectClear(fixture.page)
  await openOutline(fixture.page, panelId)
  await expectClear(fixture.page)

  const opened = fixture.app.waitForEvent('window', { timeout: 15_000 })
  expect(await fixture.page.evaluate((id) => window.__cateE2E!.detachPanel(id), panelId)).toBe(true)
  const detached = await opened
  await detached.waitForFunction(() => window.__cateE2E?.ready === true)
  await expect(editorHost(detached, panelId)).toBeVisible()
  await expectClear(detached)
})

for (const restored of [false, true]) {
  test(`AUX-outline-cold toolbar opens an Outline on a ${restored ? 'restored' : 'fresh'} editor without pre-warming`, async () => {
    const file = fixture.file('outline-cold.md', sourceDocument)
    const { panelId } = await openFile(fixture.page, file, { x: 300, y: 180 })
    // eslint-disable-next-line playwright/no-conditional-in-test -- fixture branch, constant per generated test: the restored variant relaunches the app, the fresh variant does not
    if (restored) {
      await fixture.page.evaluate(() => window.__cateE2E!.saveAndReloadWorkspace())
      const restarted = await relaunchContextFixture(fixture)
      fixture.app = restarted.app
      fixture.page = restarted.page
    }
    const button = panelTitle(editorHost(fixture.page, panelId)).getByRole('button', { name: 'Outline' })
    await expect(button).toBeVisible()
    await settleCamera(fixture.page)
    // Use the same screen position a person clicks. If the node's overlay
    // receives the first press, press again after it focuses.
    const box = (await button.boundingBox())!
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    const overlayAt = () => fixture.page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.hasAttribute('data-unfocused-overlay') ?? false, point)
    const overlayTakesPress = await overlayAt()
    await fixture.page.mouse.click(point.x, point.y)
    // eslint-disable-next-line playwright/no-conditional-in-test -- state-dependent UI: the unfocused node's overlay may or may not take the first press; press again once it has focused
    if (overlayTakesPress) {
      // That press focused the node; the next one reaches the toggle.
      // eslint-disable-next-line playwright/no-conditional-expect -- within the overlay branch: the poll waits for the overlay to release focus before the second press
      await expect.poll(overlayAt).toBe(false)
      await fixture.page.mouse.click(point.x, point.y)
    }
    await expect(button).toHaveAttribute('aria-pressed', 'true')
    const outlineId = await fixture.page.evaluate((id) => window.__cateE2E!.outlineForEditor(id), panelId)
    expect(outlineId).not.toBeNull()
    await expect(outlineHost(fixture.page, outlineId!).getByText('Alpha', { exact: true })).toBeVisible()
    const editorBox = (await editorHost(fixture.page, panelId).boundingBox())!
    const outlineBox = (await outlineHost(fixture.page, outlineId!).boundingBox())!
    expect(outlineBox.x + outlineBox.width).toBeCloseTo(editorBox.x + editorBox.width, 0)
  })
}

test('T-E-003 the real toolbar opens an Outline populated from the document', async () => {
  const { outline } = await setupOutline('outline-open.md', sourceDocument)
  await expect(outline.getByText('Alpha', { exact: true })).toBeVisible()
  await expect(outline.getByText('Match one', { exact: true })).toBeVisible()
})

test('T-E-004 a workspace-docked Outline is inside the right edge of its editor', async () => {
  const file = fixture.file('outline-docked-placement.md', sourceDocument)
  const { panelId } = await openFile(fixture.page, file, { x: 300, y: 180 })
  expect(await fixture.page.evaluate((id) => window.__cateE2E!.movePanelToZone(id, 'bottom'), panelId)).toBe(true)
  const outlineId = await openOutline(fixture.page, panelId)
  const editorBox = await editorHost(fixture.page, panelId).boundingBox()
  const outlineBox = await outlineHost(fixture.page, outlineId).boundingBox()
  expect(editorBox).not.toBeNull()
  expect(outlineBox).not.toBeNull()
  expect(outlineBox!.x + outlineBox!.width).toBeCloseTo(editorBox!.x + editorBox!.width, 0)
})

test('T-E-005 a canvas Outline is inside the right edge of its editor', async () => {
  const { panelId, outlineId } = await setupOutline('outline-canvas.md', sourceDocument)
  const editorNode = await fixture.page.evaluate((id) => window.__cateE2E!.nodeForPanel(id), panelId)
  expect(await fixture.page.evaluate((id) => window.__cateE2E!.nodeForPanel(id), outlineId)).toBe(editorNode)
  expect(editorNode).not.toBeNull()
  const editorBox = await editorHost(fixture.page, panelId).boundingBox()
  const outlineBox = await outlineHost(fixture.page, outlineId).boundingBox()
  expect(editorBox).not.toBeNull()
  expect(outlineBox).not.toBeNull()
  expect(outlineBox!.x + outlineBox!.width).toBeCloseTo(editorBox!.x + editorBox!.width, 0)
})

test('T-E-006 clicking the toolbar toggle again closes the Outline', async () => {
  const { outlineId, editor } = await setupOutline('outline-toggle.md', sourceDocument)
  await panelTitle(editor).getByRole('button', { name: 'Outline' }).click()
  await expect(outlineHost(fixture.page, outlineId)).toHaveCount(0)
  expect(await fixture.page.evaluate((id) => window.__cateE2E!.outlineForEditor(id), outlineId)).toBeNull()
})

test('T-E-007 the toolbar toggle exposes its active pressed state', async () => {
  const { editor } = await setupOutline('outline-pressed.md', sourceDocument)
  await expect(panelTitle(editor).getByRole('button', { name: 'Outline' })).toHaveAttribute('aria-pressed', 'true')
})

test('T-E-008 clicking a heading moves the real Monaco cursor', async () => {
  const { panelId, outline } = await setupOutline('outline-source-nav.md', sourceDocument)
  await outline.getByRole('combobox', { name: 'Outline depth' }).selectOption('6')
  await outline.getByRole('button', { name: 'Match two' }).click()
  await expect.poll(() => fixture.page.evaluate((id) => window.__cateE2E!.editorPosition(id), panelId)).toEqual({ line: 5, column: 1 })
})

test('T-E-009 source navigation flashes the target line and clears the decoration', async () => {
  const { outline, editor } = await setupOutline('outline-source-flash.md', sourceDocument)
  await outline.getByRole('button', { name: 'Match two' }).click()
  await expect(editor.locator('.cate-outline-target-line')).toHaveCount(1)
  await expect(editor.locator('.cate-outline-target-line')).toHaveCount(0, { timeout: 3_500 })
})

test('T-E-010 preview navigation selects and flashes the rendered heading', async () => {
  const { panelId, outline, editor } = await setupOutline('outline-preview-nav.md', sourceDocument)
  await outline.getByRole('combobox', { name: 'Outline depth' }).selectOption('6')
  await panelTitle(editor).getByRole('button', { name: 'Preview', exact: true }).click()
  await expect(editor.locator('[data-markdown-preview]')).toBeVisible()
  await outline.getByRole('button', { name: 'Sixth' }).click()
  await expect(editor.locator('[data-markdown-preview] h6.cate-preview-target-heading')).toHaveCount(1)
  await expect.poll(() => fixture.page.evaluate(() => window.getSelection()?.toString())).toContain('Sixth')
  await expect.poll(() => fixture.page.evaluate((id) => window.__cateE2E!.editorPosition(id), panelId)).toEqual({ line: 8, column: 1 })
})

test('T-E-011 search Enter walks each match and wraps', async () => {
  const { panelId, outline } = await setupOutline('outline-search.md', sourceDocument)
  const search = outline.getByRole('textbox', { name: 'Search outline' })
  await search.fill('match')
  await search.press('Enter')
  await expect.poll(() => fixture.page.evaluate((id) => window.__cateE2E!.editorPosition(id), panelId)).toEqual({ line: 3, column: 1 })
  await search.press('Enter')
  await expect.poll(() => fixture.page.evaluate((id) => window.__cateE2E!.editorPosition(id), panelId)).toEqual({ line: 5, column: 1 })
  await search.press('Enter')
  await expect.poll(() => fixture.page.evaluate((id) => window.__cateE2E!.editorPosition(id), panelId)).toEqual({ line: 3, column: 1 })
})

test('T-E-012 live editing updates headings after the debounce', async () => {
  const { panelId, outline } = await setupOutline('outline-live-edit.md', '# Before\n')
  expect(await fixture.page.evaluate(({ id, value }) => window.__cateE2E!.editorSetValue(id, value), { id: panelId, value: '# Before\n## After\n' })).toBe(true)
  await expect(outline.getByText('After', { exact: true })).toBeVisible()
})

test('T-E-013 a TypeScript Outline lists code section markers', async () => {
  const { outline } = await setupOutline('outline-sections.ts', '// Public API\nexport const value = 1\n  // Details\n')
  await expect(outline.getByText('Public API', { exact: true })).toBeVisible()
  await expect(outline.getByText('Details', { exact: true })).toBeVisible()
})

test('T-E-014 fenced markdown pseudo-headings are excluded', async () => {
  const { outline } = await setupOutline('outline-fence.md', '# Real\n```md\n# not a heading\n```\n## Also real\n')
  await expect(outline.getByText('Real', { exact: true })).toBeVisible()
  await expect(outline.getByText('not a heading', { exact: true })).toHaveCount(0)
  await expect(outline.getByText('Also real', { exact: true })).toBeVisible()
})

test('T-E-023 session restore keeps the outline inside the original editor', async () => {
  const file = fixture.file('outline-session.md', '# Restored\n\n## Still bound\n')
  const { panelId } = await openFile(fixture.page, file, { x: 300, y: 180 })
  const outlineId = await openOutline(fixture.page, panelId)
  const editorNodeId = await fixture.page.evaluate((id) => window.__cateE2E!.nodeForPanel(id), panelId)
  expect(await fixture.page.evaluate((id) => window.__cateE2E!.nodeForPanel(id), outlineId)).toBe(editorNodeId)

  await fixture.page.evaluate(() => window.__cateE2E!.saveAndReloadWorkspace())

  await expect.poll(() => fixture.page.evaluate((id) => window.__cateE2E!.outlineForEditor(id), panelId)).toBe(outlineId)
  await expect(editorHost(fixture.page, panelId)).toBeVisible()
  await expect(outlineHost(fixture.page, outlineId)).toBeVisible()
  expect(await fixture.page.evaluate((id) => window.__cateE2E!.nodeForPanel(id), panelId)).toBe(editorNodeId)
  expect(await fixture.page.evaluate((id) => window.__cateE2E!.nodeForPanel(id), outlineId)).toBe(editorNodeId)

  const editorBox = await editorHost(fixture.page, panelId).boundingBox()
  const outlineBox = await outlineHost(fixture.page, outlineId).boundingBox()
  expect(editorBox).not.toBeNull()
  expect(outlineBox).not.toBeNull()
  expect(outlineBox!.x + outlineBox!.width).toBeCloseTo(editorBox!.x + editorBox!.width, 0)
})

function longPreviewDocument() {
  const filler = Array.from({ length: 200 }, (_, index) => `paragraph ${index}`).join('\n\n')
  return [
    '# Root',
    '## Parent',
    '### Deep target',
    'text',
    '##### Fifth',
    '###### Link `code` ![image alt](missing.png)',
    filler,
    '## Bottom section',
    Array.from({ length: 30 }, (_, index) => `bottom tail ${index}`).join('\n\n'),
  ].join('\n')
}

test('T-E-027 preview H5 and H6 use the specified computed styles', async () => {
  const { outline, editor } = await setupOutline('outline-preview-styles.md', longPreviewDocument())
  await outline.getByRole('combobox', { name: 'Outline depth' }).selectOption('6')
  await panelTitle(editor).getByRole('button', { name: 'Preview', exact: true }).click()
  // All preview headings share text-primary (markdownPreviewComponents.tsx); the
  // document has no H4, so H3 'Deep target' is the reference colour.
  const reference = await editor.locator('[data-markdown-preview] h3').evaluate((element) => getComputedStyle(element).color)
  for (const [level, fontSize] of [['h5', '13px'], ['h6', '12px']] as const) {
    const style = await editor.locator(`[data-markdown-preview] ${level}`).evaluate((element) => {
      const computed = getComputedStyle(element)
      return { fontSize: computed.fontSize, color: computed.color }
    })
    expect(style.fontSize).toBe(fontSize)
    expect(style.color).toBe(reference)
  }
})

test('T-E-028 preview retains the complete H1-H6 depth selector', async () => {
  const { outline, editor } = await setupOutline('outline-preview-depth.md', longPreviewDocument())
  await panelTitle(editor).getByRole('button', { name: 'Preview', exact: true }).click()
  await expect(editor.locator('[data-markdown-preview]')).toBeVisible()
  await expect(outline.getByRole('combobox', { name: 'Outline depth' }).locator('option')).toHaveText(['H1-H2', 'H1-H3', 'H1-H4', 'H1-H5', 'H1-H6'])
})

test('T-E-029 source-to-preview carries the nearest caret heading', async () => {
  const content = longPreviewDocument()
  const bottomLine = content.split('\n').findIndex((line) => line === '## Bottom section') + 1
  const { panelId, editor } = await setupOutline('outline-source-preview.md', content)
  await editorSelect(fixture.page, panelId, { line: bottomLine, column: 1 })
  await panelTitle(editor).getByRole('button', { name: 'Preview', exact: true }).click()
  // The carry scrolls the preview to the caret's heading (EditorPanel.tsx:874-878);
  // wait for that heading to reach the container top, as T-E-030 waits for its scroll.
  await expect.poll(() => fixture.page.evaluate(({ host, text }) => {
    const container = document.querySelector(`${host} [data-markdown-preview]`)
    if (!container) return Infinity
    const target = Array.from(container.querySelectorAll('h2')).find((heading) => heading.textContent?.trim() === text)
    return target ? Math.abs(target.getBoundingClientRect().top - container.getBoundingClientRect().top) : Infinity
  }, { host: `[data-panel-host="${panelId}"]`, text: 'Bottom section' })).toBeLessThanOrEqual(4)
})

test('T-E-030 preview Outline navigation carries its line back to source', async () => {
  const { panelId, outline, editor } = await setupOutline('outline-preview-source.md', longPreviewDocument())
  await outline.getByRole('combobox', { name: 'Outline depth' }).selectOption('6')
  await panelTitle(editor).getByRole('button', { name: 'Preview', exact: true }).click()
  await outline.getByRole('button', { name: /Link code image alt/ }).click()
  // Navigation scrolls smoothly. Source deliberately carries the viewport's
  // current heading, so wait until navigation reaches the requested heading.
  await expect.poll(() => editor.locator('[data-markdown-preview]').evaluate(container => {
    const target = container.querySelector('.cate-preview-target-heading')
    return target ? Math.abs(target.getBoundingClientRect().top - container.getBoundingClientRect().top) : Infinity
  })).toBeLessThanOrEqual(4)
  await panelTitle(editor).getByRole('button', { name: 'Edit', exact: true }).click()
  await expect.poll(() => fixture.page.evaluate((id) => window.__cateE2E!.editorPosition(id), panelId)).toEqual({ line: 6, column: 1 })
})

test('T-E-039 scrolled preview carry-back lands on the viewport section', async () => {
  const content = longPreviewDocument().replace('## Bottom section', '## snake_case_name')
  const bottomLine = content.split('\n').findIndex((line) => line === '## snake_case_name') + 1
  const { panelId, editor } = await setupOutline('outline-scroll-carry.md', content)
  await panelTitle(editor).getByRole('button', { name: 'Preview', exact: true }).click()
  const previewContainer = editor.locator('[data-markdown-preview]')
  await expect(previewContainer).toBeVisible()
  await expect(previewContainer).toContainText('bottom tail 29')
  await previewContainer.evaluate((element) => { element.scrollTop = element.scrollHeight })
  await expect.poll(() => previewContainer.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
  await panelTitle(editor).getByRole('button', { name: 'Edit', exact: true }).click()
  await expect.poll(() => fixture.page.evaluate((id) => window.__cateE2E!.editorPosition(id), panelId)).toEqual({ line: bottomLine, column: 1 })
})

test('T-E-040 preview carry-back is unchanged with the pointer outside', async () => {
  const content = longPreviewDocument()
  const bottomLine = content.split('\n').findIndex((line) => line === '## Bottom section') + 1
  const { panelId, editor } = await setupOutline('outline-pointer-carry.md', content)
  await panelTitle(editor).getByRole('button', { name: 'Preview', exact: true }).click()
  const previewContainer = editor.locator('[data-markdown-preview]')
  await expect(previewContainer).toBeVisible()
  await expect(previewContainer).toContainText('bottom tail 29')
  await previewContainer.evaluate((element) => { element.scrollTop = element.scrollHeight })
  await expect.poll(() => previewContainer.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
  await fixture.page.mouse.move(1, 1)
  await panelTitle(editor).getByRole('button', { name: 'Edit', exact: true }).click()
  await expect.poll(() => fixture.page.evaluate((id) => window.__cateE2E!.editorPosition(id), panelId)).toEqual({ line: bottomLine, column: 1 })
})

test('T-E-041 source-preview-source round trip preserves the original section', async () => {
  const { panelId, editor } = await setupOutline('outline-round-trip.md', longPreviewDocument())
  // Start one line BELOW the heading: the source carry scrolls to Deep target
  // (last heading <= 4), so the preview carry must move the cursor 4 -> 3.
  await editorSelect(fixture.page, panelId, { line: 4, column: 1 })
  await panelTitle(editor).getByRole('button', { name: 'Preview', exact: true }).click()
  // Wait for the source->preview carry to bring Deep target to the container top
  // before clicking Edit: the preview->source carry reads the heading at the top
  // (EditorPanel.tsx:430), so clicking back before the scroll lands reads the wrong one.
  await expect.poll(() => fixture.page.evaluate(({ host, text }) => {
    const container = document.querySelector(`${host} [data-markdown-preview]`)
    if (!container) return Infinity
    const target = Array.from(container.querySelectorAll('h3')).find((heading) => heading.textContent?.trim() === text)
    return target ? Math.abs(target.getBoundingClientRect().top - container.getBoundingClientRect().top) : Infinity
  }, { host: `[data-panel-host="${panelId}"]`, text: 'Deep target' })).toBeLessThanOrEqual(4)
  await panelTitle(editor).getByRole('button', { name: 'Edit', exact: true }).click()
  await expect.poll(() => fixture.page.evaluate((id) => window.__cateE2E!.editorPosition(id), panelId)).toEqual({ line: 3, column: 1 })
})

async function detachEditorWithOutline(name: string) {
  const { panelId, outlineId } = await setupOutline(name, '# One\n\n## Two\n')
  const opened = fixture.app.waitForEvent('window', { timeout: 15_000 })
  expect(await fixture.page.evaluate((id) => window.__cateE2E!.detachPanel(id), panelId)).toBe(true)
  const detached = await opened
  await detached.waitForFunction(() => window.__cateE2E?.ready === true)
  return { panelId, outlineId, detached }
}

test('T-E-015 closing a docked editor removes its embedded Outline', async () => {
  const file = fixture.file('outline-dock-close.md', '# One\n## Two\n')
  const { panelId } = await openFile(fixture.page, file, { x: 300, y: 180 })
  expect(await fixture.page.evaluate((id) => window.__cateE2E!.movePanelToZone(id, 'bottom'), panelId)).toBe(true)
  const outlineId = await openOutline(fixture.page, panelId)
  await fixture.page.evaluate((id) => window.__cateE2E!.closePanel(id), panelId)
  expect(await fixture.page.evaluate((id) => window.__cateE2E!.panelExists(id), panelId)).toBe(false)
  expect(await fixture.page.evaluate((id) => window.__cateE2E!.outlineForEditor(id), outlineId)).toBeNull()
  await expect(fixture.page.locator(`[data-editor-outline="${outlineId}"]`)).toHaveCount(0)
  await expect(fixture.page.locator(`[data-panel-host="${panelId}"]`)).toHaveCount(0)
})

test('T-E-016 closing a canvas editor removes its embedded Outline', async () => {
  const { panelId, outlineId } = await setupOutline('outline-canvas-close.md', '# One\n## Two\n')
  await fixture.page.evaluate((id) => window.__cateE2E!.closePanel(id), panelId)
  expect(await fixture.page.evaluate((id) => window.__cateE2E!.outlineForEditor(id), outlineId)).toBeNull()
  await expect(fixture.page.locator(`[data-editor-outline="${outlineId}"]`)).toHaveCount(0)
})

test('T-E-017 the outline has no independent tab or window controls', async () => {
  const { editor, outline } = await setupOutline('outline-menu.md', sourceDocument)
  await expect(outline.getByRole('heading', { name: 'Outline' })).toBeVisible()
  await expect(panelTitle(editor).locator('[data-dock-panel-id]')).toHaveCount(1)
  await expect(outline.locator('[data-window-button], [data-dock-panel-id]')).toHaveCount(0)
})

test('T-E-018 dragging the outline heading past the window edge keeps it inside the editor', async () => {
  const { editor, outline } = await setupOutline('outline-drag-gate.md', sourceDocument)
  const box = (await outline.getByRole('heading', { name: 'Outline' }).boundingBox())!
  const initialWindowCount = fixture.app.windows().length
  const width = await fixture.page.evaluate(() => window.innerWidth)
  await fixture.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  await fixture.page.mouse.down()
  await fixture.page.mouse.move(width + 120, box.y + box.height / 2, { steps: 10 })
  expect((await fixture.page.evaluate(() => window.__cateE2E!.dragSnapshot())).isDragging).toBe(false)
  await fixture.page.mouse.up()
  expect(fixture.app.windows()).toHaveLength(initialWindowCount)
  await expect(editor.locator('[data-editor-outline]')).toBeVisible()
})

test('T-E-024 the real split-type picker does not offer Outline', async () => {
  // The dock's Split button is on its tab bar, which a window with one canvas does not show
  // (DockTabStack hideCanvasTabBar). A second canvas brings the tab bar back; the file opens on it.
  await fixture.page.evaluate(() => void window.__cateE2E!.createCanvasPanel({ x: 100, y: 100 }))
  const file = fixture.file('outline-split-picker.md', '# One\n')
  const { panelId } = await openFile(fixture.page, file, { x: 300, y: 180 })
  await focusPanel(fixture.page, panelId)
  const split = fixture.page.getByRole('button', { name: 'Split', exact: true }).first()
  await expect(split).toBeVisible()
  const box = await split.boundingBox()
  expect(box).not.toBeNull()
  const choices = fixture.page.getByRole('button', { name: /^Split with / })
  await fixture.page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2)
  await fixture.page.mouse.down()
  // The picker opens ~350 ms into the hold (DockTabStack's long-press
  // threshold); wait for it instead of holding for a fixed time.
  await expect(choices.first()).toBeVisible()
  await fixture.page.mouse.up()
  await expect(fixture.page.getByRole('button', { name: 'Split with Outline' })).toHaveCount(0)
})

test('T-E-025 the real canvas creation menu does not offer Outline', async () => {
  // The bottom-right corner belongs to the minimap pill — chrome docked outside
  // [data-canvas-container], so a real right-click there never reaches the menu
  // handler. Right-click a point the canvas itself receives, verified by hit-test.
  const point = await fixture.page.evaluate(() => {
    const container = document.querySelector('[data-canvas-container]')
    if (!(container instanceof HTMLElement)) throw new Error('canvas container missing')
    const r = container.getBoundingClientRect()
    for (const [fx, fy] of [[0.35, 0.75], [0.5, 0.6], [0.2, 0.85]] as const) {
      const x = r.x + r.width * fx, y = r.y + r.height * fy
      const el = document.elementFromPoint(x, y)
      if (el && container.contains(el) && !el.closest('[data-node-id]') && !el.closest('button')) return { x, y }
    }
    throw new Error('no empty canvas point for the right-click')
  })
  await fixture.page.mouse.click(point.x, point.y, { button: 'right' })
  await expect.poll(() => fixture.page.evaluate(() => window.__cateE2E!.lastContextMenuLabels())).not.toHaveLength(0)
  const labels = await fixture.page.evaluate(() => window.__cateE2E!.lastContextMenuLabels())
  expect(labels).toContain('New Document')
  expect(labels).not.toContain('New Outline')
  await fixture.page.keyboard.press('Escape')
})

test('T-E-026 the real command palette offers no Outline destination', { annotation: { type: 'requirement', description: 'REQ-008: The palette shall list the containing document without a separate Outline window.' } }, async () => {
  await setupOutline('outline-palette.md', '# One\n')
  await fixture.page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
  await test.step('Find the document with its Outline open', async () => {
    await fixture.page.getByTestId('palette-input').fill('outline')
    await expect(fixture.page.getByTestId('palette-window')).toHaveText(['outline-palette.md'])
  })
})

test('T-E-019 detaching an editor carries its bound Outline', async () => {
  const { panelId, outlineId, detached } = await detachEditorWithOutline('outline-detach-carry.md')
  await expect(detached.locator(`[data-panel-host="${panelId}"]`)).toBeVisible()
  await expect(detached.locator(`[data-editor-outline="${outlineId}"]`)).toBeVisible()
  expect(await detached.evaluate((id) => window.__cateE2E!.outlineForEditor(id), panelId)).toBe(outlineId)
})

test('T-E-020 a carried Outline is inside the right edge of its editor', async () => {
  const { panelId, outlineId, detached } = await detachEditorWithOutline('outline-detach-placement.md')
  await expect(detached.locator(`[data-panel-host="${panelId}"]`)).toBeVisible()
  await expect(detached.locator(`[data-editor-outline="${outlineId}"]`)).toBeVisible()
  const editorBox = await detached.locator(`[data-panel-host="${panelId}"]`).boundingBox()
  const outlineBox = await detached.locator(`[data-editor-outline="${outlineId}"]`).boundingBox()
  expect(outlineBox!.x + outlineBox!.width).toBeCloseTo(editorBox!.x + editorBox!.width, 0)
})

test('T-E-021 transferred editor and Outline leave the source window', async () => {
  const { panelId, outlineId } = await detachEditorWithOutline('outline-detach-source.md')
  await expect(fixture.page.locator(`[data-panel-host="${panelId}"]`)).toHaveCount(0)
  await expect(fixture.page.locator(`[data-editor-outline="${outlineId}"]`)).toHaveCount(0)
})

test('T-E-022 detached Outline navigation drives that window editor', async () => {
  const { panelId, detached } = await detachEditorWithOutline('outline-detach-nav.md')
  await detached.getByRole('button', { name: 'Two' }).click()
  await expect.poll(() => detached.evaluate((id) => window.__cateE2E!.editorPosition(id), panelId)).toEqual({ line: 3, column: 1 })
})

// NO-TRACE: regression for chat splitting the outline from its editor.
for (const preview of [true, false]) {
  for (const chatFirst of [false, true]) {
    test(`AUX-outline-chat-${preview ? 'preview' : 'edit'}-${chatFirst ? 'first' : 'last'} floating quick chat and outline resize independently`, async () => {
      const { page } = fixture
      const { panelId, nodeId } = await openFile(page, fixture.file('three-panes.md', sourceDocument.repeat(12)), { x: 100, y: 80 })
      const resize = (width: number) => page.evaluate(({ id, width }) => window.__cateE2E!.resizeNode(id, { width, height: 520 }), { id: nodeId, width })
      await resize(960)
      await bringNodeIntoView(page, nodeId, { x: 80, y: 100 })
      await focusPanel(page, panelId)
      const node = page.locator(`[data-node-id="${nodeId}"]`)
      const editor = editorHost(page, panelId)
      const outline = node.getByRole('heading', { name: 'Outline', exact: true }).locator('..')
      const chat = page.locator('[data-quick-floating]')
      const attach = () => node.locator('[data-attach-chat]').first().click()
      const open = () => openOutlineFromTitle(fixture.app, editor)

      await test.step('Open both panes from the title controls', async () => {
        await panelTitle(editor).getByRole('button', { name: preview ? 'Preview' : 'Edit', exact: true }).click()
        await (chatFirst ? attach : open)()
        await (chatFirst ? open : attach)()
        await expect(chat).toBeVisible()
        await expect(outline).toBeVisible()
        await expect(node.locator('[data-attached-chat]')).toHaveCount(0)
        await expect(page.locator('[data-quick-line]')).toHaveCount(1)
        await expect(editor.getByRole('heading', { name: 'Outline', exact: true })).toBeVisible()
      })

      await test.step('Resize each pane independently', async () => {
        const chatWidth = (await chat.boundingBox())!.width
        const outlineWidth = (await outline.boundingBox())!.width
        await node.getByRole('separator', { name: 'Resize Outline' }).press('ArrowLeft')
        await expect.poll(async () => (await outline.boundingBox())!.width).toBeGreaterThan(outlineWidth)
        expect((await chat.boundingBox())!.width).toBeCloseTo(chatWidth)
        await chat.getByRole('button', { name: 'Resize quick chat' }).press('ArrowRight')
        await expect.poll(async () => (await chat.boundingBox())!.width).toBeGreaterThan(chatWidth)
      })

      await test.step('Recover automatically after the window narrows', async () => {
        const preferred = (await outline.boundingBox())!.width
        await resize(340)
        await expect(outline).toBeHidden()
        await expect(chat).toBeVisible()
        await resize(960)
        await expect(outline).toBeVisible()
        await expect.poll(async () => (await outline.boundingBox())!.width).toBeCloseTo(preferred)
        await chat.getByRole('button', { name: 'Close quick chat' }).click()
        await expect(chat).toBeHidden()
        await expect(outline).toBeVisible()
      })
    })
  }
}

test('AUX-outline-chat-restore resizing chat on a zoomed canvas preserves the outline and both widths after reload', async () => {
  const { page } = fixture
  const { panelId, nodeId } = await openFile(page, fixture.file('chat-restore.md', sourceDocument), { x: 100, y: 80 })
  await page.evaluate(id => {
    const h = window.__cateE2E!
    h.resizeNode(id, { width: 1100, height: 550 })
    h.setZoom(0.8, true)
  }, nodeId)
  await bringNodeIntoView(page, nodeId, { x: 80, y: 100 })
  await focusPanel(page, panelId)
  const editor = editorHost(page, panelId)
  const node = page.locator(`[data-node-id="${nodeId}"]`)
  const outline = editor.locator('[data-editor-outline]')
  const chat = page.locator('[data-quick-floating]')
  await openOutlineFromTitle(fixture.app, editor)
  await node.locator('[data-attach-chat]').click()
  await expect(chat).toBeVisible()
  await editor.getByRole('separator', { name: 'Resize Outline' }).press('ArrowLeft')
  const preferred = await outline.evaluate(el => el.clientWidth)
  const divider = chat.getByRole('button', { name: 'Resize quick chat' })
  const box = (await divider.boundingBox())!
  const initial = (await chat.boundingBox())!.width
  await page.mouse.move(box.x + box.width / 2, box.y + 5)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2 + 32, box.y + 5, { steps: 5 })
  await page.mouse.up()
  await expect.poll(async () => (await chat.boundingBox())!.width).toBeCloseTo(initial + 32, 0)
  expect(await outline.evaluate(el => el.clientWidth)).toBe(preferred)
  const chatWidth = await chat.evaluate(el => el.clientWidth)
  await page.evaluate(() => window.__cateE2E!.saveAndReloadWorkspace())
  await expect(chat).toBeVisible()
  await expect(outline).toBeVisible()
  await expect.poll(() => chat.evaluate(el => el.clientWidth)).toBe(chatWidth)
  expect(await outline.evaluate(el => el.clientWidth)).toBe(preferred)
  await expect(page.locator('[data-quick-line]')).toHaveCount(1)
})

test('AUX-outline-chat-collapse floating chat leaves outline search and visibility untouched', async () => {
  const { page } = fixture
  const { panelId, editor, outline } = await setupOutline('chat-collapse.md', sourceDocument)
  await page.evaluate(id => {
    const h = window.__cateE2E!
    h.resizeNode(h.nodeForPanel(id)!, { width: 600, height: 500 })
  }, panelId)
  const attach = panelTitle(editor).locator('[data-attach-chat]')
  const close = page.getByRole('button', { name: 'Close quick chat' })
  const toggle = panelTitle(editor).getByRole('button', { name: 'Outline', exact: true })
  await outline.getByLabel('Search outline').fill('Match')
  await focusPanel(page,panelId)
  await attach.click()
  await expect(outline).toBeVisible()
  await expect(toggle).toHaveAttribute('aria-pressed', 'true')
  await close.click()
  await expect(outline).toBeVisible()
  await expect(outline.getByLabel('Search outline')).toHaveValue('Match')
  await focusPanel(page,panelId)
  await attach.click()
  await expect(outline).toBeVisible()
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  await close.click()
  await expect(close).toBeHidden()
  await expect(outline).toHaveCount(0)
})
