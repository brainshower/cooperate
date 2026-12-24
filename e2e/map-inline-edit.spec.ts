// Map editing — rename an existing node on its face and edit both fields in details — Phase 5B.2 (REQ-001, REQ-002)
// Test Plan: item-editing §2
// Use the map fixture to seed an existing node, then real pointer and keyboard input.
import { test, expect } from './fixtures/map-test'
import { face, tree } from './fixtures/map-app'

test('T-E-5B.2.901 a node title edited in place and its slideout changes survive reopening and the node margin still drills in', async ({ mapFixture: f }) => {
  // Arrange
  await tree(f)
  const panel = f.mapPanel()
  const pane = panel.getByRole('complementary', { name: 'Node details' })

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

  await test.step('Reopen the edited node', async () => {
    await pane.getByRole('button', { name: 'Close node details' }).click()
    await panel.getByText('Revised', { exact: true }).click()
    await expect(pane.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue('Revised')
    await expect(pane.getByText('New details', { exact: true })).toBeVisible()
  })

  await test.step('Drill into the renamed parent from its margin', async () => {
    await pane.getByRole('button', { name: 'Close node details' }).click()
    await face(f, 'Revised').dblclick({ position: { x: 4, y: 6 } })
    await expect(face(f, 'Beta')).toBeVisible()
    await expect(face(f, 'Revised')).toHaveCount(0)
  })
})
