// Always-on server — one canvas on every screen — Phase: 23, sub-phase 2 (REQ-019, REQ-020, REQ-021, REQ-022); sub-phase 3 Phase A (REQ-009), Phase B (REQ-011 to REQ-017)
// Test Plans: always-on-server §4.5.1–§4.5.4, always-on-server-fixes §4.4.1, §4.6
// The server copy and a joining copy (fixtures/server-pair.ts `serverPair`: each copy its
// own profile, home, serve folder and runtime install under one temporary root). The
// joining copy joins the server copy's workspace folder over the loopback join channel
// (fixtures/remote-connection.ts `connectLoopback`). Panels are opened, moved, resized,
// named and closed through the canvas's e2e hooks (`window.__cateE2E`), as the gestures
// end in the same store actions; what each window shows is read the same way. "Within
// a second" is a poll that gives up one second after the change was made. The reload
// prompt is the renderer's own external-edit event (`onWorkspaceExternalEdit`), counted in
// the server window. "Quit the joining copy" closes that app the way a person quits it.
// Windows stay hidden (launchApp keeps them off screen); the server window's sleep offer
// is answered "Leave it as it is". A folder with nothing saved is a new empty folder under
// the server copy's root; "no window showing it" is the server window on another folder,
// and then no server window at all (Quit and Keep Server Running).
// In T-E-23.2.16 the server window takes control (its strip's Take control) before its
// own change, and the joining copy takes it back before its close (REQ-020).
// Control (§4.5.2–§4.5.3): each copy is a computer named by its CATE_E2E_COMPUTER_NAME
// ("Server Copy", "Joining Copy"); the control strip (`[data-control-strip]`) is read and
// its Take control button clicked as a person does. A refused input is a real mouse drag
// of a panel's tab bar, from its empty end and from the panel's title (`[data-window-title]`)
// (the nudge proves it was refused; the place is read through the e2e
// hooks, though a drag in a window kept off screen may not move a panel even when allowed). Refused
// typing is real keys through the page into a terminal's input field (focused, as a click
// does); that they reached nothing is read once keys typed after them on the screen in
// control have run in the same terminal. "Freeze the
// joining copy" stops its main process (SIGSTOP), so it answers no pings, until the
// server copy marks it gone (three missed 15 s pings), then lets it go on (SIGCONT).
// The agent's command is a raw first-party COOPERATE_API call (fixtures/workspace-cli-terminal.ts
// `invokeCateApi`) with the endpoint and token read out of a terminal the server window
// opened before the join; main forwards it to the server window, which draws it. A
// person's change in the server window is made through its e2e hooks (the same store
// actions a gesture ends in); that it never reached the joining copy is read once the
// agent's next panel, sent after it, has arrived there. A tab is switched by a real
// click on a canvas window's tab (the same tab pill a tabs-only workspace shows).
// A screen's own state (§4.5.4, REQ-022): a dock window is made with the canvas's e2e hook (the
// same move a tab's "Move to New Window" ends in); "restarts" is `relaunchJoining` (a clean
// quit, then the same profile), and what is kept on that computer is read from its `screen-states.json`.
// PDFs (sub-phase 3 §4.4.1): a made-up two-page PDF (the extract fixture) is put in the
// server copy's folder. The joining copy opens it the three ways a file reaches it: a real
// double-click in its file tree, a panel the server window opened (the live layout), and
// the server's bare path, as the agent's activity links and Needs input name it (the
// canvas's `openFile` hook, the same call those links end in). A PDF that opened shows its
// page's canvas; one read from this computer's disk shows the path check's error instead.
// Limit: both copies share this machine's disk, so the server's bare path is readable here
// too; the panel's file (read through the hooks) is what shows it goes to the server.
// Saved layouts across the copies (T-E-23.3.32, REQ-009 with S2 REQ-022): a made-up PDF and a
// made-up Markdown file in the server copy's folder, opened in the server window with the
// canvas's `openFile` hook and saved as a layout with the `saveLayout` hook (what the Saved
// Layouts dialog's save ends in); each copy loads the other's layout with the `loadLayout` hook
// (the dialog's open). A loaded Markdown editor opens in its rendered preview
// (`[data-markdown-preview]`). The panel's file is read through the hooks too, for the
// shared-disk limit above.
// Unsaved work (T-E-23.3.22, REQ-017): the editor's file is a made-up one in the server copy's
// folder, opened on the joining copy with the canvas's `openFile` hook and typed into with real
// keys; "unsaved" is its title's marker (`•`) and the file on disk unchanged. The extension
// page is the server fixture (fixtures/server-extensions.ts), installed on the server copy;
// "not reloaded" is a mark left in its page's window that a reload would clear. The drop and
// rejoin is the E2E fault hook (`runtimeE2eFault` drop), as T-E-23.3.13 does; REQ-017 AC3 names
// only a change of control for the page, so the page is checked after that.
// A change made on the server (T-E-23.3.26, REQ-012 with S2 REQ-020 AC2): the editor's file is a
// made-up one, with a space in its name, in the server copy's folder, opened on the joining copy
// with the canvas's `openFile` hook (its panel's file is then a locator on the server). The server
// window takes control, so the joining copy watches. "A program on the server writes it" is this
// test writing the file on disk; "a save in the server window" is real keys in the server window's
// editor and ⌘S / Ctrl+S. That the joining copy's editor was told, not reopened, is a mark left on
// its editor element, which a remount would drop.
// A silent folder watch (T-E-23.3.36, REQ-012 with S2 REQ-020 AC2, GAP-046): made-up file opened on
// the joining copy by the server's plain path, as the two-Mac round does. Once a first write shows
// both watches started, each window's watch of the folder is stopped through its own
// `electronAPI.fsWatchStop` (what a busy fseventsd amounts to: events minutes late); the write,
// then the delete, is this test changing the file on disk. The deleted note is the editor's
// conflict banner (`role="alert"` in the panel).
// Each screen's own unsaved mark (T-E-23.3.27, REQ-017): two made-up files open on both copies;
// one is typed into with real keys on the joining copy, the other on the server window, neither
// saved. "The other copy shows no mark" is read once a panel opened after the typing has reached
// it (changes arrive in order). The disk write is this test writing the file. The close warning
// is main's unsaved-changes question (`dialog.showMessageBox`), stubbed in each copy to answer
// Cancel and record what it was asked; the close is a real click on the window's Close button.
// The editor nobody edited is one of the marker files: the server window's edited one would now
// ask about its edits on the server window (T-E-23.3.28).
// Another screen's unsaved edits (T-E-23.3.28, REQ-017, GAP-039): made-up files;
// the joining copy types with real keys, then the server window takes control (the strip's Take
// control) and closes with a real click on the window's Close button. The question is main's
// unsaved-changes one (`dialog.showMessageBox`), stubbed in the server copy to record what it was
// asked and answer by its button's label. That the joining copy's edits have reached the server
// is read through the server window's own question (`controlUnsavedElsewhere`) before the close.
// The joining copy's note is the transient notice (`[data-testid="transient-notice"]`), read as
// soon as the close is answered; it holds about six seconds, then goes by itself. The close
// shortcut is real keys (⌘W, Ctrl+W elsewhere) in the server window with the editor focused (a
// hidden window's menu takes no key equivalents; the window's own shortcut handler runs it).
// Closes made at once after Take control back (T-E-23.3.29): six editors, each placed below the
// last so the first ones are out of view and not drawn; closed with the canvas's e2e hook (the
// store close a Close button ends in); "in the saved layout" is the server's workspace.json.
// A slow or dropped join (T-E-23.3.30): the link is the loopback fault hook's `link` (three
// seconds each way), then its `drop` (the join comes back by itself); the joining copy's
// question is main's, stubbed to record and answer Cancel. The agent's close (T-E-23.3.31,
// GAP-039) is `cooperate panel close` typed in a coding agent's terminal the server
// window opened before the join; the agent opens both editors itself (`cooperate editor open`),
// as it may close only its own; any question main asks in the server copy is recorded, and none
// may come.
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright'
import { connectLoopback } from './fixtures/remote-connection'
import { bringNodeIntoView, closeApp, focusHiddenWindow, waitForFirstPaint } from './fixtures/electron-app'
import { test, expect, chooseQuitAndKeepRunning, clickServerTray, openWorkspaceFolder, COMPUTER_NAMES } from './fixtures/server-pair'
import { cate, invokeCateApi, readCateApiEnv, readyActorTerminal, readyTerminal, runInCateTerminal } from './fixtures/workspace-cli-terminal'
import { inPanel, pressInPanel, typeInPanel, type ExtensionFixture } from './fixtures/extensions'
import { focusPanel, installFauxResponder, openFauxGate, startPiPanel } from './fixtures/faux-pi'
import { fixturePage, installServerFixture, openFixturePanel } from './fixtures/server-extensions'

/** A window's canvas nodes, keyed by the panel each shows. */
const nodesByPanel = (page: Page) => page.evaluate(() => Object.fromEntries(window.__cateE2E!.nodes()
  .map(node => [node.panelId, { id: node.id, origin: node.origin, size: node.size }])))

/** Within a second of the change, as REQ-019 AC1 asks at home. */
const WITHIN_A_SECOND = 1_000

/** The folder's layout file as it is now (empty: not written yet). */
const readLayout = (file: string) => { try { return readFileSync(file, 'utf8') } catch { return '' } }

test('T-E-23.2.16 a panel opened, moved, resized, named and closed on the joining copy shows in the server window within a second, and the server\'s change shows on the joining copy; no reload prompt; each keeps its own zoom', async ({ serverPair }) => {
  test.setTimeout(150_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  let panelId = ''

  await test.step('the server copy has the folder open; the joining copy joins it; each window has its own zoom', async () => {
    await openWorkspaceFolder(server, workspace)
    await connectLoopback(joining.page, workspace)
    await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
    await server.page.evaluate(() => {
      const counted = window as unknown as { reloadPrompts: number }
      counted.reloadPrompts = 0
      window.electronAPI.onWorkspaceExternalEdit?.(() => { counted.reloadPrompts += 1 })
    })
    // The joining copy shows the server window's canvas, not one of its own.
    const serverCanvas = await server.page.evaluate(() => window.__cateE2E!.activeCanvasPanelId())
    await expect.poll(() => joining.page.evaluate(() => window.__cateE2E!.activeCanvasPanelId()), { message: 'the joining copy shows the server window\'s canvas', timeout: 15_000 }).toBe(serverCanvas)
    await server.page.evaluate(() => window.__cateE2E!.setZoom(0.6, true))
    await joining.page.evaluate(() => window.__cateE2E!.setZoom(1.4, true))
  })

  await test.step('a panel opened on the joining copy shows in the server window', async () => {
    const nodeId = await joining.page.evaluate(() => window.__cateE2E!.createEditor({ x: 300, y: 200 }))
    panelId = await joining.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)!.panelId, nodeId)
    // The first change also waits for both windows to become views of the model.
    await expect.poll(async () => Object.keys(await nodesByPanel(server.page)), { message: 'the server window shows the new panel', timeout: 15_000 }).toContain(panelId)
  })

  await test.step('moved on the joining copy: the server window shows it within a second', async () => {
    const nodeId = (await nodesByPanel(joining.page))[panelId].id
    await joining.page.evaluate(id => window.__cateE2E!.moveNode(id, { x: 820, y: 140 }), nodeId)
    await expect.poll(async () => (await nodesByPanel(server.page))[panelId]?.origin, { message: 'moved in the server window', timeout: WITHIN_A_SECOND }).toEqual({ x: 820, y: 140 })
  })

  await test.step('resized on the joining copy: the server window shows it within a second', async () => {
    const nodeId = (await nodesByPanel(joining.page))[panelId].id
    await joining.page.evaluate(id => window.__cateE2E!.resizeNode(id, { width: 640, height: 420 }), nodeId)
    await expect.poll(async () => (await nodesByPanel(server.page))[panelId]?.size, { message: 'resized in the server window', timeout: WITHIN_A_SECOND }).toEqual({ width: 640, height: 420 })
  })

  await test.step('named on the joining copy: the server window shows the name within a second', async () => {
    await joining.page.evaluate(id => window.__cateE2E!.namePanel(id, 'release-notes'), panelId)
    await expect.poll(() => server.page.evaluate(id => window.__cateE2E!.panelIdentity(id)?.name, panelId),
      { message: 'named in the server window', timeout: WITHIN_A_SECOND }).toBe('release-notes')
  })

  await test.step('moved in the server window: the joining copy shows it within a second', async () => {
    // The joining copy took control when it joined (REQ-020 AC1): the server window takes it to work there.
    await strip(server.page).getByRole('button', { name: 'Take control' }).click()
    await expect(strip(server.page)).toHaveCount(0)
    const nodeId = (await nodesByPanel(server.page))[panelId].id
    await server.page.evaluate(id => window.__cateE2E!.moveNode(id, { x: 100, y: 500 }), nodeId)
    await expect.poll(async () => (await nodesByPanel(joining.page))[panelId]?.origin, { message: 'moved on the joining copy', timeout: WITHIN_A_SECOND }).toEqual({ x: 100, y: 500 })
  })

  await test.step('closed on the joining copy: gone from the server window within a second', async () => {
    await strip(joining.page).getByRole('button', { name: 'Take control back' }).click()
    await expect(strip(joining.page)).toHaveCount(0)
    await joining.page.evaluate(id => window.__cateE2E!.closePanel(id), panelId)
    await expect.poll(async () => Object.keys(await nodesByPanel(server.page)), { message: 'gone from the server window', timeout: WITHIN_A_SECOND }).not.toContain(panelId)
  })

  await test.step('no reload prompt came up, and each window kept its own zoom', async () => {
    expect(await server.page.evaluate(() => (window as unknown as { reloadPrompts: number }).reloadPrompts)).toBe(0)
    expect(await server.page.evaluate(() => window.__cateE2E!.zoom())).toBeCloseTo(0.6)
    expect(await joining.page.evaluate(() => window.__cateE2E!.zoom())).toBeCloseTo(1.4)
  })
})

test('T-E-23.2.17 panels left from the joining copy, with the server window closed, are where they were left when the server window opens after the joining copy quits', async ({ serverPair }) => {
  test.setTimeout(150_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  let panelId = ''

  await test.step('the server copy has the folder open, the joining copy joins, then the server\'s windows close (Quit and Keep Server Running)', async () => {
    await openWorkspaceFolder(server, workspace)
    await connectLoopback(joining.page, workspace)
    await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
    // A person works on the canvas the joining copy shows once it has joined: the server window's
    // (its own canvas from before the join is replaced by it, and a panel left on that one goes with it).
    const serverCanvas = await server.page.evaluate(() => window.__cateE2E!.activeCanvasPanelId())
    await expect.poll(() => joining.page.evaluate(() => window.__cateE2E!.activeCanvasPanelId()), { message: 'the joining copy shows the server window\'s canvas', timeout: 15_000 }).toBe(serverCanvas)
    await chooseQuitAndKeepRunning(server)
    await expect.poll(() => server.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), { message: 'every server window closes' }).toBe(0)
  })

  await test.step('on the joining copy a panel is opened and moved; the joining copy quits', async () => {
    const nodeId = await joining.page.evaluate(() => window.__cateE2E!.createEditor({ x: 300, y: 200 }))
    panelId = await joining.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)!.panelId, nodeId)
    await joining.page.evaluate(id => window.__cateE2E!.moveNode(id, { x: 640, y: 360 }), nodeId)
    // The change has reached the server copy: its layout file has the panel where it was left.
    await expect.poll(() => readLayout(path.join(workspace, '.cooperate', 'workspace.json')), { message: 'the server copy saved the change', timeout: 15_000 }).toContain('"x": 640')
    await closeApp(joining.app)
  })

  await test.step('the server window opens: the canvas is as the joining copy left it', async () => {
    const reopened = server.app.waitForEvent('window')
    await clickServerTray(server, 'server-tray-open')
    const page = await reopened
    await waitForFirstPaint(page, '[data-canvas-panel-id]')
    await expect.poll(async () => (await nodesByPanel(page))[panelId]?.origin, { message: 'the panel is where it was left', timeout: 15_000 }).toEqual({ x: 640, y: 360 })
  })
})

/** Open an editor on the joining copy and move it to `x`. */
async function leavePanel(joining: Page, x: number): Promise<void> {
  const nodeId = await joining.evaluate(() => window.__cateE2E!.createEditor({ x: 300, y: 200 }))
  await joining.evaluate(([id, to]) => window.__cateE2E!.moveNode(id, { x: to, y: 360 }), [nodeId, x] as const)
}

test('T-E-23.2.40 on a folder the server copy has nothing saved for, with its window on another folder, the panel left from the joining copy is saved by the server copy', async ({ serverPair }) => {
  test.setTimeout(150_000)
  const { server, joining } = serverPair
  const fresh = path.join(server.root, 'fresh')
  mkdirSync(fresh, { recursive: true })

  await test.step('the server window shows another folder; the joining copy joins a folder with nothing saved', async () => {
    await openWorkspaceFolder(server, path.join(server.root, 'other'))
    await connectLoopback(joining.page, fresh)
    await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
  })

  await test.step('a panel left there from the joining copy is in the server copy\'s layout file', async () => {
    await leavePanel(joining.page, 640)
    await expect.poll(() => readLayout(path.join(fresh, '.cooperate', 'workspace.json')), { message: 'the server copy saved the panel where it was left', timeout: 15_000 }).toContain('"x": 640')
  })
})

test('T-E-23.2.41 on a folder the server copy has nothing saved for, with no server window at all, the panel left from the joining copy is saved by the server copy', async ({ serverPair }) => {
  test.setTimeout(150_000)
  const { server, joining } = serverPair
  const fresh = path.join(server.root, 'fresh')
  mkdirSync(fresh, { recursive: true })

  await test.step('the server copy closes its windows (Quit and Keep Server Running); the joining copy joins a folder with nothing saved', async () => {
    await chooseQuitAndKeepRunning(server)
    await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
    await expect.poll(() => server.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), { message: 'every server window closes' }).toBe(0)
    await connectLoopback(joining.page, fresh)
  })

  await test.step('a panel left there from the joining copy is in the server copy\'s layout file', async () => {
    await leavePanel(joining.page, 720)
    await expect.poll(() => readLayout(path.join(fresh, '.cooperate', 'workspace.json')), { message: 'the server copy saved the panel where it was left', timeout: 15_000 }).toContain('"x": 720')
  })
})

test('T-E-23.2.33 a joined screen\'s own view and dock windows are kept on that computer: after the joining copy restarts and rejoins, its zoom and its dock window with the panel in it are back, and the server copy\'s window has neither', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const { server } = serverPair
  const workspace = path.join(server.root, 'workspace')
  let panelId = ''

  await test.step('the joining copy joins, zooms to 1.4 and moves a panel into a window of its own', async () => {
    await joinPair(server, serverPair.joining, workspace)
    const joining = serverPair.joining.page
    const serverCanvas = await server.page.evaluate(() => window.__cateE2E!.activeCanvasPanelId())
    await expect.poll(() => joining.evaluate(() => window.__cateE2E!.activeCanvasPanelId()), { message: 'the joining copy shows the server window\'s canvas', timeout: 15_000 }).toBe(serverCanvas)
    const nodeId = await joining.evaluate(() => window.__cateE2E!.createEditor({ x: 300, y: 200 }))
    panelId = await joining.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)!.panelId, nodeId)
    await expect.poll(async () => Object.keys(await nodesByPanel(server.page)), { message: 'the server window shows the panel', timeout: 15_000 }).toContain(panelId)
    await joining.evaluate(() => window.__cateE2E!.setZoom(1.4, true))
    expect(await joining.evaluate(id => window.__cateE2E!.detachPanel(id), panelId), 'the panel moved into a dock window').toBe(true)
    await expect.poll(() => joining.evaluate(() => window.__cateE2E!.dockWindowPanelIds()), { message: 'the joining copy\'s dock window has the panel' }).toContain(panelId)
    // Saved on this computer (the joining copy's profile), not in the server's folder.
    await expect.poll(() => readLayout(path.join(serverPair.joining.userData, 'screen-states.json')), { message: 'the joining copy kept its own state', timeout: 15_000 }).toContain(panelId)
  })

  await test.step('the joining copy restarts and rejoins: its zoom and its dock window with the panel are back', async () => {
    const joining = await serverPair.relaunchJoining()
    const joinedId = () => joining.page.evaluate(root => window.__cateE2E!.workspaceList().find(item => item.rootPath.endsWith(root))?.id ?? '', workspace)
    await expect.poll(joinedId, { message: 'the joined workspace is back', timeout: 30_000 }).not.toBe('')
    await joining.page.evaluate(id => window.__cateE2E!.selectWorkspace(id), await joinedId())
    await expect.poll(() => joining.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), { message: 'the dock window is open again', timeout: 30_000 }).toBe(2)
    await expect.poll(() => joining.page.evaluate(() => window.__cateE2E!.dockWindowPanelIds()), { message: 'with the panel in it', timeout: 15_000 }).toContain(panelId)
    await expect.poll(() => joining.page.evaluate(() => window.__cateE2E!.zoom()), { message: 'the joining copy\'s own zoom', timeout: 15_000 }).toBeCloseTo(1.4)
  })

  await test.step('the server copy\'s window has no dock window and its own zoom', async () => {
    expect(await server.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
    expect(await server.page.evaluate(() => window.__cateE2E!.zoom())).not.toBeCloseTo(1.4)
  })
})

/** The control strip of a window, or none. */
const strip = (page: Page) => page.locator('[data-control-strip]')

/** The server copy opens its folder and the joining copy joins it (the sleep offer answered). */
async function joinPair(server: Parameters<typeof openWorkspaceFolder>[0], joining: Parameters<typeof openWorkspaceFolder>[0], workspace: string): Promise<void> {
  await openWorkspaceFolder(server, workspace)
  await connectLoopback(joining.page, workspace)
  await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
}

test('T-E-23.2.18 joining takes control: the server window shows "Controlled from" the joining computer with Take control; taking it there tells the joining copy it lost control, and taking it back tells the server window; with one screen nothing about control shows', async ({ serverPair }) => {
  test.setTimeout(150_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')

  await test.step('one screen (the server window alone): no control strip', async () => {
    await openWorkspaceFolder(server, workspace)
    await expect.poll(() => server.page.evaluate(() => window.__cateE2E!.activeCanvasPanelId()), { message: 'the server window shows the folder\'s canvas', timeout: 15_000 }).toBeTruthy()
    await expect(strip(server.page)).toHaveCount(0)
  })

  await test.step('the joining copy joins and takes control; the server window says so with Take control; the joining copy shows nothing about control', async () => {
    await connectLoopback(joining.page, workspace)
    await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
    await expect(strip(server.page)).toBeVisible({ timeout: 15_000 })
    await expect(strip(server.page).locator('[data-control-title]')).toHaveText(`Controlled from ${COMPUTER_NAMES.joining}`)
    await expect(strip(server.page).locator('[data-control-body]')).toHaveText('You can watch here. Take control to work here.')
    await expect(strip(server.page).getByRole('button')).toHaveText('Take control')
    await expect(strip(joining.page)).toHaveCount(0)
  })

  await test.step('Take control in the server window: its strip goes at once; the joining copy is told it lost control, with Take control back', async () => {
    await strip(server.page).getByRole('button', { name: 'Take control' }).click()
    await expect(strip(server.page)).toHaveCount(0)
    await expect(strip(joining.page).locator('[data-control-title]')).toHaveText(`${COMPUTER_NAMES.server} took control`, { timeout: 5_000 })
    await expect(strip(joining.page).locator('[data-control-body]')).toHaveText('You can watch here until you take it back.')
  })

  await test.step('Take control back on the joining copy: nobody is asked; now the server window is told it lost control', async () => {
    await strip(joining.page).getByRole('button', { name: 'Take control back' }).click()
    await expect(strip(joining.page)).toHaveCount(0)
    await expect(strip(server.page).locator('[data-control-title]')).toHaveText(`${COMPUTER_NAMES.joining} took control`, { timeout: 5_000 })
    await expect(strip(server.page).getByRole('button')).toHaveText('Take control back')
  })
})

test('T-E-23.2.19 a screen not in control can\'t move a panel or type in a terminal: a drag, from the tab bar or by the title, is refused with a 2.5 s nudge and keys typed there reach nothing; it still follows the other screen\'s changes live', async ({ serverPair }) => {
  test.setTimeout(150_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  let panelId = ''

  await test.step('the joining copy joins (in control) and opens a panel; the server window shows it', async () => {
    await joinPair(server, joining, workspace)
    const nodeId = await joining.page.evaluate(() => window.__cateE2E!.createEditor({ x: 300, y: 200 }))
    panelId = await joining.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)!.panelId, nodeId)
    await expect.poll(async () => Object.keys(await nodesByPanel(server.page)), { message: 'the server window shows the new panel', timeout: 15_000 }).toContain(panelId)
    await expect(strip(server.page)).toBeVisible({ timeout: 15_000 })
  })

  await test.step('dragging the panel in the server window is refused: the strip nudges', async () => {
    const before = (await nodesByPanel(server.page))[panelId]
    const bar = server.page.locator(`[data-node-id="${before.id}"] .dock-tab-bar`).first()
    const box = await bar.boundingBox()
    expect(box, 'the panel\'s tab bar is on screen').not.toBeNull()
    await server.page.mouse.move(box!.x + box!.width - 30, box!.y + box!.height / 2)
    await server.page.mouse.down()
    await server.page.mouse.move(box!.x + box!.width + 170, box!.y + box!.height / 2 + 120, { steps: 8 })
    await server.page.mouse.up()
    await expect(strip(server.page)).toHaveAttribute('data-nudge', '')
    await expect(strip(server.page).locator('[data-control-body]')).toHaveText("This screen isn't in control, so nothing changed.")
    // The place checks here and below can't fail in a window kept off screen: a drag there
    // doesn't move a panel even with the input gate off. The nudge is what fails then; the
    // refusal itself is T-I-23.2.23's (main, `not-in-control`) and the renderer unit's.
    expect((await nodesByPanel(server.page))[panelId].origin, 'the panel did not move').toEqual(before.origin)
    // After 2.5 s the strip says what it said before.
    await expect(strip(server.page).locator('[data-control-body]')).toHaveText('You can watch here. Take control to work here.', { timeout: 4_000 })
    await expect(strip(server.page)).not.toHaveAttribute('data-nudge', '')
    // Like the server window's place check above, this one can't fail off screen.
    expect((await nodesByPanel(joining.page))[panelId].origin, 'nothing moved on the joining copy either').toEqual(before.origin)
  })

  await test.step('dragging the panel by its title in the server window is refused too: the strip nudges', async () => {
    // The strip is at rest again (the step above waited out the last nudge), so this nudge is the title drag's.
    await expect(strip(server.page)).not.toHaveAttribute('data-nudge', '')
    const before = (await nodesByPanel(server.page))[panelId]
    const title = server.page.locator(`[data-node-id="${before.id}"] [data-window-title]`).first()
    const box = await title.boundingBox()
    expect(box, 'the panel\'s title is on screen').not.toBeNull()
    await server.page.mouse.move(box!.x + 60, box!.y + box!.height / 2)
    await server.page.mouse.down()
    await server.page.mouse.move(box!.x + 260, box!.y + box!.height / 2 + 120, { steps: 8 })
    await server.page.mouse.up()
    await expect(strip(server.page)).toHaveAttribute('data-nudge', '')
    await expect(strip(server.page).locator('[data-control-body]')).toHaveText("This screen isn't in control, so nothing changed.")
    // As above, the place check can't fail in a window kept off screen.
    expect((await nodesByPanel(server.page))[panelId].origin, 'the panel did not move').toEqual(before.origin)
  })

  await test.step('keys typed into a terminal in the server window reach nothing; the same keys on the joining copy, in control, run', async () => {
    // Placed in the server window's view, in the free space left of the editor (its view
    // does not follow the joining copy's, and a free spot keeps the place asked for): a
    // terminal out of a window's view lets go of its input field (TerminalPanel's
    // IntersectionObserver), so there would be nothing there to type into.
    const terminalNode = await readyTerminal(joining.page, (page, point) => page.evaluate(p => window.__cateE2E!.createTerminal(p), point), { x: -360, y: 250 })
    const terminalPanel = await joining.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)!.panelId, terminalNode)
    await expect.poll(async () => Object.keys(await nodesByPanel(server.page)), { message: 'the server window shows the terminal', timeout: 15_000 }).toContain(terminalPanel)
    const serverNode = (await nodesByPanel(server.page))[terminalPanel].id
    const serverText = () => server.page.evaluate(id => window.__cateE2E!.terminalText(id) ?? '', serverNode)
    await expect.poll(serverText, { message: 'the server window shows the terminal\'s prompt', timeout: 30_000 }).not.toBe('')
    // Typed through the page, as a person types: the terminal's own input field has focus.
    await server.page.locator(`[data-node-id="${serverNode}"] .xterm-helper-textarea`).focus()
    await server.page.keyboard.type('echo typed-$((40+2))-watching')
    await server.page.keyboard.press('Enter')
    await expect(strip(server.page)).toHaveAttribute('data-nudge', '')
    // The same keys on the screen in control arrive (sent after the refused ones).
    await joining.page.locator(`[data-node-id="${terminalNode}"] .xterm-helper-textarea`).focus()
    await joining.page.keyboard.type('echo typed-$((50+5))-in-control')
    await joining.page.keyboard.press('Enter')
    await expect.poll(serverText, { message: 'the keys typed on the joining copy ran', timeout: 15_000 }).toContain('typed-55-in-control')
    expect(await serverText(), 'the keys typed in the server window reached nothing').not.toContain('typed-$((40+2))-watching')
    expect(await serverText(), 'nor ran').not.toContain('typed-42-watching')
  })

  await test.step('it still follows live: moved on the joining copy, the server window shows it within a second', async () => {
    const nodeId = (await nodesByPanel(joining.page))[panelId].id
    await joining.page.evaluate(id => window.__cateE2E!.moveNode(id, { x: 900, y: 120 }), nodeId)
    await expect.poll(async () => (await nodesByPanel(server.page))[panelId]?.origin, { message: 'moved in the server window', timeout: WITHIN_A_SECOND }).toEqual({ x: 900, y: 120 })
  })
})

test('T-E-23.2.20 the joining copy in control freezes: once it is marked gone the server window is in control and the notice goes; the joining copy back, it takes control again', async ({ serverPair }) => {
  test.setTimeout(240_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')

  await test.step('the joining copy joins and is in control', async () => {
    await joinPair(server, joining, workspace)
    await expect(strip(server.page)).toBeVisible({ timeout: 15_000 })
  })

  await test.step('frozen: within about a minute the server window\'s notice goes', async () => {
    process.kill(joining.pid, 'SIGSTOP')
    try {
      await expect(strip(server.page)).toHaveCount(0, { timeout: 90_000 })
    } finally {
      process.kill(joining.pid, 'SIGCONT')
    }
  })

  await test.step('back again, the joining copy rejoins and takes control: the server window watches', async () => {
    await expect(strip(server.page).locator('[data-control-title]')).toHaveText(`Controlled from ${COMPUTER_NAMES.joining}`, { timeout: 60_000 })
    await expect(strip(joining.page)).toHaveCount(0)
  })
})

test('T-E-23.2.29 the server window not in control: the agent\'s panel it draws reaches the joining copy; a person\'s change made there, New chat in its sidebar, are refused', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  let api = { api: '', token: '' }

  await test.step('before the join, the server window opens a terminal (the agent\'s way in)', async () => {
    await openWorkspaceFolder(server, workspace)
    await expect.poll(() => server.page.evaluate(() => window.__cateE2E!.activeCanvasPanelId()), { message: 'the server window shows the folder\'s canvas', timeout: 15_000 }).toBeTruthy()
    const terminal = await readyTerminal(server.page, (page, point) => page.evaluate(p => window.__cateE2E!.createTerminal(p), point), { x: 120, y: 120 })
    api = await readCateApiEnv(server.page, terminal)
  })

  await test.step('the joining copy joins and takes control', async () => {
    await connectLoopback(joining.page, workspace)
    await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
    await expect(strip(server.page)).toBeVisible({ timeout: 15_000 })
  })

  await test.step('the agent opens a panel, drawn by the server window: the joining copy shows it (AC4)', async () => {
    const created = await invokeCateApi(api, 'cate.canvas.createPanel', { type: 'editor' })
    const panelId = String((created.result as { panelId?: unknown } | undefined)?.panelId ?? '')
    expect(panelId, `createPanel answered ${JSON.stringify(created)}`).not.toBe('')
    await expect.poll(async () => Object.keys(await nodesByPanel(joining.page)), { message: 'the joining copy shows the agent\'s panel', timeout: 15_000 }).toContain(panelId)
  })

  await test.step('a person\'s change in the server window goes nowhere: the agent\'s next panel arrives, that one never does (AC2)', async () => {
    const nodeId = await server.page.evaluate(() => window.__cateE2E!.createEditor({ x: 900, y: 500 }))
    const personPanel = await server.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)!.panelId, nodeId)
    const next = await invokeCateApi(api, 'cate.canvas.createPanel', { type: 'editor' })
    const nextPanel = String((next.result as { panelId?: unknown } | undefined)?.panelId ?? '')
    await expect.poll(async () => Object.keys(await nodesByPanel(joining.page)), { message: 'the agent\'s next panel reaches the joining copy', timeout: 15_000 }).toContain(nextPanel)
    expect(Object.keys(await nodesByPanel(joining.page)), 'the person\'s panel never reached the joining copy').not.toContain(personPanel)
  })

  await test.step('New chat in the server window\'s sidebar makes nothing and the strip nudges', async () => {
    const before = (await nodesByPanel(server.page))
    await server.page.locator('[data-nav-new-chat]').first().click()
    await expect(strip(server.page)).toHaveAttribute('data-nudge', '')
    expect(Object.keys(await nodesByPanel(server.page)).sort(), 'no chat window was made').toEqual(Object.keys(before).sort())
  })
})

test('T-E-23.2.30 switching tabs on a screen not in control only changes what that screen looks at: the click goes through without a nudge; the joining copy\'s front tab stays', async ({ serverPair }) => {
  test.setTimeout(150_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const frontTab = (page: Page, nodeId: string) => page.locator(`[data-node-id="${nodeId}"] [data-tab-panel-id]:not(.dock-tab-inactive)`).first().getAttribute('data-tab-panel-id')
  let nodeId = ''
  let first = ''
  let second = ''

  await test.step('the joining copy (in control) opens a window with two tabs; the server window shows both', async () => {
    await joinPair(server, joining, workspace)
    const serverCanvas = await server.page.evaluate(() => window.__cateE2E!.activeCanvasPanelId())
    await expect.poll(() => joining.page.evaluate(() => window.__cateE2E!.activeCanvasPanelId()), { message: 'the joining copy shows the server window\'s canvas', timeout: 15_000 }).toBe(serverCanvas)
    nodeId = await joining.page.evaluate(() => window.__cateE2E!.createEditor({ x: 300, y: 200 }))
    first = await joining.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)!.panelId, nodeId)
    // The first editor has a window title until another tab joins its stack.
    await expect(server.page.locator(`[data-panel-host="${first}"]`), 'the server window shows the first editor').toBeVisible()
    second = await joining.page.evaluate(id => window.__cateE2E!.addEditorTab(id), nodeId)
    await expect(strip(server.page)).toBeVisible({ timeout: 15_000 })
    await expect(server.page.locator(`[data-node-id="${nodeId}"] [data-tab-panel-id]`)).toHaveCount(2, { timeout: 15_000 })
    await joining.page.locator(`[data-node-id="${nodeId}"] [data-tab-panel-id="${first}"]`).click()
    await expect.poll(() => frontTab(joining.page, nodeId), { message: 'the joining copy is also showing the first tab' }).toBe(first)
  })

  await test.step('a click on the tab behind, in the server window, brings it to the front there only', async () => {
    await expect.poll(() => frontTab(server.page, nodeId), { message: 'the first tab stays in front after the second is added elsewhere' }).toBe(first)
    await server.page.locator(`[data-node-id="${nodeId}"] [data-tab-panel-id="${second}"]`).click()
    await expect.poll(() => frontTab(server.page, nodeId), { message: 'the server window shows the tab it clicked' }).toBe(second)
    await expect(strip(server.page)).not.toHaveAttribute('data-nudge', '')
    expect(await frontTab(joining.page, nodeId), 'the joining copy keeps its own front tab').toBe(first)
  })
})

/** A made-up PDF (two pages of filler text; the extract fixture). */
const SAMPLE_PDF = path.resolve(__dirname, '../src/runtime/extract/fixtures/workspace-two-pages.pdf')
const documentPanel = (page: Page, panelId: string) => page.locator(`[data-panel-host="${panelId}"]`)
/** The joining copy's document panel for a file, by its name. */
const joinedPanelFor = (page: Page, name: string) => page.evaluate(file => window.__cateE2E!.panelIdsOfType('document')
  .find(id => String(window.__cateE2E!.panelRecord(id)?.filePath ?? '').endsWith(`/${file}`)) ?? null, name)

test('T-E-23.3.11 PDFs in the joined folder open on the joining copy from its file tree, from a panel the server window opened, and from the server\'s own path', async ({ serverPair }) => {
  test.setTimeout(150_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  mkdirSync(workspace, { recursive: true })
  for (const name of ['from-tree.pdf', 'from-server.pdf', 'from-agent.pdf']) copyFileSync(SAMPLE_PDF, path.join(workspace, name))

  await test.step('the joining copy joins the server copy\'s folder', async () => {
    await joinPair(server, joining, workspace)
    const serverCanvas = await server.page.evaluate(() => window.__cateE2E!.activeCanvasPanelId())
    await expect.poll(() => joining.page.evaluate(() => window.__cateE2E!.activeCanvasPanelId()), { message: 'the joining copy shows the server window\'s canvas', timeout: 15_000 }).toBe(serverCanvas)
  })

  await test.step('opened from the joining copy\'s file tree: its first page shows', async () => {
    await joining.page.getByText('Files', { exact: true }).click()
    await joining.page.getByText('from-tree.pdf', { exact: true }).dblclick()
    await expect.poll(() => joinedPanelFor(joining.page, 'from-tree.pdf'), { message: 'a panel for the file opened' }).not.toBeNull()
    const panelId = (await joinedPanelFor(joining.page, 'from-tree.pdf'))!
    await expect(documentPanel(joining.page, panelId).locator('[data-pdf-viewer] canvas').first()).toBeVisible({ timeout: 15_000 })
  })

  await test.step('opened in the server window: the joining copy\'s panel shows its first page', async () => {
    await strip(server.page).getByRole('button', { name: 'Take control' }).click()
    await expect(strip(server.page)).toHaveCount(0)
    await server.page.evaluate(file => window.__cateE2E!.openFile(file, { x: 900, y: 120 }), path.join(workspace, 'from-server.pdf'))
    await expect.poll(() => joinedPanelFor(joining.page, 'from-server.pdf'), { message: 'the server window\'s panel reached the joining copy', timeout: 15_000 }).not.toBeNull()
    const panelId = (await joinedPanelFor(joining.page, 'from-server.pdf'))!
    await expect(documentPanel(joining.page, panelId).locator('[data-pdf-viewer] canvas').first()).toBeVisible({ timeout: 15_000 })
  })

  await test.step('opened on the joining copy by the server\'s own path: read from the server, with no path check from this computer', async () => {
    await strip(joining.page).getByRole('button', { name: 'Take control back' }).click()
    await expect(strip(joining.page)).toHaveCount(0)
    const serverPath = path.join(workspace, 'from-agent.pdf')
    const panelId = await joining.page.evaluate(file => window.__cateE2E!.openFile(file, { x: 200, y: 600 }), serverPath)
    await expect(documentPanel(joining.page, panelId).locator('[data-pdf-viewer] canvas').first()).toBeVisible({ timeout: 15_000 })
    // Both copies share this machine's disk, so the page shows either way; the panel's
    // file is what says it was read from the server (its locator, not the bare path).
    const filePath = await joining.page.evaluate(id => window.__cateE2E!.panelRecord(id)?.filePath, panelId)
    expect(filePath, 'the panel names the file on the server').toMatch(/^[a-z-]+:\/\/[^/]+\//)
    expect(filePath).toContain('from-agent.pdf')
    await expect(documentPanel(joining.page, panelId)).not.toContainText('outside allowed directories')
  })
})

test('T-E-23.3.32 a layout saved in the server window opens its PDF and Markdown file on the joining copy, and one saved on the joining copy opens them in the server window', async ({ serverPair }) => {
  test.setTimeout(150_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  mkdirSync(workspace, { recursive: true })
  copyFileSync(SAMPLE_PDF, path.join(workspace, 'made-up.pdf'))
  writeFileSync(path.join(workspace, 'made-up-notes.md'), '# Made-up notes\n\nA line of made-up text for the saved layout.\n')
  const editorFor = (page: Page) => page.evaluate(() => window.__cateE2E!.panelIdsOfType('editor')
    .find(id => String(window.__cateE2E!.panelRecord(id)?.filePath ?? '').endsWith('made-up-notes.md')) ?? null)
  const fileOf = (page: Page, panelId: string) => page.evaluate(id => String(window.__cateE2E!.panelRecord(id)?.filePath ?? ''), panelId)

  await test.step('the joining copy joins; the server window takes control, opens the two files and saves them as a layout', async () => {
    await joinPair(server, joining, workspace)
    const serverCanvas = await server.page.evaluate(() => window.__cateE2E!.activeCanvasPanelId())
    await expect.poll(() => joining.page.evaluate(() => window.__cateE2E!.activeCanvasPanelId()), { message: 'the joining copy shows the server window\'s canvas', timeout: 15_000 }).toBe(serverCanvas)
    await strip(server.page).getByRole('button', { name: 'Take control' }).click()
    await expect(strip(server.page)).toHaveCount(0)
    await server.page.evaluate(file => window.__cateE2E!.openFile(file, { x: 120, y: 120 }), path.join(workspace, 'made-up.pdf'))
    await server.page.evaluate(file => window.__cateE2E!.openFile(file, { x: 900, y: 120 }), path.join(workspace, 'made-up-notes.md'))
    await server.page.evaluate(() => window.__cateE2E!.saveLayout('Made-up review'))
  })

  await test.step('loaded on the joining copy: the PDF shows its first page and the editor shows the file\'s text, both read from the server', async () => {
    await strip(joining.page).getByRole('button', { name: 'Take control back' }).click()
    await expect(strip(joining.page)).toHaveCount(0)
    expect(await joining.page.evaluate(() => window.__cateE2E!.loadLayout('Made-up review'))).toBe(true)
    await expect.poll(() => joinedPanelFor(joining.page, 'made-up.pdf'), { message: 'the layout\'s PDF panel opened' }).not.toBeNull()
    const pdf = (await joinedPanelFor(joining.page, 'made-up.pdf'))!
    await expect(documentPanel(joining.page, pdf).locator('[data-pdf-viewer] canvas').first()).toBeVisible({ timeout: 15_000 })
    await expect(documentPanel(joining.page, pdf)).not.toContainText('outside allowed directories')
    expect(await fileOf(joining.page, pdf), 'the PDF panel names the file on the server').toMatch(/^[a-z-]+:\/\/[^/]+\//)
    await expect.poll(() => editorFor(joining.page), { message: 'the layout\'s editor opened' }).not.toBeNull()
    const editor = (await editorFor(joining.page))!
    await expect(documentPanel(joining.page, editor).locator('[data-markdown-preview]')).toContainText('A line of made-up text for the saved layout.', { timeout: 15_000 })
    expect(await fileOf(joining.page, editor), 'the editor names the file on the server').toMatch(/^[a-z-]+:\/\/[^/]+\//)
  })

  await test.step('saved on the joining copy and loaded in the server window: the server\'s own paths, and the PDF shows its first page', async () => {
    await joining.page.evaluate(() => window.__cateE2E!.saveLayout('Made-up from the joining copy'))
    await strip(server.page).getByRole('button', { name: 'Take control' }).click()
    await expect(strip(server.page)).toHaveCount(0)
    expect(await server.page.evaluate(() => window.__cateE2E!.loadLayout('Made-up from the joining copy'))).toBe(true)
    await expect.poll(() => joinedPanelFor(server.page, 'made-up.pdf'), { message: 'the layout\'s PDF panel opened in the server window' }).not.toBeNull()
    const pdf = (await joinedPanelFor(server.page, 'made-up.pdf'))!
    expect(await fileOf(server.page, pdf), 'the server window\'s panel holds its own plain path').toBe(path.join(workspace, 'made-up.pdf'))
    await expect(documentPanel(server.page, pdf).locator('[data-pdf-viewer] canvas').first()).toBeVisible({ timeout: 15_000 })
    const editor = (await editorFor(server.page))!
    expect(await fileOf(server.page, editor)).toBe(path.join(workspace, 'made-up-notes.md'))
    await expect(documentPanel(server.page, editor).locator('[data-markdown-preview]')).toContainText('A line of made-up text for the saved layout.', { timeout: 15_000 })
  })
})

test('T-E-23.3.12 a PDF deleted on the server copy, opened again on the joining copy, shows the panel\'s plain load error', async ({ serverPair }) => {
  test.setTimeout(150_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  mkdirSync(workspace, { recursive: true })
  copyFileSync(SAMPLE_PDF, path.join(workspace, 'gone.pdf'))

  await test.step('the joining copy joins and opens the PDF; its first page shows', async () => {
    await joinPair(server, joining, workspace)
    const serverCanvas = await server.page.evaluate(() => window.__cateE2E!.activeCanvasPanelId())
    await expect.poll(() => joining.page.evaluate(() => window.__cateE2E!.activeCanvasPanelId()), { message: 'the joining copy shows the server window\'s canvas', timeout: 15_000 }).toBe(serverCanvas)
    const panelId = await joining.page.evaluate(file => window.__cateE2E!.openFile(file, { x: 200, y: 200 }), path.join(workspace, 'gone.pdf'))
    await expect(documentPanel(joining.page, panelId).locator('[data-pdf-viewer] canvas').first()).toBeVisible({ timeout: 15_000 })
    await joining.page.evaluate(id => window.__cateE2E!.closePanel(id), panelId)
  })

  await test.step('deleted on the server copy and opened again: the plain load error, never a path check', async () => {
    rmSync(path.join(workspace, 'gone.pdf'))
    const panelId = await joining.page.evaluate(file => window.__cateE2E!.openFile(file, { x: 200, y: 200 }), path.join(workspace, 'gone.pdf'))
    const panel = documentPanel(joining.page, panelId)
    // The failed state's message (documentStates.tsx `DocumentFailedState`; it has no role or test id).
    await expect(panel.locator('.text-status-failed')).toBeVisible({ timeout: 15_000 })
    await expect(panel.locator('[data-pdf-viewer] canvas')).toHaveCount(0)
    await expect(panel).not.toContainText('outside allowed directories')
    await expect(panel).not.toContainText('Access denied')
  })
})

// ---------------------------------------------------------------------------------------
// Sub-phase 3 Phase B (§4.6): a watching screen. The joining copy joins (in control) and
// then the server window takes control, so the joining copy watches ("Lost", its strip
// reads "Server Copy took control"). Focus is read in the page (`document.activeElement`,
// the canvas's `nodes()` `active`). The flash (T-E-23.3.20) is timed in the page: a press
// is dispatched on a panel there (the same capture gate a real press meets) with the time
// taken just before, and a MutationObserver stamps when the strip gains `data-flash`;
// running animations are the Web Animations API's `getAnimations()`. Reduce Motion is
// Playwright's `emulateMedia`. Cursors (T-E-23.3.25) are `getComputedStyle(...).cursor` on the
// shipped elements: an editor, a terminal, a previewed Markdown file (the canvas's `openFile`
// and `setMarkdownPreview` hooks) and a chat's message, sent to the scripted faux agent
// (fixtures/faux-pi.ts). The focus keys (T-E-23.3.15) are real keys through the page (⌃Tab,
// ⌘↑ / Ctrl+↑); "no caret" is no keyboard focus in a panel and no Monaco editor marked
// `focused`, and "changes nothing" is each editor's scroll unchanged. The reload key
// (T-E-23.3.19) is checked as the Settings key is (Test Plan §9 Q1: menu keys don't fire
// off screen): it reaches the window unprevented, then the menu item that carries it is
// run on that window, made the focused one without showing it (`focusHiddenWindow`).
// Limit: the flash's press is a dispatched event, not a hardware one; T-E-23.2.19's real
// drags show the gate takes those.
// ---------------------------------------------------------------------------------------

/** The joining copy joins, then the server window takes control: the joining copy watches. */
async function joiningWatches(server: Parameters<typeof openWorkspaceFolder>[0], joining: Parameters<typeof openWorkspaceFolder>[0]): Promise<void> {
  await expect(strip(server.page)).toBeVisible({ timeout: 15_000 })
  await strip(server.page).getByRole('button', { name: 'Take control' }).click()
  await expect(strip(joining.page).locator('[data-control-title]')).toHaveText(`${COMPUTER_NAMES.server} took control`, { timeout: 5_000 })
}

/** Whether keyboard focus is inside any panel of the page. */
const focusInPanel = (page: Page) => page.evaluate(() => !!document.activeElement?.closest('[data-node-id], [data-panel-host]'))

test('T-E-23.3.15 the joining copy, with an editor focused, loses control: no node is focused and the editor has no focus; then ⌃Tab moves the ring only, no panel takes keyboard focus and ⌘↑ changes nothing', async ({ serverPair }) => {
  test.setTimeout(150_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  let nodeId = '', second = ''

  await test.step('the joining copy (in control) opens two long editors and focuses one', async () => {
    await joinPair(server, joining, workspace)
    nodeId = await joining.page.evaluate(() => window.__cateE2E!.createEditor({ x: 300, y: 120 }))
    second = await joining.page.evaluate(() => window.__cateE2E!.createEditor({ x: 1000, y: 120 }))
    for (const id of [nodeId, second]) {
      const panel = await joining.page.evaluate(node => window.__cateE2E!.nodes().find(entry => entry.id === node)!.panelId, id)
      await joining.page.evaluate(target => window.__cateE2E!.editorSetValue(target, Array.from({ length: 400 }, (_, i) => `line ${i + 1} of made-up text`).join('\n')), panel)
    }
    await expect.poll(async () => Object.keys(await nodesByPanel(server.page)).length, { message: 'the server window shows both editors', timeout: 15_000 }).toBe(2)
    const panelId = await joining.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)!.panelId, nodeId)
    await joining.page.evaluate(id => window.__cateE2E!.focusPanel(id), panelId)
    await joining.page.locator(`[data-node-id="${nodeId}"] .monaco-editor textarea`).first().focus()
    await expect.poll(() => focusInPanel(joining.page), { message: 'the editor has keyboard focus' }).toBe(true)
    await expect.poll(() => joining.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)!.active, nodeId), { message: 'the editor\'s node is focused' }).toBe(true)
  })

  await test.step('the server window takes control: on the joining copy no node is focused and no panel holds focus', async () => {
    await joiningWatches(server, joining)
    await expect.poll(() => joining.page.evaluate(() => window.__cateE2E!.nodes().filter(node => node.active || node.selected).length), { message: 'no node is focused or selected' }).toBe(0)
    expect(await focusInPanel(joining.page), 'no panel holds keyboard focus').toBe(false)
    expect(await joining.page.evaluate(() => window.__cateE2E!.activePanelId()), 'no active panel').toBeNull()
  })

  // Matt's ruling, 2026-12-11 (GAP-021, REQ-011 AC2): the focus keys move the ring only.
  // Found in the app: ⌃Tab put keyboard focus and a blinking caret in the editor, and ⌘↑
  // then moved its caret (to the top, scrolling it there).
  const ringed = () => joining.page.evaluate(() => window.__cateE2E!.nodes().filter(node => node.active).map(node => node.id))
  const caret = () => joining.page.evaluate(() => ({
    inPanel: !!document.activeElement?.closest('[data-node-id], [data-panel-host]'),
    focusedEditors: document.querySelectorAll('.monaco-editor.focused').length,
  }))

  await test.step('both editors are scrolled down with the wheel (a watching screen\'s own view)', async () => {
    for (const id of [nodeId, second]) {
      // The window is narrower than two editors: this screen's own view is moved to each.
      await bringNodeIntoView(joining.page, id, { x: 40, y: 60 })
      await expect.poll(() => editorScroll(joining.page, id), { message: 'the editor shows its scrollbar' }).toBeGreaterThanOrEqual(0)
      const box = (await joining.page.locator(`[data-node-id="${id}"] .monaco-editor`).first().boundingBox())!
      await joining.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await joining.page.mouse.wheel(0, 600)
      await expect.poll(() => editorScroll(joining.page, id), { message: 'the editor scrolled' }).toBeGreaterThan(0)
    }
    expect(await caret(), 'no panel holds keyboard focus before the keys').toEqual({ inPanel: false, focusedEditors: 0 })
    expect(await ringed(), 'no panel is ringed before the keys').toEqual([])
  })

  await test.step('⌃Tab rings one panel; no panel takes keyboard focus and no editor shows a caret; ⌘↑ then moves neither editor and leaves the ring and focus as they were', async () => {
    const scrolls = { [nodeId]: await editorScroll(joining.page, nodeId), [second]: await editorScroll(joining.page, second) }
    await joining.page.keyboard.press('Control+Tab')
    await expect.poll(ringed, { message: 'one panel is ringed' }).toHaveLength(1)
    // Focus would follow the ring within a frame or two (scheduleEditorFocus): give it time to.
    // eslint-disable-next-line playwright/no-wait-for-timeout -- proving an absence: a late focus would land within this time
    await joining.page.waitForTimeout(500)
    expect(await caret(), 'no keyboard focus in a panel, no editor caret').toEqual({ inPanel: false, focusedEditors: 0 })
    await joining.page.keyboard.press('ControlOrMeta+ArrowUp')
    // eslint-disable-next-line playwright/no-wait-for-timeout -- proving an absence: a caret move scrolls at once
    await joining.page.waitForTimeout(300)
    expect({ [nodeId]: await editorScroll(joining.page, nodeId), [second]: await editorScroll(joining.page, second) }, 'neither editor moved').toEqual(scrolls)
    expect(await ringed(), 'the ring is where ⌃Tab left it').toHaveLength(1)
    expect(await caret(), 'still no keyboard focus in a panel, no editor caret').toEqual({ inPanel: false, focusedEditors: 0 })
    await expect(strip(joining.page)).not.toHaveAttribute('data-flash', /.*/)
  })

  await test.step('a second ⌃Tab moves the ring to the other panel, still with no keyboard focus in a panel', async () => {
    const [first] = await ringed()
    await joining.page.keyboard.press('Control+Tab')
    await expect.poll(async () => (await ringed())[0], { message: 'the ring moved' }).not.toBe(first)
    expect(await ringed()).toHaveLength(1)
    // eslint-disable-next-line playwright/no-wait-for-timeout -- proving an absence: a late focus would land within this time
    await joining.page.waitForTimeout(500)
    expect(await caret(), 'no keyboard focus in a panel, no editor caret').toEqual({ inPanel: false, focusedEditors: 0 })
  })
})

test('T-E-23.3.20 a refused press on the watching copy flashes the strip at once and restarts it on a second press; with Reduce Motion it is steady and runs no animation', async ({ serverPair }) => {
  test.setTimeout(150_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  let nodeId = ''

  await test.step('the joining copy watches, with an editor open', async () => {
    await joinPair(server, joining, workspace)
    nodeId = await joining.page.evaluate(() => window.__cateE2E!.createEditor({ x: 300, y: 200 }))
    await joiningWatches(server, joining)
    // The test build turns animations off for steady geometry; this case times one, so it
    // turns that style off in this window.
    await joining.page.evaluate(() => { const style = document.querySelector<HTMLStyleElement>('style[data-cate-e2e-no-animations]'); if (style) style.disabled = true })
  })

  /** Press the panel in the page; resolve with how long until the strip flashed, and what it then shows. */
  const pressAndTime = (id: string) => joining.page.evaluate(node => new Promise<{ ms: number; flash: string | null; body: string | null; running: number }>(resolve => {
    const bar = document.querySelector('[data-control-strip]')!
    const target = document.querySelector(`[data-node-id="${node}"]`)!
    const before = bar.getAttribute('data-flash-parity')
    let t0 = 0
    const observer = new MutationObserver(() => {
      if (!bar.hasAttribute('data-flash') || bar.getAttribute('data-flash-parity') === before) return
      observer.disconnect()
      resolve({ ms: performance.now() - t0, flash: bar.getAttribute('data-flash'), body: bar.querySelector('[data-control-body]')!.textContent, running: bar.getAnimations().filter(a => a.playState === 'running').length })
    })
    observer.observe(bar, { attributes: true })
    t0 = performance.now()
    target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }))
  }), id)

  await test.step('a press: within 50 ms the strip has data-flash="pulse", the nudge text and one running animation', async () => {
    const first = await pressAndTime(nodeId)
    expect(first.ms, 'the flash starts within 50 ms').toBeLessThan(50)
    expect(first.flash).toBe('pulse')
    expect(first.body).toBe("This screen isn't in control, so nothing changed.")
    expect(first.running, 'one running animation').toBe(1)
  })

  await test.step('a second press at 1.0 s starts the pulse again: its time is back under 100 ms', async () => {
    // eslint-disable-next-line playwright/no-wait-for-timeout -- the case is a second press 1.0 s after the first
    await joining.page.waitForTimeout(1_000)
    await pressAndTime(nodeId)
    const time = await joining.page.evaluate(() => Number(document.querySelector('[data-control-strip]')!.getAnimations()[0]?.currentTime ?? -1))
    expect(time, 'the animation restarted').toBeGreaterThanOrEqual(0)
    expect(time).toBeLessThan(100)
    // The lit time runs from the latest press: still lit 2.4 s after it, back at rest by 3 s.
    // eslint-disable-next-line playwright/no-wait-for-timeout -- the lit time is measured from the latest press
    await joining.page.waitForTimeout(2_300)
    await expect(strip(joining.page)).toHaveAttribute('data-flash', 'pulse')
    await expect(strip(joining.page)).not.toHaveAttribute('data-flash', /.*/, { timeout: 1_000 })
  })

  await test.step('with Reduce Motion a press gives data-flash="steady" and no running animation', async () => {
    await joining.page.emulateMedia({ reducedMotion: 'reduce' })
    const steady = await pressAndTime(nodeId)
    expect(steady.flash).toBe('steady')
    expect(steady.running, 'no animation runs').toBe(0)
    await joining.page.emulateMedia({ reducedMotion: 'no-preference' })
  })
})

test('T-E-23.3.25 watching, nothing in a panel shows a text cursor; the strip\'s button keeps its own; after Take control the shipped text cursors are back', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const targets: Record<string, string> = {}

  await test.step('the joining copy (in control) opens an editor, a terminal, a previewed Markdown document and a chat with a message in it', async () => {
    mkdirSync(workspace, { recursive: true })
    writeFileSync(path.join(workspace, 'notes.md'), '# Made-up notes\n\nA paragraph of made-up text.\n')
    // The chat's agent is the scripted faux one, so the message gets its answer.
    const fixture = { workspace, userData: joining.userData, page: joining.page, app: joining.app } as Parameters<typeof installFauxResponder>[0]
    await installFauxResponder(fixture, '() => fauxAssistantMessage("Noted.")')
    await openFauxGate({ ...fixture, userData: server.userData, page: server.page, app: server.app })
    await joinPair(server, joining, workspace)
    const editor = await joining.page.evaluate(() => window.__cateE2E!.createEditor({ x: 200, y: 150 }))
    const terminal = await readyTerminal(joining.page, (page, point) => page.evaluate(p => window.__cateE2E!.createTerminal(p), point), { x: 900, y: 150 })
    const doc = await joining.page.evaluate(file => window.__cateE2E!.openFile(file, { x: 1500, y: 150 }), path.join(workspace, 'notes.md'))
    await joining.page.evaluate(id => window.__cateE2E!.setMarkdownPreview(id, true), doc)
    const chat = await startPiPanel(fixture, { x: 200, y: 700 }, 'Made-up note to keep')
    // Four panels are wider than the window: this screen's own view is zoomed out to show them all.
    await joining.page.evaluate(() => { window.__cateE2E!.setZoom(0.4, true); window.__cateE2E!.setViewport({ x: 0, y: 0 }) })
    targets.monaco = `[data-node-id="${editor}"] .monaco-mouse-cursor-text`
    targets.xterm = `[data-node-id="${terminal}"] .xterm`
    targets.preview = `[data-panel-host="${doc}"] [data-markdown-preview]`
    targets.message = `[data-panel-host="${chat.panelId}"] [data-testid="user-message-text"]`
    targets.composer = `[data-panel-host="${chat.panelId}"] textarea`
    for (const selector of Object.values(targets)) await expect(joining.page.locator(selector).first(), selector).toBeAttached({ timeout: 30_000 })
  })

  const cursors = () => joining.page.evaluate(({ monaco, xterm, preview, message, composer }) => {
    const of = (selector: string) => { const el = document.querySelector(selector); return el ? getComputedStyle(el).cursor : 'missing' }
    return {
      monaco: of(monaco), xterm: of(xterm), preview: of(preview), message: of(message), composer: of(composer),
      takeControl: of('[data-control-strip] button'),
    }
  }, targets)
  let shipped = ''

  await test.step('the server window, watching while the joining copy holds control, shows Take control with its shipped pointer cursor', async () => {
    await expect(strip(server.page)).toBeVisible({ timeout: 15_000 })
    shipped = await server.page.evaluate(() => getComputedStyle(document.querySelector('[data-control-strip] button')!).cursor)
    expect(shipped, 'the shipped cursor of Take control').toBe('pointer')
  })

  await test.step('watching: each computes cursor: default; Take control keeps exactly its shipped cursor', async () => {
    await joiningWatches(server, joining)
    await expect.poll(cursors, { message: 'no text cursor in a panel', timeout: 10_000 }).toEqual({ monaco: 'default', xterm: 'default', preview: 'default', message: 'default', composer: 'default', takeControl: shipped })
  })

  await test.step('after Take control back, the same elements show their shipped text cursor', async () => {
    await strip(joining.page).getByRole('button', { name: 'Take control back' }).click()
    await expect(strip(joining.page)).toHaveCount(0)
    await expect.poll(cursors, { message: 'the shipped text cursors are back', timeout: 10_000 }).toMatchObject({ monaco: 'text', xterm: 'text', preview: 'text', message: 'text', composer: 'text' })
  })
})

/** The vertical scroll of an editor's text, read from Monaco's scrollbar slider (px from its top). */
const editorScroll = (page: Page, nodeId: string) => page.evaluate(id => {
  const slider = document.querySelector<HTMLElement>(`[data-node-id="${id}"] .monaco-editor .scrollbar.vertical .slider`)
  return slider ? parseFloat(slider.style.top || '0') : -1
}, nodeId)

test('T-E-23.3.18 watching, a wheel over a long editor that was never focused scrolls it on the joining copy only; the canvas views and the server window\'s scroll are unchanged, with no flash', async ({ serverPair }) => {
  test.setTimeout(150_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  let nodeId = '', serverNode = '', panelId = ''

  await test.step('the joining copy opens a long editor, then watches; the editor is not focused', async () => {
    await joinPair(server, joining, workspace)
    nodeId = await joining.page.evaluate(() => window.__cateE2E!.createEditor({ x: 300, y: 120 }))
    panelId = await joining.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)!.panelId, nodeId)
    await joining.page.evaluate(id => window.__cateE2E!.editorSetValue(id, Array.from({ length: 400 }, (_, i) => `line ${i + 1} of made-up text`).join('\n')), panelId)
    await expect.poll(async () => Object.keys(await nodesByPanel(server.page)), { message: 'the server window shows the editor', timeout: 15_000 }).toContain(panelId)
    serverNode = (await nodesByPanel(server.page))[panelId].id
    await joiningWatches(server, joining)
    await expect.poll(() => editorScroll(joining.page, nodeId), { message: 'the editor shows its scrollbar' }).toBeGreaterThanOrEqual(0)
    expect(await joining.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)!.active, nodeId), 'the editor is not focused').toBe(false)
  })

  await test.step('a real wheel over it scrolls the editor; nothing else moves and the strip doesn\'t flash', async () => {
    const box = (await joining.page.locator(`[data-node-id="${nodeId}"] .monaco-editor`).first().boundingBox())!
    const nodeBefore = await joining.page.locator(`[data-node-id="${nodeId}"]`).boundingBox()
    const serverBefore = { scroll: await editorScroll(server.page, serverNode), node: await server.page.locator(`[data-node-id="${serverNode}"]`).boundingBox() }
    await joining.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await joining.page.mouse.wheel(0, 600)
    await expect.poll(() => editorScroll(joining.page, nodeId), { message: 'the editor scrolled on the joining copy' }).toBeGreaterThan(0)
    expect(await joining.page.locator(`[data-node-id="${nodeId}"]`).boundingBox(), 'the joining canvas did not pan').toEqual(nodeBefore)
    expect(await editorScroll(server.page, serverNode), 'the server window\'s editor did not scroll').toBe(serverBefore.scroll)
    expect(await server.page.locator(`[data-node-id="${serverNode}"]`).boundingBox(), 'the server window\'s canvas did not move').toEqual(serverBefore.node)
    await expect(strip(joining.page)).not.toHaveAttribute('data-nudge', '')
  })
})

test('T-E-23.3.19 watching, focus in an editor: the Settings key opens Settings, the new-terminal key does nothing and flashes the strip, and the reload key reloads the window', async ({ serverPair }) => {
  test.setTimeout(150_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  let nodeId = ''
  // ControlOrMeta: ⌘ on macOS, Ctrl elsewhere.
  const mod = 'ControlOrMeta'

  await test.step('the joining copy watches, with focus put in an editor', async () => {
    await joinPair(server, joining, workspace)
    nodeId = await joining.page.evaluate(() => window.__cateE2E!.createEditor({ x: 300, y: 200 }))
    await expect.poll(async () => Object.keys(await nodesByPanel(server.page)).length, { timeout: 15_000 }).toBe(1)
    await joiningWatches(server, joining)
    await joining.page.locator(`[data-node-id="${nodeId}"] .monaco-editor textarea`).first().focus()
  })

  await test.step('the new-terminal key: nothing opens and the strip flashes', async () => {
    const before = (await joining.page.evaluate(() => window.__cateE2E!.nodes())).length
    await joining.page.keyboard.press(`${mod}+t`)
    await expect(strip(joining.page)).toHaveAttribute('data-flash', 'pulse')
    expect(await joining.page.evaluate(() => window.__cateE2E!.nodes()), 'no panel opened').toHaveLength(before)
  })

  await test.step('the Settings key is let through to the menu (not prevented, no flash); the menu\'s Settings then opens on the watching copy', async () => {
    // Test Plan §9 Q1: the menu's key equivalents don't fire from Playwright's keys in a window
    // kept off screen, so this checks the key reaches the menu unprevented and runs the menu's
    // action through the harness; the menu half itself is T-M-23.3.18's.
    await expect(strip(joining.page)).not.toHaveAttribute('data-flash', /.*/, { timeout: 4_000 })
    await joining.page.evaluate(() => {
      (window as unknown as { settingsKey?: boolean[] }).settingsKey = []
      window.addEventListener('keydown', event => { if (event.key === ',') (window as unknown as { settingsKey: boolean[] }).settingsKey.push(event.defaultPrevented) })
    })
    await joining.page.locator(`[data-node-id="${nodeId}"] .monaco-editor textarea`).first().focus()
    await joining.page.keyboard.press(`${mod}+Comma`)
    expect(await joining.page.evaluate(() => (window as unknown as { settingsKey: boolean[] }).settingsKey), 'the key reached the window unprevented').toEqual([false])
    await expect(strip(joining.page)).not.toHaveAttribute('data-flash', /.*/)
    await joining.page.evaluate(() => window.__cateE2E!.openSettings())
    await expect(joining.page.locator('[data-settings-sheet], [role="dialog"]').first()).toBeVisible({ timeout: 5_000 })
  })

  await test.step('the reload key (⌘⇧R, View › Force Reload) is let through (not prevented, no flash); the menu\'s Force Reload then reloads the watching window, which still watches', async () => {
    // As the Settings key (Test Plan §9 Q1): the key is checked unprevented, then the menu
    // item that carries it is run, on this window made the focused one (focusHiddenWindow:
    // nothing shows on screen). A mark left in the window is gone after a reload.
    await joining.page.keyboard.press('Escape')
    await expect(joining.page.locator('[data-settings-sheet], [role="dialog"]'), 'Settings closed').toHaveCount(0)
    await joining.page.evaluate(() => {
      const marked = window as unknown as { reloadKey?: boolean[]; notReloaded?: boolean }
      marked.reloadKey = []; marked.notReloaded = true
      window.addEventListener('keydown', event => { if (event.key.toLowerCase() === 'r' && event.shiftKey) marked.reloadKey!.push(event.defaultPrevented) })
    })
    await joining.page.locator(`[data-node-id="${nodeId}"] .monaco-editor textarea`).first().focus()
    await joining.page.keyboard.press(`${mod}+Shift+KeyR`)
    expect(await joining.page.evaluate(() => (window as unknown as { reloadKey: boolean[] }).reloadKey), 'the key reached the window unprevented').toEqual([false])
    await expect(strip(joining.page)).not.toHaveAttribute('data-flash', /.*/)
    await focusHiddenWindow(joining.app, joining.page)
    const itemLabel = await joining.app.evaluate(({ Menu }) => {
      const items = (menu: Electron.Menu): Electron.MenuItem[] => menu.items.flatMap(item => [item, ...(item.submenu ? items(item.submenu) : [])])
      const item = items(Menu.getApplicationMenu()!).find(candidate => candidate.visible && /^CmdOrCtrl\+Shift\+R$/i.test(String(candidate.accelerator ?? '')))
      item?.click()
      return item ? item.label : null
    })
    expect(itemLabel, 'the menu item that carries the reload key is View › Force Reload').toBe('Force Reload')
    await expect.poll(() => joining.page.evaluate(() => (window as unknown as { notReloaded?: boolean }).notReloaded ?? false).catch(() => true), { message: 'the window reloaded', timeout: 15_000 }).toBe(false)
    await waitForFirstPaint(joining.page, '[data-control-strip]')
    await expect(strip(joining.page).locator('[data-control-title]')).toHaveText(`${COMPUTER_NAMES.server} took control`, { timeout: 15_000 })
  })
})

test('T-E-23.3.17 tabs only, watching: a click and typing in an editor are refused and flash the strip; a tab click brings that tab to the front on the joining copy only', async ({ serverPair }) => {
  test.setTimeout(150_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  let first = '', second = ''

  await test.step('the joining copy (in control) docks two editors as tabs and closes the canvas: tabs only', async () => {
    await joinPair(server, joining, workspace)
    first = await joining.page.evaluate(() => window.__cateE2E!.createDockEditor('center'))
    await joining.page.evaluate(id => window.__cateE2E!.editorSetValue(id, 'first made-up note'), first)
    second = await joining.page.evaluate(() => window.__cateE2E!.createDockEditor('center'))
    // Any canvas the folder has is closed (docking into the centre may already have left none).
    await joining.page.evaluate(() => { for (const id of window.__cateE2E!.panelIdsOfType('canvas')) window.__cateE2E!.closePanel(id) })
    await expect.poll(() => joining.page.evaluate(() => window.__cateE2E!.activeCanvasPanelId()), { message: 'no canvas on the joining copy' }).toBeFalsy()
    await expect.poll(() => server.page.evaluate(ids => ids.map(id => window.__cateE2E!.panelExists(id)), [first, second]), { message: 'the server window has both tabs', timeout: 15_000 }).toEqual([true, true])
    await joiningWatches(server, joining)
  })

  await test.step('a real click and typing in the front editor are refused: the strip flashes and the text is unchanged', async () => {
    const editor = joining.page.locator(`[data-panel-host="${second}"] .monaco-editor`).first()
    await expect(editor).toBeVisible()
    await editor.click()
    await expect(strip(joining.page)).toHaveAttribute('data-flash', 'pulse')
    await joining.page.keyboard.type('typed while watching')
    expect(await joining.page.evaluate(id => window.__cateE2E!.editorText(id), second), 'nothing was typed').not.toContain('typed while watching')
  })

  await test.step('a tab click brings the first editor to the front here, with no flash; the server window\'s front tab stays', async () => {
    await expect(strip(joining.page)).not.toHaveAttribute('data-flash', /.*/, { timeout: 4_000 })
    await expect(server.page.locator(`[data-panel-host="${second}"]`).first(), 'the server window shows the second editor in front').toBeVisible()
    await joining.page.locator(`[data-tab-panel-id="${first}"]`).first().click()
    await expect(joining.page.locator(`[data-panel-host="${first}"]`).first()).toBeVisible()
    await expect(strip(joining.page)).not.toHaveAttribute('data-flash', /.*/)
    await expect(server.page.locator(`[data-panel-host="${second}"]`).first(), 'the server window\'s front tab is unchanged').toBeVisible()
  })
})

test('T-E-23.3.22 the joining copy\'s unsaved editor edits stay, unsaved, through a change of control and a drop and rejoin, with the file unchanged; an extension page\'s typed input stays and the page isn\'t reloaded', async ({ serverPair }) => {
  test.setTimeout(240_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const file = path.join(workspace, 'notes.txt')
  const SAVED = 'saved line of made-up text\n'
  const asFixture = { page: joining.page, app: joining.app, home: joining.home } as unknown as ExtensionFixture
  let editorPanel = '', extensionPanel = '', joined = { workspaceId: '', runtimeId: '' }
  const editorText = () => joining.page.evaluate(id => window.__cateE2E!.editorText(id), editorPanel)
  // The editor's canvas window, by the panel it holds; its title (`[data-window-title]`) shows the marker.
  const editorTitle = () => joining.page.locator('[data-node-id]', { has: joining.page.locator(`[data-panel-host="${editorPanel}"]`) }).locator('[data-window-title]').first()
  const fieldValue = () => inPanel<string>(joining.app, joining.page, extensionPanel, 'document.querySelector("[data-note-field]").value')
  const pageKept = () => inPanel<boolean>(joining.app, joining.page, extensionPanel, 'window.__notReloaded === true')

  await test.step('the joining copy (in control) types into a file\'s editor without saving, and into the extension page\'s field', async () => {
    await installServerFixture(server, 'a', path.join(server.root, 'own-folder'))
    mkdirSync(workspace, { recursive: true })
    writeFileSync(file, SAVED)
    await openWorkspaceFolder(server, workspace)
    joined = await connectLoopback(joining.page, workspace)
    await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
    editorPanel = await joining.page.evaluate(target => window.__cateE2E!.openFile(target, { x: 200, y: 150 }), file)
    await expect.poll(editorText, { message: 'the file is open', timeout: 20_000 }).toBe(SAVED)
    await focusPanel(asFixture, editorPanel)
    await joining.page.locator(`[data-panel-host="${editorPanel}"] .monaco-editor textarea`).first().focus()
    await joining.page.keyboard.type('unsaved edit')
    await expect.poll(editorText).toBe(`unsaved edit${SAVED}`)
    await expect(editorTitle(), 'the title marks it unsaved').toHaveText('notes.txt •')
    extensionPanel = await openFixturePanel(joining, { x: 900, y: 150 })
    await fixturePage(joining, extensionPanel)
    await inPanel(joining.app, joining.page, extensionPanel, 'window.__notReloaded = true')
    await pressInPanel(asFixture, extensionPanel, '[data-note-field]')
    await typeInPanel(asFixture, extensionPanel, 'typed input')
    await expect.poll(fieldValue).toBe('typed input')
  })

  await test.step('the server window takes control, then the joining copy takes it back: the edits, the marker and the page\'s input are all there', async () => {
    await joiningWatches(server, joining)
    await strip(joining.page).getByRole('button', { name: 'Take control back' }).click()
    await expect(strip(joining.page)).toHaveCount(0)
    expect(await editorText()).toBe(`unsaved edit${SAVED}`)
    await expect(editorTitle()).toHaveText('notes.txt •')
    expect(readFileSync(file, 'utf8'), 'the file on the server is unchanged').toBe(SAVED)
    expect(await fieldValue(), 'the page\'s typed input').toBe('typed input')
    expect(await pageKept(), 'the page was not reloaded').toBe(true)
  })

  await test.step('the join drops and comes back by itself: the edits are still there and still unsaved, the file unchanged', async () => {
    const before = await joining.page.evaluate(id => window.__cateE2E!.runtimeStatusSeq(id), joined.workspaceId)
    expect(await joining.page.evaluate(id => window.electronAPI.runtimeE2eFault({ action: 'drop', runtimeId: id }), joined.runtimeId)).toEqual({ ok: true })
    await expect.poll(() => joining.page.evaluate(id => window.__cateE2E!.runtimeStatusSeq(id), joined.workspaceId), { timeout: 15_000 }).toBeGreaterThan(before + 1)
    await expect.poll(() => joining.page.evaluate(id => window.__cateE2E!.runtimePhase(id), joined.workspaceId), { timeout: 30_000 }).toBe('connected')
    await expect.poll(editorText, { timeout: 10_000 }).toBe(`unsaved edit${SAVED}`)
    await expect(editorTitle()).toHaveText('notes.txt •')
    expect(readFileSync(file, 'utf8')).toBe(SAVED)
  })
})

test('T-E-23.3.26 a watching joining copy\'s open editor shows a change made on the server within a few seconds: a program\'s write to the file, then a save in the server window\'s editor', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const file = path.join(workspace, 'made-up notes.md')
  const FIRST = '# Made-up notes\n\nFirst line.\n'
  const WRITTEN = `${FIRST}Written by a program on the server.\n`
  const SAVED = `${WRITTEN}Saved in the server window.\n`
  const asServer = { page: server.page, app: server.app, home: server.home } as unknown as ExtensionFixture
  let panelId = ''
  const joiningText = () => joining.page.evaluate(id => window.__cateE2E!.editorText(id), panelId)
  // A mark on the joining copy's editor element: a remount (a reopen, which reads the file anew) would drop it.
  const joiningEditor = () => joining.page.locator(`[data-panel-host="${panelId}"] .monaco-editor`).first()
  const stillMounted = () => joiningEditor().evaluate(element => (element as HTMLElement & { madeUpMark?: boolean }).madeUpMark === true)

  await test.step('the joining copy (in control) opens a made-up file; the server window takes control, so the joining copy watches', async () => {
    mkdirSync(workspace, { recursive: true })
    writeFileSync(file, FIRST)
    await joinPair(server, joining, workspace)
    panelId = await joining.page.evaluate(target => window.__cateE2E!.openFile(target, { x: 200, y: 150 }), file)
    await expect.poll(joiningText, { message: 'the file is open on the joining copy', timeout: 20_000 }).toBe(FIRST)
    expect(await joining.page.evaluate(() => window.__cateE2E!.editorPaths()), 'the joining copy\'s panel names the file on the server').toEqual([expect.stringMatching(/^[a-z][a-z0-9+.-]*:\/\/.+made-up%20notes\.md$/)])
    await expect.poll(() => server.page.evaluate(id => window.__cateE2E!.editorText(id), panelId), { message: 'the server window shows the same editor', timeout: 20_000 }).toBe(FIRST)
    await joiningWatches(server, joining)
    await expect(strip(server.page)).toHaveCount(0)
    await joiningEditor().evaluate(element => { (element as HTMLElement & { madeUpMark?: boolean }).madeUpMark = true })
  })

  await test.step('a program on the server writes the file: the joining copy\'s editor shows the new text within a few seconds, without reopening', async () => {
    writeFileSync(file, WRITTEN)
    await expect.poll(joiningText, { message: 'the joining copy\'s editor follows the write', timeout: 5_000 }).toBe(WRITTEN)
    expect(await stillMounted(), 'the same editor, not a reopened one').toBe(true)
    await expect(strip(joining.page), 'still watching').toBeVisible()
  })

  await test.step('the server window\'s person types in its editor and saves: the file and the joining copy\'s editor have the saved text', async () => {
    await expect.poll(() => server.page.evaluate(id => window.__cateE2E!.editorText(id), panelId), { message: 'the server window\'s editor has the write', timeout: 5_000 }).toBe(WRITTEN)
    await focusPanel(asServer, panelId)
    await server.page.locator(`[data-panel-host="${panelId}"] .monaco-editor textarea`).first().focus()
    // The caret on the empty last line (line 5), set through the hook; the text is typed with real keys.
    expect(await server.page.evaluate(id => window.__cateE2E!.editorSelect(id, { line: 5, column: 1 }), panelId)).toBe(true)
    await server.page.keyboard.type('Saved in the server window.\n')
    await server.page.keyboard.press('ControlOrMeta+s')
    await expect.poll(() => readFileSync(file, 'utf8'), { message: 'saved on the server', timeout: 5_000 }).toBe(SAVED)
    await expect.poll(joiningText, { message: 'the joining copy\'s editor follows the save', timeout: 5_000 }).toBe(SAVED)
    expect(await stillMounted(), 'the same editor, not a reopened one').toBe(true)
  })
})

test('T-E-23.3.36 with the folder watch silent, as when the server\'s file events are late, both copies\' editors show a program\'s write within 5 s, then the file\'s delete', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const file = path.join(workspace, 'round document.md')
  const FIRST = '# Made-up document\n\nFirst line.\n'
  const WRITTEN = `${FIRST}Written while the watch heard it.\n`
  const LATE = `${WRITTEN}Written while the watch was silent.\n`
  let panelId = ''
  const editorOn = (page: Page) => () => page.evaluate(id => window.__cateE2E!.editorText(id), panelId)
  /** The workspace root as this window watches it (the joining copy's is a locator on the server), and its workspace. */
  const watchedRoot = (page: Page) => page.evaluate(folder => {
    const item = window.__cateE2E!.workspaceList().find(entry => decodeURIComponent(entry.rootPath).endsWith(folder))
    return { root: item?.rootPath ?? '', workspaceId: item?.id ?? '' }
  }, workspace)

  await test.step('the joining copy (in control) opens a made-up file by the server\'s plain path; the server window takes control', async () => {
    mkdirSync(workspace, { recursive: true })
    writeFileSync(file, FIRST)
    await joinPair(server, joining, workspace)
    panelId = await joining.page.evaluate(target => window.__cateE2E!.openFile(target, { x: 200, y: 120 }), file)
    await expect.poll(editorOn(joining.page), { message: 'the file is open on the joining copy', timeout: 20_000 }).toBe(FIRST)
    await expect.poll(editorOn(server.page), { message: 'the server window shows the same editor', timeout: 20_000 }).toBe(FIRST)
    await joiningWatches(server, joining)
  })

  await test.step('a program writes the file while the folder watch hears it: both editors follow', async () => {
    writeFileSync(file, WRITTEN)
    await expect.poll(editorOn(joining.page), { message: 'the joining copy follows', timeout: 5_000 }).toBe(WRITTEN)
    await expect.poll(editorOn(server.page), { message: 'the server window follows', timeout: 5_000 }).toBe(WRITTEN)
  })

  await test.step('the folder watch goes silent on both copies; a program writes the file: both editors show it within 5 s', async () => {
    // A busy fseventsd delivers a change tens of seconds to minutes late (the two-Mac round,
    // 2026-12-12); that can't be made on demand, so each window's watch of the folder is
    // stopped instead: from here on no watch event reaches either editor.
    for (const page of [server.page, joining.page]) {
      const { root, workspaceId } = await watchedRoot(page)
      expect(root, 'the window has the folder').not.toBe('')
      await page.evaluate(([folder, id]) => window.electronAPI.fsWatchStop(folder, id), [root, workspaceId] as const)
    }
    writeFileSync(file, LATE)
    await expect.poll(editorOn(joining.page), { message: 'the joining copy\'s editor shows the write', timeout: 5_000 }).toBe(LATE)
    await expect.poll(editorOn(server.page), { message: 'the server window\'s editor shows the write', timeout: 5_000 }).toBe(LATE)
  })

  await test.step('the file is deleted on the server: both editors say so within 5 s and keep the text', async () => {
    rmSync(file)
    for (const page of [joining.page, server.page]) {
      await expect(page.locator(`[data-panel-host="${panelId}"]`).getByRole('alert'), 'the deleted note').toContainText('Deleted on disk. Save to restore, or lose it on close.', { timeout: 5_000 })
      expect(await editorOn(page)(), 'the text is kept').toBe(LATE)
    }
  })
})

test('T-E-23.3.27 each copy\'s unsaved mark is its own: typing on one copy marks only that copy\'s editor, a disk write that brings the other copy\'s clean editor up to date leaves this copy\'s mark, and closing asks only the copy with the edits', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const typedHere = path.join(workspace, 'joining notes.txt')
  const typedThere = path.join(workspace, 'server notes.txt')
  const FIRST = 'made-up first line\n'
  const WRITTEN = 'made-up line written on the server\n'
  const asJoining = { page: joining.page, app: joining.app, home: joining.home } as unknown as ExtensionFixture
  const asServer = { page: server.page, app: server.app, home: server.home } as unknown as ExtensionFixture
  let joiningPanel = '', serverPanel = '', markerPanel = ''
  // A canvas window's title (`[data-window-title]`), by the panel it holds: it shows the mark.
  const title = (page: Page, panelId: string) => page.locator('[data-node-id]', { has: page.locator(`[data-panel-host="${panelId}"]`) }).locator('[data-window-title]').first()
  const typeInto = async (copy: ExtensionFixture, panelId: string, text: string) => {
    await focusPanel(copy, panelId)
    await copy.page.locator(`[data-panel-host="${panelId}"] .monaco-editor textarea`).first().focus()
    await copy.page.keyboard.type(text)
  }
  /** A panel opened on `from` after what it did before: once `to` shows it, all of that has arrived. */
  const arrived = async (from: Page, to: Page, file: string, at: { x: number; y: number }) => {
    writeFileSync(file, 'made-up marker\n')
    const panelId = await from.evaluate(([target, point]) => window.__cateE2E!.openFile(target, point), [file, at] as const)
    await expect.poll(async () => (await nodesByPanel(to))[panelId] !== undefined, { message: 'the later panel has arrived', timeout: 20_000 }).toBe(true)
    return panelId
  }
  /** Main's unsaved-changes question, answered Cancel; what it was asked is counted. */
  const stubUnsavedQuestion = (copy: typeof server) => copy.app.evaluate(({ dialog }) => {
    const asked: string[] = []
    ;(globalThis as { unsavedAsked?: string[] }).unsavedAsked = asked
    dialog.showMessageBox = (async (_window: unknown, options: { message: string }) => { asked.push(options.message); return { response: 2, checkboxChecked: false } }) as unknown as typeof dialog.showMessageBox
  })
  const unsavedAsked = (copy: typeof server) => copy.app.evaluate(() => (globalThis as { unsavedAsked?: string[] }).unsavedAsked ?? [])
  /** A window's Close button, its window brought into view and focused first (as a click would). */
  const closeButton = async (copy: ExtensionFixture, panelId: string) => {
    await focusPanel(copy, panelId)
    return copy.page.locator('[data-node-id]', { has: copy.page.locator(`[data-panel-host="${panelId}"]`) }).getByTestId('window-close')
  }

  await test.step('the joining copy (in control) opens two made-up files, which the server window shows too, and types into one without saving: only the joining copy marks it', async () => {
    mkdirSync(workspace, { recursive: true })
    writeFileSync(typedHere, FIRST)
    writeFileSync(typedThere, FIRST)
    await joinPair(server, joining, workspace)
    joiningPanel = await joining.page.evaluate(target => window.__cateE2E!.openFile(target, { x: 200, y: 150 }), typedHere)
    serverPanel = await joining.page.evaluate(target => window.__cateE2E!.openFile(target, { x: 760, y: 150 }), typedThere)
    await expect.poll(() => server.page.evaluate(id => window.__cateE2E!.editorText(id), joiningPanel), { message: 'the server window shows the first editor', timeout: 20_000 }).toBe(FIRST)
    await expect.poll(() => server.page.evaluate(id => window.__cateE2E!.editorText(id), serverPanel), { message: 'the server window shows the second editor', timeout: 20_000 }).toBe(FIRST)
    await typeInto(asJoining, joiningPanel, 'typed on the joining copy ')
    await expect(title(joining.page, joiningPanel), 'the joining copy marks its own edits').toHaveText('joining notes.txt •')
    markerPanel = await arrived(joining.page, server.page, path.join(workspace, 'first marker.txt'), { x: 200, y: 600 })
    await expect(title(server.page, joiningPanel), 'the server window\'s copy of it is clean, with no mark').toHaveText('joining notes.txt')
  })

  await test.step('the server window takes control and types into the other file: only the server window marks it', async () => {
    await joiningWatches(server, joining)
    await typeInto(asServer, serverPanel, 'typed on the server window ')
    await expect(title(server.page, serverPanel)).toHaveText('server notes.txt •')
    await arrived(server.page, joining.page, path.join(workspace, 'second marker.txt'), { x: 760, y: 600 })
    await expect(title(joining.page, serverPanel), 'the joining copy\'s copy of it is clean, with no mark').toHaveText('server notes.txt')
  })

  await test.step('a program on the server rewrites the joining copy\'s typed file: the server window\'s clean editor follows it, and the joining copy keeps its edits, its mark and the changed banner', async () => {
    writeFileSync(typedHere, WRITTEN)
    await expect.poll(() => server.page.evaluate(id => window.__cateE2E!.editorText(id), joiningPanel), { message: 'the server window\'s clean editor follows the write', timeout: 10_000 }).toBe(WRITTEN)
    await expect(joining.page.locator(`[data-panel-host="${joiningPanel}"]`).getByText('Changed on disk. Your unsaved edits are kept.')).toBeVisible({ timeout: 10_000 })
    await arrived(server.page, joining.page, path.join(workspace, 'third marker.txt'), { x: 1300, y: 600 })
    await expect(title(joining.page, joiningPanel), 'the joining copy still marks its unsaved edits').toHaveText('joining notes.txt •')
    expect(await joining.page.evaluate(id => window.__cateE2E!.editorText(id), joiningPanel)).toBe(`typed on the joining copy ${FIRST}`)
    await expect(title(server.page, joiningPanel)).toHaveText('joining notes.txt')
    await expect(title(server.page, serverPanel), 'the server window still marks its own edits').toHaveText('server notes.txt •')
  })

  await test.step('the joining copy takes control back: closing its edited editor asks it, closing an editor nobody edited asks no one', async () => {
    await strip(joining.page).getByRole('button', { name: 'Take control back' }).click()
    await expect(strip(joining.page)).toHaveCount(0)
    await stubUnsavedQuestion(joining)
    await stubUnsavedQuestion(server)
    await (await closeButton(asJoining, joiningPanel)).click()
    await expect.poll(() => unsavedAsked(joining), { message: 'the joining copy asks about its own unsaved edits' }).toEqual([expect.stringContaining('joining notes.txt')])
    await expect(title(joining.page, joiningPanel), 'Cancel keeps it open').toBeVisible()
    await (await closeButton(asJoining, markerPanel)).click()
    await expect(title(joining.page, markerPanel), 'the clean editor closes without a question').toHaveCount(0)
    await expect(title(server.page, markerPanel), 'and is gone from the server window too').toHaveCount(0, { timeout: 10_000 })
    expect(await unsavedAsked(joining), 'no question for the clean editor').toHaveLength(1)
    expect(await unsavedAsked(server), 'the server window was never asked').toEqual([])
  })
})

test('T-E-23.3.28 the server window, in control, closing an editor the joining copy has unsaved edits in is asked first, naming the joining copy: Cancel keeps it open on both, Close Anyway closes it and the joining copy is told; an editor no one else edited closes with no question', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const draft = path.join(workspace, 'draft notes.txt')
  const plain = path.join(workspace, 'plain notes.txt')
  const FIRST = 'made-up first line\n'
  const asJoining = { page: joining.page, app: joining.app, home: joining.home } as unknown as ExtensionFixture
  const asServer = { page: server.page, app: server.app, home: server.home } as unknown as ExtensionFixture
  let draftPanel = '', plainPanel = ''
  const title = (page: Page, panelId: string) => page.locator('[data-node-id]', { has: page.locator(`[data-panel-host="${panelId}"]`) }).locator('[data-window-title]').first()
  /** Main's unsaved-changes question in the server copy: what it was asked, answered by the button named `label`. */
  const answerUnsaved = (label: string) => server.app.evaluate(({ dialog }, answer) => {
    const scope = globalThis as { unsavedAsked?: Array<{ message: string; detail?: string; buttons: string[]; defaultId?: number }> }
    scope.unsavedAsked ??= []
    dialog.showMessageBox = (async (_window: unknown, options: { message: string; detail?: string; buttons: string[]; defaultId?: number; cancelId?: number }) => {
      scope.unsavedAsked!.push({ message: options.message, detail: options.detail, buttons: options.buttons, defaultId: options.defaultId })
      const index = options.buttons.indexOf(answer)
      return { response: index < 0 ? options.cancelId ?? 0 : index, checkboxChecked: false }
    }) as unknown as typeof dialog.showMessageBox
  }, label)
  const unsavedAsked = () => server.app.evaluate(() => (globalThis as { unsavedAsked?: Array<{ message: string; detail?: string; buttons: string[]; defaultId?: number }> }).unsavedAsked ?? [])
  const closeButton = async (copy: ExtensionFixture, panelId: string) => {
    await focusPanel(copy, panelId)
    return copy.page.locator('[data-node-id]', { has: copy.page.locator(`[data-panel-host="${panelId}"]`) }).getByTestId('window-close')
  }

  await test.step('the joining copy (in control) opens two made-up files and types into one without saving', async () => {
    mkdirSync(workspace, { recursive: true })
    writeFileSync(draft, FIRST)
    writeFileSync(plain, FIRST)
    await joinPair(server, joining, workspace)
    draftPanel = await joining.page.evaluate(target => window.__cateE2E!.openFile(target, { x: 200, y: 150 }), draft)
    plainPanel = await joining.page.evaluate(target => window.__cateE2E!.openFile(target, { x: 760, y: 150 }), plain)
    await expect.poll(() => server.page.evaluate(id => window.__cateE2E!.editorText(id), draftPanel), { message: 'the server window shows the first editor', timeout: 20_000 }).toBe(FIRST)
    await expect.poll(() => server.page.evaluate(id => window.__cateE2E!.editorText(id), plainPanel), { message: 'the server window shows the second editor', timeout: 20_000 }).toBe(FIRST)
    await focusPanel(asJoining, draftPanel)
    await joining.page.locator(`[data-panel-host="${draftPanel}"] .monaco-editor textarea`).first().focus()
    await joining.page.keyboard.type('typed on the joining copy ')
    await expect(title(joining.page, draftPanel)).toHaveText('draft notes.txt •')
  })

  await test.step('control moves to the server window while the joining copy holds its edits', async () => {
    await joiningWatches(server, joining)
    // The joining copy's edits are known on the server (what the server window's close asks about).
    await expect.poll(() => server.page.evaluate(([root, id]) => window.electronAPI.controlUnsavedElsewhere!(root, [id]), [workspace, draftPanel] as const),
      { message: 'the server knows the joining copy has unsaved edits in it', timeout: 10_000 }).toEqual([{ name: COMPUTER_NAMES.joining, panelIds: [draftPanel] }])
  })

  await test.step('the server window closes it and is asked, the joining copy named; Cancel keeps it open on both screens', async () => {
    await answerUnsaved('Cancel')
    await (await closeButton(asServer, draftPanel)).click()
    await expect.poll(unsavedAsked, { message: 'the server window is asked about the joining copy\'s edits' }).toEqual([{
      message: `${COMPUTER_NAMES.joining} has unsaved edits in draft notes.txt.`,
      detail: 'Closing it here closes it there too, and those edits are lost.',
      buttons: ['Close Anyway', 'Cancel'],
      defaultId: 1,
    }])
    await expect(title(server.page, draftPanel), 'Cancel keeps it open on the server window').toBeVisible()
    await expect(title(joining.page, draftPanel), 'and on the joining copy, its edits still unsaved').toHaveText('draft notes.txt •')
    expect(await joining.page.evaluate(id => window.__cateE2E!.editorText(id), draftPanel)).toBe(`typed on the joining copy ${FIRST}`)
  })

  await test.step('the close shortcut (⌘W, Ctrl+W elsewhere) on the focused editor in the server window asks the same question; Cancel keeps it open on both', async () => {
    await focusPanel(asServer, draftPanel)
    await server.page.keyboard.press('ControlOrMeta+w')
    await expect.poll(async () => (await unsavedAsked()).length, { message: 'the shortcut\'s close is asked about too' }).toBe(2)
    expect((await unsavedAsked())[1].message).toBe(`${COMPUTER_NAMES.joining} has unsaved edits in draft notes.txt.`)
    await expect(title(server.page, draftPanel)).toBeVisible()
    await expect(title(joining.page, draftPanel)).toHaveText('draft notes.txt •')
  })

  await test.step('Close Anyway closes it on both screens, and the joining copy is told its edits were discarded, for about six seconds', async () => {
    await answerUnsaved('Close Anyway')
    const note = joining.page.getByTestId('transient-notice')
    await (await closeButton(asServer, draftPanel)).click()
    await expect(note).toHaveAttribute('aria-label', `draft notes.txt was closed on ${COMPUTER_NAMES.server}. Its unsaved edits here were discarded.`, { timeout: 10_000 })
    const seenAt = Date.now()
    await expect(note).toHaveAttribute('data-state', 'warning')
    await expect(title(server.page, draftPanel), 'closed on the server window').toHaveCount(0)
    await expect(title(joining.page, draftPanel), 'and on the joining copy').toHaveCount(0, { timeout: 10_000 })
    expect(readFileSync(draft, 'utf8'), 'the file on the server is as it was').toBe(FIRST)
    expect(await unsavedAsked()).toHaveLength(3)
    await expect(note, 'the note goes by itself').toHaveCount(0, { timeout: 10_000 })
    expect(Date.now() - seenAt, 'it stayed at least five seconds after it was first read').toBeGreaterThan(5_000)
  })

  await test.step('the server window closes the editor no other screen edited: no question, gone on both', async () => {
    await (await closeButton(asServer, plainPanel)).click()
    await expect(title(server.page, plainPanel)).toHaveCount(0)
    await expect(title(joining.page, plainPanel), 'gone from the joining copy too').toHaveCount(0, { timeout: 10_000 })
    expect(await unsavedAsked(), 'no question for it').toHaveLength(3)
  })
})

test('T-E-23.3.29 the joining copy takes control back and at once closes six editors, some of them out of view: none is left on either copy or in the server\'s saved layout', async ({ serverPair }) => {
  test.setTimeout(150_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const layoutFile = path.join(workspace, '.cooperate', 'workspace.json')
  const opened: string[] = []
  const shownOf = async (page: Page) => (await page.evaluate(() => window.__cateE2E!.nodes().map(node => node.panelId))).filter(id => opened.includes(id))

  await test.step('the joining copy opens six editors (each placed below the last, so the first ones end up out of view), and the server window shows them', async () => {
    await joinPair(server, joining, workspace)
    for (let i = 0; i < 6; i++) {
      const nodeId = await joining.page.evaluate(at => window.__cateE2E!.createEditor(at), { x: 100, y: 100 })
      opened.push(await joining.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)!.panelId, nodeId))
    }
    await expect.poll(() => shownOf(server.page), { message: 'the server window shows all six', timeout: 20_000 }).toHaveLength(6)
    await expect.poll(() => readLayout(layoutFile), { message: 'the six are in the server\'s saved layout', timeout: 20_000 }).toContain(opened[0])
    const mounted = await joining.page.evaluate(ids => ids.filter(id => !!document.querySelector(`[data-panel-host="${id}"]`)), opened)
    expect(mounted.length, 'some of them are out of view on the joining copy, not drawn').toBeLessThan(6)
  })

  await test.step('the server window takes control; the joining copy takes it back and closes all six right away', async () => {
    await joiningWatches(server, joining)
    await strip(joining.page).getByRole('button', { name: 'Take control back' }).click()
    await expect(strip(joining.page)).toHaveCount(0)
    // The same store close a window's Close button ends in.
    await joining.page.evaluate(ids => { for (const id of ids) window.__cateE2E!.closePanel(id) }, opened)
  })

  await test.step('none is left on the joining copy, in the server window or in the saved layout', async () => {
    await expect.poll(() => shownOf(joining.page), { message: 'the joining copy', timeout: 10_000 }).toEqual([])
    await expect.poll(() => shownOf(server.page), { message: 'the server window', timeout: 10_000 }).toEqual([])
    await expect.poll(() => opened.filter(id => readLayout(layoutFile).includes(id)), { message: 'the server\'s saved layout', timeout: 20_000 }).toEqual([])
  })
})

test('T-E-23.3.30 a joined screen\'s close never waits on a slow or dropped join: with the link slowed it closes within about two seconds with no question; after a drop and rejoin, the server window\'s unsaved edits are asked about again', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const slowFile = path.join(workspace, 'slow link notes.txt')
  const laterFile = path.join(workspace, 'after rejoin notes.txt')
  const FIRST = 'made-up first line\n'
  const asJoining = { page: joining.page, app: joining.app, home: joining.home } as unknown as ExtensionFixture
  const asServer = { page: server.page, app: server.app, home: server.home } as unknown as ExtensionFixture
  let slowPanel = '', laterPanel = '', runtimeId = '', joinedWorkspaceId = '', joinedRoot = ''
  const title = (page: Page, panelId: string) => page.locator('[data-node-id]', { has: page.locator(`[data-panel-host="${panelId}"]`) }).locator('[data-window-title]').first()
  /** Main's unsaved-changes question in the joining copy: what it was asked, answered Cancel. */
  const recordUnsaved = () => joining.app.evaluate(({ dialog }) => {
    const scope = globalThis as { unsavedAsked?: string[] }
    scope.unsavedAsked = []
    dialog.showMessageBox = (async (_window: unknown, options: { message: string; buttons: string[]; cancelId?: number }) => {
      scope.unsavedAsked!.push(options.message)
      return { response: options.buttons.indexOf('Cancel'), checkboxChecked: false }
    }) as unknown as typeof dialog.showMessageBox
  })
  const unsavedAsked = () => joining.app.evaluate(() => (globalThis as { unsavedAsked?: string[] }).unsavedAsked ?? [])
  const closeButton = async (copy: ExtensionFixture, panelId: string) => {
    await focusPanel(copy, panelId)
    return copy.page.locator('[data-node-id]', { has: copy.page.locator(`[data-panel-host="${panelId}"]`) }).getByTestId('window-close')
  }
  const typeOnServer = async (panelId: string) => {
    await focusPanel(asServer, panelId)
    await server.page.locator(`[data-panel-host="${panelId}"] .monaco-editor textarea`).first().focus()
    await server.page.keyboard.type('typed on the server window ')
  }

  await test.step('two made-up files open on both copies; the server window takes control and types into both without saving; the joining copy takes control back', async () => {
    mkdirSync(workspace, { recursive: true })
    writeFileSync(slowFile, FIRST)
    writeFileSync(laterFile, FIRST)
    await openWorkspaceFolder(server, workspace)
    const joined = await connectLoopback(joining.page, workspace)
    await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
    runtimeId = joined.runtimeId
    joinedWorkspaceId = joined.workspaceId
    joinedRoot = await joining.page.evaluate(root => window.__cateE2E!.workspaceList().find(item => item.rootPath.endsWith(root))?.rootPath ?? '', workspace)
    expect(joinedRoot, 'the joined workspace\'s root on the joining copy').toContain(':')
    slowPanel = await joining.page.evaluate(target => window.__cateE2E!.openFile(target, { x: 200, y: 150 }), slowFile)
    laterPanel = await joining.page.evaluate(target => window.__cateE2E!.openFile(target, { x: 760, y: 150 }), laterFile)
    for (const id of [slowPanel, laterPanel]) {
      await expect.poll(() => server.page.evaluate(panel => window.__cateE2E!.editorText(panel), id), { message: 'the server window shows the editor', timeout: 20_000 }).toBe(FIRST)
    }
    await joiningWatches(server, joining)
    await typeOnServer(slowPanel)
    await typeOnServer(laterPanel)
    await expect(title(server.page, laterPanel)).toHaveText('after rejoin notes.txt •')
    await strip(joining.page).getByRole('button', { name: 'Take control back' }).click()
    await expect(strip(joining.page)).toHaveCount(0)
    // The server window's edits are known to the joining copy's ask (what its close asks about).
    await expect.poll(() => joining.page.evaluate(([root, id]) => window.electronAPI.controlUnsavedElsewhere!(root, [id]), [joinedRoot, slowPanel] as const),
      { message: 'the joining copy\'s ask names the server window', timeout: 10_000 }).not.toEqual([])
    await recordUnsaved()
  })

  await test.step('the link is slowed to three seconds each way: the joining copy\'s close goes through within about two seconds, asking nothing', async () => {
    expect(await joining.page.evaluate(id => window.electronAPI.runtimeE2eFault({ action: 'link', runtimeId: id, bytesPerSecond: null, delayMs: 3_000 }), runtimeId)).toEqual({ ok: true })
    const started = Date.now()
    await (await closeButton(asJoining, slowPanel)).click()
    await expect(title(joining.page, slowPanel), 'closed here without waiting for the server').toHaveCount(0, { timeout: 2_500 })
    expect(Date.now() - started, 'about the ask\'s deadline, not the link\'s six-second round trip').toBeLessThan(4_000)
    expect(await unsavedAsked(), 'no question: nothing was known in time').toEqual([])
    expect(await joining.page.evaluate(id => window.electronAPI.runtimeE2eFault({ action: 'link', runtimeId: id, bytesPerSecond: null }), runtimeId)).toEqual({ ok: true })
  })

  await test.step('the join drops and comes back by itself: closing the other editor asks again, naming the server window; Cancel keeps it open', async () => {
    const before = await joining.page.evaluate(id => window.__cateE2E!.runtimeStatusSeq(id), joinedWorkspaceId)
    expect(await joining.page.evaluate(id => window.electronAPI.runtimeE2eFault({ action: 'drop', runtimeId: id }), runtimeId)).toEqual({ ok: true })
    await expect.poll(() => joining.page.evaluate(id => window.__cateE2E!.runtimeStatusSeq(id), joinedWorkspaceId), { timeout: 15_000 }).toBeGreaterThan(before + 1)
    await expect.poll(() => joining.page.evaluate(id => window.__cateE2E!.runtimePhase(id), joinedWorkspaceId), { timeout: 30_000 }).toBe('connected')
    await expect.poll(() => joining.page.evaluate(([root, id]) => window.electronAPI.controlUnsavedElsewhere!(root, [id]), [joinedRoot, laterPanel] as const),
      { message: 'rejoined, the server window\'s edits are known again', timeout: 15_000 }).not.toEqual([])
    await (await closeButton(asJoining, laterPanel)).click()
    await expect.poll(unsavedAsked, { message: 'the joining copy is asked about the server window\'s edits' }).toEqual([`${COMPUTER_NAMES.server} has unsaved edits in after rejoin notes.txt.`])
    await expect(title(joining.page, laterPanel), 'Cancel keeps it open').toBeVisible()
    await expect(title(server.page, laterPanel)).toHaveText('after rejoin notes.txt •')
  })
})

test('T-E-23.3.31 the joining copy in control has unsaved edits: the agent\'s close of that editor is refused, naming the joining copy, with no question on the server window; the agent\'s close of an editor nobody edited goes through', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const FIRST = 'made-up first line\n'
  const asJoining = { page: joining.page, app: joining.app, home: joining.home } as unknown as ExtensionFixture
  let terminal = ''
  let editedPanel = '', cleanPanel = ''
  const title = (page: Page, panelId: string) => page.locator('[data-node-id]', { has: page.locator(`[data-panel-host="${panelId}"]`) }).locator('[data-window-title]').first()
  const serverAsked = () => server.app.evaluate(() => (globalThis as { unsavedAsked?: string[] }).unsavedAsked ?? [])

  await test.step('before the join, the server window opens a coding agent\'s terminal (the agent\'s way in); the joining copy joins and holds control; the agent opens two editors, and the joining copy types into one', async () => {
    mkdirSync(workspace, { recursive: true })
    writeFileSync(path.join(workspace, 'edited notes.txt'), FIRST)
    writeFileSync(path.join(workspace, 'clean notes.txt'), FIRST)
    await openWorkspaceFolder(server, workspace)
    await expect.poll(() => server.page.evaluate(() => window.__cateE2E!.activeCanvasPanelId()), { message: 'the server window shows the folder\'s canvas', timeout: 15_000 }).toBeTruthy()
    terminal = await readyActorTerminal(server.page, { x: 120, y: 120 })
    await connectLoopback(joining.page, workspace)
    await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
    await expect(strip(server.page)).toBeVisible({ timeout: 15_000 })
    // The agent may close only the panels it holds: it opens both.
    const opened: string[] = []
    for (const file of ['edited notes.txt', 'clean notes.txt']) {
      const answer = await runInCateTerminal(server.page, terminal, cate('editor', 'open', path.join(workspace, file), '--json'))
      expect(answer.code, answer.output).toBe(0)
      const panelId = String((JSON.parse(answer.output) as { panelId?: unknown }).panelId ?? '')
      expect(panelId, answer.output).not.toBe('')
      await expect.poll(() => joining.page.evaluate(panel => window.__cateE2E!.editorText(panel), panelId), { message: 'the joining copy shows the agent\'s editor', timeout: 20_000 }).toBe(FIRST)
      opened.push(panelId)
    }
    ;[editedPanel, cleanPanel] = opened
    await focusPanel(asJoining, editedPanel)
    await joining.page.locator(`[data-panel-host="${editedPanel}"] .monaco-editor textarea`).first().focus()
    await joining.page.keyboard.type('typed on the joining copy ')
    await expect(title(joining.page, editedPanel), 'the joining copy marks its unsaved edits').toHaveText('edited notes.txt •')
    await expect.poll(() => server.page.evaluate(([root, id]) => window.electronAPI.controlUnsavedElsewhere!(root, [id]), [workspace, editedPanel] as const),
      { message: 'the server knows the joining copy has unsaved edits in it', timeout: 10_000 }).toEqual([{ name: COMPUTER_NAMES.joining, panelIds: [editedPanel] }])
    // Any question main asks in the server copy is recorded (and answered Cancel): none may come.
    await server.app.evaluate(({ dialog }) => {
      const scope = globalThis as { unsavedAsked?: string[] }
      scope.unsavedAsked = []
      dialog.showMessageBox = (async (_window: unknown, options: { message: string; buttons: string[] }) => {
        scope.unsavedAsked!.push(options.message)
        return { response: Math.max(0, options.buttons.indexOf('Cancel')), checkboxChecked: false }
      }) as unknown as typeof dialog.showMessageBox
    })
  })

  await test.step('the agent closes the edited editor: refused at once with unsaved-elsewhere, naming the joining copy; it stays open on both, and the server window was asked nothing', async () => {
    const answer = await runInCateTerminal(server.page, terminal, cate('panel', 'close', editedPanel))
    expect(answer.code, 'the close is refused').not.toBe(0)
    expect(answer.output).toContain(`${COMPUTER_NAMES.joining} has unsaved edits in this panel, and nobody here can be asked, so it stays open. Save or close it on ${COMPUTER_NAMES.joining} first.`)
    await expect(title(server.page, editedPanel)).toBeVisible()
    await expect(title(joining.page, editedPanel), 'the joining copy keeps it, its edits unsaved').toHaveText('edited notes.txt •')
    expect(await serverAsked(), 'no question on the server window').toEqual([])
  })

  await test.step('the agent closes the editor nobody edited: it goes, from both copies, with no question', async () => {
    const answer = await runInCateTerminal(server.page, terminal, cate('panel', 'close', cleanPanel))
    expect(answer.code, answer.output).toBe(0)
    await expect(title(server.page, cleanPanel)).toHaveCount(0, { timeout: 10_000 })
    await expect(title(joining.page, cleanPanel), 'gone from the joining copy too').toHaveCount(0, { timeout: 10_000 })
    expect(await serverAsked()).toEqual([])
  })
})
