// Extensions — every create menu and Open… — Phase 18, stage 3b (REQ-051, REQ-052)
// Test Plan: extensions §4.9.1, §4.9.2
// The toolbar button, the canvas right-click menu, the tab bar's New tab ▸ and the
// command palette make an extension's item and open it where the menu was used;
// Open… gets back to an item that was closed, and restores an archived one.
// Everything works with no canvas. Native menus are answered in main
// (fixtures/nativeMenu.ts). One app per test (extension fixture, closed in afterEach so a failure keeps its evidence).
// Each test starts with the three fixtures installed and nothing made.
import { test, expect } from '@playwright/test'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import {
  cateJson, closePanels, extensionPanels, extensionsText as en, frame, installFixture, launchExtensionFixture, newPanel, panelLoaded, type ExtensionFixture,
} from './fixtures/extensions'
import { answerNativeMenus, canvasAppsMenu, menusShown, pickNextMenuItem, type ShownMenuItem } from './fixtures/nativeMenu'
import { focusPanel } from './fixtures/faux-pi'

let f: ExtensionFixture

test.beforeEach(async () => {
  f = await launchExtensionFixture()
  await answerNativeMenus(f.app)
  await installFixture(f, 'notes-fixture')
  await installFixture(f, 'tracker-fixture')
  await installFixture(f, 'dashboard-fixture')
})

test.afterEach(async () => { await f?.close() })

const NOTES_ENTRIES = [{ id: 'extension:notes-fixture:new:board', label: 'New board…' }, { id: 'extension:notes-fixture:open', label: 'Open…' }]
const TRACKER_ENTRIES = [
  { label: 'New', submenu: [{ id: 'extension:tracker-fixture:new:pipeline', label: 'Pipeline…' }, { id: 'extension:tracker-fixture:new:contact-list', label: 'Contact list…' }] },
  { id: 'extension:tracker-fixture:open', label: 'Open…' },
]
const DASHBOARD_ENTRIES = [{ id: 'extension:dashboard-fixture:single:dashboard', label: 'Open' }]
const SUBMENUS = [
  { label: 'Notes Fixture', submenu: NOTES_ENTRIES }, { label: 'Tracker Fixture', submenu: TRACKER_ENTRIES }, { label: 'Dashboard Fixture', submenu: DASHBOARD_ENTRIES },
]

const activePanel = () => f.page.evaluate(() => window.__cateE2E!.activePanelId())
const location = (panelId: string) => f.page.evaluate(id => window.__cateE2E!.panelLocation(id), panelId)
const tool = (id: string) => f.page.locator(`[data-extension-tool="${id}"]`)
const newDialog = () => f.page.locator('[data-extension-new-dialog]')
const openDialog = () => f.page.locator('[data-extension-open-dialog]')
const rowNames = () => openDialog().locator('[data-open-item] > span:first-child').allInnerTexts()
/** Who made an item, and how: the first line of its change log. */
function firstChange(extension: string, itemId: string): { by: { kind: string }; changes: Array<{ action: string }> } {
  const folder = path.join(f.workspace, '.cooperate', 'extensions', extension, itemId, '.history')
  const [file] = readdirSync(folder).sort()
  return JSON.parse(readFileSync(path.join(folder, file!), 'utf8').split('\n')[0]!)
}
const itemOf = async (panelId: string) => (await panelLoaded(f.app, f.page, panelId)).item!

/** Do what shows a native menu, picking `id` from it (null: dismiss it). Returns the menu shown. */
async function menuFrom(show: () => Promise<unknown>, id: string | null): Promise<ShownMenuItem[]> {
  const shown = (await menusShown(f.app)).length
  if (id) await pickNextMenuItem(f.app, id)
  await show()
  await expect.poll(async () => (await menusShown(f.app)).length).toBe(shown + 1)
  return (await menusShown(f.app)).at(-1)!
}
const toolbarMenu = (extension: string, id: string | null) => menuFrom(() => tool(extension).click(), id)
/** Right-click, with the pointer, the empty part of the tab bar of the stack a panel is a tab of: just right of its last tab. */
const tabBarMenu = (panelId: string, id: string | null) => menuFrom(async () => {
  const stack = await f.page.evaluate(panel => window.__cateE2E!.dockStackOf(panel), panelId)
  if (!stack) throw new Error(`panel ${panelId} is not a tab of a stack`)
  // `.dock-tab-bar` is the stack's tab bar (DockTabStack.tsx); its empty end is the spacer after the last tab.
  const bar = f.page.locator(`[data-dock-stack-id="${stack}"] > .dock-tab-bar`).first()
  const [barBox, lastTab] = await Promise.all([bar.boundingBox(), bar.locator('[data-dock-panel-id]').last().boundingBox()])
  await f.page.mouse.click(lastTab!.x + lastTab!.width + 12, barBox!.y + barBox!.height / 2, { button: 'right' })
}, id)
const newTab = (menu: ShownMenuItem[]) => menu.find(item => item.label === 'New Tab')!.submenu!

/** Fill the New dialog and press Create; returns the panel that opened. */
async function createFromDialog(title: string, name: string): Promise<string> {
  const before = await extensionPanels(f.page)
  await expect(newDialog().locator('h3')).toHaveText(title)
  const field = newDialog().locator('[data-extension-new-field]')
  await expect(field).toBeFocused()
  const create = newDialog().getByRole('button', { name: en.dialogs.new.confirm, exact: true })
  await expect(create).toBeDisabled()
  await field.fill(name)
  await expect(create).toBeEnabled()
  await create.click()
  await expect(newDialog()).toHaveCount(0)
  return newPanel(f.page, before)
}
/** A window made from the toolbar or the palette has no point yet: the canvas asks for its spot. */
async function pickSpot(panelId: string): Promise<void> {
  const asking = f.page.getByText('Pick a spot', { exact: false })
  await expect.poll(async () => (await location(panelId))?.kind === 'canvas' || await asking.isVisible(), { timeout: 15_000 }).toBe(true)
  if ((await location(panelId))?.kind !== 'canvas') await f.page.keyboard.press('1')
  await expect.poll(async () => (await location(panelId))?.kind).toBe('canvas')
}

for (const [extension, name] of [['tracker-fixture', 'Tracker Fixture'], ['notes-fixture', 'Notes Fixture']]) {
  test(`T-E-033 Open… on ${name} with nothing saved shows only its title and "Nothing saved in this workspace yet.": no filter, no rows; Escape closes it`, async () => {
    await toolbarMenu(extension, `extension:${extension}:open`)
    await expect(openDialog().locator('[data-open-item-empty]')).toHaveText(en.dialogs.open.empty)
    await expect(openDialog().locator('[data-open-item]')).toHaveCount(0)
    await expect(openDialog().locator('[data-open-item-group]')).toHaveCount(0)
    await expect(openDialog().locator('[data-open-item-filter]')).toHaveCount(0)
    await expect(openDialog().locator('input, button')).toHaveCount(0)
    // The title and that one line are all the dialog says.
    await expect(openDialog().locator('h3')).toHaveText(`Open in ${name}`)
    expect((await openDialog().innerText()).split('\n').map(line => line.trim()).filter(Boolean)).toEqual([`Open in ${name}`, 'Nothing saved in this workspace yet.'])
    // With no field to hold it, the keyboard is the dialog's: Enter opens nothing, Escape closes.
    await expect(openDialog()).toBeFocused()
    await f.page.keyboard.press('ArrowDown')
    await f.page.keyboard.press('Enter')
    await expect(openDialog()).toBeVisible()
    await f.page.keyboard.press('Escape')
    await expect(openDialog()).toHaveCount(0)
    expect(await extensionPanels(f.page)).toEqual([])
  })
}

test('T-E-024 New board… from the toolbar on a canvas makes the item as the user and opens it on that canvas with focus; right-click and the palette carry the same entries', async () => {
  let panel = ''

  await test.step('one button per ready extension, after Board and Map, in installed order', async () => {
    const order = await f.page.locator('[data-toolbar-card] button[aria-label]').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')))
    const at = (label: string) => order.indexOf(label)
    expect(at('Board')).toBeGreaterThanOrEqual(0)
    expect(at('Map')).toBeGreaterThan(at('Board'))
    expect(order.slice(at('Map') + 1, at('Map') + 4)).toEqual(['Notes Fixture', 'Tracker Fixture', 'Dashboard Fixture'])
    // Voice follows the extensions, in its own group (Toolbar and Sidebar REQ-001).
    expect(order[at('Dashboard Fixture') + 1]).toBe('Voice')
  })

  await test.step('the menu is headed by the extension\'s name; a dismissed menu does nothing', async () => {
    expect(await toolbarMenu('notes-fixture', null)).toEqual([{ label: 'Notes Fixture', enabled: false }, ...NOTES_ENTRIES])
    expect(await toolbarMenu('tracker-fixture', null)).toEqual([{ label: 'Tracker Fixture', enabled: false }, ...TRACKER_ENTRIES])
    expect(await toolbarMenu('dashboard-fixture', null)).toEqual([{ label: 'Dashboard Fixture', enabled: false }, ...DASHBOARD_ENTRIES])
    await expect(newDialog()).toHaveCount(0)
    expect(await extensionPanels(f.page)).toEqual([])
  })

  await test.step('New board… → the dialog; Cancel makes nothing', async () => {
    await toolbarMenu('notes-fixture', 'extension:notes-fixture:new:board')
    await expect(newDialog()).toBeVisible()
    await newDialog().locator('[data-extension-new-field]').fill('Thrown away')
    await newDialog().getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(newDialog()).toHaveCount(0)
    expect(await extensionPanels(f.page)).toEqual([])
  })

  await test.step('Create makes the board as the user and opens it on the canvas, focused', async () => {
    await toolbarMenu('notes-fixture', 'extension:notes-fixture:new:board')
    panel = await createFromDialog('New board', 'Vendor renewal')
    await pickSpot(panel)
    await expect.poll(activePanel).toBe(panel)
    const loaded = await panelLoaded(f.app, f.page, panel)
    expect(loaded).toMatchObject({ itemName: 'Vendor renewal' })
    expect(firstChange('notes-fixture', loaded.item!)).toMatchObject({ by: { kind: 'user' }, changes: [{ action: 'new' }] })
    await expect(frame(f.page, panel)).toHaveAttribute('aria-label', 'Vendor renewal')
  })

  await test.step('several kinds: New ▸ <Kind>… names the kind in the dialog', async () => {
    await toolbarMenu('tracker-fixture', 'extension:tracker-fixture:new:contact-list')
    const list = await createFromDialog('New contact list', 'Northwind team')
    await pickSpot(list)
    expect(await panelLoaded(f.app, f.page, list)).toMatchObject({ kind: 'contact-list' })
    await expect(frame(f.page, list)).toHaveAttribute('aria-label', 'Northwind team')
    expect(firstChange('tracker-fixture', await itemOf(list))).toMatchObject({ by: { kind: 'user' } })
  })

  await test.step('the single kind: Open opens its one item, and a second Open reveals the same panel', async () => {
    const before = await extensionPanels(f.page)
    await toolbarMenu('dashboard-fixture', 'extension:dashboard-fixture:single:dashboard')
    const dashboard = await newPanel(f.page, before)
    await pickSpot(dashboard)
    await expect.poll(activePanel).toBe(dashboard)
    await focusPanel(f, panel)
    await toolbarMenu('dashboard-fixture', 'extension:dashboard-fixture:single:dashboard')
    await expect.poll(activePanel).toBe(dashboard)
    expect(await extensionPanels(f.page)).toHaveLength(before.length + 1)
  })

  await test.step('right-click on the canvas carries the same entries: a submenu per extension after Board and Map', async () => {
    const canvas = f.page.locator('[data-canvas-container]').first()
    const menu = await menuFrom(async () => {
      const box = (await canvas.boundingBox())!
      await f.page.mouse.click(box.x + box.width - 60, box.y + 120, { button: 'right' })
    }, null)
    const apps = canvasAppsMenu(menu)
    expect(apps.slice(0, 2).map(item => item.label)).toEqual(['Board', 'Map'])
    expect(apps[2]).toEqual({ type: 'separator' })
    expect(apps.slice(3)).toEqual(SUBMENUS)
  })

  await test.step('the palette carries them: New per kind, Open… per extension, Open for the single kind, found by the extension\'s name', async () => {
    await f.page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
    const palette = f.page.locator('[data-palette-command^="extension:"]')
    await f.page.keyboard.type('fixture:')
    await expect(palette).toHaveText([
      'Notes Fixture: New board…', 'Notes Fixture: Open…',
      'Tracker Fixture: New pipeline…', 'Tracker Fixture: New contact list…', 'Tracker Fixture: Open…',
      'Dashboard Fixture: Open',
    ])
    await f.page.locator('[data-palette-command="extension:tracker-fixture:new:pipeline"]').click()
    const pipeline = await createFromDialog('New pipeline', 'Enterprise renewals')
    await pickSpot(pipeline)
    expect(await panelLoaded(f.app, f.page, pipeline)).toMatchObject({ kind: 'pipeline' })
    await expect(frame(f.page, pipeline)).toHaveAttribute('aria-label', 'Enterprise renewals')
    await expect.poll(activePanel).toBe(pipeline)
  })
})

test('T-E-025 an item that was closed is reopened through Open…; an archived one is restored there and the dialog stays open', async () => {
  // Arrange: two boards, the second changed later, and a contact list and a pipeline; all closed.
  const made = (extension: string, name: string, ...kind: string[]) =>
    cateJson<{ item: { id: string } }>(f, f.terminal, 'data', 'new', extension, name, ...kind).then(result => result.item.id)
  const firstItem = await made('notes-fixture', 'Vendor renewal')
  const secondItem = await made('notes-fixture', 'Q1 planning')
  await made('tracker-fixture', 'Northwind team', '--kind', 'contact-list')
  await made('tracker-fixture', 'Enterprise renewals', '--kind', 'pipeline')
  await expect.poll(() => extensionPanels(f.page), { timeout: 30_000 }).toHaveLength(4)
  await closePanels(f.page, ...(await extensionPanels(f.page)))
  await expect.poll(() => extensionPanels(f.page)).toEqual([])
  let reopened = ''

  await test.step('Open…: the title, the filter focused, the newest change first, the first row highlighted; the filter narrows; Escape opens nothing', async () => {
    await toolbarMenu('notes-fixture', 'extension:notes-fixture:open')
    await expect(openDialog().locator('h3')).toHaveText('Open in Notes Fixture')
    await expect(openDialog().locator('[data-open-item-filter]')).toBeFocused()
    await expect(openDialog().locator('[data-open-item-filter]')).toHaveAttribute('placeholder', en.dialogs.open.filter)
    await expect.poll(rowNames).toEqual(['Q1 planning', 'Vendor renewal'])
    await expect(openDialog().locator('[data-open-item-group]')).toHaveCount(0)
    await expect(openDialog().locator('[data-open-item-highlighted]')).toContainText('Q1 planning')
    await expect(openDialog().locator('[data-open-item-highlighted] [data-open-item-hint]')).toHaveText(en.dialogs.open.hint)
    await f.page.keyboard.type('vendor')
    await expect.poll(rowNames).toEqual(['Vendor renewal'])
    await f.page.keyboard.press('Escape')
    await expect(openDialog()).toHaveCount(0)
    expect(await extensionPanels(f.page)).toEqual([])
  })

  await test.step('by keyboard: down to the second row, Enter opens it with focus', async () => {
    await toolbarMenu('notes-fixture', 'extension:notes-fixture:open')
    await expect.poll(rowNames).toEqual(['Q1 planning', 'Vendor renewal'])
    await f.page.keyboard.press('ArrowDown')
    await expect(openDialog().locator('[data-open-item-highlighted]')).toContainText('Vendor renewal')
    await f.page.keyboard.press('Enter')
    await expect(openDialog()).toHaveCount(0)
    reopened = await newPanel(f.page, [])
    await pickSpot(reopened)
    expect(await panelLoaded(f.app, f.page, reopened)).toMatchObject({ item: firstItem, itemName: 'Vendor renewal' })
    await expect.poll(activePanel).toBe(reopened)
  })

  await test.step('choosing an item that is open reveals it; nothing opens twice', async () => {
    await f.page.evaluate(id => window.__cateE2E!.focusPanel(id), f.terminal)
    await expect.poll(activePanel).not.toBe(reopened)
    await toolbarMenu('notes-fixture', 'extension:notes-fixture:open')
    await openDialog().locator(`[data-open-item="${firstItem}"]`).click()
    await expect(openDialog()).toHaveCount(0)
    await expect.poll(activePanel).toBe(reopened)
    expect(await extensionPanels(f.page)).toEqual([reopened])
  })

  await test.step('archived with the user\'s own ⋯ → Archive, the other board is listed last in Open…, under Archived, with Restore', async () => {
    await toolbarMenu('notes-fixture', 'extension:notes-fixture:open')
    await openDialog().locator(`[data-open-item="${secondItem}"]`).click()
    const other = await newPanel(f.page, [reopened])
    await pickSpot(other)
    await panelLoaded(f.app, f.page, other)
    await focusPanel(f, other)
    await menuFrom(() => f.page.locator(`[data-panel-more="${other}"]`).click(), 'archive')
    await expect(frame(f.page, other)).toContainText(en.bands.restore)
    await closePanels(f.page, other)
    await toolbarMenu('notes-fixture', 'extension:notes-fixture:open')
    await expect.poll(rowNames).toEqual(['Vendor renewal', 'Q1 planning'])
    await expect(openDialog().locator('[data-open-item-group]')).toHaveText([en.dialogs.open.archived])
    const archived = openDialog().locator(`[data-open-item="${secondItem}"]`)
    await expect(archived).toHaveAttribute('data-open-item-archived', '')
    await expect(archived.locator('[data-open-item-restore]')).toHaveText(en.menu.restore)
    await expect(openDialog().locator(`[data-open-item="${firstItem}"] [data-open-item-restore]`)).toHaveCount(0)
  })

  await test.step('Restore: the dialog stays open, the board is back among the others, and it opens with no archived band', async () => {
    await openDialog().locator(`[data-open-item="${secondItem}"] [data-open-item-restore]`).click()
    await expect(openDialog().locator('[data-open-item-group]')).toHaveCount(0)
    await expect(openDialog()).toBeVisible()
    await expect.poll(rowNames).toEqual(['Q1 planning', 'Vendor renewal'])
    await expect(openDialog().locator('[data-open-item-restore]')).toHaveCount(0)
    expect(await extensionPanels(f.page)).toEqual([reopened])
    await openDialog().locator(`[data-open-item="${secondItem}"]`).click()
    const restored = await newPanel(f.page, [reopened])
    await pickSpot(restored)
    expect(await panelLoaded(f.app, f.page, restored)).toMatchObject({ item: secondItem })
    await expect(frame(f.page, restored).locator('[data-extension-band]')).toHaveCount(0)
    await closePanels(f.page, restored)
  })

  await test.step('an extension with several kinds: its items sit under each kind\'s plural, capitalised as New ▸ shows a kind', async () => {
    await menuFrom(() => tool('tracker-fixture').click(), 'extension:tracker-fixture:open')
    await expect(openDialog().locator('h3')).toHaveText('Open in Tracker Fixture')
    await expect.poll(rowNames).toEqual(['Enterprise renewals', 'Northwind team'])
    await expect(openDialog().locator('[data-open-item-group]')).toHaveText(['Pipelines', 'Contact lists'])
    await expect(openDialog().locator('[data-open-item-filter]')).toBeFocused()
  })
})

test.describe('with no canvas', () => {
  test('T-E-034 with no canvas, New board… from New tab ▸ makes the item and opens it as a tab of that stack with focus; Open… reopens it there',
    { annotation: { type: 'covers', description: 'T-E-025' } },
    async () => {
      // Arrange: the terminal becomes a tab first, so closing the canvas leaves the window tabs-only.
      await f.app.evaluate(({ ipcMain }) => { ipcMain.removeHandler('dialog:confirmCloseCanvas'); ipcMain.handle('dialog:confirmCloseCanvas', () => 'close') })
      await f.page.evaluate(id => window.__cateE2E!.movePanelToZone(id, 'center'), f.terminal)
      const [canvas] = await f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))
      await f.page.evaluate(id => window.__cateE2E!.closePanel(id), canvas!)
      await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))).toEqual([])
      await expect.poll(async () => (await location(f.terminal))?.kind).toBe('dock')
      const stack = await f.page.evaluate(id => window.__cateE2E!.dockStackOf(id), f.terminal)
      let panel = ''
      let item = ''
      let reopened = ''

      await test.step('New tab ▸: the panel types, then the same submenu per extension', async () => {
        const submenu = newTab(await tabBarMenu(f.terminal, null))
        const separator = submenu.findIndex(entry => entry.type === 'separator')
        expect(separator).toBeGreaterThan(0)
        expect(submenu.slice(separator + 1)).toEqual(SUBMENUS)
        await expect(newDialog()).toHaveCount(0)
      })

      await test.step('New board… → Create: a tab of the stack whose bar was right-clicked, active', async () => {
        await tabBarMenu(f.terminal, 'extension:notes-fixture:new:board')
        panel = await createFromDialog('New board', 'Tabs board')
        expect((await location(panel))?.kind).toBe('dock')
        expect(await f.page.evaluate(id => window.__cateE2E!.dockStackOf(id), panel)).toBe(stack)
        await expect.poll(activePanel).toBe(panel)
        const loaded = await panelLoaded(f.app, f.page, panel)
        expect(loaded).toMatchObject({ itemName: 'Tabs board' })
        item = loaded.item!
        expect(firstChange('notes-fixture', item)).toMatchObject({ by: { kind: 'user' }, changes: [{ action: 'new' }] })
        await expect(f.page.locator(`[data-tab-panel-id="${panel}"]`)).toContainText('Tabs board')
        expect(await f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))).toEqual([])
      })

      await test.step('closed, then reopened through Open… from the same menu: a tab of that stack again, with focus', async () => {
        await closePanels(f.page, panel)
        await expect.poll(() => extensionPanels(f.page)).toEqual([])
        await tabBarMenu(f.terminal, 'extension:notes-fixture:open')
        await expect.poll(async () => (await rowNames())[0]).toBe('Tabs board')
        await f.page.keyboard.press('Enter')
        await expect(openDialog()).toHaveCount(0)
        reopened = await newPanel(f.page, [])
        expect(await panelLoaded(f.app, f.page, reopened)).toMatchObject({ item, itemName: 'Tabs board' })
        expect(await f.page.evaluate(id => window.__cateE2E!.dockStackOf(id), reopened)).toBe(stack)
        await expect.poll(activePanel).toBe(reopened)
      })

      await test.step('the palette\'s command works here too: it opens beside the active tab', async () => {
        await f.page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k')
        await f.page.keyboard.type('Dashboard Fixture: Open')
        await f.page.locator('[data-palette-command="extension:dashboard-fixture:single:dashboard"]').click()
        const dashboard = await newPanel(f.page, [reopened])
        expect((await location(dashboard))?.kind).toBe('dock')
        await expect.poll(activePanel).toBe(dashboard)
        expect(await f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))).toEqual([])
      })
    })
})
