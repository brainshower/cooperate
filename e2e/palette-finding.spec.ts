// Command palette — search, context, recents and settings in a hidden app — Phase 27C (REQ-015–019)
// Test Plan: hotkey-review §4.3
import { expect, test as base, type Page } from '@playwright/test'
import { launchApp, closeApp } from './fixtures/electron-app'

const test = base.extend<{ palette: Page }>({
  // eslint-disable-next-line no-empty-pattern -- Each case owns one isolated app.
  palette: async ({}, provide) => {
    const { electronApp, mainWindow } = await launchApp()
    try { await provide(mainWindow) } finally { await closeApp(electronApp) }
  },
})
const mac = process.platform === 'darwin'
const fitCommand = mac ? 'Fit to contents⌘4' : 'Fit to contentsCtrl+4'
async function find(page: Page, query: string) {
  await page.keyboard.press('ControlOrMeta+k')
  await page.getByTestId('palette-input').fill(query)
}

test('T-E-27C.1.01 Reload follows the front browser and Force Reload remains available', {
  annotation: { type: 'requirement', description: 'REQ-015: When a browser is in front, the palette shall show the browser reload commands with their current keys.' },
}, async ({ palette }) => {
  await test.step('Activate a blank browser and check both reload commands', async () => {
    await palette.evaluate(() => {
      const api = window.__cateE2E!
      const id = api.createBrowser({ x: 110,y: 120 }, 'about:blank')
      api.focusPanel(api.nodes().find(node => node.id === id)?.panelId ?? id)
    })
    await find(palette, 'reload')
    await expect(palette.getByTestId('palette-command').filter({ hasText: /^Reload(?:⌘|Ctrl)/ })).toBeVisible()
    await expect(palette.getByTestId('palette-command').filter({ hasText: /^Reload/ }).getByText(mac ? '⌘R' : 'Ctrl+R', { exact: true })).toBeVisible()
    await expect(palette.getByTestId('palette-command').filter({ hasText: /^Force Reload/ }).getByText(mac ? '⇧⌘R' : 'Ctrl+Shift+R', { exact: true })).toBeVisible()
  })

  await test.step('Activate a terminal and keep only the host reload', async () => {
    await palette.keyboard.press('Escape')
    // Use a chord the Linux shell does not reserve, keeping the terminal in front.
    const paletteBinding = { key: 'k', command: true, shift: true, control: false, option: false }
    await palette.evaluate(binding => window.electronAPI.settingsSet('customShortcuts', { commandPalette: binding }), paletteBinding)
    await expect.poll(() => palette.evaluate(() => window.__cateE2E!.customShortcuts().commandPalette)).toStrictEqual(paletteBinding)
    await palette.evaluate(() => {
      const api = window.__cateE2E!
      const id = api.createTerminal({ x: 230,y: 190 })
      api.focusPanel(api.nodes().find(node => node.id === id)?.panelId ?? id)
    })
    await palette.keyboard.press('ControlOrMeta+Shift+k')
    await palette.getByTestId('palette-input').fill('reload')
    await expect(palette.getByTestId('palette-command').filter({ hasText: /^Force Reload/ })).toBeVisible()
    await expect(palette.getByTestId('palette-command').filter({ hasText: /^Reload(?:⌘|Ctrl)/ })).toHaveCount(0)
  })
})

test('T-E-27C.2.01 a typo finds New Terminal and a miss leaves file search', {
  annotation: { type: 'requirement', description: 'REQ-016: When a long search term contains a transposition, the palette shall find the intended command.' },
}, async ({ palette }) => {
  await test.step('Swap two letters in terminal', async () => {
    await find(palette, 'temrinal')
    await expect(palette.getByTestId('palette-command').filter({ hasText: /^New Terminal/ })).toBeVisible()
  })

  await test.step('Replace the query with an unmatched string', async () => {
    await palette.getByTestId('palette-input').fill('zzqx')
    await expect(palette.getByTestId('palette-search')).toContainText('Search inside files for “zzqx”')
    await expect(palette.getByTestId('palette-command')).toHaveCount(0)
    await expect(palette.getByTestId('palette-related')).toHaveCount(0)
    await expect(palette.getByTestId('palette-setting')).toHaveCount(0)
  })
})

test('T-E-27C.3.01 the last command leads on reopening', {
  annotation: { type: 'requirement', description: 'REQ-017: When the palette reopens with an empty query, the latest available command shall lead the list.' },
}, async ({ palette }) => {
  await test.step('Toggle the minimap', async () => {
    await find(palette, 'minimap')
    await palette.getByTestId('palette-command').filter({ hasText: /^Show or Hide Minimap/ }).click()
    await expect(palette.getByTestId('palette-input')).toBeHidden()
  })

  await test.step('Check the initial selection after reopening', async () => {
    await find(palette, '')
    await expect.poll(() => palette.getByTestId('palette-command').evaluateAll(rows => rows[0]?.textContent)).toContain('Show or Hide Minimap')
  })
})

test('T-E-27C.4.01 zoom shows the six commands, two related actions and Zoom speed', {
  annotation: { type: 'requirement', description: 'REQ-018: When zoom matches, the palette shall group the remaining fit and arrangement actions below direct results.' },
}, async ({ palette }) => {
  await test.step('Check the last direct zoom match', async () => {
    await find(palette, 'zoom')
    await expect(palette.getByTestId('palette-command').filter({ hasText: /^Zoom Toward Pointer/ })).toBeVisible()
    await expect(palette.getByTestId('palette-command')).toHaveCount(6)
    await expect(palette.getByTestId('palette-command').filter({ hasText: /^Zoom Toward Pointer/ })).toHaveText(mac ? 'Zoom Toward Pointer⌘3' : 'Zoom Toward PointerCtrl+3')
  })

  await test.step('Check headings, related shortcuts and setting', async () => {
    await expect(palette.getByTestId('palette-heading')).toHaveText(['Commands','Related','Settings'])
    await expect(palette.getByTestId('palette-related')).toHaveText(mac
      ? [fitCommand,'Tidy Up Section⌘G']
      : [fitCommand,'Tidy Up SectionCtrl+G'])
    await expect(palette.getByTestId('palette-setting')).toHaveText(['Zoom speedGlobal settings › Canvas'])
  })

  await test.step('Both former names find the one fit command', async () => {
    await palette.getByTestId('palette-input').fill('Fit window to contents')
    await expect(palette.getByTestId('palette-command')).toHaveText([fitCommand])
    await palette.getByTestId('palette-input').fill('Fit section to contents')
    await expect(palette.getByTestId('palette-command')).toHaveText([fitCommand])
  })
})

test('T-E-27C.5.01 selecting Zoom speed reveals and highlights it in Settings', {
  annotation: { type: 'requirement', description: 'REQ-019: When Zoom speed is selected, the settings dialog shall highlight its visible control.' },
}, async ({ palette }) => {
  await test.step('Select the Zoom speed result', async () => {
    await find(palette, 'zoom speed')
    const result = palette.getByTestId('palette-setting').filter({ hasText: /^Zoom speed/ })
    await expect(result).toBeVisible()
    await result.click()
  })

  await test.step('Verify the highlighted section in the open settings dialog', async () => {
    const target = palette.getByTestId('settings-dialog').getByTestId('zoom-speed-setting')
    await expect(target).toHaveAttribute('data-settings-highlight', '')
    await expect(target).toBeInViewport()
  })
})
