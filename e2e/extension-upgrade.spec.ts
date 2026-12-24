// Extensions — a data upgrade end to end: boards in an open and a closed workspace — Phase 18, stage 3-app-building, 3a (REQ-034)
// Test Plan: extensions §4.5.7
// The notes fixture is replaced by its format-2 variant, which adds a `due`
// date. A board in the open workspace is upgraded at the replace; a board in a
// workspace that was closed then is upgraded when that workspace opens.
// "Closing" and "opening" a project point the window's workspace at another
// folder and back (`setWorkspaceRoot`), as opening that project does.
// One app per test (extension fixture, closed in afterEach so a failure keeps its evidence).
import { test, expect } from '@playwright/test'
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import path from 'node:path'
import { parse } from 'yaml'
import {
  agentTerminal, cateJson, closePanels, extensionList, extensionPanels, frame, installFixture, installFromTerminal, launchExtensionFixture, newPanel, panelLoaded, panelNotes,
  writeFixtureExtension, type ExtensionFixture,
} from './fixtures/extensions'
import { makeTestTemp } from '../src/test/testTempFolder'

let f: ExtensionFixture
let second = ''

test.beforeEach(async () => { f = await launchExtensionFixture() })

test.afterEach(async () => {
  await f?.close()
  if (second) rmSync(second, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  second = ''
})

const NOTES = ['Northwind proposes a 12% uplift', 'Ask about multi-year pricing']
const itemFile = (workspace: string, item: string) => path.join(workspace, '.cooperate', 'extensions', 'notes-fixture', item, 'item.yaml')
const formatOf = (workspace: string, item: string): number => (parse(readFileSync(itemFile(workspace, item), 'utf8')) as { formatVersion: number }).formatVersion

/** Point the window's workspace at another project folder, as opening that project does. */
async function openProject(root: string): Promise<string> {
  await closePanels(f.page, ...(await extensionPanels(f.page)))
  const opened = f.page.evaluate(folder => window.__cateE2E!.setWorkspaceRoot(folder), root)
  await f.page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 10_000 }).catch(() => undefined)
  expect(await opened).toBe(true)
  await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.workspaceList().map(workspace => workspace.rootPath))).toContain(root)
  return agentTerminal(f, undefined, { x: 80, y: 80 })
}

/** A board with two notes, made by the terminal's agent. */
async function makeBoard(terminal: string, name: string): Promise<{ item: string; notes: string[] }> {
  const before = await extensionPanels(f.page)
  const item = (await cateJson<{ item: { id: string } }>(f, terminal, 'data', 'new', 'notes-fixture', name)).item.id
  await closePanels(f.page, await newPanel(f.page, before))
  const notes: string[] = []
  for (const body of NOTES) notes.push((await cateJson<{ record: { id: string } }>(f, terminal, 'data', 'add', item, 'note', '--set', 'x=10', '--set', 'y=10', '--set', 'color=blue', '--body', body)).record.id)
  return { item, notes }
}

test('T-E-016 replacing the notes fixture with its format-2 variant upgrades boards in an open and a closed workspace: their notes are intact and the new field is empty', async () => {
  test.setTimeout(420_000)

  const { closed, open, openPanel, terminal } = await test.step('a board in a project that is then closed, and one with its panel showing in the project that is open', async () => {
    await installFixture(f, 'notes-fixture')
    // A board in the first project, which is then closed…
    const closed = await makeBoard(f.terminal, 'Closed project board')
    expect(formatOf(f.workspace, closed.item)).toBe(1)
    // …and one in the project that is open when the new version arrives, with its panel showing.
    second = realpathSync(makeTestTemp('ext-second-'))
    const terminal = await openProject(second)
    const open = await makeBoard(terminal, 'Open project board')
    const before = await extensionPanels(f.page)
    await cateJson(f, terminal, 'extension', 'open', open.item)
    const openPanel = await newPanel(f.page, before)
    expect((await panelLoaded(f.app, f.page, openPanel)).readOnly).toBe('')
    expect((await panelNotes(f.app, f.page, openPanel)).map(note => note.text).sort()).toEqual([...NOTES].sort())
    return { closed, open, openPanel, terminal }
  })

  await test.step('the agent replaces the extension with the format-2 version: the open project\'s board is upgraded silently, and its new field can be used', async () => {
    // The user approves the agent's replace.
    const folder = writeFixtureExtension(f.home, 'notes-fixture-format-2')
    const replaced = await installFromTerminal(f, folder, terminal)
    expect(replaced).toMatchObject({ status: 'pending', newVersion: 2 })
    expect((await extensionList(f, terminal))[0]).toMatchObject({ id: 'notes-fixture', version: 2 })

    // The open workspace's board is upgraded in the background, silently.
    await expect.poll(() => formatOf(second, open.item), { timeout: 60_000 }).toBe(2)
    const shown = await cateJson<Record<string, any>>(f, terminal, 'data', 'show', open.item)
    expect(shown).toMatchObject({ id: open.item, formatVersion: 2, readOnly: null, counts: { note: 2 }, extension: { version: 2 } })
    const records = (await cateJson<{ records: Array<{ id: string; summary: string; fields: Record<string, unknown> }> }>(f, terminal, 'data', 'records', open.item, '--kind', 'note')).records
    expect(records.map(record => record.id).sort()).toEqual([...open.notes].sort())
    expect(records.map(record => record.summary).sort()).toEqual([...NOTES].sort())
    for (const record of records) {
      expect(record.fields).toMatchObject({ x: 10, y: 10, color: 'blue' })
      expect(record.fields).not.toHaveProperty('due')
    }
    expect((await cateJson<{ entries: Array<{ by: Record<string, string>; changes: Array<{ action: string }> }> }>(f, terminal, 'data', 'history', open.item)).entries[0])
      .toMatchObject({ by: { kind: 'cate', reason: 'upgrade' }, changes: [{ action: 'upgrade' }] })
    // The copy from before the upgrade is kept.
    expect((await cateJson<{ backups: Array<{ formatVersion: number }> }>(f, terminal, 'data', 'backups', open.item)).backups).toEqual([expect.objectContaining({ formatVersion: 1 })])
    // Its open panel still shows the board, with nothing said: no band, no notice.
    await expect(frame(f.page, openPanel)).toHaveAttribute('data-extension-mode', 'content')
    await expect(frame(f.page, openPanel).locator('[data-extension-band]')).toHaveCount(0)
    await expect(f.page.locator('[data-upgrade-failed-notice]')).toHaveCount(0)
    expect((await panelLoaded(f.app, f.page, openPanel)).readOnly).toBe('')
    expect((await panelNotes(f.app, f.page, openPanel)).map(note => `${note.text}|${note.due}`).sort()).toEqual(NOTES.map(text => `${text}|`).sort())
    // The new field is there to use.
    const edited = await cateJson<Record<string, any>>(f, terminal, 'data', 'edit', open.item, open.notes[0], '--set', 'due=2026-12-01')
    expect(edited.changed).toEqual(['due'])
    await expect.poll(async () => (await panelNotes(f.app, f.page, openPanel)).find(note => note.id === open.notes[0])?.due, { timeout: 15_000 }).toBe('2026-12-01')
  })

  await test.step('the closed project\'s board is upgraded only when that project opens again', async () => {
    // The closed project's board was not touched while it was closed…
    expect(formatOf(f.workspace, closed.item)).toBe(1)
    // …and is upgraded when the project opens again.
    const back = await openProject(f.workspace)
    await expect.poll(() => formatOf(f.workspace, closed.item), { timeout: 60_000 }).toBe(2)
    const panels = await extensionPanels(f.page)
    await cateJson(f, back, 'extension', 'open', closed.item)
    const closedPanel = await newPanel(f.page, panels)
    expect(await panelLoaded(f.app, f.page, closedPanel)).toMatchObject({ item: closed.item, itemName: 'Closed project board', readOnly: '' })
    expect((await panelNotes(f.app, f.page, closedPanel)).map(note => `${note.id}|${note.text}|${note.color}|${note.due}`).sort())
      .toEqual(closed.notes.map((id, index) => `${id}|${NOTES[index]}|blue|`).sort())
    await expect(frame(f.page, closedPanel).locator('[data-extension-band]')).toHaveCount(0)
    expect(await cateJson(f, back, 'data', 'show', closed.item)).toMatchObject({ formatVersion: 2, readOnly: null, counts: { note: 2 } })
    expect(readdirSync(path.join(path.dirname(itemFile(f.workspace, closed.item)), 'records')).sort()).toEqual(closed.notes.map(id => `${id}.md`).sort())
    expect((await cateJson<{ backups: unknown[] }>(f, back, 'data', 'backups', closed.item)).backups).toHaveLength(1)
  })
})
