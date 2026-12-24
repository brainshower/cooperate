// Workspace Chooser on a server — the New workspace step on a server and its folder browser, the can't-open message for a server's workspace, a joined server workspace in the list, Add a server, Sign in again, Forget, a server saved twice by two addresses shown once, and a server that starts while the chooser is open — Phase: 23, sub-phase 4 (REQ-008, REQ-009, REQ-010, REQ-011, REQ-013, REQ-018, REQ-022, REQ-024, REQ-027 to REQ-032)
// Test Plan: remote-works-like-local §4.2.4, §4.5.2, §4.5.8 to §4.5.12
// Two built copies on this machine (fixtures/server-pair.ts `serverPair`): the server copy serves,
// and the joining copy knows it as a saved server: its record (`server-records.json` in the joining
// copy's profile, as Add a server leaves it, with the server's identity) is written in the test,
// reached over the E2E loopback host (`cate-e2e-loopback`, no SSH). The server's folders are real folders under the server copy's
// home. The chooser opens with ⌘N / ⌘O (ControlOrMeta: Ctrl on Linux) in the joining copy's page.
// The server's own list holds the folder the server copy started in and the one its window
// opened in its place (openWorkspaceFolder re-roots that one workspace); a stopped server is the
// server copy quit cleanly. What the server made is read from its folders on disk.
// Add a server and Sign in again meet a made-up server (Test Plan §2.4): a test copy never runs
// OpenSSH, so the real connection steps run over a script the spec sets (`signInScript`: a new or
// changed identity, the password it takes, this computer's key refused), and a server signed in to
// is saved as a real record the chooser reaches over the loopback. A refused key or a changed
// identity when a server is asked is the loopback's `failNext` fault (`authFailed`, `hostChanged`),
// which a sign-in to the made-up server clears, as signing in sets this computer's key there.
// Every password typed is made up, and the copy's files, logs and journal are searched for it
// afterwards (INV-01).
// Windows stay off screen (launchApp).
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Page } from '@playwright/test'
import { test, expect, openWorkspaceFolder, quitCopy, type PairCopy } from './fixtures/server-pair'
import { chooser } from './fixtures/workspace-chooser'
import { connectLoopback } from './fixtures/remote-connection'
import { BRAND } from '../src/shared/brand'
import type { E2eSignInScript } from '../src/shared/serverSignIn'

/** The saved server's name in the chooser: its first address, as typed. */
const SERVER = 'cate-e2e-loopback'
const WORKSPACE_FILE = path.join(BRAND.pinned.projectDirName, 'workspace.json')

/** The joining copy has the server copy as a saved server, as Add a server leaves it: with the
 *  server's identity (its serve folder's `server-id`), which the sign-in learned. */
function saveServer(server: PairCopy, joining: PairCopy): void {
  const serverId = readFileSync(path.join(server.serveRoot, 'server-id'), 'utf8').trim()
  writeFileSync(path.join(joining.userData, 'server-records.json'), JSON.stringify({
    converted: true,
    records: [{ id: 'srv-e2e', serverId, user: 'e2e', addresses: [{ host: SERVER }], signIn: {}, runtimeIds: [] }],
  }))
}

/** The made-up server the joining copy's Add a server and Sign in again meet next. */
async function scriptSignIn(copy: PairCopy, script: E2eSignInScript): Promise<void> {
  expect(await copy.page.evaluate(next => window.electronAPI.runtimeE2eFault({ action: 'signInScript', script: next }), script)).toEqual({ ok: true })
}

/** From now on the saved server refuses this computer's key (`authFailed`) or shows another
 *  identity (`hostChanged`), until a sign-in to the made-up server sets it right. */
async function failEveryAsk(copy: PairCopy, as: 'authFailed' | 'hostChanged'): Promise<void> {
  expect(await copy.page.evaluate(how => window.electronAPI.runtimeE2eFault({ action: 'failNext', runtimeId: 'srv-e2e', as: how }), as)).toEqual({ ok: true })
}

/** Every file under `root` (the copy's profile, home, logs and journal) that holds `secret`. */
function filesHolding(root: string, secret: string): string[] {
  const found: string[] = []
  const walk = (folder: string) => {
    for (const name of readdirSync(folder)) {
      const file = path.join(folder, name)
      const info = statSync(file, { throwIfNoEntry: false })
      if (info?.isDirectory()) walk(file)
      else if (info?.isFile() && info.size < 64 * 1024 * 1024 && readFileSync(file).includes(secret)) found.push(file)
    }
  }
  walk(root)
  return found
}

/** A folder on the server, made, by its path. */
function serverFolder(server: PairCopy, ...parts: string[]): string {
  const folder = path.join(server.home, ...parts)
  mkdirSync(folder, { recursive: true })
  return folder
}

const step = (page: Page) => page.locator('[data-chooser-step="new-workspace"]')
/** One of the chooser's steps, by its `data-chooser-step`. */
const chooserStep = (page: Page, id: string) => page.locator(`[data-chooser-step="${id}"]`)
const serverHeading = (page: Page) => page.locator('[data-chooser-group]').filter({ hasText: SERVER })
/** The Where menu's entries (radio items: the current place is checked). */
const whereItems = (page: Page) => page.locator('[data-chooser-menu="where"] [role^="menuitem"]')
const browser = (page: Page) => page.locator('[data-chooser-step="folder-browser"]')
// The folder row's name span: the browser's row carries no name attribute (ServerFolderBrowser.tsx), so its
// one `truncate` span is matched by its whole text.
const folderRow = (page: Page, name: string) => browser(page).locator('[data-folder-row]').filter({ has: page.locator('span.truncate', { hasText: new RegExp(`^${name}$`) }) })

/** ⌘N, then the server picked from the Where menu. */
async function newWorkspaceOnServer(page: Page): Promise<void> {
  await test.step('⌘N and the server picked in Where', async () => {
    await page.keyboard.press('ControlOrMeta+n')
    await step(page).locator('[data-chooser-where]').click()
    await whereItems(page).filter({ hasText: SERVER }).click()
    await expect(step(page).locator('[data-chooser-where]')).toHaveText(SERVER)
  }, { box: true })
}

test('T-E-23.4.17 New workspace on a server: Where lists it, Choose… browses its folders, New Folder, and Create workspace makes it there; a folder holding one says Open workspace', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const { server, joining } = serverPair
  // Arrange: on the server, projects/ holding a workspace in existing/; the joining copy knows the server.
  const projects = serverFolder(server, 'projects')
  const existing = serverFolder(server, 'projects', 'existing')
  serverFolder(server, 'projects', 'existing', BRAND.pinned.projectDirName)
  writeFileSync(path.join(existing, WORKSPACE_FILE), JSON.stringify({ name: 'existing' }))
  saveServer(server, joining)
  const page = joining.page

  await test.step('the Where menu lists This computer and the server', async () => {
    await page.keyboard.press('ControlOrMeta+n')
    await step(page).locator('[data-chooser-where]').click()
    await expect(whereItems(page)).toHaveText(['This computer', SERVER, 'Add a server…'])
    await whereItems(page).filter({ hasText: SERVER }).click()
  })

  await test.step('Choose… opens the server\'s folders at its home; a folder holding a workspace is marked', async () => {
    await step(page).locator('[data-chooser-choose]').click()
    await expect(browser(page).locator('[data-folder-crumb]').last()).toHaveText(path.basename(server.home))
    await folderRow(page, 'projects').dblclick()
    await expect(browser(page).locator('[data-folder-crumb]').last()).toHaveText('projects')
    await expect(folderRow(page, 'existing').locator('[data-folder-workspace]')).toHaveText('Workspace')
  })

  await test.step('New Folder makes site/ on the server and selects it; Choose puts its full path in the step', async () => {
    await browser(page).locator('[data-folder-new]').click()
    await browser(page).locator('[data-folder-new-name]').fill('site')
    await browser(page).getByRole('button', { name: 'Create', exact: true }).click()
    await expect(folderRow(page, 'site')).toHaveAttribute('aria-selected', 'true')
    expect(existsSync(path.join(projects, 'site'))).toBe(true)
    await browser(page).locator('[data-folder-choose]').click()
    await expect(step(page).locator('[data-chooser-folder]')).toHaveText(path.join(projects, 'site'))
  })

  // Act: Create workspace.
  await step(page).locator('[data-chooser-create]').click()

  // Assert: the workspace is made in the server's folder and opens in this window, joined to the server.
  await expect(step(page)).toHaveCount(0)
  await expect.poll(() => existsSync(path.join(projects, 'site', WORKSPACE_FILE)), { message: 'the server made the workspace', timeout: 15_000 }).toBe(true)
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.workspaceList().find(item => item.name === 'site')?.rootPath ?? null), { timeout: 30_000 })
    .toMatch(new RegExp(`^${BRAND.pinned.runtimeLocatorScheme}://[^/]+${path.join(projects, 'site').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`))

  await test.step('a folder that holds a workspace: the step says so and offers Open workspace', async () => {
    await newWorkspaceOnServer(page)
    await step(page).locator('[data-chooser-choose]').click()
    await folderRow(page, 'projects').dblclick()
    await folderRow(page, 'existing').click()
    await browser(page).locator('[data-folder-choose]').click()
    await expect(step(page).getByRole('status')).toHaveText('This folder already has a workspace.')
    await expect(step(page).locator('[data-chooser-create]')).toHaveText('Open workspace')
  })
})

test('T-E-23.4.29 a server workspace joined in this window is in the history while open, and listed once, in "Open now", as the server\'s, and not again under its server', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const { server, joining } = serverPair
  const page = joining.page
  // Arrange: the joining copy joins a folder of the server copy, as the Connect form does
  // (connectLoopback): the workspace takes its folder after the window took it, and the join
  // saves the server. The server's own list then holds that folder.
  const folder = serverFolder(server, 'joined-site')
  const { workspaceId } = await connectLoopback(page, folder)
  const joinedRoot = await page.evaluate(id => window.__cateE2E!.workspaceList().find(item => item.id === id)!.rootPath, workspaceId)
  const joinedName = await page.evaluate(id => window.__cateE2E!.workspaceList().find(item => item.id === id)!.name, workspaceId)

  // Assert: while it is open, the joined workspace is in this computer's history, as a server
  // workspace under the name this window gives it (REQ-024 AC1).
  await expect.poll(() => page.evaluate(root => window.electronAPI.chooserData()
    .then(data => data.history.filter(entry => entry.rootPath === root).map(entry => ({ name: entry.name, server: entry.connection?.kind }))), joinedRoot), { timeout: 15_000 })
    .toEqual([{ name: joinedName, server: 'server' }])

  // The chooser asks the server for its list each time it opens; it lists what main holds
  // when it opens. Opened once, it is closed when main holds the joined folder in the
  // server's list, so the next opening reads a list newer than the join.
  await page.keyboard.press('ControlOrMeta+o')
  await expect(chooser(page).card).toBeVisible()
  await expect.poll(() => page.evaluate(() => window.electronAPI.chooserData()
    .then(data => data.servers.some(item => item.workspaces.some(workspace => workspace.folder.endsWith('/joined-site'))))), { timeout: 15_000 }).toBe(true)
  await page.keyboard.press('Escape')
  await expect(chooser(page).card).toHaveCount(0)

  // Act: the chooser, mid-session.
  await page.keyboard.press('ControlOrMeta+o')

  // Assert: the server's group shows its list (its start folder: the positive signal before
  // any absence); the joined workspace is one row, in "Open now", marked with the server's
  // name, and its server's group leaves it out.
  const group = (id: string) => page.locator('[role="group"]').filter({ has: page.locator(`[data-chooser-group="${id}"]`) })
  await expect(page.locator('[role="group"]').filter({ has: serverHeading(page) }).locator('[data-chooser-row]')).not.toHaveCount(0)
  // Every row of the joined folder, by the row's key (its root, or its server and folder).
  const joined = page.locator('[data-chooser-row][data-row-key$="/joined-site"]')
  await expect(joined).toHaveCount(1)
  await expect(group('open-now').locator('[data-row-key$="/joined-site"]')).toHaveCount(1)
  // The row shows the workspace's name (REQ-022 AC2), as its history entry has it.
  await expect(joined.locator('[data-chooser-row-name]')).toHaveText(joinedName)
  await expect(joined).toHaveAttribute('data-chooser-row-open', '')
  await expect(joined).toHaveAttribute('data-row-kind', 'server')
  await expect(joined.locator('[data-chooser-server-marker]')).toHaveText(SERVER)
})

test('T-E-23.4.23 a server workspace that can\'t open: its folder gone says so with the server\'s name; the server stopped gives the connection\'s own message', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const { server, joining } = serverPair
  // Arrange: the server's list has the folder it started in and site/, which its window then
  // opened in its place; the start folder, no longer open there, is then deleted on the server.
  const start = await server.page.evaluate(() => window.__cateE2E!.workspaceList()[0]!.rootPath)
  const site = serverFolder(server, 'site')
  await openWorkspaceFolder(server, site)
  rmSync(start, { recursive: true })
  saveServer(server, joining)
  const page = joining.page
  const list = chooser(page)
  const serverRow = (name: string) => list.rows.and(page.locator('[data-row-kind="server"]')).filter({ has: page.locator('[data-chooser-row-name]', { hasText: new RegExp(`^${name}$`) }) })
  const message = page.locator('[data-cant-open]')

  await test.step('the gone folder: the message names it and the server, with Remove from list', async () => {
    await page.keyboard.press('ControlOrMeta+o')
    await serverRow('Workspace').click()
    await list.openButton.click()
    await expect(message.getByRole('heading')).toHaveText('Can\'t open Workspace')
    await expect(message).toContainText(`The folder ${start} wasn't found on ${SERVER}.`)
    await expect(message.getByRole('button')).toHaveText(['Remove from list', 'Close'])
    await message.locator('[data-cant-open-close]').click()
    await expect(message).toHaveCount(0)
  })

  // Arrange: the server stops.
  await quitCopy(server)

  // Act: open site/ from the server's group.
  await page.keyboard.press('ControlOrMeta+o')
  await serverRow('site').click()
  await list.openButton.click()

  // Assert: the message is the connection's own, not the folder-gone one, and nothing opened.
  await expect(message.getByRole('heading')).toHaveText('Can\'t open site', { timeout: 30_000 })
  const reason = message.locator('[data-cant-open-reason]')
  // The connection's own words (the join's not-running line), not the chooser's general line.
  await expect(reason).toHaveText(`CoOperate isn't running on "${SERVER}"`)
  expect(await page.evaluate(() => window.__cateE2E!.workspaceList().filter(item => item.rootPath.includes('://')))).toEqual([])
})

// Made-up passwords, never a real one (INV-08); each test searches the copy for its own.
const PASSWORD = 'made-up-pass-7391'

test('T-E-23.4.18 a saved server whose key stopped working, chosen in Where: Sign in again shows, and after it the step returns with that server chosen', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const { server, joining } = serverPair
  // Arrange: the joining copy knows the server; this computer's key is refused there, once.
  serverFolder(server, 'projects')
  saveServer(server, joining)
  const page = joining.page
  await scriptSignIn(joining, { computerKey: 'refused', password: PASSWORD })
  await failEveryAsk(joining, 'authFailed')

  // Act: choose the server in Where.
  await page.keyboard.press('ControlOrMeta+n')
  await step(page).locator('[data-chooser-where]').click()
  await whereItems(page).filter({ hasText: SERVER }).click()

  await test.step('Sign in again to the server shows; nothing is asked before it is chosen', async () => {
    const again = chooserStep(page, 'sign-in-again')
    await expect(again.getByRole('heading')).toHaveText(`Sign in again to ${SERVER}`)
    await expect(again).toContainText(`${SERVER} didn't accept this computer's sign-in. It may have been removed on the server.`)
    await expect(page.locator('[data-chooser] input')).toHaveCount(0)
    await again.getByRole('button', { name: 'Sign in again' }).click()
  })

  await test.step('the password, used once', async () => {
    const password = chooserStep(page, 'sign-in-a5').locator('[data-sign-in-password]')
    await expect(password).toBeFocused()
    await password.fill(PASSWORD)
    await chooserStep(page, 'sign-in-a5').getByRole('button', { name: 'Sign in' }).click()
  })

  // Assert: the New workspace step again, with the server chosen, and its folders open.
  await expect(step(page).locator('[data-chooser-where]')).toHaveText(SERVER)
  await step(page).locator('[data-chooser-choose]').click()
  await expect(folderRow(page, 'projects')).toBeVisible()
  expect(filesHolding(joining.root, PASSWORD)).toEqual([])
})

test('T-E-23.4.19 Add a server… from under the list runs its steps and lists the server\'s workspaces under its name; from Where, a server not saved before, it returns to the step with it chosen', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const { server, joining } = serverPair
  // Arrange: the joining copy knows no server; the made-up server is met for the first time and takes a password.
  const site = serverFolder(server, 'site')
  await openWorkspaceFolder(server, site)
  const page = joining.page
  await scriptSignIn(joining, { identity: 'new', password: PASSWORD, setUpMs: 1_500 })
  const list = chooser(page)

  await test.step('Add a server… under the list: the address and account', async () => {
    await page.keyboard.press('ControlOrMeta+o')
    await page.locator('[data-chooser-step="list"]').getByRole('button', { name: 'Add a server…' }).click()
    const address = chooserStep(page, 'add-server-a1')
    await address.locator('[data-add-server-address]').fill(SERVER)
    await address.locator('[data-add-server-account]').fill('e2e')
    await address.getByRole('button', { name: 'Continue' }).click()
  })

  await test.step('the fingerprint, confirmed once', async () => {
    const fingerprint = chooserStep(page, 'add-server-a2')
    await expect(fingerprint).toContainText(`Connecting to ${SERVER} for the first time. Its fingerprint is:`)
    await expect(fingerprint.locator('[data-fingerprint]')).toHaveText(/^SHA256:/)
    await fingerprint.getByRole('button', { name: 'Continue' }).click()
  })

  await test.step('the password, then setting up', async () => {
    const password = chooserStep(page, 'sign-in-a5').locator('[data-sign-in-password]')
    await expect(password).toHaveAttribute('type', 'password')
    await password.fill(PASSWORD)
    await chooserStep(page, 'sign-in-a5').getByRole('button', { name: 'Sign in' }).click()
    await expect(chooserStep(page, 'sign-in-a8')).toContainText(`Setting up this computer on ${SERVER}…`)
  })

  // Assert: back in the list, the server's workspaces under its name.
  await expect(serverHeading(page)).toBeVisible()
  await expect(list.row('site').and(page.locator('[data-row-kind="server"]'))).toBeVisible({ timeout: 30_000 })

  await test.step('the server forgotten, so that Where adds one not saved before', async () => {
    // Re-adding the server just saved would find it in the step's list already; a server new to
    // this computer reaches that list a render after the step returns (A10).
    await serverHeading(page).locator('[data-chooser-server-more]').click()
    await page.locator('[data-chooser-menu] [role^="menuitem"]').filter({ hasText: 'Forget this server…' }).click()
    await chooserStep(page, 'forget-server-f2').getByRole('button', { name: 'Forget' }).click()
    await expect(serverHeading(page)).toHaveCount(0)
  })

  await test.step('from Where: Add a server… runs its steps for the new server', async () => {
    await scriptSignIn(joining, { identity: 'new', password: PASSWORD })
    await page.locator('[data-chooser-step="list"]').getByRole('button', { name: 'New workspace…' }).click()
    await step(page).locator('[data-chooser-where]').click()
    await whereItems(page).filter({ hasText: 'Add a server…' }).click()
    const address = chooserStep(page, 'add-server-a1')
    await address.locator('[data-add-server-address]').fill(SERVER)
    await address.locator('[data-add-server-account]').fill('e2e')
    await address.getByRole('button', { name: 'Continue' }).click()
    await chooserStep(page, 'add-server-a2').getByRole('button', { name: 'Continue' }).click()
    await chooserStep(page, 'sign-in-a5').locator('[data-sign-in-password]').fill(PASSWORD)
    await chooserStep(page, 'sign-in-a5').getByRole('button', { name: 'Sign in' }).click()
  })

  // Assert: back in the New workspace step, with the server just added chosen in Where.
  await expect(step(page).locator('[data-chooser-where]')).toHaveText(SERVER, { timeout: 30_000 })

  expect(filesHolding(joining.root, PASSWORD)).toEqual([])
})

test('T-E-23.4.20 a workspace whose server refused this computer\'s key opens after Sign in again; a changed identity shows the identity step from the list', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const { server, joining } = serverPair
  // Arrange: the server lists site/; the joining copy knows the server, whose next answer refuses this computer's key.
  const site = serverFolder(server, 'site')
  await openWorkspaceFolder(server, site)
  saveServer(server, joining)
  const page = joining.page
  const list = chooser(page)
  const serverRow = (name: string) => list.row(name).and(page.locator('[data-row-kind="server"]'))
  await scriptSignIn(joining, { computerKey: 'refused', password: PASSWORD })

  await test.step('opening site/ from the list asks to sign in again', async () => {
    await page.keyboard.press('ControlOrMeta+o')
    await expect(serverRow('site')).toBeVisible({ timeout: 30_000 })
    await failEveryAsk(joining, 'authFailed')
    await serverRow('site').click()
    await list.openButton.click()
    await chooserStep(page, 'sign-in-again').getByRole('button', { name: 'Sign in again' }).click()
  })

  await test.step('the password, used once', async () => {
    await chooserStep(page, 'sign-in-a5').locator('[data-sign-in-password]').fill(PASSWORD)
    await chooserStep(page, 'sign-in-a5').getByRole('button', { name: 'Sign in' }).click()
  })

  // Assert: the workspace opens, joined to the server, and the chooser is gone.
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.workspaceList().find(item => item.name === 'site')?.rootPath ?? null), { timeout: 30_000 })
    .toMatch(new RegExp(`^${BRAND.pinned.runtimeLocatorScheme}://`))
  await expect(page.locator('[data-chooser]')).toHaveCount(0)
  expect(filesHolding(joining.root, PASSWORD)).toEqual([])

  await test.step('the server\'s identity changed: opening from the list shows the identity step, which never offers to connect', async () => {
    await scriptSignIn(joining, { identity: 'changed' })
    await page.keyboard.press('ControlOrMeta+o')
    await expect(serverRow('Workspace')).toBeVisible({ timeout: 30_000 })
    await failEveryAsk(joining, 'hostChanged')
    await serverRow('Workspace').click()
    await list.openButton.click()
    const changed = chooserStep(page, 'add-server-a3')
    await expect(changed.getByRole('heading')).toHaveText(`${SERVER}'s identity has changed`)
    await expect(changed.getByRole('button', { name: 'Close' })).toBeFocused()
    await expect(changed.getByRole('button', { name: 'Clear the saved identity' })).toBeVisible()
    await expect(changed.getByRole('button', { name: /Continue|Connect|Sign in/ })).toHaveCount(0)
  })
})

test('T-E-23.4.21 Forget the server: its heading and rows leave the list, its record goes, and adding it again needs the steps again', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const { server, joining } = serverPair
  // Arrange: the server lists site/; the joining copy knows the server.
  const site = serverFolder(server, 'site')
  await openWorkspaceFolder(server, site)
  saveServer(server, joining)
  const page = joining.page
  const list = chooser(page)
  /** What the chooser reads of the server: the server workspaces in its history and its cached
   *  list (REQ-018 AC2). The sessions naming it are left to T-U-23.4.27 (workspaceSessions.test.ts,
   *  `sessionsWithout`): the joining copy never quits here, so it has no saved session to forget. */
  const keptOfServer = async () => {
    const data = await page.evaluate(() => window.electronAPI.chooserData())
    return {
      history: data.history.filter(entry => !!entry.connection).length,
      servers: data.servers.length,
    }
  }

  await test.step('site/ opened from the list: it is in this computer\'s history', async () => {
    await page.keyboard.press('ControlOrMeta+o')
    await list.row('site').and(page.locator('[data-row-kind="server"]')).click({ timeout: 30_000 })
    await list.openButton.click()
    await expect.poll(() => page.evaluate(() => window.__cateE2E!.workspaceList().find(item => item.name === 'site')?.rootPath ?? null), { timeout: 30_000 })
      .toMatch(new RegExp(`^${BRAND.pinned.runtimeLocatorScheme}://`))
  })

  await page.keyboard.press('ControlOrMeta+o')
  await expect(list.row('site')).toBeVisible({ timeout: 30_000 })
  expect(await keptOfServer()).toMatchObject({ history: 1, servers: 1 })

  // Act: the heading's … › Forget this server…, then Forget.
  await serverHeading(page).locator('[data-chooser-server-more]').click()
  await page.locator('[data-chooser-menu] [role^="menuitem"]').filter({ hasText: 'Forget this server…' }).click()
  const confirm = chooserStep(page, 'forget-server-f2')
  await expect(confirm.getByRole('heading')).toHaveText(`Forget ${SERVER}?`)
  await confirm.getByRole('button', { name: 'Forget' }).click()

  // Assert: back in the list, nothing of the server; its record is gone from this computer.
  await expect(page.locator('[data-chooser-step="list"]')).toBeVisible()
  await expect(serverHeading(page)).toHaveCount(0)
  await expect(list.row('site')).toHaveCount(0)
  expect(JSON.parse(readFileSync(path.join(joining.userData, 'server-records.json'), 'utf8')).records).toEqual([])
  // Nothing kept of it: the history and cached list name it nowhere, and a fresh chooser shows none of it.
  expect(await keptOfServer()).toEqual({ history: 0, servers: 0 })
  await page.keyboard.press('Escape')
  await expect(page.locator('[data-chooser]')).toHaveCount(0)
  await page.keyboard.press('ControlOrMeta+o')
  await expect(page.locator('[data-chooser-step="list"]')).toBeVisible()
  await expect(page.locator('[data-row-kind="server"]')).toHaveCount(0)
  await expect(serverHeading(page)).toHaveCount(0)

  await test.step('adding it again starts at the fingerprint: nothing of it was kept', async () => {
    await scriptSignIn(joining, { password: PASSWORD })
    await page.locator('[data-chooser-step="list"]').getByRole('button', { name: 'Add a server…' }).click()
    const address = chooserStep(page, 'add-server-a1')
    await address.locator('[data-add-server-address]').fill(SERVER)
    await address.locator('[data-add-server-account]').fill('e2e')
    await address.getByRole('button', { name: 'Continue' }).click()
    await expect(chooserStep(page, 'add-server-a2').locator('[data-fingerprint]')).toBeVisible()
  })
})

test('T-E-23.4.39 a server saved twice, by its name and by another address, shows once in the chooser after its list is asked through the second, with its workspaces', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const { server, joining } = serverPair
  const page = joining.page
  // Arrange: the server lists site/. The joining copy knows it twice, as a computer that added it
  // again by another address does: the record from when it was added (with the server's
  // identity), and one by `localhost` that no hello has reached yet (no identity). Both reach the
  // server copy over the loopback.
  const site = serverFolder(server, 'site')
  await openWorkspaceFolder(server, site)
  const serverId = readFileSync(path.join(server.serveRoot, 'server-id'), 'utf8').trim()
  const recordsFile = path.join(joining.userData, 'server-records.json')
  writeFileSync(recordsFile, JSON.stringify({
    converted: true,
    records: [
      { id: 'srv-e2e', serverId, user: 'e2e', addresses: [{ host: SERVER }], signIn: {}, runtimeIds: [] },
      { id: 'e2e@localhost:22', user: 'e2e', addresses: [{ host: 'localhost' }], signIn: {}, runtimeIds: [] },
    ],
  }))
  const serverGroups = page.locator('[data-chooser-group^="server:"]')

  // Act: the chooser opens, and asks each saved server for its list.
  await page.keyboard.press('ControlOrMeta+o')

  // Assert: the server's list loads (the positive signal first), and the server shows once,
  // under the name it was first added by, with its workspace.
  await expect(chooser(page).row('site').first()).toBeVisible({ timeout: 30_000 })
  await expect(serverGroups).toHaveCount(1, { timeout: 30_000 })
  await expect(serverGroups).toHaveAttribute('data-chooser-group', 'server:srv-e2e')
  await expect(serverHeading(page)).toHaveCount(1)
  await expect(page.locator('[role="group"]').filter({ has: serverHeading(page) }).locator('[data-chooser-row][data-row-key$="/site"]')).toHaveCount(1)
  // One record on this computer: the first one's, with both addresses and the server's identity.
  const records = JSON.parse(readFileSync(recordsFile, 'utf8')).records as Array<{ id: string; serverId?: string; addresses: Array<{ host: string }> }>
  expect(records.map(record => ({ id: record.id, serverId: record.serverId, hosts: record.addresses.map(address => address.host) })))
    .toEqual([{ id: 'srv-e2e', serverId, hosts: [SERVER, 'localhost'] }])
})

test.describe('an open chooser asks again', () => {
  // The joining copy waits a second, not 15, before asking again (CATE_E2E_CHOOSER_RETRY_MS).
  test.use({ joiningEnv: { CATE_E2E_CHOOSER_RETRY_MS: '1000' } })

  test('T-E-23.4.40 a saved server not running when the chooser opens: once it starts, its workspaces show in the open chooser without opening it again', async ({ serverPair }) => {
    test.setTimeout(180_000)
    const { joining } = serverPair
    const page = joining.page
    // Arrange: the server lists site/; the joining copy has it saved, and the server stops.
    const site = serverFolder(serverPair.server, 'site')
    await openWorkspaceFolder(serverPair.server, site)
    saveServer(serverPair.server, joining)
    await quitCopy(serverPair.server)

    // The chooser opens while the server is stopped: its heading shows with nothing under it.
    await page.keyboard.press('ControlOrMeta+o')
    await expect(serverHeading(page)).toHaveCount(1)
    // Main has asked it and has no list for it (the chooser's own ask answers the same way).
    await expect.poll(() => page.evaluate(async () => (await window.electronAPI.chooserRefreshServers()).unloaded), { timeout: 30_000 }).toBe(1)
    await expect(chooser(page).row('site')).toHaveCount(0)

    // Act: the server starts again; the chooser stays open and nothing is pressed.
    await serverPair.relaunchServer()

    // Assert: the server's workspace shows under its heading in the same chooser.
    await expect(page.locator('[role="group"]').filter({ has: serverHeading(page) }).locator('[data-chooser-row][data-row-key$="/site"]')).toHaveCount(1, { timeout: 60_000 })
  })
})
