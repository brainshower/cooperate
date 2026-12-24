// Keyboard Shortcuts — opening, positioning, rebinding and running rows — Phase 27D (REQ-021, REQ-022, REQ-023, REQ-024, REQ-026, REQ-027)
// Test Plan: hotkey-review §4.5
// Playwright cannot click the native Help menu, so invoke the actual first menu item in Electron.
import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import { settleCamera } from './fixtures/camera'
import { bringNodeIntoView, closeApp, focusHiddenWindow, launchApp, seedTerminal } from './fixtures/electron-app'

let app: ElectronApplication
let page: Page
const key = process.platform === 'darwin' ? '⇧⌘Y' : 'Ctrl+Shift+Y'
const helpKey = 'ControlOrMeta+Shift+h'
const view = () => page.getByTestId('quick-view')
const creating = () => view().getByTestId('quick-view-group').filter({ hasText: 'Creating' })
const newTerminal = () => view().getByTestId('quick-view-row').filter({ hasText: 'New terminal' })

test.beforeEach(async () => {
  ;({ electronApp: app, mainWindow: page } = await launchApp())
})

test.afterEach(async () => { if (app) await closeApp(app) })

async function openFloatingView() {
  await page.keyboard.press(helpKey)
  await expect(view()).toHaveAttribute('data-mode', 'floating')
  await expect(view()).toBeVisible()
}

test('T-E-27D.1.01 the shortcut toggles the quick view, Help opens it and Escape in a terminal leaves it open', {
  annotation: { type: 'requirement', description: 'REQ-022: The quick view shall toggle by key, open from Help and remain open when Escape goes to a terminal.' },
}, async () => {
  const terminal = await seedTerminal(page)
  await bringNodeIntoView(page, terminal, { x: 380, y: 180 })

  await test.step('Toggle Keyboard Shortcuts twice', async () => {
    await openFloatingView()
    await expect(view()).toBeFocused()
    await page.keyboard.press(helpKey)
    await expect(view()).toBeHidden()
  })

  await test.step('Choose the first item in Help', async () => {
    await focusHiddenWindow(app, page)
    const label = await app.evaluate(({ Menu, BrowserWindow }) => {
      const item = Menu.getApplicationMenu()!.items.find(entry => entry.role === 'help')!.submenu!.items[0]
      item.click(undefined, BrowserWindow.getFocusedWindow()!, undefined)
      return item.label
    })
    expect(label).toBe('Keyboard Shortcuts')
    await expect(view()).toBeFocused()
  })

  await test.step('Type in the terminal before pressing Escape', async () => {
    await page.getByTestId(`canvas-node-${terminal}`).click({ position: { x: 50, y: 100 } })
    await page.keyboard.type('sample')
    await expect.poll(() => page.evaluate(id => window.__cateE2E!.terminalText(id), terminal)).toContain('sample')
    await page.keyboard.press('Escape')
    await expect(view()).toBeVisible()
  })
})

test('T-E-27D.3.01 the quick view remembers Creating and the dragged position through reopening and canvas zoom', {
  annotation: [
    { type: 'requirement', description: 'REQ-024: When reopened, the quick view shall restore its last group and position.' },
    { type: 'requirement', description: 'REQ-023: The floating quick view shall keep its position and size during canvas zoom.' },
  ],
}, async () => {
  const moved = await test.step('Choose Creating and drag the header to the left', async () => {
    await openFloatingView()
    await creating().click()
    await expect(newTerminal()).toBeVisible()
    const start = (await view().boundingBox())!
    const header = (await page.getByTestId('quick-view-header').boundingBox())!
    await page.mouse.move(header.x + 80, header.y + 20)
    await page.mouse.down()
    await page.mouse.move(header.x - 20, header.y + 20, { steps: 8 })
    await page.mouse.up()
    const box = (await view().boundingBox())!
    expect(box.x).toBeCloseTo(start.x - 100, 0)
    return box
  })

  await test.step('Close and reopen at the remembered position', async () => {
    await page.getByTestId('quick-view-close').click()
    await expect(view()).toBeHidden()
    await openFloatingView()
    await expect(creating()).toHaveAttribute('aria-pressed', 'true')
    await expect(newTerminal()).toBeVisible()
    expect(await view().boundingBox()).toStrictEqual(moved)
  })

  await test.step('Zoom the canvas to 40%', async () => {
    await page.evaluate(() => window.__cateE2E!.setZoom(0.4))
    expect((await settleCamera(page)).zoom).toBe(0.4)
    expect(await view().boundingBox()).toStrictEqual(moved)
  })
})

test('T-E-27D.3.02 the tabs-only quick view makes room beside the document tab', {
  annotation: { type: 'requirement', description: 'REQ-024: When only tabs are visible, the quick view shall narrow the tab area and occupy a pane on its right.' },
}, async () => {
  const dock = page.getByTestId('dock-zone-center')

  const before = await test.step('Keep a document tab and close the canvas', async () => {
    await page.evaluate(() => {
      const h = window.__cateE2E!
      h.createDockEditor()
      h.closePanel(h.panelIdsOfType('canvas')[0])
    })
    await expect(dock.getByTestId('editor-source')).toBeVisible()
    await expect(page.getByTestId('canvas-container')).toHaveCount(0)
    return (await dock.boundingBox())!
  })

  await test.step('Check the tab area and pane share the original width', async () => {
    await page.keyboard.press(helpKey)
    await expect(view()).toHaveAttribute('data-mode', 'pane')
    await expect(view()).toBeVisible()
    const pane = (await view().boundingBox())!
    const after = (await dock.boundingBox())!
    expect(pane.width).toBe(480)
    expect(after.width + pane.width).toBeCloseTo(before.width, 0)
    expect(after.x + after.width).toBeCloseTo(pane.x, 0)
  })
})

test('T-E-27D.5.01 rebinding New Terminal in Settings updates its quick view row', {
  annotation: { type: 'requirement', description: 'REQ-026: When New Terminal is rebound, the quick view row shall show the new key without restarting.' },
}, async () => {
  await test.step('Record a replacement key in Keyboard Shortcuts', async () => {
    await page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'keyboard-shortcuts' }))
    const recorder = page.getByTestId('shortcut-newTerminal').getByTestId('shortcut-recorder')
    await recorder.click()
    await page.keyboard.press('ControlOrMeta+Shift+y')
    await expect(recorder).toHaveText(key)
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('settings-dialog')).toBeHidden()
  })

  await test.step('Read the New terminal key under Creating', async () => {
    await openFloatingView()
    await creating().click()
    await expect(newTerminal()).toContainText(key)
  })
})

test('T-E-27D.6.01 clicking New terminal from 40% opens a terminal at 100% and keeps the quick view open', {
  annotation: [
    { type: 'requirement', description: 'REQ-027: When New terminal is clicked, the quick view shall create a terminal and leave the quick view open.' },
    { type: 'requirement', description: 'REQ-021: When a terminal is created from 40%, the canvas shall show it at 100%.' },
  ],
}, async () => {
  await test.step('Zoom out on an empty canvas and open Creating', async () => {
    await page.evaluate(() => window.__cateE2E!.setZoom(0.4))
    expect((await settleCamera(page)).zoom).toBe(0.4)
    await expect(page.getByTestId(/^canvas-node-/)).toHaveCount(0)
    await openFloatingView()
    await creating().click()
  })

  await test.step('Create the terminal and wait for the camera to settle', async () => {
    await newTerminal().click()
    await expect(page.getByTestId(/^canvas-node-/)).toBeVisible()
    await expect.poll(() => page.evaluate(() => window.__cateE2E!.panelIdsOfType('terminal'))).toHaveLength(1)
    expect((await settleCamera(page)).zoom).toBe(1)
    await expect(view()).toBeVisible()
  })
})

test('T-E-27D.2.01 covering a live browser shows its still image until help closes', {
  annotation: { type: 'requirement', description: 'REQ-023: When help covers the browser, the page shall yield to its still image.' },
}, async () => {
  const id = await test.step('Place an active browser within the visible canvas', async () => {
    const panelId = await page.evaluate(() => window.__cateE2E!.createBrowser({ x: 130, y: 130 }, 'about:blank'))
    await expect(page.getByTestId(/^canvas-node-/)).toBeVisible()
    await settleCamera(page)
    await page.evaluate(panel => {
      const api = window.__cateE2E!
      const node = api.nodeForPanel(panel)!
      api.resizeNode(node, { width: 650, height: 500 })
      api.moveNode(node, { x: 130, y: 130 })
      api.setZoom(1, true)
      api.resetViewport()
      api.focusPanel(panel)
    }, panelId)
    await settleCamera(page)
    return panelId
  })

  const live = () => page.evaluate(panel => window.__cateE2E!.browserLivePages().find(item => item.panelId === panel)?.live, id)

  await test.step('Cover the browser with the floating view', async () => {
    await expect.poll(live).toBe(true)
    await openFloatingView()
    await expect.poll(live).toBe(false)
  })

  await test.step('Close help and resume the page', async () => {
    await page.getByTestId('quick-view-close').click()
    await expect.poll(live).toBe(true)
  })
})

test('T-E-27D.6.02 interactive rows highlight and still rows stay transparent under the pointer', {
  annotation: { type: 'requirement', description: 'REQ-027: When the pointer enters a row, the quick view shall highlight only an available action.' },
}, async () => {
  await openFloatingView()
  const actionable = view().getByTestId('quick-view-row').filter({ hasText: 'Zoom to fit all windows' })
  const still = view().getByTestId('quick-view-row').filter({ hasText: 'Pan the canvas' })
  const hover = await view().evaluate(element => {
    const sample = document.createElement('span')
    sample.style.backgroundColor = 'var(--surface-hover)'
    element.append(sample)
    const color = getComputedStyle(sample).backgroundColor
    sample.remove()
    return color
  })

  await test.step('Point at a runnable command', async () => {
    await actionable.hover()
    await expect(actionable).toHaveCSS('background-color', hover)
  })

  await test.step('Point at a gesture', async () => {
    await still.hover()
    await expect(still).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(still).toHaveCSS('cursor','default')
  })
})
