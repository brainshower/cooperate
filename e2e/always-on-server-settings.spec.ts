// Always-on server — settings on the server and each computer — Phase 23.2 (REQ-026, REQ-022), Phase 24a (REQ-036, REQ-037, REQ-040, REQ-041), Phase 24b (REQ-063, REQ-064), Phase 23 sub-phase 4 (REQ-037, REQ-038)
// Test Plans: always-on-server §4.7.1, optimization-capture §4.10.0, remote-works-like-local §4.6.1
// The server copy and a joining copy (fixtures/server-pair.ts `serverPair`: each copy its
// own profile, home, serve folder and runtime install under one temporary root). The
// joining copy joins the server copy's workspace folder over the loopback join channel
// (fixtures/remote-connection.ts `connectLoopback`), so the joined workspace is in front
// of its window. Each copy is a computer named by its CATE_E2E_COMPUTER_NAME ("Server
// Copy", "Joining Copy"), and the marks name the server so. Before the join each copy's
// own theme is set through `electronAPI.settingsSet` (what a change in Settings ends
// in); the S change is the web search provider (the default model's picker lists no
// model in a copy with no sign-ins, so its row's mark is read but it isn't changed); after it, Global Settings is opened with the e2e
// hook `openSettings` and changed by clicks, as a person does. Which theme a window
// shows is its `data-theme` (dark / light, set by the theme manager); what each copy
// saved is read back with `settingsGetAll`, its own settings.json. The second test
// edits the server's settings.json in Advanced › Settings file on the joining copy
// (GAP-B5, GAP-B6: on that screen, saved through the server's settings service) by
// filling its text box, as a person types. The third joins a folder the server copy
// hasn't opened, so the joining copy is asked whether it trusts it (REQ-026 AC5); the
// trusted lists are read back with `projectTrustGet` (each copy's trusted-projects.json).
// Then the joining copy quits, the server window closes the folder's workspace and opens
// the folder into a workspace with no folder (the e2e hooks `removeWorkspace`,
// `addWorkspace`, `setWorkspaceRoot`), so the open goes through its trust gate.
// The fourth (REQ-022 AC1, Parked 27 A) saves a layout in the joining copy's Saved
// Layouts dialog (opened from the sidebar's Settings menu, named by typing, as a person
// does) and has the server window save one through `electronAPI.layoutSave` (what its
// own dialog ends in); each copy's own list is read back with `layoutList()` with no
// workspace (its own layouts.json).
// The fifth (configuration-ownership.md Q-3) adds a web search key in the joining copy's
// Settings › External tools by typing it, as a person does. Both copies' key check is
// stubbed in their main process (no real provider is asked); their secure storage is the
// stand-in every test copy loads (fixtures/secure-storage-stand-in.cjs: no keychain is
// used, a secret is kept as a marked base64). Each copy's own search-api-keys.json is then
// read back, and every file of the joining copy's profile and home is searched for the key
// as typed and in its stored forms.
// Phase 24 verifies both journals in disposable homes. A scripted chat on the
// server provides a saved session for a flag written from the joining copy. A second
// scripted chat runs the real `cooperate dev journal summary` on a synthetic journal
// (scripts/harness-journal-fixture.mjs) in the server's runtime: its approval card is
// answered on the joining copy (REQ-064 AC7). With the joining copy's own capture then
// off, the flag chord is pressed in two panels of the joined workspace, and each flag
// lands in the server's journal:
// - a browser panel: on a joining copy it is the server page's picture, a part of the
//   joining window's own page (no guest page here), so the chord is Playwright's keyboard
//   on the focused picture, as T-E-23.2.25 types into it; the page is served by the test
//   on loopback;
// - an extension panel: the server fixture (fixtures/server-extensions.ts), installed on
//   the server copy before the join; on the joining copy it is a real guest page, so
//   after a real pointer press in it (`pressInPanel`) the chord is a key press sent to
//   that guest (fixtures/context.ts `pressInGuest`), where main's guest key catcher hears
//   it (GAP-034).
// Then a person's terminal of the joined workspace on the joining copy (a plain shell the
// joining copy starts on the server copy's back end, as in T-E-23.2.34) runs the real
// `cooperate dev journal summary` with no folder named (REQ-063 AC8): its JSONL output,
// redirected to a file, names the server's journal only, and the joining copy's journal
// folder is byte-identical before and after.
// T-E-23.4.27 (Remote Works Like Local REQ-037, REQ-038) gives the server copy, before the
// join, a wallpaper and a saved sign-in of its own: a made-up PNG in its own
// canvas-backgrounds folder named in the workspace's .cooperate/workspace-config.json, and a
// made-up Chrome export imported through its main's open dialog (stubbed to the test's
// file) by `browserCredentialImportFile`. The joining copy's Workspace Settings › Appearance
// (e2e hook `openSettings`) and a browser tab on the browser's Password manager page (where
// saved website sign-ins are kept; hook `createBrowser`) must show those, each marked
// "On {server}", while the joining copy's own store and folders stay empty (the sign-ins tell the
// two stores apart; the wallpaper's file is on this one computer, so which copy reads it is left
// to T-U-23.4.31). The agent's file access (REQ-040) has no screen in Settings (REQ-040 AC1,
// Matt, 2026-12-15), so it is not part of this test: T-U-23.4.34 proves it.
// Windows stay hidden.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { readdir, readFile } from 'node:fs/promises'
import { BRAND } from '../src/shared/brand'
import { installFauxResponder, openFauxGate, startPiPanel } from './fixtures/faux-pi'
import { closeApp, seedTerminal } from './fixtures/electron-app'
import { cate, readyTerminal, runInCateTerminal } from './fixtures/workspace-cli-terminal'
import { pressInGuest, type Chord } from './fixtures/context'
import { activePanelId } from './fixtures/context-app'
import { frame, pressInPanel, type ExtensionFixture } from './fixtures/extensions'
import { SERVER_LABEL, connectLoopback, startConnect } from './fixtures/remote-connection'
import { installServerFixture, openFixturePanel } from './fixtures/server-extensions'
import { test, expect, openWorkspaceFolder, launchServerPair, quitCopy, COMPUTER_NAMES, type PairCopy } from './fixtures/server-pair'

const SERVER = COMPUTER_NAMES.server
/** How the secure-storage stand-in every test copy loads keeps a secret (fixtures/secure-storage-stand-in.cjs). */
const STAND_IN_PREFIX = 'cooperate-stand-in:'
/** A made-up 1×1 PNG, the server copy's wallpaper in T-E-23.4.27. */
const ONE_PIXEL_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
/** The default flag chord (⌃⇧⌘E on macOS, Ctrl+Alt+Shift+E on Linux), on the window's keyboard. */
const FLAG_KEYS = process.platform === 'darwin' ? 'Meta+Control+Shift+e' : 'Control+Alt+Shift+e'
/** The same chord, as a key press sent to a guest page. */
const GUEST_FLAG_CHORD: Chord = process.platform === 'darwin'
  ? { key: 'e', modifiers: ['meta', 'control', 'shift'] }
  : { key: 'e', modifiers: ['control', 'alt', 'shift'] }

/** The address of an extension panel's guest page (its webview's web contents), for `pressInGuest`. */
async function guestUrlOf(copy: PairCopy, panelId: string): Promise<string> {
  const id = await frame(copy.page, panelId).locator('webview')
    .evaluate(webview => (webview as HTMLElement & { getWebContentsId(): number }).getWebContentsId())
  return copy.app.evaluate(({ webContents }, contentsId) => webContents.fromId(contentsId)!.getURL(), id)
}

test('T-E-23.2.24 joined, the web search provider changed on the joining copy is the server\'s, and a theme picked there stays that computer\'s override, the server window keeping its own; the rows say which', async ({ serverPair }) => {
  test.setTimeout(150_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const joinedTheme = () => joining.page.evaluate(() => document.documentElement.dataset.theme)

  await test.step('each copy has its own theme; the joining copy joins', async () => {
    await server.page.evaluate(() => window.electronAPI.settingsSet('activeThemeId', 'cooperate-dark'))
    await joining.page.evaluate(() => window.electronAPI.settingsSet('activeThemeId', 'cooperate-light'))
    await openWorkspaceFolder(server, workspace)
    await connectLoopback(joining.page, workspace)
    await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
  })

  await test.step('with the joined workspace in front, the joining window shows the server\'s theme', async () => {
    await expect.poll(joinedTheme, { message: 'the joining window shows the server\'s dark theme', timeout: 15_000 }).toBe('dark')
  })

  await test.step('Settings › AI marks the default model and the web search provider as the server\'s, showing the server\'s; choosing Brave Search there saves it on the server only', async () => {
    await joining.page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'ai' }))
    await expect(joining.page.locator('[data-anchor="default-model"] [data-side-mark]')).toHaveText(`On ${SERVER}`)
    await expect(joining.page.locator('[data-anchor="collapse-finished-work"] [data-side-mark]')).toHaveText(`Same as ${SERVER}`)
    const provider = joining.page.locator('[data-anchor="web-search-provider"]')
    await expect(provider.locator('[data-side-mark]')).toHaveText(`On ${SERVER}`)
    await provider.getByRole('radio', { name: 'Brave Search' }).click()
    await expect.poll(() => server.page.evaluate(async () => (await window.electronAPI.settingsGetAll()).searchProvider), { message: 'the server saved the web search provider', timeout: 10_000 }).toBe('brave')
    await expect(provider.getByRole('radio', { name: 'Brave Search' })).toHaveAttribute('aria-checked', 'true')
    // Never saved as this computer's own.
    expect(await joining.page.evaluate(async () => (await window.electronAPI.settingsGetAll()).searchProvider)).toBe('firecrawl')
  })

  await test.step('Settings › Appearance: picking the light theme on the joining copy is an override there; the server window stays dark', async () => {
    await joining.page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'appearance' }))
    const title = joining.page.locator('[data-theme-title]')
    await expect(title.locator('[data-side-mark]')).toHaveText(`Same as ${SERVER}`)
    await joining.page.locator('[role="button"][aria-pressed]').filter({ hasText: 'CoOperate Light' }).first().click()
    await expect.poll(joinedTheme, { message: 'the joining window turned light', timeout: 5_000 }).toBe('light')
    await expect(title.locator('[data-side-mark]')).toHaveText('Only on this computer')
    expect(await server.page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark')
    expect(await server.page.evaluate(async () => (await window.electronAPI.settingsGetAll()).activeThemeId)).toBe('cooperate-dark')
  })

  await test.step('"Use the server\'s" drops the override: the joining window is dark again and the row says so', async () => {
    const title = joining.page.locator('[data-theme-title]')
    await title.getByRole('button', { name: `Use ${SERVER}'s` }).click()
    await expect.poll(joinedTheme, { message: 'the joining window shows the server\'s theme again', timeout: 5_000 }).toBe('dark')
    await expect(title.locator('[data-side-mark]')).toHaveText(`Same as ${SERVER}`)
  })
})

test('T-E-23.4.27 joined, the workspace\'s wallpaper and the browser\'s saved sign-ins are marked as the server\'s, and the screen in control may change the wallpaper', async ({ serverPair }) => {
  test.setTimeout(150_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const wallpaper = path.join(server.userData, 'canvas-backgrounds', 'server-dawn.png')

  await test.step('the server copy has a wallpaper for the workspace and a saved sign-in of its own; the joining copy joins', async () => {
    // Each copy's secure storage is the stand-in launchApp loads, so nothing below asks the
    // system's keychain (its backend name is read without asking it).
    for (const copy of [server, joining]) {
      // (macOS's own safeStorage has no backend name to give.)
      expect(await copy.app.evaluate(({ safeStorage }) => typeof safeStorage.getSelectedStorageBackend === 'function' ? safeStorage.getSelectedStorageBackend() : 'none')).toBe('stand_in')
    }
    mkdirSync(path.dirname(wallpaper), { recursive: true })
    writeFileSync(wallpaper, Buffer.from(ONE_PIXEL_PNG, 'base64'))
    mkdirSync(path.join(workspace, '.cooperate'), { recursive: true })
    writeFileSync(path.join(workspace, '.cooperate', 'workspace-config.json'), JSON.stringify({ version: 1, appearance: { backgroundImage: wallpaper } }))
    const exported = path.join(server.root, 'server-passwords.csv')
    writeFileSync(exported, 'name,url,username,password\nserver-only,https://server-only.example,sam@example.test,made-up-password\n')
    await server.app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] })
    }, exported)
    expect(await server.page.evaluate(() => window.electronAPI.browserCredentialImportFile())).toMatchObject({ canceled: false, imported: 1 })
    await openWorkspaceFolder(server, workspace)
  })

  const { workspaceId } = await connectLoopback(joining.page, workspace)
  await server.page.getByRole('button', { name: 'Leave it as it is' }).click()

  await test.step('Workspace Settings › Appearance shows the server\'s wallpaper, marked "On {server}", its choices open to the screen in control', async () => {
    await joining.page.evaluate(id => window.__cateE2E!.openSettings({ screen: 'workspace', workspaceId: id, section: 'appearance' }), workspaceId)
    const row = joining.page.locator('[data-anchor="background-image"]')
    await expect(row.locator('[data-side-mark="server"]')).toHaveText(`On ${SERVER}`, { timeout: 15_000 })
    // The chosen tile is the server's image, drawn, and nothing of it was copied to the joining copy. Both
    // copies run on one computer, so either could open the image's path: which one reads it is T-U-23.4.31's.
    const chosen = row.getByRole('button', { name: 'server-dawn.png', pressed: true })
    await expect(chosen).toBeVisible()
    await expect.poll(() => chosen.locator('span').first().evaluate(tile => (tile as HTMLElement).style.backgroundImage),
      { message: 'the server\'s image is drawn on its tile', timeout: 10_000 }).toContain('data:image/png')
    expect(existsSync(path.join(joining.userData, 'canvas-backgrounds'))).toBe(false)
    await expect(row.getByRole('button', { name: 'Choose image…' })).toBeEnabled()
    await expect(row.locator('[data-served-change-at]')).toHaveCount(0)
  })

  await test.step('the browser\'s Password manager page lists the server\'s saved sign-in, marked "On {server}"; the joining copy keeps none', async () => {
    await joining.page.evaluate(() => window.__cateE2E!.closeSettings())
    await joining.page.evaluate(() => window.__cateE2E!.createBrowser({ x: 160, y: 160 }, 'chrome://password-manager/passwords'))
    const heading = joining.page.getByRole('heading', { name: 'Password manager' })
    await expect(heading).toBeVisible({ timeout: 15_000 })
    // The mark sits beside the page's heading, in its title row (the heading's parent).
    await expect(heading.locator('xpath=..').locator('[data-side-mark="server"]')).toHaveText(`On ${SERVER}`)
    await expect(joining.page.getByText('server-only.example', { exact: true })).toBeVisible({ timeout: 10_000 })
    await expect(joining.page.getByText('sam@example.test', { exact: true })).toBeVisible()
    // This computer's own store (no workspace named) has nothing: the list shown is the server's.
    expect(await joining.page.evaluate(() => window.electronAPI.browserCredentialList())).toEqual([])
    expect(await joining.page.evaluate(id => window.__cateE2E!.runtimePhase(id), workspaceId)).toBe('connected')
  })
})

test('T-E-23.2.42 joined, the server\'s settings.json saved on the joining copy changes its S keys on the server only; its server switch stays, and one line says so', async ({ serverPair }) => {
  test.setTimeout(150_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const serverSettings = () => server.page.evaluate(() => window.electronAPI.settingsGetAll())

  await test.step('the joining copy joins the server copy\'s workspace', async () => {
    await openWorkspaceFolder(server, workspace)
    await connectLoopback(joining.page, workspace)
    await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
  })

  const editor = joining.page.locator('[data-server-settings-text]')

  await test.step('Advanced › Open the server\'s settings.json opens its file in Settings on this screen', async () => {
    await joining.page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'advanced' }))
    await joining.page.locator('[data-open-server-json]').click()
    await expect(editor).toContainText('"acceptConnections": true')
  })

  await test.step('an edit of the homepage (S) and the server switch (the server\'s own) is saved: the homepage changes on the server, the switch doesn\'t', async () => {
    const text = await editor.inputValue()
    const edited = JSON.parse(text) as Record<string, unknown>
    edited.browserHomepage = 'https://edited.example/'
    edited.acceptConnections = false
    await editor.fill(JSON.stringify(edited, null, 2))
    await joining.page.locator('[data-server-settings-save]').click()
    await expect(joining.page.locator('[data-server-settings-line]')).toHaveText(`Not changed: acceptConnections. They're set only at ${SERVER} itself.`)
    await expect.poll(async () => (await serverSettings()).browserHomepage, { message: 'the server saved the homepage', timeout: 10_000 }).toBe('https://edited.example/')
    expect((await serverSettings()).acceptConnections).toBe(true)
    // Never this computer's own.
    expect(await joining.page.evaluate(async () => (await window.electronAPI.settingsGetAll()).browserHomepage)).not.toBe('https://edited.example/')
  })
})

test('T-E-23.2.31 "do you trust this folder" for a joined folder is answered once, on the server: asked on the joining copy, saved in the server copy\'s list and not the joining copy\'s, and the server window then opens the folder without asking', async ({ serverPair }) => {
  test.setTimeout(150_000)
  const { server, joining } = serverPair
  const folder = path.join(server.root, 'trusted-once')
  mkdirSync(folder, { recursive: true })
  const trustButton = (page: typeof server.page) => page.getByRole('button', { name: 'Trust and open' })

  await test.step('the joining copy joins a folder the server hasn\'t trusted: it is asked, and trusts it', async () => {
    const connecting = startConnect(joining.page, folder)
    await trustButton(joining.page).click({ timeout: 90_000 })
    expect((await connecting).ok).toBe(true)
    await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
  })

  await test.step('the answer is in the server copy\'s trusted list, and not in the joining copy\'s', async () => {
    await expect.poll(() => server.page.evaluate(() => window.electronAPI.projectTrustGet()), { message: 'the server saved the answer', timeout: 10_000 }).toContain(folder)
    // The joining copy's list holds its own start folder (REQ-020), never this one. Matched
    // by the folder's name: saved there, it would be under the joined workspace's runtime
    // locator (cooperate-runtime://…, the real path), not as this plain path.
    const joiningList = await joining.page.evaluate(() => window.electronAPI.projectTrustGet())
    expect(joiningList.filter(entry => entry.includes(path.basename(folder))), 'the joining copy saved nothing for the folder').toEqual([])
  })

  await test.step('the joining copy quits and the server window closes the folder\'s workspace; opened again into a workspace with no folder, the folder opens without asking', async () => {
    // While the folder is a workspace in the server window, opening it only shows that
    // one and never reaches the trust gate (remoteSlice.ts setWorkspaceRootPath). So the
    // join ends, the server window closes that workspace, and the folder is opened into a
    // workspace with no folder: that open passes the gate, which reads the server's list.
    await closeApp(joining.app)
    const joinedId = await server.page.evaluate(root => window.__cateE2E!.workspaceList().find(item => item.rootPath === root)!.id, folder)
    // Selected first: the window closes only a workspace it shows (one it only lists is another window's).
    await server.page.evaluate(id => window.__cateE2E!.selectWorkspace(id), joinedId)
    await server.page.evaluate(id => window.__cateE2E!.removeWorkspace(id), joinedId)
    const emptyId = await server.page.evaluate(() => window.__cateE2E!.addWorkspace('Reopen'))
    await server.page.evaluate(id => window.__cateE2E!.selectWorkspace(id), emptyId)
    expect(await server.page.evaluate(() => window.__cateE2E!.workspaceList().map(item => item.rootPath ?? null)), 'no workspace in the server window has a folder').not.toContain(folder)
    expect(await server.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())).toBe(emptyId)

    const opening = server.page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), folder)
    // Raced, so a gate that asks fails here at once rather than at the test's timeout.
    const asked = trustButton(server.page).waitFor({ state: 'visible' }).then(() => 'asked', () => 'no question')
    expect(await Promise.race([opening.then(opened => opened ? 'opened' : 'not opened'), asked]), 'the server window opens the folder without asking').toBe('opened')
    await expect(trustButton(server.page)).toHaveCount(0)
    expect(await server.page.evaluate(() => window.__cateE2E!.workspaceList().find(item => item.id === window.__cateE2E!.selectedWorkspaceId())?.rootPath)).toBe(folder)
  })
})

test('T-E-23.2.32 joined, saved layouts are the server\'s one list: a layout saved on the joining copy is saved on the server copy and not the joining copy, and one the server window saves shows in the joining copy\'s open dialog', async ({ serverPair }) => {
  test.setTimeout(150_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const ownList = (page: typeof server.page) => page.evaluate(() => window.electronAPI.layoutList())
  // The dialog's list: its heading's container (the empty canvas lists the same names too).
  const dialogList = joining.page.getByText('Saved Layouts', { exact: true }).locator('..')

  await test.step('the joining copy joins the server copy\'s workspace', async () => {
    await openWorkspaceFolder(server, workspace)
    await connectLoopback(joining.page, workspace)
    await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
  })

  await test.step('the joining copy saves "Review layout" in its Saved Layouts dialog: it lands in the server copy\'s list only', async () => {
    await joining.page.locator('[data-nav-settings-menu]').click()
    await joining.page.getByRole('menuitem', { name: 'Saved layouts' }).click()
    const name = joining.page.getByPlaceholder('Save current canvas as…')
    await name.fill('Review layout')
    await name.press('Enter')
    await expect(dialogList.getByText('Review layout', { exact: true })).toBeVisible()
    await expect.poll(() => ownList(server.page), { message: 'the server copy saved the layout', timeout: 10_000 }).toContain('Review layout')
    expect(await ownList(joining.page)).toEqual([])
  })

  await test.step('a layout the server window saves shows in the joining copy\'s open dialog, still not in its own list', async () => {
    await server.page.evaluate(() => window.electronAPI.layoutSave('From the server', { version: 1, canvas: { nodes: {}, zoomLevel: 1, viewportOffset: { x: 0, y: 0 } }, panels: {} }))
    await expect(dialogList.getByText('From the server', { exact: true })).toBeVisible({ timeout: 10_000 })
    expect(await ownList(joining.page)).toEqual([])
  })
})

/** Every file under `root` that holds `text` as typed or as the stand-in storage keeps it. */
function filesHolding(root: string, text: string): string[] {
  const kept = STAND_IN_PREFIX + Buffer.from(text).toString('base64')
  const forms = [text, Buffer.from(text).toString('base64'), kept, Buffer.from(kept).toString('base64')]
  const found: string[] = []
  const walk = (folder: string) => {
    for (const name of readdirSync(folder)) {
      const file = path.join(folder, name)
      let info
      try { info = statSync(file) } catch { continue }
      if (info.isDirectory()) walk(file)
      else if (info.isFile() && info.size < 20_000_000) {
        const body = readFileSync(file).toString('latin1')
        if (forms.some(form => body.includes(form))) found.push(file)
      }
    }
  }
  walk(root)
  return found
}

/** A copy's own Brave Search key in its search-api-keys.json, the stand-in storage undone (null: none). */
function storedBraveKey(userData: string): string | null {
  let saved: Record<string, string> = {}
  try { saved = JSON.parse(readFileSync(path.join(userData, 'search-api-keys.json'), 'utf8')) as Record<string, string> } catch { /* none saved */ }
  if (!saved.brave) return null
  const kept = Buffer.from(saved.brave, 'base64').toString()
  return kept.startsWith(STAND_IN_PREFIX) ? Buffer.from(kept.slice(STAND_IN_PREFIX.length), 'base64').toString() : null
}

test('T-E-23.2.43 joined, a web search key added on the joining copy is saved on the server copy only: the joining copy shows it set, keeps nothing of it, and the server has it', async ({ serverPair }) => {
  test.setTimeout(150_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const key = 'fake-brave-key-aos-2412'

  await test.step('each copy\'s key check passes for Brave Search and its secure storage is a stand-in; the joining copy joins', async () => {
    for (const copy of [server, joining]) {
      await copy.app.evaluate(() => {
        const realFetch = globalThis.fetch
        globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) =>
          String(input instanceof Request ? input.url : input).startsWith('https://api.search.brave.com/') ? new Response('{}', { status: 200 }) : realFetch(input, init)) as typeof fetch
      })
    }
    await openWorkspaceFolder(server, workspace)
    await connectLoopback(joining.page, workspace)
    await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
  })

  await test.step('Settings › External tools on the joining copy: the built-in tools are marked as the server\'s; a Brave Search key typed there is saved', async () => {
    await joining.page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'external-tools' }))
    const builtIn = joining.page.locator('[data-anchor="built-in-tools"]')
    await expect(builtIn.locator('[data-side-mark]')).toHaveText(`On ${SERVER}`)
    const row = builtIn.locator('[data-anchor="brave"]')
    await row.getByRole('button', { name: 'Add key', exact: true }).click()
    await row.locator('input').fill(key)
    await row.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(row.getByRole('button', { name: 'Replace key', exact: true })).toBeVisible({ timeout: 15_000 })
  })

  await test.step('the server copy has the key; the joining copy\'s own store has none, and no file of its profile or home holds it', async () => {
    await expect.poll(() => storedBraveKey(server.userData), { message: 'the server saved the key', timeout: 10_000 }).toBe(key)
    expect(await server.page.evaluate(() => window.electronAPI.searchKeyStatus('brave'))).toMatchObject({ stored: true })
    expect(storedBraveKey(joining.userData)).toBeNull()
    expect(await joining.page.evaluate(() => window.electronAPI.searchKeyStatus('brave'))).toMatchObject({ stored: false })
    expect(filesHolding(joining.userData, key)).toEqual([])
    expect(filesHolding(joining.home, key)).toEqual([])
  })
})


/** Both journals are scoped to the pair's disposable homes. The reader observes
 *  complete lines as the two real writer queues flush. */
async function captureEvents(journal: string) {
  const root = path.join(journal, 'runs')
  const days = await readdir(root).catch(() => [])
  const files = (await Promise.all(days.map(async day => {
    const directory = path.join(root, day)
    const entries = await readdir(directory)
    return entries.filter(entry => entry.endsWith('.jsonl')).map(entry => path.join(directory, entry))
  }))).flat()
  const texts = await Promise.all(files.map(file => readFile(file, 'utf8')))
  return texts.flatMap(text => text.split('\n').slice(0, -1).map(line =>
    JSON.parse(line) as { kind: string; ws?: string; panel?: string; ref?: { session?: string; entries?: string[] }; data?: Record<string, unknown> }
  ))
}

/** Every file under `folder`, relative path → its bytes (base64), to show a folder unchanged. */
function folderTree(folder: string): Record<string, string> {
  const tree: Record<string, string> = {}
  for (const entry of readdirSync(folder, { recursive: true, encoding: 'utf8' })) {
    const file = path.join(folder, entry)
    if (statSync(file).isFile()) tree[entry] = readFileSync(file).toString('base64')
  }
  return tree
}

test('T-E-24.1.15 joined Settings starts the server journal, each copy records its own work, the flag key in a browser or extension panel saves on the server, and the journal tool run from the joining screen is the server\'s', {
  annotation: { type: 'covers', description: 'T-I-24.1.19' },
}, async ({ serverPair }) => {
  test.setTimeout(180_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'capture-workspace')
  const localJournal = path.join(joining.home, 'journal')
  const suggestedName = BRAND.name + ' Harness Journal'
  const serverJournal = path.join(server.home, suggestedName)
  // A synthetic journal for the agent's journal run (no real data), on the server's disk.
  const syntheticJournal = path.join(server.root, 'journal fixture', 'laptop')
  let workspaceId = ''

  await test.step('Enable capture on the joining computer, then join the disposable server workspace', async () => {
    mkdirSync(localJournal)
    await joining.page.evaluate(folder => window.electronAPI.settingsSet('optimizationCapture', {
      enabled: true, folder, retentionDays: 30, sizeCapBytes: 5_000_000_000,
    }), localJournal)
    execFileSync(process.execPath, [path.resolve('scripts/harness-journal-fixture.mjs'), '--out', path.dirname(syntheticJournal)])
    // The server copy has an extension of its own, offered in the joined workspace (REQ-030).
    await installServerFixture(server, 'a', path.join(server.root, 'own-folder'))
    await openWorkspaceFolder(server, workspace)
    // One scripted model for every chat: a prompt naming the journal fixture runs the journal
    // tool on it; any other prompt runs `cooperate panel list`.
    await installFauxResponder({ ...joining, workspace }, `context => {
      const prompt = JSON.stringify(context.messages.filter(message => message.role === 'user'))
      const result = context.messages.filter(message => message.role === 'toolResult').at(-1)
      if (prompt.includes('journal fixture')) {
        if (!result) return fauxAssistantMessage([fauxToolCall('bash', { command: ${JSON.stringify(`cooperate dev journal summary ${JSON.stringify(syntheticJournal)}`)} }, { id: 'joined-journal-run' })])
        return fauxAssistantMessage(JSON.stringify(result).includes('Travel Laptop') ? 'The joined journal summary arrived.' : 'Unexpected journal result.')
      }
      return result ? fauxAssistantMessage('Synthetic journal answer.')
        : fauxAssistantMessage([fauxToolCall('bash', { command: 'cooperate panel list' }, { id: 'joined-cli-fixture' })])
    }`)
    await openFauxGate({ ...server, workspace })
    workspaceId = (await connectLoopback(joining.page, workspace)).workspaceId
    await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
  })

  await test.step('The server switch names the server. Confirming the suggested path starts its writer', async () => {
    await joining.page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'advanced' }))
    const serverRow = joining.page.locator('[data-anchor="optimization-capture-server-switch"]')
    const localRow = joining.page.locator('[data-anchor="optimization-capture-switch"]')
    await expect(serverRow.locator('[data-side-mark]')).toHaveText(`On ${SERVER}`)
    await expect(localRow.locator('[data-side-mark]')).toHaveCount(0)
    const serverSwitch = serverRow.getByRole('switch', { name: 'Optimization capture' })
    await expect(serverSwitch).not.toBeChecked()
    await serverSwitch.click()
    const folder = joining.page.locator('[data-anchor="optimization-capture-server-folder"]')
    const field = folder.getByRole('textbox')
    await expect(field).toHaveValue('~/' + suggestedName)
    await field.fill('synthetic-relative-folder')
    await field.press('Enter')
    await expect(folder.getByRole('alert')).toHaveText(`${SERVER} can't write to that folder. Choose another.`)
    await expect(field).toHaveAttribute('aria-invalid', 'true')
    await expect(serverSwitch).not.toBeChecked()
    await joining.page.keyboard.press('Escape')
    await expect(field).toHaveCount(0)
    await expect(serverSwitch).toBeVisible()
    await expect(serverSwitch).not.toBeChecked()
    await serverSwitch.click()
    await expect(field).toHaveValue('~/' + suggestedName)
    await folder.getByRole('button', { name: 'Use this folder' }).click()
    await expect(serverSwitch).toBeChecked()
    await expect(joining.page.locator('[data-anchor="optimization-capture-server-status"]')).toContainText('Recording')
    await expect(folder).toContainText('~/' + suggestedName)
    await folder.getByRole('button', { name: 'Change…' }).click()
    await field.fill('another-relative-folder')
    await field.press('Enter')
    await expect(folder.getByRole('alert')).toBeVisible()
    await joining.page.keyboard.press('Escape')
    await expect(folder.getByRole('alert')).toHaveCount(0)
    await expect(folder).toContainText('~/' + suggestedName)
    await expect.poll(() => captureEvents(serverJournal)).toContainEqual(expect.objectContaining({
      kind: 'run.start', data: expect.objectContaining({ role: 'server', computer: SERVER, serverId: expect.any(String) }),
    }))
  })

  const { chat, serverId } = await test.step('T-I-24.1.19 A chat from the joined screen writes agent events on the server and panel events on the joining computer', async () => {
    await joining.page.keyboard.press('Escape')
    const chat = await startPiPanel({ ...joining, workspace }, { x: 260, y: 160 }, 'Write a synthetic journal answer')
    await expect(chat.surface.getByText('Synthetic journal answer.', { exact: true })).toBeVisible({ timeout: 30_000 })
    const serverId = (await captureEvents(serverJournal)).find(event => event.kind === 'run.start')?.data?.serverId
    expect(serverId).toEqual(expect.any(String))
    await expect.poll(async () => (await captureEvents(serverJournal)).map(event => event.kind)).toContain('agent.turn')
    expect(await captureEvents(serverJournal)).toContainEqual(expect.objectContaining({
      kind: 'cli.call', ref: expect.objectContaining({ toolCall: 'joined-cli-fixture' }),
      data: expect.objectContaining({ method: 'cate.panel.list', code: 'ok' }),
    }))
    await expect.poll(() => captureEvents(localJournal)).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'ws.open', ws: workspaceId, data: expect.objectContaining({ remote: 'joined', server: serverId, clockOffset: expect.any(Number) }) }),
      expect.objectContaining({ kind: 'panel.open', panel: chat.panelId, ws: workspaceId, data: expect.objectContaining({ server: serverId }) }),
    ]))
    expect((await captureEvents(localJournal)).filter(event => /^(agent|cli)\./.test(event.kind))).toEqual([])
    const localRun = (await captureEvents(localJournal)).find(event => event.kind === 'run.start')
    expect(localRun?.data).toMatchObject({ computer: COMPUTER_NAMES.joining, role: 'computer' })
    expect(localRun?.data).not.toHaveProperty('serverId')
    return { chat, serverId }
  })

  await test.step('Flagging the joined chat writes locally and links back to its server session', async () => {
    const session = (await captureEvents(serverJournal)).find(event => event.kind === 'agent.session.start')?.ref?.session
    expect(session).toMatch(/^ses_/)
    await chat.surface.locator('textarea').first().focus()
    await joining.page.keyboard.press(process.platform === 'darwin' ? 'Meta+Control+Shift+e' : 'Control+Alt+Shift+e')
    const box = joining.page.getByRole('dialog', { name: 'Flag this moment' })
    await box.getByRole('textbox', { name: 'What happened?' }).fill('Synthetic joined flag.')
    await box.getByRole('button', { name: 'Save flag' }).click()
    await expect(joining.page.getByText('Flag saved to the journal', { exact: true })).toBeVisible()
    await expect.poll(async () => (await captureEvents(localJournal)).filter(event => event.kind === 'user.flag'))
      .toEqual([expect.objectContaining({
        panel: chat.panelId, ws: workspaceId,
        data: expect.objectContaining({ note: 'Synthetic joined flag.', server: serverId }),
        ref: { session, entries: expect.arrayContaining([expect.any(String)]) },
      })])
    expect((await captureEvents(serverJournal)).filter(event => event.kind === 'user.flag')).toEqual([])
  })

  await test.step('REQ-064 AC7: an agent\'s journal run in the joined workspace waits for the card on the joining screen and is recorded in the server\'s journal only', async () => {
    const chat = await startPiPanel({ ...joining, workspace }, { x: 260, y: 700 }, 'Summarise the synthetic journal fixture')
    const card = chat.surface.locator('[data-tool-approval]')
    await expect(card.getByRole('heading', { name: 'Read the optimization journal?' })).toBeVisible({ timeout: 30_000 })
    // The joining screen names the server, whose journal the run reads (E2E-344, decided by Matt).
    await expect(card.getByText(`It covers every workspace on ${SERVER_LABEL}.`, { exact: true })).toBeVisible()
    await expect(card.getByText('It covers every workspace on this computer.', { exact: true })).toHaveCount(0)
    // Nothing is read while the card waits.
    await expect(chat.surface.getByText('The joined journal summary arrived.', { exact: true })).toHaveCount(0)
    await card.getByRole('button', { name: 'Allow this once' }).click()
    await expect(chat.surface.getByText('The joined journal summary arrived.', { exact: true })).toBeVisible({ timeout: 30_000 })
    const journalRuns = (events: Awaited<ReturnType<typeof captureEvents>>) => events
      .filter(event => event.kind === 'cli.call' && event.data?.method === 'journal.run')
    await expect.poll(async () => journalRuns(await captureEvents(serverJournal)).map(event => event.data?.journalRun))
      .toEqual([expect.objectContaining({ command: 'summary', folders: [syntheticJournal], approval: 'allow-once' })])
    expect(journalRuns(await captureEvents(localJournal))).toEqual([])
  })

  const localFlags = await test.step('With this computer\'s capture off and the server\'s on, the flag chord in a browser panel opens the box and saves on the server', async () => {
    // Arrange: this computer's capture off (the server's stays on), and a browser panel on a
    // disposable local page. On the joining copy the page runs on the server and the panel
    // is its picture: clicked, as a person clicks into it, so it has the keyboard.
    await joining.page.evaluate(folder => window.electronAPI.settingsSet('optimizationCapture', {
      enabled: false, folder, retentionDays: 30, sizeCapBytes: 5_000_000_000,
    }), localJournal)
    const page = http.createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      response.end('<!doctype html><title>Synthetic page</title><p>Synthetic page</p>')
    })
    await new Promise<void>(resolve => page.listen(0, '127.0.0.1', () => resolve()))
    try {
      const url = `http://127.0.0.1:${(page.address() as AddressInfo).port}/`
      const panelId = await joining.page.evaluate(({ point, target }) => window.__cateE2E!.createBrowser(point, target), { point: { x: 760, y: 160 }, target: url })
      await expect(joining.page.locator('[data-browser-picture]'), 'the server page\'s picture is drawn').toBeVisible({ timeout: 30_000 })
      const picture = joining.page.locator('[data-browser-picture-box]')
      await picture.click()
      await expect.poll(() => joining.page.evaluate(() => document.activeElement?.hasAttribute('data-browser-picture-box') ?? false), { message: 'the picture has the keyboard' }).toBe(true)
      await expect.poll(() => activePanelId(joining.page)).toBe(panelId)
      const localFlags = (await captureEvents(localJournal)).filter(event => event.kind === 'user.flag').length

      // Act: the flag chord, pressed with the browser panel focused.
      await joining.page.keyboard.press(FLAG_KEYS)
      const box = joining.page.getByRole('dialog', { name: 'Flag this moment' })
      await expect(box).toBeVisible()
      await box.getByRole('textbox', { name: 'What happened?' }).fill('Synthetic browser flag.')
      await box.getByRole('button', { name: 'Save flag' }).click()

      // Assert: the flag is in the server's journal, and nothing new in this computer's.
      await expect(box).toHaveCount(0)
      await expect.poll(async () => (await captureEvents(serverJournal)).filter(event => event.kind === 'user.flag'))
        .toEqual([expect.objectContaining({ panel: panelId, data: expect.objectContaining({ note: 'Synthetic browser flag.' }) })])
      expect((await captureEvents(localJournal)).filter(event => event.kind === 'user.flag')).toHaveLength(localFlags)
      return localFlags
    } finally {
      await new Promise<void>(resolve => page.close(() => resolve()))
    }
  })

  await test.step('With this computer\'s capture off and the server\'s on, the flag chord in an extension panel\'s page opens the box and saves on the server', async () => {
    // Arrange: a panel of the server's extension, its page pressed with the pointer, so it has the keyboard.
    const panelId = await openFixturePanel(joining, { x: 1200, y: 160 })
    await expect(frame(joining.page, panelId)).toHaveAttribute('data-extension-mode', 'content', { timeout: 30_000 })
    await pressInPanel({ page: joining.page, app: joining.app, home: joining.home } as unknown as ExtensionFixture, panelId, '[data-build-text]')
    await expect.poll(() => activePanelId(joining.page)).toBe(panelId)
    const guestUrl = await guestUrlOf(joining, panelId)

    // Act: the flag chord, sent to the extension's guest page. Pressed once: a page that
    // swallowed it would leave the box closed (REQ-036's failure mode).
    expect(await pressInGuest(joining.app, guestUrl, GUEST_FLAG_CHORD)).toBe(true)
    const box = joining.page.getByRole('dialog', { name: 'Flag this moment' })
    await expect(box).toBeVisible()
    await box.getByRole('textbox', { name: 'What happened?' }).fill('Synthetic extension flag.')
    await box.getByRole('button', { name: 'Save flag' }).click()

    // Assert: the flag is in the server's journal, and nothing new in this computer's.
    await expect(box).toHaveCount(0)
    await expect.poll(async () => (await captureEvents(serverJournal)).filter(event => event.kind === 'user.flag'))
      .toEqual([
        expect.objectContaining({ data: expect.objectContaining({ note: 'Synthetic browser flag.' }) }),
        expect.objectContaining({ panel: panelId, data: expect.objectContaining({ note: 'Synthetic extension flag.' }) }),
      ])
    expect((await captureEvents(localJournal)).filter(event => event.kind === 'user.flag')).toHaveLength(localFlags)
  })

  await test.step('REQ-063 AC8: `cooperate dev journal summary` with no folder, typed in a person\'s terminal of the joined workspace, reads the server\'s journal and not this computer\'s', async () => {
    // Arrange: a plain terminal the joining copy starts in the joined workspace (a person's, so
    // no card). This computer's capture is off since the browser-flag step, so its journal
    // folder is quiet; it is snapshotted just before the command.
    const nodeId = await readyTerminal(joining.page, seedTerminal, { x: 1200, y: 700 })
    const output = path.join(server.root, 'joined-default-summary.jsonl')
    const localBefore = folderTree(localJournal)
    expect(Object.keys(localBefore).length, 'this computer\'s journal holds its run').toBeGreaterThan(0)
    const journalRuns = async () => (await captureEvents(serverJournal))
      .filter(event => event.kind === 'cli.call' && event.data?.method === 'journal.run').map(event => event.data?.journalRun)
    const serverRunsBefore = (await journalRuns()).length

    // Act: the command, with no folder named.
    const run = await runInCateTerminal(joining.page, nodeId, `${cate('dev', 'journal', 'summary', '--format', 'jsonl')} > ${JSON.stringify(output)}`, 60_000)

    // Assert: it read exactly one journal, the server's; this computer's is neither read nor changed.
    expect(run.code, run.output).toBe(0)
    const summary = JSON.parse(readFileSync(output, 'utf8')) as { journals: Array<{ path: string; computer: string; server?: boolean }> }
    expect(summary.journals).toEqual([expect.objectContaining({ path: serverJournal, computer: SERVER, server: true })])
    expect(folderTree(localJournal)).toEqual(localBefore)
    // The run was the server's: its request is in the server's journal, with no folder named
    // and, typed by a person, not asked (REQ-064 AC1).
    await expect.poll(async () => (await journalRuns()).slice(serverRunsBefore))
      .toEqual([expect.objectContaining({ command: 'summary', folders: [], approval: 'not-asked' })])
  })

  await test.step('The server continues writing after the joining copy quits', async () => {
    const prior = (await captureEvents(serverJournal)).filter(event => event.kind === 'agent.turn').length
    await quitCopy(joining)
    const serverChat = await startPiPanel({ ...server, workspace }, { x: 260, y: 469 }, 'Run another synthetic journal turn')
    await expect(serverChat.surface.getByText('Synthetic journal answer.', { exact: true })).toBeVisible({ timeout: 30_000 })
    await expect.poll(async () => (await captureEvents(serverJournal)).filter(event => event.kind === 'agent.turn').length).toBeGreaterThan(prior)
  })
})

test('T-E-24.1.16 an older server leaves only this computer’s capture controls', async () => {
  test.setTimeout(90_000)
  const pair = await launchServerPair({ serverEnv: { CATE_E2E_SERVE_WITHHOLD: 'serve.capture' } })
  try {
    const { server, joining } = pair
    const workspace = path.join(server.root, 'older-capture-workspace')

    const { workspaceId } = await test.step('Join a server with no capture capability', async () => {
      await openWorkspaceFolder(server, workspace)
      const connected = await connectLoopback(joining.page, workspace)
      await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
      return connected
    })

    await test.step('Advanced contains the local capture switch and no server capture rows', async () => {
      await joining.page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'advanced' }))
      await expect(joining.page.locator('[data-open-server-json]')).toBeVisible()
      expect(await joining.page.evaluate(id => window.electronAPI.captureServer(id, 'get', []), workspaceId)).toBeNull()
      const local = joining.page.locator('[data-anchor="optimization-capture-switch"]')
      await expect(local.getByRole('switch', { name: 'Optimization capture', exact: true })).toBeVisible()
      await expect(local.locator('[data-side-mark]')).toHaveCount(0)
      await expect(joining.page.locator('[data-anchor^="optimization-capture-server"]')).toHaveCount(0)
    })
  } finally { await pair.close() }
})
