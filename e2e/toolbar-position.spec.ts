// Toolbar and Sidebar — the Toolbar position setting: Right puts the toolbar in the right rail — Phase 2 (REQ-009, REQ-011, REQ-012, REQ-013, REQ-014, REQ-015)
// Test Plan: toolbar-and-sidebar §4.2.3, §4.2.4, §4.2.5, §4.2.6, §4.2.7
// Each test launches its own app (an empty workspace folder, the welcome page of a
// workspace with no folder made through the harness,
// or the voice fixture with its fake speech service for recordings) and closes
// it in afterEach, so a failure keeps its evidence. The position is set the way
// Settings saves it (settingsSet); T-E-006 in settings-dialog.spec.ts drives the
// Settings row itself. Window sizes are set on the hidden windows with
// setBounds; nothing is shown on screen.
import { test, expect, type Page } from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication } from 'playwright'
import { launchApp, closeApp } from './fixtures/electron-app'
import { detachToWindow, focusPanel } from './fixtures/context-app'
import { card, launchVoiceMode, micLive, startRecording, type VoiceModeFixture } from './fixtures/voice-mode'
import { makeTestTemp } from '../src/test/testTempFolder'

let app: ElectronApplication | undefined
let voice: VoiceModeFixture | undefined
let workspace = ''
let userData = ''

test.beforeEach(async () => {
  workspace = makeTestTemp('toolbar-position-ws-')
  userData = makeTestTemp('toolbar-position-ud-')
  await fs.writeFile(path.join(workspace, 'notes.md'), '# Notes\n')
})

test.afterEach(async () => {
  if (app) await closeApp(app)
  app = undefined
  await voice?.close().catch(() => undefined)
  voice = undefined
  await fs.rm(workspace, { recursive: true, force: true })
  await fs.rm(userData, { recursive: true, force: true })
})

/** Launch on the empty workspace folder, or on a workspace with no folder with `folder: false`. */
async function launch(folder = true): Promise<Page> {
  const launched = await launchApp({ userDataDir: userData, env: { PI_OFFLINE: '1' } })
  app = launched.electronApp
  const page = launched.mainWindow
  if (folder) {
    const opened = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), workspace)
    // The trust prompt shows only for a folder not yet trusted.
    await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 10_000 }).catch(() => undefined)
    expect(await opened).toBe(true)
  } else {
    // A test copy starts on a folder (Remote Works Like Local REQ-020), and nothing in
    // CoOperate makes a workspace with no folder any more (REQ-033 AC6), so it is made here.
    await page.evaluate(async () => window.__cateE2E!.selectWorkspace(window.__cateE2E!.addWorkspace()))
  }
  await setWindowSize(app, page, 1600, 900)
  return page
}
/** Size a window, which stays hidden. */
async function setWindowSize(electronApp: ElectronApplication, page: Page, width: number, height: number): Promise<void> {
  const native = await electronApp.browserWindow(page)
  await native.evaluate((win, size) => win.setBounds(size), { width, height })
  await native.dispose()
}
/** Save the setting as the Settings row does; every window applies it live. */
const setPosition = (page: Page, position: 'bottom' | 'right') => page.evaluate(value => window.electronAPI.settingsSet('toolbarPosition', value), position)
const bar = (page: Page) => page.locator('[data-toolbar-card]')
const rightSide = (page: Page) => page.locator('[data-sidebar-side="right"]')
const rail = (page: Page) => page.locator('[data-sidebar-side="right"] [data-toolbar-layout="rail"]')
const railButton = (page: Page, name: RegExp) => rail(page).getByRole('button', { name })
const zoomLevel = (page: Page) => rail(page).locator('[data-toolbar-zoom-level]')
const widthOf = async (page: Page) => (await rightSide(page).boundingBox())?.width ?? 0
const showSidebar = (page: Page) => page.getByRole('button', { name: 'Show sidebar', exact: true })
const panelsOf = (page: Page, type: string) => page.evaluate(kind => window.__cateE2E!.panelIdsOfType(kind), type)
const locationOf = (page: Page, panelId: string) => page.evaluate(id => window.__cateE2E!.panelLocation(id), panelId)
/** Stub the folder picker: it counts each ask and returns no folder. */
async function stubFolderPicker(electronApp: ElectronApplication): Promise<void> {
  await electronApp.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('dialog:openFolder')
    ipcMain.handle('dialog:openFolder', () => { (globalThis as { folderAsked?: number }).folderAsked = ((globalThis as { folderAsked?: number }).folderAsked ?? 0) + 1; return null })
  })
}

test('T-E-007 Right: the rail replaces the bar with one Voice button, Voice opens between canvas and rail, and on a short window the column scrolls while zoom and Hide sidebar stay', async () => {
  const page = await launch()
  await expect(bar(page)).toBeVisible()
  await setPosition(page, 'right')

  await test.step('no floating bar, the rail at 40 px, one Voice button, the minimap button kept', async () => {
    await expect(bar(page)).toHaveCount(0)
    await expect(rail(page)).toBeVisible()
    await expect.poll(() => widthOf(page)).toBe(40)
    await expect(page.locator('[data-toolbar-voice]')).toHaveCount(1)
    await expect(page.locator('[data-testid="minimap-toggle"]')).toBeVisible()
  })

  await test.step('Voice opens its panel between the canvas and the rail', async () => {
    await rail(page).locator('[data-toolbar-voice]').click()
    await expect(page.locator('[data-voice-view]')).toBeVisible()
    await expect.poll(() => widthOf(page)).toBe(380)
    const canvas = (await page.locator('[data-canvas-area]').first().boundingBox())!
    const panel = (await page.locator('[data-voice-view]').boundingBox())!
    const railBox = (await rail(page).boundingBox())!
    expect(panel.x).toBeGreaterThanOrEqual(canvas.x + canvas.width - 1)
    expect(panel.x + panel.width).toBeLessThanOrEqual(railBox.x + 1)
    expect(railBox.width).toBeLessThanOrEqual(40)
  })

  await test.step('on a short window the button column scrolls; zoom and Hide sidebar stay in view', async () => {
    // The main window is at least 600 px tall (windowFactory), so a 150 %
    // interface size makes it short: 400 CSS px for the rail.
    await setWindowSize(app!, page, 1600, 600)
    await page.evaluate(() => window.electronAPI.settingsSet('uiScale', 1.5))
    await expect.poll(() => page.evaluate(() => innerHeight)).toBeLessThan(410)
    const column = rail(page).locator('[data-onboarding="toolbar"]')
    await expect.poll(() => column.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true)
    // The buttons keep their 32 px; the column scrolls rather than squeezing them.
    const heights = await column.locator('button').evaluateAll(buttons => buttons.map(b => b.getBoundingClientRect().height))
    expect(new Set(heights)).toEqual(new Set([32]))
    await expect(rail(page).locator('[data-toolbar-zoom]')).toBeInViewport({ ratio: 1 })
    await expect(rightSide(page).getByRole('button', { name: 'Hide sidebar', exact: true })).toBeInViewport({ ratio: 1 })
    expect((await rail(page).boundingBox())!.width).toBeLessThanOrEqual(40)
  })
})

test('T-E-008 Right on a new workspace with no folder: the rail shows, and its Terminal asks for a folder before creating anything', async () => {
  const page = await launch(false)
  await setPosition(page, 'right')
  await expect(rail(page)).toBeVisible()
  await expect(bar(page)).toHaveCount(0)
  await stubFolderPicker(app!)
  await railButton(page, /^New Terminal$/).click()
  await expect.poll(() => app!.evaluate(() => (globalThis as { folderAsked?: number }).folderAsked ?? 0)).toBe(1)
  expect(await panelsOf(page, 'terminal')).toEqual([])
})

test('T-E-009 Right with two canvases: the rail\'s buttons, zoom and activity act on the focused canvas, and a dragged Terminal lands on the canvas under the pointer', async () => {
  const page = await launch()
  await setPosition(page, 'right')
  await expect(rail(page)).toBeVisible()
  // Canvas A is the workspace's canvas; canvas B is a second canvas, split
  // beside A in the center so both are on screen.
  const [a] = await panelsOf(page, 'canvas')
  await page.evaluate(() => window.__cateE2E!.createCanvasPanel({ x: 80, y: 80 }))
  await expect.poll(async () => (await panelsOf(page, 'canvas')).length).toBe(2)
  const b = (await panelsOf(page, 'canvas')).find(id => id !== a)!
  expect(await page.evaluate(([moved, beside]) => window.__cateE2E!.movePanelToZone(moved, 'center', beside), [b, a])).toBe(true)
  const canvasA = page.locator(`[data-canvas-container][data-canvas-panel-id="${a}"]`)
  const canvasB = page.locator(`[data-canvas-container][data-canvas-panel-id="${b}"]`)
  const active = () => page.evaluate(() => window.__cateE2E!.activePanelId())
  /** Focus a canvas the way a person does: click an empty spot near its lower-left corner. */
  const clickEmpty = async (canvas: typeof canvasA) => {
    const box = (await canvas.boundingBox())!
    await page.mouse.click(box.x + 24, box.y + box.height - 24)
  }
  await expect(canvasA).toBeVisible()
  await expect(canvasB).toBeVisible()

  await test.step('with B focused (not the workspace\'s own canvas), Browser lands on B and zoom + raises B to 110 %', async () => {
    await clickEmpty(canvasB)
    await expect.poll(active).toBe(b)
    await expect(zoomLevel(page)).toHaveText('100%')
    await railButton(page, /^New Browser$/).click()
    await expect.poll(async () => (await panelsOf(page, 'browser')).length).toBe(1)
    const [browser] = await panelsOf(page, 'browser')
    expect(await locationOf(page, browser)).toEqual({ kind: 'canvas', canvasPanelId: b })
    await clickEmpty(canvasB)
    await expect.poll(active).toBe(b)
    await railButton(page, /^Zoom In/).click()
    await expect(zoomLevel(page)).toHaveText('110%')
  })

  await test.step('focusing A shows A\'s zoom, and Show agent activity toggles A', async () => {
    await clickEmpty(canvasA)
    await expect.poll(active).toBe(a)
    await expect(zoomLevel(page)).toHaveText('100%')
    const activity = rail(page).locator('[data-activity-toggle]')
    await expect(activity).toHaveAttribute('aria-pressed', 'false')
    await activity.click()
    await expect.poll(() => page.evaluate(() => window.__cateE2E!.relations()?.canvasPanelId ?? null)).toBe(a)
    await expect(activity).toHaveAttribute('aria-pressed', 'true')
    // Back on B: B kept its zoom, and its activity is off.
    await clickEmpty(canvasB)
    await expect.poll(active).toBe(b)
    await expect(zoomLevel(page)).toHaveText('110%')
    await expect(activity).toHaveAttribute('aria-pressed', 'false')
  })

  await test.step('with A focused, dragging Terminal from the rail onto B puts a terminal on B, centred at the drop point', async () => {
    await clickEmpty(canvasA)
    await expect.poll(active).toBe(a)
    const box = (await canvasB.boundingBox())!
    const drop = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    const start = (await railButton(page, /^New Terminal$/).boundingBox())!
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2)
    await page.mouse.down()
    await page.mouse.move(drop.x - 40, drop.y, { steps: 8 })
    await page.mouse.move(drop.x, drop.y, { steps: 4 })
    await page.mouse.up()
    await expect.poll(async () => (await panelsOf(page, 'terminal')).length).toBe(1)
    const [terminal] = await panelsOf(page, 'terminal')
    expect(await locationOf(page, terminal)).toEqual({ kind: 'canvas', canvasPanelId: b })
    // On screen, the terminal's window on B is centred on the drop point.
    const node = canvasB.locator('[data-node-id]').filter({ has: page.locator(`[data-dock-panel-id="${terminal}"]`) })
    await expect.poll(async () => {
      const at = (await node.boundingBox())!
      return Math.max(Math.abs(at.x + at.width / 2 - drop.x), Math.abs(at.y + at.height / 2 - drop.y))
    }).toBeLessThan(4)
  })
})

test('T-E-010 Right with Voice open: Hide sidebar removes rail and panel, Show sidebar returns both, and the New voice shortcut opens a hidden sidebar with Voice', async () => {
  test.setTimeout(180_000)
  voice = await launchVoiceMode()
  const page = voice.page
  await setWindowSize(voice.app, page, 1600, 900)
  await setPosition(page, 'right')
  await expect(rail(page)).toBeVisible()
  await rail(page).locator('[data-toolbar-voice]').click()
  await expect.poll(() => widthOf(page)).toBe(380)

  await test.step('Hide sidebar takes the rail and the panel away and shows the toggle', async () => {
    await rightSide(page).getByRole('button', { name: 'Hide sidebar', exact: true }).click()
    await expect.poll(() => widthOf(page)).toBe(0)
    await expect(showSidebar(page)).toBeVisible()
  })

  await test.step('Show sidebar brings back the rail with Voice open', async () => {
    await showSidebar(page).click()
    await expect.poll(() => widthOf(page)).toBe(380)
    await expect(page.locator('[data-voice-view]')).toBeVisible()
    await expect(rail(page).locator('[data-toolbar-voice]')).toHaveAttribute('aria-pressed', 'true')
  })

  await test.step('hidden again, the New voice shortcut opens the sidebar and Voice', async () => {
    await rightSide(page).getByRole('button', { name: 'Hide sidebar', exact: true }).click()
    await expect.poll(() => widthOf(page)).toBe(0)
    await startRecording(voice!, 's')
    await expect.poll(() => widthOf(page)).toBe(380)
    await expect(page.locator('[data-voice-view]')).toBeVisible()
    await expect(showSidebar(page)).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(card(page)).toHaveCount(0)
  })
})

test('T-E-011 a canvas detached to its own window keeps its bottom bar without Voice in both positions, and switching leaves it unchanged', async () => {
  const page = await launch()
  const [a] = await panelsOf(page, 'canvas')
  await page.evaluate(() => window.__cateE2E!.createCanvasPanel({ x: 80, y: 80 }))
  await expect.poll(async () => (await panelsOf(page, 'canvas')).length).toBe(2)
  const b = (await panelsOf(page, 'canvas')).find(id => id !== a)!
  const dock = await detachToWindow(app!, page, b)
  await setWindowSize(app!, dock, 1400, 900)
  const dockBar = dock.locator('[data-toolbar-card]')

  await expect(dockBar).toBeVisible()
  await expect(dock.locator('[data-toolbar-voice]')).toHaveCount(0)
  await setPosition(page, 'right')
  await expect(rail(page)).toBeVisible()
  await expect(bar(page)).toHaveCount(0)
  await expect(dockBar).toBeVisible()
  await expect(dock.locator('[data-toolbar-voice]')).toHaveCount(0)
  // The main window's rail acts on A, never on the detached B.
  await focusPanel(page, a)
  await railButton(page, /^New Document$/).click()
  await expect.poll(async () => (await panelsOf(page, 'editor')).length).toBe(1)
  expect(await locationOf(page, (await panelsOf(page, 'editor'))[0])).toEqual({ kind: 'canvas', canvasPanelId: a })
  await setPosition(page, 'bottom')
  await expect(bar(page)).toBeVisible()
  await expect(dockBar).toBeVisible()
  await expect(dock.locator('[data-toolbar-voice]')).toHaveCount(0)
})

test('T-E-012 switching Bottom → Right → Bottom during a recording keeps Voice open at its width, the recording running, Hand selected and the zoom', async () => {
  test.setTimeout(180_000)
  voice = await launchVoiceMode()
  const page = voice.page
  await setWindowSize(voice.app, page, 1600, 900)
  await expect(bar(page)).toBeVisible()
  const hand = page.getByTestId('canvas-tool-toggle')
  // The Voice panel's own width: the right side less the 40 px rail when it shows.
  const panelWidth = () => rightSide(page).evaluate(el => el.getBoundingClientRect().width - (el.querySelector('[data-toolbar-layout="rail"]') ? 40 : 0))
  const zoom = () => page.evaluate(() => window.__cateE2E!.zoom())

  await hand.click()
  await expect(hand).toHaveAttribute('aria-pressed', 'true')
  await page.locator('[data-toolbar-layout="horizontal"] [data-toolbar-voice]').click()
  await expect.poll(panelWidth).toBe(340)
  // Widen Voice by dragging its inner edge, and zoom in, so neither is a default.
  const edge = (await rightSide(page).locator(':scope > .cursor-col-resize').boundingBox())!
  await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2)
  await page.mouse.down()
  await page.mouse.move(edge.x + edge.width / 2 - 60, edge.y + edge.height / 2, { steps: 6 })
  await page.mouse.up()
  await expect.poll(panelWidth).toBe(400)
  await page.locator('[data-toolbar-layout="horizontal"] button[aria-label^="Zoom In"]').click()
  // Zoom In eases to its step; wait until it has arrived.
  await expect.poll(zoom).toBe(1.1)
  const zoomBefore = await zoom()
  await startRecording(voice, 's')
  const voiceNew = await page.evaluate(() => {
    const hex = getComputedStyle(document.documentElement).getPropertyValue('--voice-new').trim()
    return `rgb(${[1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`
  })

  for (const { position, rails, bars } of [{ position: 'right', rails: 1, bars: 0 }, { position: 'bottom', rails: 0, bars: 1 }] as const) {
    await test.step(`switched to ${position}`, async () => {
      await setPosition(page, position)
      await expect(rail(page)).toHaveCount(rails)
      await expect(bar(page)).toHaveCount(bars)
      await expect.poll(panelWidth).toBe(400)
      await expect(page.locator('[data-toolbar-voice]')).toHaveAttribute('aria-pressed', 'true')
      // The one Voice button, rail or bar, shows the recording in its colour.
      await expect(page.locator('[data-toolbar-voice]')).toHaveAttribute('data-voice-mode', 'new')
      await expect(page.locator('[data-toolbar-voice]')).toHaveCSS('color', voiceNew)
      await expect(card(page)).toBeVisible()
      expect(await micLive(page)).toBe(true)
      await expect(hand).toHaveAttribute('aria-pressed', 'true')
      expect(await zoom()).toBe(zoomBefore)
    })
  }
  await page.keyboard.press('Escape')
  await expect(card(page)).toHaveCount(0)
})
