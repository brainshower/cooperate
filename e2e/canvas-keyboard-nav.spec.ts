// Canvas Keyboard Navigation — Back to the Canvas, Cmd+1, Enter and Zoom to Focused Window — Phase 13 (REQ-008, REQ-010 – REQ-014)
// Test Plan: canvas-keyboard-navigation §4.2.1, §4.3, §4.4
// The describe block launches one app per test (closed in afterEach) with a terminal on the left and an
// editor on the right; keys are real keyboard input, and the nodes, viewport and camera are read through
// the harness. The two browser-page tests at the end use the switcher fixture (a local page server) and
// close it in afterEach; they are macOS-only.
// T-E-032 is the regression test for GAP-011 (Zoom to Fit from a native browser page left the keyboard in
// the page): it runs Zoom to Fit from the View menu item, since synthetic input cannot fire a native menu
// accelerator.
import { test, expect } from '@playwright/test'
import { settleCamera } from './fixtures/camera'
import type { ElectronApplication, Page } from 'playwright'
import { launchApp, closeApp, seedTerminal, getNodeRect, takeRealFocus } from './fixtures/electron-app'
import { pressInGuest } from './fixtures/context'
import { focusGuest, launchSwitcherFixture, type SwitcherFixture } from './fixtures/switcher-app'
import { focusFraming } from '../src/renderer/stores/canvas/focusFraming'

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control'

let app: ElectronApplication
let page: Page

type NodeInfo = { id: string; panelId: string; origin: { x: number; y: number }; size: { width: number; height: number }; selected: boolean; active: boolean }
const nodes = (): Promise<NodeInfo[]> => page.evaluate(() => window.__cateE2E!.nodes())
const nodeInfo = async (id: string): Promise<NodeInfo> => (await nodes()).find((n) => n.id === id)!
const viewport = () => page.evaluate(() => window.__cateE2E!.viewport())
const activePanelId = () => page.evaluate(() => window.__cateE2E!.activePanelId())
const canvasPanelId = () => page.evaluate(() => window.__cateE2E!.activeCanvasPanelId())

const settle = () => settleCamera(page)

/** Waits until the canvas draws each node where the store holds it: its resize frame sits at the store's
 *  origin and size under the current zoom and offset (±1px). The signal for a harness layout. */
async function expectDrawnAsStored(ids: string[]): Promise<void> {
  await expect.poll(() => page.evaluate((ids) => {
    const h = window.__cateE2E!
    const { zoom, offset } = h.viewport()
    return h.nodes().filter(n => ids.includes(n.id)).flatMap(n => {
      const frame = document.querySelector(`[data-resize-frame-for="${n.id}"]`)
      const base = (frame?.closest('[data-canvas-world]') as HTMLElement | null)?.offsetParent
      if (!frame || !(base instanceof HTMLElement)) return [`${n.id} is not drawn`]
      const b = base.getBoundingClientRect(), r = frame.getBoundingClientRect()
      const want = [b.left + base.clientLeft + offset.x + n.origin.x * zoom, b.top + base.clientTop + offset.y + n.origin.y * zoom, n.size.width * zoom, n.size.height * zoom]
      const got = [r.left, r.top, r.width, r.height]
      return got.some((v, i) => Math.abs(v - want[i]) > 1) ? [`${n.id} drawn at ${got.join(',')}, held at ${want.join(',')}`] : []
    })
  }, ids), { message: 'the canvas draws each node where the store holds it' }).toEqual([])
}

const activeElementClass = () => page.evaluate(() => document.activeElement?.className ?? '')

/** A terminal on the left and an editor on the right, both in view at zoom 1. */
async function layout(): Promise<{ terminal: string; editor: string }> {
  await page.evaluate(() => { const h = window.__cateE2E!; h.showCanvas(); h.clearCanvas(); h.setZoom(1); h.resetViewport() })
  const terminal = await seedTerminal(page, { x: 40, y: 80 })
  const editorHint = await page.evaluate(() => window.__cateE2E!.createEditor({ x: 700, y: 80 }))
  const editor = await page.waitForFunction((h) => window.__cateE2E!.nodes().find((n) => n.id === h || n.panelId === h)?.id ?? null, editorHint)
    .then((handle) => handle.jsonValue() as Promise<string>)
  await page.evaluate(({ terminal, editor }) => {
    const h = window.__cateE2E!
    h.moveNode(terminal, { x: 40, y: 80 }); h.resizeNode(terminal, { width: 400, height: 300 })
    h.moveNode(editor, { x: 700, y: 80 }); h.resizeNode(editor, { width: 400, height: 300 })
    h.setZoom(1); h.resetViewport()
  }, { terminal, editor })
  await expectDrawnAsStored([terminal, editor])
  return { terminal, editor }
}

async function typeInTerminal(nodeId: string): Promise<void> {
  const screen = (await page.locator(`[data-node-id="${nodeId}"] .xterm-screen`).boundingBox())!
  await page.mouse.click(screen.x + screen.width / 2, screen.y + screen.height / 2)
  await expect.poll(activeElementClass, { message: 'the click puts keyboard focus in the terminal' }).toContain('xterm-helper-textarea')
  await page.keyboard.type('echo typed')
  expect(await activeElementClass()).toContain('xterm-helper-textarea')
}

async function typeInEditor(nodeId: string): Promise<void> {
  const body = (await page.locator(`[data-node-id="${nodeId}"] .monaco-editor`).first().boundingBox())!
  await page.mouse.click(body.x + body.width / 2, body.y + body.height / 2)
  await expect.poll(activeElementClass, { message: 'the click puts keyboard focus in the editor' }).toContain('inputarea')
  await page.keyboard.type('typed')
  await expect(page.locator(`[data-node-id="${nodeId}"] .view-lines`)).toContainText('typed')
  expect(await activeElementClass()).toContain('inputarea')
}

async function expectReleased(nodeId: string): Promise<void> {
  await expect.poll(async () => { const info = await nodeInfo(nodeId); return { selected: info.selected, active: info.active } }, { message: 'the window is selected, not active' }).toEqual({ selected: true, active: false })
  await expect.poll(async () => (await activePanelId()) === (await canvasPanelId()), { message: 'the canvas is the active panel' }).toBe(true)
  await expect.poll(() => page.evaluate(() => {
    const a = document.activeElement
    return !a || a === document.body || !a.closest('[data-node-id]')
  }), { message: 'no window holds keyboard focus' }).toBe(true)
}

// The two guest-page tests below launch their own fixture app.
let switcher: SwitcherFixture | undefined

test.afterEach(async () => { await switcher?.close(); switcher = undefined })

test.describe('canvas keyboard navigation', () => {
  test.beforeEach(async () => { ({ electronApp: app, mainWindow: page } = await launchApp()) })

  test.afterEach(async () => { if (app) await closeApp(app) })

  test('T-E-007 typing in a terminal, then Cmd+Escape, then Cmd+→ selects the window on the right; the same from a Monaco editor', async () => {
    const { terminal, editor } = await layout()
    await typeInTerminal(terminal)
    const before = await viewport()
    await page.keyboard.press(`${MOD}+Escape`)
    await expectReleased(terminal)
    const after = await viewport()
    expect(after.zoom).toBe(before.zoom)
    expect(after.offset).toEqual(before.offset)
    await page.keyboard.press(`${MOD}+ArrowRight`)
    await expect.poll(async () => (await nodeInfo(editor)).selected).toBe(true)
    expect((await nodeInfo(editor)).active).toBe(false)
    expect((await nodeInfo(terminal)).selected).toBe(false)

    // From the editor: type, release, then Cmd+← goes back to the terminal.
    await page.evaluate(() => { const h = window.__cateE2E!; h.setZoom(1); h.resetViewport() })
    await settle()
    await expectDrawnAsStored([terminal, editor])
    await typeInEditor(editor)
    await page.keyboard.press(`${MOD}+Escape`)
    await expectReleased(editor)
    await page.keyboard.press(`${MOD}+ArrowLeft`)
    await expect.poll(async () => (await nodeInfo(terminal)).selected).toBe(true)
    expect((await nodeInfo(terminal)).active).toBe(false)
  })

  test('T-E-008 typing in an editor, then Cmd+1: every node is in view, the editor is selected-not-active, and Cmd+← navigates on the canvas without moving the caret', async () => {
    const { terminal, editor } = await layout()
    // Push the editor far away so Cmd+1 has to zoom out.
    await page.evaluate((id) => window.__cateE2E!.moveNode(id, { x: 2400, y: 1400 }), editor)
    await page.evaluate(() => window.__cateE2E!.setViewport({ x: -2000, y: -1200 }))
    await expectDrawnAsStored([editor])
    await typeInEditor(editor)
    await page.keyboard.press('End')
    const caretBefore = await page.evaluate(() => (document.activeElement as HTMLTextAreaElement | null)?.selectionStart ?? -1)
    // After "typed" and End the caret is past column 0, so a Cmd+← reaching the editor would move it.
    expect(caretBefore, 'the caret is at the end of the typed text').toBeGreaterThan(0)

    await page.keyboard.press(`${MOD}+1`)
    await settle()
    await expectReleased(editor)
    const container = (await page.locator('[data-canvas-container]').first().boundingBox())!
    for (const id of [terminal, editor]) {
      // A node culled while off-screen remounts a frame or two after the camera settles.
      await expect(page.locator(`[data-node-id="${id}"]`)).toBeVisible({ timeout: 5_000 })
      const rect = (await getNodeRect(page, id))!
      expect(rect.x).toBeGreaterThanOrEqual(container.x - 1)
      expect(rect.y).toBeGreaterThanOrEqual(container.y - 1)
      expect(rect.x + rect.width).toBeLessThanOrEqual(container.x + container.width + 1)
      expect(rect.y + rect.height).toBeLessThanOrEqual(container.y + container.height + 1)
    }
    const zoom = (await viewport()).zoom
    await page.keyboard.press(`${MOD}+ArrowLeft`)
    await expect.poll(async () => (await nodeInfo(terminal)).selected).toBe(true)
    expect((await nodeInfo(editor)).selected).toBe(false)
    expect((await settle()).zoom).toBe(zoom)
    // The editor's caret did not move: the editor no longer has focus at all.
    const caretAfter = await page.evaluate((id) => {
      const input = document.querySelector<HTMLTextAreaElement>(`[data-node-id="${id}"] .inputarea`)
      return input ? input.selectionStart : -1
    }, editor)
    expect(caretAfter).toBe(caretBefore)
  })

  test('T-E-009 Cmd+1, Cmd+→, Enter: the chosen node is active and the settled viewport matches focusFraming; Cmd+→ alone did not change zoom', async () => {
    const { terminal, editor } = await layout()
    await page.evaluate((id) => window.__cateE2E!.focusPanel(id), (await nodeInfo(terminal)).panelId)
    await page.keyboard.press(`${MOD}+1`)
    const fitted = await settle()
    await page.keyboard.press(`${MOD}+ArrowRight`)
    await expect.poll(async () => (await nodeInfo(editor)).selected).toBe(true)
    expect((await settle()).zoom).toBe(fitted.zoom)
    await page.keyboard.press('Enter')
    const settled = await settle()
    expect((await nodeInfo(editor)).active).toBe(true)
    const info = await nodeInfo(editor)
    const expected = focusFraming({ origin: info.origin, size: info.size }, settled.containerSize)
    expect(Math.abs(settled.zoom - expected.zoom)).toBeLessThan(0.001)
    expect(Math.abs(settled.offset.x - expected.offset.x)).toBeLessThan(0.5)
    expect(Math.abs(settled.offset.y - expected.offset.y)).toBeLessThan(0.5)
  })

  test('T-E-010 clicking a window activates it and the zoom is unchanged (INV-07)', async () => {
    const { terminal } = await layout()
    await page.evaluate(() => window.__cateE2E!.setZoom(0.6))
    const before = await settle()
    const rect = (await getNodeRect(page, terminal))!
    // The editor was created last and is the active window, so the click has something to change.
    expect((await nodeInfo(terminal)).active).toBe(false)
    await page.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2)
    await expect.poll(async () => (await nodeInfo(terminal)).active).toBe(true)
    const after = await settle()
    expect(after.zoom).toBe(before.zoom)
    expect(after.offset).toEqual(before.offset)
  })

  test('T-E-011 Cmd+2 on a small selected window: the settled zoom is > 1.5 and the node fills the container with a 5% margin on the limiting side', async () => {
    // 400×300 frames at about 2.4× in the default window; a smaller window would
    // ask for more than ZOOM_MAX and clamp, which breaks the 5% margin.
    const { terminal, editor } = await layout()
    await page.evaluate(() => window.__cateE2E!.clearPanelFocus())
    await page.evaluate((id) => window.__cateE2E!.focusPanel(id), (await nodeInfo(terminal)).panelId)
    await page.keyboard.press(`${MOD}+Escape`)
    await page.keyboard.press(`${MOD}+ArrowRight`)
    await expect.poll(async () => (await nodeInfo(editor)).selected).toBe(true)
    await page.keyboard.press(`${MOD}+2`)
    const settled = await settle()
    expect(settled.zoom).toBeGreaterThan(1.5)
    const container = (await page.locator('[data-canvas-container]').first().boundingBox())!
    const rect = (await getNodeRect(page, editor))!
    const gap = { left: rect.x - container.x, right: container.x + container.width - (rect.x + rect.width), top: rect.y - container.y, bottom: container.y + container.height - (rect.y + rect.height) }
    const margin = { x: container.width * 0.05, y: container.height * 0.05 }
    // The limiting side: on one axis both gaps are the 5% margin (±2px) ...
    const offX = Math.max(Math.abs(gap.left - margin.x), Math.abs(gap.right - margin.x))
    const offY = Math.max(Math.abs(gap.top - margin.y), Math.abs(gap.bottom - margin.y))
    expect(Math.min(offX, offY), JSON.stringify({ gap, margin })).toBeLessThan(2)
    // ... and on the other axis the node is no closer to the edge than the margin.
    expect(Math.min(gap.left - margin.x, gap.right - margin.x, gap.top - margin.y, gap.bottom - margin.y), JSON.stringify({ gap, margin })).toBeGreaterThan(-2)
    // Selection is unchanged by Cmd+2.
    expect((await nodeInfo(editor)).selected).toBe(true)
    expect((await nodeInfo(editor)).active).toBe(false)
  })
})

test('T-E-003 with a browser window active and the page focused, a guest Cmd+Escape leaves the window selected-not-active and the canvas as the active panel', async () => {
  // eslint-disable-next-line playwright/no-skipped-test -- deliberate platform gate: macOS-only (Requirements §2)
  test.skip(process.platform !== 'darwin', 'macOS-only verification (Requirements §2)')
  const f = switcher = await launchSwitcherFixture()
  const url = f.pageUrl('release')
  const browser = await f.browser(url, { x: 700, y: 120 })
  await focusGuest(f, url, browser.panelId)
  const before = await settleCamera(f.page)
  expect(await pressInGuest(f.app, url, { key: 'Escape', modifiers: ['meta'] })).toBe(true)
  await expect.poll(async () => (await f.page.evaluate(() => window.__cateE2E!.nodes())).find((n) => n.id === browser.nodeId)?.active, { timeout: 5_000 }).toBe(false)
  const info = (await f.page.evaluate(() => window.__cateE2E!.nodes())).find((n) => n.id === browser.nodeId)!
  expect(info.selected).toBe(true)
  expect(await f.page.evaluate(() => window.__cateE2E!.activePanelId())).toBe(await f.page.evaluate(() => window.__cateE2E!.activeCanvasPanelId()))
  const after = await f.page.evaluate(() => window.__cateE2E!.viewport())
  expect(after.zoom).toBe(before.zoom)
  expect(after.offset).toEqual(before.offset)
})

// @focus: which web contents the OS hands the next key to is real OS focus (profile, Windows stay off screen).
test('T-E-032 after Zoom to Fit from a focused browser page, the next Cmd+→ goes to the canvas, not the page', { tag: '@focus' }, async () => {
  // eslint-disable-next-line playwright/no-skipped-test -- deliberate platform gate: macOS-only (Requirements §2)
  test.skip(process.platform !== 'darwin', 'macOS-only verification')
  const f = switcher = await launchSwitcherFixture()
  const url = f.pageUrl('PageA')
  const browser = await f.browser(url, { x: 40, y: 80 })
  const editor = await f.editor({ x: 900, y: 80 })
  await takeRealFocus(f.app, f.page)
  await focusGuest(f, url, browser.panelId)
  await f.app.evaluate(({ Menu }) => {
    const view = Menu.getApplicationMenu()!.items.find(item => item.label === 'View')!
    view.submenu!.items.find(item => item.label === 'Zoom to Fit All Windows')!.click()
  })
  await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.activePanelId() === window.__cateE2E!.activeCanvasPanelId())).toBe(true)
  // Send the next physical key to the actual focus owner. pressInGuest would
  // explicitly focus the guest again, undoing the hand-off being tested.
  await f.app.evaluate(({ webContents }) => {
    const focused = webContents.getFocusedWebContents()!
    focused.sendInputEvent({ type: 'keyDown', keyCode: 'Right', modifiers: ['meta'] })
    focused.sendInputEvent({ type: 'keyUp', keyCode: 'Right', modifiers: ['meta'] })
  })
  await expect.poll(() => f.page.evaluate((id) => window.__cateE2E!.nodes().find(n => n.id === id)?.selected, editor.nodeId)).toBe(true)
  // Read the guest's keys after the canvas has handled the chord, so a late delivery is caught.
  const keys = await f.app.evaluate(async ({ webContents }, url) => {
    const guest = webContents.getAllWebContents().find(w => w.getURL().startsWith(url))!
    return guest.executeJavaScript('window.__keys') as Promise<string[]>
  }, url)
  expect(keys).not.toContain('ArrowRight')
})
