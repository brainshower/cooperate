// Sections and Arranging — scoped commands — Phase 3 (REQ-001, REQ-002, REQ-013, REQ-014, REQ-015)
// Test Plan: sections-and-arranging-execution §4
// Each test seeds three terminals in a disposable workspace and drives the
// canvas context menu through its real native template (readNativeMenu reads
// it, chooseNativeMenu picks an item), the shortcut and the command palette.
// A refused key press is checked after a later command that is processed in
// order (section fit), so "nothing moved" is read only once the key was handled.
import { execFileSync } from 'node:child_process'
import { mkdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect, type Page } from '@playwright/test'
import type { ElectronApplication } from 'playwright'
import { settleCamera } from './fixtures/camera'
import { launchApp, closeApp, seedTerminal, getNodeOrigin } from './fixtures/electron-app'
import { chooseNativeMenu, readNativeMenu, type NativeMenuEntry } from './fixtures/board-test'

let app: ElectronApplication

test.afterEach(async () => closeApp(app))

const PROTECTED = 'Choose Arrange Entire Canvas… from the canvas menu, or select windows within one section.'
const FIT = 'ControlOrMeta+Shift+g'
const OLD_FIT = process.platform === 'darwin' ? 'Meta+Control+g' : 'Control+Alt+g'
/** How settings and Canvas help write Tidy Up Section bound to ⌘G and, remapped, to ⇧⌘Y. */
const TIDY_LABEL = process.platform === 'darwin' ? '⌘G' : 'Ctrl+G'
const REMAPPED_LABEL = process.platform === 'darwin' ? '⇧⌘Y' : 'Ctrl+Shift+Y'

async function scene() {
  const { electronApp, mainWindow: page } = await launchApp()
  app = electronApp
  const a = await seedTerminal(page, { x: 130, y: 240 })
  const b = await seedTerminal(page, { x: 930, y: 240 })
  const c = await seedTerminal(page, { x: 1900, y: 700 })
  await page.evaluate(
    ([a, b, c]) => {
      const api = window.__cateE2E!
      api.clearPanelFocus()
      api.resizeNode(a, { width: 320, height: 260 })
      api.resizeNode(b, { width: 420, height: 330 })
      api.resizeNode(c, { width: 410, height: 260 })
      api.resetViewport()
      api.setZoom(0.35, true)
      api.selectRelationWindows([a, b])
    },
    [a, b, c],
  )
  return { page, a, b, c }
}
function blankCanvas(page: Page) {
  // eslint-disable-next-line playwright/no-raw-locators -- The background surface has no accessible label.
  return page.locator('[data-canvas-container]')
}
function rightClickBlank(page: Page) {
  return blankCanvas(page).click({ button: 'right', position: { x: 25, y: 75 } })
}
async function menu(page: Page, label: string) {
  await chooseNativeMenu({ app }, label)
  await rightClickBlank(page)
}
function submenu(entries: NativeMenuEntry[], label: string) {
  return entries.find((e) => e.label === label)?.submenu.map(({ label, enabled, accelerator }) => ({ label, enabled, accelerator }))
}
async function section() {
  const sceneState = await scene()
  const { page } = sceneState
  await menu(page, 'Create Section…')
  await page.getByRole('textbox', { name: 'Create Section' }).fill('Project')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.locator('[data-section-id]')).toHaveCount(1)
  return sceneState
}
async function palette(page: Page, title: string) {
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].webContents.send('menu:triggerAction', 'commandPalette')
  })
  const box = page.locator('[data-onboarding="command-palette"]')
  await expect(box).toBeVisible()
  await box.locator('input').first().fill(title)
  await box.getByText(title, { exact: true }).first().click()
  await expect(box).toHaveCount(0)
}
const camera = (page: Page) =>
  page.evaluate(() => [window.__cateE2E!.zoom(), window.__cateE2E!.perfState().viewportOffset])
const width = (page: Page) => page.locator('[data-section-id]').evaluate((el) => el.clientWidth)

test('T-E-001 blank canvas menu keeps the selection and agrees with the shortcut and palette', async () => {
  const { page, a, b, c } = await scene()
  const old = await getNodeOrigin(page, b),
    fixed = await getNodeOrigin(page, c)

  await test.step('The blank canvas menu offers Tidy Up Section first, with ⌘G, then Compact and Distribute', async () => {
    const entries = await readNativeMenu({ app }, () => rightClickBlank(page))
    expect(submenu(entries, 'Arrange')).toEqual([
      { label: 'Selection', enabled: false, accelerator: null },
      { label: 'Tidy Up Section', enabled: true, accelerator: 'CmdOrCtrl+G' },
      { label: 'Compact', enabled: true, accelerator: null },
      { label: 'Distribute', enabled: true, accelerator: null },
    ])
    expect(entries.map((e) => e.label)).not.toContain('Arrange Entire Canvas…')
    expect(await page.evaluate(() => window.__cateE2E!.perfState().selection)).toEqual([a, b])
  })

  let tidy = old

  await test.step('Tidy Up Section from the menu moves only the selection and the shortcut repeats it', async () => {
    await menu(page, 'Tidy Up Section')
    await expect.poll(() => getNodeOrigin(page, b)).not.toEqual(old)
    tidy = await getNodeOrigin(page, b)
    expect(await getNodeOrigin(page, c)).toEqual(fixed)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => getNodeOrigin(page, b)).toEqual(old)
    await page.keyboard.press('ControlOrMeta+g')
    await expect.poll(() => getNodeOrigin(page, b)).toEqual(tidy)
    expect(await getNodeOrigin(page, c)).toEqual(fixed)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => getNodeOrigin(page, b)).toEqual(old)
  })

  await test.step('The palette Tidy Up Section reaches the same layout', async () => {
    await palette(page, 'Tidy Up Section')
    await expect.poll(() => getNodeOrigin(page, b)).toEqual(tidy)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => getNodeOrigin(page, b)).toEqual(old)
  })

  await test.step('Compact from the menu is undone in one step', async () => {
    await menu(page, 'Compact')
    await expect.poll(() => getNodeOrigin(page, b)).not.toEqual(old)
    expect(await getNodeOrigin(page, c)).toEqual(fixed)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => getNodeOrigin(page, b)).toEqual(old)
  })

  await test.step('Distribute from the menu spaces three windows and is undone in one step', async () => {
    await page.evaluate((ids) => window.__cateE2E!.selectRelationWindows(ids), [a, b, c])
    await menu(page, 'Distribute')
    await expect.poll(() => getNodeOrigin(page, b)).not.toEqual(old)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => getNodeOrigin(page, b)).toEqual(old)
  })

  await test.step('A customized Tidy Up Section binding shows in the menu and works', async () => {
    await page.evaluate((ids) => window.__cateE2E!.selectRelationWindows(ids), [a, b])
    await page.evaluate(() =>
      window.electronAPI.settingsSet('customShortcuts', {
        tidyUp: { key: 'y', command: true, control: false, option: false, shift: true },
      }),
    )
    await expect.poll(() => page.evaluate(() => window.__cateE2E!.customShortcuts())).toHaveProperty('tidyUp')
    const entries = await readNativeMenu({ app }, () => rightClickBlank(page))
    expect(submenu(entries, 'Arrange')?.[1]).toEqual({ label: 'Tidy Up Section', enabled: true, accelerator: 'CmdOrCtrl+Shift+Y' })
    await page.keyboard.press('ControlOrMeta+Shift+y')
    await expect.poll(() => getNodeOrigin(page, b)).toEqual(tidy)
  })
})

test('T-E-007 Select All requires explicit confirmation to move whole sections', async () => {
  const { page, a, b, c } = await section()
  await page.evaluate((ids) => window.__cateE2E!.selectRelationWindows(ids), [a, b, c])
  const original = await getNodeOrigin(page, c)
  const view = await camera(page)
  const dialog = page.getByRole('dialog', { name: /Arrange Entire Canvas/ })
  // Every window's rectangle and the section frame: a refused or cancelled arrangement changes none of them.
  const layout = async () => [
    await page.evaluate(() => window.__cateE2E!.nodes().map((n) => [n.id, n.origin, n.size])),
    await page.locator('[data-section-id]').boundingBox(),
  ]
  const untouched = await layout()

  await test.step('The palette and the shortcut refuse and say where to go', async () => {
    await palette(page, 'Auto Layout Canvas')
    await expect(page.getByText(PROTECTED)).toBeVisible()
    await expect(dialog).toHaveCount(0)
    expect(await layout()).toEqual(untouched)
    // The notice fades after its hold; the shortcut must raise it afresh.
    await expect(page.getByText(PROTECTED)).toHaveCount(0, { timeout: 15_000 })
    await page.keyboard.press('ControlOrMeta+g')
    await expect(page.getByText(PROTECTED)).toBeVisible()
    expect(await layout()).toEqual(untouched)
  })

  await test.step('The protected menu lists all five modes, Grid and Related included, without ⌘G', async () => {
    const entries = await readNativeMenu({ app }, () => rightClickBlank(page))
    expect(entries.map((e) => e.label)).not.toContain('Arrange')
    expect(submenu(entries, 'Arrange Entire Canvas…')).toEqual([
      { label: 'Canvas', enabled: false, accelerator: null },
      ...['Tidy Up Section', 'Compact', 'Distribute', 'Grid', 'Related'].map((label) => ({ label, enabled: true, accelerator: null })),
    ])
  })

  await test.step('Escape and Cancel leave the windows, the selection and the camera', async () => {
    const selection = () => page.evaluate(() => window.__cateE2E!.perfState().selection)
    await menu(page, 'Compact')
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    expect(await layout()).toEqual(untouched)
    expect(await selection()).toEqual([a, b, c])
    expect(await camera(page)).toEqual(view)
    await menu(page, 'Grid')
    await dialog.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toHaveCount(0)
    expect(await layout()).toEqual(untouched)
    expect(await selection()).toEqual([a, b, c])
    expect(await camera(page)).toEqual(view)
  })

  await test.step('Confirmed Grid moves the canvas and one undo restores it', async () => {
    await menu(page, 'Grid')
    await dialog.getByRole('button', { name: 'Arrange', exact: true }).click()
    await expect.poll(() => getNodeOrigin(page, c)).not.toEqual(original)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => getNodeOrigin(page, c)).toEqual(original)
  })

  await test.step('Tidy Up Section inside the section still works without confirmation', async () => {
    await page.evaluate((ids) => window.__cateE2E!.selectRelationWindows(ids), [a, b])
    const before = await getNodeOrigin(page, b)
    await page.keyboard.press('ControlOrMeta+g')
    await expect.poll(() => getNodeOrigin(page, b)).not.toEqual(before)
    await expect(dialog).toHaveCount(0)
    expect(await getNodeOrigin(page, c)).toEqual(original)
  })
})

test('T-E-009 tidy and fit keys act only on their exact binding and outside text entry and search, and a remapped Tidy Up Section shows in settings, Canvas help and the palette', { annotation: { type: 'requirement', description: 'REQ-001: The tidy and fit commands shall respect exact bindings and leave typing and search alone.' } }, async () => {
  const { page, a, b } = await section()
  const before = await getNodeOrigin(page, b)
  const size = await width(page)

  await test.step('The retired fit key and unmodified G leave the windows alone', async () => {
    await page.keyboard.press(OLD_FIT)
    await page.keyboard.press('g')
    // Fit is handled after the two presses, so once it lands they were refused.
    await page.keyboard.press(FIT)
    await expect.poll(() => width(page)).toBeLessThan(size)
    expect(await getNodeOrigin(page, b)).toEqual(before)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => width(page)).toBe(size)
  })

  await test.step('⌘G in a focused terminal does not tidy', async () => {
    await page.locator(`[data-node-id="${a}"] [data-unfocused-overlay]`).click()
    await expect(page.locator(`[data-node-id="${a}"] .xterm-helper-textarea`)).toBeFocused()
    await page.keyboard.press('ControlOrMeta+g')
    await page.evaluate((ids) => {
      window.__cateE2E!.clearPanelFocus()
      window.__cateE2E!.selectRelationWindows(ids)
    }, [a, b])
    await page.keyboard.press(FIT)
    await expect.poll(() => width(page)).toBeLessThan(size)
    expect(await getNodeOrigin(page, b)).toEqual(before)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => width(page)).toBe(size)
  })

  await test.step('⌘G while renaming the section does not tidy', async () => {
    await page.locator('[data-section-heading]').dblclick()
    const input = page.getByRole('textbox', { name: 'Rename Section' })
    await expect(input).toBeFocused()
    await page.keyboard.press('ControlOrMeta+g')
    await input.press('Escape')
    await expect(input).toHaveCount(0)
    await page.keyboard.press(FIT)
    await expect.poll(() => width(page)).toBeLessThan(size)
    expect(await getNodeOrigin(page, b)).toEqual(before)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => width(page)).toBe(size)
  })

  await test.step('⌘G typed in workspace search does not tidy, adds no undo step and leaves the typed text', async () => {
    // A fit first: the next undo must reach it, so ⌘G in search added no undo step.
    await page.keyboard.press(FIT)
    await expect.poll(() => width(page)).toBeLessThan(size)
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].webContents.send('menu:triggerAction', 'toggleSearch')
    })
    const search = page.getByRole('dialog', { name: 'Workspace search' })
    const query = search.getByRole('textbox', { name: 'Search query' })
    await expect(query).toBeFocused()
    await query.fill('layout')
    await page.keyboard.press('ControlOrMeta+g')
    await expect(query).toHaveValue('layout')
    await page.keyboard.press('Escape')
    await expect(search).toHaveCount(0)
    expect(await getNodeOrigin(page, b)).toEqual(before)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => width(page)).toBe(size)
    expect(await getNodeOrigin(page, b)).toEqual(before)
  })

  await test.step('Tidy then fit are two separate undo steps', async () => {
    await page.keyboard.press('ControlOrMeta+g')
    await expect.poll(() => getNodeOrigin(page, b)).not.toEqual(before)
    const tidy = await getNodeOrigin(page, b)
    await page.keyboard.press(FIT)
    await expect.poll(() => width(page)).toBeLessThan(size)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => width(page)).toBe(size)
    expect(await getNodeOrigin(page, b)).toEqual(tidy)
    await page.keyboard.press('ControlOrMeta+z')
    await expect.poll(() => getNodeOrigin(page, b)).toEqual(before)
  })

  await test.step('Tidy Up Section recorded as ⇧⌘Y shows in shortcut settings and Canvas help, and the new keys tidy', async () => {
    await page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'keyboard-shortcuts' }))
    const recorder = page.locator('[data-shortcut-action="tidyUp"] [data-shortcut-recorder]')
    await expect(recorder).toHaveText(TIDY_LABEL)
    await recorder.click()
    await page.keyboard.press('ControlOrMeta+Shift+y')
    await expect(recorder).toHaveText(REMAPPED_LABEL)
    await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
    await expect(recorder).toHaveCount(0)
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].webContents.send('menu:triggerAction', 'shortcutHelp')
    })
    const help = page.getByTestId('quick-view')
    await help.getByTestId('quick-view-group').filter({ hasText: 'Moving around' }).click()
    const tidy = help.getByTestId('quick-view-row').filter({ hasText: 'Tidy up section' })
    await expect(tidy.getByTestId('keycap')).toHaveText(REMAPPED_LABEL)
    await page.keyboard.press('Escape')
    await expect(help).toHaveCount(0)
    await page.keyboard.press('ControlOrMeta+Shift+y')
    await expect.poll(() => getNodeOrigin(page, b)).not.toEqual(before)
  })

  await test.step('The command palette shows Tidy Up Section with the remapped keys, not ⌘G', async () => {
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].webContents.send('menu:triggerAction', 'commandPalette')
    })
    const box = page.locator('[data-onboarding="command-palette"]')
    await box.locator('input').first().fill('Tidy Up Section')
    await expect(box.locator('[data-palette-command="tidyUp"] [data-palette-keys]')).toHaveText(REMAPPED_LABEL)
    await page.keyboard.press('Escape')
    await expect(box).toHaveCount(0)
  })
})

test('T-E-004 visible tidy holds the camera, clipped results reframe and zoom leaves geometry alone', async () => {
  const { page, a, b, c } = await scene()
  const start = await camera(page)
  const fixed = await getNodeOrigin(page, c)
  const old = await getNodeOrigin(page, b)

  await test.step('A tidy that stays in view keeps the camera', async () => {
    await menu(page, 'Tidy Up Section')
    await expect.poll(() => getNodeOrigin(page, b)).not.toEqual(old)
    expect(await camera(page)).toEqual(start)
  })

  let compact = old

  await test.step('A compact result off screen is framed into view', async () => {
    await page.evaluate(() => window.__cateE2E!.setViewport({ x: -4000, y: -4000 }))
    await menu(page, 'Compact')
    await expect(page.locator(`[data-node-id="${a}"]`)).toBeInViewport()
    await expect(page.locator(`[data-node-id="${b}"]`)).toBeInViewport()
    compact = await getNodeOrigin(page, b)
  })

  await test.step('Zoom to Fit moves the camera and no window', async () => {
    await menu(page, 'Zoom to Fit All Windows')
    await expect(page.locator(`[data-node-id="${c}"]`)).toBeInViewport()
    expect(await getNodeOrigin(page, b)).toEqual(compact)
    expect(await getNodeOrigin(page, c)).toEqual(fixed)
    expect(await page.evaluate(() => window.__cateE2E!.perfState().selection)).toEqual([a, b])
  })

  await test.step('Arranging the whole canvas leaves a locked neighbor in place', async () => {
    const pinned = page.locator(`[data-node-id="${c}"]`)
    await pinned.hover()
    await pinned.getByRole('button', { name: 'Lock position', pressed: false }).click()
    await expect(pinned.getByRole('button', { name: 'Lock position', pressed: true })).toBeVisible()
    await page.evaluate((ids) => window.__cateE2E!.selectRelationWindows(ids), [a, b, c])
    const loose = await getNodeOrigin(page, a)
    await menu(page, 'Distribute')
    await expect.poll(() => getNodeOrigin(page, a)).not.toEqual(loose)
    expect(await getNodeOrigin(page, c)).toEqual(fixed)
  })
})

test('T-E-014 right-clicking a selected terminal body creates a section around exactly the marquee selection', async () => {
  // Arrange three loose windows and start with no selection.
  const { page, a, b } = await scene()
  const canvas = page.locator('[data-canvas-container]').first()
  await canvas.click({ position: { x: 25, y: 75 } })
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.perfState().selection)).toEqual([])

  // Act through the real marquee and the inactive terminal's overlay.
  await test.step('Drag a box over the first two windows, leaving the third outside', async () => {
    const box = (await canvas.boundingBox())!
    await page.mouse.move(box.x + 25, box.y + 65)
    await page.mouse.down()
    await page.mouse.move(box.x + 510, box.y + 220, { steps: 8 })
    await page.mouse.up()
    await expect.poll(() => page.evaluate(() => window.__cateE2E!.perfState().selection)).toEqual([a, b])
  })

  await test.step('Choose Create Section on the first window and save the name', async () => {
    await chooseNativeMenu({ app }, 'Create Section…')
    await page.locator(`[data-node-id="${a}"]`).click({ button: 'right' })
    await expect(page.getByRole('dialog', { name: 'Create Section' })).toBeVisible()
    await page.getByRole('textbox', { name: 'Create Section' }).fill('Launch')
    await page.getByRole('button', { name: 'Save', exact: true }).click()
  })

  // Assert the visible result and exact membership, including the exclusion.
  await expect(page.getByRole('button', { name: 'Launch', exact: true })).toBeVisible()
  expect(await page.evaluate(() => window.__cateE2E!.sections().map(s => s.memberNodeIds))).toEqual([[a, b]])
})

test('T-E-015 a selected title bar offers only group actions and Tidy Up Section leaves the third window alone', async () => {
  // Arrange two selected windows and one bystander.
  const { page, a, b, c } = await scene()
  const title = page.locator(`[data-node-id="${b}"]`).locator('[data-dock-panel-id]')
  const before = await getNodeOrigin(page, b)
  const fixed = await getNodeOrigin(page, c)

  await test.step('Right-click the second title and dismiss the group menu', async () => {
    const entries = await readNativeMenu({ app }, () => title.click({ button: 'right' }))
    expect(entries.map(item => item.label)).toEqual(['Create Section…', 'Arrange', 'Zoom to Selection'])
    expect(await page.evaluate(() => window.__cateE2E!.perfState().selection)).toEqual([a, b])
  })

  await test.step('Choose Arrange → Tidy Up Section from that title', async () => {
    await chooseNativeMenu({ app }, 'Tidy Up Section')
    await title.click({ button: 'right' })
    await expect.poll(() => getNodeOrigin(page, b)).not.toEqual(before)
    expect(await getNodeOrigin(page, c)).toEqual(fixed)
    expect(await page.evaluate(() => window.__cateE2E!.perfState().selection)).toEqual([a, b])
  })
})

test('T-E-016 blank canvas puts selection actions first until deselection and gives New Board and New Map top-level actions', {
  annotation: { type: 'requirement', description: 'REQ-001: When the user right-clicks blank canvas, the system shall preserve the selection, keep creation actions available, and list New Board and New Map at the top level.' },
}, async () => {
  const { page, a, b } = await scene()
  // The fixture reads the native menu template, where && displays a literal ampersand.
  const appsLabel = 'Apps && Extensions'
  const create = ['New Terminal', 'New Document', 'New Browser', 'New Agent Chat', 'New Canvas', 'New Board…', 'New Map…', appsLabel]

  await test.step('Right-click blank canvas while two windows are selected', async () => {
    const entries = await readNativeMenu({ app }, () => rightClickBlank(page))
    expect(entries.map(item => item.label)).toStrictEqual([
      'Create Section…', 'Arrange', 'Zoom to Selection', 'Zoom to Fit All Windows', ...create,
    ])
    expect(await page.evaluate(() => window.__cateE2E!.perfState().selection)).toStrictEqual([a, b])
  })

  await test.step('Clear the selection and reopen the creation menu', async () => {
    await blankCanvas(page).click({ position: { x: 25, y: 75 } })
    const entries = await readNativeMenu({ app }, () => rightClickBlank(page))
    expect(entries.map(item => item.label)).toStrictEqual([...create, 'Arrange', 'Zoom to Fit All Windows'])
    const apps = entries.find(item => item.label === appsLabel)!.submenu
    expect(apps.slice(0, 2).map(item => item.label)).toStrictEqual(['Board', 'Map'])
    expect(apps[0].submenu.map(item => item.label)).toStrictEqual(['Open board…', 'Manage Boards…'])
    expect(apps[1].submenu.map(item => item.label)).toStrictEqual(['Open map…'])
  })
})

async function terminalDirectoryOutput(page: Page, index: number) {
  const panel = await page.waitForFunction(index => {
    const api = window.__cateE2E!
    const panelId = api.nodes()[index]?.panelId
    return panelId && api.terminalPtyId(panelId) ? panelId : false
  }, index)
  const panelId = await panel.jsonValue() as string
  await page.evaluate(id => window.__cateE2E!.writeTerminal(id, 'printf "CWD:%s\\n" "$(pwd -P)"\r'), panelId)
  return () => page.evaluate(id => window.__cateE2E!.terminalText(id), panelId)
}

test('T-E-025 New Terminal starts in the workspace root when Git has linked worktrees', {
  annotation: [
    { type: 'requirement', description: 'REQ-001: When the user chooses New Terminal on the canvas, the system shall open a terminal in the workspace root.' },
    { type: 'requirement', description: 'REQ-001: When the user chooses a worktree terminal in the toolbar, the system shall open it in that worktree.' },
  ],
// eslint-disable-next-line no-empty-pattern -- Playwright requires an object pattern even without fixtures.
}, async ({}, testInfo) => {
  const folder = testInfo.outputPath('workspace')
  mkdirSync(folder, { recursive: true })
  const root = realpathSync(folder)
  const worktree = join(root, '..', 'parallel')
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { stdio: 'ignore' })
  git('init', '-q', '-b', 'main')
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'Initial commit')
  git('worktree', 'add', '-q', '-b', 'parallel', worktree)

  const { electronApp, mainWindow: page } = await launchApp({ start: root })
  app = electronApp

  const entries = await readNativeMenu({ app }, () => rightClickBlank(page))
  expect(entries.find(item => item.label === 'New Terminal')?.submenu).toStrictEqual([])
  await menu(page, 'New Terminal')
  await expect.poll(await terminalDirectoryOutput(page, 0)).toContain(`CWD:${root}\n`)

  await page.getByRole('button', { name: 'Parallel worktrees', exact: true }).click()
  // eslint-disable-next-line playwright/no-get-by-title -- The row exposes the path in its tooltip to distinguish worktrees.
  await page.getByTitle(worktree, { exact: true }).getByRole('button', { name: 'Terminal', exact: true }).click()
  await expect(page.getByTestId('canvas-placement-instructions')).toBeVisible()
  await page.keyboard.press('1')
  await expect.poll(await terminalDirectoryOutput(page, 1)).toContain(`CWD:${worktree}\n`)
})

async function createCanvasItem(kind: 'board' | 'map', label: string, name: string) {
  const { electronApp, mainWindow: page } = await launchApp()
  app = electronApp
  await menu(page, label)
  const form = page.getByRole('form', { name: `New ${kind}`, exact: true })
  await form.getByRole('textbox', { name: `New ${kind} name`, exact: true }).fill(name)
  await form.getByRole('button', { name: `Create ${kind}`, exact: true }).click()

  return page.getByTestId(/^canvas-node-/).getByTestId(/^dock-(?:tab-)?panel-id-/)
}

test('T-E-026 New Board creates a board on the clicked canvas', {
  annotation: { type: 'requirement', description: 'REQ-001: When the user completes the New Board dialog from the canvas menu, the system shall open the named board on that canvas.' },
}, async () => {
  const board = await createCanvasItem('board', 'New Board…', 'Canvas board')
  await expect(board).toContainText('Canvas board')
})

test('T-E-027 New Map creates a map on the clicked canvas', {
  annotation: { type: 'requirement', description: 'REQ-001: When the user completes the New Map dialog from the canvas menu, the system shall open the named map on that canvas.' },
}, async () => {
  const map = await createCanvasItem('map', 'New Map…', 'Canvas map')
  await expect(map).toContainText('Canvas map')
})

test('T-E-024 Zoom to Selection frames the whole section after a title click, then the previously active window', async () => {
  // Arrange two members and a distant bystander so fitting everything cannot pass.
  const { page, b } = await section()
  const canvas = (await page.locator('[data-canvas-container]').boundingBox())!
  const heading = page.getByRole('button', { name: 'Project', exact: true })
  const boundary = page.locator('[data-section-id]')
  const member = page.locator(`[data-node-id="${b}"]`)
  const title = member.locator('[data-dock-panel-id]')
  // Chromium can round a transformed intersection rectangle even when the whole element fits.
  const fullyInViewport = { ratio: 0.999999 }
  await title.click()
  const before = await boundary.boundingBox()

  await test.step('Click the section title and zoom to its full boundary', async () => {
    await heading.click()
    expect(await boundary.boundingBox()).toEqual(before)
    await page.keyboard.press('ControlOrMeta+2')
    await settleCamera(page)
    const frame = (await boundary.boundingBox())!
    expect(frame.width / canvas.width).toBeCloseTo(0.9, 2)
    expect(frame.x + frame.width / 2).toBeCloseTo(canvas.x + canvas.width / 2, 0)
    expect(frame.y + frame.height / 2).toBeCloseTo(canvas.y + canvas.height / 2, 0)
    await expect(heading).toBeInViewport(fullyInViewport)
    await expect(boundary).toBeInViewport(fullyInViewport)
  })

  await test.step('Click the same member again and zoom to that window alone', async () => {
    await title.click()
    await page.keyboard.press('ControlOrMeta+2')
    await settleCamera(page)
    const box = (await member.boundingBox())!
    expect(Math.max(box.width / canvas.width, box.height / canvas.height)).toBeCloseTo(0.9, 2)
    expect(box.x + box.width / 2).toBeCloseTo(canvas.x + canvas.width / 2, 0)
    expect(box.y + box.height / 2).toBeCloseTo(canvas.y + canvas.height / 2, 0)
    await expect(member).toBeInViewport(fullyInViewport)
  })
})
