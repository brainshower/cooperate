// Cooperate window switcher — the workspace window picker: the chord and the Window-menu item that open it,
// its rows and highlight, keyboard and pointer selection, the guest-routed chord, the single-window picker and workspace ownership,
// including a question revealed from another window — Phase: none (smaller feature) (REQ-001, REQ-002, REQ-003, REQ-004, REQ-005, REQ-006)
// Test Plan: cooperate-window-switcher §4
// Each test launches its own app (launchSwitcherFixture) on its own userData and workspace, closed in
// afterEach. The picker is asserted through its portal DOM (rows, aria-selected, footer) — never through
// window focus: under CATE_E2E activate() is a no-op (src/main/windows/windowSwitcher.ts:87), so a commit
// closes the picker but never raises the target window (Test Plan §3).
// Chord delivery: CDP keyboard input (page.keyboard) reaches the host renderer's DOM but never fires
// Electron's before-input-event in this Electron/Playwright pairing (probe, 2026-12-08 — logged, the
// picker never opened), so the host listener at windowSwitcher.ts:206 is invisible to CDP chords. The
// sendHostKeys fixture therefore emits the exact Electron.Input objects handleWindowSwitcherInput
// consumes — the shape src/main/windows/windowSwitcher.test.ts:74-80 emits — directly onto the host
// window's webContents, mirroring the direct injection sendGuestKeys uses for guests (its sendInputEvent
// path fires the guest hook). The OS→Electron chord-delivery hop is the isolated-Mac-run item (Test Plan
// §5.1). A second main window opens the way a person opens one mid-session (Remote Works Like Local
// REQ-026 AC4, REQ-033): ⌘O, tick a workspace that isn't open, choose "New window", Open. Every main window
// holds a workspace with a folder (INV-09); there is no empty window.
// Flake hardening (2026-12-08): app.evaluate can be rejected with "Execution context was destroyed, most
// likely because of a navigation" although nothing navigated — a V8 inspector bug (the awaited promise is
// held weakly; a GC during the main process's busy start-up collects it; the Node inspector answers
// "Promise was collected" and Playwright's rewriteError turns that into the navigation message; fixed in
// Electron 44.11.3 / V8 15.2, upstream microsoft/playwright#33737 — this repo pins Electron 41). The
// call may have executed before the rejection, so retryMain retries it and every side-effecting evaluate
// carries a main-side emission marker — a retry must never re-emit a key burst or click a menu item twice.
// The second window is opened from the page (the chooser), not by a main-process evaluate, so it needs no
// retry.
import { test, expect } from '@playwright/test'
import path from 'node:path'
import { focusHiddenWindow } from './fixtures/electron-app'
import { installFauxResponder, startPiPanel } from './fixtures/faux-pi'
import { E2E_TIMEOUT_30000_MS } from './fixtures/timeouts'
import { sendGuestKeys, type GuestKeyEvent } from './fixtures/context'
import { focusGuest, holdNextMainWindow, launchSwitcherFixture, navigatorShowing, SECOND_FOLDER_NAME, type SwitcherFixture } from './fixtures/switcher-app'
import { chordKey, input, isContextDestroyed, modifierReleases, retryMain, sendHostKeys, type SyntheticInput } from './fixtures/workspace-switcher-input'
import { chooser, windowWorkspaces } from './fixtures/workspace-chooser'
import type { Page } from 'playwright'

const IS_MAC = process.platform === 'darwin'

const picker = (f: SwitcherFixture) => f.page.locator('[data-testid="workspace-window-switcher"]')
const rows = (f: SwitcherFixture) => f.page.locator('[data-testid="workspace-window-switcher"] [role="option"]')
const footer = (f: SwitcherFixture) => f.page.locator('[data-testid="workspace-window-switcher"] footer')

/** Escape as a person presses it while the chord's modifiers are still held. */
function escapeHeld(): SyntheticInput {
  return IS_MAC
    ? input('keyDown', 'Escape', 'Escape', { meta: true, control: true })
    : input('keyDown', 'Escape', 'Escape', { control: true, alt: true })
}

/** An arrow as a person presses it while the chord's modifiers are still held. */
function arrowHeld(key: 'ArrowDown' | 'ArrowUp'): SyntheticInput {
  return IS_MAC
    ? input('keyDown', key, key, { meta: true, control: true })
    : input('keyDown', key, key, { control: true, alt: true })
}

/** The chord as guest WebContents input events (sendGuestKeys' sendInputEvent path,
 *  which fires the guest's before-input-event hook). */
function guestChord(): GuestKeyEvent[] {
  return IS_MAC
    ? [{ type: 'keyDown', key: '`', modifiers: ['meta', 'control'] }]
    : [{ type: 'keyDown', key: 'w', modifiers: ['control', 'alt'] }]
}

/** The fixture's second folder: in the ⌘O history, held by no window, opened in a second
 *  window by the tests that need one. */
const SECOND_FOLDER = SECOND_FOLDER_NAME

/** The chooser's "New window" choice, as a person makes it mid-session (Remote Works Like
 *  Local REQ-026 AC4): ⌘O over `from`, tick `name`'s row, choose "New window", Open. */
async function chooseInNewWindow(from: Page, name: string): Promise<void> {
  const list = chooser(from)
  await from.keyboard.press('ControlOrMeta+o')
  await list.row(name).click()
  await from.locator('[data-chooser-window-choice]').getByRole('radio', { name: 'New window' }).click()
  await list.openButton.click()
  await expect(list.card).toHaveCount(0)
}

/** Open `name` in a new main window through the chooser and wait for its page. */
async function openInNewWindow(f: SwitcherFixture, from: Page, name: string): Promise<Page> {
  const opened = f.app.waitForEvent('window', page => page.url().includes('type=main'))
  await chooseInNewWindow(from, name)
  const page = await opened
  await page.waitForFunction(() => window.__cateE2E?.ready === true)
  return page
}

/** A second main window, holding the second folder. expect.poll does not retry a callback
 *  that throws (upstream #33737's guidance), so the inspector flake is caught inside and
 *  reported as a not-yet value. */
async function openSecondWindow(f: SwitcherFixture): Promise<Page> {
  const page = await openInNewWindow(f, f.page, SECOND_FOLDER)
  await expect.poll(async () => {
    try {
      return await f.app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed()).length)
    } catch (error) {
      if (!isContextDestroyed(error)) throw error
      return -1
    }
  }).toBe(2)
  return page
}

/** Open the picker through the Window menu's "Switch Workspace Across CoOperate Windows" item.
 *  The marker makes the click idempotent across retries. */
async function openSwitcherFromMenu(f: SwitcherFixture): Promise<void> {
  await retryMain(() => f.app.evaluate(({ Menu }) => {
    const scope = globalThis as unknown as { __switcherE2EEmitted?: Set<string> }
    if (!scope.__switcherE2EEmitted) scope.__switcherE2EEmitted = new Set()
    if (scope.__switcherE2EEmitted.has('switcher-from-menu')) return
    scope.__switcherE2EEmitted.add('switcher-from-menu')
    const windowMenu = Menu.getApplicationMenu()!.items.find((item) => item.label === 'Window')!
    const item = windowMenu.submenu!.items.find(item => item.label === 'Switch Workspace Across CoOperate Windows')
    if (!item) throw new Error('Window menu is missing Switch Workspace Across CoOperate Windows')
    item.click()
  }))
}

/** Deliver the chord's keyDown and wait for the picker's portal (the 150 ms delayed open). */
async function openPicker(f: SwitcherFixture, windowId: number): Promise<void> {
  await sendHostKeys(f, windowId, [chordKey()])
  await expect(picker(f)).toBeVisible()
}

/** launchSwitcherFixture closes its own app on error (switcher-app.ts:97-100), so
 *  relaunching after a start-up-phase inspector flake inside the fixture is safe. */
async function launchFixture(): Promise<SwitcherFixture> {
  try {
    return await launchSwitcherFixture()
  } catch (error) {
    if (!isContextDestroyed(error)) throw error
    return await launchSwitcherFixture()
  }
}

let f: SwitcherFixture
let hostId: number

test.beforeEach(async () => {
  f = await launchFixture()
  const native = await retryMain(() => f.app.browserWindow(f.page))
  try { hostId = await retryMain(() => native.evaluate((win) => win.id)) } finally { await native.dispose() }
})

test.afterEach(async () => { if (f) await f.close() })

test('T-E-001 the held chord opens the picker with one workspace in each of two windows, the host row marked Current and the highlight on the last-used alternative', async () => {
  await openSecondWindow(f)
  await openPicker(f, hostId)
  // Arrange complete: two main windows, the chord delivered and held past the 150 ms delay.
  await expect(picker(f).locator('h2')).toHaveText('Switch workspace')
  await expect(rows(f)).toHaveCount(2)
  // The host window's row is first and marked Current; the highlight sits on the
  // other (last-used alternative) row; the footer stays hidden before any arrow.
  await expect(rows(f).first()).toContainText('Current')
  await expect(rows(f).first()).toHaveAttribute('aria-selected', 'false')
  await expect(rows(f).nth(1)).toHaveAttribute('aria-selected', 'true')
  await expect(footer(f)).toBeHidden()
  await sendHostKeys(f, hostId, [escapeHeld()])
  await expect(picker(f)).toBeHidden()
})

test('T-E-002 the arrow keys move the highlight between the two windows and the first arrow reveals the Enter and Esc footer', async () => {
  await openSecondWindow(f)
  await openPicker(f, hostId)
  await expect(footer(f)).toBeHidden()
  // ArrowDown wraps from the alternative row to the host window's row.
  await sendHostKeys(f, hostId, [arrowHeld('ArrowDown')])
  await expect(rows(f).first()).toHaveAttribute('aria-selected', 'true')
  await expect(footer(f)).toBeVisible()
  await expect(footer(f)).toContainText('Enter')
  await expect(footer(f)).toContainText('Select')
  await expect(footer(f)).toContainText('Esc')
  await expect(footer(f)).toContainText('Cancel')
  // ArrowUp wraps back to the alternative row.
  await sendHostKeys(f, hostId, [arrowHeld('ArrowUp')])
  await expect(rows(f).nth(1)).toHaveAttribute('aria-selected', 'true')
  await sendHostKeys(f, hostId, [escapeHeld()])
  await expect(picker(f)).toBeHidden()
})

test('T-E-003 after an arrow press the picker stays open when the modifiers are released, and Enter commits it', async () => {
  await openSecondWindow(f)
  await openPicker(f, hostId)
  await sendHostKeys(f, hostId, [arrowHeld('ArrowDown')])
  await sendHostKeys(f, hostId, modifierReleases())
  // Explicit mode: the modifier release no longer switches — the picker stays.
  await expect(picker(f)).toBeVisible()
  await expect(rows(f).first()).toHaveAttribute('aria-selected', 'true')
  await sendHostKeys(f, hostId, [input('keyDown', 'Enter', 'Enter')])
  await expect(picker(f)).toBeHidden()
})

test('T-E-004 Escape dismisses the picker, and so does a click outside the card', async () => {
  await openSecondWindow(f)
  await openPicker(f, hostId)
  await sendHostKeys(f, hostId, [escapeHeld()])
  await expect(picker(f)).toBeHidden()
  await openPicker(f, hostId)
  // A real click on the scrim beside the card chooses no window and dismisses.
  await f.page.mouse.click(24, 24)
  await expect(picker(f)).toBeHidden()
})

test('T-E-005 a quick tap of the chord never shows the picker', async () => {
  await openSecondWindow(f)
  await f.page.evaluate(() => {
    const w = window as unknown as { __pickerSeen: number }
    w.__pickerSeen = 0
    new MutationObserver(() => { if (document.querySelector('[data-testid="workspace-window-switcher"]')) w.__pickerSeen += 1 })
      .observe(document.body, { childList: true, subtree: true })
  })
  // The tap as one synchronous burst: keyDown, then the two modifier releases — the
  // commit lands microseconds after the keyDown, far inside the 150 ms delay, and
  // clears its timer before the picker can open.
  await sendHostKeys(f, hostId, [chordKey(), ...modifierReleases()])
  // eslint-disable-next-line playwright/no-wait-for-timeout -- wait past the 150 ms delayed-open threshold to observe a forbidden picker.
  await f.page.waitForTimeout(400)
  expect(await f.page.evaluate(() => (window as unknown as { __pickerSeen: number }).__pickerSeen)).toBe(0)
  await expect(picker(f)).toHaveCount(0)
})

test('T-E-006 the chord routed from a focused browser guest opens the picker in the host window and the guest arrows move the highlight', async () => {
  const url = f.pageUrl('Guest')
  const browser = await f.browser(url, { x: 700, y: 120 })
  await openSecondWindow(f)
  await focusGuest(f, url, browser.panelId)
  // sendGuestKeys is a shared fixture and its evaluate is async (a retry could
  // re-send), so it is not wrapped — its calls land mid-test, once the main
  // process has settled, where the start-up-phase flake does not reach.
  expect(await sendGuestKeys(f.app, url, guestChord())).toBe(true)
  await expect(picker(f)).toBeVisible()
  await expect(rows(f)).toHaveCount(2)
  // The guest's ArrowDown moves the highlight to the host window's row and reveals
  // the footer — the open picker is driven from the guest.
  expect(await sendGuestKeys(f.app, url, [{ type: 'keyDown', key: 'Down' }])).toBe(true)
  await expect(rows(f).first()).toHaveAttribute('aria-selected', 'true')
  await expect(footer(f)).toBeVisible()
  // The dismissing Escape is the host's: a CDP Escape never reached the main session
  // (the probe's :163 failure), so it goes through the synthetic emission.
  await sendHostKeys(f, hostId, [escapeHeld()])
  await expect(picker(f)).toBeHidden()
})

test('T-E-007 the Window menu opens the picker immediately and clicking a row commits it', async () => {
  await openSecondWindow(f)
  // focusHiddenWindow's main-side effects (isFocused overrides, the focus event)
  // are idempotent, so retrying the whole call on the flake is safe.
  await retryMain(() => focusHiddenWindow(f.app, f.page))
  await openSwitcherFromMenu(f)
  // No chord and no hold: the menu session is explicit and shown at once.
  await expect(picker(f)).toBeVisible()
  await expect(rows(f)).toHaveCount(2)
  await rows(f).nth(1).click()
  await expect(picker(f)).toBeHidden()
})

test('T-E-008 the held chord shows the sole workspace selected as Current and releasing it closes the picker', async () => {
  await test.step('hold the shortcut with one workspace open', async () => {
    await sendHostKeys(f, hostId, [chordKey()])
    await expect(picker(f).getByRole('dialog', { name: 'Switch workspace' })).toBeVisible()
    await expect(rows(f)).toHaveCount(1)
    const current = picker(f).getByRole('option', { selected: true })
    await expect(current.getByText(path.basename(f.workspace), { exact: true })).toBeVisible()
    await expect(current.getByText('Current', { exact: true })).toBeVisible()
    await expect(footer(f)).toBeHidden()
  })

  await test.step('release the shortcut', async () => {
    await sendHostKeys(f, hostId, modifierReleases())
    await expect(picker(f)).toBeHidden()
  })
})

test('T-E-009 a second window holds its own workspace, and choosing the first window\'s workspace from it brings back that workspace\'s original canvas in the first window', {
  annotation: { type: 'requirement', description: 'REQ-006: When the user opens an existing workspace from another window’s chooser, the app shall show it in its owner window.' },
}, async () => {
  const { panelId } = await f.editor({ x: 160, y: 140 })
  await f.page.evaluate(() => window.__cateE2E!.saveAndReloadWorkspace())
  const editor = f.page.locator(`[data-panel-host="${panelId}"]`)
  await expect(editor).toBeVisible()

  const secondPage = await test.step('Open a second window from the chooser', async () => {
    const second = await openSecondWindow(f)
    await expect.poll(async () => path.basename((await windowWorkspaces(second)).shown ?? '')).toBe(SECOND_FOLDER)
    await expect(second.locator(`[data-panel-host="${panelId}"]`)).toHaveCount(0)
    return second
  })

  await test.step('Choose the first window\'s workspace from the second window', async () => {
    // The first window moves to another workspace, so its original canvas is hidden.
    await f.addWorkspaceWithEditor('Other workspace')
    await expect(editor).toHaveCount(0)
    await secondPage.getByTestId('workspace-open').click()
    await chooser(secondPage).row(path.basename(f.workspace)).click()
    await expect(editor).toBeVisible()
    await expect(secondPage.locator('[data-nav-workspaces-toggle]')).toContainText(SECOND_FOLDER)
    await expect(secondPage.locator(`[data-panel-host="${panelId}"]`)).toHaveCount(0)
  })
})

test('T-E-010 choosing an unseen saved workspace from another window restores its editor in the original window', {
  annotation: { type: 'requirement', description: 'REQ-006: When the user chooses a saved workspace from another window, the app shall restore the workspace in its owner window.' },
}, async () => {
  // Arrange two saved workspaces and start a new app session with the first selected.
  const firstId = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
  const firstEditor = await f.editor({ x: 160, y: 140 })
  const secondEditor = await f.addWorkspaceWithEditor('Second workspace')
  await f.page.evaluate(async id => {
    const harness = window.__cateE2E!
    await harness.selectWorkspace(id)
    await harness.saveAndReloadWorkspace()
  }, firstId)
  await f.restart()
  const firstPanel = f.page.locator(`[data-panel-host="${firstEditor.panelId}"]`)
  await expect(firstPanel).toBeVisible()

  const secondPage = await test.step('Open a new window from the chooser', async () => {
    const second = await openSecondWindow(f)
    await expect.poll(async () => path.basename((await windowWorkspaces(second)).shown ?? '')).toBe(SECOND_FOLDER)
    return second
  }, { box: true })

  await test.step('Choose the saved workspace in the second window', async () => {
    await secondPage.getByTestId('workspace-open').click()
    await chooser(secondPage).row('Second workspace').click()
    await expect(f.page.locator(`[data-panel-host="${secondEditor.panelId}"]`)).toBeVisible()
    await expect(firstPanel).toHaveCount(0)
    await expect(secondPage.locator('[data-nav-workspaces-toggle]')).toContainText(SECOND_FOLDER)
    await expect(secondPage.locator(`[data-panel-host="${secondEditor.panelId}"]`)).toHaveCount(0)
    await expect(secondPage.locator(`[data-panel-host="${firstEditor.panelId}"]`)).toHaveCount(0)
  })
})

test('T-E-011 a Navigator pick during Follow restores the saved editor in its original window and preserves the other windows', {
  annotation: { type: 'requirement', description: 'REQ-006: When the user opens a workspace from the Navigator during Follow, the app shall show the workspace in its owner window.' },
}, async () => {
  // Arrange three saved workspaces; the second is closed (it stays in the history) so it can
  // open in its own window, and the third stays saved in the first window, not yet shown.
  const firstId = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
  const firstEditor = await f.editor({ x: 160, y: 140 })
  const second = await f.addWorkspaceWithEditor('Second workspace')
  const third = await f.addWorkspaceWithEditor('Third workspace')
  await f.page.evaluate(async ({ firstId, secondId }) => {
    const harness = window.__cateE2E!
    await harness.selectWorkspace(firstId)
    await harness.saveAndReloadWorkspace()
    harness.removeWorkspace(secondId)
  }, { firstId, secondId: second.workspaceId })
  await f.restart()
  const secondPage = await openInNewWindow(f, f.page, 'Second workspace')
  const secondPanel = secondPage.locator(`[data-panel-host="${second.panelId}"]`)
  await expect(secondPanel).toBeVisible()
  await focusHiddenWindow(f.app, secondPage)
  await secondPage.evaluate(() => window.electronAPI.navigatorSetFollow(true))
  await secondPage.locator('[data-nav-pop-out]').click()
  await expect.poll(() => f.app.windows().filter(page => page.url() === 'about:blank').length).toBe(1)
  const navigator = f.app.windows().find(page => page.url() === 'about:blank')!
  const pickerButton = navigator.getByTestId('workspace-open')
  await expect(pickerButton).toBeVisible()
  await expect.poll(() => secondPage.evaluate(() => window.__cateE2E!.selectedWorkspaceId())).toBe(second.workspaceId)

  const release = await test.step('Open a third main window from the chooser', () =>
    holdNextMainWindow(f.app, () => chooseInNewWindow(f.page, SECOND_FOLDER)), { box: true })

  const thirdPage = await test.step('Pick the third workspace during the Navigator handoff', async () => {
    await pickerButton.click()
    await chooser(secondPage).row('Third workspace').click()
    return release()
  })

  await expect(f.page.locator(`[data-panel-host="${third.panelId}"]`)).toBeVisible()
  await expect(thirdPage.locator(`[data-panel-host="${third.panelId}"]`)).toHaveCount(0)
  await expect(secondPanel).toBeVisible()
  await expect(f.page.locator(`[data-panel-host="${firstEditor.panelId}"]`)).toHaveCount(0)

  await expect.poll(async () => path.basename((await windowWorkspaces(thirdPage)).shown ?? '')).toBe(SECOND_FOLDER)
  await focusHiddenWindow(f.app, thirdPage)
  await openSwitcherFromMenu(f)
  const windowRows = thirdPage.getByTestId('workspace-window-switcher').getByRole('option')
  await expect(windowRows).toHaveCount(4)
  await expect(windowRows.filter({ hasText: 'Current' }).getByText(SECOND_FOLDER, { exact: true })).toBeVisible()
  await expect(windowRows.getByText(path.basename(f.workspace), { exact: true })).toBeVisible()
  await expect(windowRows.getByText('Second workspace', { exact: true })).toBeVisible()
  await expect(windowRows.getByText('Third workspace', { exact: true })).toBeVisible()
})

test('T-E-012 ten saved workspaces opened one by one into new windows while the Navigator follows each keep their own canvases', async () => {
  test.setTimeout(120_000)

  // This is one growing set of windows. Each new window must preserve all the
  // windows that were already open.
  const first = await test.step('Save ten workspaces with a different editor in each, closing all but the first', async () => {
    const id = await f.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
    const editor = await f.editor({ x: 160, y: 140 })
    const saved = []
    for (let number = 2; number <= 10; number++) {
      const name = `Saved workspace ${number}`
      saved.push({ name, ...await f.addWorkspaceWithEditor(name) })
    }
    // Closed, each stays in the history and can open in its own window.
    await f.page.evaluate(async ({ back, closing }) => {
      const harness = window.__cateE2E!
      await harness.selectWorkspace(back)
      await harness.saveAndReloadWorkspace()
      for (const workspaceId of closing) harness.removeWorkspace(workspaceId)
    }, { back: id, closing: saved.map(workspace => workspace.workspaceId) })
    return { ...editor, saved }
  })

  const [second, ...later] = first.saved

  const secondPage = await test.step('Open the second saved workspace in a new window and pop out its Navigator', async () => {
    const page = await openInNewWindow(f, f.page, second.name)
    await expect(page.locator(`[data-panel-host="${second.panelId}"]`)).toBeVisible()
    await focusHiddenWindow(f.app, page)
    await page.evaluate(() => window.electronAPI.navigatorSetFollow(true))
    await page.locator('[data-nav-pop-out]').click()
    return page
  }, { box: true })

  const open = [
    { page: f.page, panelId: first.panelId, name: path.basename(f.workspace) },
    { page: secondPage, panelId: second.panelId, name: second.name },
  ]
  for (const workspace of later) {
    await test.step(`Open ${workspace.name} in a new window during Navigator Follow`, async () => {
      const previous = open.at(-1)!
      await navigatorShowing(f.app, previous.name)
      const release = await holdNextMainWindow(f.app, () => chooseInNewWindow(f.page, workspace.name))
      const page = await release()
      open.push({ page, panelId: workspace.panelId, name: workspace.name })

      await navigatorShowing(f.app, workspace.name)
      for (const window of open) {
        await expect(window.page.locator(`[data-panel-host="${window.panelId}"]`)).toBeVisible()
      }
    })
  }

  await test.step('Check all ten saved names in the window switcher', async () => {
    const last = open.at(-1)!
    await focusHiddenWindow(f.app, last.page)
    await openSwitcherFromMenu(f)
    const windowRows = last.page.getByTestId('workspace-window-switcher').getByRole('option')
    await expect(windowRows).toHaveCount(10)
    for (const window of open) {
      await expect(windowRows.getByText(window.name, { exact: true })).toHaveCount(1)
    }
  })
})

test('T-E-013 revealing an agent question from another window shows it in the window that holds its workspace', {
  annotation: { type: 'requirement', description: 'REQ-006: When the user reveals an agent question from a window that does not hold its workspace, the app shall show the question in the main window that holds the workspace and leave the revealing window on its own workspace.' },
}, async () => {
  const question = 'Which product milestone should we use?'
  // Arrange: the first window holds the product workspace with an editor, saved before a
  // second window opens; the second window holds the second folder with its own editor.
  const productEditor = await f.editor({ x: 160, y: 140 })
  await f.page.evaluate(() => window.__cateE2E!.saveAndReloadWorkspace())

  const second = await test.step('Open the second folder in a second window', async () => {
    const page = await openSecondWindow(f)
    await expect.poll(async () => path.basename((await windowWorkspaces(page)).shown ?? '')).toBe(SECOND_FOLDER)
    return page
  })

  const secondNodeId = await second.evaluate(() => window.__cateE2E!.createEditor({ x: 160, y: 150 }))
  const secondEditor = second.getByTestId(`canvas-node-${secondNodeId}`)
  await expect(secondEditor).toBeVisible()

  await test.step('The product workspace\'s agent asks a question', async () => {
    await installFauxResponder(f, `() => fauxAssistantMessage([fauxToolCall('ask_user', {
      questions: [{ question: ${JSON.stringify(question)}, options: [{ label: 'Alpha' }] }],
    }, { id: 'milestone' })])`)
    await startPiPanel(f, { x: 420, y: 180 }, 'Ask me which milestone to use')
  })

  await test.step('Reveal the question from the second window', async () => {
    await focusHiddenWindow(f.app, second)
    const request = second.getByTestId('needs-input-request').filter({ hasText: question })
    await expect(request).toBeVisible({ timeout: E2E_TIMEOUT_30000_MS })
    await request.getByTestId('needs-input-reveal').click()
  })

  // Assert: the question opens in the first window, the second window keeps its own
  // workspace and editor, and each workspace is held by one window.
  await expect(f.page.getByTestId('question-slideout').filter({ hasText: question })).toBeVisible()
  await expect(f.page.getByTestId(`canvas-node-${productEditor.nodeId}`)).toBeVisible()
  await expect(second.getByTestId('workspace-header-toggle')).toContainText(SECOND_FOLDER)
  await expect(secondEditor).toBeVisible()
  await focusHiddenWindow(f.app, f.page)
  await openSwitcherFromMenu(f)
  await expect(rows(f)).toHaveCount(2)
  await expect(rows(f).filter({ hasText: path.basename(f.workspace) })).toHaveCount(1)
})
