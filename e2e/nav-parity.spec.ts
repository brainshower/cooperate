// Navigation Consolidation — the sidebar's feature parity: chat rows, the switcher, Files, Changes, Windows, Search, shortcuts and keyboard-only use — Phase: none (smaller feature), Navigation Consolidation phase 3 (REQ-001, REQ-002, REQ-010, REQ-012, REQ-013, REQ-014, REQ-015, REQ-016, REQ-017, REQ-018, REQ-019), Phase 25 (REQ-017)
// Test Plan: navigation-consolidation §4.1.1, §4.1.3 – §4.1.11
// Navigation Consolidation, phase 3: everything today's sidebars do works in
// the new one. Native menus are answered in main (fixtures/nativeMenu.ts).
// Each test launches its own app on its own workspace and userData; the app is
// closed in afterEach, so a failure keeps its trace and screenshot.
import { currentWorkspaceButton } from './fixtures/switcher-app'
import { test, expect, type Locator, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { ElectronApplication } from 'playwright'
import { windowStack, windowTab } from './fixtures/window-tabs'
import { launchApp, closeApp } from './fixtures/electron-app'
import { focusPanel, installFauxResponder, openFauxGate, overviewOf, startPiPanel, writeRole } from './fixtures/faux-pi'
import { answerNativeMenus, menuIds, menusShown, pickNextMenuItem } from './fixtures/nativeMenu'
import { chooser } from './fixtures/workspace-chooser'

const env = { PI_OFFLINE: '1' }
const row = (page: Page, chatId: string) => page.locator(`[data-chat-row="${chatId}"]`)
const group = (page: Page, name: 'pinned' | 'recents') => page.locator(`[data-nav-chat-group="${name}"] [data-chat-row]`)
const savedChats = async (workspace: string) =>
  (JSON.parse(await fs.readFile(path.join(workspace, '.cooperate/chats.json'), 'utf8')).chats as Array<{ id: string; title: string; pinned?: boolean; pinOrder?: number; hostPanelId?: string }>)

async function openWorkspace(page: Page, workspace: string) {
  const opened = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), workspace)
  await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 10_000 }).catch(() => undefined)
  expect(await opened).toBe(true)
}

async function seedChats(workspace: string, chats: Array<{ id: string; title: string; lastMessageAt: number }>) {
  await fs.mkdir(path.join(workspace, '.cooperate'), { recursive: true })
  await fs.writeFile(path.join(workspace, '.cooperate/chats.json'), JSON.stringify({
    version: 1, chats: chats.map(chat => ({ ...chat, createdAt: 1, updatedAt: 1 })),
  }))
}

async function rightClickPick(app: ElectronApplication, target: ReturnType<Page['locator']>, id: string) {
  await pickNextMenuItem(app, id)
  await target.click({ button: 'right' })
}

/** Quit the way a user does: any quit question answered, and a clean exit
 *  required, so everything Cate saves on quit is saved (closeApp would kill a
 *  quit still waiting on a question). */
async function quitCleanly(quitting: ElectronApplication): Promise<void> {
  const child = quitting.process()
  const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)))
  await quitting.evaluate(({ app: electronApp, dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
    setTimeout(() => electronApp.quit(), 0)
  })
  expect(await exited, 'Cate must quit cleanly').toBe(0)
}

const mod = process.platform === 'darwin' ? 'Meta' : 'Control'

/** The focused element's attributes, for a failure message. */
const focusedElement = (page: Page) => page.evaluate(() => {
  const el = document.activeElement as HTMLElement | null
  return el ? [...el.attributes].map(a => `${a.name}=${a.value}`).join(' ') : 'nothing'
})

/** Tab (or Shift-Tab) the way a person does until `selector` has focus; fails naming
 *  where focus is instead. The number of stops depends on what the sidebar shows. */
async function tabTo(page: Page, selector: string, { back = false } = {}): Promise<void> {
  await test.step(`${back ? 'Shift-Tab' : 'Tab'} to ${selector}`, async () => {
    const reached = () => page.evaluate(sel => !!document.activeElement?.matches(sel), selector)
    for (let stops = 0; stops < 60 && !(await reached()); stops++) await page.keyboard.press(back ? 'Shift+Tab' : 'Tab')
    const where = await focusedElement(page)
    await expect(page.locator(selector).first(), `could not ${back ? 'Shift-Tab' : 'Tab'} to ${selector}; focus is on ${where}`).toBeFocused({ timeout: 0 })
  }, { box: true })
}

/** ↓ through a tree until `target` is selected; fails naming the selected row instead. */
async function arrowDownTo(page: Page, target: Locator): Promise<void> {
  await test.step('↓ to the row', async () => {
    const selected = async () => (await target.getAttribute('aria-selected')) === 'true'
    for (let presses = 0; presses < 20 && !(await selected()); presses++) await page.keyboard.press('ArrowDown')
    const at = await page.evaluate(() => document.querySelector('[aria-selected="true"][data-filepath]')?.getAttribute('data-filepath') ?? 'none')
    await expect(target, `↓ never selected the row; the selected row is ${at}`).toHaveAttribute('aria-selected', 'true', { timeout: 0 })
  }, { box: true })
}

/** ⌘B twice: hide the sidebar, then show it again with Search focused. */
async function backToSearch(page: Page): Promise<void> {
  await test.step('⌘B twice: back to Search', async () => {
    await page.keyboard.press(`${mod}+b`)
    await page.keyboard.press(`${mod}+b`)
    await expect(page.locator('[data-nav-search]')).toBeFocused()
  }, { box: true })
}

test.describe('sidebar feature parity', () => {
  let app: ElectronApplication | undefined
  let workspace = ''
  let userData = ''
  /** Extra folders a test makes; removed after its app has closed. */
  const extra: string[] = []

  test.beforeEach(async () => {
    workspace = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cate-parity-e2e-')))
    userData = await fs.mkdtemp(path.join(os.tmpdir(), 'cate-parity-userdata-'))
    await fs.writeFile(path.join(workspace, '.gitignore'), '.cooperate/\n')
    execFileSync('git', ['init', '-q'], { cwd: workspace })
    execFileSync('git', ['add', '.gitignore'], { cwd: workspace })
    execFileSync('git', ['-c', 'user.email=e2e@test', '-c', 'user.name=e2e', 'commit', '-q', '-m', 'init'], { cwd: workspace })
  })

  test.afterEach(async () => {
    // The app writes into its folders until it closes.
    if (app) await closeApp(app)
    app = undefined
    for (const folder of [workspace, userData, ...extra.splice(0)]) await fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  })

  test('T-E-024 chat menu: rename, pin and pin order survive a restart; Delete asks first', { annotation: [
    { type: 'requirement', description: 'REQ-012: When the app restarts, the chat list shall preserve the renamed chat and pin order.' },
    { type: 'requirement-source', description: 'REQ-017: provenance-foundations' },
    { type: 'requirement', description: 'REQ-017: The chat menu shall place Archive before Delete.' },
    { type: 'requirement', description: 'REQ-017: The Delete dialog shall require confirmation to remove the conversation.' },
  ] }, async () => {
    await seedChats(workspace, [
      { id: 'a', title: 'Alpha plan', lastMessageAt: 30 },
      { id: 'b', title: 'Beta notes', lastMessageAt: 20 },
      { id: 'c', title: 'Gamma scratch', lastMessageAt: 10 },
    ])
    // The Git question was answered before ("keep"): asked at the relaunch, it holds macOS until someone answers.
    await fs.mkdir(path.join(workspace, '.cooperate/recovery'))
    await fs.writeFile(path.join(workspace, '.cooperate/recovery/keep-ignore'), '1')
    let launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    let page = launched.mainWindow
    await openWorkspace(page, workspace)
    await answerNativeMenus(app)
    await expect(group(page, 'recents')).toHaveCount(3)

    await test.step('Rename and inspect the native menu', async () => {
      // Rename from the menu: the row turns into a field. A chat whose agent
      // never started keeps the new name itself, however old the chat is.
      await rightClickPick(launched.electronApp, page.getByTestId('chat-row-a'), 'rename')
      const field = page.getByTestId('chat-rename')
      await expect(field).toBeFocused()
      await field.fill('Alpha, renamed')
      await field.press('Enter')
      await expect(page.getByTestId('chat-row-a')).toContainText('Alpha, renamed')
      // The seeded folder is an older workspace, so its upgrade may be announced; renaming announces nothing.
      await expect(page.getByTestId('transient-notice').filter({ hasNotText: 'Workspace upgraded' })).toHaveCount(0)
      expect(menuIds((await menusShown(launched.electronApp))[0])).toStrictEqual(['open-canvas', 'open-tab', 'rename', 'Change color', 'pin', 'make-private', 'spawn', 'archive', 'delete'])
    })

    await test.step('Pin two chats and reorder them', async () => {
      // Pin two, then drag the second above the first.
      await rightClickPick(launched.electronApp, page.getByTestId('chat-row-a'), 'pin')
      await rightClickPick(launched.electronApp, page.getByTestId('chat-row-b'), 'pin')
      await expect(group(page, 'pinned')).toHaveText([/Alpha, renamed/, /Beta notes/])
      await page.getByTestId('chat-row-b').dragTo(page.getByTestId('chat-row-a'), { targetPosition: { x: 40, y: 2 } })
      await expect(group(page, 'pinned')).toHaveText([/Beta notes/, /Alpha, renamed/])
      await expect(group(page, 'recents')).toHaveText([/Gamma scratch/])
    })

    // Saved before the restart.
    await expect.poll(async () => (await savedChats(workspace)).filter(chat => chat.pinned)
      .sort((x, y) => (x.pinOrder ?? 0) - (y.pinOrder ?? 0)).map(chat => chat.id)).toStrictEqual(['b', 'a'])
    await quitCleanly(app); app = undefined
    launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    page = launched.mainWindow
    await answerNativeMenus(app)
    await expect(group(page, 'pinned')).toHaveText([/Beta notes/, /Alpha, renamed/])

    await test.step('Cancel deletion and then confirm it', async () => {
      // Delete asks first: cancelling keeps the chat, confirming removes it.
      await rightClickPick(launched.electronApp, page.getByTestId('chat-row-c'), 'delete')
      await expect(page.getByTestId('confirm-title')).toContainText('Gamma scratch')
      await page.getByTestId('confirm-cancel').click()
      await expect(page.getByTestId('chat-row-c')).toBeVisible()
      expect((await savedChats(workspace)).map(chat => chat.id)).toContain('c')
      await rightClickPick(launched.electronApp, page.getByTestId('chat-row-c'), 'delete')
      await expect(page.getByTestId('confirm-title')).toContainText('Gamma scratch')
      await page.getByTestId('confirm-action').click()
      await expect(page.getByTestId('chat-row-c')).toHaveCount(0)
      await expect.poll(async () => (await savedChats(workspace)).map(chat => chat.id).sort()).toStrictEqual(['a', 'b'])
    })
  })

  test('T-E-025 Open as tab from the menu, a click on the open chat brings it forward, and a closed chat dragged onto the tab bar opens there', async () => {
    await seedChats(workspace, [
      { id: 'tab', title: 'Open me as a tab', lastMessageAt: 20 },
      { id: 'drag', title: 'Drag me to the tabs', lastMessageAt: 10 },
    ])
    const launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    const page = launched.mainWindow
    await openWorkspace(page, workspace)
    await answerNativeMenus(app)
    await openFauxGate({ app, page, workspace, userData })

    await rightClickPick(app, row(page, 'tab'), 'open-tab')
    let opened = ''
    await expect.poll(async () => (opened = await page.evaluate(() => window.__cateE2E!.chatList().find(c => c.id === 'tab')?.hostPanelId ?? ''))).not.toBe('')
    expect((await page.evaluate(id => window.__cateE2E!.panelLocation(id), opened))?.kind).toBe('dock')

    // Clicking the open chat again brings it forward instead of opening a second window.
    const agentWindows = () => page.evaluate(() => window.__cateE2E!.panelIdsOfType('cateAgent').length)
    const windowsBefore = await agentWindows()
    await page.evaluate(() => window.__cateE2E!.clearPanelFocus())
    await row(page, 'tab').click()
    await expect.poll(() => page.evaluate(() => window.__cateE2E!.activePanelId())).toBe(opened)
    expect(await page.evaluate(() => window.__cateE2E!.chatList().find(c => c.id === 'tab')?.hostPanelId)).toBe(opened)
    expect(await agentWindows()).toBe(windowsBefore)

    await row(page, 'drag').dragTo(page.locator('[data-dock-zone="center"] [data-tab-panel-id]').first())
    let dropped = ''
    await expect.poll(async () => (dropped = await page.evaluate(() => window.__cateE2E!.chatList().find(c => c.id === 'drag')?.hostPanelId ?? ''))).not.toBe('')
    expect((await page.evaluate(id => window.__cateE2E!.panelLocation(id), dropped))?.kind).toBe('dock')
  })

  test('T-E-026 a live chat dragged to another agent window asks its questions there', async () => {
    test.setTimeout(150_000)
    const launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    const page = launched.mainWindow
    await openWorkspace(page, workspace)
    const f = { app, page, workspace, userData }
    await installFauxResponder(f, `(context) => {
      const last = JSON.stringify(context.messages.filter(message => message.role === 'user').at(-1) ?? '')
      if (last.includes('ASK_NOW') && !context.messages.some(message => message.role === 'toolResult')) {
        return fauxAssistantMessage([fauxToolCall('ask_user', { questions: [{ question: 'Which window am I in?', options: [{ label: 'The new one' }] }] }, { id: 'ask-1' })])
      }
      return fauxAssistantMessage('Ready.')
    }`)
    const chat = await startPiPanel(f, { x: 500, y: 80 }, 'Move me between windows')
    await expect(chat.surface.locator('[data-pi-transcript]')).toContainText('Ready.', { timeout: 45_000 })
    const other = await page.evaluate(at => window.__cateE2E!.createCateAgentPanel(at), { x: 500, y: 700 })
    const target = await focusPanel(f, other)

    await row(page, chat.chatId).dragTo(target)
    const stack = windowStack(page, other)
    await expect(stack.locator('[data-tab-panel-id]')).toHaveCount(2)
    const getHost = () => page.evaluate(id => window.__cateE2E!.chatList().find(c => c.id === id)?.hostPanelId, chat.chatId)
    await expect.poll(async () => { const host = await getHost(); return !!host && host !== chat.panelId }).toBe(true)
    const moved = (await getHost())!
    expect(moved).toBeTruthy()
    expect(moved).not.toBe(other)
    await expect(windowStack(page, moved)).toHaveAttribute('data-dock-stack-id', (await stack.getAttribute('data-dock-stack-id'))!)
    await windowTab(page, moved).click()
    const composer = page.locator(`[data-panel-host="${moved}"]`).locator('textarea').first()
    await composer.fill('ASK_NOW please')
    await composer.press('Enter')
    await expect.poll(async () => (await page.evaluate(() => window.electronAPI.interruptState())).pending.map(item => item.askerPanelId), { timeout: 45_000 })
      .toEqual([moved])
    // The person sees the question on the new window.
    await expect(page.locator('[data-question-slideout]').filter({ hasText: 'Which window am I in?' }))
      .toHaveAttribute('data-question-slideout', new RegExp(moved))
  })

  test('T-E-027 the workspace header\'s actions rename, recolor, copy and close its workspace', {
    annotation: [
      { type: 'requirement', description: 'REQ-013: When the user chooses a workspace context action, the sidebar shall apply it to the named workspace.' },
      { type: 'requirement', description: 'REQ-006: When the user closes the window\'s only workspace, the app shall show the picker.' }
    ],
  }, async () => {
    const launched = await launchApp({ userDataDir: userData, env })
    const electron = launched.electronApp
    app = electron
    const page = launched.mainWindow
    await openWorkspace(page, workspace)
    await answerNativeMenus(electron)
    const first = await page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
    const header = page.getByTestId('workspace-header-toggle')
    const actions = page.getByTestId('workspace-actions')
    const action = (id: string) => page.getByTestId(`workspace-action-${id}`)

    await test.step('Rename and Change color act on the workspace', async () => {
      await header.click({ button: 'right' })
      await action('rename').click()
      const field = page.getByTestId('workspace-rename')
      await field.fill('Alpha')
      await field.press('Enter')
      await expect(header).toContainText('Alpha')
      const color = '#3b82f6'
      await pickNextMenuItem(electron, `color:${color}`)
      await header.click({ button: 'right' })
      await action('color').click()
      await expect.poll(() => page.evaluate(id => window.__cateE2E!.workspaceList().find(w => w.id === id)?.color, first)).toBe(color)
    })

    await test.step('Copy working directory puts the current folder on the clipboard', async () => {
      await header.click({ button: 'right' })
      await action('copy-cwd').click()
      await expect.poll(() => electron.evaluate(({ clipboard }) => clipboard.readText())).toBe(workspace)
    })

    await test.step('Escape closes the menu and returns focus to the header', async () => {
      await header.click({ button: 'right' })
      await expect(actions).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(actions).toHaveCount(0)
      await expect(header).toBeFocused()
    })

    await test.step('Close all windows closes the workspace’s terminal', async () => {
      await page.evaluate(() => window.__cateE2E!.createTerminal({ x: 300, y: 200 }))
      await expect.poll(() => page.evaluate(() => window.__cateE2E!.panelTypes().filter(type => type === 'terminal').length)).toBe(1)
      await currentWorkspaceButton(page).click({ button: 'right' })
      await action('close-windows').click()
      await expect.poll(() => page.evaluate(() => window.__cateE2E!.panelTypes().filter(type => type === 'terminal').length)).toBe(0)
    })

    await test.step('Close workspace leaves the picker', async () => {
      await header.click({ button: 'right' })
      await action('close').click()
      await expect(chooser(page).card).toBeVisible()
      await expect.poll(() => page.evaluate(() => window.__cateE2E!.workspaceList().map(w => w.id))).toEqual([])
    })
  })

  test('T-E-021 Saved layouts in the sidebar\'s Settings menu opens the saved-layouts dialog', async () => {
    const launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    const page = launched.mainWindow
    await openWorkspace(page, workspace)
    await page.locator('[data-nav-settings-menu]').click()
    await page.getByRole('menuitem', { name: 'Saved layouts' }).click()
    await expect(page.getByText('No saved layouts yet', { exact: false })).toBeVisible()
  })

  test('T-E-003 a worker row pauses and resumes its worker, the "needs you" × dismisses the chip, and Rename sets the chat\'s goal while the agent keeps its name', async () => {
    test.setTimeout(150_000)
    const launched = await launchApp({ userDataDir: userData, env })
    const electron = launched.electronApp
    app = electron
    const page = launched.mainWindow
    await openWorkspace(page, workspace)
    await answerNativeMenus(electron)
    const f = { app: electron, page, workspace, userData }
    await writeRole(f, 'parity-worker', 'report_outcome')
    await installFauxResponder(f, `(context) => {
      const user = JSON.stringify(context.messages.find(message => message.role === 'user') ?? '')
      if (user.includes('PARITY_CHILD')) return fauxAssistantMessage([fauxToolCall('report_outcome', { outcome: 'done', summary: 'Checked.' }, { id: 'done' })])
      if (!context.messages.some(message => message.role === 'toolResult')) return fauxAssistantMessage([fauxToolCall('spawn_agent', { workers: [
        { name: 'Parity worker', role: 'parity-worker', goal: 'Check the source', task: 'PARITY_CHILD' }
      ] }, { id: 'spawn' })])
      return fauxAssistantMessage('The check is complete. Would you like another check?')
    }`)

    const lead = await test.step('the lead spawns a worker, then asks: its row says "needs you"', async () => {
      const started = await startPiPanel(f, { x: 500, y: 80 }, 'Run the parity check', async id => {
        await page.evaluate(id => window.__cateE2E!.actorCapabilityGrant(id, 'spawn'), id)
      })
      await expect.poll(async () => (await overviewOf(f, started.actorId))?.status, { timeout: 60_000 }).toBe('needs-input')
      await expect(row(page, started.chatId).locator('[data-needs-you]')).toBeVisible()
      return started
    })

    const parent = row(page, lead.chatId)
    // A worker's row shows its goal.
    const workerRow = page.locator('[data-chat-row]').filter({ hasText: 'Check the source' })

    await test.step('the worker\'s window is open, so its group is open under the lead and lists it by its goal', async () => {
      // A spawned worker gets its own window (agent-reopen.spec.ts T-E-015 relies on it too).
      await expect.poll(async () => (await overviewOf(f, lead.actorId))?.subAgents[0]?.windowOpen).toBe(true)
      await expect(parent).toHaveAttribute('aria-expanded', 'true')
      await expect(workerRow).toHaveCount(1)
    })

    await test.step('Pause worker on its row shows Paused; Resume worker clears it', async () => {
      await rightClickPick(electron, workerRow, 'pause-worker')
      await expect(workerRow.locator('[data-chat-paused]')).toHaveText('Paused')
      expect(menuIds((await menusShown(electron)).at(-1)!)).toContain('pause-worker')
      await rightClickPick(electron, workerRow, 'resume-worker')
      await expect(workerRow.locator('[data-chat-paused]')).toHaveCount(0)
    })

    await test.step('the × on "needs you" dismisses it: the chip goes, the agent is idle, the chat stays listed', async () => {
      await parent.hover()
      await parent.locator('[data-needs-you-dismiss]').click()
      await expect(parent.locator('[data-needs-you]')).toHaveCount(0)
      await expect.poll(async () => (await overviewOf(f, lead.actorId))?.status).toBe('idle')
      await expect(parent).toBeVisible()
    })

    await test.step('Rename sets the goal on the row and the window\'s tab; the agent keeps its name', async () => {
      const nameBefore = (await overviewOf(f, lead.actorId))?.actor.name
      await rightClickPick(electron, parent, 'rename')
      const field = page.locator('[data-chat-rename]')
      await field.fill('Parity lead')
      await field.press('Enter')
      await expect(parent).toContainText('Parity lead')
      await expect.poll(async () => (await overviewOf(f, lead.actorId))?.goal).toBe('Parity lead')
      expect((await overviewOf(f, lead.actorId))?.actor.name).toBe(nameBefore)
      await expect(windowTab(page, lead.panelId)).toContainText('Parity lead')
    })
  })

  test('T-E-028 Files: a click opens a file or brings it forward, and ⌥-click opens a tab', async () => {
    await fs.writeFile(path.join(workspace, 'one.md'), '# One\n')
    await fs.writeFile(path.join(workspace, 'two.md'), '# Two\n')
    await fs.writeFile(path.join(workspace, 'three.md'), '# Three\n')
    const launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    const page = launched.mainWindow
    await openWorkspace(page, workspace)
    await page.evaluate(() => window.__cateE2E!.showNavSection('files'))
    const file = (name: string) => page.locator(`[data-nav-section-body="files"] [data-filepath="${path.join(workspace, name)}"]`)
    const editors = (name: string) => page.evaluate(p => window.__cateE2E!.editorPaths().filter(e => e === p).length, path.join(workspace, name))

    // With the canvas in view: a single click opens on it (spot 1).
    await file('one.md').click()
    await page.keyboard.press('Enter')
    await expect.poll(() => editors('one.md')).toBe(1)
    // Clicking it again brings it forward; no second editor.
    const one = await page.evaluate(p => window.__cateE2E!.panelForFile(p), path.join(workspace, 'one.md'))
    await page.evaluate(() => window.__cateE2E!.clearPanelFocus())
    await file('one.md').click()
    await expect.poll(() => page.evaluate(() => window.__cateE2E!.activePanelId())).toBe(one)
    expect(await editors('one.md')).toBe(1)
    // ⌥-click opens a tab.
    await file('two.md').click({ modifiers: ['Alt'] })
    await expect.poll(() => editors('two.md')).toBe(1)
    const two = await page.evaluate(p => window.__cateE2E!.panelForFile(p), path.join(workspace, 'two.md'))
    expect((await page.evaluate(id => window.__cateE2E!.panelLocation(id!), two))?.kind).toBe('dock')

    // With no canvas at all, a click opens a tab: covered in no-canvas.spec.ts.
  })

  test('T-E-033 Windows: grouped by kind with Canvases first, or one list sorted by displayed name; a window on a canvas shows its canvas name, and Show brings a window forward', async () => {
    const launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    const page = launched.mainWindow
    await openWorkspace(page, workspace)
    await answerNativeMenus(app)
    await page.evaluate(() => window.__cateE2E!.showNavSection('windows'))
    const windows = page.locator('[data-nav-section-body="windows"]')
    const order = () => windows.locator('[data-window-row]').evaluateAll(rows => rows.map(r => r.getAttribute('data-window-row')))
    const canvasNameOf = (id: string) => windows.locator(`[data-window-row="${id}"] [data-window-canvas]`)

    // Arrange: a terminal on the canvas and a tab beside it, named so that the
    // order they were made in (canvas, terminal, tab) is not the name order.
    await page.evaluate(() => window.__cateE2E!.createTerminal({ x: 300, y: 200 }))
    const [term] = await page.evaluate(() => window.__cateE2E!.panelIdsOfType('terminal'))
    const tab = await page.evaluate(() => window.__cateE2E!.createDockEditor())
    const [canvasId] = await page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))
    for (const [id, title] of [[canvasId, 'Bravo canvas'], [term, 'Alpha shell'], [tab, 'Zulu notes']]) {
      await page.evaluate(({ id, title }) => window.__cateE2E!.renamePanel(id, title), { id, title })
    }

    await test.step('by default the rows are grouped by kind, Canvases first', async () => {
      const kinds = windows.locator('[data-workspace-kind]')
      await expect.poll(() => kinds.evaluateAll(groups => groups.map(g => g.getAttribute('data-workspace-kind')))).toEqual(['canvas', 'documents', 'terminal'])
      await expect(kinds.first().locator('[data-window-row]')).toHaveCount(1)
      await expect(kinds.first().locator(`[data-window-row="${canvasId}"]`)).toHaveCount(1)
    })

    await test.step('Show all together gives one list, sorted by displayed name, with no groups', async () => {
      const grouping = page.locator('[data-nav-window-grouping]')
      await expect(grouping).toHaveAttribute('aria-pressed', 'true')
      // The section's header buttons show on hover (NavSectionFrame).
      await page.locator('[data-nav-section-toggle="windows"]').hover()
      await expect(grouping).toHaveAccessibleName('Show all together')
      await grouping.click()
      await expect(grouping).toHaveAttribute('aria-pressed', 'false')
      await expect.poll(order).toEqual([term, canvasId, tab])
      await expect(windows.locator('[data-workspace-kind]')).toHaveCount(0)
    })

    await test.step('with one canvas open, no row names a canvas', async () => {
      await expect(windows.locator('[data-window-canvas]')).toHaveCount(0)
    })

    await test.step('with a second canvas, the window on a canvas shows its canvas name; canvases and the tab show none', async () => {
      await page.evaluate(() => void window.__cateE2E!.createCanvasPanel({ x: 900, y: 600 }))
      await expect.poll(() => page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas').length)).toBe(2)
      const second = (await page.evaluate(() => window.__cateE2E!.panelIdsOfType('canvas'))).find(id => id !== canvasId)!
      await page.evaluate(id => window.__cateE2E!.renamePanel(id, 'Charlie canvas'), second)
      await expect(canvasNameOf(term)).toHaveText('Bravo canvas')
      await expect(canvasNameOf(canvasId)).toHaveCount(0)
      await expect(canvasNameOf(tab)).toHaveCount(0)
      await expect.poll(order).toEqual([term, canvasId, second, tab])
    })

    await test.step('a new name moves the row to its place', async () => {
      await page.evaluate(id => window.__cateE2E!.renamePanel(id, 'Aardvark notes'), tab)
      await expect.poll(order).toEqual([tab, term, canvasId, expect.any(String)])
    })

    await test.step('Show on the row menu brings the window forward with its canvas', async () => {
      await page.evaluate(() => window.__cateE2E!.clearPanelFocus())
      await rightClickPick(app!, windows.locator(`[data-window-row="${term}"]`), 'show')
      // A window on a canvas comes forward with its canvas: the canvas tab is in front again.
      await expect.poll(() => page.evaluate(() => window.__cateE2E!.activePanelId())).toBe(canvasId)
      expect((await page.evaluate(t => window.__cateE2E!.panelLocation(t), term))?.kind).toBe('canvas')
      expect(menuIds((await menusShown(app!)).at(-1)!)).toEqual(['show', 'rename', 'move-window', 'close'])
    })
  })

  test('T-E-035 Search: chats and files together, ↓ and ⌥Return open a result, Search workspace hands off, the palette searches the workspace, Escape clears', { annotation: { type: 'requirement', description: 'REQ-020: When a workspace is open, the palette shall hand the query to file content search.' } }, async () => {
    await seedChats(workspace, [{ id: 'n', title: 'Release notes plan', lastMessageAt: 10 }])
    await fs.mkdir(path.join(workspace, 'docs'))
    await fs.writeFile(path.join(workspace, 'docs', 'notes.md'), '# Notes\n')
    const launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    const page = launched.mainWindow
    await openWorkspace(page, workspace)
    const search = page.locator('[data-nav-search]')
    const fileRow = page.locator(`[data-search-file="${path.join(workspace, 'docs', 'notes.md')}"]`)
    const query = page.getByRole('textbox', { name: 'Search query' })
    const overlay = page.locator('[data-testid="workspace-search-overlay"]')

    await test.step('typing shows matching chats and files together, in place of the sections', async () => {
      await search.fill('notes')
      await expect(page.locator('[data-nav-search-group="chats"] [data-chat-row="n"]')).toBeVisible()
      await expect(fileRow).toBeVisible()
      await expect(page.locator('[data-nav-section]')).toHaveCount(0)
    })

    await test.step('↓ moves into the results and on to the file; ⌥Return opens it', async () => {
      // ⌥Return opens it as a tab (plain Return would ask for a canvas spot).
      await search.press('ArrowDown')
      await expect(page.locator('[data-nav-search-results] [data-chat-row="n"]')).toBeFocused()
      await page.keyboard.press('ArrowDown')
      await expect(fileRow).toBeFocused()
      await page.keyboard.press('Alt+Enter')
      await expect.poll(() => page.evaluate(p => window.__cateE2E!.editorPaths().includes(p), path.join(workspace, 'docs', 'notes.md'))).toBe(true)
    })

    await test.step('Search workspace opens workspace search with the same text and runs it', async () => {
      await search.fill('notes')
      await expect(page.locator('[data-search-contents]')).toContainText('Search workspace')
      await page.locator('[data-search-contents]').click()
      await expect(query).toHaveValue('notes')
      await expect(overlay.locator('[data-search-path], .ws-results-list').filter({ hasText: 'notes.md' }).first()).toBeVisible()
      await page.keyboard.press('Escape')
    })

    await test.step('in the command palette, Search Inside Files shows its keys and the last row searches the workspace for any text', async () => {
      // A click in the main window's content area (.main-window-shell-root, no role or
      // test id) takes focus out of the sidebar first.
      await page.locator('.main-window-shell-root').click({ position: { x: 600, y: 400 } })
      await page.keyboard.press(`${mod}+k`)
      await page.keyboard.type('grep')
      await expect(page.getByTestId('palette-command').filter({ hasText: /^Search Inside Files/ })).toContainText('Search Inside Files')
      await expect(page.getByTestId('palette-command').filter({ hasText: /^Search Inside Files/ })).toHaveText(/Search Inside Files.+F$/)
      await page.keyboard.press(`${mod}+a`)
      await page.keyboard.type('Release notes')
      await expect(page.getByTestId('palette-search')).toContainText('Search inside files for “Release notes”')
      // ↑ wraps to the pinned last row.
      await page.keyboard.press('ArrowUp')
      await page.keyboard.press('Enter')
      await expect(query).toHaveValue('Release notes')
      await expect(overlay.locator('.ws-results-list').filter({ hasText: 'notes.md' }).first()).toBeVisible()
      await page.keyboard.press('Escape')
    })

    await test.step('a query with no match says "No matches"; Escape clears it and the sections come back', async () => {
      await search.fill('zzz-nothing')
      await expect(page.locator('[data-nav-chats-empty]')).toHaveText('No matches')
      await search.press('Escape')
      await expect(search).toHaveValue('')
      await expect(page.locator('[data-nav-section="files"]')).toBeVisible()
    })
  })

  test('T-E-037 the command palette hides and shows Windows, and ⇧⌘A starts a new chat', {
    annotation: [
      { type: 'requirement', description: 'REQ-018: When the user runs Hide Windows in Sidebar from the command palette, the sidebar shall hide Windows.' },
      { type: 'requirement', description: 'REQ-018: When the user runs Show Windows in Sidebar from the command palette, the sidebar shall show Windows.' },
      { type: 'requirement', description: 'REQ-018: When the user invokes the new agent shortcut and chooses a canvas spot, the app shall start a new chat in an agent window.' },
    ],
  }, async () => {
    const launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    const page = launched.mainWindow
    await openWorkspace(page, workspace)
    await openFauxGate({ app, page, workspace, userData })
    // A click in the main window's content area (.main-window-shell-root, no role or
    // test id) puts focus where the shortcuts act.
    const content = page.locator('.main-window-shell-root')

    await test.step('Hide Windows in the palette hides the section; Show Windows brings it back', async () => {
      await expect(page.locator('[data-nav-section="windows"]')).toHaveCount(1)
      await content.click({ position: { x: 600, y: 400 } })
      const palette = page.getByTestId('palette-input')
      const commands = page.getByTestId('palette-command')
      await page.keyboard.press(`${mod}+k`)
      await palette.fill('Hide Windows in Sidebar')
      await commands.filter({ hasText: 'Hide Windows in Sidebar' }).click()
      await expect(page.locator('[data-nav-section="windows"]')).toHaveCount(0)
      await page.keyboard.press(`${mod}+k`)
      await palette.fill('Show Windows in Sidebar')
      await commands.filter({ hasText: 'Show Windows in Sidebar' }).click()
      await expect(page.locator('[data-nav-section="windows"]')).toHaveCount(1)
    })

    await test.step('⇧⌘A, then Return for spot 1, starts a new chat in an agent window', async () => {
      const agentWindows = () => page.evaluate(() => window.__cateE2E!.panelTypes().filter(type => type === 'cateAgent').length)
      const before = await agentWindows()
      await content.click({ position: { x: 600, y: 400 } })
      await page.keyboard.press(`${mod}+Shift+a`)
      await expect(page.getByTestId('canvas-placement-instructions')).toBeVisible()
      await page.keyboard.press('Enter') // the canvas's numbered spots: take spot 1
      await expect.poll(agentWindows).toBe(before + 1)
    })
  })

  test('T-E-031 Changes: switch branch from the branch button, stash and pop from ⋯, and discard from a row menu', async () => {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: workspace }).toString().trim()
    await fs.writeFile(path.join(workspace, 'notes.md'), 'one\n')
    git('add', 'notes.md'); git('-c', 'user.email=e2e@test', '-c', 'user.name=e2e', 'commit', '-q', '-m', 'notes')
    git('branch', 'feature')
    await fs.writeFile(path.join(workspace, 'notes.md'), 'two\n')
    const launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    const page = launched.mainWindow
    await openWorkspace(page, workspace)
    await answerNativeMenus(app)
    await page.evaluate(() => window.__cateE2E!.showNavSection('changes'))
    const changes = page.locator('[data-nav-section-body="changes"]')
    const branch = changes.locator('[data-changes-branch]')
    const row = changes.locator('[data-change-row="notes.md"]')
    const menu = page.locator('[data-nav-section="changes"] [data-changes-menu]')
    await expect(row).toBeVisible({ timeout: 15_000 })

    // ⋯ → Stash changes, then Pop latest stash.
    await page.locator('[data-nav-section="changes"]').hover()
    await pickNextMenuItem(app, 'stash')
    await menu.click()
    await expect(row).toHaveCount(0, { timeout: 15_000 })
    await pickNextMenuItem(app, 'stash-pop')
    await menu.click()
    await expect(row).toBeVisible({ timeout: 15_000 })

    // Right-click → Discard changes…, confirmed.
    page.once('dialog', dialog => void dialog.accept())
    await rightClickPick(app, row, 'discard')
    await expect(row).toHaveCount(0, { timeout: 15_000 })
    expect(await fs.readFile(path.join(workspace, 'notes.md'), 'utf8')).toBe('one\n')

    // The branch button lists branches; picking one switches.
    await expect(branch).toContainText(git('branch', '--show-current'))
    await branch.click()
    await changes.locator('[data-branch-picker]').getByText('feature', { exact: true }).click()
    await expect.poll(() => git('branch', '--show-current'), { timeout: 15_000 }).toBe('feature')
    await expect(branch).toContainText('feature')
  })

  test('T-E-032 Changes with several repos in a plain folder: one group per repo, each with its own branch button', async () => {
    const plain = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cate-parity-multi-')))
    extra.push(plain)
    for (const name of ['alpha', 'beta']) {
      const dir = path.join(plain, name)
      await fs.mkdir(dir)
      execFileSync('git', ['init', '-q', '-b', `${name}-main`], { cwd: dir })
      await fs.writeFile(path.join(dir, 'x.md'), 'x\n')
      execFileSync('git', ['add', '.'], { cwd: dir })
      execFileSync('git', ['-c', 'user.email=e2e@test', '-c', 'user.name=e2e', 'commit', '-q', '-m', 'x'], { cwd: dir })
    }
    const launched = await launchApp({ userDataDir: userData, env })
    app = launched.electronApp
    const page = launched.mainWindow
    await openWorkspace(page, plain)
    await page.evaluate(() => window.__cateE2E!.showNavSection('changes'))
    const branches = page.locator('[data-nav-section-body="changes"] [data-changes-branch]')
    await expect(branches).toHaveCount(2, { timeout: 15_000 })
    await expect(branches.nth(0)).toContainText('alpha-main')
    await expect(branches.nth(1)).toContainText('beta-main')
  })

  test('T-E-038 keyboard only: from ⌘B reach a chat and open it, pin it with ⇧F10, open a file, stage it, and open another workspace', {
    annotation: { type: 'requirement', description: 'REQ-019: When the user navigates by keyboard, the sidebar shall make chat, file, change and workspace actions available.' },
  }, async () => {
    await seedChats(workspace, [{ id: 'k', title: 'Keyboard chat', lastMessageAt: 10 }])
    await fs.writeFile(path.join(workspace, 'keys.md'), '# Keys\n')
    const launched = await launchApp({ userDataDir: userData, env })
    const electron = launched.electronApp
    app = electron
    const page = launched.mainWindow
    await openWorkspace(page, workspace)
    await answerNativeMenus(electron)
    await openFauxGate({ app: electron, page, workspace, userData })
    const search = page.locator('[data-nav-search]')
    const filesToggle = page.locator('[data-nav-section-toggle="files"]')
    const changesToggle = page.locator('[data-nav-section-toggle="changes"]')
    const keysFile = path.join(workspace, 'keys.md')

    await test.step('⌘B twice hides the sidebar, then shows it with Search focused', async () => {
      // A click in the main window's content area (.main-window-shell-root, no role or
      // test id) takes focus out of the sidebar first.
      await page.locator('.main-window-shell-root').click({ position: { x: 600, y: 400 } })
      await page.keyboard.press(`${mod}+b`)
      await page.keyboard.press(`${mod}+b`)
      await expect(search).toBeFocused()
    })

    await test.step('Tab reaches the chat row; Return, and Return for spot 1, opens the chat', async () => {
      await tabTo(page, '[data-chat-row="k"]')
      await page.keyboard.press('Enter')
      await page.keyboard.press('Enter')
      let host = ''
      await expect.poll(async () => (host = await page.evaluate(() => window.__cateE2E!.chatList().find(c => c.id === 'k')?.hostPanelId ?? ''))).not.toBe('')
      // The opened chat is the active panel before the next ⌘B. Its session is still starting, so its
      // name field may mount while Search is focused; it must leave Search alone (REQ-019, E2E-158).
      await expect.poll(() => page.evaluate(() => window.__cateE2E!.activePanelId())).toBe(host)
    })

    await test.step('back in the list, ⇧F10 on the row opens its menu, and Pin puts the chat in Pinned', async () => {
      await backToSearch(page)
      await tabTo(page, '[data-chat-row="k"]')
      await pickNextMenuItem(electron, 'pin')
      await page.keyboard.press('Shift+F10')
      await expect(page.locator('[data-nav-chat-group="pinned"] [data-chat-row="k"]')).toBeVisible()
    })

    await test.step('Tab to Files, Return opens it, into the tree, and Return on keys.md (and for spot 1) opens it', async () => {
      await tabTo(page, '[data-nav-section-toggle="files"]')
      // Files starts collapsed (a fresh profile; DEFAULT_NAV_SECTIONS).
      await expect(filesToggle).toHaveAttribute('aria-expanded', 'false')
      await page.keyboard.press('Enter')
      await expect(filesToggle).toHaveAttribute('aria-expanded', 'true')
      await tabTo(page, '[data-nav-section-body="files"] [data-sidebar-keynav]')
      await arrowDownTo(page, page.locator(`[data-nav-section-body="files"] [data-filepath="${keysFile}"]`))
      await page.keyboard.press('Enter')
      await page.keyboard.press('Enter')
      await expect.poll(() => page.evaluate(p => window.__cateE2E!.editorPaths().includes(p), keysFile), { timeout: 15_000 }).toBe(true)
      // The opened editor has taken focus before the next ⌘B.
      const editor = await page.evaluate(p => window.__cateE2E!.panelForFile(p), keysFile)
      await expect.poll(() => page.evaluate(() => window.__cateE2E!.activePanelId())).toBe(editor)
    })

    await test.step('Tab to Changes, Return opens it, and Stage all on its ⋯ menu stages keys.md', async () => {
      await backToSearch(page)
      await tabTo(page, '[data-nav-section-toggle="changes"]')
      // Changes starts collapsed too.
      await expect(changesToggle).toHaveAttribute('aria-expanded', 'false')
      await page.keyboard.press('Enter')
      await expect(changesToggle).toHaveAttribute('aria-expanded', 'true')
      // An untracked file's group starts collapsed; ⋯ → Stage all stages it by keyboard.
      await tabTo(page, '[data-nav-section="changes"] [data-changes-menu]')
      await pickNextMenuItem(electron, 'stage-all')
      await page.keyboard.press('Enter')
      await expect.poll(() => execFileSync('git', ['diff', '--cached', '--name-only'], { cwd: workspace }).toString().trim(), { timeout: 15_000 }).toContain('keys.md')
    })

    await test.step('Shift-Tab to the workspace header: Return opens its actions, and Escape returns to it', async () => {
      await tabTo(page, '[data-nav-workspaces-toggle]', { back: true })
      const toggle = page.getByTestId('workspace-header-toggle')
      await page.keyboard.press('Enter')
      await expect(toggle).toHaveAttribute('aria-expanded', 'true')
      await expect(page.getByTestId('workspace-action-configuration')).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(toggle).toBeFocused()
    })

    await test.step('Tab to Open and Return shows the picker; a workspace ticked and opened there gets a window of its own', async () => {
      await tabTo(page, '[data-nav-open-workspace]')
      await page.keyboard.press('Enter')
      await expect(chooser(page).card).toBeVisible()
      // The copy's start folder, `Workspace`, is in the history and open in no window.
      const opened = electron.waitForEvent('window', window => window.url().includes('type=main'))
      await chooser(page).row('Workspace').focus()
      await page.keyboard.press('Space')
      await chooser(page).openButton.focus()
      await page.keyboard.press('Enter')
      await expect((await opened).getByTestId('workspace-header-toggle')).toContainText('Workspace')
      await expect(page.getByTestId('workspace-header-toggle')).toContainText(path.basename(workspace))
    })
  })
})
