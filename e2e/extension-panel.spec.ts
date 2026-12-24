// Extensions — the extension panel: where an item opens, the ⋯ menu's Keep in workspace… and Delete…, the broken state, reload in place, the theme, and the UI kit in a real panel — Phase 18, stage 3-app-building (REQ-014, REQ-016–REQ-020, REQ-022)
// Test Plan: extensions §4.3.1, §4.3.3–§4.3.7, §4.3.9
// One app per test (extension fixture, closed in afterEach so a failure keeps its evidence).
// The agent is the scripted faux provider making real extension_* and data_* calls; native
// menus are answered by fixtures/nativeMenu.ts and the folder picker is stubbed in the main process.
import { test, expect } from '@playwright/test'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { ElectronApplication } from 'playwright'
import {
  EXTENSION_AGENT, appFolder, cateJson, cateRun, clickInPanel, closePanels, extensionPanels, extensionsText as en, frame, inPanel, installCard, installFixture,
  installFromTerminal, launchExtensionFixture, newPanel, panelData, panelLoaded, panelNotes, script, send, toolResult, turnsDone, writeFixtureExtension,
  type ExtensionFixture,
} from './fixtures/extensions'
import { installFauxResponder, startPiPanel, focusPanel } from './fixtures/faux-pi'
import { runCate } from './fixtures/workspace-cli-terminal'
import { answerNativeMenus, menusShown, pickNextMenuItem } from './fixtures/nativeMenu'
import { nodeOf } from './fixtures/artifact'

let f: ExtensionFixture
type Chat = Awaited<ReturnType<typeof startPiPanel>>
/** The seeded board "Vendor renewal" and its one note (fresh for each test, closed). */
let board = ''
let note = ''

test.beforeEach(async () => {
  f = await launchExtensionFixture()
  await installFauxResponder(f, EXTENSION_AGENT)
  await answerNativeMenus(f.app)
  await installFixture(f, 'notes-fixture')
  // Made by the terminal's agent, then closed: a chat is what opens it in the tests.
  const before = await extensionPanels(f.page)
  board = (await cateJson<{ item: { id: string } }>(f, f.terminal, 'data', 'new', 'notes-fixture', 'Vendor renewal')).item.id
  note = (await cateJson<{ record: { id: string } }>(f, f.terminal, 'data', 'add', board, 'note', '--set', 'x=10', '--set', 'y=10', '--body', 'Northwind proposes a 12% uplift')).record.id
  await closePanels(f.page, await newPanel(f.page, before))
})

test.afterEach(async () => { await f?.close() })

const fill = (text: string, values: Record<string, string | number>) => text.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(values[key]))
type Node = NonNullable<Awaited<ReturnType<typeof nodeOf>>>
const beside = (origin: Node, node: Node) => node.origin.x >= origin.origin.x + origin.size.width || node.origin.y >= origin.origin.y + origin.size.height
const overlap = (a: Node, b: Node) =>
  a.origin.x < b.origin.x + b.size.width && b.origin.x < a.origin.x + a.size.width && a.origin.y < b.origin.y + b.size.height && b.origin.y < a.origin.y + a.size.height
const activePanel = () => f.page.evaluate(() => window.__cateE2E!.activePanelId())
const tabIcon = (panelId: string) => f.page.locator(`[data-dock-panel-id="${panelId}"] svg`).first().evaluate(svg => svg.innerHTML)
/** The animations running on a panel's tab: the reveal pulse is one (resourceOpen.ts `pulseResourcePanel`). */
const tabAnimations = (panelId: string) => f.page.locator(`[data-dock-panel-id="${panelId}"]`).first().evaluate(tab => tab.getAnimations().length)

/** A chat on the canvas whose agent opens the seeded board with extension_open; returns the chat and the board's new panel. */
async function openBoardFromChat(): Promise<{ chat: Chat; boardPanel: string }> {
  return test.step('a chat\'s agent opens the board with extension_open', async () => {
    const before = await extensionPanels(f.page)
    const chat = await startPiPanel(f, { x: 60, y: 520 }, script([{ name: 'extension_open', args: { target: board } }]))
    const boardPanel = await newPanel(f.page, before)
    await expect(turnsDone(chat.surface)).toHaveCount(1, { timeout: 30_000 })
    return { chat, boardPanel }
  }, { box: true })
}

/** What the next folder picker answers (null: the user cancels). */
async function answerFolderPicker(app: ElectronApplication, chosen: string | null): Promise<void> {
  await app.evaluate(({ dialog }, folder) => {
    const state = globalThis as unknown as { __folderPicker?: unknown[] }
    state.__folderPicker = []
    dialog.showOpenDialog = (async (...args: unknown[]) => {
      state.__folderPicker!.push(args.at(-1))
      return folder ? { canceled: false, filePaths: [folder] } : { canceled: true, filePaths: [] }
    }) as typeof dialog.showOpenDialog
  }, chosen)
}
const folderPickerCalls = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as unknown as { __folderPicker?: Array<{ defaultPath?: string; properties?: string[] }> }).__folderPicker ?? [])

/** Press ⋯ on a panel's tab and pick an entry of the native menu (null: pick nothing). Returns the labels the menu showed. */
async function pickFromMenu(panelId: string, id: string | null): Promise<string[]> {
  await focusPanel(f, panelId)
  const shown = (await menusShown(f.app)).length
  if (id) await pickNextMenuItem(f.app, id)
  await f.page.locator(`[data-panel-more="${panelId}"]`).click()
  await expect.poll(async () => (await menusShown(f.app)).length).toBe(shown + 1)
  return (await menusShown(f.app)).at(-1)!.filter(item => item.type !== 'separator').map(item => item.label ?? '')
}

test('T-E-007 extension_open from a chat on a canvas opens the item beside the chat without taking focus; the tab shows the extension\'s icon', async () => {
  const { chat, boardPanel } = await openBoardFromChat()
  const [chatNode, panelNode] = await Promise.all([nodeOf(f.page, chat.panelId), nodeOf(f.page, boardPanel)])
  expect(beside(chatNode!, panelNode!)).toBe(true)
  expect(overlap(chatNode!, panelNode!)).toBe(false)
  expect((await f.page.evaluate(id => window.__cateE2E!.panelLocation(id), boardPanel))?.kind).toBe('canvas')
  // The chat the agent works in keeps the focus.
  expect(await activePanel()).toBe(chat.panelId)
  expect(await toolResult(f.page, chat.chatId, 'extension_open')).toEqual({ panelId: boardPanel, item: { id: board, name: 'Vendor renewal' }, record: null, focused: false, alreadyOpen: false })
  // The panel shows the item, named by it.
  expect(await panelLoaded(f.app, f.page, boardPanel)).toMatchObject({ item: board, itemName: 'Vendor renewal', readOnly: '' })
  expect((await panelNotes(f.app, f.page, boardPanel)).map(row => row.text)).toEqual(['Northwind proposes a 12% uplift'])
  await expect(frame(f.page, boardPanel)).toHaveAttribute('aria-label', 'Vendor renewal')
  await expect(f.page.locator(`[data-dock-panel-id="${boardPanel}"]`)).toContainText('Vendor renewal')
  // The tab carries the icon the extension declared (another extension's differs: see T-I-003), and the
  // panel has no header of its own repeating it.
  await expect(frame(f.page, boardPanel).locator('header')).toHaveCount(0)
  expect(await tabIcon(boardPanel)).toContain('<path')
  // The call that opened it left a link to the item in the chat.
  await expect(chat.surface.locator(`[data-made-card="extension"][data-item-card="${board}"]`)).toHaveCount(1)
  await expect(chat.surface.locator(`[data-made-card="extension"][data-item-card="${board}"] [data-item-card-label]`)).toHaveText('Vendor renewal')
})

test('T-E-008 opening an item that is already open reveals it without a second panel, and lands on the record asked for; an unknown record is refused; a panel newly opened at a record is told it too', async () => {
  const { chat, boardPanel } = await openBoardFromChat()
  const panels = await extensionPanels(f.page)

  await test.step('the agent opens the open item at a record: its tab pulses, no second panel, the focus stays', async () => {
    await focusPanel(f, chat.panelId)
    // At rest the tab runs no animation, so the one that starts below is the reveal.
    await expect.poll(() => tabAnimations(boardPanel), { timeout: 10_000 }).toBe(0)
    await send(chat.surface, script([{ name: 'extension_open', args: { target: 'Vendor renewal', record: note } }]))
    // Polled from the send: the pulse lasts 3.6 s and starts during the turn.
    await expect.poll(() => tabAnimations(boardPanel), { timeout: 10_000, intervals: [50] }).toBeGreaterThan(0)
    await expect(turnsDone(chat.surface)).toHaveCount(2, { timeout: 30_000 })
    expect(await toolResult(f.page, chat.chatId, 'extension_open', 1)).toEqual({ panelId: boardPanel, item: { id: board, name: 'Vendor renewal' }, record: note, focused: false, alreadyOpen: true })
    expect(await extensionPanels(f.page)).toEqual(panels)
    expect(await activePanel()).toBe(chat.panelId)
    // The open panel is told which record to land on.
    await expect.poll(async () => (await panelData(f.app, f.page, boardPanel))?.record).toBe(note)
  })

  await test.step('a record that isn\'t there is refused, and nothing opens', async () => {
    await send(chat.surface, script([{ name: 'extension_open', args: { target: board, record: 'note_000000' } }]))
    await expect(turnsDone(chat.surface)).toHaveCount(3, { timeout: 30_000 })
    expect(JSON.stringify(await toolResult(f.page, chat.chatId, 'extension_open', 2))).toContain('no-such-record')
    expect(await extensionPanels(f.page)).toEqual(panels)
  })

  await test.step('the user\'s click on the chat\'s link brings the open panel forward: still one panel', async () => {
    await chat.surface.locator(`[data-made-card="extension"][data-item-card="${board}"]`).first().click()
    await expect.poll(activePanel).toBe(boardPanel)
    expect(await extensionPanels(f.page)).toEqual(panels)
  })

  await test.step('a terminal\'s open of the open item adds no panel', async () => {
    expect(await cateJson(f, f.terminal, 'extension', 'open', board)).toMatchObject({ panelId: boardPanel, alreadyOpen: true, focused: false })
    expect(await extensionPanels(f.page)).toEqual(panels)
  })

  await test.step('an item that is not open, opened at a record: its new panel is told the record once its page is there', async () => {
    const made = await cateJson<{ item: { id: string } }>(f, f.terminal, 'data', 'new', 'notes-fixture', 'Landing board')
    await closePanels(f.page, await newPanel(f.page, panels))
    const landing = (await cateJson<{ record: { id: string } }>(f, f.terminal, 'data', 'add', made.item.id, 'note', '--set', 'x=10', '--set', 'y=10', '--body', 'Land on me')).record.id
    expect(await cateJson(f, f.terminal, 'extension', 'open', made.item.id, '--record', landing)).toMatchObject({ record: landing, alreadyOpen: false })
    const landingPanel = await newPanel(f.page, panels)
    await panelLoaded(f.app, f.page, landingPanel)
    await expect.poll(async () => (await panelData(f.app, f.page, landingPanel))?.landedOn, { timeout: 15_000 }).toBe(landing)
    expect((await panelData(f.app, f.page, landingPanel))?.recordEvents).toBe('1')
    expect((await panelData(f.app, f.page, landingPanel))?.record).toBe(landing)
    // The board that was already open heard its record as an event too.
    expect((await panelData(f.app, f.page, boardPanel))?.landedOn).toBe(note)
  })
})

test('T-E-009 Keep in workspace… moves the item to the picked folder; the panel and the chat\'s link still open it', async () => {
  const { chat, boardPanel } = await openBoardFromChat()
  const own = path.join(f.workspace, '.cooperate', 'extensions', 'notes-fixture', board)
  const kept = path.join(f.workspace, 'notes', 'vendor-renewal')
  expect(existsSync(path.join(own, 'item.yaml'))).toBe(true)

  await test.step('cancelling the folder picker changes nothing', async () => {
    await answerFolderPicker(f.app, null)
    expect(await pickFromMenu(boardPanel, 'relocate')).toEqual([en.menu.reload, en.menu.rename, en.sources.menu, en.menu.keep, en.menu.archive, en.menu.delete])
    await expect.poll(async () => (await folderPickerCalls(f.app)).length).toBe(1)
    expect((await folderPickerCalls(f.app))[0]).toMatchObject({ defaultPath: path.join(f.workspace, 'vendor-renewal'), properties: ['openDirectory', 'createDirectory'] })
    expect(existsSync(path.join(own, 'item.yaml'))).toBe(true)
  })

  await test.step('Keep in workspace… with a folder picked moves the item there', async () => {
    await answerFolderPicker(f.app, kept)
    await pickFromMenu(boardPanel, 'relocate')
    await expect.poll(() => existsSync(path.join(kept, 'item.yaml')), { timeout: 15_000 }).toBe(true)
    expect(existsSync(own)).toBe(false)
    expect(readdirSync(path.join(kept, 'records')).filter(name => name.endsWith('.md'))).toEqual([`${note}.md`])
    await expect.poll(async () => cateJson(f, f.terminal, 'data', 'show', board)).toMatchObject({ id: board, savedIn: 'folder', path: 'notes/vendor-renewal', counts: { note: 1 } })
    await expect(f.page.locator('[data-testid="transient-notice"]').filter({ hasText: en.menu.failed.keepLead.replace('{{kind}}', 'board') })).toHaveCount(0)
  })

  await test.step('the open panel still saves to it, now in the folder, and the menu offers Move… instead', async () => {
    expect(await extensionPanels(f.page)).toContain(boardPanel)
    expect(await clickInPanel(f.app, f.page, boardPanel, '[data-add-note]')).toBe(true)
    await expect.poll(async () => (await panelNotes(f.app, f.page, boardPanel)).map(row => row.text)).toEqual(['Northwind proposes a 12% uplift', 'Panel note 2'])
    expect(readdirSync(path.join(kept, 'records')).filter(name => name.endsWith('.md'))).toHaveLength(2)
    expect(await pickFromMenu(boardPanel, null)).toEqual([en.menu.reload, en.menu.rename, en.sources.menu, en.menu.move, en.menu.archive, en.menu.delete])
  })

  await test.step('closed and opened again from the chat\'s link: the same item, from its new place, with focus', async () => {
    await closePanels(f.page, boardPanel)
    await expect.poll(() => extensionPanels(f.page)).not.toContain(boardPanel)
    const before = await extensionPanels(f.page)
    await focusPanel(f, chat.panelId)
    const link = chat.surface.locator(`[data-made-card="extension"][data-item-card="${board}"]`).first()
    await expect(link).toHaveAttribute('data-item-card-state', 'ready')
    await link.click()
    const reopened = await newPanel(f.page, before)
    expect(await panelLoaded(f.app, f.page, reopened)).toMatchObject({ item: board, itemName: 'Vendor renewal' })
    expect(await panelNotes(f.app, f.page, reopened)).toHaveLength(2)
    await expect.poll(activePanel).toBe(reopened)
  })
})

test('T-E-010 Delete… deletes the item after the user confirms; Cancel leaves it', async () => {
  const before = await extensionPanels(f.page)
  const scratch = (await cateJson<{ item: { id: string } }>(f, f.terminal, 'data', 'new', 'notes-fixture', 'Scratch board')).item.id
  const panel = await newPanel(f.page, before)
  await runCate(f.page, f.terminal, 'data', 'add', scratch, 'note', '--set', 'x=1', '--set', 'y=1', '--body', 'Throwaway')
  await runCate(f.page, f.terminal, 'data', 'add', scratch, 'group', '--set', 'name=Loose')
  await panelLoaded(f.app, f.page, panel)
  const folder = path.join(f.workspace, '.cooperate', 'extensions', 'notes-fixture', scratch)
  expect(existsSync(folder)).toBe(true)
  const dialog = f.page.getByRole('dialog').filter({ hasText: fill(en.dialogs.delete.title, { name: 'Scratch board' }) })

  await test.step('Delete… says what goes, that it can\'t come back and that Archive puts it away; Cancel leaves it', async () => {
    await pickFromMenu(panel, 'delete')
    await expect(dialog).toBeVisible()
    const counts = [fill(en.dialogs.delete.count, { count: 1, label: 'note' }), fill(en.dialogs.delete.count, { count: 1, label: 'group' })]
    await expect(dialog.locator('[data-extension-delete-text]')).toContainText(fill(en.dialogs.delete.withMany, { kind: 'board', list: counts[0], last: counts[1] }))
    await expect(dialog.locator('[data-extension-delete-text]')).toContainText(en.dialogs.delete.ownStorage)
    await expect(dialog.locator('[data-extension-delete-text]')).toContainText(en.dialogs.delete.archiveHint)
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    expect(existsSync(path.join(folder, 'item.yaml'))).toBe(true)
    expect(await extensionPanels(f.page)).toContain(panel)
    expect((await cateJson<{ items: Array<{ id: string }> }>(f, f.terminal, 'data', 'list')).items.map(item => item.id)).toContain(scratch)
  })

  await test.step('Delete confirmed: the panel closes and the item is gone; the other board is untouched', async () => {
    await pickFromMenu(panel, 'delete')
    await dialog.getByRole('button', { name: en.dialogs.delete.confirm, exact: true }).click()
    await expect.poll(() => extensionPanels(f.page), { timeout: 15_000 }).not.toContain(panel)
    expect(existsSync(folder)).toBe(false)
    expect((await cateJson<{ items: Array<{ id: string }> }>(f, f.terminal, 'data', 'list', '--archived')).items.map(item => item.id)).not.toContain(scratch)
    const gone = await cateRun(f, f.terminal, 'data', 'show', scratch)
    expect(gone.code).toBe(1)
    expect(gone.output).toContain('cooperate: cate.data.show: no-such-item:')
    expect(await cateJson(f, f.terminal, 'data', 'show', board)).toMatchObject({ id: board, counts: { note: 1 } })
  })
})

test('T-E-012 extension_reload reloads two open panels in place and returns their ids and the version; with none open, an empty list', async () => {
  test.setTimeout(240_000)
  const { chat, boardPanel } = await openBoardFromChat()
  const label = (id: string) => inPanel<string>(f.app, f.page, id, 'document.querySelector("[data-add-note]").textContent')
  const before = await extensionPanels(f.page)
  const second = (await cateJson<{ item: { id: string } }>(f, f.terminal, 'data', 'new', 'notes-fixture', 'Q1 planning')).item.id
  const secondPanel = await newPanel(f.page, before)
  const panels = [boardPanel, secondPanel]
  const first: Record<string, Record<string, string>> = {}
  const nodes: Array<Node | null> = []

  await test.step('each open panel keeps something in its own panel storage', async () => {
    for (const id of panels) {
      await panelLoaded(f.app, f.page, id)
      expect(await clickInPanel(f.app, f.page, id, '[data-remember]')).toBe(true)
      await expect.poll(async () => (await panelData(f.app, f.page, id))?.mark).not.toBe('')
      first[id] = (await panelData(f.app, f.page, id))!
      expect(first[id].mark).toBe(first[id].loadId)
    }
    nodes.push(...await Promise.all(panels.map(id => nodeOf(f.page, id))))
  })

  await test.step('a new version is installed: a panel opened now runs it, the open ones keep the code they loaded', async () => {
    const folder = appFolder(f.home, 'notes-fixture')
    const source = path.join(folder, 'main.jsx')
    writeFileSync(source, readFileSync(source, 'utf8').replace('>+ Note</Button>', '>+ Add note</Button>'))
    expect((await installFromTerminal(f, folder)).newVersion).toBe(2)
    // The positive control: a fresh panel draws version 2, so the new code is what a panel gets now.
    const open = await extensionPanels(f.page)
    await cateJson(f, f.terminal, 'data', 'new', 'notes-fixture', 'Fresh board')
    const fresh = await newPanel(f.page, open)
    await expect.poll(() => label(fresh).catch(() => null), { timeout: 30_000 }).toBe('+ Add note')
    for (const id of panels) {
      expect((await panelData(f.app, f.page, id))?.loadId).toBe(first[id].loadId)
      expect(await label(id)).toBe('+ Note')
    }
    // Closed before extension_reload, and gone from main's list of panels too, so the reload names only the two.
    await closePanels(f.page, fresh)
    await expect.poll(() => runCate(f.page, f.terminal, 'panel', 'list', '--json'), { timeout: 15_000 }).not.toContain(fresh)
  })

  const done = await turnsDone(chat.surface).count()

  await test.step('extension_reload reloads both open panels in place', async () => {
    await focusPanel(f, chat.panelId)
    await send(chat.surface, script([{ name: 'extension_reload', args: { extension: 'notes-fixture' } }]))
    await expect(turnsDone(chat.surface)).toHaveCount(done + 1, { timeout: 30_000 })
    const result = await toolResult(f.page, chat.chatId, 'extension_reload')
    expect(result).toMatchObject({ extension: 'notes-fixture', version: 2 })
    expect([...result!.reloaded].sort()).toEqual([...panels].sort())
    for (const [index, id] of panels.entries()) {
      // A new page with the new code…
      await expect.poll(async () => { const data = await panelData(f.app, f.page, id); return !!data && data.loaded === 'true' && data.loadId !== first[id].loadId }, { timeout: 30_000 }).toBe(true)
      expect(await label(id)).toBe('+ Add note')
      // …in the same panel: same place and size, same item, and what it kept in its panel storage.
      const now = (await panelData(f.app, f.page, id))!
      expect(now.item).toBe(first[id].item)
      expect(now.mark).toBe(first[id].mark)
      const node = await nodeOf(f.page, id)
      expect(node!.origin).toEqual(nodes[index]!.origin)
      expect(node!.size).toEqual(nodes[index]!.size)
      await expect(frame(f.page, id)).toHaveAttribute('data-extension-mode', 'content')
    }
    expect((await panelData(f.app, f.page, secondPanel))!.item).toBe(second)
    expect(await extensionPanels(f.page)).toEqual(expect.arrayContaining(panels))
    expect(await activePanel()).toBe(chat.panelId)
  })

  await test.step('with no panel of it open there is nothing to reload', async () => {
    await closePanels(f.page, ...panels)
    await expect.poll(() => extensionPanels(f.page)).toEqual([])
    // The main process hears of the closed panels a moment after the window drops them.
    await expect.poll(async () => (await cateJson<{ reloaded: string[] }>(f, f.terminal, 'extension', 'reload', 'notes-fixture')).reloaded, { timeout: 15_000 }).toEqual([])
    await send(chat.surface, script([{ name: 'extension_reload', args: { extension: 'Notes Fixture' } }]))
    await expect(turnsDone(chat.surface)).toHaveCount(done + 2, { timeout: 30_000 })
    expect(await toolResult(f.page, chat.chatId, 'extension_reload', 1)).toMatchObject({ extension: 'notes-fixture', version: 2, reloaded: [] })
    expect(await extensionPanels(f.page)).toEqual([])
  })
})

test('T-E-013 switching the theme re-colours an open panel within 500 ms, without a reload', async () => {
  const before = await extensionPanels(f.page)
  expect(await cateJson(f, f.terminal, 'extension', 'open', board)).toMatchObject({ alreadyOpen: false })
  const boardPanel = await newPanel(f.page, before)
  const loaded = await panelLoaded(f.app, f.page, boardPanel)
  const look = () => inPanel<{ background: string; color: string; dark: boolean; variable: string }>(f.app, f.page, boardPanel,
    '(() => { const root = document.querySelector("[data-panel]"); const style = getComputedStyle(root); return { background: style.backgroundColor, color: style.color, dark: document.documentElement.classList.contains("dark"), variable: document.documentElement.style.getPropertyValue("--background") } })()')
  const themes = await f.page.evaluate(() => window.__cateE2E!.themeIds())
  const was = await look()
  // The panel is drawn in the app's theme from its first paint.
  expect(was.variable).not.toBe('')
  const next = themes.find(theme => (theme.type === 'dark') !== was.dark)!
  await inPanel(f.app, f.page, boardPanel,
    'window.__recolouredAt = null; new MutationObserver(() => { if (window.__recolouredAt === null) window.__recolouredAt = Date.now() }).observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class"] }); true')
  const switchedAt = await f.page.evaluate(id => { const at = Date.now(); window.__cateE2E!.setTheme(id); return at }, next.id)
  await expect.poll(() => inPanel<number | null>(f.app, f.page, boardPanel, 'window.__recolouredAt'), { timeout: 5_000, intervals: [50] }).not.toBeNull()
  const recolouredAt = (await inPanel<number>(f.app, f.page, boardPanel, 'window.__recolouredAt'))
  expect(recolouredAt - switchedAt).toBeLessThan(500)
  const now = await look()
  expect(now.dark).toBe(next.type === 'dark')
  expect(now.background).not.toBe(was.background)
  expect(now.color).not.toBe(was.color)
  // The same page: nothing reloaded, and the extension was told.
  const data = (await panelData(f.app, f.page, boardPanel))!
  expect(data.loadId).toBe(loaded.loadId)
  expect(Number(data.themeChanges)).toBeGreaterThanOrEqual(1)
})

test('T-I-003 a panel importing Button, Card, Table, a Recharts chart, Markdown and Mermaid by their kit names renders with no network; an unknown import is logged; a fetch to another host is refused by the panel\'s CSP and logged', async () => {
  // The notes fixture's icon, from a board of it this test opens, to tell the kit's own icon from.
  const notesOpen = await extensionPanels(f.page)
  await cateJson(f, f.terminal, 'extension', 'open', board)
  const boardPanel = await newPanel(f.page, notesOpen)
  const notesIcon = await tabIcon(boardPanel)
  await closePanels(f.page, boardPanel)

  await installFixture(f, 'kit-fixture')
  const before = await extensionPanels(f.page)
  await cateJson(f, f.terminal, 'extension', 'open', 'kit-fixture')
  const panel = await newPanel(f.page, before)
  const drawn = () => inPanel<Record<string, unknown>>(f.app, f.page, panel, `(() => ({
    card: document.querySelector('[data-slot="card-title"]')?.textContent ?? null,
    buttons: Array.from(document.querySelectorAll('button')).map(button => button.textContent),
    cells: Array.from(document.querySelectorAll('table td')).map(cell => cell.textContent),
    chart: document.querySelectorAll('[data-chart] svg path.recharts-curve').length,
    heading: document.querySelector('[data-markdown] h1')?.textContent ?? null,
    mermaid: document.querySelectorAll('[data-mermaid] svg').length,
    buttonBackground: getComputedStyle(document.querySelector('[data-load-unknown]')).backgroundColor,
    outside: performance.getEntriesByType('resource').map(entry => entry.name).filter(name => !name.startsWith(location.origin + '/')),
  }))()`).catch((): Record<string, unknown> => ({}))
  const logs = async () => (await cateJson<{ entries: Array<{ level: string; message: string }> }>(f, f.terminal, 'extension', 'logs', 'kit-fixture')).entries

  await test.step('the kit page draws from its own address, with its own icon on the tab', async () => {
    await expect.poll(async () => (await drawn()).mermaid, { timeout: 30_000 }).toBe(1)
    const page = await drawn()
    expect(page).toMatchObject({ card: 'Kit panel', cells: ['Jan', '12', 'Feb', '19', 'Mar', '7'], chart: 1, heading: 'Notes' })
    expect(page.buttons).toEqual(['Load a library outside the kit', 'Fetch another host'])
    // The kit's own styles are on the page: the primary button is filled.
    expect(page.buttonBackground).not.toBe('rgba(0, 0, 0, 0)')
    // Everything came from the extension's own address: nothing was fetched from anywhere else.
    expect(page.outside).toEqual([])
    await expect(frame(f.page, panel)).toHaveAttribute('data-extension-mode', 'content')
    // Its tab carries its own icon, not the notes fixture's.
    expect(await tabIcon(panel)).toContain('<path')
    expect(await tabIcon(panel)).not.toBe(notesIcon)
    expect((await logs()).filter(entry => entry.level === 'error' || entry.level === 'load')).toEqual([])
  })

  await test.step('a library outside the kit fails by name, in the panel and its log', async () => {
    expect(await clickInPanel(f.app, f.page, panel, '[data-load-unknown]')).toBe(true)
    await expect.poll(async () => (await panelData(f.app, f.page, panel))?.unknown, { timeout: 15_000 }).toContain('module not available: d3')
    await expect.poll(async () => (await logs()).filter(entry => entry.level === 'error').map(entry => entry.message).join('\n'), { timeout: 15_000 }).toContain('module not available: d3')
  })

  await test.step('a fetch to another host is refused by the panel\'s CSP, and the log says so', async () => {
    expect(await clickInPanel(f.app, f.page, panel, '[data-reach-out]')).toBe(true)
    await expect.poll(async () => (await panelData(f.app, f.page, panel))?.reached, { timeout: 15_000 }).toMatch(/^failed: /)
    // What stopped it is the panel's Content Security Policy (INV-13), and the agent can read that in the panel's log.
    const refusals = async () => (await logs()).filter(entry => entry.level === 'error' && entry.message.includes('example.com')).map(entry => entry.message)
    await expect.poll(async () => (await refusals()).join('\n'), { timeout: 15_000 }).toMatch(/Content Security Policy/)
    expect((await refusals()).join('\n')).toMatch(/connect-src/)
    // Nothing left the panel's own address, before or after, and the page is still the one that drew.
    expect((await drawn()).outside).toEqual([])
    expect((await drawn()).card).toBe('Kit panel')
  })
})

test('T-E-011 a panel that throws on load shows the broken state; Ask the agent to fix posts the message as the user in the chat that built it', async () => {
  await f.page.evaluate(() => window.electronAPI.settingsSet('agentDetailsDefault', 'shown'))
  test.setTimeout(240_000)
  // Another chat, which must not get the message.
  const { chat } = await openBoardFromChat()
  const folder = writeFixtureExtension(f.home, 'broken-fixture')
  const builder = await startPiPanel(f, { x: 60, y: 1300 }, script([{ name: 'extension_add', args: { folder } }]))
  const reason = 'Uncaught Error: The broken fixture cannot start'
  const broken = (panel: string) => frame(f.page, panel).locator('[data-extension-state="broken"]')
  let panel = ''

  await test.step('the user installs the broken extension and its item opens to the broken state', async () => {
    const card = installCard(builder.surface, 'broken-fixture')
    await expect(card).toHaveAttribute('data-install-card-state', 'install', { timeout: 30_000 })
    await card.getByRole('button', { name: en.card.install, exact: true }).click()
    await expect(card).toHaveAttribute('data-install-card-state', 'ready', { timeout: 30_000 })
    const before = await extensionPanels(f.page)
    await send(builder.surface, script([{ name: 'data_new', args: { extension: 'broken-fixture', name: 'Thing' } }]))
    panel = await newPanel(f.page, before)
    // It never says it is ready: after the bound, the frame shows that it didn't load.
    await expect(broken(panel)).toBeVisible({ timeout: 40_000 })
    await expect(broken(panel)).toContainText(en.states.broken.title)
    // The page stays behind that, out of reach: one that was only late still comes up.
    await expect(frame(f.page, panel).locator('webview')).toHaveAttribute('inert', '')
    await expect(frame(f.page, panel)).toHaveAttribute('aria-label', 'Thing')
  })

  await test.step('Show error shows what the panel threw, which is in the extension\'s log too', async () => {
    await focusPanel(f, panel)
    await broken(panel).getByRole('button', { name: en.states.broken.showError, exact: true }).click()
    await expect(broken(panel).locator('[data-extension-error]')).toHaveText(reason)
    const logs = (await cateJson<{ entries: Array<{ level: string; message: string }> }>(f, f.terminal, 'extension', 'logs', 'broken-fixture')).entries
    expect(logs.map(entry => entry.message).join('\n')).toContain('The broken fixture cannot start')
  })

  await test.step('Ask the agent to fix posts the message as the user in the builder\'s chat only, once', async () => {
    const users = builder.surface.locator('[data-message-role="user"]')
    const sent = await users.count()
    const fix = broken(panel).getByRole('button', { name: en.states.broken.fix, exact: true })
    await fix.click()
    await expect(fix).toBeDisabled()
    // The user's own message, in the chat that built the extension, naming it and the error.
    const message = fill(en.states.broken.fixMessage, { name: 'Broken Fixture', error: reason.replace(/\.$/, '') })
    await expect(users).toHaveCount(sent + 1, { timeout: 15_000 })
    await expect(users.last().locator('[data-testid="user-message-text"]')).toHaveText(message)
    // The agent received exactly that.
    await expect(builder.surface.locator('[data-message-role="assistant"]').filter({ hasText: `HEARD: ${message}` })).toHaveCount(1, { timeout: 30_000 })
    // No other chat got it, and asking twice for the same version sends nothing more.
    await expect(chat.surface.locator('[data-message-role="user"]').filter({ hasText: 'didn\'t load' })).toHaveCount(0)
    await expect(fix).toBeDisabled()
    await expect(users).toHaveCount(sent + 1)
  })
})

test.describe('with no canvas', () => {
  test('T-E-037 with no canvas, extension_open opens the item in a split beside the chat; the chat keeps the focus; the tab shows the extension\'s icon; a second item joins that split', async () => {
    const { chat, boardPanel } = await openBoardFromChat()
    // The notes fixture's icon as the canvas tab shows it (T-E-007).
    const notesIcon = await tabIcon(boardPanel)
    let chatStack: string | null = null
    let panel = ''
    let stack: string | null = null

    await test.step('the chat becomes a tab and the canvas closes: the window is tabs-only', async () => {
      await f.app.evaluate(({ ipcMain }) => { ipcMain.removeHandler('dialog:confirmCloseCanvas'); ipcMain.handle('dialog:confirmCloseCanvas', () => 'close') })
      await closePanels(f.page, boardPanel)
      await f.page.evaluate(id => window.__cateE2E!.movePanelToZone(id, 'center'), chat.panelId)
      for (const canvas of await f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))) await f.page.evaluate(id => window.__cateE2E!.closePanel(id), canvas)
      await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))).toEqual([])
      await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.panelLocation(id)?.kind, chat.panelId)).toBe('dock')
      await expect.poll(() => extensionPanels(f.page)).toEqual([])
      await f.page.evaluate(id => window.__cateE2E!.focusPanel(id), chat.panelId)
      chatStack = await f.page.evaluate(id => window.__cateE2E!.dockStackOf(id), chat.panelId)
      expect(chatStack).not.toBeNull()
    })

    const done = await turnsDone(chat.surface).count()

    await test.step('extension_open opens the item in a split of its own to the right of the chat, which keeps the focus', async () => {
      await send(chat.surface, script([{ name: 'extension_open', args: { target: board } }]))
      panel = await newPanel(f.page, [])
      await expect(turnsDone(chat.surface)).toHaveCount(done + 1, { timeout: 30_000 })
      expect((await f.page.evaluate(id => window.__cateE2E!.panelLocation(id), panel))?.kind).toBe('dock')
      stack = await f.page.evaluate(id => window.__cateE2E!.dockStackOf(id), panel)
      expect(stack).not.toBe(chatStack)
      expect(await f.page.evaluate(id => window.__cateE2E!.dockStackOf(id), chat.panelId)).toBe(chatStack)
      const [chatBox, panelBox] = await Promise.all([f.page.locator(`[data-panel-host="${chat.panelId}"]`).boundingBox(), frame(f.page, panel).boundingBox()])
      expect(panelBox!.x).toBeGreaterThanOrEqual(chatBox!.x + chatBox!.width - 2)
      expect(await activePanel()).toBe(chat.panelId)
      expect(await panelLoaded(f.app, f.page, panel)).toMatchObject({ item: board, itemName: 'Vendor renewal' })
      await expect(f.page.locator(`[data-dock-panel-id="${panel}"]`)).toContainText('Vendor renewal')
      // The tab carries the notes fixture's own icon, as on a canvas.
      expect(await tabIcon(panel)).toBe(notesIcon)
    })

    await test.step('a second item opens as a tab in that split; opening the first again adds nothing', async () => {
      await send(chat.surface, script([{ name: 'data_new', args: { extension: 'notes-fixture', name: 'Tabs board' } }, { name: 'extension_open', args: { target: board } }]))
      await expect(turnsDone(chat.surface)).toHaveCount(done + 2, { timeout: 30_000 })
      const panels = await extensionPanels(f.page)
      expect(panels).toHaveLength(2)
      const other = panels.find(id => id !== panel)!
      expect(await f.page.evaluate(id => window.__cateE2E!.dockStackOf(id), other)).toBe(stack)
      expect(await activePanel()).toBe(chat.panelId)
    })
  })
})
