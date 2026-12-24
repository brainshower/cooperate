// Board visual evidence — the body's six-line fade and the card menu's constant size at 25% and 400% zoom — Phase 5B.1 (REQ-029, REQ-054)
// Test Plan: map-panel §4.1.10, §4.1.18
// AUX-5B.1 (auxiliary, Test Plan §4.1.18) automates part of T-M-5B.1.01 and T-M-5B.1.02
// and saves their screenshots to the test's output folder (local evidence only). The
// zoom comes from a test-only harness hook, since normal zoom is clamped to 30–300%.

import { test, expect } from './fixtures/board-test'
import { bringNodeIntoView } from './fixtures/electron-app'

test('AUX-5B.1 visual evidence for the six-line fade and constant-size context menu', async ({ boardFixture: f }, info) => {
  const board = await f.create('Visual assessment')
  await f.add(board.id, 'Read the evidence', ['--description', Array.from({ length: 14 }, (_, i) => `Evidence line ${i + 1}.`).join('\n')])
  const { nodeId } = await f.showPanel()
  const face = f.boardPanel().getByRole('button', { name: 'Read the evidence', exact: true })
  await face.click()
  await expect(f.boardPanel().locator('[data-body-fade]')).toBeVisible()
  // Six lines render as an 88px clamp (Frontend Build Spec C-12: "the rendered form of six lines"; pane.ts BODY_PREVIEW_MAX_HEIGHT).
  expect(await f.boardPanel().locator('[data-body-preview]').evaluate(element => element.clientHeight)).toBe(88)
  await expect(f.boardPanel().getByRole('button', { name: 'Show more', exact: true })).toBeVisible()
  await f.boardPanel().screenshot({ path: info.outputPath('body-fade.png') })
  await f.boardPanel().getByRole('button', { name: 'Close card details' }).click()
  const widths: number[] = []
  for (const zoom of [0.25, 4]) {
    // Normal zoom is clamped to 30–300%; the spec's rendering check is 25–400%.
    await f.page.evaluate(value => window.__cateE2E!.setVisualTestZoom(value), zoom)
    await bringNodeIntoView(f.page, nodeId, { x: 360, y: 100 })
    expect(await f.page.evaluate(() => window.__cateE2E!.zoom())).toBe(zoom)
    // The card's centre: at 25% a title-only card is under 10px tall.
    await face.click({ button: 'right' })
    const menu = f.page.getByRole('menu', { name: 'Card actions' })
    await expect(menu).toBeVisible(); widths.push((await menu.boundingBox())!.width)
    await f.page.screenshot({ path: info.outputPath(`menu-${zoom}.png`) })
    await menu.getByRole('menuitem', { name: 'Open', exact: false }).click()
    // Closing the pane is not under test; at 25% its Close button is a few pixels wide and
    // at 400% it can sit outside the window, so the click is dispatched to it directly.
    await f.boardPanel().getByRole('button', { name: 'Close card details' }).dispatchEvent('click')
  }
  expect(widths[0]).toBeCloseTo(196, 0); expect(widths[1]).toBeCloseTo(widths[0], 0)
})
