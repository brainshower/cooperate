// Toolbar and Sidebar — Voice in the toolbar, the measured fold, the tabs-only rail — Phase 1 (REQ-001, REQ-002, REQ-003, REQ-004, REQ-005, REQ-007, REQ-008)
// Test Plan: toolbar-and-sidebar §4.1.1, §4.1.3, §4.1.5, §4.1.7, §4.1.8
// The microphone moved from the right rail into the canvas toolbar. Each test
// launches its own app on its own empty workspace folder (or, for the recording
// colour, the voice fixture with its fake speech service; for the voice point,
// the switcher fixture with an injected voice conversation) and closes it in
// afterEach, so a failure keeps its evidence. Window sizes are set on the hidden
// window with setBounds; nothing is shown on screen.
import { test, expect, type Page } from '@playwright/test'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { ElectronApplication } from 'playwright'
import { launchApp, closeApp } from './fixtures/electron-app'
import { card, launchVoiceMode, micLive, startRecording, type VoiceModeFixture } from './fixtures/voice-mode'
import type { SwitcherFixture } from './fixtures/switcher-app'
import { pulsesOf } from './fixtures/show-related'
import { boxOf, close, iconBox, mid, onBorder, rgb, seedVoicePoint, settledEnds, VOICE_COLOR } from './fixtures/voice-point'
import { makeTestTemp } from '../src/test/testTempFolder'

let app: ElectronApplication | undefined
let voice: VoiceModeFixture | undefined
let points: SwitcherFixture | undefined
let workspace = ''
let userData = ''

test.beforeEach(async () => {
  workspace = makeTestTemp('toolbar-voice-ws-')
  userData = makeTestTemp('toolbar-voice-ud-')
  await fs.writeFile(path.join(workspace, 'notes.md'), '# Notes\n')
})

test.afterEach(async () => {
  if (app) await closeApp(app)
  app = undefined
  await voice?.close().catch(() => undefined)
  voice = undefined
  await points?.close(); points = undefined
  await fs.rm(workspace, { recursive: true, force: true })
  await fs.rm(userData, { recursive: true, force: true })
})

async function launch(): Promise<Page> {
  const launched = await launchApp({ userDataDir: userData, env: { PI_OFFLINE: '1' } })
  app = launched.electronApp
  const page = launched.mainWindow
  const opened = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), workspace)
  // The trust prompt shows only for a folder not yet trusted.
  await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 10_000 }).catch(() => undefined)
  expect(await opened).toBe(true)
  return page
}
/** Size the main window, which stays hidden. */
async function setWindowWidth(electronApp: ElectronApplication, page: Page, width: number, height = 900): Promise<void> {
  const native = await electronApp.browserWindow(page)
  await native.evaluate((win, size) => win.setBounds(size), { width, height })
  await native.dispose()
}
const barVoice = (page: Page) => page.locator('[data-toolbar-layout="horizontal"] [data-toolbar-voice]')
const rightSide = (page: Page) => page.locator('[data-sidebar-side="right"]')
const panelClose = (page: Page) => page.locator('[data-voice-panel-close]')
const rail = (page: Page) => page.locator('[data-sidebar-side="right"] [data-toolbar-layout="rail"]')
const widthOf = async (page: Page) => (await rightSide(page).boundingBox())?.width ?? 0
/** The horizontal bar's buttons and dividers, in order: a label's first word, `|` for a divider. */
const barSequence = (page: Page) => page.locator('[data-toolbar-layout="horizontal"]').evaluate(el =>
  [...el.querySelectorAll('button, [data-toolbar-divider]')].map(node => (node.hasAttribute('data-toolbar-divider') ? '|' : (node.getAttribute('aria-label') ?? '').split(/[ .(]/)[0])))

test('T-E-001 the bottom bar\'s Voice button sits between the creation group and Show agent activity and opens and closes the Voice panel, with no rail', async () => {
  const page = await launch()
  await setWindowWidth(app!, page, 1600)
  await expect(barVoice(page)).toBeVisible()

  await test.step('Voice has its own group, just before Show agent activity', async () => {
    const sequence = await barSequence(page)
    const at = sequence.indexOf('Voice')
    expect(sequence.slice(at - 3, at + 2)).toEqual(['Board', 'Map', '|', 'Voice', 'Show'])
    expect(sequence.filter(label => label === 'Voice')).toHaveLength(1)
  })

  await test.step('with Voice closed there is no rail and no Show sidebar toggle', async () => {
    await expect(page.locator('[data-sidebar-view]')).toHaveCount(0)
    await expect(rail(page)).toHaveCount(0)
    await expect.poll(() => widthOf(page)).toBe(0)
    await expect(page.getByRole('button', { name: 'Show sidebar', exact: true })).toHaveCount(0)
  })

  await test.step('clicking Voice opens the panel alone, and the button shows it is open', async () => {
    await barVoice(page).click()
    await expect(page.locator('[data-voice-view]')).toBeVisible()
    await expect.poll(() => widthOf(page)).toBe(340)
    await expect(barVoice(page)).toHaveAttribute('aria-pressed', 'true')
    await expect(rail(page)).toHaveCount(0)
    await expect(panelClose(page)).toBeVisible()
  })

  await test.step('clicking Voice again closes it', async () => {
    await barVoice(page).click()
    await expect.poll(() => widthOf(page)).toBe(0)
    await expect(barVoice(page)).toHaveAttribute('aria-pressed', 'false')
  })

  await test.step('Tab reaches it, Enter and Space work it, and the panel\'s close button closes it', async () => {
    // Reached by keyboard from the button before it (the divider between them takes no focus).
    await barVoice(page).locator('xpath=preceding::button[1]').focus()
    await page.keyboard.press('Tab')
    await expect(barVoice(page)).toBeFocused()
    await page.keyboard.press('Enter')
    await expect.poll(() => widthOf(page)).toBe(340)
    await expect(barVoice(page)).toBeFocused()
    await page.keyboard.press('Space')
    await expect.poll(() => widthOf(page)).toBe(0)
    await page.keyboard.press('Space')
    await expect.poll(() => widthOf(page)).toBe(340)
    await panelClose(page).click()
    await expect.poll(() => widthOf(page)).toBe(0)
    expect(await page.evaluate(() => window.__cateE2E!.sidebarState())).toMatchObject({ rightHidden: false, activeRight: null })
    await expect(page.getByRole('button', { name: 'Show sidebar', exact: true })).toHaveCount(0)
  })
})

test('T-E-013 a workspace with no folder shows the bar with Voice; Voice opens there, and Terminal asks for a folder before creating anything', async () => {
  const launched = await launchApp({ userDataDir: userData, env: { PI_OFFLINE: '1' } })
  app = launched.electronApp
  const page = launched.mainWindow
  await setWindowWidth(app, page, 1600)
  // No folder chosen. Nothing in CoOperate makes such a workspace any more (Remote Works
  // Like Local REQ-033 AC6, and the welcome page went), so it is made through the harness.
  const workspaceId = await page.evaluate(async () => { const id = window.__cateE2E!.addWorkspace(); await window.__cateE2E!.selectWorkspace(id); return id })
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())).toBe(workspaceId)
  await expect(barVoice(page)).toBeVisible()

  await test.step('Voice opens the panel', async () => {
    await barVoice(page).click()
    await expect.poll(() => widthOf(page)).toBe(340)
    await barVoice(page).click()
    await expect.poll(() => widthOf(page)).toBe(0)
  })

  await test.step('Terminal asks for a folder first; cancelling it creates nothing', async () => {
    await app!.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('dialog:openFolder')
      ipcMain.handle('dialog:openFolder', () => { (globalThis as { folderAsked?: number }).folderAsked = ((globalThis as { folderAsked?: number }).folderAsked ?? 0) + 1; return null })
    })
    await page.locator('[data-toolbar-layout="horizontal"]').getByRole('button', { name: /^New Terminal$/ }).click()
    await expect.poll(() => app!.evaluate(() => (globalThis as { folderAsked?: number }).folderAsked ?? 0)).toBe(1)
    expect(await page.evaluate(() => window.__cateE2E!.panelIdsOfType('terminal'))).toEqual([])
  })
})

test('T-E-002 a voice-mode recording colours the toolbar\'s Voice button blue, and the colour goes when the recording is cancelled', async () => {
  test.setTimeout(180_000)
  voice = await launchVoiceMode()
  const page = voice.page
  await setWindowWidth(voice.app, page, 1600)
  const button = barVoice(page)
  await expect(button).toBeVisible()
  await expect(button).not.toHaveAttribute('data-voice-mode', /.+/)

  await startRecording(voice, 's')
  await expect(button).toHaveAttribute('data-voice-mode', 'new')
  const voiceNew = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--voice-new').trim())
  const rgb = (hex: string) => `rgb(${[1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`
  await expect(button).toHaveCSS('color', rgb(voiceNew))

  await page.keyboard.press('Escape')
  await expect(card(page)).toHaveCount(0)
  await expect.poll(() => micLive(page)).toBe(false)
  await expect(button).not.toHaveAttribute('data-voice-mode', /.+/)
})

test('T-E-003 with Show agent activity on and Voice closed, a voice conversation\'s activity line starts at the toolbar Voice button\'s centre', async () => {
  const { f, editor, actorId, write } = await seedVoicePoint()
  points = f
  await write()
  await expect.poll(async () => (await pulsesOf(f.page)).map(p => [p.verb, p.from, p.to, p.actorId, p.color])).toEqual([['wrote', 'voice', editor.nodeId, actorId, VOICE_COLOR]])
  const ends = await settledEnds(f.page)
  // Within 1.5 px of the button's centre (the plan allows 4).
  expect(close(ends.from, mid((await iconBox(f.page))!))).toBe(true)
  expect(onBorder(ends.to, (await boxOf(f.page, `[data-node-id="${editor.nodeId}"]`))!)).toBe(true)
  const id = (await pulsesOf(f.page))[0].id
  const head = f.page.locator(`[data-relation-voice-layer] [data-relation-pulse="${id}"] circle:nth-of-type(2)`)
  await expect(head).toHaveCSS('fill', rgb(VOICE_COLOR))
  // Drawn in the screen layer, not the canvas's.
  await expect(f.page.locator(`[data-relation-layer] [data-relation-pulse="${id}"]`)).toHaveCount(0)
})

test('T-E-004 narrowing the canvas folds the bar into the compact button before it reaches the minimap button, and the compact column still holds Voice', async () => {
  const page = await launch()
  await setWindowWidth(app!, page, 1600)
  await expect(barVoice(page)).toBeVisible()
  await barVoice(page).click()
  await expect.poll(() => widthOf(page)).toBe(340)

  // At every width the horizontal bar, when shown, lies inside its canvas and clear of the minimap button.
  const fits = () => page.evaluate(() => {
    const card = document.querySelector('[data-toolbar-layout="horizontal"]')?.closest('[data-toolbar-card]')
    if (!card) return 'compact'
    const area = card.closest('[data-canvas-area]')!.getBoundingClientRect()
    const box = card.getBoundingClientRect()
    const minimap = document.querySelector('[data-testid="minimap-toggle"]')!.getBoundingClientRect()
    const inside = box.left >= area.left && box.right <= area.right
    const clear = box.right <= minimap.left || box.left >= minimap.right || box.bottom <= minimap.top || box.top >= minimap.bottom
    return inside && clear ? 'horizontal, clear' : `overlap: bar ${box.left}–${box.right}, minimap ${minimap.left}–${minimap.right}, canvas ${area.left}–${area.right}`
  })
  for (const width of [1600, 1400, 1300, 1200, 1100, 1000, 900]) {
    await setWindowWidth(app!, page, width)
    await expect.poll(fits, { message: `window ${width}` }).toMatch(/^(horizontal, clear|compact)$/)
  }
  await expect(page.locator('[data-toolbar-layout="horizontal"]')).toHaveCount(0)

  // The compact button reveals a column with Voice (still shown as open).
  await page.getByRole('button', { name: 'Toolbar', exact: true }).hover()
  const compactVoice = page.locator('[data-toolbar-layout="compact"] [data-toolbar-voice]')
  await expect(compactVoice).toBeVisible()
  await expect(compactVoice).toHaveAttribute('aria-pressed', 'true')
})

test('T-E-005 a workspace with no canvas shows the rail: Terminal opens a tab, Voice opens the panel, and the rail comes back after a canvas is added and closed', async () => {
  const page = await launch()
  await setWindowWidth(app!, page, 1600)
  await expect(barVoice(page)).toBeVisible()
  const panelsOf = (type: string) => page.evaluate(kind => window.__cateE2E!.panelIdsOfType(kind), type)
  const closeCanvases = async () => {
    await app!.evaluate(({ ipcMain }) => { ipcMain.removeHandler('dialog:confirmCloseCanvas'); ipcMain.handle('dialog:confirmCloseCanvas', () => 'close') })
    for (const canvas of await panelsOf('canvas')) await page.evaluate(id => window.__cateE2E!.closePanel(id), canvas)
    await expect.poll(() => panelsOf('canvas')).toEqual([])
  }

  await test.step('closing the last canvas shows the rail, with the canvas-free buttons and Voice', async () => {
    // A tab first, so closing the canvas leaves the window tabs-only.
    await page.evaluate(() => window.__cateE2E!.createDockEditor('center'))
    await expect.poll(() => panelsOf('editor')).toHaveLength(1)
    await closeCanvases()
    await expect(rail(page)).toBeVisible()
    await expect.poll(() => widthOf(page)).toBe(40)
    const labels = await rail(page).evaluate(el => [...el.querySelectorAll('button, [data-toolbar-divider]')].map(node => (node.hasAttribute('data-toolbar-divider') ? '|' : (node.getAttribute('aria-label') ?? ''))))
    expect(labels).toStrictEqual(['New Terminal', 'New Browser', 'New Document', 'New Agent Chat', 'Board', 'Map', '|', 'Voice'])
  })

  await test.step('Terminal opens a terminal as a tab in the centre', async () => {
    await rail(page).getByRole('button', { name: /^New Terminal$/ }).click()
    await expect.poll(() => panelsOf('terminal')).toHaveLength(1)
    const [terminal] = await panelsOf('terminal')
    await expect(page.locator(`[data-dock-zone="center"] [data-dock-panel-id="${terminal}"]`).first()).toBeVisible()
  })

  await test.step('Voice opens the panel beside the rail', async () => {
    await rail(page).locator('[data-toolbar-voice]').click()
    await expect(page.locator('[data-voice-view]')).toBeVisible()
    await expect.poll(() => widthOf(page)).toBe(380)
    await rail(page).locator('[data-toolbar-voice]').click()
    await expect.poll(() => widthOf(page)).toBe(40)
  })

  await test.step('a new canvas takes the rail away; closing it brings the rail back', async () => {
    await page.evaluate(() => window.__cateE2E!.createCanvasPanel({ x: 100, y: 100 }))
    await expect.poll(() => panelsOf('canvas')).toHaveLength(1)
    await expect(rail(page)).toHaveCount(0)
    await expect.poll(() => widthOf(page)).toBe(0)
    await closeCanvases()
    await expect(rail(page)).toBeVisible()
  })
})
