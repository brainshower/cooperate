// New windows — zoom and centring after keyboard placement and background opens — Phase 27C (REQ-021)
// Test Plan: hotkey-review §4.4.1
// The agent case uses the board fixture's real terminal and CLI.
import type { Page } from 'playwright'
import { test as base, expect } from './fixtures/board-test'
import { settleCamera } from './fixtures/camera'
import { runCate } from './fixtures/workspace-cli-terminal'
import { nodeIdOf } from './fixtures/context-app'
import { closeApp, launchApp, seedTerminal } from './fixtures/electron-app'

const test = base.extend<{ canvas: Page }>({
  // eslint-disable-next-line no-empty-pattern -- Each keyboard case owns an empty canvas in a separate copy.
  canvas: async ({}, provide) => {
    const { mainWindow, electronApp } = await launchApp()
    try {
      // Sidebar restoration changes the canvas width even after the camera is idle.
      await mainWindow.getByTestId('canvas-container').waitFor()
      await mainWindow.evaluate(async () => {
        const resizing = document.getAnimations().filter(item =>
          item instanceof CSSTransition && item.transitionProperty === 'width')
        await Promise.allSettled(resizing.map(item => item.finished))
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      })
      await provide(mainWindow)
    } finally {
      await closeApp(electronApp)
    }
  },
})

async function renderedWindow(page: Page, type: 'terminal' | 'editor') {
  const panel = await page.evaluate(kind => window.__cateE2E!.panelIdsOfType(kind)[0], type)
  const id = await nodeIdOf(page, panel)
  const node = page.getByTestId(`canvas-node-${id}`)
  await expect(node).toBeVisible()
  const { zoom } = await settleCamera(page)
  const canvas = (await page.getByTestId('canvas-container').boundingBox())!
  const box = (await node.boundingBox())!
  return {
    zoom,
    dx: box.x + box.width / 2 - (canvas.x + canvas.width / 2),
    dy: box.y + box.height / 2 - (canvas.y + canvas.height / 2),
  }
}

test('T-E-27C.7.01 opening a terminal from 40% centres it at actual size', {
  annotation: { type: 'requirement', description: 'REQ-021: When the user opens a terminal from 40% with the keyboard, the canvas shall centre it at 100%.' },
}, async ({ canvas: page }) => {
  await test.step('Zoom out on an empty canvas', async () => {
    await page.evaluate(() => window.__cateE2E!.setZoom(0.4))
    expect((await settleCamera(page)).zoom).toBe(0.4)
  })

  await test.step('Open a terminal', async () => {
    await page.keyboard.press('ControlOrMeta+t')
    await expect(page.getByTestId(/^canvas-node-/)).toBeVisible()
  })

  const frame = await renderedWindow(page, 'terminal')
  expect(frame.zoom).toBe(1)
  expect(frame.dx).toBeCloseTo(0, 0)
  expect(frame.dy).toBeCloseTo(0, 0)
})

test('T-E-27C.7.02 placing a document from 150% centres it without reducing the zoom', {
  annotation: { type: 'requirement', description: 'REQ-021: When the user places a new document from 150%, the canvas shall centre it at 150%.' },
}, async ({ canvas: page }) => {
  await test.step('Zoom in on a canvas with another window', async () => {
    await seedTerminal(page)
    await page.evaluate(() => window.__cateE2E!.setZoom(1.5))
    expect((await settleCamera(page)).zoom).toBe(1.5)
  })

  await test.step('Open a document and choose the first placement spot', async () => {
    await page.keyboard.press('ControlOrMeta+Shift+e')
    await expect(page.getByTestId('canvas-placement-instructions')).toBeVisible()
    expect((await settleCamera(page)).zoom).toBeLessThan(1.5)
    await page.keyboard.press('1')
  })

  const frame = await renderedWindow(page, 'editor')
  expect(frame.zoom).toBe(1.5)
  expect(frame.dx).toBeCloseTo(0, 0)
  expect(frame.dy).toBeCloseTo(0, 0)
})

test('T-E-27C.7.03 an agent opening a browser leaves the canvas view in place', {
  annotation: { type: 'requirement', description: 'REQ-021: When an agent opens a browser, the canvas shall retain its position and zoom.' },
}, async ({ boardFixture: { page, terminal } }) => {
  const terminalWindow = page.getByTestId(`canvas-node-${terminal}`)

  const before = await test.step('Zoom out with the agent terminal in view', async () => {
    await page.evaluate(() => window.__cateE2E!.setZoom(0.4))
    const camera = await settleCamera(page)
    await expect(terminalWindow).toBeInViewport()
    return { camera, box: await terminalWindow.boundingBox() }
  })

  await test.step('Open a new browser through the agent CLI', async () => {
    const result = await runCate(page, terminal, 'browser', 'open', 'about:blank', '--json')
    const { panelId } = JSON.parse(result) as { panelId: string }
    const node = await nodeIdOf(page, panelId)
    await expect(page.getByTestId(`canvas-node-${node}`)).toBeVisible()
  })

  expect(await settleCamera(page)).toStrictEqual(before.camera)
  expect(await terminalWindow.boundingBox()).toStrictEqual(before.box)
})

test('T-E-27C.7.04 a large browser requested by an agent does not reframe the view', {
  annotation: { type: 'requirement', description: 'REQ-021: When a background browser is larger than the viewport, the canvas shall preserve its zoom and position.' },
}, async ({ boardFixture: { page, terminal } }) => {
  const before = await test.step('Start with a zoomed-in canvas', async () => {
    await page.evaluate(() => window.__cateE2E!.setZoom(1.5))
    return settleCamera(page)
  })

  await test.step('Have the agent open an explicitly sized browser', async () => {
    const result = await runCate(page, terminal, 'browser', 'open', 'about:blank', '--size', '1280x800', '--json')
    const { panelId } = JSON.parse(result) as { panelId: string }
    await expect.poll(() => page.evaluate(id => window.__cateE2E!.panelIdsOfType('browser').includes(id), panelId)).toBe(true)
  })

  expect(await settleCamera(page)).toStrictEqual(before)
})
