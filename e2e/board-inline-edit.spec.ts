// Board editing — rename an existing card on its face and edit both fields in details — Phase 5.1 (REQ-001, REQ-002)
// Test Plan: item-editing §2
// Use the board fixture to seed an existing card, then real pointer and keyboard input.
import { test, expect } from './fixtures/board-test'

test('T-E-5.1.901 a card title edited in place and its slideout changes survive reopening', async ({ boardFixture: f }) => {
  // Arrange
  const board = await f.create()
  await f.add(board.id, 'Alpha')
  await f.showPanel()
  const panel = f.boardPanel()
  const pane = panel.getByRole('complementary', { name: 'Card details' })

  // Act and assert through the visible item and its slideout.
  await test.step('Double-click the existing title and save in place', async () => {
    await panel.getByText('Alpha', { exact: true }).dblclick()
    const editor = panel.getByRole('textbox', { name: 'Edit title', exact: true })
    await expect(editor).toBeFocused()
    await expect(editor).toHaveValue('Alpha')
    await expect(pane).toHaveCount(0)
    await editor.fill('Updated')
    await editor.press('Enter')
    await expect(panel.getByText('Updated', { exact: true })).toBeVisible()
  })

  await test.step('Use both pencils in the slideout', async () => {
    await panel.getByText('Updated', { exact: true }).click()
    await pane.getByRole('button', { name: 'Edit title' }).click()
    const title = pane.getByRole('textbox', { name: 'Title', exact: true })
    await expect(title).toBeFocused()
    await expect(title).toHaveValue('Updated')
    await title.fill('Revised')
    await title.press('Enter')
    await expect(panel.getByText('Revised', { exact: true })).toBeVisible()
    await pane.getByRole('button', { name: 'Edit description' }).click()
    await pane.getByRole('textbox', { name: 'Description' }).fill('New details')
    await pane.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(pane.getByText('New details', { exact: true })).toBeVisible()
  })

  await test.step('Reopen the edited card', async () => {
    await pane.getByRole('button', { name: 'Close card details' }).click()
    await panel.getByText('Revised', { exact: true }).click()
    await expect(pane.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue('Revised')
    await expect(pane.getByText('New details', { exact: true })).toBeVisible()
  })
})
