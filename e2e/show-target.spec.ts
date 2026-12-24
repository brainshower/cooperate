// Show target — an agent shows a board card in the running app.
// NO-TRACE: contract test for the requested agent show-target capability.

import { test, expect } from './fixtures/board-test'
import { runCate } from './fixtures/workspace-cli-terminal'

test('AUX-show-target-01 an agent brings a board card into view and selects it', async ({ boardFixture: f }) => {
  const window = await f.app.browserWindow(f.page)
  await window.evaluate(win => win.setBounds({ width: 1000, height: 700 }))
  const board = await f.create()
  for (let i = 0; i < 12; i++) await f.add(board.id, `Earlier ${i}`)
  const target = await f.add(board.id, 'Show this card')
  await f.showPanel()

  const result = JSON.parse(await runCate(f.page, f.terminal, 'show', 'board', board.id, target.id, '--json')) as { panelShown: boolean; targetShown: boolean }
  expect(result).toMatchObject({ panelShown: true, targetShown: true })
  const face = f.boardPanel().getByRole('button', { name: 'Show this card', exact: true })
  await expect(face).toHaveAttribute('data-selected', 'true')
  await expect(face).toHaveAttribute('data-show-target-pulse', '')
  // Fractional scaling can clip less than one pixel at a scroll boundary.
  await expect(face).toBeInViewport({ ratio: 0.99 })
  const card = await face.boundingBox()
  const sidebar = await f.page.locator('[data-nav-chats]').boundingBox()
  expect(card!.x).toBeGreaterThan(sidebar!.x + sidebar!.width)
})

test('AUX-show-target-03 a newly opened board does not cover another canvas panel', async ({ boardFixture: f }) => {
  const board = await f.create('Placement check')
  const target = await f.add(board.id, 'Find this card')
  const opened = await f.showPanel()
  await f.page.evaluate(({ panelId, terminal }) => {
    const api = window.__cateE2E!
    const boardNode = api.nodes().find(node => node.panelId === panelId)!
    api.closePanel(panelId)
    const view = api.viewport()
    const preferred = {
      x: (view.containerSize.width / view.zoom - boardNode.size.width) / 2 - view.offset.x / view.zoom + 40,
      y: (view.containerSize.height / view.zoom - boardNode.size.height) / 2 - view.offset.y / view.zoom + 40,
    }
    api.moveNode(terminal, { x: preferred.x + 10, y: preferred.y + 10 })
  }, { panelId: opened.panelId, terminal: f.terminal })
  await expect.poll(() => f.page.evaluate(panelId => window.electronAPI.panelAttribution(window.__cateE2E!.selectedWorkspaceId()!, panelId), opened.panelId))
    .not.toMatchObject({ ok: true })

  const result = JSON.parse(await runCate(f.page, f.terminal, 'show', 'board', board.id, target.id, '--json')) as { panelId: string; targetShown: boolean }
  expect(result.targetShown).toBe(true)
  const bounds = await f.page.evaluate(({ panelId, terminal }) => {
    const nodes = window.__cateE2E!.nodes()
    return { board: nodes.find(node => node.panelId === panelId)!, other: nodes.find(node => node.id === terminal)! }
  }, { panelId: result.panelId, terminal: f.terminal })
  const { board: shown, other } = bounds
  expect(shown.origin.x + shown.size.width <= other.origin.x || other.origin.x + other.size.width <= shown.origin.x
    || shown.origin.y + shown.size.height <= other.origin.y || other.origin.y + other.size.height <= shown.origin.y).toBe(true)
  await expect(f.boardPanel().getByRole('button', { name: 'Find this card', exact: true })).toHaveAttribute('data-selected', 'true')
})

test('AUX-show-target-04 a card added after the board was last open is shown and selected when the board reopens', async ({ boardFixture: f }) => {
  // Arrange: the board was shown once and closed; the window keeps its copy of the board as it was then.
  const board = await f.create('Reopen check')
  await f.add(board.id, 'Already there')
  const first = await f.showPanel()
  await f.page.evaluate(panelId => window.__cateE2E!.closePanel(panelId), first.panelId)
  await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('kanban'))).toEqual([])
  // The CLI routes show through main's debounced panel inventory.
  await expect.poll(() => f.page.evaluate(panelId =>
    window.__cateE2E!.windowPanelRoutes().some(panel => panel.panelId === panelId), first.panelId)).toBe(false)
  const added = await f.add(board.id, 'Added while closed')

  const result = JSON.parse(await runCate(f.page, f.terminal, 'show', 'board', board.id, added.id, '--json')) as { panelShown: boolean; targetShown: boolean }
  expect(result).toMatchObject({ panelShown: true, targetShown: true })
  await expect(f.boardPanel().getByRole('button', { name: 'Added while closed', exact: true })).toHaveAttribute('data-selected', 'true')
})
