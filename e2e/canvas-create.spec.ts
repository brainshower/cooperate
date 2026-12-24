// Map Panel — boards and maps are created and reopened from the canvas, not the board panel — Phase 5B.1, 5B.2 (REQ-045)
// Test Plans: map-panel §4.1.17, new-board-map-dialog §2
// The board fixture (board-test.ts) launches one app per test and closes it after the test. The canvas
// toolbar's Board button opens a native menu; chooseNativeMenu picks the named item at Electron's
// Menu.popup boundary, since a native menu can't be clicked from Playwright. The first test also checks
// that the board panel's own chrome has no Open board… / New board… (AC 3, unit case T-U-5B.1.73).
// The map test (T-E-5B.2.28) uses the map fixture (map-test.ts) and the canvas Map button the same way.
import { windowTab } from './fixtures/window-tabs'
import { test, expect, chooseNativeMenu } from './fixtures/board-test'
import { test as mapTest } from './fixtures/map-test'
import type { MapFixture } from './fixtures/map-app'
import type { BoardFixture } from './fixtures/board'

/** chooseNativeMenu reads only the fixture's `app`; the map fixture has the same one. */
const chooseMapMenu = (f: MapFixture, label: string) => chooseNativeMenu({ app: f.app } as BoardFixture, label)

test('T-E-5B.1.09 a board is created through the canvas Board menu', {
  annotation: [
    { type: 'requirement', description: 'REQ-045: When the user completes board creation through the canvas menu, the board shall open at the picked spot.' },
    { type: 'requirement', description: 'REQ-001: The New board form shall accept a multiline description.' },
    { type: 'requirement-source', description: 'REQ-001: new-board-map-dialog' },
    { type: 'requirement', description: 'REQ-002: The New board form shall show the starting columns.' },
    { type: 'requirement-source', description: 'REQ-002: new-board-map-dialog' },
  ],
}, async ({ boardFixture: f }) => {
  await test.step('Enter the board details from the canvas menu', async () => {
    await chooseNativeMenu(f, 'New board…')
    await f.page.getByRole('button', { name: 'Board', exact: true }).click()
    const form = f.page.getByRole('form', { name: 'New board', exact: true })
    await expect(form.getByTestId('board-starting-columns')).toContainText('To-do → In-flight → Done')
    await form.getByRole('textbox', { name: 'New board name' }).fill('Canvas-created board')
    const description = form.getByTestId('tool-creation-description')
    await description.fill('Collect source material.\nCompare the findings.')
    await expect(description).toHaveValue('Collect source material.\nCompare the findings.')
    await form.getByRole('button', { name: 'Create board', exact: true }).click()
  })

  await test.step('Place the board on the canvas', async () => {
    await expect(f.page.getByText('Pick a spot', { exact: false })).toBeVisible()
    await f.page.keyboard.press('1')
    const { panelId } = await f.showPanel()
    await expect(windowTab(f.page, panelId)).toContainText('Canvas-created board')
    await expect(f.boardPanel().getByRole('button', { name: 'Open board…', exact: true })).toHaveCount(0)
    await expect(f.boardPanel().getByRole('button', { name: 'New board…', exact: true })).toHaveCount(0)
  })
})

test('T-E-5B.1.10 the canvas submenu reopens an existing closed board', {
  annotation: { type: 'requirement', description: 'REQ-045: When the user chooses a closed board in the canvas menu, the board shall reopen at the picked spot.' },
}, async ({ boardFixture: f }) => {
  const board = await f.create('Reopen from canvas'); const { nodeId } = await f.showPanel()
  await expect(f.boardPanel()).toBeVisible()
  await f.page.getByTestId(`canvas-node-${nodeId}`).getByTestId('window-close').press('Enter')
  await expect(f.boardPanel()).toHaveCount(0)
  await chooseNativeMenu(f, board.name)
  await f.page.getByRole('button', { name: 'Board', exact: true }).click()
  await expect(f.page.getByText('Pick a spot', { exact: false })).toBeVisible()
  await f.page.keyboard.press('1')
  const { panelId } = await f.showPanel(); await expect(windowTab(f.page, panelId)).toContainText(board.name)
})

mapTest('T-E-5B.2.28 a map is created through the canvas Map menu and, once closed, reopened from its submenu', {
  annotation: [
    { type: 'requirement', description: 'REQ-045: When the user chooses a closed map in the canvas menu, the map shall reopen at the picked spot.' },
    { type: 'requirement', description: 'REQ-001: The New map form shall accept a multiline description.' },
    { type: 'requirement-source', description: 'REQ-001: new-board-map-dialog' },
  ],
}, async ({ mapFixture: f }) => {
  const name = 'Canvas-created map'
  const mapButton = f.page.getByRole('button', { name: 'Map', exact: true })

  await mapTest.step('New map… on the canvas Map menu makes a map at a picked spot (AC 1)', async () => {
    await chooseMapMenu(f, 'New map…')
    await mapButton.click()
    const form = f.page.getByRole('form', { name: 'New map', exact: true })
    await form.getByRole('textbox', { name: 'New map name' }).fill(name)
    const description = form.getByTestId('tool-creation-description')
    await expect(description).toBeVisible()
    await description.fill('Start with sources.\nGroup related findings.')
    await expect(description).toHaveValue('Start with sources.\nGroup related findings.')
    await form.getByRole('button', { name: 'Create map', exact: true }).click()
    await expect(f.page.getByText('Pick a spot', { exact: false })).toBeVisible()
    await f.page.keyboard.press('1')
    const { panelId } = await f.showPanel(); await expect(windowTab(f.page, panelId)).toContainText(name)
  })

  await mapTest.step('the person closes the map panel', async () => {
    const { nodeId } = await f.showPanel()
    await f.page.getByTestId(`canvas-node-${nodeId}`).getByTestId('window-close').press('Enter')
    await expect(f.mapPanel()).toHaveCount(0)
  })

  await mapTest.step('the canvas Map submenu lists the closed map and reopens it (AC 5)', async () => {
    await chooseMapMenu(f, name)
    await mapButton.click()
    await expect(f.page.getByText('Pick a spot', { exact: false })).toBeVisible()
    await f.page.keyboard.press('1')
    const { panelId } = await f.showPanel(); await expect(windowTab(f.page, panelId)).toContainText(name)
  })
})
