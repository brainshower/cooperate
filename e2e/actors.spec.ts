// Actors — the persistent human actor, `cooperate agent list` with kind labels, observe-filtered listing and `cooperate agent status` without a hidden target — Phase 2.1, 2.3 (REQ-003, REQ-005, REQ-009, REQ-034, REQ-036)
// Test Plan: phase-2-actors-and-ownership §4.1, §4.3
// Each test launches its own app on a fresh profile. Agent terminals are bound coding-agent
// terminals running a fake `claude` from a workspace bin folder; `cooperate agent …` runs in
// them and their JSON output is read back base64-encoded from the terminal text.
// Capabilities, activity and targets are arranged through the harness seams of the plan's
// §3.2 (actorCapabilityRevoke, actorActivitySet, actorTargetSet). Each relaunch follows a
// clean quit (quitCleanly: the quit question answered Quit, app.quit(), exit code 0).

import { E2E_TIMEOUT_120000_MS, E2E_TIMEOUT_180000_MS, E2E_TIMEOUT_60000_MS } from './fixtures/timeouts'
import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import path from 'node:path'
import { closeApp, launchApp, seedTerminal } from './fixtures/electron-app'
import { makeTestTemp } from '../src/test/testTempFolder'

interface ActorFile {
  actors: Array<{ id: string; displayName: string; kind: 'agent' | 'human'; createdAt: string; endedAt?: string }>
  bindings: Array<{ sessionKey: string; actorId: string; createdAt: string }>
}

let app: ElectronApplication | undefined
const folders: string[] = []

test.afterEach(async () => {
  if (app) await closeApp(app)
  app = undefined
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

async function openWorkspace(page: Page, workspace: string): Promise<void> {
  const opened = page.evaluate((root) => window.__cateE2E!.setWorkspaceRoot(root), workspace)
  const trustButton = page.getByTestId('workspace-trust-open')
  await Promise.race([
    trustButton.waitFor({ state: 'visible' }).then(() => trustButton.click()),
    opened.then(() => undefined),
  ])
  expect(await opened).toBe(true)
}

async function runActorList(page: Page, nodeId: string): Promise<string[]> {
  const marker = `__CATE_ACTORS_LIST_${Date.now()}__`
  const command = process.platform === 'win32'
    ? `Write-Output '${marker}:start'; cooperate agent list; Write-Output "${marker}:$LASTEXITCODE"\r`
    : `printf '\n${marker}:start\n'; cooperate agent list; cate_status=$?; printf '\n${marker}:%s\n' "$cate_status"\r`
  expect(await page.evaluate(
    ({ id, data }) => window.__cateE2E!.writeTerminal(id, data),
    { id: nodeId, data: command },
  )).toBe(true)
  await expect.poll(
    () => page.evaluate((id) => window.__cateE2E!.terminalText(id), nodeId),
    { timeout: E2E_TIMEOUT_60000_MS },
  ).toContain(`${marker}:0`)
  const output = (await page.evaluate((id) => window.__cateE2E!.terminalText(id), nodeId)) ?? ''
  const framed = output.match(new RegExp(`^${marker}:start\\r?\\n([\\s\\S]*?)\\r?\\n${marker}:0$`, 'm'))?.[1]
  if (framed === undefined) throw new Error('The actor list did not appear between the terminal markers')
  return framed.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
}

async function runActorJson(page: Page, nodeId: string, command: string): Promise<unknown> {
  const marker = `__CATE_ACTOR_JSON_${Date.now()}__`
  const before = (await page.evaluate((id) => window.__cateE2E!.terminalText(id), nodeId)) ?? ''
  const shellCommand = `cate_json=$(${command} --json); cate_status=$?; printf '%s' "$cate_json" | base64 | tr -d '\\n'; printf '\n${marker}:%s\n' "$cate_status"\r`
  expect(await page.evaluate(
    ({ id, data }) => window.__cateE2E!.writeTerminal(id, data),
    { id: nodeId, data: shellCommand },
  )).toBe(true)
  await expect.poll(
    () => page.evaluate((id) => window.__cateE2E!.terminalText(id), nodeId),
    { timeout: E2E_TIMEOUT_60000_MS },
  ).toContain(`${marker}:0`)
  const after = (await page.evaluate((id) => window.__cateE2E!.terminalText(id), nodeId)) ?? ''
  const fresh = after.slice(before.length)
  const encoded = fresh.match(new RegExp(`([A-Za-z0-9+/=]+)\\r?\\n${marker}:0`))?.[1]
  if (!encoded) throw new Error(`No encoded actor JSON before ${marker}: ${fresh}`)
  return JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'))
}

/** Quit the way a user does — a running terminal makes Cate ask first, and the answer is
 *  Quit — and require a clean exit, so everything the app saves on quit is saved.
 *  (closeApp would kill a quit still waiting on that question.) */
async function quitCleanly(running: ElectronApplication): Promise<void> {
  await test.step('quit Cate the way a user does', async () => {
    const child = running.process()
    const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)))
    await running.evaluate(({ app: electronApp, dialog }) => {
      dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
      setTimeout(() => electronApp.quit(), 0)
    })
    expect(await exited, 'Cate must quit cleanly').toBe(0)
  }, { box: true })
}

async function createBoundAgentTerminals(page: Page): Promise<[string, string]> {
  const nodes = await page.evaluate(() => [
    window.__cateE2E!.createCodingAgentTerminal({ x: 480, y: 180 }),
    window.__cateE2E!.createCodingAgentTerminal({ x: 820, y: 180 }),
  ] as [string, string])
  for (const node of nodes) {
    await expect.poll(
      () => page.evaluate((id) => window.__cateE2E!.terminalPtyId(id), node),
      { timeout: E2E_TIMEOUT_60000_MS },
    ).not.toBeNull()
  }
  return nodes
}

test('T-E-2.3.01 revoking observe removes that actor from the callers list', {
  annotation: [
    { type: 'requirement', description: 'REQ-009: When an agent lists actors from its bound terminal, the app shall include a peer that the caller can observe.' },
    { type: 'requirement', description: 'REQ-034: When observe access to the peer is revoked, the app shall omit that peer from the next actor list for the bound caller.' },
  ],
}, async () => {
  test.setTimeout(E2E_TIMEOUT_180000_MS)
  const userData = makeTestTemp('cap-list-userdata-')
  const workspace = realpathSync(makeTestTemp('cap-list-workspace-'))
  folders.push(userData, workspace)
  const fakeBin = path.join(workspace, '.e2e-bin')
  mkdirSync(fakeBin)
  writeFileSync(path.join(fakeBin, 'claude'), '#!/bin/sh\nexec /bin/sh -i\n')
  chmodSync(path.join(fakeBin, 'claude'), 0o755)
  let page: Page
  ;({ electronApp: app, mainWindow: page } = await launchApp({
    userDataDir: userData,
    env: {
      PATH: `${fakeBin}${path.delimiter}${process.env.PATH ?? ''}`,
      CATE_E2E_PATH_PREPEND: fakeBin,
    },
  }))
  await expect.poll(() => page.evaluate(() => window.electronAPI.runtimeLocalStatus()), {
    timeout: E2E_TIMEOUT_60000_MS,
  }).toMatchObject({ phase: 'connected' })
  await openWorkspace(page, workspace)
  const [agentA, agentB] = await createBoundAgentTerminals(page)
  const actorA = await runActorJson(page, agentA, 'cooperate agent whoami') as { id: string }
  const actorB = await runActorJson(page, agentB, 'cooperate agent whoami') as { id: string }
  expect((await runActorJson(page, agentB, 'cooperate agent list') as Array<{ id: string }>).map((row) => row.id))
    .toContain(actorA.id)

  await page.evaluate(
    ({ holder, target }) => window.__cateE2E!.actorCapabilityRevoke(holder, 'observe', target),
    { holder: actorB.id, target: actorA.id },
  )
  const after = await runActorJson(page, agentB, 'cooperate agent list') as Array<{ id: string; isSelf?: boolean }>
  expect(after.map((row) => row.id)).not.toContain(actorA.id)
  expect(after).toContainEqual(expect.objectContaining({ id: actorB.id, isSelf: true }))
})

test('T-E-2.3.02 an observer sees an active actor\'s visible current target, and an authenticated target is omitted', {
  annotation: [
    { type: 'requirement', description: 'REQ-036: When the observer requests status for an actor targeting a visible browser, the app shall include the browser ID, display name and kind as the current target.' },
    { type: 'requirement', description: 'REQ-036: When the actor targets an authenticated browser hidden from the observer, the app shall omit the current target from the observer’s status response.' },
    { type: 'requirement', description: 'REQ-036: When the observer requests status for the running and active actor, the app shall report its lifecycle as running and its activity as active.' },
  ],
}, async () => {
  test.setTimeout(E2E_TIMEOUT_180000_MS)
  const userData = makeTestTemp('cap-status-userdata-')
  const workspace = realpathSync(makeTestTemp('cap-status-workspace-'))
  folders.push(userData, workspace)
  const fakeBin = path.join(workspace, '.e2e-bin')
  mkdirSync(fakeBin)
  writeFileSync(path.join(fakeBin, 'claude'), '#!/bin/sh\nexec /bin/sh -i\n')
  chmodSync(path.join(fakeBin, 'claude'), 0o755)
  let page: Page
  ;({ electronApp: app, mainWindow: page } = await launchApp({
    userDataDir: userData,
    env: {
      PATH: `${fakeBin}${path.delimiter}${process.env.PATH ?? ''}`,
      CATE_E2E_PATH_PREPEND: fakeBin,
    },
  }))
  await expect.poll(() => page.evaluate(() => window.electronAPI.runtimeLocalStatus()), {
    timeout: E2E_TIMEOUT_60000_MS,
  }).toMatchObject({ phase: 'connected' })
  await openWorkspace(page, workspace)
  const [agentA, agentB] = await createBoundAgentTerminals(page)
  const actorA = await runActorJson(page, agentA, 'cooperate agent whoami') as { id: string }
  await page.evaluate(actorId => window.__cateE2E!.actorActivitySet(actorId, 'active'), actorA.id)

  await test.step('a research browser agentA opened is reported to agentB as its current target', async () => {
    // A panel made with `cooperate panel create browser` is in the research jar, which agentB can see.
    const created = await runActorJson(page, agentA, 'cooperate panel create browser --name "Research target"') as { panelId: string }
    await page.evaluate(({ actorId, panelId }) => window.__cateE2E!.actorTargetSet(actorId, panelId), { actorId: actorA.id, panelId: created.panelId })
    expect(await runActorJson(page, agentB, `cooperate agent status ${actorA.id}`)).toStrictEqual({
      lifecycle: 'running',
      activity: 'active',
      currentTarget: { id: created.panelId, displayName: 'Research target', kind: 'browser' },
      parentActorId: null,
      workers: 0,
    })
  })

  await test.step('an authenticated browser as agentA\'s target is left out of agentB\'s status', async () => {
    // A browser the person opens is in the authenticated jar, hidden from agents.
    const authPanel = await page.evaluate(() => window.__cateE2E!.createBrowser({ x: 1120, y: 180 }, 'about:blank'))
    // Main must know the panel, or the status leaves it out for not finding it, not for hiding it.
    await expect.poll(() => page.evaluate(id => window.__cateE2E!.windowPanelRoutes().some(panel => panel.panelId === id), authPanel)).toBe(true)
    await page.evaluate(({ actorId, panelId }) => window.__cateE2E!.actorTargetSet(actorId, panelId), { actorId: actorA.id, panelId: authPanel })
    // REQ-028 / D-117 adds ancestry and worker counts; exact equality still excludes currentTarget.
    expect(await runActorJson(page, agentB, `cooperate agent status ${actorA.id}`)).toStrictEqual({
      lifecycle: 'running',
      activity: 'active',
      parentActorId: null,
      workers: 0,
    })
  })
})

test('T-E-2.1.01 first launch creates one persistent OS-named human actor and a relaunch after a clean quit preserves it', {
  annotation: [
    { type: 'requirement', description: 'REQ-005: When the app first launches with a fresh profile, the app shall create and store exactly one human actor named for the OS user.' },
    { type: 'requirement', description: 'REQ-005: When the app relaunches with the same profile after a clean quit, the app shall restore the same human actor as the current user.' },
  ],
}, async () => {
  test.setTimeout(E2E_TIMEOUT_120000_MS)
  const userData = makeTestTemp('actor-userdata-')
  folders.push(userData)
  let page: Page
  const human = { displayName: userInfo().username, kind: 'human' }
  ;({ electronApp: app, mainWindow: page } = await launchApp({ userDataDir: userData }))
  expect(await page.evaluate(() => window.electronAPI.actorList())).toMatchObject([{ ...human, isSelf: true }])
  await quitCleanly(app)
  app = undefined
  const first = JSON.parse(readFileSync(path.join(userData, 'actors.json'), 'utf8')) as ActorFile
  expect(first.actors).toHaveLength(1)
  expect(first.actors[0]).toMatchObject(human)

  ;({ electronApp: app, mainWindow: page } = await launchApp({ userDataDir: userData }))
  expect(await page.evaluate(() => window.electronAPI.actorList())).toMatchObject([{ ...human, isSelf: true }])
  await quitCleanly(app)
  app = undefined
  const second = JSON.parse(readFileSync(path.join(userData, 'actors.json'), 'utf8')) as ActorFile
  expect(second.actors).toStrictEqual(first.actors)
})

async function expectActorRoster(page: Page, terminal: string): Promise<string> {
  const rows = await runActorList(page, terminal)
  const humanRow = rows.find(row => row.startsWith(`${userInfo().username} (human)`))
  expect(rows).toHaveLength(3)
  expect(humanRow).toMatch(/\(human\)\s+human:\S+$/)
  expect(rows).toStrictEqual(expect.arrayContaining([
    humanRow,
    expect.stringMatching(/^Claude Code \(agent\)\s+agent:claude-code:\S+$/),
    expect.stringMatching(/^Agent \(agent\)\s+cate-agent:\S+$/),
  ]))
  return humanRow!
}

test('T-E-2.1.02 with a terminal Claude Code and an agent chat running, cooperate agent list shows exactly human, Claude Code and Agent, the same after a clean relaunch', {
  annotation: [
    { type: 'requirement', description: 'REQ-009: While a terminal Claude Code session and a built-in agent chat are active, the unbound terminal’s actor list shall show exactly the human, Claude Code and Agent.' },
    { type: 'requirement', description: 'REQ-003: When the terminal lists these actors, the CLI shall display each actor’s kind alongside its display name.' },
    { type: 'requirement', description: 'REQ-005: When the unbound terminal lists actors after a clean relaunch of the same profile, the app shall include the same human actor exactly once.' },
  ],
}, async () => {
  test.setTimeout(E2E_TIMEOUT_180000_MS)
  const userData = makeTestTemp('actor-userdata-')
  const workspace = realpathSync(makeTestTemp('actor-workspace-'))
  folders.push(userData, workspace)
  const fakeBin = path.join(workspace, '.e2e-bin')
  mkdirSync(fakeBin)
  const fakeClaude = path.join(fakeBin, 'claude')
  writeFileSync(fakeClaude, '#!/bin/sh\nwhile true; do sleep 60; done\n')
  chmodSync(fakeClaude, 0o755)
  let page: Page
  ;({ electronApp: app, mainWindow: page } = await launchApp({
    userDataDir: userData,
    env: { PATH: `${fakeBin}${path.delimiter}${process.env.PATH ?? ''}` },
  }))
  await expect.poll(
    () => page.evaluate(() => window.electronAPI.runtimeLocalStatus()),
    { timeout: E2E_TIMEOUT_60000_MS },
  ).toMatchObject({ phase: 'connected' })
  await openWorkspace(page, workspace)

  const firstHuman = await test.step('cooperate agent list in a plain terminal lists exactly the three kind-labelled actors', async () => {
    await page.evaluate(async () => {
      window.__cateE2E!.createCodingAgentTerminal({ x: 520, y: 200 })
      await window.__cateE2E!.createCateAgent({ x: 850, y: 200 })
    })
    await expect.poll(
      () => page.evaluate(() => window.electronAPI.actorList()),
      { timeout: E2E_TIMEOUT_60000_MS },
    ).toHaveLength(3)
    const terminal = await seedTerminal(page)
    await expect.poll(
      () => page.evaluate((id) => window.__cateE2E!.terminalPtyId(id), terminal),
      { timeout: E2E_TIMEOUT_60000_MS },
    ).not.toBeNull()

    const humanRow = await expectActorRoster(page, terminal)
    // Evidence for T-M-2.1.01: preserve the default-width terminal rendering
    // for a human to confirm the textual kind indicators are visually legible.
    await page.getByTestId(`canvas-node-${terminal}`).screenshot({
      path: test.info().outputPath('T-M-2.1.01-kind-indicators.png'),
    })
    return humanRow
  })

  await test.step('after a clean quit and a relaunch the same three actors are listed, none duplicated', async () => {
    // The terminals are still running, so Cate asks before quitting; the answer is Quit.
    await quitCleanly(app!)
    app = undefined
    ;({ electronApp: app, mainWindow: page } = await launchApp({
      userDataDir: userData,
      env: { PATH: `${fakeBin}${path.delimiter}${process.env.PATH ?? ''}` },
    }))
    await expect.poll(
      () => page.evaluate(() => window.electronAPI.runtimeLocalStatus()),
      { timeout: E2E_TIMEOUT_60000_MS },
    ).toMatchObject({ phase: 'connected' })
    await openWorkspace(page, workspace)
    await page.evaluate(async () => {
      window.__cateE2E!.createCodingAgentTerminal({ x: 520, y: 200 })
      await window.__cateE2E!.createCateAgent({ x: 850, y: 200 })
    })
    await expect.poll(() => page.evaluate(() => window.electronAPI.actorList()), {
      timeout: E2E_TIMEOUT_60000_MS,
    }).toHaveLength(3)
    const terminal = await seedTerminal(page)
    await expect.poll(() => page.evaluate(id => window.__cateE2E!.terminalPtyId(id), terminal), {
      timeout: E2E_TIMEOUT_60000_MS,
    }).not.toBeNull()
    expect(await expectActorRoster(page, terminal)).toBe(firstHuman)
  })
})
