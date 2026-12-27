// Always-on server — work with nobody at the window — Phase: 23, sub-phase 2 (REQ-006, REQ-007, REQ-008, REQ-009, REQ-012, REQ-015, REQ-017, REQ-018, REQ-026, REQ-030); sub-phase 3 Phase A (REQ-001, REQ-002, REQ-005, REQ-006; terminals after a server restart, S2 REQ-006 AC2, REQ-008 AC2 with INV-02; looking again after a quit there, REQ-022) and Phase B (REQ-017)
// Test Plans: always-on-server §4.2.1, §4.2.2, §4.2.3, §4.2.4, §4.3.1, §4.4.1, §4.4.3, §4.4.4, §4.7.1, always-on-server-fixes §4.1.1, §4.1.2, §4.2.1, §4.2.2, §4.5.2, §4.5.3, §4.6.7
// A workspace with no folder (REQ-009 AC7) is one added by the e2e hook with no root.
// The server copy, alone or with a joining copy (fixtures/server-pair.ts `serverCopy`,
// `serverPair`: each copy its own profile, home, serve folder and runtime install under
// one temporary root). The joining copy joins the server copy's workspace folder as a
// server named `e2e@cate-e2e-loopback` (the join channel over local `sh`,
// fixtures/remote-connection.ts `connectLoopback`). The second quit is chosen
// from the app menu (the item's own handler); the windowless menu-bar item is driven
// through its e2e hook (`globalThis.__cateE2E.serverTray`), since no real item is put in
// the menu bar. The sleep offer (REQ-011) shows first on a fresh profile, at the
// second quit or, with the server window open, when a screen joins; it is answered
// "Leave it as it is", and its system change is a stub in e2e.
// The default quit is the app menu's Quit (Electron's quit role: `app.quit()`), with a
// running command's confirm answered Quit. Windows stay hidden (launchApp keeps them
// off screen).
// The agent with nobody there (REQ-007) is a script in a terminal of the server copy,
// started before the windows close: it waits for a file the test writes, then runs the
// real `cooperate` CLI (no model). A coding agent it starts is a plain shell in place of the
// agent CLI (the copies' `CATE_E2E_AGENT_SHELL`); Claude Code's folder in the workspace makes
// that CLI the one chosen. The run cards on a joined screen: the folder is a git
// repository made for the test (its identity in the repository's own config), each coding
// agent gets a new worktree, and its shell commits a file and exits (its run is ready);
// the agent's chat that shows the cards is seeded on the joining copy with the two
// create_coding_agent calls (`seedCateAgentChat`), and the cards' confirms are answered yes.
// In the windowless T-E-23.2.08 the folder is such a repository too: the scripted agent's
// coding agent gets its worktree, its shell is ended from the joining copy (its run is
// ready), and Keep is clicked on its seeded card there.
// Spawn workers from a joined screen (REQ-026 AC5, GAP-047) is the real dialog, opened from the
// joining copy's chat row (its native menu's item chosen in main); its worker is an agent chat that
// asks the server copy's fake model server, the one model either copy has.
// A joined terminal's `cooperate` (REQ-026 AC5) is the real CLI in a shell the joining copy
// starts on the server copy's back end; the server copy's terminal agents are turned off
// through its own settings call (the joining copy's stay on, the default).
// An extension with a server in the joined workspace (REQ-026 AC5, GAP-046; REQ-030 AC4, AC7,
// AC10) is the server fixture (fixtures/server-extensions.ts), installed on the joining copy
// only, from a terminal in a folder of its own with the real `cooperate extension add`. Its
// server copy offers extension mirroring, as a shipped server does;
// the panel is made through the renderer harness, since no menu offers an extension the server
// lacks. Whether anything of it reached the server copy is a `find` for its id under the server
// copy's root (an older-server copy lands in its home's `.cooperate/extensions`), and whether
// its program runs there is read from the node processes' working folders (`lsof`).
// A layout made in another app (REQ-008, BUG-10) is a
// workspace.json written into the folder before the join, with a terminal panel whose
// creator is a `human:` id no copy here has.
// A chat (REQ-006) runs the real agent with the scripted faux model (fixtures/faux-pi.ts
// `installFauxResponder`, its provider dropped into the workspace folder's agent folder,
// which the server copy's agent reads): no real model or sign-in. It is started from the
// joining copy, so it runs in the server copy; "quit the joining copy" quits that app as a
// person does, with a clean exit (fixtures/server-pair.ts `quitCopy`), and starts it again on
// the same profile (`relaunchJoining`).
// The server's sign-ins (REQ-012) as a joining copy with no sign-ins of its own and no
// faux gate sees them: a model server saved on the server copy only (a fake OpenAI
// server on 127.0.0.1, src/test/piHarness/fakeOpenAi.ts), or no sign-in on either copy.
// Browser pages (REQ-015) are counted in the app's main process (its live web contents
// for the test's pages). For AC4 the renderer's own request to close a page is
// replaced in the main process by one that does nothing, so only main's own cleanup acts. The slowed link (REQ-017) is the loopback's `link` fault: the
// joining copy's server-to-screen data at 1 MB/s; the editor is sampled every 20 ms in
// the page. A failed chat (REQ-018) fails at a 127.0.0.1 port nothing listens on; "the
// app restarts" quits the copy cleanly (`quitCopy`) and starts it again on the same profile
// (fixtures/server-pair.ts `relaunchCopy`, `relaunchJoining`). The server copy restarted with its
// session restored is quit the same way and started again on its profile by the test
// (`relaunchServer`); the joining copy rejoins by itself, with no click (its look every 10 s).
// For a server copy left down, the joining copy is given a start command (its
// CATE_E2E_SERVE_START_CMD) that only records that it ran, in the joining copy's own home.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import path from 'node:path'
import type { Page } from 'playwright'
import { focusHiddenWindow, roomForChat, seedTerminal, waitForFirstPaint } from './fixtures/electron-app'
import { cate, readyActorTerminal, readyTerminal, runInCateTerminal } from './fixtures/workspace-cli-terminal'
import { frame } from './fixtures/extensions'
import { installServerFixture, nodeFoldersUnder, SERVER_FIXTURE_ID } from './fixtures/server-extensions'
import { focusPanel, installFauxResponder, openFauxGate, setChatDetails, startPiPanel } from './fixtures/faux-pi'
import { card, connectLoopback, fill, SERVER_LABEL, text } from './fixtures/remote-connection'
import { startFakeOpenAi } from '../src/test/piHarness/fakeOpenAi'
import agent from '../src/shared/i18n/locales/en/agent.json'
import chat from '../src/shared/i18n/locales/en/chat.json'
import dialogs from '../src/shared/i18n/locales/en/dialogs.json'
import settings from '../src/shared/i18n/locales/en/settings.json'
import { placePanel } from '../src/main/workspaceModel/layout'
import { BRAND } from '../src/shared/brand'
import { AGENT_DIR, PROJECT_AGENT_DIR } from '../src/shared/brandFolders'
import { englishT } from '../src/shared/i18n'
import {
  test, expect, chooseQuitAndKeepRunning, clickServerTray, COMPUTER_NAMES, openWorkspaceFolder, processAlive, processesNaming, quitCopy, relaunchCopy, serverTrayState, windowCount,
} from './fixtures/server-pair'

const linesIn = (file: string) => {
  try { return readFileSync(file, 'utf8').split('\n').filter(Boolean).length } catch { return 0 }
}

const phaseOf = (page: Page, workspaceId: string) => page.evaluate(id => window.__cateE2E!.runtimePhase(id), workspaceId)

test('T-E-23.2.10 Quit and Keep Server Running closes the windows while the app, its back end and a running command carry on, and the joining copy works on; Open brings the workspace back', {
  annotation: [
    { type: 'requirement', description: 'REQ-009: The app menu shall end with Quit and Keep Server Running followed by Quit when sharing is on.' },
    { type: 'requirement', description: 'REQ-009: The keep-running option shall close the windows while work continues for connected computers and remains available on reopen.' },
  ],
}, async ({ serverPair }) => {
  test.setTimeout(180_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const ticks = path.join(server.root, 'ticks.txt')
  let panelId = ''
  let joined = { workspaceId: '', root: '' }

  await test.step('a terminal in a workspace folder runs a command that writes a line every 300 ms', async () => {
    await openWorkspaceFolder(server, workspace)
    const nodeId = await readyTerminal(server.page, seedTerminal, { x: 220, y: 220 })
    panelId = await server.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)!.panelId, nodeId)
    await server.page.evaluate(([id, file]) => window.__cateE2E!.writeTerminal(id, `while :; do date +%s >> '${file}'; sleep 0.3; done\r`), [nodeId, ticks] as const)
    await expect.poll(() => linesIn(ticks), { message: 'the command is writing' }).toBeGreaterThan(0)
  })

  await test.step('the joining copy joins the folder; the offer to change the sleep setting shows at the server copy\'s window only, answered Leave it as it is', async () => {
    const { workspaceId } = await connectLoopback(joining.page, workspace)
    joined = { workspaceId, root: await joining.page.evaluate(id => window.__cateE2E!.workspaceList().find(item => item.id === id)!.rootPath, workspaceId) }
    // A screen joining while the server window is open brings the offer there (REQ-011 AC5).
    await expect(server.page.getByRole('heading', { name: "Keep this computer awake when it's plugged in?" })).toBeVisible()
    // Never on the joining copy (REQ-011 AC1): it has no offer of its own.
    await expect(joining.page.locator('[data-sleep-offer]')).toHaveCount(0)
    expect(await joining.app.evaluate(() => (globalThis as { __cateE2E?: { sleepOffer?: { showing(): number } } }).__cateE2E?.sleepOffer?.showing() ?? 0)).toBe(0)
    await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
    await expect(server.page.getByRole('heading', { name: "Keep this computer awake when it's plugged in?" })).toHaveCount(0)
  })

  await test.step('Quit and Keep Server Running closes the windows at once: the offer, answered, isn\'t shown again', async () => {
    expect(await windowCount(server)).toBe(1)
    const lastItems = await server.app.evaluate(({ Menu }) => {
      const items = Menu.getApplicationMenu()?.getMenuItemById('app')?.submenu?.items
      return items?.filter(item => item.visible).slice(-2).map(item => item.id || item.role)
    })
    expect(lastItems).toStrictEqual(['quit-keep-running', 'quit'])
    await chooseQuitAndKeepRunning(server)
    expect(await server.app.evaluate(() => (globalThis as { __cateE2E?: { sleepOffer?: { showing(): number; changes(): number } } }).__cateE2E!.sleepOffer!.showing())).toBe(0)
    // Nothing changed the computer's sleep setting (the stub counts changes).
    expect(await server.app.evaluate(() => (globalThis as { __cateE2E?: { sleepOffer?: { changes(): number } } }).__cateE2E!.sleepOffer!.changes())).toBe(0)
    await expect(joining.page.locator('[data-sleep-offer]')).toHaveCount(0)
  })

  await test.step('every window closes; the app and its back end keep running', async () => {
    await expect.poll(() => windowCount(server), { message: 'every window closes' }).toBe(0)
    expect(processAlive(server.pid)).toBe(true)
    expect(processesNaming([server.runtimeRoot]).length, 'the back end runs on').toBeGreaterThan(0)
    // The item follows the window registry, which lets the last window go just after it closes.
    await expect.poll(() => serverTrayState(server), { message: 'the menu-bar item shows' }).toEqual({ visible: true, items: ['heading', 'work', 'server-tray-open', 'server-tray-quit'] })
  })

  await test.step('the command keeps writing with no window open', async () => {
    const before = linesIn(ticks)
    await expect.poll(() => linesIn(ticks), { message: 'the command still writes', timeout: 10_000 }).toBeGreaterThan(before + 3)
  })

  await test.step('the joining copy is unaffected: still connected, no card, and what it writes lands in the folder', async () => {
    expect(await phaseOf(joining.page, joined.workspaceId)).toBe('connected')
    await expect(card(joining.page)).toHaveCount(0)
    await joining.page.evaluate(([file, id]) => window.electronAPI.fsWriteFile(file, 'joined\n', id), [`${joined.root}/joined.txt`, joined.workspaceId] as const)
    expect(readFileSync(path.join(workspace, 'joined.txt'), 'utf8')).toBe('joined\n')
  })

  await test.step('Open brings the window back with the workspace in it, in the same process', async () => {
    const reopened = server.app.waitForEvent('window')
    await clickServerTray(server, 'server-tray-open')
    const page = await reopened
    await waitForFirstPaint(page, '[data-canvas-panel-id]')
    await expect.poll(() => page.evaluate(() => window.__cateE2E!.nodes().map(node => node.panelId)), { message: 'the terminal panel is back', timeout: 15_000 }).toContain(panelId)
    await expect.poll(() => serverTrayState(server), { message: 'the menu-bar item goes' }).toMatchObject({ visible: false })
    expect(server.app.process().pid).toBe(server.pid)
  })

  await test.step('the command still writes after the window comes back: showing the workspace again stopped nothing', async () => {
    const before = linesIn(ticks)
    await expect.poll(() => linesIn(ticks), { message: 'the command still writes after the reopen', timeout: 10_000 }).toBeGreaterThan(before + 3)
  })

  // The command is still running, so the fixture's quit would stop at today's confirm:
  // answer it with Quit, as the person would.
  await server.app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
  })
})

test('T-E-23.2.27 a workspace with no folder keeps its canvas and running terminal across Quit and Keep Server Running and Open', async ({ serverCopy: server }) => {
  test.setTimeout(120_000)
  const ticks = path.join(server.root, 'folderless-ticks.txt')
  let workspaceId = ''
  let panelId = ''

  await test.step('a workspace with no folder shows a terminal running a command', async () => {
    workspaceId = await server.page.evaluate(() => window.__cateE2E!.addWorkspace('Scratch'))
    await server.page.evaluate(id => window.__cateE2E!.selectWorkspace(id), workspaceId)
    expect(await server.page.evaluate(id => window.__cateE2E!.workspaceList().find(item => item.id === id)!.rootPath, workspaceId)).toBeFalsy()
    const nodeId = await readyTerminal(server.page, seedTerminal, { x: 220, y: 220 })
    panelId = await server.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)!.panelId, nodeId)
    await server.page.evaluate(([id, file]) => window.__cateE2E!.writeTerminal(id, `while :; do date +%s >> '${file}'; sleep 0.3; done\r`), [nodeId, ticks] as const)
    await expect.poll(() => linesIn(ticks), { message: 'the command is writing' }).toBeGreaterThan(0)
  })

  await test.step('Quit and Keep Server Running closes the window; the command carries on', async () => {
    await chooseQuitAndKeepRunning(server)
    await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
    await expect.poll(() => windowCount(server), { message: 'every window closes' }).toBe(0)
    const before = linesIn(ticks)
    await expect.poll(() => linesIn(ticks), { message: 'the command still writes', timeout: 10_000 }).toBeGreaterThan(before + 3)
  })

  await test.step('Open brings the workspace back with its canvas and the same terminal, still running', async () => {
    const reopened = server.app.waitForEvent('window')
    await clickServerTray(server, 'server-tray-open')
    const page = await reopened
    await waitForFirstPaint(page, '[data-canvas-panel-id]')
    await expect.poll(() => page.evaluate(() => window.__cateE2E!.workspaceList().map(item => item.name)), { message: 'the workspace is back', timeout: 15_000 }).toContain('Scratch')
    await page.evaluate(id => window.__cateE2E!.selectWorkspace(id), workspaceId)
    await expect.poll(() => page.evaluate(() => window.__cateE2E!.nodes().map(node => node.panelId)), { message: 'the terminal panel is back on its canvas', timeout: 15_000 }).toContain(panelId)
    const before = linesIn(ticks)
    await expect.poll(() => linesIn(ticks), { message: 'the same command is still writing', timeout: 10_000 }).toBeGreaterThan(before + 3)
  })

  // The command is still running, so the fixture's quit would stop at today's confirm:
  // answer it with Quit, as the person would.
  await server.app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
  })
})

test('T-E-23.2.12 with no window open, the menu-bar item\'s Quit stops the app and its back end fully', async ({ serverCopy: server }) => {
  await test.step('Quit and Keep Server Running leaves the app with no window', async () => {
    await chooseQuitAndKeepRunning(server)
    await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
    await expect.poll(() => windowCount(server), { message: 'every window closes' }).toBe(0)
    await expect.poll(() => serverTrayState(server), { message: 'the menu-bar item shows' }).toMatchObject({ visible: true })
  })

  await test.step('the menu-bar item\'s Quit ends the process and its back end', async () => {
    const child = server.app.process()
    await clickServerTray(server, 'server-tray-quit')
    await expect.poll(() => child.exitCode, { message: 'the app exits', timeout: 15_000 }).toBe(0)
    expect(processAlive(server.pid)).toBe(false)
    await expect.poll(() => processesNaming([server.runtimeRoot]), { message: 'no back end is left', timeout: 10_000 }).toEqual([])
  })
})

test('T-E-23.2.11 the default quit stops the server copy, its back end and its work; the joining copy\'s card says it isn\'t running there and was quit', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const ticks = path.join(server.root, 'ticks.txt')
  let workspaceId = ''

  await test.step('the server copy runs a command in the workspace folder; the joining copy joins it', async () => {
    await openWorkspaceFolder(server, workspace)
    const nodeId = await readyTerminal(server.page, seedTerminal, { x: 220, y: 220 })
    await server.page.evaluate(([id, file]) => window.__cateE2E!.writeTerminal(id, `while :; do date +%s >> '${file}'; sleep 0.3; done\r`), [nodeId, ticks] as const)
    await expect.poll(() => linesIn(ticks), { message: 'the command is writing' }).toBeGreaterThan(0);
    ({ workspaceId } = await connectLoopback(joining.page, workspace))
  })

  await test.step('Quit (the default) ends the server copy and its back end, and the command stops', async () => {
    const child = server.app.process()
    await server.app.evaluate(({ app, dialog }) => {
      dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
      setTimeout(() => app.quit(), 0)
    })
    await expect.poll(() => child.exitCode, { message: 'the app exits', timeout: 15_000 }).toBe(0)
    expect(processAlive(server.pid)).toBe(false)
    await expect.poll(() => processesNaming([server.runtimeRoot]), { message: 'no back end is left', timeout: 10_000 }).toEqual([])
    const after = linesIn(ticks)
    // Five of the loop's 300 ms turns, on the joining copy's page (the server copy's is gone).
    // eslint-disable-next-line playwright/no-wait-for-timeout -- proving nothing happens for a while needs a wait
    await joining.page.waitForTimeout(1_500)
    expect(linesIn(ticks), 'the command wrote nothing more').toBe(after)
  })

  await test.step('the joining copy\'s card says it isn\'t running there, was quit, and offers Start it there', async () => {
    const lock = card(joining.page, 'notRunning')
    await expect(lock).toBeVisible({ timeout: 30_000 })
    await expect(lock).toContainText(fill(text.card.notRunning))
    await expect(lock).toContainText(fill(text.card.notRunningQuitBody))
    await expect(lock.getByRole('button', { name: text.card.startThere })).toBeVisible()
    expect(await phaseOf(joining.page, workspaceId)).toBe('notRunning')
  })
})

/** The panel id a `--json` command printed, before the script's own `exit=` line. */
const idIn = (file: string) => /"panelId":\s*"([^"]+)"/.exec(readFileSync(file, 'utf8'))?.[1] ?? readFileSync(file, 'utf8')

test('T-E-23.2.08 with the server copy windowless and nobody joined, a scripted agent opens a terminal and a note and starts a coding agent; a joining copy finds all three there, the terminals running, and shows the coding agent\'s run, whose Keep on its card reaches the server copy and stays kept through a window reload', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const made = { terminal: '', note: '', codingAgent: '', run: '', owner: '' }
  let joinedWorkspaceId = ''

  await test.step('an agent\'s terminal in the workspace runs its script, which waits for its go-ahead', async () => {
    // A git repository, so the coding agent gets a worktree of its own, whose run card offers Keep.
    mkdirSync(workspace, { recursive: true })
    git(workspace, 'init', '-q', '-b', 'main')
    git(workspace, 'config', 'user.name', 'E2E')
    git(workspace, 'config', 'user.email', 'e2e@example.invalid')
    // The project ignores the app's own folder and the skill it puts in each new worktree, as a project using it would.
    writeFileSync(path.join(workspace, '.gitignore'), `${BRAND.pinned.projectDirName}/\n.claude/skills/\n`)
    git(workspace, 'add', '.gitignore')
    git(workspace, 'commit', '-q', '-m', 'start')
    await openWorkspaceFolder(server, workspace)
    writeFileSync(path.join(workspace, 'note.md'), '# Plan for the night\n')
    // Claude Code's folder in the workspace: its CLI reports its state here, so a coding agent can use it.
    mkdirSync(path.join(workspace, '.claude'))
    writeFileSync(path.join(workspace, 'agent.sh'), [
      'touch waiting',
      'while [ ! -f go ]; do sleep 0.2; done',
      `${cate('panel', 'create', 'terminal', '--json')} > made-terminal.txt 2>&1; echo "exit=$?" >> made-terminal.txt`,
      `${cate('editor', 'open', 'note.md', '--json')} > made-note.txt 2>&1; echo "exit=$?" >> made-note.txt`,
      `${cate('coding-agent', 'create', 'Write the nightly report', '--title', 'Write the nightly report', '--new-worktree', 'nightly', '--json')} > made-coding.txt 2>&1; echo "exit=$?" >> made-coding.txt`,
      `${cate('coding-agent', 'list', '--json')} > listed-coding.txt 2>&1; echo "exit=$?" >> listed-coding.txt`,
      'touch done',
    ].join('\n') + '\n')
    // An agent's terminal: its `cooperate` calls are the agent's (a person's plain terminal can't open one).
    const nodeId = await readyActorTerminal(server.page, { x: 220, y: 220 })
    // The agent's terminal's panel: the coding agents it starts are its own.
    made.owner = await server.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)!.panelId, nodeId)
    // While the person is at the window, the agent's first terminal asks them, and they let this kind
    // of agent open terminals in this workspace (otherwise its terminal at night would wait for them).
    const first = runInCateTerminal(server.page, nodeId, cate('panel', 'create', 'terminal'), 60_000)
    await expect(server.page.getByRole('region', { name: 'Needs Input' }).locator('[data-interrupt-id]').filter({ hasText: 'authorize' })).toHaveCount(1)
    // The person's answer, Allow (the question's first choice), as its form sends it.
    await server.page.evaluate(async () => {
      const ask = (await window.electronAPI.interruptState()).pending.find(item => item.reason === 'authorize')!
      const allow = (ask.payload as { questions: Array<{ choices: string[] }> }).questions[0].choices[0]
      await window.electronAPI.interruptRespond({ id: ask.id, resolution: 'accept', answer: { choices: [[allow]] } })
    })
    const asked = await first
    expect(asked.code, asked.output).toBe(0)
    await server.page.evaluate(([id, folder]) => window.__cateE2E!.writeTerminal(id, `cd '${folder}' && sh agent.sh\r`), [nodeId, workspace] as const)
    await expect.poll(() => existsSync(path.join(workspace, 'waiting')), { message: 'the script is waiting' }).toBe(true)
  })

  await test.step('Quit and Keep Server Running closes every window, with the sleep offer answered Leave it as it is', async () => {
    await chooseQuitAndKeepRunning(server)
    await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
    await expect.poll(() => windowCount(server), { message: 'every window closes' }).toBe(0)
  })

  await test.step('with nobody there the agent opens a terminal and the note, and both commands succeed', async () => {
    writeFileSync(path.join(workspace, 'go'), '')
    await expect.poll(() => existsSync(path.join(workspace, 'done')), { message: 'the script ran its commands', timeout: 30_000 }).toBe(true)
    expect(readFileSync(path.join(workspace, 'made-terminal.txt'), 'utf8')).toContain('exit=0')
    expect(readFileSync(path.join(workspace, 'made-note.txt'), 'utf8')).toContain('exit=0')
    made.terminal = idIn(path.join(workspace, 'made-terminal.txt'))
    made.note = idIn(path.join(workspace, 'made-note.txt'))
    expect(made.terminal, 'the terminal\'s panel id').not.toBe('')
    expect(made.note, 'the note\'s panel id').not.toBe('')
  })

  await test.step('with nobody there the agent starts a coding agent, and it is listed as working', async () => {
    const created = readFileSync(path.join(workspace, 'made-coding.txt'), 'utf8')
    expect(created, created).toContain('exit=0')
    made.codingAgent = idIn(path.join(workspace, 'made-coding.txt'))
    made.run = /"id":\s*"([^"]+)"/.exec(created)?.[1] ?? ''
    expect(made.run, 'the run\'s id').not.toBe('')
    const listed = readFileSync(path.join(workspace, 'listed-coding.txt'), 'utf8')
    expect(listed, listed).toContain('exit=0')
    expect(listed).toContain(made.run)
    expect(listed).toMatch(/"status":\s*"working"/)
  })

  await test.step('the joining copy joins the folder: the terminal, the note and the coding agent are on its canvas, the terminals running', async () => {
    ({ workspaceId: joinedWorkspaceId } = await connectLoopback(joining.page, workspace))
    await expect.poll(() => joining.page.evaluate(() => window.__cateE2E!.nodes().map(node => node.panelId)), { message: 'all three panels are on the canvas', timeout: 20_000 })
      .toEqual(expect.arrayContaining([made.terminal, made.note, made.codingAgent]))
    const nodeOf = (panelId: string) => joining.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.panelId === id)!.id, panelId)
    for (const panelId of [made.terminal, made.codingAgent]) {
      const terminalNode = await nodeOf(panelId)
      // Scrolled to, as a person would: a panel off-screen isn't drawn.
      await joining.page.evaluate(id => {
        const node = window.__cateE2E!.nodes().find(candidate => candidate.id === id)!
        window.__cateE2E!.setViewport({ x: 100 - node.origin.x, y: 100 - node.origin.y })
      }, terminalNode)
      await expect.poll(() => joining.page.evaluate(id => window.__cateE2E!.terminalStartupState(id), terminalNode), { message: 'the terminal runs', timeout: 30_000 })
        .toMatchObject({ ready: true, error: null })
    }
    await expect(joining.page.locator(`[data-node-id="${await nodeOf(made.note)}"]`)).toContainText('note.md')
  })

  await test.step('the coding agent ends; on the joining copy its run card offers Keep, and Keep clicked there is kept by the server copy', async () => {
    // The run as the server copy sent it, on the coding agent's panel.
    await expect.poll(() => joining.page.evaluate(owner => window.__cateE2E!.codingAgentRuns(owner).map(run => ({ id: run.id, panelId: run.panelId })), made.owner),
      { message: 'the run\'s copy is on the coding agent\'s panel', timeout: 20_000 }).toEqual([{ id: made.run, panelId: made.codingAgent }])
    // The coding agent (a shell in its worktree) ends well, typed on the joining copy: its run is ready.
    const agentNode = await joining.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.panelId === id)!.id, made.codingAgent)
    await joining.page.evaluate(id => window.__cateE2E!.writeTerminal(id, 'exit 0\r'), agentNode)
    // The agent's chat as it shows its create_coding_agent call (ChatCodingAgentCard.tsx), drawn from the run the server copy sent.
    await joining.page.evaluate(panelId => window.__cateE2E!.seedCateAgentChat({ x: 900, y: 120 }, [{
      type: 'tool', id: 'tool-0', toolCallId: 'call-0', name: 'create_coding_agent', status: 'done',
      args: { prompt: 'Write the nightly report', title: 'Write the nightly report' },
      result: JSON.stringify({ panelId, agentId: 'claude', title: 'Write the nightly report', status: 'working' }),
    }] as never), made.codingAgent)
    const nightly = runCard(joining.page, 'Write the nightly report')
    const keep = nightly.getByRole('button', { name: chat.codingAgent.keep.action })
    await expect(keep).toBeEnabled({ timeout: 30_000 })
    await keep.click()
    await expect(nightly).toHaveCount(0, { timeout: 20_000 })
    await setChatDetails(joining.page, 'Shown')
    await expect(nightly).toContainText(chat.codingAgent.keep.kept, { timeout: 20_000 })
    await expect(keep).toHaveCount(0)
    // The server copy kept it: its run, sent back over the join, has the time it was kept.
    await expect.poll(() => joining.page.evaluate(owner => window.__cateE2E!.codingAgentRuns(owner)[0]?.keptAt ?? null, made.owner), { message: 'the run is kept' })
      .toEqual(expect.any(Number))
  })

  await test.step('the joining copy\'s window reloads: the run\'s current copy, kept, is on its panel again with no change to the run', async () => {
    // The joining copy's main holds the run as the server copy last sent it, for a window that loads (REQ-007 AC2).
    const held = await joining.page.evaluate(() => window.electronAPI.codingAgentJoinedRuns())
    expect(held.filter(copy => copy.workspaceId === joinedWorkspaceId && copy.run.id === made.run).map(copy => typeof copy.run.keptAt)).toEqual(['number'])
    await joining.page.reload()
    await joining.page.waitForFunction(id => !!window.__cateE2E?.nodeForPanel(id), made.codingAgent)
    await expect.poll(() => joining.page.evaluate(owner => window.__cateE2E!.codingAgentRuns(owner)[0]?.keptAt ?? null, made.owner), { message: 'the run is kept after the reload', timeout: 20_000 })
      .toEqual(expect.any(Number))
  })

  // Terminals still run, so the fixture's quit would stop at today's confirm: answer it with Quit.
  await server.app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
  })
})

/** Git in the test's own repository: its identity in the repository's config, no user config read. */
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, {
  cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
})

test('T-E-23.2.36 a coding agent\'s run card on a joined screen: Apply merges the run\'s commit into the server copy\'s branch, and Discard on a second run removes its worktree and branch there', async ({ serverPair }) => {
  test.setTimeout(240_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const runs: Array<{ title: string; panelId: string; worktree: string; branch: string }> = []
  let chatPanelId = ''

  await test.step('the server copy opens a git repository, and its agent starts two coding agents, each in a new worktree, which commit and finish', async () => {
    mkdirSync(workspace, { recursive: true })
    git(workspace, 'init', '-q', '-b', 'main')
    git(workspace, 'config', 'user.name', 'E2E')
    git(workspace, 'config', 'user.email', 'e2e@example.invalid')
    writeFileSync(path.join(workspace, 'README.md'), '# Project\n')
    // The project ignores the app's own folder and the skill it puts in each new worktree, as a project using it would.
    writeFileSync(path.join(workspace, '.gitignore'), `${BRAND.pinned.projectDirName}/\n.claude/skills/\n`)
    git(workspace, 'add', 'README.md', '.gitignore')
    git(workspace, 'commit', '-q', '-m', 'start')
    // Claude Code's folder: its CLI is the coding agent chosen (a plain shell in e2e).
    mkdirSync(path.join(workspace, '.claude'))
    await openWorkspaceFolder(server, workspace)
    const nodeId = await readyActorTerminal(server.page, { x: 220, y: 220 })
    // The agent's first terminal asks the person, who lets it open terminals here.
    const first = runInCateTerminal(server.page, nodeId, cate('panel', 'create', 'terminal'), 60_000)
    await expect(server.page.getByRole('region', { name: 'Needs Input' }).locator('[data-interrupt-id]').filter({ hasText: 'authorize' })).toHaveCount(1)
    await server.page.evaluate(async () => {
      const ask = (await window.electronAPI.interruptState()).pending.find(item => item.reason === 'authorize')!
      const allow = (ask.payload as { questions: Array<{ choices: string[] }> }).questions[0].choices[0]
      await window.electronAPI.interruptRespond({ id: ask.id, resolution: 'accept', answer: { choices: [[allow]] } })
    })
    expect((await first).code).toBe(0)
    for (const [title, branch] of [['Change A', 'run-a'], ['Change B', 'run-b']] as const) {
      const made = await runInCateTerminal(server.page, nodeId, cate('coding-agent', 'create', title, '--title', title, '--new-worktree', branch, '--json'), 60_000)
      expect(made.code, made.output).toBe(0)
      const panelId = /"panelId":\s*"([^"]+)"/.exec(made.output)?.[1] ?? ''
      expect(panelId, made.output).not.toBe('')
      const worktrees = git(workspace, 'worktree', 'list', '--porcelain')
      const worktree = worktrees.split('\n').filter(line => line.startsWith('worktree ')).map(line => line.slice(9)).find(dir => dir.endsWith(branch)) ?? ''
      expect(worktree, worktrees).not.toBe('')
      runs.push({ title, panelId, worktree, branch })
      // The coding agent (a shell in its worktree) commits its change and ends: its run is ready.
      const agentNode = await server.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), panelId)
      await expect.poll(() => server.page.evaluate(id => window.__cateE2E!.terminalStartupState(id), agentNode!), { timeout: 30_000 }).toMatchObject({ ready: true })
      await server.page.evaluate(([id, file]) => window.__cateE2E!.writeTerminal(id, `echo done > ${file} && git add ${file} && git commit -q -m '${file}' && exit\r`), [agentNode!, `${branch}.txt`] as const)
      await expect.poll(() => git(worktree, 'log', '--oneline', '-1'), { message: 'the coding agent committed', timeout: 20_000 }).toContain(`${branch}.txt`)
    }
  })

  await test.step('the joining copy joins; a chat there draws both runs\' cards, ready', async () => {
    await connectLoopback(joining.page, workspace)
    await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
    await expect.poll(() => joining.page.evaluate(() => window.__cateE2E!.nodes().map(node => node.panelId)), { message: 'both coding agents are on the joining copy\'s canvas', timeout: 20_000 })
      .toEqual(expect.arrayContaining(runs.map(run => run.panelId)))
    // The agent's chat as it shows its create_coding_agent calls (ChatCodingAgentCard.tsx), drawn from the runs the server copy sent.
    chatPanelId = await joining.page.evaluate(made => window.__cateE2E!.seedCateAgentChat({ x: 900, y: 120 }, made.map((run, index) => ({
      type: 'tool', id: `tool-${index}`, toolCallId: `call-${index}`, name: 'create_coding_agent', status: 'done',
      args: { prompt: run.title, title: run.title }, result: JSON.stringify({ panelId: run.panelId, agentId: 'claude', title: run.title, status: 'ready' }),
    })) as never).panelId, runs)
    // A person's yes to the card's confirm.
    await joining.page.evaluate(() => { window.confirm = () => true })
    for (const run of runs) {
      await expect(runCard(joining.page, run.title).getByRole('button', { name: 'Apply to main' })).toBeEnabled({ timeout: 30_000 })
    }
  })

  await test.step('Apply on the first card: the run\'s commit is on the server copy\'s main, and the card says so', async () => {
    await runCard(joining.page, runs[0].title).getByRole('button', { name: 'Apply to main' }).click()
    await expect(runCard(joining.page, runs[0].title)).toHaveCount(0, { timeout: 20_000 })
    await setChatDetails(joining.page, 'Shown')
    await expect(runCard(joining.page, runs[0].title)).toContainText('Applied to main', { timeout: 20_000 })
    expect(git(workspace, 'log', '--oneline', 'main')).toContain(`${runs[0].branch}.txt`)
  })

  await test.step('Discard on the second card: its worktree and branch are gone from the server copy, and its commit never reached main', async () => {
    const surface = await focusPanel(asFixture(joining, workspace), chatPanelId)
    await setChatDetails(joining.page, 'Hidden', surface)
    await expect(runCard(joining.page, runs[0].title)).toHaveCount(0)
    await focusPanel(asFixture(joining, workspace), chatPanelId)
    await runCard(joining.page, runs[1].title).getByRole('button', { name: 'Discard' }).click()
    await expect(runCard(joining.page, runs[1].title)).toHaveCount(0, { timeout: 20_000 })
    await expect.poll(() => existsSync(runs[1].worktree), { message: 'the worktree is removed', timeout: 20_000 }).toBe(false)
    // Discard removes the worktree first and the branch after it, so wait for the branch too.
    await expect.poll(() => git(workspace, 'branch', '--list', runs[1].branch).trim(), { message: 'the branch is deleted', timeout: 20_000 }).toBe('')
    expect(git(workspace, 'log', '--oneline', 'main')).not.toContain(`${runs[1].branch}.txt`)
  })

  // Terminals still run, so the fixture's quit would stop at today's confirm: answer it with Quit.
  await server.app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
  })
})

/** A coding agent's run card in a chat, by its run's title. */
const runCard = (page: Page, title: string) => page.locator('[data-tool-name="create_coding_agent"]').filter({ hasText: title })

test('T-E-23.2.37 with the server copy windowless, a scripted agent opens a terminal and a note, then Open brings its own window back with both there, the terminal running; a command sent while the window opens lands too', async ({ serverCopy: server }) => {
  test.setTimeout(180_000)
  const workspace = path.join(server.root, 'workspace')
  const made = { terminal: '', note: '', during: '' }
  let workspaceId = ''

  await test.step('an agent\'s terminal in the workspace runs its script, which waits for its go-ahead', async () => {
    await openWorkspaceFolder(server, workspace)
    workspaceId = await server.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
    writeFileSync(path.join(workspace, 'note.md'), '# Plan for the night\n')
    writeFileSync(path.join(workspace, 'agent.sh'), [
      'touch waiting',
      'while [ ! -f go ]; do sleep 0.2; done',
      `${cate('panel', 'create', 'terminal', '--json')} > made-terminal.txt 2>&1; echo "exit=$?" >> made-terminal.txt`,
      `${cate('editor', 'open', 'note.md', '--json')} > made-note.txt 2>&1; echo "exit=$?" >> made-note.txt`,
      'touch done',
      // The second go-ahead comes as the window is opening.
      'while [ ! -f go-again ]; do sleep 0.05; done',
      `${cate('panel', 'create', 'terminal', '--json')} > made-during.txt 2>&1; echo "exit=$?" >> made-during.txt`,
      'touch done-again',
    ].join('\n') + '\n')
    const nodeId = await readyActorTerminal(server.page, { x: 220, y: 220 })
    // The person lets this kind of agent open terminals in this workspace while at the window.
    const first = runInCateTerminal(server.page, nodeId, cate('panel', 'create', 'terminal'), 60_000)
    await expect(server.page.getByRole('region', { name: 'Needs Input' }).locator('[data-interrupt-id]').filter({ hasText: 'authorize' })).toHaveCount(1)
    await server.page.evaluate(async () => {
      const ask = (await window.electronAPI.interruptState()).pending.find(item => item.reason === 'authorize')!
      const allow = (ask.payload as { questions: Array<{ choices: string[] }> }).questions[0].choices[0]
      await window.electronAPI.interruptRespond({ id: ask.id, resolution: 'accept', answer: { choices: [[allow]] } })
    })
    const asked = await first
    expect(asked.code, asked.output).toBe(0)
    await server.page.evaluate(([id, folder]) => window.__cateE2E!.writeTerminal(id, `cd '${folder}' && sh agent.sh\r`), [nodeId, workspace] as const)
    await expect.poll(() => existsSync(path.join(workspace, 'waiting')), { message: 'the script is waiting' }).toBe(true)
  })

  await test.step('Quit and Keep Server Running closes the window; with nobody there the agent opens a terminal and the note', async () => {
    await chooseQuitAndKeepRunning(server)
    await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
    await expect.poll(() => windowCount(server), { message: 'every window closes' }).toBe(0)
    writeFileSync(path.join(workspace, 'go'), '')
    await expect.poll(() => existsSync(path.join(workspace, 'done')), { message: 'the script ran its commands', timeout: 30_000 }).toBe(true)
    expect(readFileSync(path.join(workspace, 'made-terminal.txt'), 'utf8')).toContain('exit=0')
    expect(readFileSync(path.join(workspace, 'made-note.txt'), 'utf8')).toContain('exit=0')
    made.terminal = idIn(path.join(workspace, 'made-terminal.txt'))
    made.note = idIn(path.join(workspace, 'made-note.txt'))
  })

  await test.step('Open brings the window back; the agent\'s next command, sent as it opens, succeeds', async () => {
    const reopened = server.app.waitForEvent('window')
    await clickServerTray(server, 'server-tray-open')
    writeFileSync(path.join(workspace, 'go-again'), '')
    const page = await reopened
    await waitForFirstPaint(page, '[data-canvas-panel-id]')
    await expect.poll(() => existsSync(path.join(workspace, 'done-again')), { message: 'the command sent during the reopen ended', timeout: 30_000 }).toBe(true)
    const during = readFileSync(path.join(workspace, 'made-during.txt'), 'utf8')
    expect(during).toContain('exit=0')
    made.during = idIn(path.join(workspace, 'made-during.txt'))
    expect(made.during, 'the terminal\'s panel id').not.toBe('')
  })

  await test.step('the server\'s window shows the agent\'s terminals and note, the terminals running', async () => {
    const page = server.app.windows().find(window => !window.isClosed())!
    await page.evaluate(id => window.__cateE2E!.selectWorkspace(id), workspaceId)
    await expect.poll(() => page.evaluate(() => window.__cateE2E!.nodes().map(node => node.panelId)), { message: 'every panel the agent opened is on the canvas', timeout: 20_000 })
      .toEqual(expect.arrayContaining([made.terminal, made.note, made.during]))
    for (const panelId of [made.terminal, made.during]) {
      const nodeId = await page.evaluate(id => window.__cateE2E!.nodes().find(node => node.panelId === id)!.id, panelId)
      await expect.poll(() => page.evaluate(id => window.__cateE2E!.terminalStartupState(id), nodeId), { message: 'the terminal runs', timeout: 30_000 })
        .toMatchObject({ ready: true, error: null })
    }
    const noteNode = await page.evaluate(id => window.__cateE2E!.nodes().find(node => node.panelId === id)!.id, made.note)
    await expect(page.locator(`[data-node-id="${noteNode}"]`)).toContainText('note.md')
    // The saved layout keeps them: the window's own saves didn't write over what the agent added.
    const saved = () => readFileSync(path.join(workspace, BRAND.pinned.projectDirName, 'workspace.json'), 'utf8')
    await expect.poll(() => [made.terminal, made.note, made.during].filter(panelId => !saved().includes(panelId)), { message: 'every panel in the saved layout' }).toEqual([])
  })

  await server.app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
  })
})

test('T-E-23.2.09 a terminal panel saved by another copy of the app, with that copy\'s own human id, starts from the joining copy with no identity message', async ({ serverPair }) => {
  test.setTimeout(120_000)
  const { joining, server } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const panelId = 'terminal-from-another-app'

  await test.step('the folder holds a layout another copy saved: one terminal panel, made by that copy\'s person', async () => {
    let n = 0
    const layout = placePanel(null, { panelId, type: 'terminal', title: 'Terminal', creatorActorId: 'human:0b7c2a52-another-copy' },
      { name: 'workspace', canvasTitle: 'Canvas' }, () => `seeded-${++n}`)
    mkdirSync(path.join(workspace, BRAND.pinned.projectDirName), { recursive: true })
    writeFileSync(path.join(workspace, BRAND.pinned.projectDirName, 'workspace.json'), JSON.stringify(layout, null, 2))
  })

  await test.step('the joining copy joins the folder and its terminal starts there, without the identity message', async () => {
    await connectLoopback(joining.page, workspace)
    await expect.poll(() => joining.page.evaluate(() => window.__cateE2E!.nodes().map(node => node.panelId)), { message: 'the terminal panel is on the canvas', timeout: 20_000 })
      .toContain(panelId)
    const nodeId = await joining.page.evaluate(id => window.__cateE2E!.nodes().find(node => node.panelId === id)!.id, panelId)
    await expect.poll(() => joining.page.evaluate(id => window.__cateE2E!.terminalStartupState(id), nodeId), { message: 'the terminal starts', timeout: 30_000 })
      .toMatchObject({ ready: true, error: null })
    await expect(joining.page.locator(`[data-node-id="${nodeId}"]`)).not.toContainText(englishT('main:terminalRequests.spawnRequiresIdentity'))
  })
})

test('T-E-23.2.34 a terminal the joining copy starts in the joined workspace runs `cooperate` against the server copy\'s workspace; with the server copy\'s terminal agents off (the joining copy\'s on) a new one has no CLI and is refused', async ({ serverPair }) => {
  test.setTimeout(150_000)
  const { joining, server } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const cliApi = `${BRAND.pinned.envPrefix}API`
  // Only the server copy's workspace has this line; the joining copy reads it only through the server.
  mkdirSync(workspace, { recursive: true })
  writeFileSync(path.join(workspace, 'server-note.md'), '# Kept on the server copy\n')

  await test.step('the joining copy joins the folder and starts a terminal there; `cooperate workspace read` reads the server copy\'s file', async () => {
    await connectLoopback(joining.page, workspace)
    const nodeId = await readyTerminal(joining.page, seedTerminal, { x: 220, y: 220 })
    const read = await runInCateTerminal(joining.page, nodeId, cate('workspace', 'read', 'server-note.md'), 30_000)
    expect(read.code, read.output).toBe(0)
    expect(read.output).toContain('Kept on the server copy')
  })

  await test.step('the server copy turns terminal agents off (the joining copy keeps them on); a new terminal from the joining copy has no endpoint and `cooperate` is refused', async () => {
    await server.page.evaluate(() => window.electronAPI.settingsSet('cliEnabled', false))
    const nodeId = await readyTerminal(joining.page, seedTerminal, { x: 620, y: 220 })
    const env = await runInCateTerminal(joining.page, nodeId, `printf 'API[%s]\\n' "$${cliApi}"`)
    expect(env.output).toContain('API[]')
    const read = await runInCateTerminal(joining.page, nodeId, cate('workspace', 'read', 'server-note.md'), 30_000)
    expect(read.code, read.output).not.toBe(0)
    expect(read.output).not.toContain('Kept on the server copy')
  })
})

test.describe('with a server copy that offers extension mirroring', () => {
  test('T-E-23.2.35 an extension with a server, installed on the joining copy only, opens in the joined workspace as "isn\'t installed on Server Copy": nothing of it is copied to the server copy, and its program runs nowhere on the server copy', async ({ serverPair }) => {
    test.setTimeout(150_000)
    const { joining, server } = serverPair
    const workspace = path.join(server.root, 'workspace')
    mkdirSync(workspace, { recursive: true })

    // Arrange: the fixture on the joining copy only, in a folder of its own.
    await test.step('the joining copy installs the server fixture in a folder of its own', async () => {
      await installServerFixture(joining, 'a', path.join(joining.root, 'own-folder'))
    })

    await test.step('joined, a panel of the extension in the joined workspace says it isn\'t installed on the server, naming it', async () => {
      const { workspaceId } = await connectLoopback(joining.page, workspace)
      expect(await joining.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())).toBe(workspaceId)
      const panelId = await joining.page.evaluate(id => window.__cateE2E!.createExtensionPanel(id, 'main', { x: 520, y: 140 }), SERVER_FIXTURE_ID)
      await expect(frame(joining.page, panelId)).toHaveAttribute('data-extension-mode', 'not-on-server', { timeout: 30_000 })
      await expect(frame(joining.page, panelId)).toContainText(`isn't installed on ${COMPUTER_NAMES.server}.`)
    })

    await test.step('nothing of the extension is on the server copy, and its program runs nowhere under it', async () => {
      expect(execFileSync('find', [server.root, '-name', SERVER_FIXTURE_ID], { encoding: 'utf8' }).trim(), 'no file or folder of it under the server copy').toBe('')
      expect(nodeFoldersUnder(server.root)).toEqual([])
    })
  })
})

/** A long scripted answer, streamed slowly enough to be seen arriving. */
const ANSWER = Array.from({ length: 48 }, (_, i) => `word${i}`).join(' ')

const READY = 'Ready.'
type Copy = { page: Page; app: import('playwright').ElectronApplication; userData: string }
const asFixture = (copy: Copy, workspace: string) => ({ workspace, userData: copy.userData, page: copy.page, app: copy.app }) as Parameters<typeof installFauxResponder>[0]

/** The scripted agent of a copy's chats in `workspace`: "Ready." first, then the long answer, streamed at `tokensPerSecond`. */
async function scriptedAgent(copy: Copy, workspace: string, tokensPerSecond: number) {
  await installFauxResponder(asFixture(copy, workspace),
    `(context) => fauxAssistantMessage(context.messages.filter(message => message.role === 'user').length > 1 ? ${JSON.stringify(ANSWER)} : ${JSON.stringify(READY)})`, tokensPerSecond)
}

/** The agent's answer as a copy's window shows it (the chat's assistant text so far). */
const answerShown = (page: Page, chatId: string) => page.evaluate(id => window.__cateE2E!.cateAgentChatMessages(id)
  .filter(message => message.type === 'assistant').map(message => (message as { text?: string }).text ?? '').join(''), chatId)

test('T-E-23.2.07 a chat started on the joining copy runs in the server copy; the server copy\'s window, opened during its first answer and again for its next, shows each answer as it streams', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  let chat: Awaited<ReturnType<typeof startPiPanel>> | undefined

  await test.step('the server copy has the folder open; the joining copy joins it', async () => {
    await openWorkspaceFolder(server, workspace)
    // Every answer is the long one, so the first is still being written when the server window opens the chat.
    await installFauxResponder(asFixture(joining, workspace), `() => fauxAssistantMessage(${JSON.stringify(ANSWER)})`, 6)
    // The server's agent has its model: the server copy's window shows it as usable too.
    await openFauxGate(asFixture(server, workspace))
    await connectLoopback(joining.page, workspace)
    await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
  })

  await test.step('the joining copy starts a chat; its first answer starts arriving there', async () => {
    chat = await startPiPanel(asFixture(joining, workspace), { x: 260, y: 160 }, 'Write the long answer')
    await expect.poll(() => answerShown(joining.page, chat!.chatId), { message: 'the first answer has started', timeout: 30_000 }).toContain('word0')
  })

  await test.step('during that first answer, before the agent has saved the chat, the server copy opens it: the prompt once, then the whole answer', async () => {
    await expect.poll(() => server.page.evaluate(() => window.__cateE2E!.chatList().map(item => item.id)), { message: 'the chat is in the server copy\'s list', timeout: 20_000 }).toContain(chat!.chatId)
    expect(await answerShown(joining.page, chat!.chatId), 'the first answer is still being written').not.toContain('word47')
    await server.page.evaluate(id => window.__cateE2E!.openChat(id), chat!.chatId)
    await expect.poll(() => answerShown(server.page, chat!.chatId), { message: 'the server window shows the first answer', timeout: 30_000 }).toBe(ANSWER)
    expect(await promptsShown(server.page, chat!.chatId), 'the prompt, once').toEqual(['Write the long answer'])
  })

  await test.step('the joining copy asks for more; the server window shows the answer arriving, piece by piece', async () => {
    const composer = chat!.surface.locator('textarea').first()
    await composer.fill('Once more')
    await composer.press('Enter')
    const seen: string[] = []
    await expect.poll(async () => { const shown = await answerShown(server.page, chat!.chatId); if (seen.at(-1) !== shown) seen.push(shown); return shown },
      { message: 'the whole answer reaches the server window', timeout: 60_000, intervals: [200] }).toBe(ANSWER + ANSWER)
    // It arrived in pieces, while the agent wrote it: not one transcript read after the end.
    expect(seen.filter(shown => shown.length > ANSWER.length && shown !== ANSWER + ANSWER).length, 'partial answers seen').toBeGreaterThan(0)
    await expect.poll(() => answerShown(joining.page, chat!.chatId)).toBe(ANSWER + ANSWER)
  })
})

/** The person's prompts as a copy's window shows them. */
const promptsShown = (page: Page, chatId: string) => page.evaluate(id => window.__cateE2E!.cateAgentChatMessages(id)
  .filter(message => message.type === 'user').map(message => (message as { text?: string }).text ?? ''), chatId)

/** Whether a session file the server's agent saved in `workspace` holds `text` (its saved transcript). */
function savedTranscriptHas(workspace: string, text: string): boolean {
  const sessions = path.join(workspace, PROJECT_AGENT_DIR, 'sessions')
  if (!existsSync(sessions)) return false
  const files = readdirSync(sessions, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile() && entry.name.endsWith('.jsonl'))
  return files.some(entry => readFileSync(path.join(entry.parentPath, entry.name), 'utf8').includes(text))
}

test('T-E-23.2.06 a chat and a terminal loop started from the joining copy keep going after it quits; rejoined, the chat has finished with its answer and the terminal has written on', async ({ serverPair }) => {
  test.setTimeout(240_000)
  const { server } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const ticks = path.join(server.root, 'ticks.txt')
  let chat: Awaited<ReturnType<typeof startPiPanel>> | undefined
  let atQuit = 0

  await test.step('the joining copy joins the server copy\'s folder', async () => {
    await openWorkspaceFolder(server, workspace)
    await scriptedAgent(serverPair.joining, workspace, 3)
    await connectLoopback(serverPair.joining.page, workspace)
    await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
  })

  await test.step('from the joining copy: a terminal writes a line every 300 ms, and a chat starts a long answer', async () => {
    const joining = serverPair.joining
    const nodeId = await readyTerminal(joining.page, seedTerminal, { x: 220, y: 520 })
    await joining.page.evaluate(([id, file]) => window.__cateE2E!.writeTerminal(id, `while :; do date +%s >> '${file}'; sleep 0.3; done\r`), [nodeId, ticks] as const)
    await expect.poll(() => linesIn(ticks), { message: 'the loop is writing' }).toBeGreaterThan(0)
    chat = await startPiPanel(asFixture(joining, workspace), { x: 260, y: 120 }, 'Say you are ready')
    await expect.poll(() => answerShown(joining.page, chat!.chatId), { message: 'the first answer', timeout: 30_000 }).toBe(READY)
    const composer = chat.surface.locator('textarea').first()
    await composer.fill('Now the long answer')
    await composer.press('Enter')
    await expect.poll(() => answerShown(joining.page, chat!.chatId), { message: 'the long answer has started', timeout: 30_000 }).toContain('word0')
    expect(await answerShown(joining.page, chat.chatId), 'still being written when the copy quits').not.toContain('word47')
  })

  await test.step('the joining copy quits mid-answer; meanwhile the answer is finished and saved on the server, and the loop writes on', async () => {
    await quitCopy(serverPair.joining)
    atQuit = linesIn(ticks)
    await expect.poll(() => savedTranscriptHas(workspace, 'word47'), { message: 'the chat finished with nobody joined', timeout: 60_000 }).toBe(true)
    await expect.poll(() => linesIn(ticks), { message: 'the loop wrote on', timeout: 10_000 }).toBeGreaterThan(atQuit + 5)
  })

  await test.step('the joining copy starts again and rejoins: the chat shows the whole answer, and the loop is still writing', async () => {
    const joining = await serverPair.relaunchJoining()
    const joinedId = () => joining.page.evaluate(root => window.__cateE2E!.workspaceList().find(item => item.rootPath.endsWith(root))?.id ?? '', workspace)
    await expect.poll(joinedId, { message: 'the joined workspace is back', timeout: 30_000 }).not.toBe('')
    const workspaceId = await joinedId()
    await joining.page.evaluate(id => window.__cateE2E!.selectWorkspace(id), workspaceId)
    await expect.poll(() => phaseOf(joining.page, workspaceId), { message: 'joined again', timeout: 30_000 }).toBe('connected')
    await expect.poll(() => joining.page.evaluate(() => window.__cateE2E!.chatList().map(item => item.id)), { message: 'the chat is listed', timeout: 20_000 }).toContain(chat!.chatId)
    await joining.page.evaluate(id => window.__cateE2E!.openChat(id), chat!.chatId)
    await expect.poll(() => answerShown(joining.page, chat!.chatId), { message: 'the whole answer, once', timeout: 30_000 }).toBe(READY + ANSWER)
    const now = linesIn(ticks)
    await expect.poll(() => linesIn(ticks), { message: 'the loop still writes', timeout: 10_000 }).toBeGreaterThan(now)
  })

  // The loop still runs, so the fixture's quit would stop at today's confirm: answer it with Quit.
  await server.app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
  })
})

/** The quit card's looking line on `page`, while it shows. */
const lookingLine = (page: Page) => card(page, 'notRunning').locator('[data-card-countdown]')
/** "Looking again in N s…" (the next look's countdown) or "Looking again…" (one runs now). */
const escaped = (words: string) => words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const LOOKING = new RegExp(`^(${escaped(text.card.lookingAgainIn).replace(escaped('{{seconds}}'), '\\d+')}|${escaped(text.card.lookingAgainNow)})$`)

test('T-E-23.3.34 the server copy quit: the joining copy\'s card says it is looking again and its terminals show the dropped connection; the server copy started again by the test with its session restored, the joining copy rejoins by itself with no click, its terminals follow the server\'s restored ones, and what is typed there runs on the server', {
  annotation: { type: 'covers', description: 'T-E-23.3.33' },
}, async ({ serverPair }) => {
  test.setTimeout(240_000)
  const { joining } = serverPair
  const workspace = path.join(serverPair.server.root, 'workspace')
  const typed = path.join(serverPair.server.root, 'typed-after-rejoin.txt')
  let workspaceId = ''
  // A terminal started from each copy. The server's quit closes its back end's connection,
  // which ends both: the joining copy's own as well as the one it only shows.
  const panels = { fromServer: '', fromJoining: '' }
  const panelOf = (page: Page, nodeId: string) => page.evaluate(id => window.__cateE2E!.nodes().find(node => node.id === id)!.panelId, nodeId)
  const runningOn = (page: Page, panelId: string) => page.evaluate(id => window.__cateE2E!.terminalStartupState(id).ready, panelId)
  const ptyOn = (page: Page, panelId: string) => page.evaluate(id => window.__cateE2E!.terminalPtyId(id), panelId)
  const textOn = (page: Page, panelId: string) => page.evaluate(id => window.__cateE2E!.terminalTextForPanel(id) ?? '', panelId)

  await test.step('the server window starts a terminal in the folder, the joining copy joins and starts one; both copies show both running, each the same terminal', async () => {
    const server = serverPair.server
    await openWorkspaceFolder(server, workspace)
    panels.fromServer = await panelOf(server.page, await readyTerminal(server.page, seedTerminal, { x: 220, y: 220 }));
    // Joining takes control, so the joining copy starts its terminal.
    ({ workspaceId } = await connectLoopback(joining.page, workspace))
    await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
    panels.fromJoining = await panelOf(joining.page, await readyTerminal(joining.page, seedTerminal, { x: 820, y: 220 }))
    await expect.poll(() => runningOn(joining.page, panels.fromServer), { message: 'the joining copy shows the server\'s terminal running', timeout: 30_000 }).toBe(true)
    await expect.poll(() => runningOn(server.page, panels.fromJoining), { message: 'the server shows the joining copy\'s terminal running', timeout: 30_000 }).toBe(true)
    for (const panelId of Object.values(panels)) {
      expect(await ptyOn(joining.page, panelId), 'both copies show the same terminal').toBe(await ptyOn(server.page, panelId))
    }
  })

  await test.step('the server copy quits (the default quit): the joining copy\'s card says it isn\'t running there and is looking again, with Start it there; both its terminals show the dropped connection, not an exit', async () => {
    await quitCopy(serverPair.server)
    const lock = card(joining.page, 'notRunning')
    await expect(lock).toBeVisible({ timeout: 30_000 })
    await expect(lock).toContainText(fill(text.card.notRunningQuitBody))
    await expect(lookingLine(joining.page)).toHaveText(LOOKING)
    await expect(lock.getByRole('button', { name: text.card.startThere })).toBeVisible()
    for (const panelId of Object.values(panels)) {
      await expect(joining.page.locator(`[data-panel-host="${panelId}"] [data-terminal-ended-bar]`), 'the dropped-connection state').toBeVisible({ timeout: 15_000 })
      expect(await textOn(joining.page, panelId), 'no exit line').not.toContain('[Process exited with code')
    }
  })

  await test.step('the test starts the server copy again with its last session: the joining copy rejoins by itself within 15 s, with no click', async () => {
    await serverPair.relaunchServer()
    await expect.poll(() => phaseOf(joining.page, workspaceId), { message: 'joined again by itself', timeout: 15_000 }).toBe('connected')
  })

  await test.step('each of the joining copy\'s terminals follows the server\'s restored terminal, running, with no exit line and no ended bar', async () => {
    const server = serverPair.server
    for (const panelId of Object.values(panels)) {
      await expect.poll(async () => {
        const restored = await ptyOn(server.page, panelId)
        return !!restored && restored === await ptyOn(joining.page, panelId)
      }, { message: 'the panel follows the server\'s restored terminal', timeout: 60_000 }).toBe(true)
      expect(await runningOn(joining.page, panelId), 'it runs').toBe(true)
      expect(await textOn(joining.page, panelId), 'the old session\'s exit line is gone').not.toContain('[Process exited with code')
      await expect(joining.page.locator(`[data-panel-host="${panelId}"] [data-terminal-ended-bar]`)).toHaveCount(0)
    }
  })

  await test.step('what is typed into the joining copy\'s terminal runs on the server', async () => {
    // Typed through the page, as a person types: the terminal's own input field has focus.
    await joining.page.locator(`[data-panel-host="${panels.fromJoining}"] .xterm-helper-textarea`).focus()
    await joining.page.keyboard.type(`echo rejoined-$((6*7)) > '${typed}'`)
    await joining.page.keyboard.press('Enter')
    await expect.poll(() => existsSync(typed) ? readFileSync(typed, 'utf8').trim() : '', { message: 'the typed command ran on the server', timeout: 15_000 }).toBe('rejoined-42')
  })

  // Terminals still run, so the fixture's quit would stop at today's confirm: answer it with Quit.
  await serverPair.server.app.evaluate(({ dialog }) => {
    dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
  })
})

test.describe('with a start command on the joining copy that records each run', () => {
  // Run only if something on the joining copy tries to start the server app (none may).
  test.use({ joiningEnv: { CATE_E2E_SERVE_START_CMD: 'echo ran >> "$HOME/start-ran"; exit 1' } })

  test('T-E-23.3.35 the server copy quit and left down: the joining copy keeps counting down and looking, look after look, and nothing starts the server app', async ({ serverPair }) => {
    test.setTimeout(150_000)
    const { joining, server } = serverPair
    const workspace = path.join(server.root, 'workspace')
    const startRan = path.join(joining.home, 'start-ran')
    let workspaceId = ''

    await test.step('the joining copy joins the server copy\'s folder; the server copy quits', async () => {
      await openWorkspaceFolder(server, workspace);
      ({ workspaceId } = await connectLoopback(joining.page, workspace))
      await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
      await quitCopy(server)
      await expect(card(joining.page, 'notRunning')).toBeVisible({ timeout: 30_000 })
    })

    await test.step('the countdown runs out and starts again at least twice (two looks), the card the quit one throughout', async () => {
      let last = Number.POSITIVE_INFINITY
      let looks = 0
      await expect.poll(async () => {
        const seconds = Number(/(\d+)/.exec(await lookingLine(joining.page).textContent() ?? '')?.[1] ?? Number.NaN)
        // A count higher than the last one read: a look ran between the two reads.
        if (seconds > last) looks += 1
        if (!Number.isNaN(seconds)) last = seconds
        return looks
      }, { message: 'two looks have run', timeout: 45_000, intervals: [500] }).toBeGreaterThanOrEqual(2)
    })

    await test.step('still the quit card with Start it there and its looking line, and the start command never ran', async () => {
      const lock = card(joining.page, 'notRunning')
      await expect(lock).toContainText(fill(text.card.notRunningQuitBody))
      await expect(lock.getByRole('button', { name: text.card.startThere })).toBeVisible()
      await expect(lookingLine(joining.page)).toHaveText(LOOKING)
      expect(await phaseOf(joining.page, workspaceId)).toBe('notRunning')
      // The start command is the only way the joining copy can start the server app.
      expect(existsSync(startRan), 'the start command never ran').toBe(false)
    })
  })
})

/** How many live pages the app holds for pages under `folder` (every window, every workspace). */
const livePagesUnder = (copy: Copy, folder: string) => copy.app.evaluate(({ webContents }, prefix) =>
  webContents.getAllWebContents().filter(contents => !contents.isDestroyed() && contents.getURL().startsWith(prefix)).length, `file://${folder}`)

test('T-E-23.2.13 two browser panels in a local workspace, switched away from and back to ten times, hold two live pages; closing one leaves one, closing the workspace none', async ({ serverCopy: copy }) => {
  test.setTimeout(120_000)
  const pages = path.join(copy.root, 'pages')
  mkdirSync(pages)
  for (const name of ['first', 'second']) writeFileSync(path.join(pages, `${name}.html`), `<html><title>${name}</title><body>${name}</body></html>`)
  let workspaceId = ''
  let first = ''

  await test.step('a local workspace shows two browser panels', async () => {
    await openWorkspaceFolder(copy, path.join(copy.root, 'workspace'))
    workspaceId = await copy.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
    first = await copy.page.evaluate(url => window.__cateE2E!.createBrowser({ x: 120, y: 120 }, url), `file://${path.join(pages, 'first.html')}`)
    await copy.page.evaluate(url => window.__cateE2E!.createBrowser({ x: 720, y: 120 }, url), `file://${path.join(pages, 'second.html')}`)
    await expect.poll(() => livePagesUnder(copy, pages), { message: 'two pages' }).toBe(2)
  })

  await test.step('ten switches to another workspace and back: still two pages', async () => {
    const other = await copy.page.evaluate(() => window.__cateE2E!.addWorkspace('Other'))
    for (let round = 0; round < 10; round += 1) {
      await copy.page.evaluate(id => window.__cateE2E!.selectWorkspace(id), other)
      await copy.page.evaluate(id => window.__cateE2E!.selectWorkspace(id), workspaceId)
      await expect.poll(() => copy.page.evaluate(() => window.__cateE2E!.browserLivePages().length), { message: `both panels place their page again (round ${round + 1})` }).toBe(2)
    }
    await expect.poll(() => livePagesUnder(copy, pages), { message: 'still two pages after ten switches' }).toBe(2)
  })

  await test.step('closing one panel leaves one page; closing the workspace leaves none', async () => {
    await copy.page.evaluate(id => window.__cateE2E!.closePanel(id), first)
    await expect.poll(() => livePagesUnder(copy, pages), { message: 'one page' }).toBe(1)
    await copy.page.evaluate(id => window.__cateE2E!.removeWorkspace(id), workspaceId)
    await expect.poll(() => livePagesUnder(copy, pages), { message: 'no page' }).toBe(0)
  })
})

test('T-E-23.2.38 with the renderer\'s own page cleanup off, main still closes a closed panel\'s page and a closed workspace\'s pages', async ({ serverCopy: copy }) => {
  test.setTimeout(90_000)
  const pages = path.join(copy.root, 'pages')
  mkdirSync(pages)
  for (const name of ['first', 'second']) writeFileSync(path.join(pages, `${name}.html`), `<html><title>${name}</title><body>${name}</body></html>`)
  let workspaceId = ''
  let first = ''

  await test.step('the renderer\'s request to close a page is ignored: main is on its own', async () => {
    await copy.app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('browserView:destroy')
      ipcMain.handle('browserView:destroy', () => undefined)
    })
  })

  await test.step('a local workspace shows two browser panels', async () => {
    await openWorkspaceFolder(copy, path.join(copy.root, 'workspace'))
    workspaceId = await copy.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
    first = await copy.page.evaluate(url => window.__cateE2E!.createBrowser({ x: 120, y: 120 }, url), `file://${path.join(pages, 'first.html')}`)
    await copy.page.evaluate(url => window.__cateE2E!.createBrowser({ x: 720, y: 120 }, url), `file://${path.join(pages, 'second.html')}`)
    await expect.poll(() => livePagesUnder(copy, pages), { message: 'two pages' }).toBe(2)
  })

  await test.step('closing one panel leaves one page; closing the workspace leaves none', async () => {
    await copy.page.evaluate(id => window.__cateE2E!.closePanel(id), first)
    await expect.poll(() => livePagesUnder(copy, pages), { message: 'one page, closed by main', timeout: 10_000 }).toBe(1)
    await copy.page.evaluate(id => window.__cateE2E!.removeWorkspace(id), workspaceId)
    await expect.poll(() => livePagesUnder(copy, pages), { message: 'no page, closed by main', timeout: 10_000 }).toBe(0)
  })
})

/** 8 MB of one letter: 8192 lines of 1023 letters each. */
const eightMegabytes = (letter: string) => `${letter.repeat(1023)}\n`.repeat(8192)

test('T-E-23.2.14 a file changed on the server and reopened over a slowed link is never editable while it shows the old copy; an unchanged one is editable at once', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  mkdirSync(workspace, { recursive: true })
  const file = path.join(workspace, 'big.txt')
  writeFileSync(file, eightMegabytes('A'))
  let filePath = ''

  await test.step('the joining copy joins the folder and opens the 8 MB file, then closes it', async () => {
    await openWorkspaceFolder(server, workspace)
    const { workspaceId } = await connectLoopback(joining.page, workspace)
    await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
    const root = await joining.page.evaluate(id => window.__cateE2E!.workspaceList().find(item => item.id === id)!.rootPath, workspaceId)
    filePath = `${root}/big.txt`
    const panelId = await joining.page.evaluate(target => window.__cateE2E!.openFile(target), filePath)
    await expect.poll(() => joining.page.evaluate(id => window.__cateE2E!.editorState(id, 4), panelId), { message: 'the file is open, editable', timeout: 60_000 })
      .toEqual({ head: 'AAAA', length: 8192 * 1024, readOnly: false, updating: false })
    await joining.page.evaluate(id => window.__cateE2E!.closePanel(id), panelId)
  })

  await test.step('the file changes on the server; the link slows to 1 MB/s; the joining copy opens the file again', async () => {
    writeFileSync(file, eightMegabytes('B'))
    await joining.page.evaluate(() => window.electronAPI.runtimeE2eFault({ action: 'link', bytesPerSecond: 1_000_000 }))
    // What the editor shows, every 20 ms from the moment it opens.
    await joining.page.evaluate(target => {
      const panelId = window.__cateE2E!.openFile(target)
      const samples: unknown[] = []
      const timer = window.setInterval(() => { const state = window.__cateE2E!.editorState(panelId, 4); if (state) samples.push(state) }, 20)
      Object.assign(window, { staleProbe: { panelId, samples, timer } })
    }, filePath)
  })

  await test.step('the new text arrives and is editable; until then the old copy never took typing', async () => {
    type Sample = { head: string; length: number; readOnly: boolean; updating: boolean }
    const samples = () => joining.page.evaluate(() => (window as unknown as { staleProbe: { samples: Sample[] } }).staleProbe.samples)
    await expect.poll(async () => (await samples()).at(-1), { message: 'the current text, editable', timeout: 90_000 })
      .toEqual({ head: 'BBBB', length: 8192 * 1024, readOnly: false, updating: false })
    await joining.page.evaluate(() => window.clearInterval((window as unknown as { staleProbe: { timer: number } }).staleProbe.timer))
    await joining.page.evaluate(() => window.electronAPI.runtimeE2eFault({ action: 'link', bytesPerSecond: null }))
    const seen = await samples()
    // The old copy was on screen while the new text came over the slow link, and never editable.
    expect(seen.filter(sample => sample.head === 'AAAA').length, 'the old copy was shown while updating').toBeGreaterThan(0)
    expect(seen.filter(sample => sample.head === 'AAAA' && !sample.readOnly), 'the old copy, editable').toEqual([])
    expect(seen.some(sample => sample.head === 'AAAA' && sample.updating), 'the updating strip showed over the old copy').toBe(true)
  })

  await test.step('closed and opened again over the slowed link, the unchanged file is editable at once, long before 8 MB could arrive (REQ-017 AC3)', async () => {
    await joining.page.evaluate(id => window.__cateE2E!.closePanel(id), await joining.page.evaluate(() => (window as unknown as { staleProbe: { panelId: string } }).staleProbe.panelId))
    await joining.page.evaluate(() => window.electronAPI.runtimeE2eFault({ action: 'link', bytesPerSecond: 1_000_000 }))
    await joining.page.evaluate(target => {
      const panelId = window.__cateE2E!.openFile(target)
      const opened = performance.now()
      const samples: unknown[] = []
      const timer = window.setInterval(() => { const state = window.__cateE2E!.editorState(panelId, 4); if (state) samples.push({ ...state, at: performance.now() - opened }) }, 20)
      Object.assign(window, { unchangedProbe: { samples, timer } })
    }, filePath)
    type Sample = { head: string; length: number; readOnly: boolean; updating: boolean; at: number }
    const samples = () => joining.page.evaluate(() => (window as unknown as { unchangedProbe: { samples: Sample[] } }).unchangedProbe.samples)
    // 8 MB at 1 MB/s takes over 8 s; the copy is editable well inside 2 s.
    await expect.poll(async () => (await samples()).find(sample => !sample.readOnly)?.at ?? Infinity, { message: 'editable before the read could land', timeout: 2_000, intervals: [50] })
      .toBeLessThan(2_000)
    await joining.page.evaluate(() => window.clearInterval((window as unknown as { unchangedProbe: { timer: number } }).unchangedProbe.timer))
    await joining.page.evaluate(() => window.electronAPI.runtimeE2eFault({ action: 'link', bytesPerSecond: null }))
    const seen = await samples()
    expect(seen.every(sample => sample.head === 'BBBB'), 'the current text all along').toBe(true)
    expect(seen.some(sample => sample.updating), 'the updating strip over an unchanged file').toBe(false)
  })
})

/** A loopback port nothing listens on: bound once, then closed. */
function closedPort(): Promise<number> {
  return new Promise(resolve => {
    const probe = createServer()
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number }
      probe.close(() => resolve(port))
    })
  })
}

/** A model server saved as Settings → Connections saves one, at `baseUrl`, made the copy's default. */
async function saveModelServer(copy: Copy, baseUrl: string, asDefault: Copy = copy) {
  await copy.page.evaluate(url => window.electronAPI.agentCustomModelsSave({ id: 'custom-openai-lab', name: 'Lab server', baseUrl: url, apiKey: '', models: ['lab-model'] }), baseUrl)
  await asDefault.page.evaluate(() => window.electronAPI.settingsSet('agentDefaultModel', { provider: 'custom-openai-lab', model: 'lab-model' }))
}

/** Another model made the default, so a picker that kept the failed chat's model shows something else than the default. */
const otherDefault = (copy: Copy) => copy.page.evaluate(() => window.electronAPI.settingsSet('agentDefaultModel', { provider: 'anthropic', model: 'claude-sonnet-4-5' }))

/** The chat's surface after a restart: its panel (restored) showing the chat. */
async function reopenedChat(copy: Copy, chatId: string) {
  await expect.poll(() => copy.page.evaluate(() => window.__cateE2E!.chatList().map(item => item.id)), { message: 'the chat is listed', timeout: 30_000 }).toContain(chatId)
  await copy.page.evaluate(id => window.__cateE2E!.openChat(id), chatId)
  const panelId = await copy.page.evaluate(id => window.__cateE2E!.panelIdsOfType('cateAgent').find(panel => window.__cateE2E!.activeCateAgentChatId(panel) === id) ?? '', chatId)
  return copy.page.locator(`[data-panel-host="${panelId}"]`)
}

test('T-E-23.2.15 a chat in a local workspace that failed to reach its model server shows the same message once after a restart, and its picker keeps that model', async ({ serverCopy }) => {
  test.setTimeout(180_000)
  let copy = serverCopy
  const workspace = path.join(copy.root, 'workspace')
  let chatId = ''
  let message = ''

  await test.step('the chat\'s request to a model server at a closed port fails with a clear message', async () => {
    const port = await closedPort()
    await saveModelServer(copy, `http://127.0.0.1:${port}/v1`)
    await openWorkspaceFolder(copy, workspace)
    const chat = await startPiPanel(asFixture(copy, workspace), { x: 260, y: 120 }, 'Summarize the build log')
    chatId = chat.chatId
    const card = chat.surface.getByRole('alert')
    await expect(card).toContainText('Lab server', { timeout: 90_000 })
    message = (await card.textContent()) ?? ''
    expect(message).not.toMatch(/unknown reason|Retries exhausted/i)
  })

  await test.step('another model becomes the default; the app quits and starts again', async () => {
    await otherDefault(copy)
    copy = await relaunchCopy(copy)
  })

  await test.step('the chat shows the same message, once, with Try again, and its picker shows the model it used', async () => {
    const surface = await reopenedChat(copy, chatId)
    await expect(surface.getByRole('alert')).toHaveCount(1, { timeout: 30_000 })
    await expect(surface.getByRole('alert')).toHaveText(message)
    await expect(surface.getByRole('alert').getByRole('button', { name: settings.connections.retry })).toBeVisible()
    await expect(surface.getByRole('button', { name: /lab-model/ })).toBeVisible()
  })
})

test('T-E-23.2.39 a chat in a joined workspace that failed on the server shows the same message, naming the server, once after the joining copy restarts, and its picker keeps that model', async ({ serverPair }) => {
  test.setTimeout(240_000)
  const { server } = serverPair
  let joining = serverPair.joining
  const workspace = path.join(server.root, 'workspace')
  let chatId = ''
  let message = ''
  let port = 0

  await test.step('the server has a model server at a closed port; the joining copy (no sign-ins) joins and its chat fails there', async () => {
    port = await closedPort()
    await saveModelServer(server, `http://127.0.0.1:${port}/v1`, joining)
    await openWorkspaceFolder(server, workspace)
    await connectLoopback(joining.page, workspace)
    await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
    const chat = await startPiPanel(asFixture(joining, workspace), { x: 260, y: 120 }, 'Summarize the build log')
    chatId = chat.chatId
    const card = chat.surface.getByRole('alert')
    await expect(card).toContainText(fill(agent.modelFailure.unreachableFromServer, { server: SERVER_LABEL, address: `http://127.0.0.1:${port}` }), { timeout: 90_000 })
    message = (await card.textContent()) ?? ''
  })

  await test.step('another model becomes the default; the joining copy quits, starts again and rejoins', async () => {
    await otherDefault(joining)
    joining = await serverPair.relaunchJoining()
    const joinedId = () => joining.page.evaluate(root => window.__cateE2E!.workspaceList().find(item => item.rootPath.endsWith(root))?.id ?? '', workspace)
    await expect.poll(joinedId, { message: 'the joined workspace is back', timeout: 30_000 }).not.toBe('')
    const workspaceId = await joinedId()
    await joining.page.evaluate(id => window.__cateE2E!.selectWorkspace(id), workspaceId)
    await expect.poll(() => phaseOf(joining.page, workspaceId), { message: 'joined again', timeout: 30_000 }).toBe('connected')
  })

  await test.step('the chat shows the same message, naming the server, once, and its picker shows the model it used', async () => {
    const surface = await reopenedChat(joining, chatId)
    await expect(surface.getByRole('alert')).toHaveCount(1, { timeout: 30_000 })
    await expect(surface.getByRole('alert')).toHaveText(message)
    await expect(surface.getByRole('alert')).toContainText(SERVER_LABEL)
    await expect(surface.getByRole('button', { name: /lab-model/ })).toBeVisible()
  })
})

test('T-E-23.2.44 a joining copy with no sign-ins sends in a joined workspace whose server has a working model server, and the server\'s model answers', async ({ serverPair }) => {
  test.setTimeout(150_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const model = await startFakeOpenAi()
  let panelId = ''
  try {
    await test.step('the model server is saved on the server copy only; the joining copy joins', async () => {
      await saveModelServer(server, model.baseUrl, joining)
      await openWorkspaceFolder(server, workspace)
      await connectLoopback(joining.page, workspace)
      await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
    })

    await test.step('a new chat on the joining copy offers the server\'s model, with no "connect a model" notice', async () => {
      panelId = await joining.page.evaluate(at => window.__cateE2E!.createCateAgentPanel(at), { x: 260, y: 120 })
      const surface = await focusPanel(asFixture(joining, workspace), panelId)
      await expect(surface.getByRole('button', { name: /lab-model/ })).toBeVisible({ timeout: 30_000 })
      await expect(surface).not.toContainText(englishT('context:providers.readiness.noProvider'))
    })

    await test.step('the joining copy sends; the answer comes from the server\'s model server', async () => {
      const surface = joining.page.locator(`[data-panel-host="${panelId}"]`)
      await surface.locator('textarea').first().fill('Are you there?')
      await surface.locator('textarea').first().press('Enter')
      let chatId: string | null = null
      await expect.poll(async () => (chatId = await joining.page.evaluate(id => window.__cateE2E!.activeCateAgentChatId(id), panelId)), { message: 'the chat started', timeout: 20_000 }).toBeTruthy()
      await expect.poll(() => answerShown(joining.page, chatId!), { message: 'the model server\'s answer', timeout: 60_000 }).toBe('custom provider works')
      expect(model.requests.length, 'the server\'s model server was asked').toBeGreaterThan(0)
    })
  } finally {
    await model.close()
  }
})

test('T-E-23.2.55 Spawn workers on the joining copy in a joined workspace offers the server copy\'s model and starts the worker in the server copy: the dialog closes at once, the worker asks the server\'s model server, and its window shows on the joining copy', async ({ serverPair }) => {
  test.setTimeout(150_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const model = await startFakeOpenAi()
  const task = 'Read the notes in the joined folder'
  let chatId = ''
  let parentPanel = ''
  try {
    await test.step('the model server and the default model are the server copy\'s only; the joining copy joins', async () => {
      await saveModelServer(server, model.baseUrl, server)
      await openWorkspaceFolder(server, workspace)
      await connectLoopback(joining.page, workspace)
      await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
    })

    await test.step('a chat on the joining copy answers from the server\'s model (the workers\' parent)', async () => {
      parentPanel = await joining.page.evaluate(at => window.__cateE2E!.createCateAgentPanel(at), { x: 260, y: 120 })
      const surface = await focusPanel(asFixture(joining, workspace), parentPanel)
      await expect(surface.getByRole('button', { name: /lab-model/ })).toBeVisible({ timeout: 30_000 })
      await surface.locator('textarea').first().fill('Are you there?')
      await surface.locator('textarea').first().press('Enter')
      await expect.poll(async () => (chatId = await joining.page.evaluate(id => window.__cateE2E!.activeCateAgentChatId(id) ?? '', parentPanel)), { message: 'the chat started', timeout: 20_000 }).toBeTruthy()
      await expect.poll(() => answerShown(joining.page, chatId), { message: 'the parent chat\'s answer', timeout: 60_000 }).toBe('custom provider works')
    })

    const dialog = joining.page.getByRole('form', { name: dialogs.spawnWorkers.formLabel })

    await test.step('Spawn workers… from the chat\'s row: the dialog offers the server copy\'s model (the joining copy has none)', async () => {
      // The row's menu is native: its Spawn workers… item is chosen in main, as agent-row-menu.spec.ts does.
      await joining.app.evaluate(({ Menu }) => {
        Menu.prototype.popup = function (this: import('electron').Menu, options: import('electron').PopupOptions = {}) {
          const item = this.items.find(entry => entry.label === 'Spawn workers…')
          if (item?.enabled) item.click(item, null as never, {} as never)
          options.callback?.()
        }
      })
      await joining.page.locator(`[data-chat-row="${chatId}"]`).click({ button: 'right' })
      await expect(dialog).toBeVisible()
      await dialog.getByLabel(dialogs.spawnWorkers.role).selectOption('researcher')
      await expect(dialog.getByRole('button', { name: /lab-model/ })).toBeVisible({ timeout: 15_000 })
    })

    await test.step('the worker is started: the dialog closes well within the old 30 s wait, the server\'s model server gets the worker\'s task, and its window shows on the joining copy', async () => {
      const asked = model.requests.length
      await dialog.getByLabel(dialogs.spawnWorkers.goal).fill('Read the notes')
      await dialog.getByLabel(dialogs.spawnWorkers.taskLabel).fill(task)
      await dialog.getByRole('button', { name: dialogs.spawnWorkers.submit }).click()
      await expect(dialog).toBeHidden({ timeout: 15_000 })
      await expect.poll(() => model.requests.slice(asked).some(request => JSON.stringify(request.body).includes(task)),
        { message: 'the server\'s model server was asked with the worker\'s task', timeout: 60_000 }).toBe(true)
      await expect.poll(() => joining.page.evaluate(() => window.__cateE2E!.panelIdsOfType('cateAgent').length),
        { message: 'the worker\'s window on the joining copy', timeout: 30_000 }).toBe(2)
      // The worker's panel is the one that isn't the parent's; it is shown, not only listed.
      const workerPanel = await joining.page.evaluate(parent => window.__cateE2E!.panelIdsOfType('cateAgent').find(id => id !== parent) ?? '', parentPanel)
      await expect(joining.page.locator(`[data-panel-host="${workerPanel}"]`)).toBeVisible()
    })
  } finally {
    await model.close()
  }
})

test('T-E-23.2.45 a joined workspace whose server isn\'t signed in to the default subscription shows "Sign the server in" in the chat, not this computer\'s sign-in', {
  annotation: { type: 'requirement', description: 'REQ-012: When a joined workspace uses the server’s default subscription model and the server has no sign-in for it, the chat shall show the “Sign the server in” action.' },
}, async ({ serverPair }) => {
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const signInNoticeTimeout = 30_000

  await test.step('neither copy is signed in; the server has a Claude subscription model as its default; the joining copy joins', async () => {
    await otherDefault(server)
    await openWorkspaceFolder(server, workspace)
    await connectLoopback(joining.page, workspace)
    await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
  })

  await test.step('a new chat says the server isn\'t signed in, with Sign the server in', async () => {
    const panelId = await joining.page.evaluate(at => window.__cateE2E!.createCateAgentPanel(at), { x: 260, y: 120 })
    const surface = joining.page.getByTestId(`panel-host-${panelId}`)
    await expect(surface).toContainText(fill(agent.modelFailure.serverNotSignedIn, { server: SERVER_LABEL, subscription: 'Claude' }), { timeout: signInNoticeTimeout })
    await expect(surface.getByRole('button', { name: agent.modelFailure.signInServer })).toBeVisible()
    await expect(surface).not.toContainText(englishT('context:providers.readiness.noProvider'))
  })
})

// A chat started at the server's own window (sub-phase 3 REQ-001): the server copy makes the
// panel and sends its first message there, the way a person does (`startPiPanel`); the joining
// copy looks at the same panel. A mark set on the joining copy's page shows it never reloaded.
type Pair = { server: Copy & { root: string }; joining: Copy }
const NO_RELOAD = '__sameDocument'

/** The joining copy joins; the server copy's window takes control and starts a chat in a new panel. */
async function chatStartedAtServer({ server, joining }: Pair) {
  const workspace = path.join(server.root, 'workspace')
  let joined = { workspaceId: '', runtimeId: '' }

  await test.step('the server copy has the folder open; the joining copy joins it', async () => {
    await openWorkspaceFolder(server as Parameters<typeof openWorkspaceFolder>[0], workspace)
    await installFauxResponder(asFixture(server, workspace), `() => fauxAssistantMessage(${JSON.stringify(ANSWER)})`, 12)
    await openFauxGate(asFixture(server, workspace))
    joined = await connectLoopback(joining.page, workspace)
    await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
    // The joining copy took control on joining; the server's window takes it back to work there.
    await server.page.locator('[data-control-strip]').getByRole('button', { name: 'Take control' }).click()
    await joining.page.evaluate(mark => { (window as unknown as Record<string, boolean>)[mark] = true }, NO_RELOAD)
  })

  const chat = await test.step('the server copy\'s window starts a chat in a new panel', async () =>
    startPiPanel(asFixture(server, workspace), { x: 260, y: 160 }, 'Write the long answer'))

  return { workspace, chat, joined }
}

const reloaded = async (page: Page) => !(await page.evaluate(mark => (window as unknown as Record<string, boolean>)[mark], NO_RELOAD))

test('T-E-23.3.01 a chat started at the server copy\'s window shows in the same panel on the joining copy, with its streamed answer, and no reload', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const { joining } = serverPair
  const { workspace, chat } = await chatStartedAtServer(serverPair)

  await test.step('the joining copy\'s same panel shows that chat: the prompt, then the answer as it streams, to its end', async () => {
    await expect.poll(() => joining.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), chat.panelId),
      { message: 'the panel is on the joining copy\'s canvas', timeout: 20_000 }).toBeTruthy()
    const surface = await focusPanel(asFixture(joining, workspace), chat.panelId)
    await expect(surface, 'the prompt shows in the panel').toContainText('Write the long answer', { timeout: 10_000 })
    const seen: string[] = []
    await expect.poll(async () => { const shown = await answerShown(joining.page, chat.chatId); if (seen.at(-1) !== shown) seen.push(shown); return shown },
      { message: 'the whole answer reaches the joining copy', timeout: 60_000, intervals: [200] }).toBe(ANSWER)
    expect(seen.filter(shown => shown && shown !== ANSWER).length, 'partial answers seen while it streamed').toBeGreaterThan(0)
    await expect(surface).toContainText('word47')
    expect(await reloaded(joining.page), 'no reload').toBe(false)
  })

  await test.step('the panel names the server chat\'s model, with no prompt to connect a model here', async () => {
    const surface = joining.page.locator(`[data-panel-host="${chat.panelId}"]`)
    await expect(surface.getByRole('button', { name: /^Faux 1/ })).toBeVisible()
    await expect(surface).not.toContainText(englishT('context:providers.readiness.noProvider'))
  })
})

test('T-E-23.3.02 the watching joining copy follows a chat\'s turn, then takes control: the panel\'s rows are the same, with no reload', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const { joining } = serverPair
  const { workspace, chat } = await chatStartedAtServer(serverPair)
  const rows = () => joining.page.evaluate(id => window.__cateE2E!.cateAgentChatMessages(id)
    .map(message => `${message.type}:${(message as { text?: string }).text ?? ''}`), chat.chatId)
  let watched: string[] = []

  await test.step('watching, the joining copy\'s panel follows the turn to its end', async () => {
    await expect.poll(() => joining.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), chat.panelId), { timeout: 20_000 }).toBeTruthy()
    const surface = await focusPanel(asFixture(joining, workspace), chat.panelId)
    await expect(surface).toContainText('word47', { timeout: 60_000 })
    await expect.poll(() => answerShown(joining.page, chat.chatId), { timeout: 10_000 }).toBe(ANSWER)
    watched = await rows()
    expect(watched, 'the prompt and the answer').toEqual(['user:Write the long answer', `assistant:${ANSWER}`])
  })

  await test.step('the joining copy takes control back: the same rows, and the page never reloaded', async () => {
    await joining.page.locator('[data-control-strip]').getByRole('button', { name: 'Take control back' }).click()
    await expect(joining.page.locator('[data-control-strip]').getByRole('button', { name: 'Take control back' })).toBeHidden()
    expect(await rows(), 'the rows after taking control').toEqual(watched)
    const surface = await focusPanel(asFixture(joining, workspace), chat.panelId)
    await expect(surface.locator('textarea').first(), 'the composer is usable here now').toBeEnabled()
    expect(await rows(), 'still the same rows once the panel is in front').toEqual(watched)
    expect(await reloaded(joining.page), 'no reload').toBe(false)
  })
})

test('T-E-23.3.21 a chat draft typed on the joining copy is still there after control moves away and back and after a drop and rejoin, and never shows on the server window', async ({ serverPair }) => {
  test.setTimeout(240_000)
  const { server, joining } = serverPair
  const { workspace, chat, joined } = await chatStartedAtServer(serverPair)
  const DRAFT = 'a made-up draft, not sent'
  const composer = (page: Page) => page.locator(`[data-panel-host="${chat.panelId}"] textarea`).first()
  const serverStrip = server.page.locator('[data-control-strip]')
  const joiningStrip = joining.page.locator('[data-control-strip]')

  await test.step('the joining copy takes control back and types a draft in the chat\'s composer, without sending it', async () => {
    await expect.poll(() => answerShown(joining.page, chat.chatId), { message: 'the turn has ended on the joining copy', timeout: 60_000 }).toBe(ANSWER)
    await joiningStrip.getByRole('button', { name: 'Take control back' }).click()
    await expect(joiningStrip).toHaveCount(0)
    await focusPanel(asFixture(joining, workspace), chat.panelId)
    await composer(joining.page).click()
    await joining.page.keyboard.type(DRAFT)
    await expect(composer(joining.page)).toHaveValue(DRAFT)
  })

  await test.step('the server window takes control: the draft stays on the joining copy, and the server window\'s composer is empty', async () => {
    await serverStrip.getByRole('button', { name: 'Take control' }).click()
    await expect(joiningStrip.getByRole('button', { name: 'Take control back' })).toBeVisible({ timeout: 15_000 })
    await expect(composer(joining.page)).toHaveValue(DRAFT)
    await expect(composer(server.page)).toHaveValue('')
  })

  await test.step('the joining copy takes control back: the draft is still there', async () => {
    await joiningStrip.getByRole('button', { name: 'Take control back' }).click()
    await expect(joiningStrip).toHaveCount(0)
    await expect(composer(joining.page)).toHaveValue(DRAFT)
  })

  await test.step('the join drops and comes back by itself: the draft is still there, and still not on the server window', async () => {
    const before = await joining.page.evaluate(id => window.__cateE2E!.runtimeStatusSeq(id), joined.workspaceId)
    expect(await joining.page.evaluate(id => window.electronAPI.runtimeE2eFault({ action: 'drop', runtimeId: id }), joined.runtimeId)).toEqual({ ok: true })
    await expect.poll(() => joining.page.evaluate(id => window.__cateE2E!.runtimeStatusSeq(id), joined.workspaceId), { timeout: 15_000 }).toBeGreaterThan(before + 1)
    await expect.poll(() => joining.page.evaluate(id => window.__cateE2E!.runtimePhase(id), joined.workspaceId), { timeout: 30_000 }).toBe('connected')
    await expect(composer(joining.page)).toHaveValue(DRAFT)
    await expect(composer(server.page)).toHaveValue('')
    expect(await joining.page.evaluate(id => window.__cateE2E!.cateAgentChatMessages(id).map(message => message.type), chat.chatId), 'nothing was sent').toEqual(['user', 'assistant'])
  })
})

test('T-E-23.3.03 a model changed on the joining copy shows in the server copy\'s picker, and the next answer is labelled with it on both copies, also after a reload', async ({ serverPair }) => {
  test.setTimeout(240_000)
  const { server, joining } = serverPair
  for (const copy of [server, joining]) await roomForChat(copy.app, copy.page)
  const { workspace, chat } = await chatStartedAtServer(serverPair)
  const panel = (page: Page) => page.locator(`[data-panel-host="${chat.panelId}"]`)
  // The composer's model button: its name starts with the model's name.
  const picker = (page: Page) => panel(page).getByRole('button', { name: /^Faux / })
  const labels = (page: Page) => page.evaluate(id => window.__cateE2E!.cateAgentChatMessages(id)
    .filter(message => message.type === 'assistant').map(message => (message as { model?: string }).model ?? ''), chat.chatId)

  await test.step('the first answer ends on both copies, labelled with the chat\'s first model', async () => {
    await expect.poll(() => joining.page.evaluate(id => window.__cateE2E!.nodeForPanel(id), chat.panelId), { timeout: 20_000 }).toBeTruthy()
    await focusPanel(asFixture(joining, workspace), chat.panelId)
    for (const copy of [server, joining]) await expect.poll(() => answerShown(copy.page, chat.chatId), { timeout: 60_000 }).toBe(ANSWER)
    for (const copy of [server, joining]) expect(await labels(copy.page)).toEqual(['faux-1'])
  })

  await test.step('the joining copy takes control and picks Faux Basic: the server copy\'s picker shows it within about a second', async () => {
    await joining.page.locator('[data-control-strip]').getByRole('button', { name: 'Take control back' }).click()
    const surface = await focusPanel(asFixture(joining, workspace), chat.panelId)
    await surface.getByRole('button', { name: /^Faux 1/ }).click()
    await joining.page.locator('[data-model-picker]').getByRole('button', { name: /^Faux Basic/ }).click()
    await expect(picker(joining.page)).toHaveText(/^Faux Basic/)
    await expect(picker(server.page), 'the server copy\'s picker').toHaveText(/^Faux Basic/, { timeout: 2_000 })
  })

  await test.step('the next answer is labelled Faux Basic on both copies; the first keeps its own label', async () => {
    const composer = panel(joining.page).locator('textarea').first()
    await composer.fill('Once more')
    await composer.press('Enter')
    for (const copy of [server, joining]) await expect.poll(() => labels(copy.page), { timeout: 60_000 }).toEqual(['faux-1', 'faux-basic'])
  })

  await test.step('after a reload of each copy\'s window, the labels and the picker are the same', async () => {
    for (const copy of [server, joining]) {
      await copy.page.reload()
      await waitForFirstPaint(copy.page, '[data-canvas-panel-id]')
      await focusPanel(asFixture(copy, workspace), chat.panelId)
      await expect.poll(() => labels(copy.page), { timeout: 30_000 }).toEqual(['faux-1', 'faux-basic'])
      await expect(picker(copy.page)).toHaveText(/^Faux Basic/, { timeout: 10_000 })
    }
  })
})

// A keyed provider with no real service behind it (sub-phase 3 REQ-005): OpenAI's entry in the
// server copy's own models.json (Settings keeps an entry it didn't make) points at a fake model
// server on 127.0.0.1, and its key is a made-up one saved with the check skipped. The chat's first
// answer comes from that fake, so the test shows where OpenAI's requests go before it counts them.
// The default model is a second fake (the lab server), so a chat that moved to "another model"
// would ask it.
const OPENAI_MODEL = 'gpt-4o-mini'
/**
 * A new chat's first message also starts one naming request on the chat's own model
 * (`agentNaming.ts`), from a second agent process, so it reaches the fake some time after the
 * turn: early or late depending on how fast that process starts. It is told apart by its prompt.
 */
const NAMING_PROMPT = 'Suggest an agent name for this first user message:'
type FakeRequest = { body: Record<string, unknown> }
/** The text of a request's last user message. */
function askedText(request: FakeRequest): string {
  const messages = (request.body.messages ?? []) as Array<{ role?: string; content?: unknown }>
  const content = messages.filter(message => message.role === 'user').at(-1)?.content
  if (typeof content === 'string') return content
  return Array.isArray(content) ? content.map(part => (part as { text?: string }).text ?? '').join('') : ''
}
const isNaming = (request: FakeRequest) => askedText(request).startsWith(NAMING_PROMPT)
/** The menu's row and the composer's model button for it: their names start with the model's name. */
const CHOSEN = /^GPT-4o mini\b/
/** The composer's model button once the model is no longer listed: it keeps the model, by its id. */
const KEPT = new RegExp(`^${OPENAI_MODEL}\\b`)

test('T-E-23.3.07 a joined chat on a model whose key the server copy no longer has keeps that model and shows the server-key row, asking no model server; once the key is saved there again, the next message is answered on that model', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const { server, joining } = serverPair
  for (const copy of [server, joining]) await roomForChat(copy.app, copy.page)
  const workspace = path.join(server.root, 'workspace')
  const lab = await startFakeOpenAi()
  const keyed = await startFakeOpenAi()
  let panelId = ''
  const surface = () => joining.page.locator(`[data-panel-host="${panelId}"]`)
  const row = () => surface().getByText(fill(agent.modelFailure.serverNoKey, { server: SERVER_LABEL, company: 'OpenAI' })).first()
  try {
    await test.step('the server copy has OpenAI (a fake, keyed) and the lab server; the joining copy (no keys) joins', async () => {
      const shared = path.join(server.userData, AGENT_DIR)
      mkdirSync(shared, { recursive: true })
      writeFileSync(path.join(shared, 'models.json'), JSON.stringify({ providers: { openai: { baseUrl: keyed.baseUrl, api: 'openai-completions', models: [{ id: OPENAI_MODEL }] } } }))
      // A joined chat takes its default from the server's settings.
      await saveModelServer(server, lab.baseUrl)
      expect(await server.page.evaluate(() => window.electronAPI.authSaveApiKey({ id: 'openai', key: 'sk-made-up-for-tests', skipCheck: true })))
        .toMatchObject({ result: 'saved' })
      await openWorkspaceFolder(server, workspace)
      await connectLoopback(joining.page, workspace)
      await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
    })

    await test.step('a chat on the joining copy, set to the server\'s OpenAI model, answers from the OpenAI fake', async () => {
      panelId = await joining.page.evaluate(at => window.__cateE2E!.createCateAgentPanel(at), { x: 260, y: 120 })
      await focusPanel(asFixture(joining, workspace), panelId)
      await surface().getByRole('button', { name: /lab-model/ }).click({ timeout: 30_000 })
      const menu = joining.page.locator('[data-model-picker]')
      await menu.getByPlaceholder('Search models').fill(OPENAI_MODEL)
      await menu.getByRole('button', { name: CHOSEN }).first().click()
      await surface().locator('textarea').first().fill('First question')
      await surface().locator('textarea').first().press('Enter')
      let chatId: string | null = null
      await expect.poll(async () => (chatId = await joining.page.evaluate(id => window.__cateE2E!.activeCateAgentChatId(id), panelId)), { message: 'the chat started', timeout: 20_000 }).toBeTruthy()
      await expect.poll(() => answerShown(joining.page, chatId!), { message: 'the OpenAI fake\'s answer', timeout: 60_000 }).toBe('custom provider works')
      // Wait for the chat's naming request too, so every count after this step is exact.
      await expect.poll(() => keyed.requests.filter(isNaming).length, { message: 'the chat was named on its own model', timeout: 30_000 }).toBe(1)
      expect(keyed.requests.map(request => [request.body.model, isNaming(request) ? 'naming' : askedText(request)]), 'OpenAI\'s requests went to the fake: one turn and the chat\'s naming, both on the chosen model')
        .toEqual(expect.arrayContaining([[OPENAI_MODEL, 'First question'], [OPENAI_MODEL, 'naming']]))
      expect(keyed.requests, 'nothing else was sent').toHaveLength(2)
    })

    await test.step('the key is removed on the server copy: the chat shows the server-key row, still on its model', async () => {
      await server.page.evaluate(() => window.electronAPI.authDelete('openai'))
      await expect(row()).toBeVisible({ timeout: 30_000 })
      await expect(surface().getByRole('button', { name: agent.modelFailure.addKeyServer })).toBeVisible()
      await expect(surface().getByRole('button', { name: KEPT }), 'the picker keeps the chosen model').toBeVisible()
    })

    await test.step('the composer is held, so nothing can be sent: neither the OpenAI fake nor the lab server is asked again', async () => {
      await expect(surface().locator('textarea').first(), 'the composer is held').toBeDisabled()
      await expect(row()).toBeVisible()
      await expect(surface().getByRole('button', { name: KEPT })).toBeVisible()
      expect(keyed.requests, 'the OpenAI fake was not asked again (the first turn and its naming only)').toHaveLength(2)
      expect(lab.requests, 'the default model was not asked').toEqual([])
    })

    await test.step('the server refuses a switch to the model for its missing key (as a switch made before the chat heard of the removal is): the row stays and the composer stays held', async () => {
      // Arranged through the call the chat's own switch makes, so the refusal is certain, not a race.
      const chatId = await joining.page.evaluate(id => window.__cateE2E!.activeCateAgentChatId(id), panelId)
      const refused = await joining.page.evaluate(key => window.electronAPI.agentSetModel(key, { provider: 'openai', model: 'gpt-4o-mini', method: 'api_key' }).then(() => 'switched', (error: Error) => error.message), `cate-direct:${chatId}`)
      expect(refused, 'the server refused the switch').not.toBe('switched')
      await expect(row()).toBeVisible()
      await expect(surface().locator('textarea').first()).toBeDisabled()
    })

    await test.step('the key is saved on the server copy again: the row goes, the composer is free, and the next message is answered on the chosen model', async () => {
      expect(await server.page.evaluate(() => window.electronAPI.authSaveApiKey({ id: 'openai', key: 'sk-made-up-for-tests', skipCheck: true })))
        .toMatchObject({ result: 'saved' })
      await expect(row(), 'the server-key row is gone').toBeHidden({ timeout: 30_000 })
      const composer = surface().locator('textarea').first()
      await expect(composer, 'the composer is free').toBeEnabled({ timeout: 30_000 })
      await expect(surface().getByText(fill(agent.errors.modelGone, { provider: 'openai', model: OPENAI_MODEL })), 'never "no longer available"').toHaveCount(0)
      await focusHiddenWindow(joining.app, joining.page)
      await focusPanel(asFixture(joining, workspace), panelId)
      await composer.fill('Second question')
      await expect(composer).toHaveValue('Second question')
      await surface().getByRole('button', { name: 'Send', exact: true }).click()
      await expect(surface().getByText('Second question', { exact: true })).toBeVisible()
      const asksSecond = () => keyed.requests.filter(request => askedText(request) === 'Second question')
      await expect.poll(() => asksSecond().length, { message: 'the OpenAI fake was asked the second question', timeout: 60_000 }).toBeGreaterThan(0)
      expect(asksSecond().map(request => request.body.model), 'on the chosen model').toEqual([OPENAI_MODEL])
      expect(keyed.requests, 'one new turn, and the chat is not named again').toHaveLength(3)
      await expect(surface().getByText('custom provider works'), 'the second answer shows').toHaveCount(2)
      expect(lab.requests, 'the default model was never asked').toEqual([])
    })
  } finally {
    await lab.close()
    await keyed.close()
  }
})

test('T-E-23.3.37 changing the server default keeps the model in the open and reopened chat and applies to a fresh chat on the joining screen', async ({ serverPair }) => {
  test.setTimeout(150_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const fixture = asFixture(joining, workspace)
  const lab = await startFakeOpenAi()
  const original = 'lab-model'
  const nextDefault = 'new-default-model'
  const firstQuestion = 'Check the original conversation model'
  const picker = (panel: ReturnType<Page['locator']>) => panel.getByRole('button', { name: /^(lab-model|new-default-model)/ })
  // Check every model that received the prompt, regardless of request retries.
  const requestedModels = (question: string) => new Set(lab.requests
    .filter(({ body }) => {
      const messages = body.messages as Array<{ role: string; content: unknown }> | undefined
      const latestUser = messages?.findLast(message => message.role === 'user')
      return JSON.stringify(latestUser?.content ?? '').includes(question)
    })
    .map(request => request.body.model))
  try {
    // Arrange a server with two models and a joining screen with no model connections.
    await server.page.evaluate(({ baseUrl, models }) => window.electronAPI.agentCustomModelsSave({
      id: 'custom-openai-lab', name: 'Lab server', baseUrl, apiKey: '', models,
    }), { baseUrl: lab.baseUrl, models: [original, nextDefault] })
    await server.page.evaluate(model => window.electronAPI.settingsSet('agentDefaultModel', { provider: 'custom-openai-lab', model }), original)
    await openWorkspaceFolder(server, workspace)
    const { workspaceId } = await connectLoopback(joining.page, workspace)
    await server.page.getByRole('button', { name: 'Leave it as it is' }).click()

    const existing = await test.step('start a chat on the joining screen and get an answer from the original default', async () => {
      const chat = await startPiPanel(fixture, { x: 260, y: 120 }, firstQuestion)
      await expect(chat.surface.getByText('custom provider works', { exact: true })).toHaveCount(1, { timeout: 30_000 })
      await expect(picker(chat.surface)).toHaveText(/^lab-model/)
      expect(requestedModels(firstQuestion)).toEqual(new Set([original]))
      return chat
    }, { box: true })

    await test.step('change the default in the server window while the chat stays open on the joining screen', async () => {
      await server.page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'ai' }))
      await server.page.locator('[data-anchor="default-model"]').getByRole('button', { name: /^lab-model/ }).click()
      await server.page.locator('[data-model-picker]').getByRole('button', { name: /^new-default-model/ }).click()
      await expect.poll(() => joining.page.evaluate(async id => (await window.electronAPI.servedSettingsGet?.(id))?.values.agentDefaultModel?.model, workspaceId))
        .toBe(nextDefault)
      await expect(picker(existing.surface)).toHaveText(/^lab-model/)
      const composer = existing.surface.locator('textarea').first()
      await composer.fill('The open conversation keeps its model')
      await composer.press('Enter')
      await expect(existing.surface.getByText('custom provider works', { exact: true })).toHaveCount(2)
      await expect(existing.surface.locator('[data-agent-header]')).toHaveAttribute('data-agent-header', 'idle')
      expect(requestedModels('The open conversation keeps its model')).toEqual(new Set([original]))
    })

    await test.step('close the Agent window, wait for its session to end, then reopen the saved chat from the sidebar', async () => {
      await joining.page.evaluate(id => window.__cateE2E!.closePanel(id), existing.panelId)
      await expect(existing.surface).toHaveCount(0)
      await expect.poll(() => server.page.evaluate(id => window.electronAPI.agentGetState(`cate-direct:${id}`), existing.chatId)).toBeNull()
      await joining.page.locator(`[data-chat-row="${existing.chatId}"]`).click()
      let panelId = ''
      await expect.poll(async () => (panelId = await joining.page.evaluate(id => window.__cateE2E!.chatList().find(chat => chat.id === id)?.hostPanelId ?? '', existing.chatId))).toBeTruthy()
      const reopened = await focusPanel(fixture, panelId)
      await expect(picker(reopened)).toHaveText(/^lab-model/)
      const composer = reopened.locator('textarea').first()
      await expect(composer).toBeEnabled()
      await composer.fill('The reopened conversation keeps its model')
      await composer.press('Enter')
      await expect(reopened.getByText('custom provider works', { exact: true })).toHaveCount(3)
      expect(requestedModels('The reopened conversation keeps its model')).toEqual(new Set([original]))
    }, { box: true })

    await test.step('open a new Agent window and send on the new default', async () => {
      const panelId = await joining.page.evaluate(() => window.__cateE2E!.createCateAgentPanel({ x: 620, y: 120 }))
      const fresh = await focusPanel(fixture, panelId)
      await expect(picker(fresh)).toHaveText(/^new-default-model/)
      const composer = fresh.locator('textarea').first()
      await composer.fill('A fresh conversation uses the new default')
      await composer.press('Enter')
      await expect(fresh.getByText('custom provider works', { exact: true })).toHaveCount(1)
      expect(requestedModels('A fresh conversation uses the new default')).toEqual(new Set([nextDefault]))
    }, { box: true })
  } finally {
    await lab.close()
  }
})

// A model added to or removed from a provider (sub-phase 3 REQ-006): the provider is the lab
// server (a fake on 127.0.0.1), saved on the server copy. The joining copy adds and removes its
// second model through the call its Settings › Connections makes for a joined workspace
// (`agentCustomModelsSave` with the workspace's id: saved on the server). Each copy's menu is
// read through its own model button and the menu's search.
const LAB = { id: 'custom-openai-lab', name: 'Lab server', apiKey: '' }
const SECOND = 'lab-model-2'
/** The menu's row for the second model, and the composer's button while the chat is on it. */
const SECOND_ROW = new RegExp(`^${SECOND}\\b`)

test('T-E-23.3.08 a model added to the server\'s provider from the joining copy is in an open chat\'s menu on both copies; removed, it is gone from both, and the chat on it keeps it with the "no longer available" banner and Pick model, no thread row, asking no model', async ({ serverPair }) => {
  test.setTimeout(240_000)
  const { server, joining } = serverPair
  for (const copy of [server, joining]) await roomForChat(copy.app, copy.page)
  const workspace = path.join(server.root, 'workspace')
  const lab = await startFakeOpenAi()
  let workspaceId = ''
  let panelId = ''
  let asked = 0
  const panel = (copy: Copy) => copy.page.locator(`[data-panel-host="${panelId}"]`)
  /** The second model's rows in `copy`'s open menu for the chat, searched by name; the menu closes after. */
  const secondRows = async (copy: Copy) => {
    await panel(copy).getByRole('button', { name: /^lab-model/ }).first().click()
    const menu = copy.page.locator('[data-model-picker]')
    await menu.getByPlaceholder('Search models').fill(SECOND)
    await expect(menu.getByPlaceholder('Search models')).toHaveValue(SECOND)
    const count = await menu.getByRole('button', { name: SECOND_ROW }).count()
    await copy.page.keyboard.press('Escape')
    await expect(menu).toBeHidden()
    return count
  }
  try {
    await test.step('the lab server (one model) is the server copy\'s, the default on both; the joining copy joins and its chat answers', async () => {
      await saveModelServer(server, lab.baseUrl, joining)
      await server.page.evaluate(() => window.electronAPI.settingsSet('agentDefaultModel', { provider: 'custom-openai-lab', model: 'lab-model' }))
      await openWorkspaceFolder(server, workspace)
      workspaceId = (await connectLoopback(joining.page, workspace)).workspaceId
      await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
      panelId = await joining.page.evaluate(at => window.__cateE2E!.createCateAgentPanel(at), { x: 260, y: 120 })
      await focusPanel(asFixture(joining, workspace), panelId)
      await expect(panel(joining).getByRole('button', { name: /^lab-model/ })).toBeVisible({ timeout: 30_000 })
      await panel(joining).locator('textarea').first().fill('First question')
      await panel(joining).locator('textarea').first().press('Enter')
      await expect.poll(() => lab.requests.length, { message: 'the lab server answered the chat', timeout: 60_000 }).toBeGreaterThan(0)
    })

    await test.step('the joining copy adds a second model: the open chat\'s menu lists it there, with no new chat', async () => {
      const chats = await joining.page.evaluate(() => window.__cateE2E!.chatList().length)
      await joining.page.evaluate(({ id, lab }) => window.electronAPI.agentCustomModelsSave({ ...lab, baseUrl: lab.baseUrl, models: ['lab-model', 'lab-model-2'] }, id), { id: workspaceId, lab: { ...LAB, baseUrl: lab.baseUrl } })
      await expect.poll(() => secondRows(joining), { message: 'the joining copy\'s menu lists the new model', timeout: 15_000 }).toBe(1)
      expect(await joining.page.evaluate(() => window.__cateE2E!.chatList().length), 'no new chat').toBe(chats)
    })

    await test.step('the server copy takes control: the same chat\'s menu lists it there too', async () => {
      await server.page.locator('[data-control-strip]').getByRole('button', { name: 'Take control' }).click()
      await focusPanel(asFixture(server, workspace), panelId)
      await expect.poll(() => secondRows(server), { message: 'the server copy\'s menu lists the new model', timeout: 15_000 }).toBe(1)
    })

    await test.step('the joining copy takes control back, picks the second model and the chat answers on it', async () => {
      await joining.page.locator('[data-control-strip]').getByRole('button', { name: 'Take control back' }).click()
      await focusPanel(asFixture(joining, workspace), panelId)
      await panel(joining).getByRole('button', { name: /^lab-model/ }).first().click()
      const menu = joining.page.locator('[data-model-picker]')
      await menu.getByPlaceholder('Search models').fill(SECOND)
      await menu.getByRole('button', { name: SECOND_ROW }).click()
      await expect(panel(joining).getByRole('button', { name: SECOND_ROW })).toBeVisible()
      await panel(joining).locator('textarea').first().fill('Second question')
      await panel(joining).locator('textarea').first().press('Enter')
      // The lab server also names the chat after its first message, on the first model.
      await expect.poll(() => lab.requests.at(-1)?.body.model, { message: 'the second answer came from the second model', timeout: 60_000 }).toBe(SECOND)
      await expect(panel(joining).getByText('custom provider works')).toHaveCount(2)
      asked = lab.requests.length
    })

    await test.step('the joining copy removes the second model: the chat keeps it in its button, says it is no longer available, and holds the composer', async () => {
      const gone = fill(agent.errors.modelGone, { provider: LAB.id, model: SECOND })
      await joining.page.evaluate(({ id, lab }) => window.electronAPI.agentCustomModelsSave({ ...lab, models: ['lab-model'] }, id), { id: workspaceId, lab: { ...LAB, baseUrl: lab.baseUrl } })
      await expect(panel(joining).getByText(gone).first()).toBeVisible({ timeout: 15_000 })
      await expect(panel(joining).getByRole('button', { name: SECOND_ROW }), 'the button keeps the removed model').toBeVisible()
      await expect(panel(joining).locator('textarea').first(), 'nothing can be sent on it').toBeDisabled()
      await expect(panel(joining).locator('textarea').first(), 'the held composer repeats the banner').toHaveAttribute('placeholder', gone)
      // No send was made, so no turn failed: the thread has no row for it.
      await expect(panel(joining).getByText(agent.failureNotice.summary), 'no "Agent response stopped" row').toHaveCount(0)
      await expect(panel(joining).getByText(agent.errors.modelUnavailable), 'no model-unavailable row').toHaveCount(0)
      expect(lab.requests, 'no model was asked after the removal').toHaveLength(asked)
    })

    await test.step('the banner\'s Pick model opens the model picker', async () => {
      await focusPanel(asFixture(joining, workspace), panelId)
      await panel(joining).getByRole('button', { name: agent.readiness.pickModel }).click()
      await expect(joining.page.locator('[data-model-picker]')).toBeVisible()
      await joining.page.keyboard.press('Escape')
      await expect(joining.page.locator('[data-model-picker]')).toBeHidden()
    })

    await test.step('the removed model is gone from the menu on both copies', async () => {
      await focusPanel(asFixture(joining, workspace), panelId)
      await panel(joining).getByRole('button', { name: SECOND_ROW }).click()
      const menu = joining.page.locator('[data-model-picker]')
      await menu.getByPlaceholder('Search models').fill(SECOND)
      await expect(menu.getByRole('button', { name: SECOND_ROW }), 'the joining copy\'s menu').toHaveCount(0)
      await expect(menu.getByPlaceholder('Search models')).toBeVisible()
      await joining.page.keyboard.press('Escape')
      await server.page.locator('[data-control-strip]').getByRole('button', { name: 'Take control' }).click()
      await focusPanel(asFixture(server, workspace), panelId)
      await panel(server).getByRole('button', { name: SECOND_ROW }).click()
      const serverMenu = server.page.locator('[data-model-picker]')
      await serverMenu.getByPlaceholder('Search models').fill(SECOND)
      await expect(serverMenu.getByPlaceholder('Search models')).toBeVisible()
      await expect(serverMenu.getByRole('button', { name: SECOND_ROW }), 'the server copy\'s menu').toHaveCount(0)
      expect(lab.requests, 'still no model asked').toHaveLength(asked)
    })
  } finally {
    await lab.close()
  }
})
