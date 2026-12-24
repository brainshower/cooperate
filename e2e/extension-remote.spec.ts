// Extensions — extensions in a remote workspace — Phase 18, stage 3-app-building (REQ-013, REQ-016.2, REQ-017.2, REQ-018.7, REQ-028)
// Test Plan: extensions §4.2.9, §4.3.3, §4.3.4, §4.5.1
// A frontend-only extension's item opens from the host's files, the ⋯ menu leaves out
// Keep in workspace… there, Delete… says whether git can bring the item back, an item of
// an extension with a server shows "works only in local workspaces" (Build Spec C-7), and
// a kept folder that arrives on the host is registered. T-E-045 also measures Build Spec C-7's
// redline in every theme and attaches the values to the report, as DGAP-008's evidence (Test
// Plan §2.5, the dated exception). One app per test (closed in afterEach, which also removes the host folder).
//
// The remote workspace is `openRemoteWorkspace` (fixtures/extensions.ts): the
// app's own connect path to a `cooperate-runtime://` root with a runtime daemon of
// its own. Only the transport is not SSH.
import { test, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  cateJson, clickInPanel, closePanels, extensionPanels, extensionsText as en, frame, installFixture, launchExtensionFixture, newPanel, openRemoteWorkspace, panelLoaded, panelNotes,
  type ExtensionFixture,
} from './fixtures/extensions'
import { focusPanel } from './fixtures/faux-pi'
import { answerNativeMenus, menusShown, pickNextMenuItem } from './fixtures/nativeMenu'
import { makeTestTemp } from '../src/test/testTempFolder'

let f: ExtensionFixture
/** The folder of this machine the remote workspace is on. */
let host = ''
let remote: { id: string; rootPath: string }
/** A board in the workspace's own storage, a board kept in a folder, and a log of the extension with a server (fresh for each test). */
let ownBoard = ''
let keptBoard = ''
let log = ''

const THEMES = ['cooperate-dark', 'cooperate-light', 'dark-warm', 'dark-cold', 'clay-light', 'light-subtle', 'one-light']
const fill = (text: string, values: Record<string, string | number>) => text.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(values[key]))
/** Files in a folder, or 0 when it has not been made yet. */
const filesIn = (folder: string) => existsSync(folder) ? readdirSync(folder).length : 0

test.beforeEach(async () => {
  host = ''
  f = await launchExtensionFixture()
  await answerNativeMenus(f.app)
  await installFixture(f, 'notes-fixture')
  await installFixture(f, 'server-fixture')

  // The items are made in the local workspace, where an agent can make them, and
  // their folders are then put on the host: what a synced or cloned folder is.
  const made = async (extension: string, name: string): Promise<string> => {
    const before = await extensionPanels(f.page)
    const id = (await cateJson<{ item: { id: string } }>(f, f.terminal, 'data', 'new', extension, name)).item.id
    await closePanels(f.page, await newPanel(f.page, before))
    return id
  }
  ownBoard = await made('notes-fixture', 'Own board')
  keptBoard = await made('notes-fixture', 'Kept board')
  log = await made('server-fixture', 'Build log')
  await cateJson(f, f.terminal, 'data', 'add', keptBoard, 'note', '--set', 'x=10', '--set', 'y=10', '--body', 'Written before the move to the host')
  const local = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
  expect(await f.page.evaluate(request => window.electronAPI.extensionItemAction(request), { action: 'keep' as const, workspaceId: local, itemId: keptBoard, destination: 'boards/kept-board' }))
    .toEqual({ ok: true, path: 'boards/kept-board' })

  host = realpathSync(makeTestTemp('ext-remote-'))
  cpSync(path.join(f.workspace, '.cooperate', 'extensions'), path.join(host, '.cooperate', 'extensions'), { recursive: true })
  cpSync(path.join(f.workspace, 'boards'), path.join(host, 'boards'), { recursive: true })
  // The host's copy differs from the local one, so what a panel shows says which it read.
  const records = path.join(host, 'boards', 'kept-board', 'records')
  const noteFile = path.join(records, readdirSync(records).find(name => name.endsWith('.md'))!)
  writeFileSync(noteFile, readFileSync(noteFile, 'utf8').replace('Written before the move to the host', 'Read from the host'))
  execFileSync('git', ['init', '-q', host])

  remote = await openRemoteWorkspace(f, host)
})

test.afterEach(async () => {
  await f?.close()
  if (host) rmSync(host, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

/** Open an item of the remote workspace as the user's click on a link to it does. */
async function openItem(itemId: string): Promise<string> {
  const before = await extensionPanels(f.page)
  await f.page.evaluate(item => window.__cateE2E!.openExtensionItem(item), itemId)
  return newPanel(f.page, before)
}

/** Press ⋯ in a panel's header and pick an entry of the native menu. Returns the labels the menu showed. */
async function pickFromMenu(panelId: string, id: string | null): Promise<string[]> {
  await focusPanel(f, panelId)
  const shown = (await menusShown(f.app)).length
  if (id) await pickNextMenuItem(f.app, id)
  await f.page.locator(`[data-panel-more="${panelId}"]`).click()
  await expect.poll(async () => (await menusShown(f.app)).length).toBe(shown + 1)
  return (await menusShown(f.app)).at(-1)!.filter(item => item.type !== 'separator').map(item => item.label ?? '')
}

test('T-E-044 in a remote workspace a frontend-only extension\'s item opens from the host\'s files, and what its panel adds is saved on the host', async () => {
  expect(remote.rootPath.endsWith(host)).toBe(true)
  const keptPanel = await openItem(keptBoard)
  expect(await panelLoaded(f.app, f.page, keptPanel)).toMatchObject({ item: keptBoard, itemName: 'Kept board', readOnly: '' })
  await expect(frame(f.page, keptPanel)).toHaveAttribute('data-extension-mode', 'content')
  expect((await panelNotes(f.app, f.page, keptPanel)).map(note => note.text)).toEqual(['Read from the host'])

  const ownPanel = await openItem(ownBoard)
  expect(await panelLoaded(f.app, f.page, ownPanel)).toMatchObject({ item: ownBoard, itemName: 'Own board' })
  const records = path.join(host, '.cooperate', 'extensions', 'notes-fixture', ownBoard, 'records')
  const before = filesIn(records)
  const added = await clickInPanel(f.app, f.page, ownPanel, '[data-add-note]')
  expect(added).toBe(true)
  await expect.poll(() => filesIn(records), { timeout: 15_000 }).toBe(before + 1)
  // Nothing of it was written to the local workspace's copy.
  const localRecords = path.join(f.workspace, '.cooperate', 'extensions', 'notes-fixture', ownBoard, 'records')
  expect(filesIn(localRecords)).toBe(0)
})

test('T-E-046 in a remote workspace the ⋯ menu has no Keep in workspace… or Move…', async () => {
  const ownPanel = await openItem(ownBoard)
  const keptPanel = await openItem(keptBoard)
  expect(await pickFromMenu(ownPanel, null)).toEqual([en.menu.reload, en.menu.rename, en.sources.menu, en.menu.archive, en.menu.delete])
  // An item already kept in a folder has no Move… either.
  expect(await pickFromMenu(keptPanel, null)).toEqual([en.menu.reload, en.menu.rename, en.sources.menu, en.menu.archive, en.menu.delete])
  // The panel still works.
  await expect(frame(f.page, ownPanel)).toHaveAttribute('data-extension-mode', 'content')
})

test('T-E-047 Delete… in a remote workspace says git can bring back an item kept in a folder of a git repository on the host, and that one in the workspace\'s own storage can\'t be brought back', async () => {
  const keptPanel = await openItem(keptBoard)
  const ownPanel = await openItem(ownBoard)
  await pickFromMenu(keptPanel, 'delete')
  const kept = f.page.getByRole('dialog').filter({ hasText: fill(en.dialogs.delete.title, { name: 'Kept board' }) })
  await expect(kept).toBeVisible()
  await expect(kept.locator('[data-extension-delete-text]')).toContainText(fill(en.dialogs.delete.inGit, { folder: 'boards/kept-board' }))
  await expect(kept.locator('[data-extension-delete-text]')).not.toContainText('can\'t be brought back')
  await kept.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(kept).toHaveCount(0)
  expect(existsSync(path.join(host, 'boards', 'kept-board', 'item.yaml'))).toBe(true)

  await pickFromMenu(ownPanel, 'delete')
  const own = f.page.getByRole('dialog').filter({ hasText: fill(en.dialogs.delete.title, { name: 'Own board' }) })
  await expect(own).toBeVisible()
  await expect(own.locator('[data-extension-delete-text]')).toContainText(en.dialogs.delete.ownStorage)
  await own.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(own).toHaveCount(0)
})

test('T-E-045 an item of an extension with a server opens, in a remote workspace, to "<Name> works only in local workspaces." with no line, no ⋯ and no extension content, in every theme', async () => {
  const panel = await openItem(log)
  const shown = frame(f.page, panel)
  await expect(shown).toHaveAttribute('data-extension-mode', 'local-only')
  const state = shown.locator('[data-extension-state="local-only"]')
  await expect(state).toBeVisible()
  await expect(state).toHaveText(fill(en.states.localOnly.title, { name: 'Server Fixture' }))
  // The tab: the extension's icon and the item's name, and no ⋯ (REQ-018.7).
  await expect(shown).toHaveAttribute('aria-label', 'Build log')
  await expect(f.page.locator(`[data-dock-panel-id="${panel}"]`)).toContainText('Build log')
  await expect(f.page.locator(`[data-dock-panel-id="${panel}"] svg`).first()).toBeVisible()
  await expect(f.page.locator(`[data-panel-more="${panel}"]`)).toHaveCount(0)
  // Nothing of the extension is mounted, and nothing is drawn under the title.
  await expect(shown.locator('webview')).toHaveCount(0)
  await expect(shown.locator('[data-extension-band]')).toHaveCount(0)

  // One step per theme, so a failure names its theme.
  for (const theme of THEMES) {
    await test.step(theme, async () => {
      await f.page.evaluate(id => window.__cateE2E!.setTheme(id), theme)
      const measured = await f.page.evaluate(panelId => {
        const token = (property: 'color' | 'backgroundColor', name: string): string => {
          const probe = document.createElement('span')
          probe.style[property] = `var(${name})`
          document.body.appendChild(probe)
          const value = getComputedStyle(probe)[property]
          probe.remove()
          return value
        }
        const body = document.querySelector(`[data-extension-frame="${panelId}"] [data-extension-state="local-only"]`)!
        const title = body.querySelector('p')!
        const bodyStyle = getComputedStyle(body)
        const titleStyle = getComputedStyle(title)
        return {
          children: body.children.length,
          gap: bodyStyle.rowGap, padding: bodyStyle.padding, direction: bodyStyle.flexDirection, align: bodyStyle.alignItems, justify: bodyStyle.justifyContent,
          background: bodyStyle.backgroundColor, surface0: token('backgroundColor', '--surface-0'),
          titleSize: titleStyle.fontSize, titleWeight: titleStyle.fontWeight, titleColor: titleStyle.color, textPrimary: token('color', '--text-primary'),
        }
      }, panel)
      expect(measured, theme).toMatchObject({ children: 1, gap: '14px', padding: '32px', direction: 'column', align: 'center', justify: 'center', titleSize: '14px', titleWeight: '600' })
      expect(measured.background, theme).toBe(measured.surface0)
      expect(measured.titleColor, theme).toBe(measured.textPrimary)
      // The measured values go in the report: DGAP-008's evidence (Extensions Design Gaps).
      await test.info().attach(`local-only ${theme}`, { body: JSON.stringify(measured, null, 2), contentType: 'application/json' })
    })
  }
})

test('T-E-048 a kept item folder that arrives on the host while the remote workspace is open is registered within 5 s, from what the host\'s own watcher reports', async () => {
  const listed = () => f.page.evaluate(workspaceId => window.electronAPI.extensionItems(workspaceId, 'notes-fixture'), remote.id)
  const before = (await listed()).map(item => item.path)
  expect(before).not.toContain('clients/2026/northwind')
  // What a pull or a copy on the host does: the folder and its files appear in an ordinary folder.
  const started = Date.now()
  cpSync(path.join(f.workspace, 'boards', 'kept-board'), path.join(host, 'clients', '2026', 'northwind'), { recursive: true })
  await expect.poll(async () => (await listed()).map(item => item.path), { timeout: 10_000, intervals: [100] }).toContain('clients/2026/northwind')
  expect(Date.now() - started).toBeLessThan(5000)
  const arrived = (await listed()).find(item => item.path === 'clients/2026/northwind')!
  expect(arrived).toMatchObject({ name: 'Kept board', savedIn: 'folder', missing: false })
  // It opens from the host like any other item.
  const panel = await openItem(arrived.id)
  expect(await panelLoaded(f.app, f.page, panel)).toMatchObject({ item: arrived.id, itemName: 'Kept board' })
})
