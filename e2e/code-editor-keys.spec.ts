// Code editor — autocomplete and canvas tool shortcuts — Phase 27A (REQ-007)
// Test Plan: hotkey-review §4.1.7
import { test as base, expect, type Page } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { closeApp } from './fixtures/electron-app'
import { chooserProfile, launchCopy, seedProfile } from './fixtures/workspace-chooser'

const test = base.extend<{ editor: { page: Page; panel: string } }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright fixture without dependencies.
  editor: async ({}, provide) => {
    const profile = chooserProfile()
    const root = profile.folder('Code')
    seedProfile(profile.userDataDir, { trusted: [root] })
    const file = path.join(root, 'words.txt')
    await writeFile(file, 'sunflower\nsun')
    const { app, page } = await launchCopy(profile, root)
    try {
      const panel = await page.evaluate(file => window.__cateE2E!.openFile(file, { x: 120, y: 120 }), file)
      await provide({ page, panel })
    } finally {
      await closeApp(app)
      profile.remove()
    }
  },
})

test('T-E-27A.7.01 Control Space completes a word in the editor and switches tools on the canvas', {
  annotation: [
    { type: 'requirement', description: 'REQ-007: When Control Space is pressed in the code editor, the editor shall open autocomplete without changing the canvas tool.' },
    { type: 'requirement', description: 'REQ-007: When Control Space is pressed on the canvas, the tool shall switch from Select to Hand.' },
  ],
}, async ({ editor: { page, panel } }) => {
  const source = page.getByTestId('editor-source')
  const tool = page.getByTestId('canvas-tool-toggle')

  await test.step('Complete the second word using the suggestion from the first line', async () => {
    await expect(source).toContainText('sunflower')
    await source.click()
    await page.keyboard.press('ControlOrMeta+End')
    await expect(tool).toHaveAttribute('aria-pressed', 'false')
    await page.keyboard.press('Control+Space')
    await expect(tool).toHaveAttribute('aria-pressed', 'false')
    await expect(source).toContainText(/sunflower[\s\S]*sunflower/)
    await page.keyboard.press('Enter')
    await expect.poll(() => page.evaluate(id => window.__cateE2E!.editorText(id), panel)).toBe('sunflower\nsunflower')
  })

  await test.step('Switch to Hand from the empty canvas', async () => {
    await page.getByTestId('canvas-container').filter({ visible: true }).click({ position: { x: 50, y: 95 } })
    await page.keyboard.press('Control+Space')
    await expect(tool).toHaveAttribute('aria-pressed', 'true')
  })
})
