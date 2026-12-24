// Context Service — the floating and pinned debug readout: open, update in place, selection, Escape/X, JSON, Copy JSON, drag, pin, readout-focused capture and restore — Phase 7.1 (REQ-021, REQ-024–REQ-028)
// Test Plan: context-service §4.1
// Each test has its own app (the context fixture: a board fixture with a
// workspace, a terminal and the real CLI), launched in beforeEach and closed in
// afterEach. T-E-030 quits its app the way a user does and relaunches it on the
// same profile; that second app is closed in afterEach too, before the fixture's
// folders are removed. Captures are read through
// window.__cateE2E.lastContextCapture() and checked against what the readout shows.
import { test, expect, type TestInfo } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import { runCate } from './fixtures/workspace-cli-terminal'
import { bringNodeIntoView, closeApp, focusHiddenWindow, launchApp } from './fixtures/electron-app'
import { quitCleanly } from './fixtures/extensions'
import { lastCapture, pressChord, readoutChord } from './fixtures/context'
import {
  detachToWindow, dismissReadout, editorSelect, focusPanel, focusPinnedReadout, focusWindowOf, kinds, launchContextFixture, leaf, openFile, panelIdOfNode, pressAndCapture, readoutJson,
  type ContextFixture,
} from './fixtures/context-app'

let f: ContextFixture
/** T-E-030's second launch, closed after the test (not in its body), so a failure keeps its evidence. */
let relaunched: { electronApp: ElectronApplication; mainWindow: Page } | undefined

test.beforeEach(async () => { f = await launchContextFixture() })

async function failureScreenshot(page: Page, info: TestInfo, name: string): Promise<void> {
  if (info.status === info.expectedStatus || page.isClosed()) return
  await page.screenshot({ path: info.outputPath(`${name}.png`) })
    .then(() => info.attach(name, { path: info.outputPath(`${name}.png`), contentType: 'image/png' }))
    .catch(() => undefined)
}

// eslint-disable-next-line no-empty-pattern -- Playwright requires destructuring to request only testInfo.
test.afterEach(async ({}, info) => {
  const second = relaunched
  relaunched = undefined
  // The relaunched app writes into the fixture's folders: close it before the
  // fixture removes them.
  if (second) {
    await failureScreenshot(second.mainWindow, info, 'readout-relaunch-failure')
    await closeApp(second.electronApp)
  }
  if (f) {
    await failureScreenshot(f.page, info, 'readout-failure')
    await f.close()
  }
})

const readout = () => f.page.getByTestId('context-readout')
const pinned = () => f.page.getByTestId('context-readout-panel')
const pinnedNode = () => f.page.locator('[data-node-id]').filter({ has: pinned() })

async function selectedCardCapture(): Promise<{ panelId: string; cardId: string }> {
  const created = await f.create('Plan')
  const card = await f.add(created.id, 'Readout card', ['--description', 'Readout description'])
  const { panelId } = await f.showPanel()
  await focusPanel(f.page, panelId)
  await f.boardPanel().getByRole('button', { name: 'Readout card', exact: true }).click()
  return { panelId, cardId: card.id }
}

test('T-E-025 the readout key opens the floating readout in the pressing window (main, then dock) and a second press updates it in place', async () => {
  const { panelId, cardId } = await selectedCardCapture()

  const first = await test.step('the person selects a card and presses the readout key: the floating readout opens', async () => {
    const record = await pressAndCapture(f.page)
    await expect(readout()).toBeVisible()
    await expect(readout()).toHaveAttribute('data-seq', String(record.seq))
    expect(leaf(record)).toMatchObject({ kind: 'card', id: cardId })
    await expect(readout().getByTestId('context-readout-header')).toContainText('Context Capture')
    await expect(readout().getByTestId('context-readout-stamp')).toHaveText(/captured \d\d:\d\d:\d\d\.\d{3}/)
    return record
  })

  const second = await test.step('the person moves the selection beneath and presses again: the same readout updates in place', async () => {
    // The readout never takes focus, so the terminal can be focused under it.
    const terminalPanelId = await panelIdOfNode(f.page, f.terminal)
    await focusPanel(f.page, terminalPanelId)
    const record = await pressAndCapture(f.page)
    await expect(readout()).toHaveCount(1)
    await expect(readout()).toHaveAttribute('data-seq', String(record.seq))
    expect(kinds(record)).toEqual(['workspace', 'terminal'])
    expect(await readoutJson(f.page)).toEqual(record.envelope)
    return record
  })

  await test.step('the person presses the key in a dock window: that window gets its own floating readout', async () => {
    const dockPage = await detachToWindow(f.app, f.page, panelId)
    await dockPage.evaluate((id) => window.__cateE2E!.focusPanel(id), panelId)
    const dockRecord = await pressAndCapture(dockPage)
    await expect(dockPage.getByTestId('context-readout')).toBeVisible()
    await expect(dockPage.getByTestId('context-readout')).toHaveAttribute('data-seq', String(dockRecord.seq))
    expect(dockRecord.windowId).not.toBe(first.windowId)
    // Only the pressing window's readout moves: main's still shows its own last press.
    await expect(readout()).toHaveAttribute('data-seq', String(second.seq))
  })
})

test('T-E-026 the readout keeps a preview selection, takes no focus from a click in its JSON block, is no Tab stop, and closes on Escape and on X', async () => {
  const md = f.file('keep.md', '# Title\n\nselected paragraph text\n')
  const editor = await openFile(f.page, md, { x: 700, y: 120 })
  await focusPanel(f.page, editor.panelId)
  await editorSelect(f.page, editor.panelId, { line: 1, column: 1 })
  await f.page.evaluate((id) => window.__cateE2E!.setMarkdownPreview(id, true), editor.panelId)
  await expect(f.page.locator(`[data-panel-host="${editor.panelId}"] [data-markdown-preview]`)).toBeVisible()
  await focusPanel(f.page, editor.panelId)
  expect(await f.page.evaluate((id) => window.__cateE2E!.selectDom(`[data-panel-host="${id}"] [data-markdown-preview] p`), editor.panelId)).toBe(true)

  await test.step('the person selects a preview paragraph and presses the readout key twice: the selection stays', async () => {
    const first = await pressAndCapture(f.page)
    expect(leaf(first)).toMatchObject({ kind: 'selection', detail: { text: 'selected paragraph text' } })
    await expect(readout()).toBeVisible()
    expect(await f.page.evaluate(() => window.getSelection()?.toString())).toBe('selected paragraph text')
    const second = await pressAndCapture(f.page)
    expect(leaf(second)).toMatchObject({ kind: 'selection', detail: { text: 'selected paragraph text' } })
  })

  await test.step('the person clicks in the JSON block: no focus moves and the selection beneath stays (REQ-027 AC3)', async () => {
    const activeBefore = await f.page.evaluate(() => document.activeElement?.tagName + '#' + (document.activeElement?.id ?? '') + '.' + (document.activeElement?.className ?? ''))
    await readout().getByTestId('context-readout-json').click()
    expect(await f.page.evaluate(() => window.getSelection()?.toString())).toBe('selected paragraph text')
    expect(await f.page.evaluate(() => document.activeElement?.closest('[data-testid="context-readout"]') !== null)).toBe(false)
    expect(await f.page.evaluate(() => document.activeElement?.tagName + '#' + (document.activeElement?.id ?? '') + '.' + (document.activeElement?.className ?? ''))).toBe(activeBefore)
  })

  await test.step('the person presses Escape: the readout closes and the selection stays', async () => {
    await f.page.keyboard.press('Escape')
    await expect(readout()).toHaveCount(0)
    expect(await f.page.evaluate(() => window.getSelection()?.toString())).toBe('selected paragraph text')
  })

  await test.step('the person opens it again and tabs from just before it: focus does not land in it (REQ-027 AC4)', async () => {
    await pressAndCapture(f.page)
    await expect(readout()).toBeVisible()
    // Every control in the readout, and its JSON scroller (Chromium makes a
    // scroller keyboard-focusable), is out of the tab order.
    await expect(readout().getByTestId('context-readout-json')).toHaveAttribute('tabindex', '-1')
    await expect(readout().getByTestId('context-readout-copy')).toHaveAttribute('tabindex', '-1')
    await expect(readout().locator('button:not([tabindex="-1"])')).toHaveCount(0)
    // The readout is portaled to the end of the body, so one Tab from the
    // preview never reaches it. A probe button placed right before the
    // readout's host is the tab stop just before it: if anything in the
    // readout were a Tab stop, the next Tab would land on it.
    const probeFocused = await f.page.evaluate(() => {
      const probe = document.createElement('button')
      probe.dataset.e2eTabProbe = ''
      probe.textContent = 'probe'
      document.querySelector('[data-testid="context-readout-host"]')!.before(probe)
      probe.focus({ preventScroll: true })
      return document.activeElement === probe
    })
    expect(probeFocused, 'the probe before the readout takes focus').toBe(true)
    await f.page.keyboard.press('Tab')
    expect(await f.page.evaluate(() => document.activeElement?.closest('[data-testid="context-readout"]') !== null)).toBe(false)
    expect(await f.page.evaluate(() => document.activeElement?.hasAttribute('data-e2e-tab-probe') ?? false), 'Tab moved focus on from the probe').toBe(false)
    await f.page.evaluate(() => document.querySelector('[data-e2e-tab-probe]')?.remove())
    await expect(readout()).toHaveCount(1)
  })

  await test.step('the person presses X: it closes', async () => {
    await readout().getByRole('button', { name: 'Close' }).click()
    await expect(readout()).toHaveCount(0)
  })
})

test('T-E-027 the readout\'s JSON text is the capture envelope, pretty-printed', { annotation: { type: 'covers', description: 'INV-13' } }, async () => {
  await selectedCardCapture()
  const record = await pressAndCapture(f.page)
  expect(await readoutJson(f.page)).toEqual(record.envelope)
  const text = await readout().getByTestId('context-readout-json').textContent()
  // eslint-disable-next-line playwright/prefer-web-first-assertions -- REQ-026 AC5 pins the exact text, indentation included; toHaveText would normalise whitespace
  expect(text).toBe(JSON.stringify(record.envelope, null, 2))
  await expect(readout().getByTestId('context-crumbs').locator('[data-focus]')).toHaveCount(1)
  await expect(readout().getByTestId('context-crumbs').locator('[data-focus]')).toHaveAttribute('data-crumb', 'card')
})

test('T-E-028 Copy JSON leaves a preview selection intact and puts the JSON on the clipboard', async () => {
  const md = f.file('copy.md', '# Title\n\ncopy me paragraph\n')
  const editor = await openFile(f.page, md, { x: 700, y: 120 })
  await focusPanel(f.page, editor.panelId)
  await editorSelect(f.page, editor.panelId, { line: 1, column: 1 })
  await f.page.evaluate((id) => window.__cateE2E!.setMarkdownPreview(id, true), editor.panelId)
  await expect(f.page.locator(`[data-panel-host="${editor.panelId}"] [data-markdown-preview]`)).toBeVisible()
  await focusPanel(f.page, editor.panelId)
  expect(await f.page.evaluate((id) => window.__cateE2E!.selectDom(`[data-panel-host="${id}"] [data-markdown-preview] p`), editor.panelId)).toBe(true)
  const record = await pressAndCapture(f.page)
  await f.app.evaluate(({ clipboard }) => clipboard.writeText(''))
  const copy = readout().getByTestId('context-readout-copy')
  await copy.click()
  await expect(copy).toHaveText('Copied')
  await expect(copy.locator('svg')).toHaveCount(1)
  expect(await f.page.evaluate(() => window.getSelection()?.toString())).toBe('copy me paragraph')
  await expect.poll(() => f.app.evaluate(({ clipboard }) => clipboard.readText())).toBe(JSON.stringify(record.envelope, null, 2))
  expect(await f.page.evaluate(() => document.activeElement?.closest('[data-testid="context-readout"]') !== null)).toBe(false)
  await expect(copy).toHaveText('Copy JSON', { timeout: 3_000 })
})

test('T-E-040 the floating readout drags by its header, stays inside the window, holds its position across a close and reopen, and keeps its buttons clickable', async () => {
  await selectedCardCapture()
  await pressAndCapture(f.page)
  await expect(readout()).toBeVisible()
  const header = readout().getByTestId('context-readout-header')
  const box = async (): Promise<{ x: number; y: number }> => {
    const rect = (await readout().boundingBox())!
    return { x: Math.round(rect.x), y: Math.round(rect.y) }
  }
  const anchored = await box()

  // Grab the title bar (clear of the Pin and Close buttons) and drag left/down:
  // the shell follows the pointer's delta, keeping the grab offset.
  const grip = (await header.boundingBox())!
  const grabX = grip.x + 40
  const grabY = grip.y + grip.height / 2
  await f.page.mouse.move(grabX, grabY)
  await f.page.mouse.down()
  await f.page.mouse.move(grabX - 260, grabY + 180, { steps: 8 })
  await f.page.mouse.up()
  const moved = await box()
  expect(moved.x).toBe(anchored.x - 260)
  expect(moved.y).toBe(anchored.y + 180)

  // Dragged far past the top-left corner it stops at the edge, never off screen.
  await f.page.mouse.move(moved.x + 40, moved.y + grip.height / 2)
  await f.page.mouse.down()
  await f.page.mouse.move(-800, -800, { steps: 8 })
  await f.page.mouse.up()
  const corner = await box()
  expect(corner.x).toBe(0)
  expect(corner.y).toBeGreaterThan(0)
  expect(corner.y).toBeLessThan(anchored.y)

  // The position holds across a close and reopen, and the header's buttons
  // still work (a click on one is not swallowed by the drag).
  await dismissReadout(f.page)
  await pressAndCapture(f.page)
  expect(await box()).toEqual(corner)
  await readout().getByRole('button', { name: 'Close' }).click()
  await expect(readout()).toHaveCount(0)
})

test('T-E-029 pin places a native-chrome "Context Capture" panel tinted --panel-context that ignores Escape, leaves the previous panel active, updates from a dock window, closes natively, and a dock pin lands in main', async () => {
  const { panelId, cardId } = await selectedCardCapture()

  await test.step('the person presses the readout key and pins the readout: a native-chrome "Context Capture" panel shows the capture', async () => {
    const first = await pressAndCapture(f.page)
    await readout().getByRole('button', { name: 'Pin to canvas' }).click()
    await expect(readout()).toHaveCount(0)
    await expect(pinned()).toBeVisible()
    await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.panelTypes())).toContain('contextReadout')
    await expect(pinnedNode().locator('[data-dock-panel-id]')).toHaveText('Context Capture')
    await expect(pinnedNode().locator('[data-dock-panel-id]')).toHaveCount(1)
    // No pin, stripe, dot or grip of its own (Build Spec C-8).
    await expect(pinned().locator('[aria-label="Pin to canvas"], [aria-label="Unpin"], header, .cx-header')).toHaveCount(0)
    await expect(pinned().getByTestId('context-readout-meta').getByTestId('context-key-chip')).toHaveCount(2)
    expect(JSON.parse((await pinned().getByTestId('context-readout-json').textContent())!)).toEqual(first.envelope)
  })

  await test.step('the person presses the key again: the board stayed active, so the card is captured and the pinned panel updates', async () => {
    // Pinning leaves the previously active panel (the board) active, so
    // the very next press captures the selected card, not "readout focused".
    const afterPin = await pressAndCapture(f.page)
    expect(afterPin.readoutFocused).toBe(false)
    expect(leaf(afterPin)).toMatchObject({ kind: 'card', id: cardId })
    expect(afterPin.envelope.rendering.panel).toEqual({ id: panelId, type: 'kanban' })
    // With the pinned readout on screen the key raises no floating readout over
    // it; the pinned panel is what updates (Matt, 2026-09-22).
    await expect(readout()).toHaveCount(0)
    await expect.poll(async () => JSON.parse((await pinned().getByTestId('context-readout-json').textContent()) ?? 'null')).toEqual(afterPin.envelope)
  })

  await test.step('the person focuses the pinned tab: its tint is --panel-context', async () => {
    // The native chrome tints the focused tab.
    await pinnedNode().locator('[data-dock-panel-id]').click()
    const tint = await pinnedNode().locator('[data-dock-panel-id] > span').first().evaluate((el) => {
      const swatch = document.createElement('span'); document.body.append(swatch); swatch.style.color = 'var(--panel-context)'
      const token = getComputedStyle(swatch).color; swatch.remove()
      return { icon: getComputedStyle(el).color, token }
    })
    expect(tint.icon).toBe(tint.token)
  })

  await test.step('the person presses Escape on the pinned panel: it stays', async () => {
    await pinnedNode().locator('[data-dock-panel-id]').click()
    await f.page.keyboard.press('Escape')
    await expect(pinned()).toBeVisible()
  })

  const dockPage = await test.step('the person captures in a dock window: the pinned panel in main updates', async () => {
    const page = await detachToWindow(f.app, f.page, panelId)
    await page.evaluate((id) => window.__cateE2E!.focusPanel(id), panelId)
    await page.getByRole('region', { name: 'Board', exact: true }).getByRole('button', { name: 'Readout card', exact: true }).click()
    const fromDock = await pressAndCapture(page)
    await expect.poll(async () => JSON.parse((await pinned().getByTestId('context-readout-json').textContent()) ?? 'null')).toEqual(fromDock.envelope)
    return page
  })

  await test.step('the person pins from the dock window: the new panel lands in the main window', async () => {
    await dockPage.getByTestId('context-readout').getByRole('button', { name: 'Pin to canvas' }).click()
    await expect(dockPage.getByTestId('context-readout')).toHaveCount(0)
    await expect(f.page.getByTestId('context-readout-panel')).toHaveCount(2, { timeout: 10_000 })
    await expect(dockPage.getByTestId('context-readout-panel')).toHaveCount(0)
  })

  await test.step('the person closes both pinned panels with the native close control: the key then opens the floating readout again', async () => {
    const panels = f.page.locator('[data-node-id]').filter({ has: f.page.getByTestId('context-readout-panel') })
    for (const remaining of [1, 0]) {
      const nodeId = (await panels.first().getAttribute('data-node-id'))!
      await bringNodeIntoView(f.page, nodeId, { x: 420, y: 200 })
      // The native close control, pressed the way the other specs press it.
      await panels.first().getByTestId('window-close').press('Enter')
      await expect(f.page.getByTestId('context-readout-panel')).toHaveCount(remaining)
    }
    await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.panelTypes())).not.toContain('contextReadout')
    await focusPanel(f.page, await panelIdOfNode(f.page, f.terminal))
    await pressAndCapture(f.page)
    await expect(readout()).toBeVisible()
  })
})

test('T-E-019 a capture with the pinned readout focused is the workspace alone, shows the amber statement, and does not replace the held capture', async () => {
  const { cardId } = await selectedCardCapture()
  const card = await pressAndCapture(f.page)
  expect(leaf(card)).toMatchObject({ kind: 'card', id: cardId })
  await readout().getByRole('button', { name: 'Pin to canvas' }).click()
  await expect(pinned()).toBeVisible()
  const pinnedPanelId = await focusPinnedReadout(f.page)
  const focused = await pressAndCapture(f.page)
  expect(focused.envelope.path).toEqual([{ kind: 'workspace', id: expect.any(String), label: expect.any(String), detail: { truncated: false } }])
  expect(focused.envelope.rendering.panel).toEqual({ id: pinnedPanelId, type: 'contextReadout' })
  expect(focused.readoutFocused).toBe(true)
  const statement = pinned().getByTestId('context-statement')
  await expect(statement).toHaveAttribute('data-statement', 'readout-focused')
  await expect(statement).toContainText('The debug readout is focused — nothing captured.')
  await expect(statement).toContainText('Click the surface you meant, then press')
  await expect(pinned().locator('.cx-dot')).toHaveAttribute('data-warn', '')
  await expect(pinned().getByTestId('context-rendering')).toBeVisible()
  // No floating readout is raised over the pinned one (Matt, 2026-09-22); the
  // held capture is still the card.
  await expect(readout()).toHaveCount(0)
  const held = JSON.parse(await runCate(f.page, f.terminal, 'context', '--json')) as { capture: unknown }
  expect(held.capture).toEqual(card.envelope)
})

test('T-E-052 a layout loaded in the same session restores a pinned readout in the no-capture-yet state, although this window has a last capture, until the next press', async () => {
  const { panelId } = await selectedCardCapture()
  const first = await pressAndCapture(f.page)
  await readout().getByRole('button', { name: 'Pin to canvas' }).click()
  await expect(pinned()).toBeVisible()
  // The pin itself shows the record it was pinned from (REQ-028 AC3).
  expect(JSON.parse((await pinned().getByTestId('context-readout-json').textContent())!)).toEqual(first.envelope)
  await f.page.evaluate(() => window.__cateE2E!.saveLayout('context-inline'))
  const pinnedPanelId = await panelIdOfNode(f.page, (await pinnedNode().getAttribute('data-node-id'))!)
  await f.page.evaluate((id) => window.__cateE2E!.closePanel(id), pinnedPanelId)
  await expect(pinned()).toHaveCount(0)
  expect(await lastCapture(f.page)).not.toBeNull()

  expect(await f.page.evaluate(() => window.__cateE2E!.loadLayout('context-inline'))).toBe(true)
  const restored = f.page.getByTestId('context-readout-panel')
  await expect(restored).toBeVisible({ timeout: 15_000 })
  await expect(restored.getByTestId('context-statement')).toHaveAttribute('data-statement', 'no-capture')
  await expect(restored.getByTestId('context-statement')).toContainText('No capture yet')
  await expect(restored.getByTestId('context-readout-json')).toHaveCount(0)
  // The window's last capture is unchanged and was not shown as current.
  expect((await lastCapture(f.page))?.seq).toBe(first.seq)

  // The next press fills it.
  await focusPanel(f.page, panelId)
  const next = await pressAndCapture(f.page)
  await expect(restored.getByTestId('context-statement')).not.toHaveAttribute('data-statement', 'no-capture')
  await expect.poll(async () => JSON.parse((await restored.getByTestId('context-readout-json').textContent()) ?? 'null')).toEqual(next.envelope)
})

test('T-E-053 a pinned readout remounted by a workspace switch shows the capture taken while it was unmounted, and keeps it and later captures when moved to a dock window', async () => {
  const { panelId } = await selectedCardCapture()
  const first = await pressAndCapture(f.page)
  await readout().getByRole('button', { name: 'Pin to canvas' }).click()
  await expect(pinned()).toBeVisible()
  expect(JSON.parse((await pinned().getByTestId('context-readout-json').textContent())!)).toEqual(first.envelope)
  const home = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())

  const away = await test.step('the person switches to another workspace and captures there: the pinned panel is unmounted', async () => {
    // The whole shell remounts on a switch, so the pinned panel is unmounted.
    const other = await f.page.evaluate(() => window.__cateE2E!.addWorkspace('Elsewhere'))
    expect(other).not.toBe(home)
    await f.page.evaluate((id) => window.__cateE2E!.selectWorkspace(id), other)
    await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())).toBe(other)
    await expect(pinned()).toHaveCount(0)
    await f.page.evaluate(() => window.__cateE2E!.clearPanelFocus())
    const record = await pressAndCapture(f.page)
    expect(record.seq).toBeGreaterThan(first.seq)
    await dismissReadout(f.page)
    return record
  })

  await test.step('the person switches back: the pinned readout shows the capture taken while it was away (REQ-028 AC6)', async () => {
    // Not the one it was pinned from.
    await f.page.evaluate((id) => window.__cateE2E!.selectWorkspace(id), home)
    await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())).toBe(home)
    await expect(pinned()).toBeVisible({ timeout: 15_000 })
    await expect.poll(async () => JSON.parse((await pinned().getByTestId('context-readout-json').textContent()) ?? 'null')).toEqual(away.envelope)
    await expect(pinned().getByTestId('context-statement')).not.toHaveAttribute('data-statement', 'no-capture')
  })

  await test.step('the person moves the pinned readout to a dock window: it keeps that capture and follows the next one from main', async () => {
    // A detach carries the shown record: the dock window's panel is not "no capture yet".
    const pinnedPanelId = await panelIdOfNode(f.page, (await pinnedNode().getAttribute('data-node-id'))!)
    const dockPage = await detachToWindow(f.app, f.page, pinnedPanelId)
    const dockPinned = dockPage.getByTestId('context-readout-panel')
    await expect(dockPinned).toBeVisible({ timeout: 15_000 })
    await expect.poll(async () => JSON.parse((await dockPinned.getByTestId('context-readout-json').textContent()) ?? 'null')).toEqual(away.envelope)
    await focusWindowOf(f.app, f.page)
    await focusPanel(f.page, panelId)
    const next = await pressAndCapture(f.page)
    await expect.poll(async () => JSON.parse((await dockPinned.getByTestId('context-readout-json').textContent()) ?? 'null')).toEqual(next.envelope)
    await dockPage.close()
  })
})

test('T-E-030 after a clean quit and relaunch, a pinned readout restored from a saved layout shows the no-capture-yet statement until the next capture', async () => {
  await test.step('the person pins a readout and saves a layout', async () => {
    await selectedCardCapture()
    await pressAndCapture(f.page)
    await readout().getByRole('button', { name: 'Pin to canvas' }).click()
    await expect(pinned()).toBeVisible()
    await f.page.evaluate(() => window.__cateE2E!.saveLayout('context-layout'))
  })

  // Only a clean quit runs the quit-time save, the one place a capture could
  // come back from (REQ-028 AC8). The fixture's close() then finds the app
  // already exited and removes its folders.
  await quitCleanly(f.app)

  const page = await test.step('the app is launched again on the same profile and the workspace is opened', async () => {
    const second = await launchApp({ userDataDir: f.userData })
    relaunched = second
    const native = await second.electronApp.browserWindow(second.mainWindow)
    await native.evaluate((win) => { win.setBounds({ width: 1600, height: 1000 }) })
    await native.dispose()
    await focusHiddenWindow(second.electronApp, second.mainWindow)
    const opened = second.mainWindow.evaluate((root) => window.__cateE2E!.setWorkspaceRoot(root), f.workspace)
    await second.mainWindow.getByRole('button', { name: 'Trust and open' }).click({ timeout: 10_000 }).catch(() => undefined)
    await opened
    // A pinned readout the session itself brought back is a restored one too:
    // none on screen shows a capture.
    await expect(second.mainWindow.getByTestId('context-readout-panel').filter({ hasNot: second.mainWindow.locator('[data-statement="no-capture"]') })).toHaveCount(0)
    return second.mainWindow
  })

  const restored = page.getByTestId('context-readout-panel')

  await test.step('the person loads the saved layout: the restored pinned readout says no capture yet', async () => {
    expect(await page.evaluate(() => window.__cateE2E!.loadLayout('context-layout'))).toBe(true)
    // The load clears the canvas first, so the layout's panel is the only one,
    // whatever the session restore brought back.
    await expect(restored).toHaveCount(1, { timeout: 15_000 })
    await expect(restored).toBeVisible()
    const statement = restored.getByTestId('context-statement')
    await expect(statement).toHaveAttribute('data-statement', 'no-capture')
    await expect(statement).toContainText('No capture yet')
    await expect(statement).toContainText('to capture and show it here')
    await expect(statement).toContainText('to copy a reference')
    await expect(statement.locator('kbd, .cx-unbound')).toHaveCount(2)
    expect(await lastCapture(page)).toBeNull()
  })

  await test.step('the person presses the readout key: the restored readout fills', async () => {
    await page.evaluate(() => window.__cateE2E!.clearPanelFocus())
    await pressChord(page, readoutChord())
    await expect.poll(async () => (await lastCapture(page))?.seq ?? 0).toBeGreaterThan(0)
    await expect(restored.getByTestId('context-statement')).not.toHaveAttribute('data-statement', 'no-capture')
    await expect(restored.getByTestId('context-readout-json')).toBeVisible()
  })
})
