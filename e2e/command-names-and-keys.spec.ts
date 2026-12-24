// Command names and keys in menus, Settings and tips — Phase 27B (REQ-011, REQ-013, REQ-014)
// Test Plan: hotkey-review §4.2
import { test as base, expect, type Page } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { closeApp, seedTerminal } from './fixtures/electron-app'
import { answerNativeMenus, menusShown, pickNextMenuItem } from './fixtures/nativeMenu'
import { chooserProfile, launchCopy, seedProfile } from './fixtures/workspace-chooser'

const mac = process.platform === 'darwin'
const primary = mac ? 'Cmd' : 'Ctrl'
const reboundLabel = mac ? '⇧⌘Y' : 'Ctrl+Shift+Y'
const terminalLabel = mac ? /^New Terminal\s*⌘T$/ : /^New Terminal\s*Ctrl\+T$/
const terminalKey = mac ? '⌘T' : 'Ctrl+T'

function accelerator(key: string) {
  return expect.stringMatching(new RegExp('^(' + primary + '|CmdOrCtrl)\\+' + key.replace('+', '\\+') + '$'))
}

const test = base.extend<{ copy: Awaited<ReturnType<typeof launchCopy>> & { file: string } }>({
  // eslint-disable-next-line no-empty-pattern -- One hidden app and scratch workspace per test.
  copy: async ({}, provide) => {
    const profile = chooserProfile()
    try {
      const root = profile.folder('Commands')
      seedProfile(profile.userDataDir, { trusted: [root] })
      const file = path.join(root, 'line.txt')
      await writeFile(file, 'sample')
      const copy = await launchCopy(profile, root)
      try {
        await answerNativeMenus(copy.app)
        await provide({ ...copy, file })
      } finally {
        await closeApp(copy.app)
      }
    } finally {
      profile.remove()
    }
  },
})

function rightClickCanvas(page: Page) {
  return page.getByTestId('canvas-container').filter({ visible: true }).click({ button: 'right', position: { x: 50, y: 95 } })
}

function openShortcuts(page: Page) {
  return page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'keyboard-shortcuts' }))
}

test('T-E-27B.1.01 the canvas, New Tab menu and Keyboard Shortcuts use the same command names', {
  annotation: { type: 'requirement', description: 'REQ-011: The canvas and New Tab menus and Keyboard Shortcuts shall show the same renamed commands wherever they appear.' },
}, async ({ copy: { app, page } }) => {
  await test.step('Read creation and zoom commands on the canvas', async () => {
    await rightClickCanvas(page)
    await expect.poll(async () => (await menusShown(app))[0]?.map(item => item.label)).toStrictEqual(
      expect.arrayContaining(['New Document', 'New Agent Chat', 'Zoom to Fit All Windows']),
    )
  })

  await test.step('Open New Tab from the blank end of the tab strip', async () => {
    await seedTerminal(page)
    await page.getByTestId('dock-tab-filler').filter({ visible: true }).click({ button: 'right' })
    await expect.poll(async () => (await menusShown(app))[1]?.find(item => item.label === 'New Tab')?.submenu)
      .toContainEqual(expect.objectContaining({ label: 'New Document' }))
  })

  await test.step('Find the same names and Close Window in Keyboard Shortcuts', async () => {
    await openShortcuts(page)
    await expect(page.getByTestId('shortcut-newEditor')).toContainText('New Document')
    await expect(page.getByTestId('shortcut-newAgent')).toContainText('New Agent Chat')
    await expect(page.getByTestId('shortcut-closePanel')).toContainText('Close Window')
    await expect(page.getByTestId('shortcut-zoomToFit')).toContainText('Zoom to Fit All Windows')
  })
})

test('T-E-27B.3.01 the canvas menu shows default keys for new windows, zoom and fitting a section', {
  annotation: { type: 'requirement', description: 'REQ-013: When a section is selected, the canvas menu shall show the default keys for creation, Zoom to Fit All Windows and Fit Section to Contents.' },
}, async ({ copy: { app, page } }) => {
  await test.step('Create a section containing one window', async () => {
    const node = await seedTerminal(page, { x: 120, y: 220 })
    await page.evaluate(id => window.__cateE2E!.selectRelationWindows([id]), node)
    await pickNextMenuItem(app, 'create-section')
    await rightClickCanvas(page)
    await page.getByTestId('section-name').press('Enter')
    await page.getByTestId('section-heading').click()
    await expect(page.getByTestId('section-frame')).toBeVisible()
  })

  await test.step('Read the seven native menu accelerators', async () => {
    await rightClickCanvas(page)
    await expect.poll(async () => (await menusShown(app))[1]).toStrictEqual(expect.arrayContaining([
      expect.objectContaining({ label: 'New Terminal', accelerator: accelerator('T') }),
      expect.objectContaining({ label: 'New Document', accelerator: accelerator('Shift+E') }),
      expect.objectContaining({ label: 'New Browser', accelerator: accelerator('Shift+B') }),
      expect.objectContaining({ label: 'New Agent Chat', accelerator: accelerator('Shift+A') }),
      expect.objectContaining({ label: 'New Canvas', accelerator: accelerator('Shift+N') }),
      expect.objectContaining({ label: 'Zoom to Fit All Windows', accelerator: accelerator('1') }),
      expect.objectContaining({ label: 'Fit Section to Contents', accelerator: accelerator('Shift+G') }),
    ]))
  })
})

test('T-E-27B.3.02 the window menu shows a changed Close Window key immediately', {
  annotation: { type: 'requirement', description: 'REQ-013: When Close Window is rebound in Settings, the window menu shall show the new key without restarting.' },
}, async ({ copy: { app, page } }) => {
  await test.step('Rebind Close Window while a split window is open', async () => {
    const node = await seedTerminal(page)
    await page.evaluate(id => window.__cateE2E!.splitNodeWithBrowser(id, 'about:blank'), node)
    await openShortcuts(page)
    const recorder = page.getByTestId('shortcut-closePanel').getByTestId('shortcut-recorder')
    await recorder.click()
    await page.keyboard.press('ControlOrMeta+Shift+y')
    await expect(recorder).toHaveText(reboundLabel)
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('settings-dialog')).toBeHidden()
  })

  await test.step('Right-click the window grab strip', async () => {
    await page.getByTestId('window-grab-strip').click({ button: 'right', position: { x: 20, y: 8 } })
    await expect.poll(async () => (await menusShown(app))[0]).toContainEqual(
      expect.objectContaining({ label: 'Close Window', accelerator: accelerator('Shift+Y') }),
    )
  })
})

test('T-E-27B.3.03 Browser Forward displays its key while the editor keeps it for indentation', {
  annotation: { type: 'requirement', description: 'REQ-013: When the code editor has focus, the displayed Browser Forward shortcut shall indent the current line without a registered menu shortcut taking it.' },
}, async ({ copy: { app, page, file } }) => {
  const panel = await page.evaluate(file => window.__cateE2E!.openFile(file, { x: 120, y: 120 }), file)
  const source = page.getByTestId('editor-source')

  await test.step('Check the installed Browser menu without opening an OS window', async () => {
    await expect(source).toContainText('sample')
    const forward = await app.evaluate(({ Menu }) => {
      const browser = Menu.getApplicationMenu()?.items.find(item => item.label === 'Browser')
      const item = browser?.submenu?.items.find(item => item.label === 'Forward')
      return item && { key: item.accelerator, registered: item.registerAccelerator }
    })
    expect(forward).toStrictEqual({ key: primary + '+]', registered: false })
  })

  await test.step('Indent the line with the same key', async () => {
    await source.click()
    await page.keyboard.press('ControlOrMeta+BracketRight')
    await expect.poll(() => page.evaluate(id => window.__cateE2E!.editorText(id), panel)).toMatch(/^[ \t]+sample$/)
  })
})

test('T-E-27B.4.01 hovering New Terminal shows its name and key in the app tooltip', {
  annotation: [
    { type: 'requirement', description: 'REQ-014: When the pointer hovers, the New Terminal button shall show its command name and default key in the app tooltip.' },
    { type: 'requirement', description: 'REQ-014: The New Terminal button shall have no HTML title.' },
  ],
}, async ({ copy: { page } }) => {
  const button = page.getByTestId('toolbar-new-terminal').filter({ visible: true })

  await test.step('Hover the toolbar button', async () => {
    await expect(button).toBeVisible()
    await button.hover()
    await expect(button).not.toHaveAttribute('title')
  })

  await test.step('Read the name and the separately styled key', async () => {
    const tip = page.getByTestId('tooltip')
    await expect(tip).toBeVisible()
    await expect(tip).toHaveText(terminalLabel)
    await expect(tip.getByTestId('tooltip-key')).toHaveText(terminalKey)
  })
})

test('T-E-27B.4.02 a resting canvas has no tooltip and hovering Lock shows only its name', {
  annotation: [
    { type: 'requirement', description: 'REQ-014: The resting canvas shall show no tooltip.' },
    { type: 'requirement', description: 'REQ-014: When the pointer hovers, the window Lock button shall show its name alone.' },
  ],
}, async ({ copy: { page } }) => {
  const tip = page.getByTestId('tooltip')

  await test.step('Rest the pointer on empty canvas beside a window', async () => {
    await seedTerminal(page)
    await page.getByTestId('canvas-container').filter({ visible: true }).hover({ position: { x: 50, y: 95 } })
    await expect(page.getByTestId('window-lock')).toBeVisible()
    await expect(tip).toHaveCount(0)
  })

  await test.step('Hover Lock and then return to the canvas', async () => {
    await page.getByTestId('window-lock').hover()
    await expect(tip).toBeVisible()
    await expect(tip).toHaveText('Lock')
    await expect(tip.getByTestId('tooltip-key')).toHaveCount(0)
    await page.getByTestId('canvas-container').filter({ visible: true }).hover({ position: { x: 50, y: 95 } })
    await expect(tip).toHaveCount(0)
  })
})

test('T-E-27B.4.03 Search keeps typing space beside New Agent Chat at narrow and wide sidebar widths', {
  annotation: { type: 'requirement', description: 'REQ-014: When the sidebar narrows, the New Agent Chat button shall keep its name and shortcut while leaving room to type in Search.' },
}, async ({ copy: { page } }) => {
  const sidebar = page.getByTestId('navigation-sidebar')
  const chat = sidebar.getByRole('button', { name: 'New Agent Chat', exact: true })
  const search = sidebar.getByRole('textbox', { name: 'Find chats and files' })
  for (const width of [252, 280, 360]) {
    await test.step('Check the search field and chat action at ' + width + 'px', async () => {
      await page.evaluate(value => window.__cateE2E!.setNavSidebarWidth(value), width)
      await expect(sidebar).toHaveCSS('width', width + 'px')
      await expect.poll(() => search.evaluate(input => input.clientWidth)).toBeGreaterThanOrEqual(60)
      await expect(chat).toHaveText(width === 360 ? 'New Agent Chat' : '')
      await chat.hover()
      await expect(page.getByTestId('tooltip-key')).toHaveText(mac ? '⇧⌘A' : 'Ctrl+Shift+A')
    })
  }
  await expect(chat).toHaveAccessibleName('New Agent Chat')
})
