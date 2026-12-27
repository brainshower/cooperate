// Always-on server — join — Phase: 23, sub-phase 2 (REQ-001, REQ-002, REQ-003, REQ-004, REQ-028, REQ-029); sub-phase 3, Phase A (REQ-008)
// Test Plans: always-on-server §4.1.1, §4.1.2, §4.1.3, §4.1.4, §4.2.7, §4.9.2, always-on-server-fixes §4.3.2
// Two built app copies on this machine through the server-pair fixture
// (fixtures/server-pair.ts): a server copy and a joining copy, each with its own
// profile, home, serve folder and runtime install under one temporary root. The
// joining copy reaches the server copy as a server named `e2e@cate-e2e-loopback`:
// the app's own connect path and join channel, with local `sh` in place of SSH
// running the server copy's bridge launcher (e2eLoopbackTransport.ts LoopbackShell).
// `127.0.0.1` and `localhost` are this machine's other names for the same server
// copy (the joining copy reaches no other host): two addresses, one server.
// `stoppedServerPair` has the server copy not running: the joining copy starts it
// with the test's start script (CATE_E2E_SERVE_START_CMD), windowless, and the test
// counts its windows on its DevTools endpoint. "No answer" is the loopback's fault
// hook (`runtimeE2eFault` noAnswer: what OpenSSH prints when nothing answers).
// A back end is a process of a copy's runtime install that is not a bridge
// (`--bridge`): the joining copy's set must not change when it joins.
// The second launch is spawned directly on the copy's profile and environment, as a
// second double-click would be; it hands over to the running copy and exits.
// Windows stay hidden (launchApp keeps them off screen; the started copy has none).
// The server switch ("Let other computers connect") is turned off and on in the
// server copy's own Settings › General, as the person does there.
// A Local Network block (sub-phase 3, REQ-008) is the hook's `noRoute`: OpenSSH's
// "No route to host" to a declared address after a delay, read by the app's own
// classification. The joining copy selects the macOS or Linux classifier with
// CATE_E2E_CONNECT_PLATFORM so both variants run on either platform.
import { currentWorkspaceButton } from './fixtures/switcher-app'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Page } from 'playwright'
import { closeApp, seedTerminal, waitForFirstPaint } from './fixtures/electron-app'
import { readyTerminal } from './fixtures/workspace-cli-terminal'
import settingsText from '../src/shared/i18n/locales/en/settings.json'
import workspaceText from '../src/shared/i18n/locales/en/workspace.json'
import commonText from '../src/shared/i18n/locales/en/common.json'
import { SERVER_LABEL, card, chatRow, connectLoopback, fill, startConnect, text, trustIfAsked } from './fixtures/remote-connection'
import { openInNewWindow } from './fixtures/workspace-switch'
import { BRAND } from '../src/shared/brand'
import {
  test, expect, chooseQuitAndKeepRunning, launchAgain, openWorkspaceFolder, processAlive, processesNaming, windowCount,
} from './fixtures/server-pair'

/** A folder on the server copy's side with a saved chat and a file. */
function seedFolder(root: string): string {
  const folder = path.join(root, 'shared')
  mkdirSync(path.join(folder, BRAND.pinned.projectDirName), { recursive: true })
  writeFileSync(path.join(folder, BRAND.pinned.projectDirName, 'chats.json'), JSON.stringify({
    version: 1, chats: [{ id: 'chat-shared', title: 'Shared plan', createdAt: 1, updatedAt: 2 }],
  }))
  writeFileSync(path.join(folder, 'notes.txt'), 'seeded\n')
  return folder
}

/** A copy's back end processes: its runtime install's processes, bridges left out. */
const backEnds = (runtimeRoot: string) => processesNaming([runtimeRoot]).filter(proc => !proc.command.includes('--bridge')).map(proc => proc.pid).sort()
/** Bridges running the server copy's program: one per joined connection. */
const bridges = (runtimeRoot: string) => processesNaming([runtimeRoot]).filter(proc => proc.command.includes('--bridge'))

const names = (page: Page, dir: string, workspaceId?: string) =>
  page.evaluate(([d, id]) => window.electronAPI.fsReadDir(d, id).then(nodes => nodes.map(node => node.name).sort()), [dir, workspaceId] as const)
const rootOf = (page: Page, workspaceId: string) =>
  page.evaluate(id => window.__cateE2E!.workspaceList().find(item => item.id === id)!.rootPath, workspaceId)

test('T-E-23.2.26 the server pair runs two copies with separate user data and tears both down cleanly', async ({ serverPair }) => {
  const { server, joining } = serverPair

  await test.step('both copies run as separate apps on separate profiles', async () => {
    const userData = await Promise.all([server, joining].map(copy => copy.app.evaluate(({ app }) => app.getPath('userData'))))
    expect(userData).toEqual([server.userData, joining.userData])
    expect(userData[0]).not.toBe(userData[1])
    expect(server.pid).not.toBe(joining.pid)
    expect(processAlive(server.pid) && processAlive(joining.pid)).toBe(true)
    // Each window has loaded the app: its canvas is on the page.
    await expect(server.page.locator('[data-canvas-panel-id]').first()).toBeVisible()
    await expect(joining.page.locator('[data-canvas-panel-id]').first()).toBeVisible()
  })

  await test.step('each copy has its own serve folder and runtime install, and the joining copy knows the server\'s', async () => {
    const env = await Promise.all([server, joining].map(copy => copy.app.evaluate(() => ({
      serve: process.env.CATE_SERVE_ROOT, runtime: process.env.CATE_E2E_RUNTIME_ROOT, join: process.env.CATE_E2E_JOIN_SERVE_ROOT,
    }))))
    expect(env).toEqual([
      { serve: server.serveRoot, runtime: server.runtimeRoot, join: undefined },
      { serve: joining.serveRoot, runtime: joining.runtimeRoot, join: server.serveRoot },
    ])
    // Each copy's back end runs from its own install: the processes are visible by root.
    expect(processesNaming([server.runtimeRoot]).length).toBeGreaterThan(0)
    expect(processesNaming([joining.runtimeRoot]).length).toBeGreaterThan(0)
  })

  await test.step('closing the pair leaves no process and no temporary folder behind', async () => {
    await serverPair.close()
    expect(processAlive(server.pid)).toBe(false)
    expect(processAlive(joining.pid)).toBe(false)
    await expect.poll(() => processesNaming(serverPair.roots), { message: 'no process names a copy\'s folder' }).toEqual([])
    expect(serverPair.roots.filter(root => existsSync(root))).toEqual([])
  })
})

test('T-E-23.2.03 launching the windowless server copy again opens its window with the workspace, in the same process', async ({ serverCopy: server }) => {
  const workspace = path.join(server.root, 'workspace')

  await test.step('the server copy has a workspace open and is left with no window', async () => {
    await openWorkspaceFolder(server, workspace)
    await chooseQuitAndKeepRunning(server)
    await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
    await expect.poll(() => windowCount(server), { message: 'every window closes' }).toBe(0)
  })

  await test.step('a second launch hands over and exits; the running copy opens its window with the workspace', async () => {
    const reopened = server.app.waitForEvent('window')
    const second = await launchAgain(server)
    try {
      expect(await second.exited, 'the second launch exits at once, cleanly').toBe(0)
      const page = await reopened
      await waitForFirstPaint(page, '[data-canvas-panel-id]')
      await expect.poll(() => page.evaluate(() => (({ selectedWorkspaceId, workspaceList }) => workspaceList().find(ws => ws.id === selectedWorkspaceId())?.rootPath ?? null)(window.__cateE2E!)), { message: 'the window shows the workspace' }).toBe(workspace)
    } finally {
      second.kill()
    }
    expect(server.app.process().pid).toBe(server.pid)
    expect(processAlive(server.pid)).toBe(true)
    expect(await windowCount(server)).toBe(1)
  })
})

test('T-E-23.2.01 a joining copy joins the server copy: both show the same chats and files, and only the server copy runs a back end for them', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const { server, joining } = serverPair
  const folder = seedFolder(server.root)
  let joiningBackEnds: number[] = []
  let workspaceId = ''
  let serverWorkspaceId = ''
  let root = ''

  await test.step('the server copy has the folder open and lists its saved chat', async () => {
    await openWorkspaceFolder(server, folder)
    serverWorkspaceId = await server.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())
    await expect(chatRow(server.page, 'chat-shared')).toContainText('Shared plan', { timeout: 15_000 })
    joiningBackEnds = backEnds(joining.runtimeRoot)
    expect(joiningBackEnds.length, 'the joining copy runs its own back end for this computer').toBeGreaterThan(0)
  })

  await test.step('the joining copy connects to the folder on the server and lists the same chat and files', async () => {
    ({ workspaceId } = await connectLoopback(joining.page, folder))
    root = await rootOf(joining.page, workspaceId)
    await expect(chatRow(joining.page, 'chat-shared')).toContainText('Shared plan', { timeout: 15_000 })
    expect(await names(joining.page, root, workspaceId)).toEqual(await names(server.page, folder, serverWorkspaceId))
  })

  await test.step('a file the joining copy writes is in the server copy\'s folder', async () => {
    await joining.page.evaluate(([file, id]) => window.electronAPI.fsWriteFile(file, 'from the joining copy\n', id), [`${root}/from-joining.txt`, workspaceId] as const)
    await expect.poll(() => names(server.page, folder, serverWorkspaceId), { message: 'the server copy lists the new file' }).toContain('from-joining.txt')
    expect(readFileSync(path.join(folder, 'from-joining.txt'), 'utf8')).toBe('from the joining copy\n')
  })

  await test.step('one back end serves the folder: the joining copy started none, and reaches the server copy through one bridge', async () => {
    expect(backEnds(joining.runtimeRoot), 'no back end started for the joining copy').toEqual(joiningBackEnds)
    expect(processesNaming([folder]), 'no process runs for the folder itself').toEqual([])
    expect(bridges(server.runtimeRoot)).toHaveLength(1)
  })
})

test('T-E-23.2.02 Connect starts a server copy that is not running, with no window; the joining copy joins; it keeps running after the joining copy leaves', async ({ stoppedServerPair }) => {
  test.setTimeout(240_000)
  const { server, joining } = stoppedServerPair
  const folder = seedFolder(server.root)

  await test.step('the server copy is not running', async () => {
    expect(server.startedPid()).toBeNull()
    expect(existsSync(path.join(server.serveRoot, 'serve.json'))).toBe(false)
  })

  await test.step('Connect starts it, and the joining copy joins the folder', async () => {
    const connecting = startConnect(joining.page, folder)
    await joining.page.getByRole('button', { name: text.trust.trustAndOpen }).click({ timeout: 90_000 })
    const { workspaceId, ok } = await connecting
    expect(ok).toBe(true)
    await expect.poll(() => joining.page.evaluate(id => window.__cateE2E!.runtimePhase(id), workspaceId), { timeout: 90_000 }).toBe('connected')
    await expect(chatRow(joining.page, 'chat-shared')).toContainText('Shared plan', { timeout: 15_000 })
    expect(await names(joining.page, await rootOf(joining.page, workspaceId), workspaceId)).toContain('notes.txt')
  })

  const pid = server.startedPid()

  await test.step('the started copy serves with no window', async () => {
    expect(pid, 'the start script ran').not.toBeNull()
    expect(processAlive(pid!)).toBe(true)
    expect(JSON.parse(readFileSync(path.join(server.serveRoot, 'serve.json'), 'utf8')).pid).toBe(pid)
    expect(await server.windowCount()).toBe(0)
  })

  await test.step('the joining copy leaves; the server copy keeps running, still with no window', async () => {
    await closeApp(joining.app)
    await expect.poll(() => bridges(server.runtimeRoot).length, { message: 'the bridge ends with the joining copy' }).toBe(0)
    expect(processAlive(pid!)).toBe(true)
    expect(backEnds(server.runtimeRoot).length, 'its back end runs on').toBeGreaterThan(0)
    expect(existsSync(path.join(server.serveRoot, 'serve.json')), 'it still serves').toBe(true)
    expect(await server.windowCount()).toBe(0)
  })
})

test('T-E-23.2.04 when the server does not answer at all, the card says it may be asleep or turned off and retries go on, with no back end started; Retry then rejoins the server copy', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const { server, joining } = serverPair
  const folder = seedFolder(server.root)
  const { workspaceId, runtimeId } = await connectLoopback(joining.page, folder)
  const joiningBackEnds = backEnds(joining.runtimeRoot)
  const lock = card(joining.page, 'unreachable')

  await test.step('the connection drops and every attempt gets no answer: the may-be-asleep card', async () => {
    // Each attempt fails after 1.5 s, so "Trying now…" can be seen.
    expect(await joining.page.evaluate(id => window.electronAPI.runtimeE2eFault({ action: 'failNext', runtimeId: id, as: 'noAnswer', delayMs: 1_500 }), runtimeId)).toEqual({ ok: true })
    expect(await joining.page.evaluate(id => window.electronAPI.runtimeE2eFault({ action: 'drop', runtimeId: id }), runtimeId)).toEqual({ ok: true })
    await expect(lock).toBeVisible({ timeout: 15_000 })
    await expect(lock).toContainText(fill(text.card.unreachable))
    await expect(lock).toContainText(fill(text.card.asleepBody))
  })

  await test.step('retries go on: the card counts down, tries, and counts down again', async () => {
    await expect(lock).toContainText(/Next try in \d+ seconds?\./, { timeout: 15_000 })
    await expect(lock).toContainText(text.card.tryingNow, { timeout: 20_000 })
    await expect(lock).toContainText(/Next try in \d+ seconds?\./, { timeout: 15_000 })
    await expect(lock).toContainText(fill(text.card.asleepBody))
  })

  await test.step('no back end started for the joining copy, and none for the folder', async () => {
    expect(await joining.page.evaluate(id => window.__cateE2E!.runtimePhase(id), workspaceId)).toBe('unreachable')
    expect(backEnds(joining.runtimeRoot)).toEqual(joiningBackEnds)
    expect(processesNaming([folder])).toEqual([])
    expect(bridges(server.runtimeRoot), 'no attempt reached the server copy').toHaveLength(0)
  })

  await test.step('once the server answers again, Retry rejoins the same server copy through one bridge, well before the next scheduled try', async () => {
    // A fresh countdown after a failed try: the schedule's next try is that many seconds away.
    await expect(lock).toContainText(text.card.tryingNow, { timeout: 40_000 })
    await expect(lock).toContainText(/Next try in \d+ seconds?\./, { timeout: 15_000 })
    const nextTry = Number(/Next try in (\d+) seconds?\./.exec((await lock.textContent()) ?? '')?.[1] ?? 0)
    expect(nextTry, 'a countdown long enough to tell Retry from the schedule').toBeGreaterThanOrEqual(8)
    expect(await joining.page.evaluate(id => window.electronAPI.runtimeE2eFault({ action: 'clear', runtimeId: id }), runtimeId)).toEqual({ ok: true })
    await lock.getByRole('button', { name: text.card.retry }).click()
    // Joined before the scheduled try could run: only Retry could have joined it.
    await expect.poll(() => joining.page.evaluate(id => window.__cateE2E!.runtimePhase(id), workspaceId), { timeout: (nextTry - 3) * 1_000 }).toBe('connected')
    expect(bridges(server.runtimeRoot)).toHaveLength(1)
    expect(backEnds(joining.runtimeRoot)).toEqual(joiningBackEnds)
  })
})

test('T-E-23.2.05 the same folder joined by two of the server\'s addresses is one workspace in the list, with the same canvas; an address added in the Server section is checked and kept', {
  annotation: { type: 'requirement', description: 'REQ-004: When the user opens Add an address from the server workspace menu, the app shall keep another address that reaches the same server.' },
}, async ({ serverPair }) => {
  test.setTimeout(180_000)
  const { server, joining } = serverPair
  const folder = seedFolder(server.root)
  const connect = (target: string, page = joining.page) => page.evaluate(args => window.__cateE2E!.connectRemoteTarget(args), { target, remotePath: folder })
  const remoteWorkspaces = () => joining.page.evaluate(() => window.__cateE2E!.workspaceList().filter(ws => !ws.rootPath.startsWith('/')).map(ws => ws.id))
  const addresses = (id: string) => joining.page.evaluate(wsId => {
    const connection = window.__cateE2E!.workspaceConnection(wsId)
    return connection?.kind === 'server' ? (connection.addresses ?? []).map(a => `${a.user}@${a.host}`) : []
  }, id)
  let workspaceId = ''
  let editorId = ''

  await test.step('the joining copy joins the folder by 127.0.0.1 and opens a file on its canvas', async () => {
    await openWorkspaceFolder(server, folder)
    // The server copy opened (and trusted) the folder: the join asks nothing (REQ-026 AC5).
    const result = await trustIfAsked(joining.page, connect('e2e@127.0.0.1'))
    expect(result.ok).toBe(true)
    workspaceId = result.workspaceId
    await expect.poll(() => joining.page.evaluate(id => window.__cateE2E!.runtimePhase(id), workspaceId), { timeout: 30_000 }).toBe('connected')
    await expect.poll(() => addresses(workspaceId), { message: 'the join recorded the address that worked' }).toEqual(['e2e@127.0.0.1'])
    const root = await rootOf(joining.page, workspaceId)
    editorId = await joining.page.evaluate(file => window.__cateE2E!.openFile(file), `${root}/notes.txt`)
    await expect.poll(() => joining.page.evaluate(id => window.__cateE2E!.panelExists(id), editorId)).toBe(true)
  })

  await test.step('joining the same folder by localhost from another window shows that workspace: one in the list, its canvas still there, the new address first', async () => {
    const another = path.join(joining.root, 'another-folder')
    mkdirSync(another)
    const second = await openInNewWindow(joining.app, joining.page, another)
    expect((await trustIfAsked(second, connect('e2e@localhost', second))).ok).toBe(true)
    await expect.poll(remoteWorkspaces, { message: 'one workspace for the server and folder' }).toEqual([workspaceId])
    expect(await joining.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())).toBe(workspaceId)
    expect(await joining.page.evaluate(id => window.__cateE2E!.panelExists(id), editorId)).toBe(true)
    await expect.poll(() => addresses(workspaceId)).toEqual(['e2e@localhost', 'e2e@127.0.0.1'])
    await expect.poll(() => joining.page.evaluate(id => window.__cateE2E!.runtimePhase(id), workspaceId), { timeout: 30_000 }).toBe('connected')
  })

  await test.step('Add an address… in the Server section checks a third name reaches the same server and keeps it', async () => {
    await currentWorkspaceButton(joining.page).click({ button: 'right' })
    await joining.page.getByTestId('workspace-action-server-add-address').click()
    const dialog = joining.page.locator('[data-server-address-dialog]')
    await expect(dialog.locator('[data-server-address]')).toHaveText([/e2e@localhost\s*last worked/, 'e2e@127.0.0.1'])
    await dialog.getByPlaceholder(text.connect.targetPlaceholder).fill('e2e@cate-e2e-loopback')
    await dialog.getByRole('button', { name: text.actions.add }).click()
    await expect(dialog).toBeHidden({ timeout: 30_000 })
    expect(await addresses(workspaceId)).toEqual(['e2e@localhost', 'e2e@127.0.0.1', 'e2e@cate-e2e-loopback'])
    expect(await remoteWorkspaces()).toEqual([workspaceId])
  })
})

const linesIn = (file: string) => {
  try { return readFileSync(file, 'utf8').split('\n').filter(Boolean).length } catch { return 0 }
}

/** Set the server copy's "Let other computers connect" in its own Settings › General, as the person does there. */
async function setServerSwitch(page: Page, on: boolean): Promise<void> {
  await page.evaluate(() => window.__cateE2E!.openSettings({ screen: 'global', section: 'general' }))
  const toggle = page.getByRole('switch', { name: fill(settingsText.general.serve.label) })
  await expect(toggle).toHaveAttribute('aria-checked', String(!on))
  await toggle.click()
  await expect(toggle).toHaveAttribute('aria-checked', String(on))
  await page.evaluate(() => window.__cateE2E!.closeSettings())
}

test('T-E-23.2.28 the server copy turns off letting other computers connect: the joined copy shows the serving-off card with Retry only, Retry keeps it, the server copy\'s terminal runs on; turned on again, Retry joins the same workspace', async ({ serverPair }) => {
  test.setTimeout(180_000)
  const { server, joining } = serverPair
  const workspace = path.join(server.root, 'workspace')
  const ticks = path.join(server.root, 'ticks.txt')
  const lock = card(joining.page, 'servingOff')
  const phase = (id: string) => joining.page.evaluate(workspaceId => window.__cateE2E!.runtimePhase(workspaceId), id)
  const statusSeq = (id: string) => joining.page.evaluate(workspaceId => window.__cateE2E!.runtimeStatusSeq(workspaceId), id)
  let joined = { workspaceId: '', root: '' }

  await test.step('the server copy runs a command in a terminal; the joining copy joins the folder', async () => {
    await openWorkspaceFolder(server, workspace)
    const nodeId = await readyTerminal(server.page, seedTerminal, { x: 220, y: 220 })
    await server.page.evaluate(([id, file]) => window.__cateE2E!.writeTerminal(id, `while :; do date +%s >> '${file}'; sleep 0.3; done\r`), [nodeId, ticks] as const)
    await expect.poll(() => linesIn(ticks), { message: 'the command is writing' }).toBeGreaterThan(0)
    const { workspaceId } = await connectLoopback(joining.page, workspace)
    joined = { workspaceId, root: await rootOf(joining.page, workspaceId) }
    expect(await phase(workspaceId)).toBe('connected')
    // The first join brings the server copy's own sleep offer (REQ-011 AC1); answered, it stays out of the way.
    await server.page.getByRole('button', { name: 'Leave it as it is' }).click()
    await expect(server.page.getByRole('heading', { name: "Keep this computer awake when it's plugged in?" })).toHaveCount(0)
  })

  await test.step('the server copy turns the switch off in its Settings: the joined copy shows the serving-off card at once, Retry only', async () => {
    await setServerSwitch(server.page, false)
    await expect(lock).toBeVisible({ timeout: 15_000 })
    await expect(lock).toContainText(fill(text.card.servingOff))
    await expect(lock).toContainText(fill(text.card.servingOffBody))
    await expect(lock.getByRole('button')).toHaveText([text.card.retry])
    await expect(lock).not.toContainText(/Next try|Trying now/)
    await expect(joining.page.getByTestId('runtime-dot').and(joining.page.getByRole('button', { name: fill(workspaceText.runtimeDot.servingOff) }))).toBeVisible()
  })

  await test.step('no automatic retry, and Retry while it is still off keeps the card', async () => {
    const before = await statusSeq(joined.workspaceId)
    await lock.getByRole('button', { name: text.card.retry }).click()
    // The Retry's attempt has ended (main sent a newer status) and was refused: serving off again.
    await expect.poll(async () => (await statusSeq(joined.workspaceId)) > before && (await phase(joined.workspaceId)) === 'servingOff', { timeout: 30_000 }).toBe(true)
    await expect(lock).toBeVisible()
    await expect(lock).toContainText(fill(text.card.servingOff))
  })

  await test.step('the server copy\'s terminal is still running', async () => {
    const before = linesIn(ticks)
    await expect.poll(() => linesIn(ticks), { message: 'the command still writes' }).toBeGreaterThan(before)
  })

  await test.step('the server copy turns the switch on; Retry joins the same workspace', async () => {
    await setServerSwitch(server.page, true)
    // REQ-029 AC6: turning it on changes nothing on the joined copy until Retry.
    const held = await statusSeq(joined.workspaceId)
    for (let i = 0; i < 6; i++) {
      // eslint-disable-next-line playwright/no-wait-for-timeout -- proving nothing happens for a while needs a wait
      await joining.page.waitForTimeout(500)
      expect(await phase(joined.workspaceId)).toBe('servingOff')
      await expect(lock).toBeVisible()
    }
    expect(await statusSeq(joined.workspaceId)).toBe(held)
    await lock.getByRole('button', { name: text.card.retry }).click()
    await expect.poll(() => phase(joined.workspaceId), { timeout: 30_000 }).toBe('connected')
    await expect(lock).toBeHidden()
    expect(await rootOf(joining.page, joined.workspaceId)).toBe(joined.root)
    expect(await names(joining.page, joined.root, joined.workspaceId)).toEqual(await names(server.page, workspace, await server.page.evaluate(() => window.__cateE2E!.selectedWorkspaceId())))
  })
})

// ---------------------------------------------------------------------------
// Sub-phase 3 (Always-On Server Fixes), REQ-008: the "can't reach" wording says
// macOS blocked the connection, only when that is clear.
// ---------------------------------------------------------------------------

const PRIVATE_ALIAS = '192.168.77.20'
const TAILSCALE_ALIAS = '100.101.102.103'
const blocked = { body: fill(commonText.runtimeLock.localNetworkBlockedDarwin), button: commonText.runtimeLock.openLocalNetworkSettingsDarwin }

/** Every next attempt of the joined workspace fails as `fault` says, then the join drops. */
async function failEveryAttempt(page: Page, runtimeId: string, fault: { as: 'noRoute'; address: string; delayMs: number } | { as: 'noAnswer'; delayMs: number }): Promise<void> {
  await test.step(`every attempt fails (${fault.as}) and the join drops`, async () => {
    expect(await page.evaluate(([id, f]) => window.electronAPI.runtimeE2eFault({ action: 'failNext', runtimeId: id, ...f } as never), [runtimeId, fault] as const)).toEqual({ ok: true })
    expect(await page.evaluate(id => window.electronAPI.runtimeE2eFault({ action: 'drop', runtimeId: id }), runtimeId)).toEqual({ ok: true })
  }, { box: true })
}

test.describe('with the joining copy\'s connections judged as macOS\'s', () => {
  test.use({ joiningEnv: { CATE_E2E_CONNECT_PLATFORM: 'darwin' } })

  test('T-E-23.3.09 on macOS, an immediate "no route" to a home address shows the Local Network card, with the setting\'s button first and Retry', async ({ serverPair }) => {
    test.setTimeout(120_000)
    const { server, joining } = serverPair
    const { runtimeId } = await connectLoopback(joining.page, seedFolder(server.root))
    await failEveryAttempt(joining.page, runtimeId, { as: 'noRoute', address: PRIVATE_ALIAS, delayMs: 0 })
    const lock = card(joining.page, 'localNetworkBlocked')

    await test.step('the card names the block and the setting, its button first, then Retry; no reason row', async () => {
      await expect(lock).toBeVisible({ timeout: 15_000 })
      await expect(lock).toContainText(fill(text.card.unreachable))
      await expect(lock.locator('[data-card-explanation]')).toContainText(blocked.body)
      await expect(lock.getByRole('button')).toHaveText([blocked.button, text.card.retry])
      await expect(lock.locator('[data-card-reason]')).toHaveCount(0)
      await expect(lock.locator('[data-card-sleep-setting]')).toHaveCount(0)
    })

    await test.step('Open Local Network Settings asks for the pane and leaves the card as it was', async () => {
      await lock.getByRole('button', { name: blocked.button }).click()
      await expect.poll(() => joining.app.evaluate(() => (globalThis as { __cateE2E?: { localNetworkSettingsOpened?: number } }).__cateE2E?.localNetworkSettingsOpened ?? 0)).toBe(1)
      await expect(lock).toBeVisible()
    })
  })
})

test.describe('with the joining copy\'s connections judged as Linux\'s', () => {
  test.use({ joiningEnv: { CATE_E2E_CONNECT_PLATFORM: 'linux' } })

  test('T-E-23.3.09 on Linux, the same immediate "no route" shows today\'s may-be-asleep card, with no Local Network wording or button', async ({ serverPair }) => {
    test.setTimeout(120_000)
    const { server, joining } = serverPair
    const { runtimeId } = await connectLoopback(joining.page, seedFolder(server.root))
    await failEveryAttempt(joining.page, runtimeId, { as: 'noRoute', address: PRIVATE_ALIAS, delayMs: 0 })
    const lock = card(joining.page, 'unreachable')
    await expect(lock).toBeVisible({ timeout: 15_000 })
    await expect(lock).toContainText(fill(text.card.asleepBody))
    await expect(lock.locator('[data-card-sleep-setting]')).toBeVisible()
    await expect(card(joining.page, 'localNetworkBlocked')).toHaveCount(0)
    await expect(joining.page.getByRole('button', { name: blocked.button })).toHaveCount(0)
    await expect(lock).not.toContainText('Local Network')
  })
})

for (const unclear of [
  { name: 'a timeout to a home address', fault: { as: 'noAnswer' as const, delayMs: 1_500 } },
  { name: 'an immediate "no route" to a Tailscale address', fault: { as: 'noRoute' as const, address: TAILSCALE_ALIAS, delayMs: 0 } },
]) {
  test(`T-E-23.3.10 ${unclear.name} is not clear: today's may-be-asleep card with its sleep line, reason and countdown, and no Local Network wording`, async ({ serverPair }) => {
    test.setTimeout(120_000)
    const { server, joining } = serverPair
    const { runtimeId } = await connectLoopback(joining.page, seedFolder(server.root))
    await failEveryAttempt(joining.page, runtimeId, unclear.fault)
    const lock = card(joining.page, 'unreachable')
    await expect(lock).toBeVisible({ timeout: 15_000 })
    await expect(lock).toContainText(fill(text.card.asleepBody))
    await expect(lock.locator('[data-card-sleep-setting]')).toBeVisible()
    await expect(lock.locator('[data-card-reason]')).toBeVisible()
    await expect(lock.locator('[data-card-countdown]')).toContainText(/Next try in \d+ seconds?\.|Trying now/, { timeout: 15_000 })
    await expect(card(joining.page, 'localNetworkBlocked')).toHaveCount(0)
    await expect(lock).not.toContainText('Local Network')
    await expect(joining.page.getByRole('button', { name: blocked.button })).toHaveCount(0)
  })
}
