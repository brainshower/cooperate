// Extensions — Settings → Extensions — Phase 18, stage 3-app-building (REQ-048, REQ-049, REQ-050); Phase 20 CoOperate Rename (REQ-010)
// Test Plans: extensions §4.8, cooperate-rename §4.1.10
// The one list of what is installed, Remove…, installing the same extension again, and
// Edit. One app per test (closed in afterEach), each with the fixture installed and its board open.
// T-E-20.1.04: an installed extension whose page reaches the host API by the registry's global
// (`BRAND.pinned.extensionGlobal`, filled into the fixture's code when it is written).
import { test, expect } from '@playwright/test'
import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import {
  appFolder, cateJson, cateRun, closePanels, extensionList, extensionPanels, extensionsText as en, frame, inPanel, installFixture, installFromTerminal, launchExtensionFixture, newPanel,
  panelLoaded, panelNotes, type ExtensionFixture,
} from './fixtures/extensions'
import settings from '../src/shared/i18n/locales/en/settings.json'
import { focusPanel } from './fixtures/faux-pi'
import { answerNativeMenus, canvasAppsMenu, menusShown } from './fixtures/nativeMenu'
import { CATE_PANEL_READY } from '../src/shared/ipc-channels'

let f: ExtensionFixture
/** The seeded board "Vendor renewal", its open panel and its two notes (fresh for each test). */
let board = ''
let boardPanel = ''
let notes: string[] = []

test.beforeEach(async () => {
  notes = []
  f = await launchExtensionFixture()
  await installFixture(f, 'notes-fixture')
  const before = await extensionPanels(f.page)
  board = (await cateJson<{ item: { id: string } }>(f, f.terminal, 'data', 'new', 'notes-fixture', 'Vendor renewal')).item.id
  boardPanel = await newPanel(f.page, before)
  for (const body of ['Northwind proposes a 12% uplift', 'Ask about multi-year pricing']) {
    notes.push((await cateJson<{ record: { id: string } }>(f, f.terminal, 'data', 'add', board, 'note', '--set', 'x=10', '--set', 'y=10', '--body', body)).record.id)
  }
  await panelLoaded(f.app, f.page, boardPanel)
})

test.afterEach(async () => { await f?.close() })

const fill = (text: string, values: Record<string, string | number>) => text.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(values[key]))
const text = settings.extensions
const dialog = () => f.page.locator('[data-settings-dialog]')
const entry = () => dialog().locator('[data-extension-entry="notes-fixture"]')
const openExtensionsSettings = () => f.page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'extensions' }))
const itemFolder = () => path.join(f.workspace, '.cooperate', 'extensions', 'notes-fixture', board)

/** A real right-click on the empty end of the first tab bar, the space after its last tab (DockTabBar.tsx's filler).
 *  `.dock-tab-bar` is the bar's own class (DockTabStack.tsx); it has no role or test id. */
async function rightClickEmptyTabBar(): Promise<void> {
  await test.step('right-click the empty end of the tab bar', async () => {
    const point = await f.page.locator('.dock-tab-bar').first().evaluate(bar => {
      const tabs = bar.querySelectorAll('[data-dock-panel-id]')
      const row = bar.firstElementChild!.getBoundingClientRect()
      const after = tabs.length > 0 ? tabs[tabs.length - 1].getBoundingClientRect().right : row.left
      const box = bar.getBoundingClientRect()
      const x = (after + row.right) / 2
      const y = box.top + box.height / 2
      const hit = document.elementFromPoint(x, y)
      return { x, y, empty: !!hit && bar.contains(hit) && !hit.closest('[data-dock-panel-id], button') }
    })
    expect(point.empty, 'the point is on the empty part of the tab bar, not a tab or a button').toBe(true)
    await f.page.mouse.click(point.x, point.y, { button: 'right' })
  }, { box: true })
}

test('T-E-021 the list shows an installed extension; Remove… → Remove takes it off the list', async () => {
  await openExtensionsSettings()
  await expect(dialog()).toBeVisible()
  // One entry: name, version, what it can reach in a sentence, when to use it, and Remove….
  await expect(dialog().locator('[data-extension-entry]')).toHaveCount(1)
  await expect(entry().locator('[data-extension-entry-name]')).toHaveText('Notes Fixture')
  await expect(entry().locator('[data-extension-entry-version]')).toHaveText(fill(text.version, { version: 1 }))
  const access = (await entry().locator('[data-extension-entry-access]').innerText()).trim()
  expect(access).toMatch(/^Can .+\.$/)
  for (const part of [fill(en.access.own, { records: 'notes and groups' }), en.access.workspaceRead, en.access.notify]) expect(access.toLowerCase()).toContain(part.toLowerCase())
  await expect(entry().locator('[data-extension-entry-when]')).toContainText(text.whenToUse)
  await expect(entry().locator('[data-extension-entry-when]')).toContainText('Loose notes that belong together but aren\'t tasks yet. One board per topic.')
  await expect(entry().getByRole('button')).toHaveText([text.edit.open, text.remove])
  // Nothing to browse, add or switch on: extensions come from asking the agent.
  await expect(dialog().locator('[data-anchor="extensions"]').getByRole('switch')).toHaveCount(0)
  await expect(dialog().locator('[data-anchor="extensions"]').getByRole('checkbox')).toHaveCount(0)
  await expect(dialog().locator('[data-extensions-empty]')).toHaveCount(0)

  // Remove… says what stops and what stays; Cancel changes nothing.
  await entry().locator('[data-extension-entry-remove]').click()
  const confirm = f.page.getByRole('dialog').filter({ hasText: fill(text.removeDialog.title, { name: 'Notes Fixture' }) })
  await expect(confirm.locator('[data-remove-extension-body]')).toHaveText(fill(text.removeDialog.body, { items: 'boards', records: 'notes and groups' }))
  await expect(confirm).toContainText(fill(text.removeDialog.again, { name: 'Notes Fixture' }))
  await confirm.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(confirm).toHaveCount(0)
  await expect(entry()).toHaveCount(1)
  expect((await extensionList(f)).map(row => row.id)).toEqual(['notes-fixture'])

  // Remove.
  await entry().locator('[data-extension-entry-remove]').click()
  await confirm.getByRole('button', { name: text.removeDialog.confirm, exact: true }).click()
  await expect(entry()).toHaveCount(0)
  await expect(dialog().locator('[data-extensions-empty]')).toHaveText(text.empty)
  await f.page.evaluate(() => window.__cateE2E!.closeSettings())
  expect(await extensionList(f)).toEqual([])
  // Its open panel says so, in the app's words, and draws nothing of the extension.
  const removed = frame(f.page, boardPanel)
  await expect(removed).toHaveAttribute('data-extension-mode', 'removed', { timeout: 15_000 })
  await expect(removed.locator('[data-extension-state="removed"]')).toContainText(en.states.removed.title)
  await expect(removed.locator('[data-extension-state="removed"]')).toContainText(fill(en.states.removed.line, { records: 'notes and groups', name: 'Notes Fixture' }))
  await expect(removed.locator('webview')).toHaveCount(0)
  await expect(f.page.locator(`[data-panel-more="${boardPanel}"]`)).toHaveCount(0)
  // What was saved stays where it is, as files, and is still listed; the source folder stays too.
  expect(readdirSync(path.join(itemFolder(), 'records')).sort()).toEqual(notes.map(id => `${id}.md`).sort())
  expect(existsSync(path.join(appFolder(f.home, 'notes-fixture'), 'manifest.json'))).toBe(true)
  const listed = (await cateJson<{ items: Array<{ id: string; extension: { installed: boolean } }> }>(f, f.terminal, 'data', 'list')).items.find(item => item.id === board)
  expect(listed).toMatchObject({ extension: { id: 'notes-fixture', installed: false } })
  // For agents it is no longer there.
  const described = await cateRun(f, f.terminal, 'extension', 'describe', 'notes-fixture')
  expect(described.code).toBe(1)
  expect(described.output).toContain('no-such-extension')
})

test('T-E-022 the same extension installed again picks its items back up: they open as before', async () => {
  // Removed first (Remove… itself is T-E-021's subject): the open panel says so.
  expect(await f.page.evaluate(() => window.electronAPI.extensionRemove('notes-fixture'))).toEqual({ ok: true })
  await expect(frame(f.page, boardPanel)).toHaveAttribute('data-extension-mode', 'removed', { timeout: 15_000 })
  expect(await extensionList(f)).toEqual([])
  // The agent builds it again; the user approves, as for any new extension.
  const added = await installFromTerminal(f, appFolder(f.home, 'notes-fixture'))
  expect(added.status).toBe('pending')
  expect((await extensionList(f)).map(row => row.id)).toEqual(['notes-fixture'])
  // The panel that was open comes back to the extension's own page, with the notes that were saved.
  await expect(frame(f.page, boardPanel)).toHaveAttribute('data-extension-mode', 'content', { timeout: 15_000 })
  expect(await panelLoaded(f.app, f.page, boardPanel)).toMatchObject({ item: board, itemName: 'Vendor renewal', readOnly: '' })
  expect((await panelNotes(f.app, f.page, boardPanel)).map(note => note.id).sort()).toEqual([...notes].sort())
  // Closed and opened again: the same item, by the same id, and it can be changed again.
  await closePanels(f.page, boardPanel)
  const before = await extensionPanels(f.page)
  expect(await cateJson(f, f.terminal, 'extension', 'open', board)).toMatchObject({ item: { id: board, name: 'Vendor renewal' }, alreadyOpen: false })
  const panel = await newPanel(f.page, before)
  expect(await panelLoaded(f.app, f.page, panel)).toMatchObject({ item: board, readOnly: '' })
  expect((await panelNotes(f.app, f.page, panel)).map(note => note.text).sort()).toEqual(['Ask about multi-year pricing', 'Northwind proposes a 12% uplift'])
  expect(await cateJson(f, f.terminal, 'data', 'show', board)).toMatchObject({ id: board, extension: { id: 'notes-fixture', installed: true }, counts: { note: 2 }, readOnly: null })
  await cateJson(f, f.terminal, 'data', 'add', board, 'note', '--set', 'x=5', '--set', 'y=5', '--body', 'Added after the reinstall')
  await expect.poll(async () => (await panelNotes(f.app, f.page, panel)).length, { timeout: 15_000 }).toBe(3)
  // And it is back in Settings → Extensions.
  await focusPanel(f, panel)
  await openExtensionsSettings()
  await expect(entry().locator('[data-extension-entry-name]')).toHaveText('Notes Fixture')
  await expect(dialog().locator('[data-extensions-empty]')).toHaveCount(0)
  await f.page.evaluate(() => window.__cateE2E!.closeSettings())
})

test('T-E-023 Edit: Cancel changes nothing; Save puts the new name, icon and when to use it in Settings, on the open panel, in every create menu and in extension list', {
  annotation: [
    { type: 'requirement', description: 'REQ-050: When the user cancels an extension edit, the app shall discard the changes.' },
    { type: 'requirement', description: 'REQ-050: When the user saves an extension edit, the app shall make the new name, icon and wording available.' },
    { type: 'requirement', description: 'REQ-051: When the user saves an extension edit, the create menus shall show the new name and icon.' },
  ],
}, async () => {
  const OWN = 'Loose notes that belong together but aren\'t tasks yet. One board per topic.'
  const NEW = 'Ideas and questions only. Not for tasks with owners.'
  type Row = { id: string; name: string; icon: string | null; version: number; whenToUse: string }
  const row = async () => (await cateJson<{ extensions: Row[] }>(f, f.terminal, 'extension', 'list')).extensions.find(candidate => candidate.id === 'notes-fixture')!
  const form = () => dialog().locator('[data-extension-edit-form]')
  const picker = () => f.page.locator('[data-icon-picker]')
  const glyph = (locator: ReturnType<typeof entry>) => locator.locator('svg').first().evaluate(node => node.innerHTML)
  const tabIcon = () => f.page.locator(`[data-dock-panel-id="${boardPanel}"]`)
  const before = await row()
  expect(before).toMatchObject({ name: 'Notes Fixture', icon: 'note-pencil', whenToUse: OWN })
  const iconBefore = await glyph(tabIcon())
  // What every create menu calls the extension, and the icon it shows (REQ-051.6). Read with Settings closed.
  await answerNativeMenus(f.app)
  const lastMenu = async (show: () => Promise<unknown>) => {
    const shown = (await menusShown(f.app)).length
    await show()
    await expect.poll(async () => (await menusShown(f.app)).length).toBe(shown + 1)
    return (await menusShown(f.app)).at(-1)!
  }
  const inMenus = async () => {
    const button = f.page.locator('[data-extension-tool="notes-fixture"]')
    const header = (await lastMenu(() => button.click()))[0]!
    const rightClick = await lastMenu(async () => {
      const box = (await f.page.locator('[data-canvas-container]').first().boundingBox())!
      await f.page.mouse.click(box.x + box.width - 60, box.y + 120, { button: 'right' })
    })
    const newTab = (await lastMenu(rightClickEmptyTabBar)).find(item => item.label === 'New Tab')!.submenu!
    // The setup CLI leaves the terminal active, where Ctrl+K belongs to the shell.
    await f.page.keyboard.press('ControlOrMeta+Escape')
    await f.page.keyboard.press('ControlOrMeta+k')
    await expect(f.page.getByTestId('palette-input')).toBeFocused()
    const commands = f.page.locator('[data-palette-command^="extension:notes-fixture:"]')
    await expect(commands).toHaveCount(2)
    const palette = { titles: await commands.allInnerTexts(), icons: await commands.evaluateAll(rows => rows.map(row => row.querySelector('svg')!.innerHTML)) }
    await f.page.keyboard.press('Escape')
    await expect(commands).toHaveCount(0)
    const submenus = (menu: typeof rightClick) => menu.filter(item => item.submenu?.some(entry => entry.id?.startsWith('extension:notes-fixture:'))).map(item => item.label)
    return { button: await button.getAttribute('aria-label'), buttonIcon: await glyph(button), header, rightClick: submenus(canvasAppsMenu(rightClick)), newTab: submenus(newTab), palette }
  }

  const menusBefore = await test.step('the toolbar, the right-click menu, New tab ▸ and the palette name the extension', async () => {
    const menus = await inMenus()
    expect(menus).toMatchObject({ button: 'Notes Fixture', buttonIcon: iconBefore, header: { label: 'Notes Fixture', enabled: false }, rightClick: ['Notes Fixture'], newTab: ['Notes Fixture'],
      palette: { titles: ['Notes Fixture: New board…', 'Notes Fixture: Open…'], icons: [iconBefore, iconBefore] } })
    return menus
  })

  await test.step('Edit, change everything, Cancel: nothing changed anywhere', async () => {
    await openExtensionsSettings()
    await expect(entry().locator('[data-extension-entry-name]')).toHaveText('Notes Fixture')
    // At rest there is no help line.
    await expect(dialog().locator('[data-extension-edit-help]')).toHaveCount(0)
    await expect(entry()).not.toContainText(text.edit.nameHelp)
    await entry().locator('[data-extension-entry-edit]').click()
    await expect(form()).toBeVisible()
    await expect(form().locator('[data-extension-edit-name]')).toBeFocused()
    await expect(form().locator('[data-extension-edit-help="name"]')).toHaveText(text.edit.nameHelp)
    await expect(form().locator('[data-extension-edit-help="whenToUse"]')).toHaveText(fill(text.edit.whenToUseHelp, { name: 'Notes Fixture' }))
    await form().locator('[data-extension-edit-name]').fill('Thrown away')
    await form().locator('[data-extension-edit-when]').fill('Never saved.')
    await form().locator('[data-icon-picker-button]').click()
    await expect(picker()).toBeVisible()
    await expect(picker().locator('[aria-pressed="true"]')).toHaveAttribute('data-icon-name', 'note-pencil')
    await picker().locator('[data-icon-picker-filter]').fill('lightbulb')
    await picker().locator('[data-icon-name="lightbulb"]').click()
    await expect(picker()).toHaveCount(0)
    await form().locator('[data-extension-edit-cancel]').click()
    await expect(form()).toHaveCount(0)
    await expect(entry().locator('[data-extension-entry-name]')).toHaveText('Notes Fixture')
    await expect(entry().locator('[data-extension-entry-when]')).toContainText(OWN)
    expect(await row()).toEqual(before)
    expect(await glyph(tabIcon())).toBe(iconBefore)
    // The toolbar, the right-click menu, New tab ▸ and the palette still say what they said.
    await f.page.evaluate(() => window.__cateE2E!.closeSettings())
    expect(await inMenus()).toEqual(menusBefore)
  })

  await test.step('Escape in the icon picker closes the picker only, and a blank name can\'t be saved', async () => {
    await openExtensionsSettings()
    await entry().locator('[data-extension-entry-edit]').click()
    await expect(form().locator('[data-extension-edit-name]')).toHaveValue('Notes Fixture')
    await expect(form().locator('[data-extension-edit-when]')).toHaveValue(OWN)
    const formIcon = await glyph(form().locator('[data-icon-picker-button]'))
    await form().locator('[data-icon-picker-button]').click()
    await expect(picker().locator('[data-icon-picker-filter]')).toBeFocused()
    await f.page.keyboard.press('Escape')
    await expect(picker()).toHaveCount(0)
    await expect(form()).toBeVisible()
    expect(await glyph(form().locator('[data-icon-picker-button]'))).toBe(formIcon)
    await form().locator('[data-extension-edit-name]').fill('  ')
    await expect(form().locator('[data-extension-edit-save]')).toBeDisabled()
  })

  const tile = await test.step('a new name, icon and wording, saved, show in Settings', async () => {
    await form().locator('[data-extension-edit-name]').fill('Loose notes')
    await form().locator('[data-extension-edit-when]').fill(NEW)
    await form().locator('[data-icon-picker-button]').click()
    await picker().locator('[data-icon-picker-filter]').fill('lightbulb')
    await picker().locator('[data-icon-name="lightbulb"]').click()
    // Nothing has reached agents yet.
    expect(await row()).toEqual(before)
    await form().locator('[data-extension-edit-save]').click()
    await expect(form()).toHaveCount(0)
    await expect(entry().locator('[data-extension-entry-name]')).toHaveText('Loose notes')
    await expect(entry().locator('[data-extension-entry-version]')).toHaveText(fill(text.version, { version: before.version }))
    await expect(entry().locator('[data-extension-entry-when]')).toContainText(NEW)
    await expect(dialog().locator('[data-extension-edit-help]')).toHaveCount(0)
    const saved = await glyph(entry().locator('[data-extension-entry-tile]'))
    expect(saved).not.toBe(iconBefore)
    return saved
  })

  await test.step('agents read the new values, the version did not move, and the open panel\'s tab has the new icon', async () => {
    expect(await row()).toEqual({ ...before, name: 'Loose notes', icon: 'lightbulb', whenToUse: NEW })
    expect(await cateJson(f, f.terminal, 'extension', 'describe', 'Loose notes')).toMatchObject({ extension: { id: 'notes-fixture', name: 'Loose notes', whenToUse: NEW } })
    await expect.poll(() => glyph(tabIcon()), { timeout: 15_000 }).toBe(tile)
  })

  await test.step('Use the extension\'s own wording brings the declared text back, once saved', async () => {
    await entry().locator('[data-extension-entry-edit]').click()
    await form().locator('[data-extension-edit-own-wording]').click()
    await expect(form().locator('[data-extension-edit-when]')).toHaveValue(OWN)
    expect((await row()).whenToUse).toBe(NEW)
    await form().locator('[data-extension-edit-save]').click()
    await expect(form()).toHaveCount(0)
    expect(await row()).toMatchObject({ name: 'Loose notes', icon: 'lightbulb', whenToUse: OWN, version: before.version })
    await f.page.evaluate(() => window.__cateE2E!.closeSettings())
  })

  await test.step('every create menu carries the saved name and icon', async () => {
    expect(await inMenus()).toEqual({ button: 'Loose notes', buttonIcon: tile, header: { label: 'Loose notes', enabled: false }, rightClick: ['Loose notes'], newTab: ['Loose notes'],
      palette: { titles: ['Loose notes: New board…', 'Loose notes: Open…'], icons: [tile, tile] } })
  })
})

test('T-E-20.1.04 an installed extension that calls the host API by the registry\'s global draws and tells its frame it is ready', async () => {
  // Arrange: the fixture installed the way an agent installs one; every ready message a panel
  // sends its <webview> frame is recorded (the frame's `ipc-message` event, caught on the way down).
  await installFixture(f, 'host-global-fixture')
  await f.page.evaluate(channel => {
    const said: string[] = []
    ;(window as unknown as { __panelsReady: string[] }).__panelsReady = said
    document.addEventListener('ipc-message', event => {
      if ((event as Event & { channel?: string }).channel !== channel) return
      said.push((event.target as Element).closest('[data-extension-frame]')?.getAttribute('data-extension-frame') ?? '')
    }, true)
  }, CATE_PANEL_READY)
  const before = await extensionPanels(f.page)

  // Act: open it.
  await cateJson(f, f.terminal, 'extension', 'open', 'host-global-fixture')
  const panel = await newPanel(f.page, before)

  // Assert: the page drew what the host answered through the global, and said so to its frame.
  const drawn = await panelLoaded(f.app, f.page, panel)
  expect(drawn).toMatchObject({ panel: 'host-global', panelId: panel, version: expect.stringMatching(/^\d+$/) })
  expect(await inPanel<string>(f.app, f.page, panel, 'document.querySelector("h1").textContent')).toBe(`Host API version ${drawn.version}`)
  await expect.poll(() => f.page.evaluate(() => (window as unknown as { __panelsReady: string[] }).__panelsReady), { timeout: 15_000 }).toContain(panel)
  await expect(frame(f.page, panel)).toHaveAttribute('data-extension-mode', 'content')
})
