// Extensions — checking an extension before the user sees it — Phase 18, stage 3-app-building (REQ-009, REQ-023, REQ-026)
// Test Plan: extensions §4.3.10, §4.4.3
// `extension screenshot` of the reference extension, of a sample item and of a real item,
// and who can see an extension that is still being checked. The screenshots are rendered
// off-screen by the running app, so these need Electron.
// One app per test (extension fixture, closed in afterEach so a failure keeps its evidence).
import { test, expect } from '@playwright/test'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  EXTENSION_AGENT, cateJson, cateRun, closePanels, extensionList, extensionPanels, extensionsText as en, inPanel, installCard, installFixture, installFromTerminal, launchExtensionFixture,
  newPanel, panelData, panelLoaded, panelNotes, script, send, toolResult, turnsDone, writeFixtureExtension, writeReferenceExtension, type ExtensionFixture,
} from './fixtures/extensions'
import { installFauxResponder, setChatDetails, startPiPanel } from './fixtures/faux-pi'
import { runCate } from './fixtures/workspace-cli-terminal'

let f: ExtensionFixture

test.beforeEach(async () => { f = await launchExtensionFixture(); await installFauxResponder(f, EXTENSION_AGENT) })

test.afterEach(async () => { await f?.close() })

interface Shot { path: string; width: number; height: number; errors: Array<{ message: string }>; loadFailures: string[]; outline: string; timedOut: boolean }
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const isPng = (file: string) => existsSync(file) && readFileSync(file).subarray(0, 8).equals(PNG)
/** Width and height from the PNG's header. */
const pngSize = (file: string) => { const data = readFileSync(file); return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) } }
const settingsEntry = (id: string) => f.page.locator(`[data-settings-dialog] [data-extension-entry="${id}"]`)
const openExtensionsSettings = () => f.page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'extensions' }))
const closeSettings = () => f.page.evaluate(() => window.__cateE2E!.closeSettings())
const itemsOf = async () => (await cateJson<{ items: Array<{ id: string }> }>(f, f.terminal, 'data', 'list', '--archived')).items.map(item => item.id).sort()

test('T-E-015 extension screenshot of the reference extension returns a PNG, no errors and a non-empty outline', async () => {
  test.setTimeout(240_000)
  const folder = writeReferenceExtension(f.home)
  expect((await installFromTerminal(f, folder)).extension).toMatchObject({ id: 'reading-shelf', name: 'Reading Shelf' })
  const panels = await extensionPanels(f.page)
  // Its overview is a single kind: that one item is all this workspace holds of it.
  const items = await cateJson<{ items: Array<{ id: string; kind: string }> }>(f, f.terminal, 'data', 'list', '--archived')
  expect(items.items.map(item => item.kind)).toEqual(['overview'])
  const shot = await cateJson<Shot>(f, f.terminal, 'extension', 'screenshot', 'reading-shelf')
  expect(shot).toMatchObject({ width: 600, errors: [], loadFailures: [], timedOut: false })
  expect(isPng(shot.path)).toBe(true)
  expect(pngSize(shot.path).width).toBe(600)
  expect(pngSize(shot.path).height).toBe(shot.height)
  expect(shot.height).toBeGreaterThan(100)
  // The outline is what the panel drew from its own sample data.
  expect(shot.outline.trim()).not.toBe('')
  expect(shot.outline).toContain('Monetizing Innovation')
  // Another width and theme, written where asked; the human output names the file and its size.
  const out = path.join(f.workspace, 'shots', 'reading-shelf-narrow.png')
  const human = await runCate(f.page, f.terminal, 'extension', 'screenshot', 'reading-shelf', '--width', '360', '--theme', 'light', '--out', out)
  expect(human).toContain(`${out} (360×`)
  expect(human).toMatch(/^outline:$/m)
  expect(human).not.toMatch(/^error:/m)
  expect(isPng(out)).toBe(true)
  expect(pngSize(out).width).toBe(360)
  // Nothing opened for the user, and no item was made.
  expect(await extensionPanels(f.page)).toEqual(panels)
  expect(await itemsOf()).toEqual(items.items.map(item => item.id))
  const refused = await cateRun(f, f.terminal, 'extension', 'screenshot', 'reading-shelf', '--width', '50')
  expect(refused.code).toBe(1)
  expect(refused.output).toContain('cooperate: cate.extension.screenshot: bad-args:')
})

test('T-I-005 without --item the screenshot shows a sample item from the extension\'s own sample data; nothing is registered, nothing opens, and open panels are unaffected', async () => {
  test.setTimeout(180_000)
  await installFixture(f, 'notes-fixture')
  const before = await extensionPanels(f.page)
  const board = (await cateJson<{ item: { id: string } }>(f, f.terminal, 'data', 'new', 'notes-fixture', 'Vendor renewal')).item.id
  const panel = await newPanel(f.page, before)
  await runCate(f.page, f.terminal, 'data', 'add', board, 'note', '--set', 'x=10', '--set', 'y=10', '--body', 'A real note')
  await expect.poll(async () => (await panelNotes(f.app, f.page, panel)).map(note => note.text), { timeout: 15_000 }).toEqual(['A real note'])
  const loaded = await panelLoaded(f.app, f.page, panel)
  const items = await itemsOf()
  const stored = readdirSync(path.join(f.workspace, '.cooperate', 'extensions', 'notes-fixture')).sort()
  const changeCount = () => inPanel<string>(f.app, f.page, panel, 'document.querySelector("[data-last-change]").dataset.changeCount')
  const changes = await changeCount()
  const panels = await extensionPanels(f.page)

  const shot = await cateJson<Shot>(f, f.terminal, 'extension', 'screenshot', 'notes-fixture', '--width', '420')
  expect(shot).toMatchObject({ width: 420, errors: [], loadFailures: [], timedOut: false })
  expect(isPng(shot.path)).toBe(true)
  // The sample's note, not the real board's.
  expect(shot.outline).toContain('A sample note')
  expect(shot.outline).not.toContain('A real note')
  // Nothing was made or opened…
  expect(await itemsOf()).toEqual(items)
  expect(readdirSync(path.join(f.workspace, '.cooperate', 'extensions', 'notes-fixture')).sort()).toEqual(stored)
  expect(await extensionPanels(f.page)).toEqual(panels)
  // …and the open panel is the page it was, told of no change.
  const after = (await panelData(f.app, f.page, panel))!
  expect(after.loadId).toBe(loaded.loadId)
  expect(after.item).toBe(board)
  expect(await panelNotes(f.app, f.page, panel)).toHaveLength(1)
  expect(await changeCount()).toBe(changes)
  await closePanels(f.page, panel)
})

test('T-I-006 with --item the screenshot shows that item; what the panel writes while it is rendered is not saved, and what it asks to open is not opened', async () => {
  test.setTimeout(180_000)
  await installFixture(f, 'notes-fixture')
  const before = await extensionPanels(f.page)
  const board = (await cateJson<{ item: { id: string } }>(f, f.terminal, 'data', 'new', 'notes-fixture', 'Writes while loading')).item.id
  await closePanels(f.page, await newPanel(f.page, before))
  // The fixture's panel saves one more note while loading a board that holds this one.
  const marker = (await cateJson<{ record: { id: string } }>(f, f.terminal, 'data', 'add', board, 'note', '--set', 'x=10', '--set', 'y=10', '--body', 'Add a note while loading')).record.id
  const records = path.join(f.workspace, '.cooperate', 'extensions', 'notes-fixture', board, 'records')
  const history = async () => (await cateJson<{ entries: unknown[] }>(f, f.terminal, 'data', 'history', board)).entries
  const entries = await history()
  const panels = await extensionPanels(f.page)

  const shot = await cateJson<Shot>(f, f.terminal, 'extension', 'screenshot', 'notes-fixture', '--item', board)
  expect(shot).toMatchObject({ width: 600, timedOut: false, loadFailures: [] })
  expect(isPng(shot.path)).toBe(true)
  // It drew the real item, and its panel did try to write.
  expect(shot.outline).toContain('Add a note while loading')
  expect(shot.outline).toMatch(/Write while loading: (saved|refused \([a-z-]+\))/)
  // It also asked for its board to be opened, and was answered without a panel.
  expect(shot.outline).toContain('Open while loading: no panel')
  // Nothing of that reached the item: its records, its files and its history are as they were.
  expect((await cateJson<{ records: Array<{ id: string }> }>(f, f.terminal, 'data', 'records', board)).records.map(record => record.id)).toEqual([marker])
  expect(readdirSync(records)).toEqual([`${marker}.md`])
  expect(await history()).toEqual(entries)
  expect(await extensionPanels(f.page)).toEqual(panels)
  // An item that doesn't exist is refused.
  const none = await cateRun(f, f.terminal, 'extension', 'screenshot', 'notes-fixture', '--item', 'itm_000000')
  expect(none.code).toBe(1)
  expect(none.output).toContain('cooperate: cate.extension.screenshot: no-such-item:')
})

test('T-I-007 the chat that is building an extension can screenshot it while it is being checked; another chat cannot see it, and Settings → Extensions lists it only once it is ready', async () => {
  test.setTimeout(240_000)
  // A ready extension, so an empty Settings list can't pass for "not listed".
  await installFixture(f, 'notes-fixture')
  const folder = writeFixtureExtension(f.home, 'tracker-fixture')
  const waitFor = (file: string) => `i=0; while [ ! -f ${file} ] && [ $i -lt 600 ]; do sleep 0.2; i=$((i+1)); done`
  // The builder's turn stays open after the user approves: add, wait, screenshot, wait.
  const builder = await startPiPanel(f, { x: 60, y: 520 }, script([
    { name: 'extension_add', args: { folder } },
    { name: 'bash', args: { command: waitFor('approved') } },
    { name: 'extension_list', args: {} },
    { name: 'extension_screenshot', args: { extension: 'tracker-fixture', width: 480 } },
    { name: 'bash', args: { command: waitFor('checked') } },
  ]))
  const card = installCard(builder.surface, 'tracker-fixture')

  await test.step('the user installs it, and it is being checked: the card offers nothing to press', async () => {
    await expect(card).toHaveAttribute('data-install-card-state', 'install', { timeout: 30_000 })
    await card.getByRole('button', { name: en.card.install, exact: true }).click()
    await expect(card).toHaveCount(0, { timeout: 15_000 })
    await setChatDetails(f.page, 'Shown', builder.surface)
    await expect(card).toHaveAttribute('data-install-card-state', 'checking', { timeout: 15_000 })
    await expect(card.getByRole('button')).toHaveCount(0)
  })

  await test.step('the builder sees it and gets its screenshot', async () => {
    writeFileSync(path.join(f.workspace, 'approved'), '')
    await expect.poll(async () => (await toolResult(f.page, builder.chatId, 'extension_screenshot')) !== undefined, { timeout: 60_000 }).toBe(true)
    const listed = await toolResult(f.page, builder.chatId, 'extension_list')
    expect(listed!.extensions.map((row: { id: string }) => row.id)).toContain('tracker-fixture')
    const shot = await toolResult(f.page, builder.chatId, 'extension_screenshot') as unknown as Shot
    expect(shot).toMatchObject({ width: 480, errors: [], loadFailures: [], timedOut: false })
    expect(isPng(shot.path)).toBe(true)
    await expect(card).toHaveAttribute('data-install-card-state', 'checking')
  })

  const other = await test.step('another chat, and an agent in a terminal, can\'t: for them it isn\'t there yet', async () => {
    const chat = await startPiPanel(f, { x: 60, y: 1400 }, script([
      { name: 'extension_list', args: {} },
      { name: 'extension_screenshot', args: { extension: 'tracker-fixture' } },
      { name: 'data_new', args: { extension: 'tracker-fixture', name: 'Too early', kind: 'pipeline' } },
    ]))
    await expect(turnsDone(chat.surface)).toHaveCount(1, { timeout: 60_000 })
    expect((await toolResult(f.page, chat.chatId, 'extension_list'))!.extensions.map((row: { id: string }) => row.id)).not.toContain('tracker-fixture')
    expect(JSON.stringify(await toolResult(f.page, chat.chatId, 'extension_screenshot'))).toContain('no-such-extension')
    expect(JSON.stringify(await toolResult(f.page, chat.chatId, 'data_new'))).toContain('no-such-extension')
    expect((await extensionList(f)).map(row => row.id)).not.toContain('tracker-fixture')
    const fromTerminal = await cateRun(f, f.terminal, 'extension', 'screenshot', 'tracker-fixture')
    expect(fromTerminal.code).toBe(1)
    expect(fromTerminal.output).toContain('cooperate: cate.extension.screenshot: no-such-extension:')
    return chat
  })

  await test.step('Settings → Extensions lists the ready extension, not the one being checked', async () => {
    await openExtensionsSettings()
    await expect(settingsEntry('notes-fixture')).toBeVisible()
    await expect(settingsEntry('tracker-fixture')).toHaveCount(0)
    await closeSettings()
    await expect(card).toHaveAttribute('data-install-card-state', 'checking')
  })

  await test.step('the builder\'s turn ends: the extension is ready, everyone sees it, and Settings lists it', async () => {
    writeFileSync(path.join(f.workspace, 'checked'), '')
    await expect(card).toHaveAttribute('data-install-card-state', 'ready', { timeout: 60_000 })
    expect((await extensionList(f)).map(row => row.id)).toContain('tracker-fixture')
    await send(other.surface, script([{ name: 'extension_screenshot', args: { extension: 'tracker-fixture' } }]))
    await expect.poll(async () => (await toolResult(f.page, other.chatId, 'extension_screenshot', 1))?.timedOut, { timeout: 60_000 }).toBe(false)
    await openExtensionsSettings()
    await expect(settingsEntry('tracker-fixture')).toBeVisible()
    await closeSettings()
  })
})
