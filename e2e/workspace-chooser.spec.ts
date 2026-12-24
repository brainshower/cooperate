// Workspace Chooser — how a copy starts, the chooser at launch, the list, the canvas, the history, the sessions, mid-session opening, the New workspace step, the can't-open message, ⌘N / ⌘O and phone width — Phase: 23, sub-phase 4 (REQ-020 to REQ-027, REQ-032, REQ-033, REQ-034)
// Test Plan: remote-works-like-local §4.4.1, §4.5.1–§4.5.7, §4.5.12–§4.5.14
// The held switcher chord reaches Electron's before-input-event on a hidden window through
// workspace-switcher-input.ts because CDP key presses bypass that hook. The picker, sidebar,
// chooser, and Next/Previous Workspace shortcuts are exercised in the running app.
// Each test has its own copy profile (fixtures/workspace-chooser.ts): its history, saved
// sessions and trusted folders are written before the launch, as CoOperate keeps them, and
// its folders are real folders in a temporary work folder. A copy starts at the chooser with
// launchApp's `start: 'chooser'` (a real launch's start); without it, it starts as specs do
// (REQ-020). Rows are found by the workspace's name, the server-free rows of this computer.
// The mid-session chooser opens with ⌘O and the New workspace step with ⌘N (ControlOrMeta:
// Ctrl on Linux), pressed in the window's page; T-E-23.4.24 also clicks File › New Workspace…
// and File › Open Workspace… in the application menu (the item's own click, for the window made
// the focused one with focusHiddenWindow, as show-related-keys.spec.ts does); T-E-23.4.12 still opens it through the harness
// (`openWorkspaceChooser`), as its subject is the list. The system folder dialog is stubbed in
// main (`dialog.showOpenDialog`). A restart quits as a person does (a question answered Quit;
// exit 0), so the session is saved on quit. What a window has is read from main
// (`chooserData().open`, what the sessions save) and its shown workspace from the window's own
// selection. A window brought forward is read from main's record (`__cateE2E.broughtForward`):
// a test copy never focuses a window. Phone width is a hidden window sized with `setBounds`.
// A folder macOS hands to CoOperate (Open With, a Dock drop, `open -a`; T-E-23.4.33) is the app's
// `open-file` event, emitted in main with the path, as macOS sends it; its trust prompt is answered
// with a real click. Windows stay off screen (launchApp).
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import { chordKey, modifierReleases, sendHostKeys } from './fixtures/workspace-switcher-input'
import { closeApp, focusHiddenWindow } from './fixtures/electron-app'
import {
  chooser, chooserProfile, historyEntry, launchCopy, mainPages, quitCleanly, savedSession, seedProfile, windowWorkspaces,
  type ChooserProfile,
} from './fixtures/workspace-chooser'

let profile: ChooserProfile
let apps: ElectronApplication[] = []

test.beforeEach(() => {
  profile = chooserProfile()
  apps = []
})

test.afterEach(async () => {
  for (const app of apps) await closeApp(app)
  profile.remove()
})

async function launch(start?: 'chooser' | string): Promise<{ app: ElectronApplication; page: Page }> {
  const copy = await launchCopy(profile, start)
  apps.push(copy.app)
  return copy
}

async function restartAtChooser(app: ElectronApplication): Promise<{ app: ElectronApplication; page: Page }> {
  await quitCleanly(app)
  return launch('chooser')
}

/** The command key in a menu accelerator (Electron's spelling): Cmd on macOS, Ctrl elsewhere. */
const commandKey = process.platform === 'darwin' ? 'Cmd' : 'Ctrl'
const nextWorkspaceKey = process.platform === 'linux' ? 'Control+Alt+PageDown' : 'ControlOrMeta+Alt+ArrowRight'
const previousWorkspaceKey = process.platform === 'linux' ? 'Control+Alt+PageUp' : 'ControlOrMeta+Alt+ArrowLeft'

/** Click the application menu's File › `label` item as a person does, for the focused window;
 *  answers the item's label and accelerator. */
function clickFileMenuItem(app: ElectronApplication, label: string): Promise<{ label: string; accelerator: string | null }> {
  return app.evaluate(({ Menu, BrowserWindow }, label) => {
    const item = Menu.getApplicationMenu()!.items.find(entry => entry.label === 'File')!.submenu!.items.find(entry => entry.label === label)!
    item.click(undefined, BrowserWindow.getFocusedWindow() ?? undefined, undefined)
    return { label: item.label, accelerator: item.accelerator }
  }, label)
}

const selectedRoot = (page: Page) => page.evaluate(() => {
  const harness = window.__cateE2E!
  return harness.workspaceList().find(workspace => workspace.id === harness.selectedWorkspaceId())?.rootPath ?? null
})

test('T-E-23.4.07 a test copy starts in a temporary folder with a canvas; with the chooser option it starts at the chooser', async () => {
  // Act: a copy with no option.
  const { app, page } = await launch()
  // Assert: a canvas in a fresh folder named Workspace, no chooser.
  await expect(page.locator('[data-canvas-panel-id]').first()).toBeVisible()
  await expect(page.locator('[data-chooser]')).toHaveCount(0)
  const root = await selectedRoot(page)
  expect(path.basename(root ?? '')).toBe('Workspace')
  expect(existsSync(root!)).toBe(true)
  await closeApp(app)

  // Act: the same profile with the chooser option.
  const atChooser = await launch('chooser')
  // Assert: the chooser shows.
  await expect(atChooser.page.locator('[data-chooser]')).toBeVisible()
})

test('T-E-23.4.08 a copy with a saved session starts at the chooser, the session ticked and the button focused; Return reopens it', async () => {
  // Arrange: two folders open in the previous session, the first shown (not the last one a restore adds).
  const site = profile.folder('website-redesign')
  const portal = profile.folder('client-portal')
  seedProfile(profile.userDataDir, {
    history: [historyEntry(site, 10), historyEntry(portal, 5)],
    sessions: [savedSession(1, { roots: [site, portal], shown: site })],
    trusted: [site, portal],
  })
  const { page } = await launch('chooser')
  const list = chooser(page)

  // Assert: the chooser before any workspace, the session ticked, the button focused.
  await expect(list.groups.first()).toHaveText('Open in your previous session')
  await expect(list.row('website-redesign')).toHaveAttribute('aria-checked', 'true')
  await expect(list.row('client-portal')).toHaveAttribute('aria-checked', 'true')
  await expect(list.openButton).toBeFocused()
  await expect(list.openButton).toHaveText('Open 2 workspaces')
  expect(await page.evaluate(() => window.__cateE2E!.workspaceList().length)).toBe(0)

  // Act: Return at once.
  await page.keyboard.press('Enter')

  // Assert: both open in this window, the one it showed showing.
  await expect(list.card).toHaveCount(0)
  await expect.poll(() => windowWorkspaces(page)).toEqual({ roots: [site, portal], shown: site })
  await expect(page.locator('[data-canvas-panel-id]').first()).toBeVisible()
})

test('T-E-23.4.09 a fresh copy shows first launch and makes no workspace', async () => {
  const { page } = await launch('chooser')
  const first = page.locator('[data-chooser-step="first-launch"]')
  await expect(first).toBeVisible()
  await expect(first.getByRole('heading')).toHaveText('Open a workspace')
  await expect(first.getByRole('button')).toHaveText(['New workspace…', 'Add a server…'])
  expect(await page.evaluate(() => window.__cateE2E!.workspaceList())).toEqual([])
})

/** macOS hands `filePath` to CoOperate (Open With, a Dock drop, `open -a`): the app's `open-file` event. */
async function handToApp(app: ElectronApplication, filePath: string): Promise<void> {
  await app.evaluate(({ app: electronApp }, p) => { electronApp.emit('open-file', { preventDefault() {} }, p) }, filePath)
}

test('T-E-23.4.33 at the chooser, a folder macOS hands to CoOperate asks to be trusted and opens as the workspace; a file handed first opens nothing', async () => {
  // Arrange: a fresh copy at the chooser (no workspace open), a folder no workspace covers, and a file.
  const { app, page } = await launch('chooser')
  await expect(chooser(page).card).toBeVisible()
  const folder = profile.folder('Handed folder')
  const file = path.join(profile.workDir, 'notes.txt')
  writeFileSync(file, 'not a folder\n')

  await test.step('macOS hands CoOperate a file, then the folder: the trust prompt that comes up names the folder', async () => {
    await handToApp(app, file)
    await handToApp(app, folder)
    await expect(page.locator('[data-trust-location]')).toHaveText(folder)
  })

  await test.step('the person trusts it: the folder opens as the window\'s workspace, and no workspace is made for the file', async () => {
    await page.getByRole('button', { name: 'Trust and open' }).click()
    await expect.poll(() => selectedRoot(page), { message: 'the folder is the workspace shown' }).toBe(folder)
    expect((await page.evaluate(() => window.__cateE2E!.workspaceList())).map(workspace => workspace.rootPath)).toEqual([folder])
    await expect(page.locator('[data-trust-location]')).toHaveCount(0)
  })
})

test('T-E-23.4.10 picking two of four from the previous session opens only those two', async () => {
  // Arrange: four folders in the previous session.
  const names = ['alpha', 'bravo', 'charlie', 'delta']
  const roots = names.map(name => profile.folder(name))
  seedProfile(profile.userDataDir, {
    history: roots.map((root, index) => historyEntry(root, 10 - index)),
    sessions: [savedSession(1, roots)],
    trusted: roots,
  })
  const { page } = await launch('chooser')
  const list = chooser(page)
  await expect(list.openButton).toHaveText('Open 4 workspaces')

  // Act: untick two rows, then open.
  await list.row('bravo').click()
  await list.row('delta').click()
  await expect(list.openButton).toHaveText('Open 2 workspaces')
  await list.openButton.click()

  // Assert: only the two ticked are open.
  await expect.poll(async () => (await windowWorkspaces(page)).roots).toEqual([roots[0], roots[2]])
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.workspaceList().map(workspace => workspace.name).sort())).toEqual(['alpha', 'charlie'])
})

test('T-E-23.4.11 a workspace with two canvases opens on the canvas picked in the chooser', {
  annotation: { type: 'requirement', description: 'REQ-023: When the user picks a saved canvas in the workspace chooser, the workspace shall open on that canvas.' },
}, async () => {
  // Arrange: a workspace with two named canvases, the second showing when it was last open.
  const site = profile.folder('website-redesign')
  seedProfile(profile.userDataDir, { trusted: [site] })
  const first = await launch(site)
  const [main, sketches] = await first.page.evaluate(async () => {
    const harness = window.__cateE2E!
    const mainId = harness.activeCanvasPanelId()!
    await harness.renamePanel(mainId, 'Main')
    const sketchesId = harness.createDockCanvas()
    await harness.renamePanel(sketchesId, 'Sketches')
    return [mainId, sketchesId]
  })
  await expect.poll(() => first.page.evaluate(() => window.__cateE2E!.activeCanvasPanelId())).toBe(sketches)
  // Quit flushes the session, including when the hidden renderer's autosave has not run yet.
  const { page } = await restartAtChooser(first.app)
  await expect.poll(() => page.evaluate(async root => (await window.electronAPI.chooserData()).history.find(entry => entry.rootPath === root), site),
    { message: 'the workspace history records both saved canvases and the last active canvas' }).toMatchObject({
    canvases: [{ id: main, name: 'Main' }, { id: sketches, name: 'Sketches' }],
    lastCanvas: sketches,
  })
  const list = chooser(page)

  // Act: the row shows the canvas last showing; pick the other one, then open.
  const canvas = list.row('website-redesign').locator('[data-chooser-canvas]')
  await expect(canvas).toHaveText('· Sketches')
  await canvas.click()
  const menu = page.locator('[data-chooser-menu="canvas"]')
  await expect(menu.getByRole('menuitemradio')).toHaveText(['Main', 'Sketches'])
  await menu.getByRole('menuitemradio', { name: 'Main' }).click()
  await expect(canvas).toHaveText('· Main')
  await list.openButton.click()

  // Assert: the workspace opens showing Main.
  await expect.poll(() => page.evaluate(() => window.__cateE2E!.activeCanvasPanelId())).toBe(main)
})

test('T-E-23.4.12 a closed workspace stays under Earlier; Remove from list takes it out and leaves the folder', async () => {
  // Arrange: a copy in one folder; a second folder, already in the history, added to its window and then closed.
  const site = profile.folder('website-redesign')
  const notes = profile.folder('notes')
  seedProfile(profile.userDataDir, { history: [historyEntry(notes, 5)], trusted: [site, notes] })
  const { page } = await launch(site)
  await page.evaluate(() => window.__cateE2E!.openWorkspaceChooser())
  await chooser(page).row('notes').click()
  await chooser(page).openButton.click()
  await expect.poll(async () => (await windowWorkspaces(page)).roots).toEqual([site, notes])
  await page.evaluate(async folder => {
    const harness = window.__cateE2E!
    const id = harness.workspaceList().find(workspace => workspace.rootPath === folder)!.id
    await harness.removeWorkspace(id)
  }, notes)
  await expect.poll(async () => (await windowWorkspaces(page)).roots).toEqual([site])

  // Act: open the chooser.
  await page.evaluate(() => window.__cateE2E!.openWorkspaceChooser())
  const list = chooser(page)

  // Assert: it is under Earlier.
  await expect(list.groups).toHaveText(['Open now', 'Earlier'])
  await expect(list.row('notes')).toBeVisible()

  // Act: Remove from list.
  await list.row('notes').hover()
  await list.row('notes').locator('[data-chooser-row-more]').click()
  await page.locator('[data-chooser-menu="row-more"]').getByRole('menuitem', { name: 'Remove from list' }).click()

  // Assert: the row is gone, with no question, and the folder is still there.
  await expect(list.row('notes')).toHaveCount(0)
  await expect(page.locator('[data-chooser-step="remove-server-entry"]')).toHaveCount(0)
  expect(existsSync(notes)).toBe(true)
  const history = await page.evaluate(async () => (await window.electronAPI.chooserData()).history.map(entry => entry.rootPath))
  expect(history).not.toContain(notes)
})

test('T-E-23.4.13 the previous session reopens into the same windows, each with its workspaces and selection, and its detached window', async () => {
  // Arrange: a saved session of two windows with two workspaces each, the first window showing its first.
  const [a, b, c, d] = ['alpha', 'bravo', 'charlie', 'delta'].map(name => profile.folder(name))
  seedProfile(profile.userDataDir, {
    history: [a, b, c, d].map((root, index) => historyEntry(root, 10 - index)),
    sessions: [savedSession(1, { roots: [a, b], shown: a }, [c, d])],
    trusted: [a, b, c, d],
  })
  const first = await launch('chooser')

  const second = await test.step('Reopen the session: two windows', async () => {
    const opened = first.app.waitForEvent('window')
    await first.page.keyboard.press('Enter')
    const page = await opened
    await expect.poll(() => windowWorkspaces(first.page)).toEqual({ roots: [a, b], shown: a })
    await expect.poll(() => windowWorkspaces(page)).toEqual({ roots: [c, d], shown: d })
    return page
  })

  await test.step('Show bravo in the first window and detach a panel of it, then quit', async () => {
    // Only a session saved at quit can know bravo is showing: the seeded one shows alpha.
    await first.page.evaluate(root => {
      const harness = window.__cateE2E!
      return harness.selectWorkspace(harness.workspaceList().find(workspace => workspace.rootPath === root)!.id)
    }, b)
    await expect.poll(() => windowWorkspaces(first.page)).toEqual({ roots: [a, b], shown: b })
    const editor = await first.page.evaluate(() => window.__cateE2E!.createDockEditor())
    await first.page.evaluate(id => window.__cateE2E!.detachPanel(id), editor)
    await expect.poll(() => first.app.windows().length).toBe(3)
    expect(second.isClosed()).toBe(false)
  })

  // Act: quit, relaunch at the chooser and press Return.
  const { app, page } = await restartAtChooser(first.app)
  await expect(chooser(page).openButton).toHaveText('Open 4 workspaces')
  const opened = app.waitForEvent('window')
  await page.keyboard.press('Enter')
  await opened

  // Assert: the same two windows with their workspaces and selections, and the detached window.
  await expect.poll(() => mainPages(app).length).toBe(2)
  const [one, two] = mainPages(app)
  await expect.poll(() => windowWorkspaces(one)).toEqual({ roots: [a, b], shown: b })
  await expect.poll(() => windowWorkspaces(two)).toEqual({ roots: [c, d], shown: d })
  await expect.poll(() => app.windows().length).toBe(3)
})

test('T-E-23.4.14 only one window\'s workspaces ticked opens only that window; the heading\'s menu picks an earlier session', async () => {
  // Arrange: three saved sessions, the newest with two windows.
  const [a, b, c, d, e] = ['alpha', 'bravo', 'charlie', 'delta', 'echo'].map(name => profile.folder(name))
  seedProfile(profile.userDataDir, {
    history: [a, b, c, d, e].map((root, index) => historyEntry(root, 10 - index)),
    sessions: [savedSession(1, [a, b], [c]), savedSession(30, [d, e]), savedSession(60, [e])],
    trusted: [a, b, c, d, e],
  })
  const { app, page } = await launch('chooser')
  const list = chooser(page)

  await test.step('The heading\'s menu names three sessions by when they were saved', async () => {
    await page.locator('[data-chooser-sessions]').click()
    const items = page.locator('[data-chooser-menu="sessions"]').getByRole('menuitemradio')
    await expect(items).toHaveCount(3)
    await expect(items.first()).toHaveText(/^(Today|Yesterday), \d{2}:\d{2}$/)
    await expect(items.first()).toHaveAttribute('aria-checked', 'true')
    // Act: pick the second session.
    await items.nth(1).click()
    // Assert: exactly its workspaces are ticked.
    await expect(list.rows.and(page.locator('[aria-checked="true"]'))).toHaveCount(2)
    await expect(list.row('delta')).toHaveAttribute('aria-checked', 'true')
    await expect(list.row('echo')).toHaveAttribute('aria-checked', 'true')
    await expect(list.row('alpha')).toHaveAttribute('aria-checked', 'false')
  })

  await test.step('Back to the newest, with only its first window\'s workspaces ticked', async () => {
    await page.locator('[data-chooser-sessions]').click()
    await page.locator('[data-chooser-menu="sessions"]').getByRole('menuitemradio').first().click()
    await list.row('charlie').click()
    await expect(list.openButton).toHaveText('Open 2 workspaces')
  })

  // Act: open.
  await list.openButton.click()

  // Assert: the first window's two open here, and no second window opens.
  await expect.poll(() => windowWorkspaces(page)).toEqual({ roots: [a, b], shown: b })
  expect(mainPages(app)).toHaveLength(1)
})

test('T-E-23.4.15 mid-session with ⌘O: Add to this window, New window, and an "Open now" row goes to its workspace, its window brought forward', async () => {
  // Arrange: a copy in one folder, five more in its history.
  const home = profile.folder('home')
  const [b, c, d, e, f] = ['bravo', 'charlie', 'delta', 'echo', 'foxtrot'].map(name => profile.folder(name))
  seedProfile(profile.userDataDir, {
    history: [b, c, d, e, f].map((root, index) => historyEntry(root, index + 1)),
    trusted: [home, b, c, d, e, f],
  })
  const { app, page } = await launch(home)
  const list = chooser(page)
  const broughtForward = () => app.evaluate(() => (globalThis as { __cateE2E?: { broughtForward?: number[] } }).__cateE2E?.broughtForward ?? [])

  await test.step('⌘O, tick two and add them to this window', async () => {
    await page.keyboard.press('ControlOrMeta+o')
    await expect(page.locator('[data-chooser-window-choice] [role="radio"]')).toHaveText(['Add to this window', 'New window'])
    await list.row('bravo').click()
    await list.row('charlie').click()
    await list.openButton.click()
    await expect.poll(() => windowWorkspaces(page)).toEqual({ roots: [home, b, c], shown: b })
  })

  const second = await test.step('⌘O, tick two more and open them in a new window', async () => {
    await page.keyboard.press('ControlOrMeta+o')
    await list.row('delta').click()
    await list.row('echo').click()
    await page.locator('[data-chooser-window-choice]').getByRole('radio', { name: 'New window' }).click()
    const opened = app.waitForEvent('window')
    await list.openButton.click()
    const newPage = await opened
    await expect.poll(() => windowWorkspaces(newPage)).toEqual({ roots: [d, e], shown: d })
    expect((await windowWorkspaces(page)).roots).toEqual([home, b, c])
    return newPage
  })

  const secondId = await (await app.browserWindow(second)).evaluate(win => win.id)

  await test.step('⌘O in the first window, tick foxtrot, then click echo, open in the new window', async () => {
    await page.keyboard.press('ControlOrMeta+o')
    await list.row('foxtrot').click()
    await expect(list.openButton).toHaveText('Open 1 workspace')
    await expect(list.row('echo')).toContainText('Open · Other window')
    await expect(list.row('home')).toContainText('Open · This window')
    await list.row('echo').click()
    // The chooser closes; the new window shows echo and is brought forward (a test copy
    // records it instead of focusing it); the first window takes nothing, foxtrot included.
    await expect(list.card).toHaveCount(0)
    await expect.poll(() => windowWorkspaces(second)).toEqual({ roots: [d, e], shown: e })
    expect(await broughtForward()).toEqual([secondId])
    expect(await windowWorkspaces(page)).toEqual({ roots: [home, b, c], shown: b })
    expect((await page.evaluate(() => window.electronAPI.chooserData())).open.map(item => item.rootPath)).not.toContain(f)
  })

  await test.step('⌘O, click home, open in this window: it shows here and no window is brought forward', async () => {
    await page.keyboard.press('ControlOrMeta+o')
    await list.row('home').click()
    await expect(list.card).toHaveCount(0)
    await expect.poll(() => windowWorkspaces(page)).toEqual({ roots: [home, b, c], shown: home })
    expect(await broughtForward()).toEqual([secondId])
    expect(await windowWorkspaces(second)).toEqual({ roots: [d, e], shown: e })
  })
})

test('T-E-23.4.34 the held switcher lists both the previous workspace and an earlier launch pick, and release shows the earlier pick', async () => {
  // Arrange the reported launch with Product preselected and Website only in history.
  const product = profile.folder('Product')
  const website = profile.folder('Website')
  seedProfile(profile.userDataDir, {
    history: [historyEntry(product, 1), historyEntry(website, 30)],
    sessions: [savedSession(1, [product])], trusted: [product, website],
  })
  const copy = await launch('chooser')
  const { app, page } = copy
  const list = chooser(page)
  const host = await page.evaluate(() => window.__cateE2E!.windowId())

  await test.step('Check Website and open both workspaces', async () => {
    await expect(list.row('Product')).toHaveAttribute('aria-checked', 'true')
    await list.row('Website').click()
    await expect(list.openButton).toHaveText('Open 2 workspaces')
    await list.openButton.click()
    await expect.poll(() => windowWorkspaces(page)).toEqual({ roots: [product, website], shown: product })
    expect(mainPages(app)).toHaveLength(1)
  })

  await test.step('Hold the workspace shortcut before Website has ever been shown', async () => {
    await sendHostKeys(copy, host, [chordKey()])
    const picker = page.getByTestId('workspace-window-switcher')
    await expect(picker.getByRole('option')).toHaveCount(2)
    await expect(picker.getByRole('option', { name: /Product.*Current/ })).toBeVisible()
    await expect(picker.getByRole('option', { name: /Website/, selected: true })).toBeVisible()
  })

  await test.step('Release to display Website in the same window', async () => {
    await sendHostKeys(copy, host, modifierReleases())
    await expect(page.locator('[data-nav-workspace-id][aria-current]')).toHaveAttribute('title', 'Website')
    await expect.poll(() => windowWorkspaces(page)).toEqual({ roots: [product, website], shown: website })
    expect(mainPages(app)).toHaveLength(1)
  })
})

test('T-E-23.4.35 the picker groups all four workspaces and selects an unseen one in the other window without moving it', async () => {
  // Arrange two restored windows with one background workspace each.
  const [a, b, c, d] = ['Product', 'Website', 'Research', 'Personal'].map(name => profile.folder(name))
  seedProfile(profile.userDataDir, {
    history: [a, b, c, d].map((root, index) => historyEntry(root, index + 1)),
    sessions: [savedSession(1, [a, b], [c, d])], trusted: [a, b, c, d],
  })
  const copy = await launch('chooser')
  const { app, page } = copy

  const other = await test.step('Restore the two windows', async () => {
    const opened = app.waitForEvent('window', candidate => candidate.url().includes('type=main'))
    await chooser(page).openButton.click()
    const second = await opened
    await expect.poll(() => windowWorkspaces(second)).toEqual({ roots: [c, d], shown: d })
    await expect.poll(() => windowWorkspaces(page)).toEqual({ roots: [a, b], shown: b })
    return second
  })

  await test.step('Switch from Website to Research in the other group', async () => {
    await sendHostKeys(copy, await page.evaluate(() => window.__cateE2E!.windowId()), [chordKey()])
    const picker = page.getByTestId('workspace-window-switcher')
    await expect(picker.getByRole('option')).toHaveCount(4)
    await expect(picker.getByRole('option', { name: /This window/ })).toHaveText([/Product/, /Website/])
    await expect(picker.getByRole('option', { name: /Window 2/ })).toHaveText([/Research/, /Personal/])
    await picker.getByRole('option', { name: /Window 2.*Research/ }).click()
    await expect(other.locator('[data-nav-workspace-id][aria-current]')).toHaveAttribute('title', 'Research')
    await expect(page.locator('[data-nav-workspace-id][aria-current]')).toHaveAttribute('title', 'Website')
    await expect.poll(() => windowWorkspaces(other)).toEqual({ roots: [c, d], shown: c })
    expect(await windowWorkspaces(page)).toEqual({ roots: [a, b], shown: b })
    expect(mainPages(app)).toHaveLength(2)
  })
})

test('T-E-23.4.36 the sidebar lists only this window and stays collapsed as Next and Previous wrap past another window', {
  annotation: [
    { type: 'requirement', description: 'REQ-026: When the user cycles workspaces with Next or Previous, the window shall cycle only among its own workspaces.' },
    { type: 'requirement', description: 'REQ-026: While the workspace list is collapsed, the app shall keep it collapsed during workspace cycling.' },
  ],
}, async () => {
  // Arrange an extra workspace in a different window before cycling at the local boundary.
  const [a, b, c] = ['Product', 'Website', 'Research'].map(name => profile.folder(name))
  seedProfile(profile.userDataDir, {
    history: [a, b, c].map((root, index) => historyEntry(root, index + 1)),
    sessions: [savedSession(1, [a, b], [c])], trusted: [a, b, c],
  })
  const { app, page } = await launch('chooser')
  const opened = app.waitForEvent('window', candidate => candidate.url().includes('type=main'))
  await chooser(page).openButton.click()
  const other = await opened
  await expect.poll(() => windowWorkspaces(other)).toEqual({ roots: [c], shown: c })
  const toggle = page.locator('[data-nav-workspaces-toggle]')

  await test.step('Collapse the two local rows with Website selected', async () => {
    await expect(page.locator('[data-nav-workspace-id]')).toHaveText([/Product/, /Website/])
    await expect(page.locator('[data-nav-workspace-id][aria-current]')).toHaveAttribute('title', 'Website')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await expect(toggle).toContainText(/Website.*2/)
  })

  await test.step('Cycle in both directions while collapsed, then expand and click Product', async () => {
    await page.keyboard.press(nextWorkspaceKey)
    await expect(toggle).toContainText(/Product.*2/)
    await page.keyboard.press(previousWorkspaceKey)
    await expect(toggle).toContainText(/Website.*2/)
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    await toggle.click()
    await page.getByRole('button', { name: 'Product', exact: true }).click()
    await expect(page.locator('[data-nav-workspace-id][aria-current]')).toHaveAttribute('title', 'Product')
    await expect(other.locator('[data-nav-workspaces-toggle]')).toContainText('Research')
  })
})

/** Main's folder dialog answers `folder`, as if the person chose it. */
async function stubFolderDialog(app: ElectronApplication, folder: string): Promise<void> {
  await app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [chosen] })) as typeof dialog.showOpenDialog
  }, folder)
}

test('T-E-23.4.16 ⌘N, a folder chosen, Create workspace: the workspace opens there and is made in the folder', async () => {
  // Arrange: a copy in one folder; an empty folder the dialog will answer.
  const home = profile.folder('home')
  const site = profile.folder('website-redesign')
  seedProfile(profile.userDataDir, { trusted: [home] })
  const { app, page } = await launch(home)
  await stubFolderDialog(app, site)
  const step = page.locator('[data-chooser-step="new-workspace"]')

  await test.step('⌘N opens the step at This computer, Create off until a folder', async () => {
    await page.keyboard.press('ControlOrMeta+n')
    await expect(step).toBeVisible()
    await expect(step.locator('[data-chooser-where]')).toHaveText('This computer')
    await expect(step.locator('[data-chooser-create]')).toBeDisabled()
  })

  await test.step('Choose… shows the folder\'s full path', async () => {
    await step.locator('[data-chooser-choose]').click()
    await expect(step.locator('[data-chooser-folder]')).toHaveText(site)
  })

  // Act: Create workspace.
  await step.locator('[data-chooser-create]').click()

  // Assert: the step closes, the workspace opens in this window and shows, and it is made in the folder.
  await expect(step).toHaveCount(0)
  await expect.poll(() => windowWorkspaces(page)).toEqual({ roots: [home, site], shown: site })
  expect(existsSync(path.join(site, '.cooperate', 'workspace.json'))).toBe(true)
})

test('T-E-23.4.24 ⌘N and File › New Workspace… open the New workspace step; ⌘O and File › Open Workspace… open the list', async () => {
  const home = profile.folder('home')
  seedProfile(profile.userDataDir, { trusted: [home] })
  const { app, page } = await launch(home)
  const newStep = page.locator('[data-chooser][data-chooser-mode="mid-session"] [data-chooser-step="new-workspace"]')
  const list = page.locator('[data-chooser][data-chooser-mode="mid-session"] [data-chooser-step="list"]')

  await test.step('⌘N opens the New workspace step, mid-session; Esc closes it, having made nothing', async () => {
    await page.keyboard.press('ControlOrMeta+n')
    await expect(newStep).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-chooser]')).toHaveCount(0)
    expect((await windowWorkspaces(page)).roots).toEqual([home])
  })

  await test.step('⌘O opens the list, mid-session', async () => {
    await page.keyboard.press('ControlOrMeta+o')
    await expect(list).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-chooser]')).toHaveCount(0)
  })

  // Arrange: the window is the focused one (simulated; nothing comes on screen), as a menu
  // command goes to the focused window.
  await focusHiddenWindow(app, page)
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFocused())).toBe(true)

  await test.step('File › New Workspace… (its key ⌘N) opens the New workspace step', async () => {
    expect(await clickFileMenuItem(app, 'New Workspace…')).toEqual({ label: 'New Workspace…', accelerator: `${commandKey}+N` })
    await expect(newStep).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-chooser]')).toHaveCount(0)
  })

  await test.step('File › Open Workspace… (its key ⌘O) opens the list', async () => {
    expect(await clickFileMenuItem(app, 'Open Workspace…')).toEqual({ label: 'Open Workspace…', accelerator: `${commandKey}+O` })
    await expect(list).toBeVisible()
  })
})

test('T-E-23.4.22 a folder gone since last time: the other workspace opens and the message names the gone one, with Remove from list', async () => {
  // Arrange: two folders in the previous session; one of them is deleted before the launch.
  const site = profile.folder('website-redesign')
  const gone = profile.folder('old-notes')
  seedProfile(profile.userDataDir, {
    history: [historyEntry(site, 10), historyEntry(gone, 5)],
    sessions: [savedSession(1, [site, gone])],
    trusted: [site, gone],
  })
  rmSync(gone, { recursive: true })
  const { page } = await launch('chooser')
  await expect(chooser(page).openButton).toHaveText('Open 2 workspaces')

  // Act: open both from the launch chooser.
  await chooser(page).openButton.click()

  // Assert: the other opens, and the launch says why the gone one didn't (it never skips silently).
  await expect.poll(() => windowWorkspaces(page)).toEqual({ roots: [site], shown: site })
  const message = page.locator('[data-cant-open]')
  await expect(message.getByRole('heading')).toHaveText('Can\'t open old-notes')
  await expect(message).toContainText(`The folder ${gone} can't be found.`)
  await expect(message.getByRole('button')).toHaveText(['Remove from list', 'Close'])

  // Act: Remove from list.
  await message.locator('[data-cant-open-remove]').click()

  // Assert: the message closes and the gone folder leaves the history; the other stays.
  await expect(message).toHaveCount(0)
  await expect.poll(() => page.evaluate(async () => (await window.electronAPI.chooserData()).history.map(entry => entry.rootPath))).toEqual([site])
})

test('T-E-23.4.25 at 390 px the chooser takes phone sizes and keeps every control with no sideways scroll, in the list and its menus, the New workspace step and Add a server', async () => {
  // Arrange: a previous session of two workspaces, one with two canvases; the launch window made 390 px wide.
  const site = profile.folder('website-redesign')
  const notes = profile.folder('notes')
  seedProfile(profile.userDataDir, {
    history: [historyEntry(site, 10, { canvases: [{ name: 'Main' }, { name: 'Sketches' }], lastCanvas: 'Sketches' }), historyEntry(notes, 5)],
    sessions: [savedSession(1, [site, notes])],
    trusted: [site, notes],
  })
  const { app, page } = await launch('chooser')
  await expect(chooser(page).openButton).toBeVisible()
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.setBounds({ ...win.getBounds(), width: 390, height: 844 })
  })
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(390)
  const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
  const inside = (locator: ReturnType<Page['locator']>) => locator.evaluateAll(elements => elements.every(element => {
    const box = element.getBoundingClientRect()
    return box.width > 0 && box.left >= 0 && box.right <= window.innerWidth
  }))
  const list = chooser(page)

  await test.step('The list: ticks, canvas names, the row menus and both buttons, inside the window', async () => {
    await expect(list.row('website-redesign').locator('input[type="checkbox"]')).toBeChecked()
    await expect(list.row('website-redesign').locator('[data-chooser-canvas]')).toHaveText('· Sketches')
    await expect(list.row('notes').locator('[data-chooser-row-more]')).toBeVisible()
    await expect(page.getByRole('searchbox')).toHaveCount(0)
    await expect(page.locator('[data-chooser-actions] button')).toHaveText(['Open 2 workspaces', 'New workspace…', 'Add a server…'])
    expect(await inside(page.locator('[data-chooser-row], [data-chooser-actions] button'))).toBe(true)
    expect(await sideways()).toBe(0)
    // At the Phone board's sizes: 56 px rows, 48 px buttons across the window.
    const heights = (selector: string) => page.locator(selector).evaluateAll(elements => elements.map(element => Math.round(element.getBoundingClientRect().height)))
    expect(await heights('[data-chooser-row]')).toEqual([56, 56])
    expect(await heights('[data-chooser-actions] button')).toEqual([48, 48, 48])
  })

  await test.step('The canvas menu and a row\'s … menu open inside the window', async () => {
    for (const [trigger, use] of [[list.row('website-redesign').locator('[data-chooser-canvas]'), 'canvas'], [list.row('notes').locator('[data-chooser-row-more]'), 'row-more']] as const) {
      await trigger.click()
      const menu = page.locator(`[data-chooser-menu="${use}"]`)
      await expect(menu.getByRole('menuitem').or(menu.getByRole('menuitemradio')).first()).toBeVisible()
      await expect.poll(() => inside(menu), { message: `the ${use} menu sits inside the window` }).toBe(true)
      expect(await sideways()).toBe(0)
      await page.keyboard.press('Escape')
      await expect(menu).toHaveCount(0)
    }
  })

  await test.step('The New workspace step: its fields and buttons fit', async () => {
    await page.locator('[data-chooser-actions]').getByRole('button', { name: 'New workspace…' }).click()
    await expect(page.locator('[data-chooser-step="new-workspace"]')).toBeVisible()
    expect(await inside(page.locator('[data-chooser-back], [data-chooser-where], [data-chooser-folder], [data-chooser-choose], [data-chooser-create]'))).toBe(true)
    expect(await sideways()).toBe(0)
  })

  // Act: back to the list, then Add a server….
  await page.locator('[data-chooser-back]').click()
  await page.locator('[data-chooser-actions]').getByRole('button', { name: 'Add a server…' }).click()

  // Assert: Add a server's first step, its fields, Cancel and Continue fit, with no sideways scroll.
  await expect(page.locator('[data-add-server-address]')).toBeVisible()
  expect(await inside(page.locator('[data-add-server-address], [data-add-server-account], [data-chooser-continue]'))).toBe(true)
  expect(await inside(page.getByRole('button', { name: 'Cancel', exact: true }))).toBe(true)
  expect(await sideways()).toBe(0)
})
