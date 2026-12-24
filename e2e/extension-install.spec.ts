// Extensions — proposing, installing and the install card — Phase 18, stage 3a (REQ-002, REQ-007, REQ-011)
// Test Plans: extensions §4.1.2, §4.2.3, §4.2.7, always-on-server-fixes §4.7.1 (REQ-018)
// The agent is real Pi on the scripted provider making real artifact_*, ask_user,
// extension_* and data_* calls. Every approval is the user's click on the card.
// One app per test (extension fixture, closed in afterEach so a failure keeps its evidence).
import { test, expect } from '@playwright/test'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Locator } from 'playwright'
import {
  EXTENSION_AGENT, appFolder, installFromTerminal, chatMessages, closePanels, extensionList, extensionPanels, extensionsText as en, frame, inPanel, installCard, installFixture, launchExtensionFixture, newPanel, panelData, panelLoaded,
  script, send, toolResult, turnsDone, writeFixtureExtension, cateJson, type ExtensionFixture,
} from './fixtures/extensions'
import settings from '../src/shared/i18n/locales/en/settings.json'
import { installFauxResponder, startPiPanel, focusPanel } from './fixtures/faux-pi'
import { frameText, nodeOf, viewerPanels } from './fixtures/artifact'

let f: ExtensionFixture

test.beforeEach(async () => {
  f = await launchExtensionFixture()
  await f.page.evaluate(() => window.electronAPI.settingsSet('agentDetailsDefault', 'shown'))
  await installFauxResponder(f, EXTENSION_AGENT)
})

test.afterEach(async () => { await f?.close() })

const fill = (text: string, values: Record<string, string | number>) => text.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(values[key]))
const sketch = (title: string) => `export default function Sketch() { return <h1>${title}</h1> }\n`
const QUESTION = { questions: [{ question: 'Ready to build it?', options: [{ label: 'Build it', description: 'Recommended' }, { label: 'Change something', description: 'Say what should be different' }] }] }
const PROPOSAL = 'A deal tracker: pipelines with stages, and the people involved. It keeps deals, stages, people and companies in this workspace.'

type Chat = Awaited<ReturnType<typeof startPiPanel>>

/** The question the agent is waiting on, in the slide-out beside its chat. */
const questionForm = () => f.page.getByRole('dialog').filter({ hasText: 'Ready to build it?' })
const beside = (chat: NonNullable<Awaited<ReturnType<typeof nodeOf>>>, node: NonNullable<Awaited<ReturnType<typeof nodeOf>>>) =>
  node.origin.x >= chat.origin.x + chat.size.width || node.origin.y >= chat.origin.y + chat.size.height
const buttons = (card: Locator) => card.getByRole('button')
const activePanel = () => f.page.evaluate(() => window.__cateE2E!.activePanelId())

/** Arrange: a chat's extension_add of the notes fixture, and the user's click on Install. Returns the chat, its card Ready. */
async function installNotesFromChat(): Promise<Chat> {
  return test.step('a chat installs Notes Fixture and the user clicks Install', async () => {
    const folder = writeFixtureExtension(f.home, 'notes-fixture')
    const chat = await startPiPanel(f, { x: 60, y: 520 }, script([{ name: 'extension_add', args: { folder } }]))
    const card = installCard(chat.surface, 'notes-fixture')
    await expect(card).toHaveAttribute('data-install-card-state', 'install', { timeout: 30_000 })
    await expect(turnsDone(chat.surface)).toHaveCount(1, { timeout: 30_000 })
    await card.getByRole('button', { name: en.card.install, exact: true }).click()
    await expect(card).toHaveAttribute('data-install-card-state', 'ready', { timeout: 30_000 })
    return chat
  }, { box: true })
}

/** Arrange: the chat's agent makes a board with data_new; returns the item and the panel it opened. */
async function boardFromChat(chat: Chat, done: number): Promise<{ item: string; panel: string }> {
  return test.step('the agent makes a board', async () => {
    const before = await extensionPanels(f.page)
    await send(chat.surface, script([{ name: 'data_new', args: { extension: 'notes-fixture', name: 'Vendor renewal' } }]))
    const panel = await newPanel(f.page, before)
    await panelLoaded(f.app, f.page, panel)
    await expect(turnsDone(chat.surface)).toHaveCount(done, { timeout: 30_000 })
    return { item: (await toolResult(f.page, chat.chatId, 'data_new'))!.item.id as string, panel }
  }, { box: true })
}

test('T-E-001 the agent proposes with a message, the sketch\'s artifact link card and the question, and no other card appears; Change something updates the same sketch, which is still among the artifacts after the install',
  { annotation: { type: 'covers', description: 'T-E-002' } },
  async () => {
    let sketchChat: Chat
    let sketchId = ''
    let viewers: string[] = []
    const listed = async () => (await cateJson<{ artifacts: Array<{ id: string; label: string }> }>(f, f.terminal, 'artifact', 'list')).artifacts

    await test.step('the agent proposes', async () => {
      const before = await viewerPanels(f.page)
      sketchChat = await startPiPanel(f, { x: 60, y: 520 }, `I want to track deals. ${script([
        { name: 'artifact_create', args: { label: 'Tracker sketch', folder: 'tracker-sketch' } },
        { name: 'write', args: { path: '.cooperate/artifacts/tracker-sketch/artifact.jsx', content: sketch('Tracker sketch, first pass') } },
        { name: 'artifact_open', args: { artifact: 'tracker-sketch' }, say: PROPOSAL },
        { name: 'ask_user', args: QUESTION },
        { name: 'write', args: { path: '.cooperate/artifacts/tracker-sketch/artifact.jsx', content: sketch('Tracker sketch, with a won column') } },
        { name: 'artifact_show', args: { artifact: 'tracker-sketch' } },
        { name: 'ask_user', args: QUESTION },
      ])}`)
      const chat = sketchChat.surface
      // The message, then the link card, then the question: all in the agent's turn.
      await expect(chat.locator('[data-message-role="assistant"]').filter({ hasText: PROPOSAL })).toHaveCount(1, { timeout: 30_000 })
      const card = chat.locator('[data-made-card="artifact"][data-artifact-card]')
      await expect(card).toHaveCount(1)
      await expect(card).toHaveAttribute('data-artifact-card-state', 'ready')
      await expect(card.locator('[data-artifact-card-label]')).toHaveText('Tracker sketch')
      sketchId = (await card.getAttribute('data-artifact-card'))!
      const asking = chat.locator('[data-tool-name="ask_user"]')
      await expect(asking).toHaveCount(1)
      await expect(asking).toHaveAttribute('data-ask-state', 'waiting')
      await expect(asking).toContainText('Ready to build it?')
      await expect(questionForm().getByRole('radio', { name: 'Build it Recommended', exact: true })).toBeVisible()
      await expect(questionForm().getByRole('radio', { name: 'Change something Say what should be different', exact: true })).toBeVisible()
      const order = await chat.locator('[data-message-role="assistant"], [data-artifact-card], [data-tool-name="ask_user"]').evaluateAll(elements =>
        elements.map(element => element.hasAttribute('data-artifact-card') ? 'card' : element.getAttribute('data-tool-name') ?? 'message'))
      expect(order).toEqual(['message', 'card', 'ask_user'])
      // The sketch is open beside the chat.
      await expect.poll(() => viewerPanels(f.page), { timeout: 15_000 }).toHaveLength(before.length + 1)
      viewers = await viewerPanels(f.page)
      const viewer = viewers.find(id => !before.includes(id))!
      expect(beside((await nodeOf(f.page, sketchChat.panelId))!, (await nodeOf(f.page, viewer))!)).toBe(true)
      await expect.poll(() => frameText(f.app, f.page, viewer).catch(() => ''), { timeout: 15_000 }).toContain('first pass')
      // No proposal card of its own, no install card, no item card: only what artifacts and questions already have.
      await expect(chat.locator('[data-install-card], [data-item-card], [data-proposal-card]')).toHaveCount(0)
      const tools = (await chatMessages(f.page, sketchChat.chatId)).filter(message => message.type === 'tool').map(message => message.name)
      expect(tools).toEqual(['artifact_create', 'write', 'artifact_open', 'ask_user'])
    })

    await test.step('Change something updates the same sketch', async () => {
      const form = questionForm()
      // The note first: picking an option folds the question away.
      await form.getByRole('button', { name: /Add a note/ }).click()
      await form.locator('textarea, input[type="text"]').last().fill('Add a column for won deals')
      await form.getByRole('radio', { name: 'Change something Say what should be different', exact: true }).click()
      await form.getByRole('button', { name: 'Send', exact: true }).click()
      // The agent changes the sketch it already made: one artifact, one viewer, one more link card to the same artifact.
      const chat = sketchChat.surface
      await expect(chat.locator('[data-tool-name="ask_user"][data-ask-state="waiting"]')).toHaveCount(1, { timeout: 30_000 })
      expect(await viewerPanels(f.page)).toEqual(viewers)
      await expect.poll(async () => (await Promise.all(viewers.map(id => frameText(f.app, f.page, id).catch(() => '')))).join('\n'), { timeout: 15_000 }).toContain('with a won column')
      expect(await listed()).toEqual([expect.objectContaining({ id: sketchId, label: 'Tracker sketch' })])
      const cards = await chat.locator('[data-made-card="artifact"][data-artifact-card]').evaluateAll(elements => elements.map(element => element.getAttribute('data-artifact-card')))
      expect(new Set(cards)).toEqual(new Set([sketchId]))
      const answered = await toolResult(f.page, sketchChat.chatId, 'ask_user')
      expect(JSON.stringify(answered)).toContain('Change something')
      expect(JSON.stringify(answered)).toContain('Add a column for won deals')
    })

    await test.step('after the install the sketch is still among the artifacts', async () => {
      // Build it, then the agent installs what it built and the user approves.
      const chat = sketchChat.surface
      await questionForm().getByRole('radio', { name: 'Build it Recommended', exact: true }).click()
      await questionForm().getByRole('button', { name: 'Send', exact: true }).click()
      await expect(turnsDone(chat)).toHaveCount(1, { timeout: 30_000 })
      const folder = writeFixtureExtension(f.home, 'tracker-fixture')
      await send(chat, script([{ name: 'extension_add', args: { folder } }]))
      const card = installCard(chat, 'tracker-fixture')
      await expect(card).toHaveAttribute('data-install-card-state', 'install', { timeout: 30_000 })
      await card.getByRole('button', { name: en.card.install, exact: true }).click()
      await expect(card).toHaveAttribute('data-install-card-state', 'ready', { timeout: 30_000 })
      expect((await extensionList(f)).map(row => row.id)).toContain('tracker-fixture')
      // Nothing about building deletes the sketch.
      expect(await listed()).toEqual([expect.objectContaining({ id: sketchId, label: 'Tracker sketch' })])
      await expect(chat.locator(`[data-artifact-card="${sketchId}"]`).first()).toHaveAttribute('data-artifact-card-state', 'ready')
    })
  })

test('T-E-004 extension_add shows the Install card; Install installs the extension and the agent is told the outcome', async () => {
  const folder = writeFixtureExtension(f.home, 'notes-fixture')
  const installChat = await startPiPanel(f, { x: 60, y: 520 }, script([{ name: 'extension_add', args: { folder } }]))
  const chat = installChat.surface
  const card = installCard(chat, 'notes-fixture')
  await expect(card).toHaveAttribute('data-install-card-state', 'install', { timeout: 30_000 })
  await expect(card.locator('[data-install-card-title]')).toHaveText(fill(en.card.installTitle, { name: 'Notes Fixture' }))
  await expect(card.locator('[data-install-card-version]')).toHaveText(fill(en.card.version, { version: 1 }))
  // What it can reach, one row each, nothing marked New on a first install.
  const rows = (await card.locator('[data-access-entry]').allInnerTexts()).map(row => row.trim())
  expect([...rows].sort()).toEqual([fill(en.access.own, { records: 'notes and groups' }), en.access.workspaceRead, en.access.notify].sort())
  await expect(card.locator('[data-access-new]')).toHaveCount(0)
  await expect(buttons(card)).toHaveText([en.card.install, en.card.notNow])
  // The call came back pending: nothing is installed until the user answers.
  const pending = await toolResult(f.page, installChat.chatId, 'extension_add')
  expect(pending).toMatchObject({ status: 'pending', extension: { id: 'notes-fixture', name: 'Notes Fixture' }, installedVersion: null, newVersion: 1 })
  expect((await extensionList(f)).map(row => row.id)).not.toContain('notes-fixture')
  await expect(turnsDone(chat)).toHaveCount(1, { timeout: 30_000 })

  await card.getByRole('button', { name: en.card.install, exact: true }).click()
  // The agent is told, and that starts its next turn.
  const told = chat.locator('[data-message-role="assistant"]').filter({ hasText: 'HEARD:' })
  await expect(told).toHaveCount(1, { timeout: 30_000 })
  await expect(told).toContainText('The user approved: Notes Fixture is installed as version 1.')
  await expect(told).toContainText('extension_open')
  // The source folder is where the agent built it; the installed version was written into its manifest.
  expect((await extensionList(f, f.terminal)).find(row => row.id === 'notes-fixture')).toMatchObject({ name: 'Notes Fixture', version: 1, source: '~/.cooperate/apps/notes-fixture' })
  expect(path.join(f.home, '.cooperate', 'apps', 'notes-fixture')).toBe(folder)
  // Its turn over, what the chat built is ready.
  await expect(card).toHaveAttribute('data-install-card-state', 'ready', { timeout: 30_000 })
  await expect(card.locator('[data-install-card-title]')).toHaveText(fill(en.card.readyTitle, { name: 'Notes Fixture' }))
  await expect(chat.locator('[data-install-card]')).toHaveCount(1)
})

test('T-E-005 on the Ready card, Show me reveals the panel beside the chat and Manage opens Settings → Extensions at this extension', async () => {
  // Arrange: a second extension (so Settings lists two), the chat's install of Notes Fixture, and the board its agent makes.
  await installFixture(f, 'tracker-fixture')
  const installChat = await installNotesFromChat()
  const chat = installChat.surface
  const card = installCard(chat, 'notes-fixture')
  await expect(card.locator('[data-install-card-howto]')).toHaveText('Press + Note to add a note.')
  await expect(buttons(card)).toHaveText([en.card.showMe, en.card.manage])
  const before = await extensionPanels(f.page)
  // The agent makes a board: it opens beside the chat.
  const { item: notesItem, panel: opened } = await boardFromChat(installChat, 2)

  await test.step('Show me with the panel open: it is brought forward, and no second panel opens', async () => {
    await focusPanel(f, installChat.panelId)
    await card.getByRole('button', { name: en.card.showMe, exact: true }).click()
    await expect.poll(activePanel, { timeout: 15_000 }).toBe(opened)
    expect(await extensionPanels(f.page)).toEqual([...before, opened])
  })

  await test.step('Show me with it closed: the board opens again, beside the chat', async () => {
    await closePanels(f.page, opened)
    await expect.poll(() => extensionPanels(f.page)).toEqual(before)
    await focusPanel(f, installChat.panelId)
    await card.getByRole('button', { name: en.card.showMe, exact: true }).click()
    const shown = await newPanel(f.page, before)
    expect((await panelLoaded(f.app, f.page, shown)).item).toBe(notesItem)
    await expect(frame(f.page, shown)).toHaveAttribute('aria-label', 'Vendor renewal')
    expect(beside((await nodeOf(f.page, installChat.panelId))!, (await nodeOf(f.page, shown))!)).toBe(true)
    await expect.poll(activePanel, { timeout: 15_000 }).toBe(shown)
  })

  await test.step('Manage: Settings → Extensions, with this extension\'s entry in view', async () => {
    await focusPanel(f, installChat.panelId)
    await card.getByRole('button', { name: en.card.manage, exact: true }).click()
    const dialog = f.page.locator('[data-settings-dialog]')
    await expect(dialog).toBeVisible()
    const entry = dialog.locator('[data-extension-entry="notes-fixture"]')
    await expect(entry).toBeVisible()
    await expect(entry).toBeInViewport()
    await expect(entry.locator('[data-extension-entry-name]')).toHaveText('Notes Fixture')
    await expect(dialog.locator('[data-extension-entry]')).toHaveCount(2)
    // With two entries both are in view anyway: "at this extension" is the highlight on its entry, and on no other.
    await expect(entry).toHaveAttribute('data-settings-highlight', '')
    await expect(dialog.locator('[data-extension-entry][data-settings-highlight]')).toHaveCount(1)
  })
})

test('T-E-032 while a Replace card waits, and after Not now, panels that load afresh or reload still run the installed version, not the edited source folder', async () => {
  test.setTimeout(240_000)
  // Arrange: Notes Fixture installed, with one board open.
  const folder = await installFixture(f, 'notes-fixture')
  const source = path.join(folder, 'main.jsx')
  const kept = readFileSync(source, 'utf8')
  const label = (id: string) => inPanel<string>(f.app, f.page, id, 'document.querySelector("[data-add-note]").textContent')
  const first = await extensionPanels(f.page)
  await cateJson(f, f.terminal, 'data', 'new', 'notes-fixture', 'Vendor renewal')
  const open = await newPanel(f.page, first)
  await panelLoaded(f.app, f.page, open)
  expect(await label(open)).toBe('+ Note')
  let other: Chat
  let fresh = ''
  const card = () => installCard(other.surface, 'notes-fixture')

  /** Every panel of the extension loads its page again; resolves once this one has. */
  const reloaded = async (id: string) => {
    const loadId = (await panelData(f.app, f.page, id))!.loadId
    expect((await cateJson<{ reloaded: string[]; version: number }>(f, f.terminal, 'extension', 'reload', 'notes-fixture'))).toMatchObject({ version: 1, reloaded: expect.arrayContaining([id]) })
    await expect.poll(async () => { const data = await panelData(f.app, f.page, id); return !!data && data.loaded === 'true' && data.loadId !== loadId }, { timeout: 30_000 }).toBe(true)
  }

  await test.step('another chat changes the code in the source folder and asks to replace: that needs the user\'s approval', async () => {
    writeFileSync(source, kept.replace('>+ Note</Button>', '>+ Not approved</Button>'))
    expect(readFileSync(source, 'utf8')).toContain('+ Not approved')
    other = await startPiPanel(f, { x: 700, y: 520 }, script([{ name: 'extension_add', args: { folder } }]))
    await expect(card()).toHaveAttribute('data-install-card-state', 'replace', { timeout: 30_000 })
    await expect(card().locator('[data-install-card-version]')).toHaveText(fill(en.card.replaceVersion, { installed: 1, next: 2 }))
    await expect(turnsDone(other.surface)).toHaveCount(1, { timeout: 30_000 })
    expect((await extensionList(f)).find(row => row.id === 'notes-fixture')).toMatchObject({ version: 1 })
  })

  await test.step('while the card waits: a second board opened now, and the open one reloaded, both draw version 1', async () => {
    const before = await extensionPanels(f.page)
    await cateJson(f, f.terminal, 'data', 'new', 'notes-fixture', 'Opened while the card waits')
    fresh = await newPanel(f.page, before)
    await panelLoaded(f.app, f.page, fresh)
    expect(await label(fresh)).toBe('+ Note')
    await reloaded(open)
    expect(await label(open)).toBe('+ Note')
  })

  await test.step('Not now: the card says version 1 is still installed, and that is what runs', async () => {
    await focusPanel(f, other.panelId)
    await card().getByRole('button', { name: en.card.notNow, exact: true }).click()
    await expect(card()).toHaveAttribute('data-install-card-state', 'not-replaced', { timeout: 15_000 })
    await expect(card().locator('[data-install-card-version]')).toHaveText(fill(en.card.stillInstalled, { version: 1 }))
    await reloaded(fresh)
    expect(await label(fresh)).toBe('+ Note')
    expect(await label(open)).toBe('+ Note')
    expect(readFileSync(source, 'utf8')).toContain('+ Not approved')
  })
})

test('T-E-006 after a relaunch the cards still work; after Remove every card of the extension reads "<Name> was removed" with no buttons', async () => {
  test.setTimeout(300_000)
  // Arrange: another extension that stays, the chat's install of Notes Fixture, and the board its agent makes.
  await installFixture(f, 'tracker-fixture')
  const installChat = await installNotesFromChat()
  const { item: notesItem } = await boardFromChat(installChat, 2)
  // Locators belong to a page: the relaunch below replaces f.page, so they are made again after it.
  const locate = () => {
    const chat = f.page.locator(`[data-panel-host="${installChat.panelId}"]`)
    const dialog = f.page.locator('[data-settings-dialog]')
    return { chat, cards: chat.locator('[data-install-card="notes-fixture"]'), dialog, entry: dialog.locator('[data-extension-entry="notes-fixture"]') }
  }
  let { chat, cards, dialog, entry } = locate()
  let shown = ''

  await test.step('a second card for the same extension: the chat that built it replaces it, which needs no approval', async () => {
    const folder = appFolder(f.home, 'notes-fixture')
    appendFileSync(path.join(folder, 'GUIDE.md'), 'Colour notes by topic.\n')
    // REQ-009.4: a chat-origin replacement becomes Ready after its checked reload.
    await send(installChat.surface, script([
      { name: 'extension_add', args: { folder } },
      { name: 'extension_screenshot', args: { extension: 'notes-fixture', item: notesItem, width: 480 } },
      { name: 'extension_screenshot', args: { extension: 'notes-fixture', item: notesItem, width: 960 } },
      { name: 'extension_logs', args: { extension: 'notes-fixture' } },
      { name: 'extension_reload', args: { extension: 'notes-fixture' } },
    ]))
    await expect(cards).toHaveCount(2, { timeout: 30_000 })
    await expect(chat.locator('[data-install-card="notes-fixture"][data-install-card-state="ready"]')).toHaveCount(2, { timeout: 30_000 })
    await expect(turnsDone(installChat.surface)).toHaveCount(3, { timeout: 30_000 })
    expect(await toolResult(f.page, installChat.chatId, 'extension_add', 1)).toMatchObject({ status: 'installed', installedVersion: 1, newVersion: 2 })
    expect(await toolResult(f.page, installChat.chatId, 'extension_reload')).toMatchObject({ extension: 'notes-fixture', version: 2 })
    await closePanels(f.page, ...(await extensionPanels(f.page)))
  })

  await f.relaunch()
  ;({ chat, cards, dialog, entry } = locate())

  await test.step('after the relaunch each card reads the version its own call installed; the first still opens the board, the second still opens Settings', async () => {
    await focusPanel(f, installChat.panelId)
    await expect(cards).toHaveCount(2, { timeout: 60_000 })
    await expect(chat.locator('[data-install-card="notes-fixture"][data-install-card-state="ready"]')).toHaveCount(2, { timeout: 30_000 })
    await expect(cards.first().locator('[data-install-card-title]')).toHaveText(fill(en.card.readyTitle, { name: 'Notes Fixture' }))
    await expect(cards.locator('[data-install-card-version]')).toHaveText([fill(en.card.version, { version: 1 }), fill(en.card.version, { version: 2 })])
    const before = await extensionPanels(f.page)
    await cards.first().getByRole('button', { name: en.card.showMe, exact: true }).click()
    shown = await newPanel(f.page, before)
    expect((await panelLoaded(f.app, f.page, shown)).item).toBe(notesItem)
    await focusPanel(f, installChat.panelId)
    await cards.last().getByRole('button', { name: en.card.manage, exact: true }).click()
    await expect(entry).toBeVisible()
    await expect(entry).toHaveAttribute('data-settings-highlight', '')
    // The item link card the agent's data_new left also still opens the board.
    await expect(chat.locator(`[data-made-card="extension"][data-item-card="${notesItem}"]`)).toHaveAttribute('data-item-card-state', 'ready')
  })

  await test.step('Remove… → Remove: every card of the extension reads "<Name> was removed" with no buttons', async () => {
    await entry.locator('[data-extension-entry-remove]').click()
    const confirm = f.page.getByRole('dialog').filter({ hasText: fill(settings.extensions.removeDialog.title, { name: 'Notes Fixture' }) })
    await confirm.getByRole('button', { name: settings.extensions.removeDialog.confirm, exact: true }).click()
    await expect(entry).toHaveCount(0)
    await f.page.evaluate(() => window.__cateE2E!.closeSettings())
    await expect(chat.locator('[data-install-card="notes-fixture"][data-install-card-state="removed"]')).toHaveCount(2, { timeout: 15_000 })
    await expect(cards.locator('[data-install-card-title]')).toHaveText(Array(2).fill(fill(en.card.removedTitle, { name: 'Notes Fixture' })))
    await expect(cards.getByRole('button')).toHaveCount(0)
    await expect(cards.locator('[data-install-card-version], [data-install-card-access], [data-install-card-howto]')).toHaveCount(0)
    // The open panel says the extension was removed; the other extension is untouched.
    await expect(frame(f.page, shown)).toHaveAttribute('data-extension-mode', 'removed')
    await expect(frame(f.page, shown)).toContainText(en.states.removed.title)
    expect((await extensionList(f)).map(row => row.id)).toEqual(['tracker-fixture'])
  })
})

test('T-E-23.3.23 an extension removed in Settings can be installed again: a chat\'s card shows Install, and a terminal agent\'s request shows under Needs input', async () => {
  test.setTimeout(180_000)
  const chat = await installNotesFromChat()
  const dialog = f.page.locator('[data-settings-dialog]')
  const entry = dialog.locator('[data-extension-entry="notes-fixture"]')
  const removeInSettings = () => test.step('Settings › Extensions: Remove… → Remove', async () => {
    await f.page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'extensions' }))
    await entry.locator('[data-extension-entry-remove]').click()
    const confirm = f.page.getByRole('dialog').filter({ hasText: fill(settings.extensions.removeDialog.title, { name: 'Notes Fixture' }) })
    await confirm.getByRole('button', { name: settings.extensions.removeDialog.confirm, exact: true }).click()
    await expect(entry).toHaveCount(0)
    await f.page.evaluate(() => window.__cateE2E!.closeSettings())
    expect((await extensionList(f)).map(row => row.id)).not.toContain('notes-fixture')
  }, { box: true })

  await removeInSettings()

  await test.step('the chat asks again: its new card shows Install and Not now with the version, not "was removed"', async () => {
    await send(chat.surface, script([{ name: 'extension_add', args: { folder: appFolder(f.home, 'notes-fixture') } }]))
    const again = installCard(chat.surface, 'notes-fixture').last()
    await expect(installCard(chat.surface, 'notes-fixture')).toHaveCount(2, { timeout: 30_000 })
    await expect(again).toHaveAttribute('data-install-card-state', 'install', { timeout: 30_000 })
    await expect(again.locator('[data-install-card-title]')).toHaveText(fill(en.card.installTitle, { name: 'Notes Fixture' }))
    await expect(again.locator('[data-install-card-version]')).toHaveText(fill(en.card.version, { version: 1 }))
    await expect(buttons(again)).toHaveText([en.card.install, en.card.notNow])
    await expect(turnsDone(chat.surface)).toHaveCount(2, { timeout: 30_000 })
    await again.getByRole('button', { name: en.card.install, exact: true }).click()
    await expect(again).toHaveAttribute('data-install-card-state', 'ready', { timeout: 30_000 })
    expect((await extensionList(f)).map(row => row.id)).toContain('notes-fixture')
  })

  await removeInSettings()

  await test.step('a terminal agent asks again: the request shows under Needs input, and Install there installs it', async () => {
    const added = await installFromTerminal(f, appFolder(f.home, 'notes-fixture'))
    expect(added).toMatchObject({ status: 'pending', newVersion: 1, extension: { id: 'notes-fixture' } })
    expect((await extensionList(f)).find(row => row.id === 'notes-fixture')?.version, 'Install under Needs input installed it').toBe(added.newVersion)
  })
})

