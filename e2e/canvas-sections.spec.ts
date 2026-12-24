// Sections and Arranging — named boundaries — Phase 2 (REQ-004, REQ-008, REQ-009, REQ-011, REQ-012)
// Test Plan: sections-and-arranging-execution §4
import { test, expect, type Page } from '@playwright/test'
import type { ElectronApplication } from 'playwright'
import { launchApp, closeApp, seedTerminal, getNodeOrigin, tabGrabPoint } from './fixtures/electron-app'
import { chooseNativeMenu, readNativeMenu } from './fixtures/board-test'

let app: ElectronApplication

/** Puts back the Mac's clipboard text after a test that pasted, whether or not the test passed. */
let restoreClipboard: (() => Promise<void>) | undefined

test.afterEach(async () => {
  await restoreClipboard?.()
  restoreClipboard = undefined
  await closeApp(app)
})

async function naming() {
  const { electronApp, mainWindow: page } = await launchApp()
  app = electronApp
  const id = await seedTerminal(page, { x: 120, y: 220 })
  await page.evaluate((id) => {
    const api = window.__cateE2E!
    api.resizeNode(id, { width: 420, height: 270 })
    api.resetViewport()
    api.setZoom(0.8, true)
    api.selectRelationWindows([id])
  }, id)
  await chooseNativeMenu({ app }, 'Create Section…')
  await page
    .locator('[data-canvas-container]')
    .first()
    .click({ button: 'right', position: { x: 50, y: 95 } })
  await expect(page.getByRole('dialog', { name: 'Create Section' })).toBeVisible()
  return page
}
async function create(zoom = 0.8) {
  const page = await naming()
  await page.evaluate(z => window.__cateE2E!.setZoom(z, true), zoom)
  await page.getByRole('textbox', { name: 'Create Section' }).fill('Research')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Research', exact: true })).toBeVisible()
  return page
}
async function choose(page: Page, label: string) {
  await chooseNativeMenu({ app }, label)
  await page.locator('[data-section-heading]').click({ button: 'right' })
}
/** Drag the section heading straight down by `dy` screen pixels. */
async function dragHeading(page: Page, dy: number) {
  await test.step(`Drag the heading down ${dy} px`, async () => {
    const grip = (await page.locator('[data-section-heading]').boundingBox())!
    await page.mouse.move(grip.x + 20, grip.y + grip.height / 2)
    await page.mouse.down()
    await page.mouse.move(grip.x + 20, grip.y + grip.height / 2 + dy, { steps: 6 })
    await page.mouse.up()
  }, { box: true })
}

test('T-E-003 name, rename, move, resize, release a member, fit and dissolve with one undo step each; a cancelled rename changes nothing and a locked member moves with its section but cannot leave it', {
  annotation: [
    { type: 'requirement', description: 'REQ-004: When the user undoes a rename or dissolution, the canvas shall restore the previous section.' },
    { type: 'requirement', description: 'REQ-008: When the user undoes a move or resize, the canvas shall restore the section’s previous bounds.' },
    { type: 'requirement', description: 'REQ-012: When the user fits a section to its contents, the section shall shrink to fit its members.' },
  ],
}, async () => {
  // The exterior heading would land beneath the floating 32 px title bar.
  // Its double-click must work without a manual pan.
  const page = await create(0.35)
  const boundary = page.locator('[data-section-id]')
  const heading = page.locator('[data-section-heading]')
  const member = (await page.locator('[data-node-id]').getAttribute('data-node-id'))!
  const box = async () => (await boundary.boundingBox())!
  const undo = async () => {
    // Restoring a layout can focus its terminal, where Ctrl+Z suspends jobs on Linux.
    await page.keyboard.press('ControlOrMeta+Escape')
    await page.keyboard.press('ControlOrMeta+z')
  }

  await test.step('The heading menu lists its commands in order', async () => {
    const entries = await readNativeMenu({ app }, () => heading.click({ button: 'right' }))
    expect(entries.map((e) => e.label)).toEqual([
      'Rename Section', 'Change Color', 'Appearance', 'Arrange', 'Zoom to Section', 'Fit Section to Contents', 'Dissolve Section',
    ])
  })

  await test.step('Rename the section from its title', async () => {
    await heading.dblclick()
    await page.getByRole('textbox', { name: 'Rename Section' }).fill('Preço 世界')
    await page.keyboard.press('Enter')
    await expect(page.getByRole('button', { name: 'Preço 世界' })).toBeVisible()
  })

  await test.step('Dragging the heading moves the member with it; one undo and one redo', async () => {
    const frame = await box()
    const origin = (await getNodeOrigin(page, member))!
    const grip = (await heading.boundingBox())!
    // The member's focus glow and resize frame are separate layers; mid-drag they move with it (C-06: one copy follows).
    const windowBox = page.locator(`[data-node-id="${member}"]`)
    const keyed = page.locator(`[data-glow-for="${member}"], [data-resize-frame-for="${member}"]`)
    const tops = async () => Promise.all((await keyed.all()).map(async (el) => (await el.boundingBox())!.y))
    await expect(keyed).not.toHaveCount(0)
    const startTops = await tops(), startTop = (await windowBox.boundingBox())!.y
    await page.mouse.move(grip.x + 20, grip.y + grip.height / 2)
    await page.mouse.down()
    await page.mouse.move(grip.x + 20, grip.y + grip.height / 2 + 120, { steps: 6 })
    const shift = (await windowBox.boundingBox())!.y - startTop
    expect(shift).toBeGreaterThan(20)
    for (const [i, top] of (await tops()).entries()) expect(top - startTops[i]).toBeCloseTo(shift, 0)
    await page.mouse.up()
    await expect.poll(() => getNodeOrigin(page, member)).not.toEqual(origin)
    const moved = (await getNodeOrigin(page, member))!
    expect(moved.x).toBe(origin.x)
    expect((await box()).y - frame.y).toBeCloseTo((moved.y - origin.y) * 0.35, 0)
    await undo()
    await expect.poll(() => getNodeOrigin(page, member)).toEqual(origin)
    expect(await box()).toEqual(frame)
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect.poll(() => getNodeOrigin(page, member)).toEqual(moved)
  })

  await test.step('A corner drag grows the frame and one undo restores it', async () => {
    const frame = await box()
    await page.mouse.move(frame.x + frame.width - 4, frame.y + frame.height - 4)
    await expect(page.locator('[data-section-corner="se"]')).toBeVisible()
    await page.mouse.down()
    await page.mouse.move(frame.x + frame.width + 40, frame.y + frame.height + 40, { steps: 5 })
    await page.mouse.up()
    await expect.poll(async () => (await box()).width).toBeGreaterThan(frame.width + 30)
    await undo()
    await expect.poll(box).toEqual(frame)
  })

  await test.step('A member dragged out no longer moves with the section', async () => {
    const grab = await tabGrabPoint(page, member)
    const frame = await box()
    await page.mouse.move(grab.x, grab.y)
    await page.mouse.down()
    await page.mouse.move(grab.x + frame.width + 80, grab.y, { steps: 8 })
    await page.mouse.up()
    await expect.poll(async () => (await page.locator(`[data-node-id="${member}"]`).boundingBox())!.x).toBeGreaterThan(frame.x + frame.width)
    expect(await box()).toEqual(frame)
    const outside = await getNodeOrigin(page, member)
    const grip = (await heading.boundingBox())!
    await page.mouse.move(grip.x + 20, grip.y + grip.height / 2)
    await page.mouse.down()
    await page.mouse.move(grip.x + 20, grip.y + grip.height / 2 + 60, { steps: 5 })
    await page.mouse.up()
    await expect.poll(async () => (await box()).y).toBeGreaterThan(frame.y + 10)
    expect(await getNodeOrigin(page, member)).toEqual(outside)
    await undo()
    await expect.poll(box).toEqual(frame)
    await undo()
    await expect.poll(async () => (await page.locator(`[data-node-id="${member}"]`).boundingBox())!.x).toBeLessThan(frame.x + frame.width)
  })

  await test.step('Fit shrinks the frame and dissolve keeps the member', async () => {
    const initial = await box()
    await choose(page, 'Fit Section to Contents')
    await expect.poll(async () => (await box()).height).toBeLessThan(initial.height)
    const fitted = await box()
    await choose(page, 'Dissolve Section')
    await expect(boundary).toHaveCount(0)
    await expect(page.locator('[data-node-id]')).toHaveCount(1)
    // One undo brings back exactly the fitted frame, so dissolve was a step of its own.
    await undo()
    await expect(boundary).toHaveCount(1)
    await expect.poll(box).toEqual(fitted)
  })

  await test.step('Cancelling Rename with Escape or with Cancel keeps the name and adds no undo step', async () => {
    const fitted = await box()
    const field = page.getByRole('textbox', { name: 'Rename Section' })
    await heading.dblclick()
    await field.fill('Discarded')
    await field.press('Escape')
    await expect(field).toHaveCount(0)
    await choose(page, 'Rename Section')
    await field.fill('Discarded')
    await page.getByRole('dialog', { name: 'Rename Section' }).getByRole('button', { name: 'Cancel' }).click()
    await expect(field).toHaveCount(0)
    await expect(heading).toHaveAccessibleName('Preço 世界')
    // The next undo reverts the fit, so neither cancel recorded a step of its own.
    await undo()
    await expect.poll(async () => (await box()).height).toBeGreaterThan(fitted.height)
    await page.keyboard.press('ControlOrMeta+Shift+z')
    await expect.poll(box).toEqual(fitted)
  })

  const node = page.locator(`[data-node-id="${member}"]`)

  await test.step('A locked member travels with its heading by the same distance, stays locked, and one undo restores both', async () => {
    await node.hover()
    await node.getByRole('button', { name: 'Lock position', pressed: false }).click()
    await expect(node.getByRole('button', { name: 'Lock position', pressed: true })).toBeVisible()
    const frame = await box()
    const origin = (await getNodeOrigin(page, member))!
    await dragHeading(page, 120)
    await expect.poll(async () => (await box()).y).toBeGreaterThan(frame.y + 10)
    const moved = (await getNodeOrigin(page, member))!
    expect(moved.x).toBe(origin.x)
    expect(moved.y).toBeGreaterThan(origin.y)
    expect((await box()).y - frame.y).toBeCloseTo((moved.y - origin.y) * 0.35, 0)
    await node.hover()
    await expect(node.getByRole('button', { name: 'Lock position', pressed: true })).toBeVisible()
    await undo()
    await expect.poll(() => getNodeOrigin(page, member)).toEqual(origin)
    expect(await box()).toEqual(frame)
  })

  await test.step('The locked member cannot be dragged out of its section', async () => {
    const frame = await box()
    const origin = (await getNodeOrigin(page, member))!
    const grab = await tabGrabPoint(page, member)
    await page.mouse.move(grab.x, grab.y)
    await page.mouse.down()
    await page.mouse.move(grab.x + frame.width + 80, grab.y, { steps: 8 })
    await page.mouse.up()
    // A heading drag afterwards is the signal: it still carries the member, from where it was.
    await dragHeading(page, 60)
    await expect.poll(async () => (await box()).y).toBeGreaterThan(frame.y + 10)
    const carried = (await getNodeOrigin(page, member))!
    expect(carried.x).toBe(origin.x)
    expect((await box()).y - frame.y).toBeCloseTo((carried.y - origin.y) * 0.35, 0)
    // One undo reverts the heading drag: the refused drag recorded nothing.
    await undo()
    await expect.poll(() => getNodeOrigin(page, member)).toEqual(origin)
    expect(await box()).toEqual(frame)
  })
})

test('T-E-010 blank names stay in the dialog and Escape leaves no section', async () => {
  const page = await naming()
  const selection = () => page.evaluate(() => window.__cateE2E!.perfState().selection)
  const selected = await selection()
  expect(selected).not.toEqual([])
  const input = page.getByRole('textbox', { name: 'Create Section' })
  await input.fill('  ')
  await input.press('Enter')
  await expect(input).toBeFocused()
  await input.press('Escape')
  await expect(input).toHaveCount(0)
  await expect(page.locator('[data-section-id]')).toHaveCount(0)
  // Escape belongs to the dialog: the windows it was opened for stay selected.
  expect(await selection()).toEqual(selected)
})

test('T-E-008 tint removes the outline and corner grips follow hover', async () => {
  const page = await create()
  await choose(page, 'Purple')
  await choose(page, 'Tinted')
  const boundary = page.locator('[data-section-id]')
  await expect(boundary).toHaveCSS('box-shadow', 'none')
  await page.mouse.move(0, 0)
  await expect(page.locator('[data-section-corner]')).toHaveCount(0)
  await boundary.hover({ position: { x: 12, y: 45 } })
  await expect(page.locator('[data-section-corner]')).toHaveCount(4)
  const before = (await boundary.boundingBox())!
  // The corner strip outside the title, which sits 4 px in from this corner.
  await page.mouse.move(before.x + 2, before.y + 2)
  await page.mouse.down()
  await page.mouse.move(before.x - 22, before.y - 22, { steps: 5 })
  await page.mouse.up()
  const after = (await boundary.boundingBox())!
  expect(after.width).toBeGreaterThan(before.width + 20)
  expect(after.x + after.width).toBeCloseTo(before.x + before.width, 0)
  const sectionId = await boundary.getAttribute('data-section-id')
  const color = await page.locator('[data-section-heading]').evaluate(el => getComputedStyle(el).color)
  await page.evaluate(() => window.__cateE2E!.saveAndReloadWorkspace())
  await expect(boundary).toHaveAttribute('data-section-id', sectionId!)
  await expect(boundary).toHaveAttribute('data-appearance','tinted')
  await expect(page.locator('[data-section-heading]')).toHaveCSS('color',color)
})

test('T-E-011 heading switches sides at half zoom without scaling its text', async () => {
  const page = await create()
  const title = page.locator('[data-section-heading]')
  await page.evaluate(() => window.__cateE2E!.setZoom(0.49, true))
  await expect(title).toHaveAttribute('data-section-heading', 'outside')
  await page.evaluate(() => window.__cateE2E!.setZoom(0.5, true))
  await expect(title).toHaveAttribute('data-section-heading', 'inside')
  expect((await title.boundingBox())!.height).toBeCloseTo(29, 0)
})

test('T-E-012 outside heading travels with the preview and cancels on Escape', async () => {
  const page = await create()
  await page.evaluate(() => window.__cateE2E!.setZoom(0.4, true))
  const title = page.locator('[data-section-heading]')
  await expect(title).toHaveAttribute('data-section-heading', 'outside')
  const start = (await title.boundingBox())!
  await title.hover()
  await page.mouse.down()
  await page.mouse.move(start.x + 180, start.y + 100, { steps: 5 })
  const held = (await title.boundingBox())!
  expect(held.x).toBeGreaterThan(start.x + 25)
  expect((await page.locator('[data-section-id]').boundingBox())!.y - held.y - held.height).toBeCloseTo(9, 0)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  await expect.poll(async () => title.boundingBox()).toEqual(start)
})

async function stackedSections(page: Page) {
  // At 30% both frames extend off screen. Their gap is 1,465 canvas units (439.5 px).
  for (const [name, count, x, y, stepX, stepY] of [
    ['Research', 6, 2600.25, -5800.75, 2569, 2978],
    ['Product', 7, 2200.5, -299.75, 2005, 1090],
  ] as const) {
    await page.evaluate(({ count, x, y, stepX, stepY }) => {
      const api = window.__cateE2E!
      const ids = Array.from({ length: count }, (_, i) => {
        const point = { x: x + i % 3 * stepX, y: y + Math.floor(i / 3) * stepY }
        const id = api.createEditor(point)
        api.moveNode(id, point)
        api.resizeNode(id, { width: 1150, height: 950 })
        return id
      })
      api.clearPanelFocus()
      api.setZoom(0.3, true)
      api.setViewport({ x: 0, y: 0 })
      api.selectRelationWindows(ids)
    }, { count, x, y, stepX, stepY })
    await chooseNativeMenu({ app }, 'Create Section…')
    await page.locator('[data-canvas-container]').first().click({ button: 'right', position: { x: 45, y: 95 } })
    await page.getByRole('textbox', { name: 'Create Section' }).fill(name)
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByRole('button', { name, exact: true })).toBeAttached()
  }
  await page.evaluate(() => {
    const api = window.__cateE2E!
    api.setZoom(0.3, true)
    api.setViewport({ x: -320, y: 640 })
  })
}

async function previewMove(page: Page, dx: number, dy: number) {
  const heading = page.getByRole('button', { name: 'Product', exact: true })
  const box = (await heading.boundingBox())!
  await page.mouse.move(box.x + 20, box.y + 12)
  await page.mouse.down()
  await page.mouse.move(box.x + 20 + dx, box.y + 12 + dy, { steps: 8 })
}

test('T-E-017 at minimum zoom repeated section drops keep their previews through a focus change and reload', async () => {
  const { electronApp, mainWindow: page } = await launchApp()
  app = electronApp
  await stackedSections(page)
  const frame = page.locator('[data-section-id]').filter({ has: page.getByRole('button', { name: 'Product', exact: true }) })
  const start = (await frame.boundingBox())!

  await test.step('Move right and up, then back to the left', async () => {
    await previewMove(page, 102, -60)
    await page.mouse.up()
    await expect.poll(async () => (await frame.boundingBox())!.x).toBeCloseTo(start.x + 102, 0)
    await previewMove(page, -156, 0)
    await page.mouse.up()
    await expect.poll(async () => (await frame.boundingBox())!.x).toBeCloseTo(start.x - 54, 0)
  })

  await test.step('Move closer while a member gains focus', async () => {
    await previewMove(page, 0, -120)
    const held = (await frame.boundingBox())!
    expect(held.y).toBeCloseTo(start.y - 180, 0)
    await page.evaluate(() => {
      const api = window.__cateE2E!
      const member = api.sections().find(s => s.name === 'Product')!.memberNodeIds[0]
      api.focusPanel(api.nodes().find(n => n.id === member)!.panelId)
    })
    await page.mouse.up()
    await expect.poll(async () => frame.boundingBox()).toEqual(held)
  })

  await test.step('Move down and reload the saved workspace', async () => {
    await previewMove(page, 0, 42)
    await page.mouse.up()
    await expect.poll(async () => (await frame.boundingBox())!.y).toBeCloseTo(start.y - 138, 0)
    await previewMove(page, 0, -288)
    await page.mouse.up()
    const upper = page.locator('[data-section-id]').filter({ has: page.getByRole('button', { name: 'Research', exact: true }) })
    const top = (await upper.boundingBox())!
    await expect.poll(async () => (await frame.boundingBox())!.y - top.y - top.height).toBeCloseTo(13.5, 0)
    const saved = await page.evaluate(() => window.__cateE2E!.sections())
    await page.evaluate(() => window.__cateE2E!.saveAndReloadWorkspace())
    await expect.poll(() => page.evaluate(() => window.__cateE2E!.sections())).toEqual(saved)
    await expect(frame).toBeVisible()
  })
})

test('T-E-018 a straight upward drop at minimum zoom keeps the preview when capture ends just before release', async () => {
  const { electronApp, mainWindow: page } = await launchApp()
  app = electronApp
  await stackedSections(page)
  const heading = page.getByRole('button', { name: 'Product', exact: true })
  const frame = page.locator('[data-section-id]').filter({ has: heading })
  const start = (await frame.boundingBox())!
  // Remember the real mouse pointer so Chromium can end capture before the
  // mouse-up, as observed on macOS. Playwright normally releases it afterwards.
  await heading.evaluate(el => {
    el.addEventListener('gotpointercapture', event => {
      el.dataset.dragPointer = String((event as PointerEvent).pointerId)
    }, { once: true })
  })
  await previewMove(page, 0, -240)
  const held = (await frame.boundingBox())!
  expect(held.y).toBeCloseTo(start.y - 240, 0)
  await heading.evaluate(el => {
    el.addEventListener('lostpointercapture', event => {
      el.dataset.releasedButtons = String((event as PointerEvent).buttons)
    }, { once: true })
    el.releasePointerCapture(Number(el.dataset.dragPointer))
  })
  await page.mouse.up()
  await expect(heading).toHaveAttribute('data-released-buttons', '0')
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.sections()[1].bounds.y)).toBeCloseTo(-1179.75, 1)
  await expect.poll(async () => (await frame.boundingBox())!.y).toBeCloseTo(held.y, 0)
  await page.evaluate(() => window.__cateE2E!.saveAndReloadWorkspace())
  await expect.poll(async () => (await frame.boundingBox())!.y).toBeCloseTo(held.y, 0)
})

test('T-E-019 the title has no grip, sits 4 px into the corner, keeps 80 px for a short name and wins over the corner resize', async () => {
  const page = await create()
  const boundary = page.locator('[data-section-id]')
  const heading = page.locator('[data-section-heading]')
  const box = async () => (await boundary.boundingBox())!
  const sections = () => page.evaluate(() => window.__cateE2E!.sections())

  await test.step('At 100% the title is tucked 4 px into the corner, shows only its name and has no border', async () => {
    await page.evaluate(() => window.__cateE2E!.setZoom(1, true))
    await expect(heading).toHaveAttribute('data-section-heading', 'inside')
    const frame = await box(), title = (await heading.boundingBox())!
    expect(title.x - frame.x).toBeCloseTo(4, 0)
    expect(title.y - frame.y).toBeCloseTo(4, 0)
    expect(title.height).toBeCloseTo(29, 0)
    expect(await heading.evaluate((el) => [el.children.length, el.textContent])).toEqual([1, 'Research'])
    await expect(heading).toHaveCSS('border-top-width', '0px')
    await expect(heading).toHaveCSS('border-top-left-radius', '6px')
  })

  await test.step('A one-letter name keeps the title 80 px wide', async () => {
    await heading.dblclick()
    await page.getByRole('textbox', { name: 'Rename Section' }).fill('Q')
    await page.keyboard.press('Enter')
    await expect(page.getByRole('button', { name: 'Q', exact: true })).toBeVisible()
    expect((await heading.boundingBox())!.width).toBeCloseTo(80, 0)
  })

  await test.step('A press on the title where it overlaps the corner resize target moves the section', async () => {
    await boundary.hover({ position: { x: 200, y: 60 } })
    await expect(page.locator('[data-section-corner="nw"]')).toBeVisible()
    const [before] = await sections()
    const title = (await heading.boundingBox())!
    // 3 px into the title is still inside the 19 px corner square (7 px from the section's corner).
    await page.mouse.move(title.x + 3, title.y + 10)
    await page.mouse.down()
    await page.mouse.move(title.x + 63, title.y + 50, { steps: 5 })
    await page.mouse.up()
    await expect.poll(async () => (await sections())[0].bounds.x).not.toBe(before.bounds.x)
    const [after] = await sections()
    expect([after.bounds.w, after.bounds.h]).toEqual([before.bounds.w, before.bounds.h])
    expect(after.bounds.x - before.bounds.x).toBeCloseTo(60, 0)
    expect(after.bounds.y - before.bounds.y).toBeCloseTo(40, 0)
  })

  await test.step('The strip of the corner outside the title still resizes, keeping the opposite corner', async () => {
    await boundary.hover({ position: { x: 200, y: 60 } })
    await expect(page.locator('[data-section-corner="nw"]')).toBeVisible()
    const [before] = await sections()
    const frame = await box()
    await page.mouse.move(frame.x + 1.5, frame.y + 1.5)
    await page.mouse.down()
    await page.mouse.move(frame.x - 38.5, frame.y - 28.5, { steps: 5 })
    await page.mouse.up()
    await expect.poll(async () => (await sections())[0].bounds.w).toBeGreaterThan(before.bounds.w)
    const [after] = await sections()
    expect(after.bounds.x + after.bounds.w).toBeCloseTo(before.bounds.x + before.bounds.w, 0)
    expect(after.bounds.y + after.bounds.h).toBeCloseTo(before.bounds.y + before.bounds.h, 0)
  })

  await test.step('Above the section, below 50%, the one-letter title is 80 px wide, has no grip and stays 9 px over the edge', async () => {
    await page.evaluate(() => window.__cateE2E!.setZoom(0.4, true))
    await expect(heading).toHaveAttribute('data-section-heading', 'outside')
    const title = (await heading.boundingBox())!
    expect(title.width).toBeCloseTo(80, 0)
    expect(await heading.evaluate((el) => [el.children.length, el.textContent])).toEqual([1, 'Q'])
    expect((await box()).y - title.y - title.height).toBeCloseTo(9, 0)
  })
})

test('T-E-020 a section name stops at 60 characters whether typed or pasted, and the title shows the cut name', async () => {
  const page = await naming()
  const input = page.getByRole('textbox', { name: 'Create Section' })
  const sixty = 'Quarterly planning, research notes and everything we found 1'
  expect([...sixty]).toHaveLength(60)
  // The paste uses the Mac's clipboard: keep what is on it and put it back afterwards.
  const kept = await app.evaluate(({ clipboard }) => clipboard.readText())
  const owner = app
  restoreClipboard = async () => { await owner.evaluate(({ clipboard }, text) => clipboard.writeText(text), kept) }

  await test.step('Pasting a 100-character name keeps its first 60', async () => {
    await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), sixty + 'x'.repeat(40))
    await input.focus()
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.press('ControlOrMeta+v')
    await expect(input).toHaveValue(sixty)
  })

  await test.step('Typing past 60 adds nothing', async () => {
    await input.press('End')
    await page.keyboard.type('more')
    await expect(input).toHaveValue(sixty)
  })

  await test.step('Typing a name from scratch stops at 60', async () => {
    await input.fill('')
    await page.keyboard.type('a'.repeat(70))
    await expect(input).toHaveValue('a'.repeat(60))
  })

  await test.step('Saving shows the 60-character name in full as the title and saves it', async () => {
    await input.fill('')
    await input.pressSequentially(sixty + 'xyz')
    await expect(input).toHaveValue(sixty)
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByRole('button', { name: sixty, exact: true })).toBeVisible()
    expect((await page.evaluate(() => window.__cateE2E!.sections())).map((s) => s.name)).toEqual([sixty])
  })

  await test.step('Renaming opens with the saved name and still stops at 60', async () => {
    await page.getByRole('button', { name: sixty, exact: true }).dblclick()
    const rename = page.getByRole('textbox', { name: 'Rename Section' })
    await expect(rename).toHaveValue(sixty)
    await rename.press('End')
    await page.keyboard.type('!')
    await expect(rename).toHaveValue(sixty)
    // Typing at the start of a full name adds nothing either: no character is pushed off the end.
    await rename.press('Home')
    await page.keyboard.type('!')
    await expect(rename).toHaveValue(sixty)
  })

})
