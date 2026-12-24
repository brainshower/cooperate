// Sections and Arranging — shared geometry — Phase 1 (REQ-006, REQ-007, REQ-008)
// Test Plan: sections-and-arranging-execution §4
// The loopback pair uses disposable profiles. Control permits only one human
// writer at a time, so both creates come from the copy in control; simultaneous
// writers from two views are proven by the model tests (T-U-008, T-I-006).
import path from 'node:path'
import type { Page } from '@playwright/test'
import { test, expect, openWorkspaceFolder, relaunchCopy, type ServerPair } from './fixtures/server-pair'
import { connectLoopback } from './fixtures/remote-connection'
import { chooseNativeMenu } from './fixtures/board-test'

async function join({ server, joining }: ServerPair) {
  const workspace = path.join(server.root, 'workspace')
  await openWorkspaceFolder(server, workspace)
  const link = await connectLoopback(joining.page, workspace)
  await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
  const canvas = await server.page.evaluate(() => window.__cateE2E!.activeCanvasPanelId())
  await expect
    .poll(() => joining.page.evaluate(() => window.__cateE2E!.activeCanvasPanelId()), { timeout: 15000 })
    .toBe(canvas)
  return link
}
/** Each section's name, canvas bounds and member ids, as this screen holds them. */
const sections = (page: Page) => page.evaluate(() => window.__cateE2E!.sections())
/** Select `ids` on the joining copy and name a section around them from the canvas menu. */
async function nameSection({ joining }: ServerPair, ids: string[], name: string) {
  const page = joining.page
  await page.evaluate((ids) => {
    const api = window.__cateE2E!
    api.clearPanelFocus()
    api.resetViewport()
    api.setZoom(0.65, true)
    api.selectRelationWindows(ids)
  }, ids)
  await chooseNativeMenu(joining, 'Create Section…')
  await page
    .locator('[data-canvas-container]')
    .first()
    .click({ button: 'right', position: { x: 40, y: 90 } })
  await page.getByRole('textbox', { name: 'Create Section' }).fill(name)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
}

test('T-E-005 a named section reaches a watching peer with the same bounds and members, an independent camera, no rename for the watcher, and is read back from disk after the server restarts', async ({ serverPair }) => {
  test.setTimeout(130000)
  const { server, joining } = serverPair
  await join(serverPair)
  const page = joining.page
  let shared: Awaited<ReturnType<typeof sections>> = []

  await test.step('A section named on the joining copy reaches the server with the same name, bounds and members', async () => {
    await server.page.evaluate(() => window.__cateE2E!.setZoom(0.4, true))
    const id = await page.evaluate(() => window.__cateE2E!.createEditor({ x: 220, y: 240 }))
    await expect(server.page.locator('[data-node-id]')).toHaveCount(1, { timeout: 15000 })
    await nameSection(serverPair, [id], 'Peer review')
    await expect.poll(() => sections(page)).toHaveLength(1)
    shared = await sections(page)
    expect(shared[0]).toMatchObject({ name: 'Peer review', memberNodeIds: [id] })
    await expect.poll(() => sections(server.page), { timeout: 10000 }).toEqual(shared)
  })

  await test.step('Each screen keeps its own camera: the title sits outside at 40% and inside at 65%', async () => {
    await expect(server.page.getByRole('button', { name: 'Peer review', exact: true })).toHaveAttribute('data-section-heading', 'outside', { timeout: 10000 })
    await expect(page.getByRole('button', { name: 'Peer review', exact: true })).toHaveAttribute('data-section-heading', 'inside')
  })

  await test.step('The watching server cannot rename the section', async () => {
    await server.page.getByRole('button', { name: 'Peer review', exact: true }).dblclick()
    await expect(server.page.getByRole('dialog', { name: 'Rename Section' })).toHaveCount(0)
    expect(await sections(server.page)).toEqual(shared)
  })

  await test.step('The server quits and starts again; reopening its folder shows the same section from disk', async () => {
    // A reload of the open window is refilled from the server's live model, so only a restart reads the saved file.
    const again = await relaunchCopy(server)
    await openWorkspaceFolder(again, path.join(again.root, 'workspace'))
    await expect.poll(() => sections(again.page), { timeout: 20000 }).toEqual(shared)
    await expect(again.page.getByRole('button', { name: 'Peer review', exact: true })).toBeVisible()
  })
})

test('T-E-006 two creates at one spot land apart, and they and their section survive a dropped link and reconnect on both screens with no orphan members', async ({ serverPair }) => {
  test.setTimeout(130000)
  const { server, joining } = serverPair
  const link = await join(serverPair)
  const page = joining.page
  const view = () => page.evaluate(() => window.__cateE2E!.nodes().map((n) => n.origin))
  let expected: Awaited<ReturnType<typeof view>> = []
  let shared: Awaited<ReturnType<typeof sections>> = []

  await test.step('Two windows created at the same spot land apart', async () => {
    await page.evaluate(() => {
      const api = window.__cateE2E!
      api.createEditor({ x: 150, y: 160 })
      api.createEditor({ x: 150, y: 160 })
    })
    await expect(server.page.locator('[data-node-id]')).toHaveCount(2, { timeout: 15000 })
    expected = await view()
    expect(expected[0]).not.toEqual(expected[1])
  })

  await test.step('A section around both reaches the server with both members', async () => {
    const ids = await page.evaluate(() => window.__cateE2E!.nodes().map((n) => n.id))
    await nameSection(serverPair, ids, 'Drafts')
    await expect.poll(() => sections(page)).toHaveLength(1)
    shared = await sections(page)
    expect([...shared[0].memberNodeIds].sort()).toEqual([...ids].sort())
    await expect.poll(() => sections(server.page), { timeout: 10000 }).toEqual(shared)
    expected = await view()
  })

  await test.step('After the link drops and reconnects, both screens hold the same windows and section, with every member present once', async () => {
    const seq = await page.evaluate((id) => window.__cateE2E!.runtimeStatusSeq(id), link.workspaceId)
    expect(
      await page.evaluate(
        (runtimeId) => window.electronAPI.runtimeE2eFault({ action: 'drop', runtimeId }),
        link.runtimeId,
      ),
    ).toEqual({ ok: true })
    await expect
      .poll(() => page.evaluate((id) => window.__cateE2E!.runtimeStatusSeq(id), link.workspaceId), {
        timeout: 15000,
      })
      .toBeGreaterThan(seq + 1)
    await expect
      .poll(() => page.evaluate((id) => window.__cateE2E!.runtimePhase(id), link.workspaceId), { timeout: 30000 })
      .toBe('connected')
    await expect.poll(view).toEqual(expected)
    expect(await server.page.evaluate(() => window.__cateE2E!.nodes().map((n) => n.origin))).toEqual(expected)
    expect(await sections(page)).toEqual(shared)
    expect(await sections(server.page)).toEqual(shared)
    const nodeIds = await page.evaluate(() => window.__cateE2E!.nodes().map((n) => n.id))
    const members = shared.flatMap((s) => s.memberNodeIds)
    expect(members.every((m) => nodeIds.includes(m))).toBe(true)
    expect(new Set(members).size).toBe(members.length)
  })
})

// A member at 225/7 touches the heading clearance after the resize. Moving
// 77 pixels up at 30% used to put it ~3e-14 canvas units outside the frame.
const heading = (page: Page) => page.getByRole('button', { name: 'Lower', exact: true })
const frame = (page: Page) => page.locator('[data-section-id]').filter({ has: heading(page) })
const take = (page: Page) => page.getByRole('button', { name: /^Take control( back)?$/ })

async function arrangeStack(pair: ServerPair, controller: Page) {
  await test.step('Create two separated sections on the joining screen', async () => {
    await join(pair)
    const page = pair.joining.page
    for (const [name, y, xs] of [['Upper', -960, [400]], ['Lower', 225 / 7, [400, 1200]]] as const) {
      const ids = await page.evaluate(({ y, xs }) => xs.map(x => {
        const api = window.__cateE2E!
        const id = api.createEditor({ x, y })
        api.resizeNode(id, { width: 600, height: 360 })
        api.moveNode(id, { x, y })
        return id
      }), { y, xs })
      await nameSection(pair, ids, name)
      await expect(page.getByRole('button', { name, exact: true })).toBeAttached()
      const saved = await sections(page)
      await expect.poll(() => sections(pair.server.page)).toEqual(saved)
    }
    if (controller === pair.server.page) await take(controller).click()
    await expect(take(controller)).toBeHidden()
  }, { box: true })
}

async function camera(page: Page, zoom: number) {
  await page.evaluate(z => {
    const api = window.__cateE2E!
    api.clearPanelFocus()
    api.setZoom(z, true)
    api.setViewport({ x: 0, y: 455 })
  }, zoom)
}

async function dragCorner(page: Page, dy: number) {
  await test.step('Drag the upper left grip of the lower frame', async () => {
    const box = (await frame(page).boundingBox())!
    const x = Math.round(box.x) + 4, y = Math.round(box.y) + 4
    await page.mouse.move(x, y)
    await expect(frame(page).locator('[data-section-corner="nw"]')).toBeVisible()
    await page.mouse.down()
    await page.mouse.move(x, y + dy, { steps: 4 })
    await page.mouse.up()
  }, { box: true })
}

const members = (page: Page) => page.evaluate(() => {
  const api = window.__cateE2E!
  const ids = api.sections().find(s => s.name === 'Lower')!.memberNodeIds
  return ids.map(id => api.nodes().find(node => node.id === id)!.origin)
})

for (const [title, from, to] of [
  ['T-E-021 the server moves a tightly resized section on the first drag after taking control from a joined screen', 'joining', 'server'],
  ['T-E-022 a joined screen moves a tightly resized section on the first drag after taking control from the server', 'server', 'joining'],
] as const) {
  test(title, async ({ serverPair }) => {
    test.setTimeout(130000)
    const source = serverPair[from].page, target = serverPair[to].page
    // Arrange independent cameras and a resize on the original controller.
    await arrangeStack(serverPair, source)
    await expect(take(target)).toBeVisible()

    await test.step('Resize to the member limit and wait for it to reach the watcher', async () => {
      await serverPair[from].app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('index.html'))!.setBounds({ width: 1360, height: 950 })
      })
      await camera(source, 0.4)
      await camera(target, 0.3)
      await dragCorner(source, 30)
      await expect.poll(async () => (await sections(target))[1].bounds.y).toBe(225 / 7 - 68)
    })

    const before = await sections(target)
    const origins = await members(target)

    // Act through the control strip and the visible section heading.
    await test.step('Take control and immediately drag the heading up 77 screen pixels', async () => {
      await take(target).click()
      await expect(take(source)).toBeVisible()
      const start = (await frame(target).boundingBox())!
      const box = (await heading(target).boundingBox())!
      const x = Math.round(box.x) + 24, y = Math.round(box.y) + 12
      await target.mouse.move(x, y)
      await target.mouse.down()
      await target.mouse.move(x, y - 77, { steps: 6 })
      const preview = (await frame(target).boundingBox())!
      expect(preview.y).toBeCloseTo(start.y - 77, 0)
      await target.mouse.up()
      await expect.poll(async () => (await sections(source))[1].bounds.y).toBeCloseTo(before[1].bounds.y - 77 / 0.3, 9)
      await expect.poll(async () => (await frame(target).boundingBox())!.y).toBeCloseTo(preview.y, 0)
    })

    // Assert both copies and the saved workspace retained the same drop.
    const committed = await sections(target)
    const expected = origins.map(p => ({ x: p.x, y: expect.closeTo(p.y - 77 / 0.3, 9) }))
    expect(committed[0]).toEqual(before[0])
    expect(committed[1]).toEqual({ ...before[1], bounds: { ...before[1].bounds, y: expect.closeTo(before[1].bounds.y - 77 / 0.3, 9) } })
    expect(await members(target)).toEqual(expected)
    expect(await members(source)).toEqual(expected)
    expect(await sections(source)).toEqual(committed)

    await test.step('Reopen the saved workspace after a clean server restart', async () => {
      const again = await relaunchCopy(serverPair.server)
      await openWorkspaceFolder(again, path.join(again.root, 'workspace'))
      await expect(heading(again.page)).toBeVisible()
      await expect.poll(() => sections(again.page)).toEqual(committed)
      expect(await members(again.page)).toEqual(expected)
    })
  })
}

test('T-E-023 resizing into another section restores the original frame on both screens', async ({ serverPair }) => {
  test.setTimeout(130000)
  const page = serverPair.joining.page
  await arrangeStack(serverPair, page)
  await camera(page, 0.4)
  const before = await sections(page)
  const start = (await frame(page).boundingBox())!
  const x = Math.round(start.x) + 4, y = Math.round(start.y) + 4

  await test.step('Start growing the lower frame into the empty gap', async () => {
    await page.mouse.move(x, y)
    await expect(frame(page).locator('[data-section-corner="nw"]')).toBeVisible()
    await page.mouse.down()
    await page.mouse.move(x, y - 40)
    await expect.poll(async () => (await frame(page).boundingBox())!.y).toBeCloseTo(start.y - 40, 0)
  })

  await test.step('Cross the upper frame and release', async () => {
    await page.mouse.move(x, y - 250)
    await expect.poll(async () => (await frame(page).boundingBox())!.y).toBeCloseTo(start.y, 0)
    await page.mouse.up()
    await take(serverPair.server.page).click()
    await expect(take(page)).toBeVisible()
    expect(await sections(page)).toEqual(before)
    expect(await sections(serverPair.server.page)).toEqual(before)
  })
})
