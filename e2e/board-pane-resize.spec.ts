// Board detail pane resize — the dragged width does not survive closing and reopening the board — Phase 5B.1 (REQ-031)
// Test Plan: map-panel §4.1.12
// Drags the pane's left edge with the mouse, closes the board from its window's Close
// button and reopens it from the canvas Board menu (a native menu, chosen at its popup; as T-E-5B.1.10).
// The 340px clamp is unit-tested (T-U-5B.1.60).

import { test, expect, chooseNativeMenu } from './fixtures/board-test'

test('T-E-5B.1.03 the left-edge width resets after closing and reopening the board', {
  annotation: [
    { type: 'requirement', description: 'REQ-031: When the user drags the left edge of the card details pane, the pane shall resize.' },
    { type: 'requirement', description: 'REQ-031: When the user closes and reopens the board, the card details pane shall return to its default width.' },
  ],
}, async ({ boardFixture: f }) => {
  const board = await f.create()
  await f.add(board.id, 'Resizable card')
  const { nodeId } = await f.showPanel()
  const panel = f.boardPanel()
  const card = panel.getByRole('button', { name: 'Resizable card', exact: true })
  const pane = panel.getByRole('complementary', { name: 'Card details' })
  // Canvas zoom scales the bounding box, but doesn't change the pane's layout width.
  const paneWidth = () => pane.evaluate(element => (element as HTMLElement).offsetWidth)
  const defaultWidth = 340

  await test.step('Open the card and widen its details from the left edge', async () => {
    await card.click()
    await expect.poll(paneWidth).toBe(defaultWidth)
    const handle = pane.getByTestId('dock-resize-handle-horizontal')
    const box = (await handle.boundingBox())!
    await f.page.mouse.move(box.x + box.width / 2, box.y + 40)
    await f.page.mouse.down()
    await f.page.mouse.move(box.x - 100, box.y + 40, { steps: 10 })
    await f.page.mouse.up()
    await expect.poll(paneWidth).toBeGreaterThan(400)
  })

  await test.step('Close and reopen the board', async () => {
    await f.page.getByTestId(`canvas-node-${nodeId}`).getByTestId('window-close').press('Enter')
    await expect(panel).toHaveCount(0)
    await chooseNativeMenu(f, board.name)
    await f.page.getByRole('button', { name: 'Board', exact: true }).click()
    await expect(f.page.getByText('Pick a spot', { exact: false })).toBeVisible()
    await f.page.keyboard.press('1')
    await f.showPanel()
    await card.click()
  })

  await expect.poll(paneWidth).toBe(defaultWidth)
})
