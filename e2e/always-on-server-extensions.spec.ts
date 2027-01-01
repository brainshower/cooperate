// Always-on server — extensions in a joined workspace are the server's — Phase: 23, sub-phase 2 (REQ-030); sub-phase 3 Phase A (REQ-003, REQ-004, REQ-018) and Phase B (REQ-012)
// Test Plans: always-on-server §4.11, always-on-server-fixes §4.1.3, §4.1.4, §4.6.2, §4.7.1
// Two built copies on this machine (fixtures/server-pair.ts `serverPair`): the server copy
// offers extension mirroring (`serve.extensions` in its hello), as a shipped server does, and
// the joining copy joins `<server root>/workspace` over the
// loopback (fixtures/remote-connection.ts `connectLoopback`). The extension is the server
// fixture (fixtures/server-extensions.ts): a program that serves its own page, installed
// with the real `cooperate extension add` in a folder of the installing copy's own and
// approved in that copy's Needs input. Its page reports on its root's data-* attributes the
// build marker in its files (`a` or `b`), its program's `/where` answer (pid, working
// folder, API port) and what its buttons got back. Where a program runs is read from the
// working folders of the machine's node processes (`lsof`, `nodeFoldersUnder`): each copy's
// installs live under its own temporary root. The toolbar's extension button opens a native
// menu, answered in main (fixtures/nativeMenu.ts); "Pick a spot", when asked, is answered
// with its first spot. Presses inside a panel's page are real pointer presses
// (`pressInPanel`). Windows stay off screen (launchApp).
// T-E-23.2.52 makes the server copy unreachable by stopping its own main process (SIGSTOP, its
// pid from the fixture; SIGCONT in a finally), never by app name. T-E-23.2.53's describe starts
// the server copy with the E2E-only withhold switch (`SERVE_WITHHOLD_EXTENSIONS_ENV`), so it
// stands for an older server (REQ-030 AC11).
// T-E-23.2.54's control changes are the control strips' own Take control buttons.
// T-E-23.3.16 reads the program's own count of API check requests from the program itself
// (`programApiRequests`, its port found with lsof), and the page counts the presses its handler
// took before it asks the program (`apiAttempts`), so a press stopped at the page and one stopped
// at the server read apart. Typing in the page is real key events sent to its web contents
// (`typeInPanel`), which pass its preload's listeners as a person's keys do.
// T-E-23.3.04 and .05: the install card is a chat's, at the server copy's window, in the joined
// folder: real Pi on the scripted provider (fixtures/faux-pi.ts, the extensions agent of
// fixtures/extensions.ts) calls extension_add on the notes fixture, written in the server copy's
// own temporary home. A terminal's add would show under Needs input, not as a card.
// T-E-23.3.06 replaces the server fixture from a terminal agent at the server window and reloads
// it with the real `cooperate extension reload`, as the agent's flow does. T-E-23.3.24 removes
// the installed fixture in the server window's Settings › Extensions, as T-E-23.3.23 does locally.
import { mkdirSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { appFolder, cateJson, closePanels, EXTENSION_AGENT, installFromTerminal, extensionPanels, extensionsText, frame, inPanel, installCard, newPanel, panelData, pressInPanel, script, send, turnsDone, typeInPanel, writeFixtureExtension, type ExtensionFixture } from './fixtures/extensions'
import { focusPanel, installFauxResponder, openFauxGate, setChatDetails, startPiPanel } from './fixtures/faux-pi'
import { readyActorTerminal } from './fixtures/workspace-cli-terminal'
import { answerNativeMenus, menuIds, menusShown, pickNextMenuItem } from './fixtures/nativeMenu'
import { card, connectLoopback, fill } from './fixtures/remote-connection'
import settings from '../src/shared/i18n/locales/en/settings.json'
import {
  extensionTool, fixturePage, fixturePageNow, installServerFixture, listenersOn, placeOnCanvas, nodeFoldersUnder, nodePidsUnder, openFixturePanel, processTree, SERVER_FIXTURE_ID, SERVER_FIXTURE_READ_FILE,
  programApiRequests, SERVER_FIXTURE_WRITES, storageFilesHolding, waitForExtensionTool, type FixtureProgram,
} from './fixtures/server-extensions'
import { test, expect, extensionGraceEnv, openWorkspaceFolder, processAlive, SERVE_WITHHOLD_EXTENSIONS_ENV, type PairCopy } from './fixtures/server-pair'

/** Every folder named `name` under `root` (`find`). */
function foldersNamed(root: string, name: string): string[] {
  return execFileSync('find', [root, '-type', 'd', '-name', name], { encoding: 'utf8' }).split('\n').filter(Boolean)
}

/** Where the joining copy is a screen: a copy's page and app as the extension helpers take them. */
const asFixture = (copy: PairCopy) => ({ page: copy.page, app: copy.app, home: copy.home }) as unknown as ExtensionFixture

/** The joining copy joins the server copy's folder (made first: the join needs it there). The
 *  server copy's window is open, so a screen joining brings its sleep offer there (REQ-011
 *  AC5): answered "Leave it as it is", so the server window takes input again. */
async function join(server: PairCopy, joining: PairCopy, workspace: string): Promise<string> {
  mkdirSync(workspace, { recursive: true })
  const { workspaceId } = await connectLoopback(joining.page, workspace)
  await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
  return workspaceId
}

test('T-E-23.2.46 an extension only the server copy has opens from the joining copy\'s own toolbar, and its page is served by its program running under the server copy', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  let panelId = ''

  // Arrange: the fixture on the server copy only; the joining copy joins the server copy's folder.
  await installServerFixture(server, 'a', path.join(server.root, 'own-folder'))
  await join(server, joining, workspace)
  await answerNativeMenus(joining.app)

  await test.step('the joining copy\'s toolbar offers the server\'s extension, and New log… from its menu opens a panel of it', async () => {
    await waitForExtensionTool(joining.page)
    const before = await extensionPanels(joining.page)
    await pickNextMenuItem(joining.app, `extension:${SERVER_FIXTURE_ID}:new:log`)
    await extensionTool(joining.page).click()
    await expect.poll(async () => (await menusShown(joining.app)).length).toBe(1)
    expect(menuIds((await menusShown(joining.app))[0]!), 'the menu is the server fixture\'s').toContain(`extension:${SERVER_FIXTURE_ID}:new:log`)
    const dialog = joining.page.locator('[data-extension-new-dialog]')
    await dialog.locator('[data-extension-new-field]').fill('Server log')
    await dialog.getByRole('button', { name: extensionsText.dialogs.new.confirm, exact: true }).click()
    await expect(dialog).toHaveCount(0)
    panelId = await newPanel(joining.page, before)
    await placeOnCanvas(joining.page, panelId)
  })

  // Assert: the page is the server's program's, and the program is the server copy's.
  await test.step('the panel shows its page with its program\'s answer; the program runs under the server copy and nowhere under the joining copy', async () => {
    await expect(frame(joining.page, panelId)).toHaveAttribute('data-extension-mode', 'content', { timeout: 30_000 })
    const page = await fixturePage(joining, panelId)
    const program = page.program as FixtureProgram
    expect(program.pid, 'the page shows its program\'s pid').toBeGreaterThan(0)
    expect(program.cwd.startsWith(server.root), `the program's folder ${program.cwd} is the server copy's`).toBe(true)
    expect(nodeFoldersUnder(server.root), 'a node process runs in that folder').toContain(program.cwd)
    expect(nodeFoldersUnder(joining.root), 'no node process runs under the joining copy').toEqual([])
  })

  await test.step('nothing of the extension is on the joining copy', async () => {
    expect(foldersNamed(joining.root, SERVER_FIXTURE_ID)).toEqual([])
  })
})

test('T-E-23.2.47 with variant b on the server copy and variant a on the joining copy, the joined panel shows build b, while a panel in the joining copy\'s own folder shows a', async ({ serverPair }) => {
  test.setTimeout(240_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')

  // Arrange: each copy installs its own variant in a folder of its own.
  await installServerFixture(server, 'b', path.join(server.root, 'own-folder'))
  await installServerFixture(joining, 'a', path.join(joining.root, 'own-folder'))

  await test.step('a panel in the joining copy\'s own folder shows its own build, a', async () => {
    const own = await openFixturePanel(joining)
    expect((await fixturePage(joining, own)).build).toBe('a')
  })

  await test.step('joined, a panel of the same extension shows the server copy\'s build, b', async () => {
    await join(server, joining, workspace)
    const joined = await openFixturePanel(joining)
    await expect(frame(joining.page, joined)).toHaveAttribute('data-extension-mode', 'content', { timeout: 30_000 })
    expect((await fixturePage(joining, joined)).build).toBe('b')
  })
})

test('T-E-23.2.48 the joined panel\'s API check is answered by the server copy: the program\'s call lands in the server copy\'s workspace storage, through an API port the server copy listens on', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const { value } = SERVER_FIXTURE_WRITES.program

  // Arrange: the fixture on the server copy only; a panel of it in the joined workspace.
  await installServerFixture(server, 'a', path.join(server.root, 'own-folder'))
  await join(server, joining, workspace)
  const panelId = await openFixturePanel(joining)
  await expect(frame(joining.page, panelId)).toHaveAttribute('data-extension-mode', 'content', { timeout: 30_000 })

  await test.step('the user presses API check in the joined panel: the page shows the program\'s answer, ok with the value', async () => {
    await pressInPanel(asFixture(joining), panelId, '[data-api-check]')
    await expect.poll(async () => (await fixturePage(joining, panelId)).apiCheck, { message: 'API check answered' }).not.toBeNull()
    expect((await fixturePage(joining, panelId)).apiCheck).toMatchObject({ ok: true, value })
  })

  await test.step('the value is in the server copy\'s workspace storage, and in no storage under the joining copy', async () => {
    // Storage is written a moment after the set (debounced): polled until the file holds it.
    await expect.poll(() => storageFilesHolding(server.root, value), { message: 'the server copy\'s workspace storage holds the value' })
      .toEqual([path.join(workspace, '.cooperate', 'extensions', SERVER_FIXTURE_ID, 'storage.json')])
    expect(storageFilesHolding(joining.root, value)).toEqual([])
  })

  await test.step('the API port the program was given is listened on by the server copy\'s processes, and by none of the joining copy\'s', async () => {
    const { apiPort } = (await fixturePage(joining, panelId)).program as FixtureProgram
    expect(apiPort, 'the program reports its API port').toBeGreaterThan(0)
    const listeners = listenersOn(apiPort!)
    expect(listeners.length, `something listens on ${apiPort}`).toBeGreaterThan(0)
    const serverTree = processTree(server.pid)
    const joiningTree = processTree(joining.pid)
    expect(listeners.filter(pid => !serverTree.includes(pid)), 'every listener is the server copy\'s').toEqual([])
    expect(listeners.filter(pid => joiningTree.includes(pid)), 'no listener is the joining copy\'s').toEqual([])
  })
})

test('T-E-23.2.49 the joined panel\'s Read is judged by the server copy\'s manifest: refused (scope-denied) while the server has variant b, which doesn\'t declare it, though the joining copy\'s a does; read once the server copy has a', async ({ serverPair }) => {
  test.setTimeout(300_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const serverFolder = path.join(server.root, 'own-folder')
  const fileText = 'Read from the server copy\'s workspace'
  mkdirSync(workspace, { recursive: true })
  writeFileSync(path.join(workspace, SERVER_FIXTURE_READ_FILE), `${fileText}\n`)

  // Arrange: the server copy has b (no workspace.read); the joining copy has a (declares it).
  await installServerFixture(server, 'b', serverFolder)
  await installServerFixture(joining, 'a', path.join(joining.root, 'own-folder'))
  await join(server, joining, workspace)

  let panelId = ''

  await test.step('the user presses Read in the joined panel: the page shows the refusal, not the file', async () => {
    panelId = await openFixturePanel(joining)
    expect((await fixturePage(joining, panelId)).build, 'the panel is the server\'s b').toBe('b')
    await pressInPanel(asFixture(joining), panelId, '[data-read]')
    await expect.poll(async () => (await fixturePage(joining, panelId)).readResult, { message: 'Read answered' }).not.toBeNull()
    expect((await fixturePage(joining, panelId)).readResult).toEqual({ error: 'scope-denied', method: 'cate.workspace.read' })
  })

  await test.step('the server copy replaces the extension with a; in a new joined panel Read shows the server copy\'s file', async () => {
    await installServerFixture(server, 'a', serverFolder)
    await closePanels(joining.page, panelId)
    const again = await openFixturePanel(joining)
    await expect.poll(async () => (await fixturePage(joining, again)).build, { message: 'the panel is the server\'s a', timeout: 30_000 }).toBe('a')
    await pressInPanel(asFixture(joining), again, '[data-read]')
    await expect.poll(async () => (await fixturePage(joining, again)).readResult, { message: 'Read answered' }).not.toBeNull()
    expect((await fixturePage(joining, again)).readResult).toMatchObject({ text: expect.stringContaining(fileText) })
  })
})

/** The program's pid as the panel's page reports it (`/where`, read when the page loaded). */
const programPid = async (copy: PairCopy, panelId: string) => ((await fixturePage(copy, panelId)).program as FixtureProgram).pid

/** The control strip of a window, or none. */
const strip = (copy: PairCopy) => copy.page.locator('[data-control-strip]')

test.describe('with a short grace on the server copy', () => {
  const GRACE_MS = 2_000
  test.use({ serverEnv: extensionGraceEnv(GRACE_MS) })

  test('T-E-23.2.50 the server window and the joining copy show one program; the joining copy closing its panel leaves it running for the server window\'s, and it stops after the grace once the server window closes that one too', async ({ serverPair }) => {
    test.setTimeout(240_000)
    const { server, joining } = serverPair
    const workspace = path.join(server.root, 'workspace')
    let own = ''
    let joined = ''
    let pid = 0

    // Arrange: the fixture on the server copy; the server window shows a panel of it in the
    // folder the joining copy then joins.
    await installServerFixture(server, 'a', path.join(server.root, 'own-folder'))
    await openWorkspaceFolder(server, workspace)
    own = await openFixturePanel(server)
    pid = await programPid(server, own)

    await test.step('the joining copy joins and opens a panel of it: that panel, on both screens, reports the program of the server window\'s panel', async () => {
      await join(server, joining, workspace)
      joined = await openFixturePanel(joining)
      await expect(frame(server.page, joined), 'the server window shows the joining copy\'s panel too').toHaveCount(1, { timeout: 15_000 })
      expect(await programPid(joining, joined), 'the joining copy\'s page').toBe(pid)
      expect(await programPid(server, joined), 'the same panel in the server window').toBe(pid)
    })

    await test.step('the joining copy closes its panel: the program runs on, and the server window\'s own panel still reaches it', async () => {
      await closePanels(joining.page, joined)
      await expect(frame(server.page, joined), 'the close reaches the server window').toHaveCount(0)
      // A stop that must not happen gives no signal: wait out twice the grace, then look.
      // eslint-disable-next-line playwright/no-wait-for-timeout -- outlasting the grace; nothing signals a program that keeps running
      await server.page.waitForTimeout(GRACE_MS * 2)
      expect(processAlive(pid), `the program keeps its pid (node programs under the server copy now: ${nodePidsUnder(server.root).join(', ') || 'none'})`).toBe(true)
      // The joining copy joined in control, so the server window watches; its page takes no
      // press while watching (sub-phase 3 REQ-012 AC3), so it takes control first.
      await strip(server).getByRole('button', { name: 'Take control' }).click()
      await expect(strip(server)).toHaveCount(0)
      await pressInPanel(asFixture(server), own, '[data-echo]')
      await expect.poll(async () => (await fixturePage(server, own)).echo, { message: 'the server window\'s page reaches the program' }).toBe('ping')
    })

    await test.step('the server window, in control, closes its panel too: after the grace no fixture program runs under the server copy', async () => {
      await closePanels(server.page, own)
      await expect(frame(server.page, own)).toHaveCount(0)
      await expect.poll(() => processAlive(pid), { message: 'the program stops after the grace', timeout: 15_000 }).toBe(false)
      expect(nodeFoldersUnder(server.root), 'no fixture program under the server copy').toEqual([])
    })
  })

  test('T-E-23.2.51 the program crashing on the server copy is restarted and the joining copy\'s panel shows it again; past the budget the panel shows the error with Reload, and Reload brings the page back', async ({ serverPair }) => {
    test.setTimeout(240_000)
    const { server, joining } = serverPair
    const workspace = path.join(server.root, 'workspace')

    // Arrange: the fixture on the server copy only; a panel of it in the joined workspace.
    await installServerFixture(server, 'a', path.join(server.root, 'own-folder'))
    await join(server, joining, workspace)
    const panelId = await openFixturePanel(joining)
    const first = (await fixturePage(joining, panelId)).program as FixtureProgram
    expect(first.cwd.startsWith(server.root), 'the program is the server copy\'s').toBe(true)
    let pid = first.pid

    await test.step('the program is killed: the server restarts it and the joining copy\'s panel shows its page again, with a new pid', async () => {
      process.kill(pid, 'SIGKILL')
      await expect.poll(() => nodePidsUnder(server.root).filter(other => other !== pid).length, { message: 'the server copy restarts it', timeout: 30_000 }).toBe(1)
      const restarted = nodePidsUnder(server.root).filter(other => other !== pid)[0]
      await expect.poll(async () => ((await fixturePageNow(joining, panelId))?.program as FixtureProgram | undefined)?.pid, { message: 'the page shows the restarted program', timeout: 30_000 })
        .toBe(restarted)
      pid = restarted!
    })

    await test.step('killed past the budget: the panel shows "This extension didn\'t load" with Reload', async () => {
      process.kill(pid, 'SIGKILL')
      await expect.poll(() => nodePidsUnder(server.root).find(other => other !== pid), { message: 'restarted once more', timeout: 30_000 }).toBeDefined()
      for (const restarted of nodePidsUnder(server.root).filter(other => other !== pid)) process.kill(restarted, 'SIGKILL')
      const broken = frame(joining.page, panelId).locator('[data-extension-state="broken"]')
      await expect(broken.getByText(extensionsText.states.broken.title)).toBeVisible({ timeout: 30_000 })
      await expect(broken.getByRole('button', { name: extensionsText.states.broken.reload })).toBeVisible()
    })

    await test.step('Reload: the server starts it again and the page is back, with a new pid', async () => {
      await frame(joining.page, panelId).getByRole('button', { name: extensionsText.states.broken.reload }).click()
      await expect.poll(async () => ((await fixturePageNow(joining, panelId))?.program as FixtureProgram | undefined)?.pid, { message: 'the page is back', timeout: 30_000 })
        .toBeGreaterThan(0)
      expect(await programPid(joining, panelId)).not.toBe(pid)
    })
  })
})

/** The panel's page as it is now: a marker set on its root by the test (`data-before-drop`), so
 *  a page that loaded again (a new document) is told from one that was never reloaded. */
const markPage = (copy: PairCopy, panelId: string) =>
  inPanel<boolean>(copy.app, copy.page, panelId, '(() => { const root = document.querySelector("[data-panel]"); if (!root) return false; root.dataset.beforeDrop = "1"; return true })()')

test('T-E-23.2.52 the server copy can\'t be reached: the connection card covers the joined workspace and the panel shows no state of its own; once the server copy is back, the card goes and the panel loads its page again by itself', async ({ serverPair }) => {
  test.setTimeout(300_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')

  // Arrange: the fixture on the server copy only; a live panel of it in the joined workspace,
  // its page marked so that a reload can be seen.
  await installServerFixture(server, 'a', path.join(server.root, 'own-folder'))
  await openWorkspaceFolder(server, workspace)
  await join(server, joining, workspace)
  const panelId = await openFixturePanel(joining)
  expect(((await fixturePage(joining, panelId)).program as FixtureProgram).cwd.startsWith(server.root), 'the program is the server copy\'s').toBe(true)
  expect(await markPage(joining, panelId), 'the page is marked').toBe(true)

  // Let the shared canvas acknowledge this panel before interrupting its owner.
  const mirrorTimeout = 15_000
  await expect(frame(server.page, panelId)).toHaveCount(1, { timeout: mirrorTimeout })

  await test.step('the server copy stops answering: the connection card covers the workspace, and the panel shows no broken, local-only or not-on-server state', async () => {
    process.kill(server.pid, 'SIGSTOP')
    try {
      // Three missed 15 s pings mark the server gone (liveness.ts).
      await expect(card(joining.page)).toBeVisible({ timeout: 90_000 })
      // The drop makes the workspace forget the server's list (a reset): the frame waits for it again.
      await expect(frame(joining.page, panelId), 'the drop reached the panel').toHaveAttribute('data-extension-mode', 'pending')
      await expect(frame(joining.page, panelId).locator('[data-extension-state]'), 'the panel adds no state of its own: no broken, removed, local-only, not-on-server or not-found').toHaveCount(0)
    } finally {
      process.kill(server.pid, 'SIGCONT')
    }
  })

  await test.step('the server copy is back: the card goes and, with no click in it, the panel loads its page again, served by the server copy\'s program', async () => {
    await expect(card(joining.page), 'the joining copy rejoins on its own').toHaveCount(0, { timeout: 120_000 })
    await expect.poll(async () => {
      const data = await panelData(joining.app, joining.page, panelId)
      return data?.loaded === 'true' && data.beforeDrop === undefined
    }, { message: 'the page loaded again (a new page, without the marker)', timeout: 60_000 }).toBe(true)
    await expect(frame(joining.page, panelId)).toHaveAttribute('data-extension-mode', 'content')
    expect(((await fixturePage(joining, panelId)).program as FixtureProgram).cwd.startsWith(server.root), 'the program is the server copy\'s').toBe(true)
  })
})

// NO-TRACE for the next test: Remote Window Loading, a smaller feature with no Test Plan.
test('AUX-remote-window-loading-1 a joined panel whose server is slow to answer says what it waits for and offers Reload, never that the extension didn\'t load, and shows its page by itself', {
  annotation: [
    { type: 'requirement', description: 'Remote Window Loading: While a joined panel waits for its server, the panel shall show the step it waits on in its details and, past 15 seconds, Reload.' },
    { type: 'requirement', description: 'Remote Window Loading: When the server answers, the panel shall show its page with no click.' },
    { type: 'requirement', description: 'Remote Window Loading: While a joined page loads, the app shall count the files that page asked for.' },
  ],
}, async ({ serverPair }) => {
  test.setTimeout(300_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  await installServerFixture(server, 'a', path.join(server.root, 'own-folder'))
  await openWorkspaceFolder(server, workspace)
  await join(server, joining, workspace)
  await waitForExtensionTool(joining.page)

  // The server's own process stops for less than the three missed pings that end the join.
  let panelId: string
  process.kill(server.pid, 'SIGSTOP')
  try {
    panelId = await openFixturePanel(joining)
    const status = frame(joining.page, panelId).getByTestId('extension-loading')
    await expect(status).toContainText('Server Copy', { timeout: 20_000 })
    await expect(status.getByRole('button', { name: extensionsText.states.broken.reload })).toBeVisible({ timeout: 25_000 })
    await expect(status.locator('[data-load-step]'), 'the steps wait for Show details').toHaveCount(0)
    await status.getByRole('button', { name: extensionsText.states.loading.showDetails }).click()
    await expect(status.locator('[data-load-step][data-state="active"]')).toBeVisible()
    await expect(frame(joining.page, panelId).locator('[data-extension-state]'), 'no broken state').toHaveCount(0)
  } finally {
    process.kill(server.pid, 'SIGCONT')
  }
  expect(((await fixturePage(joining, panelId)).program as FixtureProgram).cwd.startsWith(server.root), 'the server copy\'s page').toBe(true)
  await expect(frame(joining.page, panelId).getByTestId('extension-loading')).toHaveCount(0)
  const received = await frame(joining.page, panelId).getByTestId('extension-webview').evaluate(webview =>
    window.electronAPI.extensionLoadProgress({ pageId: (webview as HTMLElement & { getWebContentsId(): number }).getWebContentsId() }))
  expect(received, 'the panel\'s own files were counted').toMatchObject({ failed: 0, files: expect.arrayContaining([expect.objectContaining({ name: 'index.html', state: 'done' })]) })
})

test.describe('with an older server copy, one that doesn\'t offer extension mirroring', () => {
  test.use({ serverEnv: SERVE_WITHHOLD_EXTENSIONS_ENV })

  test('T-E-23.2.53 with the fixture on both copies, the joined panel shows "Server Fixture works only in local workspaces." and no fixture program runs under either copy', async ({ serverPair }) => {
    test.setTimeout(240_000)
    const { server, joining } = serverPair
    const workspace = path.join(server.root, 'workspace')

    // Arrange: each copy installs the fixture in a folder of its own; the joining copy joins.
    await installServerFixture(server, 'a', path.join(server.root, 'own-folder'))
    await installServerFixture(joining, 'a', path.join(joining.root, 'own-folder'))
    await join(server, joining, workspace)

    await test.step('a panel of the fixture in the joined workspace shows the local-only refusal', async () => {
      // The toolbar doesn't offer a server-backed extension in a joined workspace on this path:
      // the panel is opened through the harness (an arrange path), as a restored layout would.
      const panelId = await joining.page.evaluate(id => window.__cateE2E!.createExtensionPanel(id, 'main', { x: 520, y: 140 }), SERVER_FIXTURE_ID)
      const shown = frame(joining.page, panelId)
      await expect(shown).toHaveAttribute('data-extension-mode', 'local-only', { timeout: 30_000 })
      await expect(shown.locator('[data-extension-state="local-only"]')).toHaveText(fill(extensionsText.states.localOnly.title, { name: 'Server Fixture' }))
    })

    await test.step('nothing of the fixture runs, under the server copy or the joining copy', async () => {
      expect(nodePidsUnder(server.root), 'no program under the server copy').toEqual([])
      expect(nodePidsUnder(joining.root), 'no program under the joining copy').toEqual([])
    })
  })
})

test('T-E-23.2.54 a joining copy not in control sees the panel live, but its Write is refused with the control nudge and nothing lands on the server copy; once it takes control, the same Write lands', async ({ serverPair }) => {
  test.setTimeout(240_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const { key, value } = SERVER_FIXTURE_WRITES.page
  const writeAnswered = async (panelId: string) => (await panelData(joining.app, joining.page, panelId))?.writeResult !== undefined

  // Arrange: the fixture on the server copy only; the server window shows the folder the
  // joining copy then joins (taking control), and the joining copy opens a panel of it; then
  // the server window takes control back.
  await installServerFixture(server, 'a', path.join(server.root, 'own-folder'))
  await openWorkspaceFolder(server, workspace)
  await join(server, joining, workspace)
  const panelId = await openFixturePanel(joining)
  await fixturePage(joining, panelId)
  await strip(server).getByRole('button', { name: 'Take control' }).click()
  await expect(strip(joining), 'the joining copy now watches').toBeVisible({ timeout: 15_000 })

  await test.step('watching, the joining copy\'s panel shows its page live from the server\'s program', async () => {
    await expect(frame(joining.page, panelId)).toHaveAttribute('data-extension-mode', 'content')
    expect(((await fixturePage(joining, panelId)).program as FixtureProgram).cwd.startsWith(server.root), 'the program is the server copy\'s').toBe(true)
  })

  // Sub-phase 3 REQ-012 AC3: a watching screen's page takes no press, so Write's handler never
  // runs (no read-back at all); before, the press reached the page and the server refused the write.
  await test.step('the user presses Write: the strip nudges, the page\'s Write never runs, and the server copy\'s storage has none', async () => {
    // Focusing the panel is this screen's own view, not a change: the nudge that follows is the Write's.
    await focusPanel(asFixture(joining), panelId)
    await expect(strip(joining)).not.toHaveAttribute('data-nudge', '')
    await pressInPanel(asFixture(joining), panelId, '[data-write]')
    await expect(strip(joining), 'the control strip nudges').toHaveAttribute('data-nudge', '')
    await expect(strip(joining).locator('[data-control-body]')).toHaveText("This screen isn't in control, so nothing changed.")
    // The refusal is reported at the press; nothing follows it, so a short settle is enough.
    // eslint-disable-next-line playwright/no-wait-for-timeout -- proving a handler never ran
    await joining.page.waitForTimeout(1_000)
    expect(await writeAnswered(panelId), `Write never ran, so nothing asked the server for ${key}`).toBe(false)
    expect(storageFilesHolding(server.root, value), 'no storage under the server copy holds it').toEqual([])
  })

  await test.step('the joining copy takes control: the same press writes the value, in the server copy\'s workspace storage', async () => {
    await strip(joining).getByRole('button', { name: 'Take control' }).click()
    await expect(strip(joining)).toHaveCount(0)
    await pressInPanel(asFixture(joining), panelId, '[data-write]')
    await expect.poll(async () => (await fixturePage(joining, panelId)).writeResult, { message: 'Write read the value back' }).toBe(value)
    // Storage is written a moment after the set (debounced): polled until the file holds it.
    await expect.poll(() => storageFilesHolding(server.root, value), { message: 'the server copy\'s workspace storage holds the value' })
      .toEqual([path.join(workspace, '.cooperate', 'extensions', SERVER_FIXTURE_ID, 'storage.json')])
  })
})

test('T-E-23.3.16 a watching joining copy\'s extension page takes no typing and no press: its field stays empty, its own program is never asked, and the strip flashes; in control both work', async ({ serverPair }) => {
  test.setTimeout(240_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const fieldValue = (panelId: string) => inPanel<string>(joining.app, joining.page, panelId, 'document.querySelector("[data-note-field]").value')

  // Arrange: the fixture on the server copy only; the joining copy joins and opens a panel of
  // it, then the server window takes control, so the joining copy watches.
  await installServerFixture(server, 'a', path.join(server.root, 'own-folder'))
  await openWorkspaceFolder(server, workspace)
  await join(server, joining, workspace)
  const panelId = await openFixturePanel(joining)
  const { program } = await fixturePage(joining, panelId)
  const programPid = (program as FixtureProgram).pid
  expect(await programApiRequests(programPid), 'the program has had no API check yet').toBe(0)
  await strip(server).getByRole('button', { name: 'Take control' }).click()
  await expect(strip(joining), 'the joining copy now watches').toBeVisible({ timeout: 15_000 })

  await test.step('the user clicks the page\'s field and types: nothing is typed, and the strip flashes', async () => {
    await pressInPanel(asFixture(joining), panelId, '[data-note-field]')
    await typeInPanel(asFixture(joining), panelId, 'typed while watching')
    await expect(strip(joining), 'the strip flashes').toHaveAttribute('data-flash', 'pulse')
    expect(await fieldValue(panelId), 'the field stays empty').toBe('')
  })

  await test.step('the user presses API check: the strip flashes, the page\'s handler never runs and its program is never asked', async () => {
    // The typing's flash ends first (2.5 s), so the flash that follows is the press's.
    await expect(strip(joining)).not.toHaveAttribute('data-flash', /./, { timeout: 5_000 })
    await pressInPanel(asFixture(joining), panelId, '[data-api-check]')
    await expect(strip(joining), 'the strip flashes').toHaveAttribute('data-flash', 'pulse')
    // A refused press is reported at the press; nothing follows it, so a short settle is enough.
    // eslint-disable-next-line playwright/no-wait-for-timeout -- proving a handler and a request never ran
    await joining.page.waitForTimeout(1_000)
    const page = await fixturePage(joining, panelId)
    expect(page.apiAttempts, 'the press never reached the page').toBe(0)
    expect(page.apiCheck, 'no answer, so no 409 shows in the page').toBeNull()
    expect(await programApiRequests(programPid), 'the program was never asked').toBe(0)
  })

  await test.step('the joining copy takes control: the same press reaches the page and its program answers', async () => {
    await strip(joining).getByRole('button', { name: 'Take control' }).click()
    await expect(strip(joining)).toHaveCount(0)
    await pressInPanel(asFixture(joining), panelId, '[data-api-check]')
    await expect.poll(async () => (await fixturePage(joining, panelId)).apiCheck, { message: 'the program answered' }).toMatchObject({ ok: true })
    expect((await fixturePage(joining, panelId)).apiAttempts).toBe(1)
    expect(await programApiRequests(programPid)).toBe(1)
    // The same typing now lands, so the empty field above was the watching block's doing.
    await pressInPanel(asFixture(joining), panelId, '[data-note-field]')
    await typeInPanel(asFixture(joining), panelId, 'typed in control')
    await expect.poll(() => fieldValue(panelId)).toBe('typed in control')
  })
})

/** A copy as the chat helpers take it, in `workspace`. */
const asChat = (copy: PairCopy, workspace: string) => ({ workspace, userData: copy.userData, page: copy.page, app: copy.app }) as Parameters<typeof installFauxResponder>[0]
/** The extensions this copy's own app keeps installed (not removed): its own list, never a server's. */
const ownInstalled = async (copy: PairCopy) => (await copy.page.evaluate(() => window.electronAPI.extensionInstalled()))
  .filter(view => !view.removed).map(view => view.id)

/** Arrange: the server copy shows the folder; the joining copy joins it, then the server window
 *  takes control and starts a chat there whose agent asks to install the notes fixture. Returns
 *  the chat and its panel on the joining copy, which watches; both copies' cards show Install. */
async function installAskedAtServer({ server, joining }: { server: PairCopy; joining: PairCopy }) {
  return test.step('a chat at the server copy\'s window asks to install Notes Fixture in the joined folder', async () => {
    const workspace = path.join(server.root, 'workspace')
    const folder = writeFixtureExtension(server.home, 'notes-fixture')
    await openWorkspaceFolder(server, workspace)
    await installFauxResponder(asChat(server, workspace), EXTENSION_AGENT)
    await openFauxGate(asChat(server, workspace))
    await join(server, joining, workspace)
    await strip(server).getByRole('button', { name: 'Take control' }).click()
    await expect(strip(joining), 'the joining copy now watches').toBeVisible({ timeout: 15_000 })
    const chat = await startPiPanel(asChat(server, workspace), { x: 260, y: 160 }, script([{ name: 'extension_add', args: { folder } }]))
    await expect(installCard(server.page, 'notes-fixture')).toHaveAttribute('data-install-card-state', 'install', { timeout: 30_000 })
    await expect.poll(() => joining.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), chat.panelId), { timeout: 20_000 }).toBeTruthy()
    const surface = await focusPanel(asChat(joining, workspace), chat.panelId)
    /** The user's press on the joining copy's card, its chat panel brought in front first. */
    const press = async (label: string, focus = true) => {
      if (focus) await focusPanel(asChat(joining, workspace), chat.panelId)
      await installCard(surface, 'notes-fixture').last().getByRole('button', { name: label, exact: true }).click()
    }
    /** The joining copy takes control, brings the chat panel in front, and the server window takes control back. */
    const watchInFront = async () => {
      await strip(joining).getByRole('button', { name: 'Take control' }).click()
      await expect(strip(joining)).toHaveCount(0)
      await focusPanel(asChat(joining, workspace), chat.panelId)
      await strip(server).getByRole('button', { name: 'Take control' }).click()
      await expect(strip(joining)).toBeVisible({ timeout: 15_000 })
    }
    return { workspace, chat, surface, card: installCard(surface, 'notes-fixture'), press, watchInFront }
  }, { box: true })
}

test('T-E-23.3.04 the joining copy in control presses Install on the server\'s request: it installs on the server copy only, and both cards show ready with Show me and Manage; Show me opens the server\'s extension there', {
  annotation: [
    { type: 'requirement', description: 'REQ-003: When the joining copy in control approves an install request from the server, the extension shall be installed on the server only.' },
    { type: 'requirement', description: 'REQ-003: When the install completes, the app shall show the ready card with Show me and Manage on both copies.' },
    { type: 'requirement', description: 'REQ-003: When a user presses Show me on the joining copy, the app shall open the server’s extension in the joined workspace.' },
  ],
}, async ({ serverPair }) => {
  const installJourneyTimeout = 240_000
  const pendingCardTimeout = 15_000
  const serverUpdateTimeout = 30_000
  test.setTimeout(installJourneyTimeout)
  const { server, joining } = serverPair
  const { workspace, chat, surface, card, press } = await installAskedAtServer(serverPair)
  const serverCard = installCard(server.page, 'notes-fixture')
  const buttons = (shown: typeof card) => shown.getByRole('button')

  await test.step('the joining copy\'s card is the server\'s request: Install and Not now', async () => {
    await expect(card).toHaveAttribute('data-install-card-state', 'install', { timeout: pendingCardTimeout })
    await expect(buttons(card)).toHaveText([extensionsText.card.install, extensionsText.card.notNow])
  })

  await test.step('the joining copy takes control and presses Install: the server copy installs it, the joining copy\'s own app doesn\'t', async () => {
    await strip(joining).getByRole('button', { name: 'Take control' }).click()
    await expect(strip(joining)).toHaveCount(0)
    await press(extensionsText.card.install)
    await expect.poll(() => ownInstalled(server), { message: 'installed on the server copy', timeout: serverUpdateTimeout }).toContain('notes-fixture')
    expect(await ownInstalled(joining), 'nothing installed on the joining copy').not.toContain('notes-fixture')
  })

  await test.step('both cards follow: ready, with Show me and Manage', async () => {
    for (const shown of [card, serverCard]) await expect(shown).toHaveCount(0, { timeout: serverUpdateTimeout })
    await setChatDetails(joining.page, 'Shown', surface)
    // The server copy follows the same chat view while it watches.
    for (const shown of [card, serverCard]) {
      await expect(shown).toHaveAttribute('data-install-card-state', 'ready', { timeout: serverUpdateTimeout })
      await expect(buttons(shown)).toHaveText([extensionsText.card.showMe, extensionsText.card.manage])
    }
  })

  await test.step('Show me on the joining copy opens the server\'s extension in the joined workspace, at the board its agent made', async () => {
    // Wait for the agent's panel to reach the joining copy before closing it from there.
    const turns = await turnsDone(surface).count()
    await focusPanel(asChat(joining, workspace), chat.panelId)
    await send(surface, script([{ name: 'data_new', args: { extension: 'notes-fixture', name: 'Vendor renewal' } }]))
    await expect(turnsDone(surface)).toHaveCount(turns + 1, { timeout: serverUpdateTimeout })
    const created = await newPanel(joining.page, [])
    await closePanels(joining.page, created)
    await expect.poll(() => extensionPanels(joining.page), { message: 'the agent-opened panel is closed' }).toStrictEqual([])

    await press(extensionsText.card.showMe)
    const shown = await newPanel(joining.page, [])
    await expect(frame(joining.page, shown)).toHaveAttribute('data-extension-mode', 'content', { timeout: serverUpdateTimeout })
    await expect(frame(joining.page, shown)).toHaveAttribute('aria-label', 'Vendor renewal')
    expect(await ownInstalled(joining), 'still not installed on the joining copy').not.toContain('notes-fixture')
  })
})

test('T-E-23.3.05 a watching joining copy presses Install: nothing installs, the control strip nudges, and the card is unchanged on both copies', async ({ serverPair }) => {
  test.setTimeout(240_000)
  const { server, joining } = serverPair
  const { card, press, watchInFront } = await installAskedAtServer(serverPair)
  const serverCard = installCard(server.page, 'notes-fixture')
  await watchInFront()

  await test.step('the watching copy presses Install: the strip nudges and says nothing changed', async () => {
    await expect(card).toHaveAttribute('data-install-card-state', 'install', { timeout: 15_000 })
    await expect(strip(joining)).not.toHaveAttribute('data-nudge', '')
    await press(extensionsText.card.install, false)
    await expect(strip(joining), 'the control strip nudges').toHaveAttribute('data-nudge', '')
    await expect(strip(joining).locator('[data-control-body]')).toHaveText("This screen isn't in control, so nothing changed.")
  })

  await test.step('nothing installed on either copy, and both cards still ask, with no error', async () => {
    // The nudge came with the server's reply to the press, so the server has already judged it.
    expect(await ownInstalled(server), 'not installed on the server copy').not.toContain('notes-fixture')
    expect(await ownInstalled(joining), 'not installed on the joining copy').not.toContain('notes-fixture')
    for (const shown of [card, serverCard]) {
      await expect(shown).toHaveAttribute('data-install-card-state', 'install')
      await expect(shown.locator('[data-install-card-error]')).toHaveCount(0)
    }
  })
})

test('T-E-23.3.06 the server copy replaces variant a with b and reloads it: both copies\' panels show build b on the same new program, and neither keeps the old one', async ({ serverPair }) => {
  test.setTimeout(300_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const shown = async (copy: PairCopy, panelId: string) => { const page = await fixturePage(copy, panelId); return { build: page.build, pid: (page.program as FixtureProgram).pid } }

  // Arrange: variant a on the server copy; the joining copy joins and opens its panel, which the
  // server window shows too; a terminal agent at the server window in the joined folder.
  await installServerFixture(server, 'a', path.join(server.root, 'own-folder'))
  await openWorkspaceFolder(server, workspace)
  await join(server, joining, workspace)
  const panelId = await openFixturePanel(joining)
  await expect.poll(() => server.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), panelId), { timeout: 20_000 }).toBeTruthy()
  const before = await shown(joining, panelId)
  expect(before.build).toBe('a')
  expect(await shown(server, panelId), 'both copies show the one program').toEqual(before)
  await strip(server).getByRole('button', { name: 'Take control' }).click()
  const terminal = await readyActorTerminal(server.page, { x: 80, y: 520 })
  const atServer = { page: server.page, app: server.app, home: server.home, terminal } as unknown as ExtensionFixture

  await test.step('the server copy replaces the fixture with variant b and reloads it, as the agent does', async () => {
    await installFromTerminal(atServer, writeFixtureExtension(server.home, 'server-fixture-b'))
    const reloaded = await cateJson<Record<string, unknown>>(atServer, terminal, 'extension', 'reload', SERVER_FIXTURE_ID)
    expect(reloaded, 'the checked reload finished, with the server window\'s panel reloaded').toMatchObject({ extension: SERVER_FIXTURE_ID, version: 2, reloaded: [panelId] })
  })

  await test.step('both panels show build b on the same program, a new one', async () => {
    await expect.poll(async () => (await shown(server, panelId)).build, { timeout: 30_000 }).toBe('b')
    const after = await shown(server, panelId)
    await expect.poll(() => shown(joining, panelId), { message: 'the joining copy\'s panel is on the server window\'s program', timeout: 30_000 }).toEqual(after)
    expect(after.pid, 'not the old program').not.toBe(before.pid)
    expect(processAlive(after.pid), 'the program both show runs').toBe(true)
  })
})

test('T-E-23.3.24 an extension removed on the server copy can be installed again from the joining copy: the chat\'s new card shows Install, and it installs on the server copy', async ({ serverPair }) => {
  test.setTimeout(300_000)
  const { server, joining } = serverPair
  const { workspace, chat, surface, press } = await installAskedAtServer(serverPair)
  const cards = installCard(surface, 'notes-fixture')
  const folder = appFolder(server.home, 'notes-fixture')

  await test.step('installed from the joining copy, in control', async () => {
    await strip(joining).getByRole('button', { name: 'Take control' }).click()
    await expect(strip(joining)).toHaveCount(0)
    await press(extensionsText.card.install)
    await expect(cards).toHaveCount(0, { timeout: 30_000 })
    await setChatDetails(joining.page, 'Shown')
    await expect(cards.first()).toHaveAttribute('data-install-card-state', 'ready', { timeout: 30_000 })
  })

  await test.step('the server window\'s Settings › Extensions: Remove… → Remove', async () => {
    const dialog = server.page.locator('[data-settings-dialog]')
    const entry = dialog.locator('[data-extension-entry="notes-fixture"]')
    await server.page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'extensions' }))
    await entry.locator('[data-extension-entry-remove]').click()
    const confirm = server.page.getByRole('dialog').filter({ hasText: fill(settings.extensions.removeDialog.title, { name: 'Notes Fixture' }) })
    await confirm.getByRole('button', { name: settings.extensions.removeDialog.confirm, exact: true }).click()
    await expect(entry).toHaveCount(0)
    await server.page.evaluate(() => window.__cateE2E!.closeSettings())
    await expect.poll(() => ownInstalled(server), { message: 'removed on the server copy' }).not.toContain('notes-fixture')
    await expect(cards.first(), 'the first card says it was removed').toHaveAttribute('data-install-card-state', 'removed', { timeout: 15_000 })
  })

  await test.step('the chat asks again: the joining copy\'s new card shows Install with the version, and Install there installs on the server copy', async () => {
    await focusPanel(asChat(joining, workspace), chat.panelId)
    await send(surface, script([{ name: 'extension_add', args: { folder } }]))
    await expect(cards).toHaveCount(2, { timeout: 30_000 })
    const again = cards.last()
    await expect(again).toHaveAttribute('data-install-card-state', 'install', { timeout: 30_000 })
    await expect(again.locator('[data-install-card-version]')).toHaveText(fill(extensionsText.card.version, { version: 1 }))
    await expect(again.getByRole('button')).toHaveText([extensionsText.card.install, extensionsText.card.notNow])
    await press(extensionsText.card.install)
    await expect(again).toHaveAttribute('data-install-card-state', 'ready', { timeout: 30_000 })
    expect(await ownInstalled(server), 'installed again on the server copy').toContain('notes-fixture')
    expect(await ownInstalled(joining), 'never on the joining copy').not.toContain('notes-fixture')
  })
})
