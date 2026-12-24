// Panel Links — a link the user clicks in an extension panel opens what it points at — Phase: none, Panel Links (REQ-001, REQ-003, REQ-004, REQ-005, REQ-006, REQ-008)
// Test Plan: panel-links §4.2
// One app per test (launchExtensionFixture: temp HOME, profile and workspace; closed in afterEach)
// with the links fixture installed and its panel open. The fixture is a link box and an Open
// button: the test writes a link into the box by script (arrange) and presses Open with the real
// pointer, so the panel's call happens during the user's click as it does for a link in a note.
// The panel writes each answer on its root. Web links point at a local HTTP server started by the
// test; the browser panel's address is read through the harness. A file outside the workspace is
// written to the test's own output folder, which is outside the workspace and the temp folder (the
// app always reads the temp folder, so a file there would prove nothing).
import { expect, test } from '@playwright/test'
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import type { BoardMutationResult } from '../src/shared/boards'
import {
  cateJson, extensionPanels, inPanel, installFixture, launchExtensionFixture, newPanel, panelData, panelLoaded, pressInPanel, type ExtensionFixture,
} from './fixtures/extensions'

type LinkAnswer = { ok: true; panelId?: string } | { ok: false; code: string; message?: string }

let f: ExtensionFixture
let links = ''
let server: Server | undefined

test.beforeEach(async () => {
  f = await launchExtensionFixture()
  await installFixture(f, 'links-fixture')
  const before = await extensionPanels(f.page)
  await cateJson(f, f.terminal, 'extension', 'open', 'links-fixture')
  links = await newPanel(f.page, before)
  await panelLoaded(f.app, f.page, links)
})

test.afterEach(async () => {
  await f?.close()
  await new Promise<void>(resolve => server ? server.close(() => resolve()) : resolve())
  server = undefined
})

/** The user clicks a link in the panel: the link goes in the box (arrange), Open is pressed with
 *  the real pointer, and the panel's answer comes back once it has drawn it. */
async function clickLink(href: string): Promise<LinkAnswer> {
  return test.step(`click the link ${href}`, async () => {
    const answered = Number((await panelData(f.app, f.page, links))?.answers ?? 0)
    await inPanel(f.app, f.page, links, `document.querySelector("#href").value = ${JSON.stringify(href)}`)
    await pressInPanel(f, links, '#open')
    await expect.poll(async () => Number((await panelData(f.app, f.page, links))?.answers), { message: 'the panel got an answer' }).toBe(answered + 1)
    return JSON.parse((await panelData(f.app, f.page, links))!.answer) as LinkAnswer
  }, { box: true })
}

const panelsOfType = (type: string) => f.page.evaluate(kind => window.__cateE2E!.panelIdsOfType(kind), type)
const panelHost = (panelId: string) => f.page.locator(`[data-panel-host="${panelId}"]`)
/** Whether two panels' canvas nodes overlap (the harness's node geometry, canvas space). */
const overlap = (a: string, b: string) => f.page.evaluate(([first, second]) => {
  const node = (panelId: string) => window.__cateE2E!.nodes().find(candidate => candidate.panelId === panelId)!
  const [x, y] = [node(first), node(second)]
  return x.origin.x < y.origin.x + y.size.width && x.origin.x + x.size.width > y.origin.x
    && x.origin.y < y.origin.y + y.size.height && x.origin.y + x.size.height > y.origin.y
}, [a, b])

test('T-E-001 a click on a web link opens a new browser panel at that page, beside the panel, with no prompt', async () => {
  // Arrange: a page on a local server.
  server = createServer((_request, response) => { response.writeHead(200, { 'content-type': 'text/html' }); response.end('<title>Pricing</title><h1>Pricing</h1>') })
  await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/pricing`
  expect(await panelsOfType('browser')).toEqual([])

  const first = await test.step('the first click opens a browser panel at the page', async () => {
    const answer = await clickLink(url)
    expect(answer).toEqual({ ok: true, panelId: expect.any(String) })
    const panelId = (answer as { panelId: string }).panelId
    expect(await panelsOfType('browser')).toEqual([panelId])
    await expect.poll(() => f.page.evaluate(id => window.__cateE2E!.browserTabs(id)?.tabs.map(tab => tab.url), panelId)).toEqual([url])
    // Opened straight away: no placement picker or dialog asked first.
    await expect(f.page.locator('[data-ghost-candidate]')).toHaveCount(0)
    await expect(f.page.getByRole('dialog')).toHaveCount(0)
    // Beside the panel the link is in, not over it.
    expect(await overlap(panelId, links)).toBe(false)
    return panelId
  })

  await test.step('a second click opens a second panel', async () => {
    const answer = await clickLink(url)
    expect(answer).toEqual({ ok: true, panelId: expect.any(String) })
    expect((answer as { panelId: string }).panelId).not.toBe(first)
    expect(await panelsOfType('browser')).toHaveLength(2)
  })
})

test('T-E-002 a click on a workspace path opens the file the way the Markdown preview does', async () => {
  // Arrange: a Markdown note and a source file in the workspace.
  mkdirSync(path.join(f.workspace, 'docs')); mkdirSync(path.join(f.workspace, 'src'))
  const notes = path.join(f.workspace, 'docs', 'notes.md'), source = path.join(f.workspace, 'src', 'a.ts')
  writeFileSync(notes, '# Notes\n\nLinks open from panels.\n')
  writeFileSync(source, Array.from({ length: 20 }, (_, index) => `// line ${index + 1}`).join('\n'))
  const panelFor = (file: string) => f.page.evaluate(filePath => window.__cateE2E!.panelForFile(filePath), file)

  const notesPanel = await test.step('a relative path to Markdown opens it in preview', async () => {
    expect(await clickLink('docs/notes.md')).toEqual({ ok: true })
    await expect.poll(() => panelFor(notes)).not.toBeNull()
    const panelId = (await panelFor(notes))!
    await expect(panelHost(panelId).locator('[data-markdown-preview]')).toContainText('Links open from panels.')
    expect(await overlap(panelId, links)).toBe(false)
    return panelId
  })

  await test.step('a path from the workspace root with #L3 opens the file at line 3', async () => {
    expect(await clickLink('/src/a.ts#L3')).toEqual({ ok: true })
    await expect.poll(() => panelFor(source)).not.toBeNull()
    await expect.poll(() => f.page.evaluate(() => window.__cateE2E!.lastEditorReveal()?.line)).toBe(3)
  })

  await test.step('a file that is already open is shown, not opened again', async () => {
    const editors = await panelsOfType('editor')
    expect(await clickLink('docs/notes.md')).toEqual({ ok: true })
    expect(await panelsOfType('editor')).toEqual(editors)
    expect(await panelFor(notes)).toBe(notesPanel)
  })
})

test('T-E-005 a click on a path to a file outside the workspace opens it; a missing one there still answers not-found', async () => {
  // Arrange: a Markdown file outside the workspace, where the app may not read without the click.
  const outside = test.info().outputPath('outside')
  mkdirSync(outside, { recursive: true })
  const theme = path.join(realpathSync(outside), 'theme.md')
  writeFileSync(theme, '# Theme\n\nWritten outside the workspace.\n')
  const panelFor = (file: string) => f.page.evaluate(filePath => window.__cateE2E!.panelForFile(filePath), file)

  await test.step('the click opens the file in preview, beside the panel', async () => {
    expect(await clickLink(theme)).toEqual({ ok: true })
    await expect.poll(() => panelFor(theme)).not.toBeNull()
    const panelId = (await panelFor(theme))!
    await expect(panelHost(panelId).locator('[data-markdown-preview]')).toContainText('Written outside the workspace.')
    expect(await overlap(panelId, links)).toBe(false)
  })

  await test.step('a file that is not there answers not-found and opens nothing', async () => {
    const editors = await panelsOfType('editor')
    expect(await clickLink(path.join(outside, 'missing.md'))).toEqual({ ok: false, code: 'not-found' })
    expect(await panelsOfType('editor')).toEqual(editors)
  })
})

test('T-E-006 a click on a linked folder path opens the outside file in preview', async () => {
  const outside = test.info().outputPath('outside')
  const target = path.join(outside, 'target')
  const alias = path.join(outside, 'alias')
  mkdirSync(target, { recursive: true })
  writeFileSync(path.join(target, 'theme.md'), '# Theme\n\nReached through a linked folder.\n')
  // A Windows junction provides the same directory alias without symlink privileges.
  symlinkSync(realpathSync(target), alias, process.platform === 'win32' ? 'junction' : 'dir')

  expect(await clickLink(path.join(alias, 'theme.md'))).toEqual({ ok: true })
  await expect(f.page.locator('[data-markdown-preview]')).toContainText('Reached through a linked folder.')
})

test('T-E-003 a click on a board-card link shows the board with the card selected; a missing card opens nothing', async () => {
  // Arrange: a board with one card.
  const workspaceId = (await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId()))!
  const board = await f.page.evaluate(id => window.electronAPI.boardOp({ workspaceId: id, operation: 'create', args: { name: 'Launch plan', visibility: 'workspace' } }), workspaceId) as BoardMutationResult
  const card = await f.page.evaluate(({ id, boardId }) => window.electronAPI.boardOp({ workspaceId: id, operation: 'add', args: { board: boardId, title: 'Check pricing' } }),
    { id: workspaceId, boardId: board.board!.id }) as BoardMutationResult
  const boardId = board.board!.id, cardId = card.card!.id

  await test.step('a link to a card that does not exist answers not-found and opens no board', async () => {
    expect(await clickLink(`cooperate:board/${boardId}/crd_000000`)).toEqual({ ok: false, code: 'not-found' })
    expect(await panelsOfType('kanban')).toEqual([])
  })

  await test.step('a link to the card shows the board with that card selected', async () => {
    const answer = await clickLink(`cooperate:board/${boardId}/${cardId}`)
    expect(answer).toEqual({ ok: true, panelId: expect.any(String) })
    const boardPanel = (answer as { panelId: string }).panelId
    expect(await panelsOfType('kanban')).toEqual([boardPanel])
    await expect(panelHost(boardPanel).locator(`[data-card-id="${cardId}"]`)).toHaveAttribute('data-selected', 'true')
  })
})

test('T-E-004 a link is refused without a click, when its file is missing, and when it is not a link, and nothing opens', async () => {
  // Arrange: what the panel tried on load, before anyone clicked.
  const loaded = await panelData(f.app, f.page, links)
  const before = { browser: await panelsOfType('browser'), editor: await panelsOfType('editor') }

  await test.step('a call made without a click answers no-user-action', async () => {
    expect(JSON.parse(loaded!.onLoad)).toEqual({ ok: false, code: 'no-user-action' })
  })

  await test.step('a click on a path with no file answers not-found', async () => {
    expect(await clickLink('docs/missing.md')).toEqual({ ok: false, code: 'not-found' })
  })

  await test.step('a click on a javascript: link answers bad-link', async () => {
    expect(await clickLink('javascript:alert(1)')).toEqual({ ok: false, code: 'bad-link' })
  })

  await test.step('no panel opened for any of them', async () => {
    expect({ browser: await panelsOfType('browser'), editor: await panelsOfType('editor') }).toEqual(before)
  })
})
