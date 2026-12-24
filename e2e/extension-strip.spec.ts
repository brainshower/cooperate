// Extensions — the pending strip on extension panels: Release, the note and Send — Phase 18, stage 3-app-building, 3b (REQ-055)
// Test Plan: extensions §4.9.5
// The user changes a board an agent controls; the frame shows what they changed
// with Release (Build Spec C-26); Release takes a note and turns into Send; the
// agent is handed a brief it reads the changes from, and nothing shows in the
// chat for the release itself. Dismiss sits beside Release and Send (54b33f095: it keeps the edits
// and clears the reminder; its click is covered in ExtensionFrame.strip.test.tsx). The strip goes when the user's changes are sent
// (release.ts) or when a controlling agent reads the item's history (extensionOps.ts).
// The strip's look (Build Spec C-26) is checked by design-spec-verify (Test Plan §2.5); these check where it sits.
// One app per test (extension fixture, closed in afterEach so a failure keeps its evidence).
import { test, expect } from '@playwright/test'
import { cateJson, clickInPanel, closePanels, extensionPanels, frame, installFixture, launchExtensionFixture, newPanel, panelLoaded, panelNotes, toolResult, type ExtensionFixture } from './fixtures/extensions'
import { focusPanel, installFauxResponder, startPiPanel } from './fixtures/faux-pi'

let f: ExtensionFixture
let chat: Awaited<ReturnType<typeof startPiPanel>>
let board = ''
let panel = ''

/**
 * Asked to start a board, it makes one with `data_new`. Handed a release brief,
 * it does what the brief's `next` line says — `data_history` for that item since
 * that cursor — and then says what the brief and the history told it.
 */
const BOARD_AGENT = `(context) => {
  const messages = context.messages
  const textOf = message => typeof message.content === 'string' ? message.content : (message.content ?? []).map(part => part.text ?? '').join('')
  let last = messages.length - 1
  while (last >= 0 && (messages[last].role !== 'user' || /^Extensions(?: changed)?:/.test(textOf(messages[last])))) last--
  const asked = textOf(messages[last] ?? {})
  const results = messages.slice(last + 1).filter(message => message.role === 'toolResult')
  // (No "$" before a quote in this source: it is spliced into the provider with String.replace.)
  const item = /^next:\\s+data_history\\(\\{ item: "([^"]+)", since: "([^"]+)" \\}\\)/m.exec(asked)
  if (/^<cate-release-brief kind="item"/.test(asked) && item) {
    if (results.length === 0) return fauxAssistantMessage([fauxToolCall('data_history', { item: item[1], since: item[2] }, { id: 'call-history-' + last })])
    const entries = JSON.parse(textOf(results[0])).entries
    const line = label => (new RegExp('^' + label + ':\\\\s+(.*)', 'm').exec(asked) ?? [])[1] ?? '(none)'
    return fauxAssistantMessage('READ ' + entries.length + ' by ' + entries.map(entry => entry.by.kind).join(',') + ' :: ' + asked.split('\\n')[1] + ' :: changes ' + line('changes') + ' :: note ' + line('note'))
  }
  if (/start a board/i.test(asked)) {
    if (results.length === 0) return fauxAssistantMessage([fauxToolCall('data_new', { extension: 'notes-fixture', name: 'Vendor renewal' }, { id: 'call-new-' + last })])
    return fauxAssistantMessage('done')
  }
  return fauxAssistantMessage('HEARD: ' + asked.slice(0, 200))
}`

const strip = () => frame(f.page, panel).locator('[data-pending-strip]')
const answers = (pattern: RegExp) => chat.surface.locator('[data-message-role="assistant"] p').filter({ hasText: pattern })
const userRows = () => chat.surface.locator('[data-message-role="user"]')
const addNote = async () => {
  const before = (await panelNotes(f.app, f.page, panel)).length
  expect(await clickInPanel(f.app, f.page, panel, '[data-add-note]')).toBe(true)
  await expect.poll(async () => (await panelNotes(f.app, f.page, panel)).length).toBe(before + 1)
}

test.beforeEach(async () => {
  f = await launchExtensionFixture()
  await installFauxResponder(f, BOARD_AGENT)
  await installFixture(f, 'notes-fixture')
  // A chat starts a board: its agent controls it, and its panel is open.
  const before = await extensionPanels(f.page)
  chat = await startPiPanel(f, { x: 60, y: 520 }, 'Start a board for the vendor renewal.')
  await expect(answers(/^done$/)).toHaveCount(1, { timeout: 30_000 })
  board = (await toolResult(f.page, chat.chatId, 'data_new'))!.item.id
  panel = await newPanel(f.page, before)
  await panelLoaded(f.app, f.page, panel)
})

test.afterEach(async () => { await f?.close() })

test('T-E-027 the user adds two notes and the strip names them under the content; Release takes a note and Send hands the agent the brief, which it reads, with nothing in the chat; the next change brings the strip back with only what is new', async () => {
  await test.step('the user adds two notes: the strip names them in the extension\'s kind names, under the content', async () => {
    await focusPanel(f, panel)
    // The agent made the board and nothing was changed since: no strip.
    await expect(strip()).toHaveCount(0)
    await addNote()
    await expect(strip().locator('[data-pending-summary] span').first()).toHaveText('You added a note.')
    await addNote()
    await expect(strip().locator('[data-pending-summary] span').first()).toHaveText('You added two notes.')
    await expect(strip().getByRole('button')).toHaveText(['Dismiss', 'Release'])
    // REQ-055 c5: the strip is the frame's, not the extension's: below the content, at the frame's bottom, full width.
    const placed = await frame(f.page, panel).evaluate(section => {
      const element = section.querySelector('[data-pending-strip]')!.getBoundingClientRect()
      const content = section.querySelector('[data-extension-content]')!
      const own = section.getBoundingClientRect()
      return {
        insideContent: content.contains(section.querySelector('[data-pending-strip]')),
        belowContent: element.top >= content.getBoundingClientRect().bottom - 0.5,
        atBottom: Math.abs(element.bottom - own.bottom) < 1,
        fullWidth: Math.abs(element.width - own.width) < 1,
      }
    })
    expect(placed).toEqual({ insideContent: false, belowContent: true, atBottom: true, fullWidth: true })
  })

  const note = strip().getByRole('textbox', { name: 'Release note' })

  await test.step('Release takes a note and turns into Send; Escape closes it', async () => {
    await focusPanel(f, panel)
    await strip().getByRole('button', { name: 'Release', exact: true }).click()
    await expect(note).toBeFocused()
    await expect(strip().getByRole('button')).toHaveText(['Dismiss', 'Send'])
    await expect(strip().locator('kbd')).toHaveText('⌘⇧⏎')
    // Escape closes the note and sends nothing.
    await f.page.keyboard.press('Escape')
    await expect(note).toHaveCount(0)
    await expect(strip().getByRole('button')).toHaveText(['Dismiss', 'Release'])
    await expect(userRows()).toHaveCount(1)
  })

  await test.step('Send hands the agent the brief; it reads the two changes; the chat shows only its reply', async () => {
    await strip().getByRole('button', { name: 'Release', exact: true }).click()
    await note.fill('The two new ones came out of today’s call with Northwind.')
    await f.page.keyboard.press('ControlOrMeta+Shift+Enter')
    // The agent got the brief and did what its `next` says: the history since the cursor is the user's two changes.
    await expect(answers(/^READ /)).toHaveText('READ 2 by user,user :: review-released :: changes 2 note added :: note The two new ones came out of today’s call with Northwind.', { timeout: 30_000 })
    const history = await toolResult(f.page, chat.chatId, 'data_history')
    expect(history!.entries).toHaveLength(2)
    expect(history!.entries.map((entry: { by: unknown; changes: Array<{ action: string; kind: string }> }) => [entry.by, entry.changes.map(change => `${change.action} ${change.kind}`)])).toEqual([[{ kind: 'user' }, ['add note']], [{ kind: 'user' }, ['add note']]])
    // Nothing shows in the chat for the release: still the one message the user typed, and no trace of the brief.
    await expect(userRows()).toHaveCount(1)
    await expect(chat.surface).not.toContainText('cate-release-brief')
    await expect(chat.surface).not.toContainText('next:')
    await expect(chat.surface).not.toContainText(board)
    // Sent: the strip is gone.
    await expect(strip()).toHaveCount(0)
  })

  await test.step('the next change brings the strip back with only what is new; Send from the keyboard with no note', async () => {
    await addNote()
    await expect(strip().locator('[data-pending-summary] span').first()).toHaveText('You added a note.')
    await expect(strip().getByRole('button')).toHaveText(['Dismiss', 'Release'])
    await expect(strip().getByRole('textbox')).toHaveCount(0)
    // Send with no note, from the keyboard: Release, then Enter.
    await focusPanel(f, panel)
    await strip().getByRole('button', { name: 'Release', exact: true }).click()
    await f.page.keyboard.press('Enter')
    await expect(answers(/^READ 1 by user :: review-released :: changes 1 note added :: note \(none\)$/)).toHaveCount(1, { timeout: 30_000 })
    await expect(strip()).toHaveCount(0)
    await expect(userRows()).toHaveCount(1)
  })
})

test('T-E-049 an item whose agent has no chat to reach keeps its changes and says the Send failed; once that agent reads the history the strip goes; an item no agent controls has no strip', async () => {
  // A board made from an agent's terminal: that agent controls it, and has no chat.
  // (The chat from beforeEach is another agent's: the Send must not land there.)
  const { theirs, theirStrip, theirPanel } = await test.step('a Send for a board whose agent has no chat fails, and keeps the note and the changes', async () => {
    const before = await extensionPanels(f.page)
    const theirs = (await cateJson<{ item: { id: string } }>(f, f.terminal, 'data', 'new', 'notes-fixture', 'Terminal board')).item.id
    const theirPanel = await newPanel(f.page, before)
    await panelLoaded(f.app, f.page, theirPanel)
    expect(await clickInPanel(f.app, f.page, theirPanel, '[data-add-note]')).toBe(true)
    const theirStrip = frame(f.page, theirPanel).locator('[data-pending-strip]')
    await expect(theirStrip.locator('[data-pending-summary] span').first()).toHaveText('You added a note.')
    await focusPanel(f, theirPanel)
    await theirStrip.getByRole('button', { name: 'Release', exact: true }).click()
    await theirStrip.getByRole('textbox', { name: 'Release note' }).fill('Kept for a second try')
    await theirStrip.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(theirStrip.getByRole('alert')).toHaveText("Couldn't send your changes. The agent's chat couldn't be reached. Try again.")
    await expect(theirStrip.getByRole('textbox', { name: 'Release note' })).toHaveValue('Kept for a second try')
    await expect(theirStrip.getByRole('button')).toHaveText(['Dismiss', 'Send'])
    await expect(theirStrip.locator('[data-pending-summary] span').first()).toHaveText('You added a note.')
    await expect(userRows()).toHaveCount(1)
    return { theirs, theirStrip, theirPanel }
  })

  await test.step('that agent reads the history from its terminal: it has looked, and the strip goes', async () => {
    await cateJson(f, f.terminal, 'data', 'history', theirs)
    await expect(theirStrip).toHaveCount(0)
    await closePanels(f.page, theirPanel)
  })

  await test.step('a board the user made themselves: no agent controls it, so no strip, whatever they change', async () => {
    const before = await extensionPanels(f.page)
    const workspaceId = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
    const mine = await f.page.evaluate(request => window.electronAPI.extensionItemAction(request), { action: 'new' as const, workspaceId, extensionId: 'notes-fixture', kind: 'board', name: 'My own board' }) as { id: string }
    await f.page.evaluate(item => window.__cateE2E!.openExtensionItem(item), mine.id)
    const myPanel = await newPanel(f.page, before)
    await panelLoaded(f.app, f.page, myPanel)
    expect(await clickInPanel(f.app, f.page, myPanel, '[data-add-note]')).toBe(true)
    await expect.poll(async () => (await panelNotes(f.app, f.page, myPanel)).length).toBe(1)
    await expect(frame(f.page, myPanel).locator('[data-pending-strip]')).toHaveCount(0)
    expect(await f.page.evaluate(request => window.electronAPI.extensionItemAction(request), { action: 'release' as const, workspaceId, itemId: mine.id })).toMatchObject({ ok: false, code: 'no-changes' })
  })
})
