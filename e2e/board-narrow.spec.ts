// Narrow Panels, Board — details, settings, columns and swimlanes in a 360 px board — Smaller feature, Phase A (REQ-003, REQ-005, REQ-006, REQ-012)
// Test Plan: narrow-panels §4.3
// The board fixture (fixtures/board-test.ts), one app. The board is sized with the harness; at 360
// its title controls fold into the "More controls" native menu, chosen at its popup, while at 1010
// the settings sheet stands beside the board as a 330 px side panel. Box widths are compared in
// the page because the layout is the objective.

import { test, expect, chooseNativeMenu } from './fixtures/board-test'
import { panelTitle } from './fixtures/window-tabs'
import type { BoardFixture } from './fixtures/board'

async function choose(f: BoardFixture, label: string): Promise<void> {
  await chooseNativeMenu(f, label)
  await panelTitle(f.boardPanel()).getByRole('button', { name: 'More controls', exact: true }).click()
}

test('T-E-001 a 360 px board fills with details and settings, returns to the same place, and keeps columns and lane names readable', async ({ boardFixture: f }) => {
  const board = await f.create('Narrow', ['--columns', 'Ideas,In progress,Review,Done'])
  await f.add(board.id, 'Choose the launch date', ['--column', 'Ideas'])
  await f.add(board.id, 'Write the pricing page', ['--column', 'In progress'])
  await f.add(board.id, 'Check the emails', ['--column', 'Done', '--assign', f.actor.id])
  const { nodeId } = await f.showPanel()
  const panel = f.boardPanel()
  const scroll = panel.locator('[data-board-scroll]')
  const size = (width: number) => f.page.evaluate(({ id, width }) => window.__cateE2E!.resizeNode(id, { width, height: 580 }), { id: nodeId, width })
  await size(360)

  await test.step('columns are 264 wide, 276 apart, with the next one showing', async () => {
    const columns = panel.locator('[data-board-columns] > section')
    await expect.poll(() => columns.evaluateAll(all => all.map(column => (column as HTMLElement).offsetWidth))).toEqual([264, 264, 264, 264])
    const [first, second, area] = await Promise.all([columns.nth(0).boundingBox(), columns.nth(1).boundingBox(), scroll.boundingBox()])
    expect(second!.x - first!.x).toBeCloseTo(276, 0)
    expect(second!.x).toBeLessThan(area!.x + area!.width - 40)
  })

  await test.step('card details cover the board between the title bar and the pending strip; Close returns to the same place', async () => {
    await scroll.evaluate(element => { element.scrollLeft = 250 })
    const card = panel.getByRole('button', { name: 'Write the pricing page', exact: true })
    await card.click()
    const pane = panel.getByRole('complementary', { name: 'Card details' })
    await expect(pane).toBeVisible()
    const place = await scroll.evaluate(element => element.scrollLeft)
    expect(await pane.boundingBox()).toEqual(await scroll.boundingBox())
    await expect(panelTitle(panel)).toBeVisible()
    await pane.getByRole('button', { name: 'Close card details' }).click()
    await expect(pane).toHaveCount(0)
    expect(await scroll.evaluate(element => element.scrollLeft)).toBe(place)
    await expect(card).toHaveAttribute('data-selected', 'true')
    await expect(panel).toBeFocused()
  })

  await test.step('settings cover the board, show whole numbers, and Escape closes them', async () => {
    await choose(f, 'Board settings')
    // Focus is on Close, so Escape works with nothing else clicked.
    await f.page.keyboard.press('Escape')
    await expect(panel.locator('[data-settings-sheet]')).toHaveCount(0)
    await f.showPanel()
    await choose(f, 'Board settings')
    const sheet = panel.locator('[data-settings-sheet]')
    expect(await sheet.boundingBox()).toEqual(await scroll.boundingBox())
    await expect(panel.getByRole('button', { name: 'Release', exact: true }).or(panel.getByRole('button', { name: 'Mark seen', exact: true }))).toBeVisible()
    const minutes = sheet.getByRole('spinbutton', { name: 'Long-running after', exact: true })
    await minutes.fill('1440')
    // The spin buttons share the box: 14 px is the widest they are drawn.
    expect(await minutes.evaluate((input: HTMLInputElement) => {
      const style = getComputedStyle(input), text = document.createElement('canvas').getContext('2d')!
      text.font = style.font
      return input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 14 - text.measureText(input.value).width
    })).toBeGreaterThanOrEqual(0)
    await f.page.keyboard.press('Escape')
    await expect(sheet).toHaveCount(0)
    await expect(panel).toBeFocused()
  })

  await test.step('search opens inside the panel', async () => {
    await f.page.keyboard.press('ControlOrMeta+f')
    await f.page.keyboard.type('pricing')
    const list = f.page.getByRole('listbox')
    await expect(list).toBeVisible()
    const [results, area] = await Promise.all([list.boundingBox(), scroll.boundingBox()])
    expect(results!.x).toBeCloseTo(area!.x + 12, 0)
    expect(results!.x + results!.width).toBeCloseTo(area!.x + area!.width - 12, 0)
    await f.page.keyboard.press('Escape')
    await expect(list).toHaveCount(0)
  })

  await test.step('lane names stay in view when swimlanes are scrolled to the end, and a card there opens', async () => {
    await choose(f, 'Swimlanes')
    const lanes = panel.locator('[data-lane-name]')
    await expect(lanes).toContainText([/Board Owner/, /Unassigned/])
    // Offsets of each lane row from the board's visible left and right edges.
    const offsets = () => lanes.evaluateAll(all => all.map(row => {
      const area = row.closest('[data-board-scroll]')!, left = area.getBoundingClientRect().left
      const box = row.getBoundingClientRect(), scale = area.getBoundingClientRect().width / (area as HTMLElement).offsetWidth
      return [Math.round((box.left - left) / scale), Math.round((left + (area as HTMLElement).offsetWidth * scale - box.right) / scale)]
    }))
    const inPlace = [[12, 12], [12, 12]]
    await scroll.evaluate(element => { element.scrollLeft = 0 })
    await expect.poll(offsets, 'at the start').toEqual(inPlace)
    await scroll.evaluate(element => { element.scrollLeft = 300 })
    await expect.poll(offsets, 'part way').toEqual(inPlace)
    await scroll.evaluate(element => { element.scrollLeft = element.scrollWidth })
    await expect.poll(offsets, 'at the end').toEqual(inPlace)
    await panel.getByRole('button', { name: 'Check the emails', exact: true }).click()
    await expect(panel.getByRole('complementary', { name: 'Card details' })).toBeVisible()
  })

  await test.step('at 614 the details stand beside the board at 340', async () => {
    await size(614)
    const pane = panel.getByRole('complementary', { name: 'Card details' })
    await expect.poll(async () => (await pane.boundingBox())!.width).toBeCloseTo(340, 0)
    expect((await scroll.boundingBox())!.width).toBeCloseTo(272, 0)
  })

  await test.step('at 1010 the settings stand beside the board at 330, and the activity flags show whole numbers', async () => {
    await size(1010)
    await panelTitle(panel).getByRole('button', { name: 'Board settings', exact: true }).click()
    const sheet = panel.locator('[data-settings-sheet]')
    await expect(sheet).toBeVisible()
    // Above the 612 px narrow threshold the sheet stands beside the board instead of covering it.
    await expect(sheet).toHaveCSS('width', '330px')
    const flag = async (name: string) => {
      const input = sheet.getByRole('spinbutton', { name, exact: true })
      await expect(input).toBeVisible()
      // The spin buttons share the box: 14 px is the widest they are drawn.
      return input.evaluate((element: HTMLInputElement) => {
        const style = getComputedStyle(element), text = document.createElement('canvas').getContext('2d')!
        text.font = style.font
        return element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 14 - text.measureText(element.value).width
      })
    }
    expect(await flag('Stalled after')).toBeGreaterThanOrEqual(0)
    expect(await flag('Long-running after')).toBeGreaterThanOrEqual(0)
  })
})
