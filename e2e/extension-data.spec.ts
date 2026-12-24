// Extensions — extension data in the running app: a panel and an agent changing the same item live, a second agent asking for control, an agent making an item, and one extension changing another's data as the user — Phase 18, stage 3a (REQ-021, REQ-041, REQ-042, REQ-047)
// Test Plan: extensions §4.3.8, §4.6.6, §4.6.7, §4.7.1
// The agents are real Pi on the scripted provider (fixtures/faux-pi.ts) making real
// data_* calls. One app per test (extension fixture, closed in afterEach so a failure keeps its evidence).
// A user's press in a panel is the real pointer (pressInPanel).
import { test, expect } from '@playwright/test'
import { readdirSync } from 'node:fs'
import path from 'node:path'
import {
  EXTENSION_AGENT, cateJson, extensionPanels, extensionsText as en, frame, inPanel, installFixture, launchExtensionFixture, newPanel, panelData, panelLoaded,
  panelNotes, pressInPanel, script, send, toolResult, turnsDone, type ExtensionFixture,
} from './fixtures/extensions'
import { installFauxResponder, startPiPanel, focusPanel } from './fixtures/faux-pi'
import { runCate } from './fixtures/workspace-cli-terminal'
import { nodeOf } from './fixtures/artifact'

let f: ExtensionFixture
type Chat = Awaited<ReturnType<typeof startPiPanel>>

test.beforeEach(async () => {
  f = await launchExtensionFixture()
  await installFauxResponder(f, EXTENSION_AGENT)
})

test.afterEach(async () => { await f?.close() })

const fill = (text: string, values: Record<string, string | number>) => text.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(values[key]))
type Node = NonNullable<Awaited<ReturnType<typeof nodeOf>>>
const beside = (origin: Node, node: Node) => node.origin.x >= origin.origin.x + origin.size.width || node.origin.y >= origin.origin.y + origin.size.height
const activePanel = () => f.page.evaluate(() => window.__cateE2E!.activePanelId())
const history = (item: string) => cateJson<{ entries: Array<{ at: string; by: Record<string, string>; changes: Array<{ action: string; record?: string; kind?: string; fields?: string[] }> }> }>(f, f.terminal, 'data', 'history', item)

test('T-E-019 data_new from a chat opens the new item beside the chat without taking focus and leaves a link card in the message', async () => {
  await installFixture(f, 'notes-fixture')
  const before = await extensionPanels(f.page)
  const owner = await startPiPanel(f, { x: 60, y: 520 }, `Start a board for the renewal. ${script([{ name: 'data_new', args: { extension: 'notes-fixture', name: 'Vendor renewal', description: 'Renewal terms' } }])}`)
  const boardPanel = await newPanel(f.page, before)
  await expect(turnsDone(owner.surface)).toHaveCount(1, { timeout: 30_000 })
  const result = await toolResult(f.page, owner.chatId, 'data_new')
  expect(result!.item).toMatchObject({ name: 'Vendor renewal', extension: { id: 'notes-fixture', name: 'Notes Fixture', version: 1 }, kind: 'board', savedIn: 'workspace', open: true, inControl: true })
  const board = result!.item.id
  // Beside the chat, and the chat keeps the focus.
  expect(beside((await nodeOf(f.page, owner.panelId))!, (await nodeOf(f.page, boardPanel))!)).toBe(true)
  expect(await activePanel()).toBe(owner.panelId)
  expect(await panelLoaded(f.app, f.page, boardPanel)).toMatchObject({ item: board, itemName: 'Vendor renewal', readOnly: '' })
  await expect(frame(f.page, boardPanel)).toHaveAttribute('aria-label', 'Vendor renewal')
  // One link card in the agent's message: the item's name, and it opens the item.
  const card = owner.surface.locator('[data-made-card="extension"][data-item-card]')
  await expect(card).toHaveCount(1)
  await expect(card).toHaveAttribute('data-item-card', board)
  await expect(card).toHaveAttribute('data-item-card-state', 'ready')
  await expect(card).toHaveAttribute('aria-label', fill(en.itemLink.open, { name: 'Vendor renewal' }))
  await expect(card.locator('[data-item-card-label]')).toHaveText('Vendor renewal')
  await expect(owner.surface.locator('[data-install-card]')).toHaveCount(0)
  // The user's click on it brings the panel forward; nothing opens twice.
  await card.click()
  await expect.poll(activePanel).toBe(boardPanel)
  expect(await extensionPanels(f.page)).toEqual([...before, boardPanel])
  // The item is on disk in the workspace's own storage, and listed for every agent.
  expect(readdirSync(path.join(f.workspace, '.cooperate', 'extensions', 'notes-fixture'))).toContain(board)
  // The CLI reads the main process's panel reports, which arrive after the click.
  await expect.poll(async () => {
    const { items } = await cateJson<{ items: Array<{ id: string; open: boolean; inControl: boolean }> }>(f, f.terminal, 'data', 'list')
    return items.find(item => item.id === board)
  }).toMatchObject({ open: true, inControl: false })
})

test.describe('on a board the owner chat made', () => {
  let owner: Chat
  let board = ''
  let boardPanel = ''

  // The owner chat makes the board with data_new (what T-E-019 proves), so each test starts with a fresh, empty board in its control.
  test.beforeEach(async () => {
    await installFixture(f, 'notes-fixture')
    const before = await extensionPanels(f.page)
    owner = await startPiPanel(f, { x: 60, y: 520 }, `Start a board for the renewal. ${script([{ name: 'data_new', args: { extension: 'notes-fixture', name: 'Vendor renewal', description: 'Renewal terms' } }])}`)
    boardPanel = await newPanel(f.page, before)
    await expect(turnsDone(owner.surface)).toHaveCount(1, { timeout: 30_000 })
    board = (await toolResult(f.page, owner.chatId, 'data_new'))!.item.id
    await panelLoaded(f.app, f.page, boardPanel)
  })

  test('T-E-014 a panel saves a record through cate.data; an agent\'s change appears in the panel live; both are in data history', async () => {
    const loaded = await panelLoaded(f.app, f.page, boardPanel)
    expect(await panelNotes(f.app, f.page, boardPanel)).toEqual([])
    let mine = { id: '', text: '', color: '', due: '' }
    let added: Record<string, any> = {}
    let last: Record<string, string> = {}

    await test.step('the user presses + Note in the panel: the note is saved as the user\'s', async () => {
      await pressInPanel(f, boardPanel, '[data-add-note]')
      await expect.poll(async () => (await panelNotes(f.app, f.page, boardPanel)).map(note => note.text), { timeout: 15_000 }).toEqual(['Panel note 1'])
      mine = (await panelNotes(f.app, f.page, boardPanel))[0]
      expect(mine.id).toMatch(/^note_[0-9a-f]{6}$/)
      expect((await panelData(f.app, f.page, boardPanel))!.refused).toBe('')
      // Its own save came back to it as a change by the user.
      await expect.poll(async () => inPanel<string>(f.app, f.page, boardPanel, 'document.querySelector("[data-last-change]").dataset.byKind')).toBe('user')
      // Saved as a file in the item's folder, and readable by any agent.
      expect(readdirSync(path.join(f.workspace, '.cooperate', 'extensions', 'notes-fixture', board, 'records'))).toContain(`${mine.id}.md`)
      expect(await cateJson(f, f.terminal, 'data', 'read', board, mine.id)).toMatchObject({ id: mine.id, kind: 'note', body: 'Panel note 1', fields: { color: 'yellow', updatedBy: { kind: 'user' } } })
    })

    await test.step('the agent in control adds a note and recolours the user\'s: the open panel shows both live, with who did it', async () => {
      await focusPanel(f, owner.panelId)
      await send(owner.surface, script([
        { name: 'data_add', args: { item: board, kind: 'note', set: { x: 200, y: 40, color: 'pink' }, body: 'Clause 9.2 renews for 24 months' } },
        { name: 'data_edit', args: { item: board, record: mine.id, set: { color: 'blue' } } },
      ]))
      await expect.poll(async () => (await panelNotes(f.app, f.page, boardPanel)).map(note => `${note.text}:${note.color}`).sort(), { timeout: 30_000 })
        .toEqual(['Clause 9.2 renews for 24 months:pink', 'Panel note 1:blue'])
      await expect(turnsDone(owner.surface)).toHaveCount(2, { timeout: 30_000 })
      last = await inPanel<Record<string, string>>(f.app, f.page, boardPanel, '({ ...document.querySelector("[data-last-change]").dataset })')
      expect(last.byKind).toBe('agent')
      expect(last.byName).not.toBe('')
      expect(Number(last.changeCount)).toBe(3)
      // Live: the page was never reloaded.
      expect((await panelData(f.app, f.page, boardPanel))!.loadId).toBe(loaded.loadId)
      added = (await toolResult(f.page, owner.chatId, 'data_add'))!.record
      expect(added).toMatchObject({ kind: 'note', body: 'Clause 9.2 renews for 24 months', fields: { color: 'pink', updatedBy: { kind: 'agent', name: last.byName } } })
    })

    await test.step('both are in the item\'s history, newest first, each under who made it', async () => {
      const { entries } = await history(board)
      expect(entries.map(entry => `${entry.by.kind}:${entry.changes.map(change => `${change.action} ${change.record ?? ''}`.trim()).join(',')}`)).toEqual([
        `agent:edit ${mine.id}`, `agent:add ${added.id}`, `user:add ${mine.id}`, 'agent:new',
      ])
      expect(entries[2].by).toEqual({ kind: 'user' })
      expect(entries[0].by).toMatchObject({ kind: 'agent', name: last.byName })
      expect(entries[0].changes[0]).toMatchObject({ kind: 'note', fields: ['color'] })
      const human = await runCate(f.page, f.terminal, 'data', 'history', board)
      expect(human).toMatch(new RegExp(`^\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}\\s+you\\s+added ${mine.id} \\(note\\)$`, 'm'))
      expect(human).toMatch(new RegExp(`^\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}\\s+.+ \\(agent\\)\\s+added ${added.id} \\(note\\)$`, 'm'))
    })
  })

  test('T-E-018 a second agent\'s data_join appears under Needs input and in the panel\'s frame; Allow lets its data_edit succeed', async () => {
    test.setTimeout(180_000)
    // Arrange: the owner adds the note the second agent will want to change.
    await focusPanel(f, owner.panelId)
    await send(owner.surface, script([{ name: 'data_add', args: { item: board, kind: 'note', set: { x: 40, y: 40, color: 'pink' }, body: 'Clause 9.2 renews for 24 months' } }]))
    await expect(turnsDone(owner.surface)).toHaveCount(2, { timeout: 30_000 })
    await expect.poll(async () => (await panelNotes(f.app, f.page, boardPanel)).length, { timeout: 15_000 }).toBe(1)
    const [target] = await panelNotes(f.app, f.page, boardPanel)
    const narrative = 'The contract has two clauses that affect the renewal date.'
    let guest: Chat
    let row = f.page.locator('[data-item-control-request]')
    let line = ''

    await test.step('an agent that doesn\'t control the board is refused, then asks', async () => {
      guest = await startPiPanel(f, { x: 60, y: 1400 }, script([
        { name: 'data_edit', args: { item: board, record: target.id, set: { color: 'green' } } },
        { name: 'data_join', args: { item: 'Vendor renewal', narrative } },
      ]))
      await expect(turnsDone(guest.surface)).toHaveCount(1, { timeout: 30_000 })
      expect(JSON.stringify(await toolResult(f.page, guest.chatId, 'data_edit'))).toContain('not-in-control')
      expect(await toolResult(f.page, guest.chatId, 'data_join')).toMatchObject({ pending: true, item: { id: board, name: 'Vendor renewal' } })
      expect((await panelNotes(f.app, f.page, boardPanel)).find(note => note.id === target.id)!.color).toBe(target.color)
    })

    await test.step('under Needs input: what is asked, of which item, by which chat, and why', async () => {
      const asked = await toolResult(f.page, guest.chatId, 'data_join')
      const title = await f.page.evaluate(id => window.__cateE2E!.cateAgentChatTitle(id), guest.chatId)
      line = fill(en.needsInput.controlLine.replace(/<\/?chat>/g, ''), { chat: title ?? '', records: 'notes and groups' })
      row = f.page.getByRole('region', { name: 'Needs Input', exact: true }).locator(`[data-item-control-request="${board}"]`)
      await expect(row).toHaveCount(1, { timeout: 15_000 })
      await expect(row).toHaveAttribute('data-interrupt-id', asked!.requestId)
      await expect(row).toContainText(en.needsInput.controlTitle)
      await expect(row.locator('[data-request-item]')).toHaveText('Vendor renewal')
      await expect(row.locator('[data-request-line]')).toHaveText(line)
      await expect(row.locator('[data-interrupt-narrative]')).toHaveText(fill(en.needsInput.narrative, { text: narrative }))
      await expect(row.getByRole('button')).toHaveText([en.needsInput.allow, en.needsInput.decline, en.needsInput.openIt])
    })

    await test.step('and in the frame of the item\'s own panel, above its content, with nothing to open', async () => {
      const inFrame = frame(f.page, boardPanel).locator(`[data-item-control-request="${board}"]`)
      await expect(inFrame).toHaveCount(1)
      await expect(inFrame.locator('[data-request-line]')).toHaveText(line)
      await expect(inFrame.getByRole('button')).toHaveText([en.needsInput.allow, en.needsInput.decline])
      const [rowBox, contentBox] = await Promise.all([inFrame.boundingBox(), frame(f.page, boardPanel).locator('[data-extension-content]').boundingBox()])
      expect(rowBox!.y + rowBox!.height).toBeLessThanOrEqual(contentBox!.y + 1)
      // Asking is not control: nothing an agent can call answers it.
      expect((await cateJson<Record<string, any>>(f, f.terminal, 'data', 'show', board)).controlledBy).toHaveLength(1)
    })

    await test.step('the user allows it: the guest\'s edit goes through and the open panel shows it', async () => {
      await row.getByRole('button', { name: en.needsInput.allow, exact: true }).click()
      await expect(f.page.locator(`[data-item-control-request="${board}"]`)).toHaveCount(0, { timeout: 15_000 })
      await expect.poll(async () => (await cateJson<Record<string, any>>(f, f.terminal, 'data', 'show', board)).controlledBy.length, { timeout: 15_000 }).toBe(2)
      await focusPanel(f, guest.panelId)
      await send(guest.surface, script([{ name: 'data_edit', args: { item: board, record: target.id, set: { color: 'green' } } }]))
      await expect.poll(async () => (await panelNotes(f.app, f.page, boardPanel)).find(note => note.id === target.id)!.color, { timeout: 30_000 }).toBe('green')
      await expect.poll(async () => (await toolResult(f.page, guest.chatId, 'data_edit', 1))?.changed, { timeout: 30_000 }).toEqual(['color'])
      const { entries } = await history(board)
      expect(entries[0].changes).toEqual([expect.objectContaining({ action: 'edit', record: target.id, fields: ['color'] })])
      expect(entries[0].by.kind).toBe('agent')
    })

    await test.step('asking again while in control is refused', async () => {
      await send(guest.surface, script([{ name: 'data_join', args: { item: board, narrative: 'Again.' } }]))
      await expect.poll(async () => JSON.stringify(await toolResult(f.page, guest.chatId, 'data_join', 1) ?? ''), { timeout: 30_000 }).toContain('already-in-control')
    })
  })
})

test('T-E-020 the dashboard marks a tracker deal won; the pipeline\'s open panel gets the change with `through`; its history says "you, through"', async () => {
  test.setTimeout(240_000)
  await installFixture(f, 'tracker-fixture')
  await installFixture(f, 'dashboard-fixture')
  const before = await extensionPanels(f.page)
  const pipeline = (await cateJson<{ item: { id: string } }>(f, f.terminal, 'data', 'new', 'tracker-fixture', 'Enterprise renewals', '--kind', 'pipeline')).item.id
  const pipelinePanel = await newPanel(f.page, before)
  const deal = (await cateJson<{ record: { id: string } }>(f, f.terminal, 'data', 'add', pipeline, 'deal', '--set', 'name=Northwind', '--set', 'value=48000')).record.id
  const contacts = (await cateJson<{ item: { id: string } }>(f, f.terminal, 'data', 'new', 'tracker-fixture', 'Northwind team', '--kind', 'contact-list')).item.id
  const contactsPanel = await newPanel(f.page, [...before, pipelinePanel])
  const person = (await cateJson<{ record: { id: string } }>(f, f.terminal, 'data', 'add', contacts, 'person', '--set', 'name=Ada Park')).record.id
  await panelLoaded(f.app, f.page, pipelinePanel)
  const changesBefore = Number(await inPanel<string>(f.app, f.page, pipelinePanel, 'document.querySelector("[data-last-change]").dataset.changeCount'))

  // The dashboard is a single kind: opening the extension opens its one item.
  await cateJson(f, f.terminal, 'extension', 'open', 'dashboard-fixture')
  const dashboard = await newPanel(f.page, [...before, pipelinePanel, contactsPanel])
  await panelLoaded(f.app, f.page, dashboard)
  expect(await inPanel<string[]>(f.app, f.page, dashboard, 'Array.from(document.querySelectorAll("[data-deal-name]")).map(element => element.textContent)')).toEqual(['Northwind'])
  // The user presses Mark won in the dashboard.
  await pressInPanel(f, dashboard, `[data-win="${deal}"]`)
  await expect.poll(async () => (await panelData(f.app, f.page, dashboard))?.result, { timeout: 15_000 }).toBe('saved')

  // The pipeline's own open panel hears it, as the user's change made through the dashboard.
  await expect.poll(async () => inPanel<string[]>(f.app, f.page, pipelinePanel, 'Array.from(document.querySelectorAll("[data-record-kind=deal]")).map(element => element.textContent)'), { timeout: 15_000 })
    .toEqual(['Northwind (won)'])
  const change = await inPanel<Record<string, string>>(f.app, f.page, pipelinePanel, '({ ...document.querySelector("[data-last-change]").dataset })')
  expect(change).toMatchObject({ byKind: 'user', byThrough: 'dashboard-fixture', changedRecords: deal })
  expect(Number(change.changeCount)).toBe(changesBefore + 1)
  // The pipeline's history names both: the user, and the extension it came through.
  const { entries } = await history(pipeline)
  expect(entries[0]).toMatchObject({ by: { kind: 'user', through: 'dashboard-fixture' }, changes: [{ action: 'edit', record: deal, kind: 'deal', fields: ['name'] }] })
  expect(await runCate(f.page, f.terminal, 'data', 'history', pipeline, '--limit', '1'))
    .toMatch(new RegExp(`^\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}\\s+you, through Dashboard Fixture\\s+edited ${deal}: name$`, 'm'))
  expect(await cateJson(f, f.terminal, 'data', 'read', pipeline, deal)).toMatchObject({ fields: { name: 'Northwind (won)', value: 48000, updatedBy: { kind: 'user', through: 'dashboard-fixture' } } })

  // What the dashboard didn't declare changing is refused, and nothing changes.
  await inPanel(f.app, f.page, dashboard, `window.renamePerson(${JSON.stringify(contacts)}, ${JSON.stringify(person)}).then(() => true)`)
  await expect.poll(async () => (await panelData(f.app, f.page, dashboard))?.result, { timeout: 15_000 }).toBe('not-declared')
  expect(await cateJson(f, f.terminal, 'data', 'read', contacts, person)).toMatchObject({ fields: { name: 'Ada Park' } })
  expect((await history(contacts)).entries.every(entry => entry.by.through === undefined)).toBe(true)
})
