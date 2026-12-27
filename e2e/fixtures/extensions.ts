// Helpers for the extension specs (Extensions Test Plan §3): launch the app
// with a temp HOME, write a fixture extension's folder into `~/.cooperate/apps/`,
// install it the way an agent does (`extension add`, then the user's click on
// Install), reach into an extension panel's page, and press its controls with
// the real pointer.
//
// The manifests come from `src/shared/__fixtures__/declarations.ts`, the same
// ones the unit tests use; the panel files are in `e2e/fixtures/extensions/`.
import { expect, test } from '@playwright/test'
import type { ElectronApplication, Locator, Page } from 'playwright'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  BROKEN_MANIFEST, DASHBOARD_MANIFEST, DRAG_MANIFEST, INVALID_MANIFEST, NOTES_MANIFEST, NOTES_V2_MANIFEST, SERVER_MANIFEST, TRACKER_MANIFEST,
} from '../../src/shared/__fixtures__/declarations'
import en from '../../src/shared/i18n/locales/en/extensions.json'
import { applyBrandTokens, BRAND } from '../../src/shared/brand'
import { closeApp, launchApp, removeTempFolders } from './electron-app'
import { cate, readyActorTerminal, runCate, runInCateTerminal } from './workspace-cli-terminal'
import { focusPanel, openFauxGate } from './faux-pi'
import { makeTestTemp } from '../../src/test/testTempFolder'

export { en as extensionsText }

/** A page that uses the UI kit by its names (Test Plan T-I-003). Only the
 *  end-to-end specs need it, so its manifest is here. */
export const KIT_MANIFEST = {
  id: 'kit-fixture', name: 'Kit Fixture', icon: 'squares-four',
  whenToUse: 'A fixture whose page is drawn with the UI kit.',
  panels: [{ id: 'main', label: 'Kit Fixture' }],
  data: { itemKinds: { page: { label: 'page', plural: 'pages', actions: ['open'], single: true } } },
} as const

/** A page that reaches the host API only through the registry's global (Rename Test Plan T-E-20.1.04).
 *  Its main.jsx names the global with a brand token, filled when the fixture is written. */
export const HOST_GLOBAL_MANIFEST = {
  id: 'host-global-fixture', name: 'Host Global Fixture', icon: 'plug',
  whenToUse: 'A fixture whose page calls the host API by the registry\'s global.',
  panels: [{ id: 'main', label: 'Host Global Fixture' }],
  data: { itemKinds: { page: { label: 'page', plural: 'pages', actions: ['open'], single: true } } },
} as const

/** A page with a link box and an Open button, for `links.open` (Panel Links Test Plan §3). */
export const LINKS_MANIFEST = {
  id: 'links-fixture', name: 'Links Fixture', icon: 'link',
  whenToUse: 'A fixture whose page opens the links the user clicks.',
  panels: [{ id: 'main', label: 'Links Fixture' }],
  data: { itemKinds: { page: { label: 'page', plural: 'pages', actions: ['open'], single: true } } },
} as const

/** The server fixture as installed by the E2E specs: a program that serves its page and answers
 *  `/where`, `/api-check` and a WebSocket echo (`extensions/server-fixture/server.js`). Two
 *  variants of the one id (Always-On Server Test Plan §4.11): `a` (`server-fixture`) declares
 *  `storage` and `workspace.read`; `b` (`server-fixture-b`) declares no `cateApi`, and its files
 *  carry build marker `b`. Installed with `extension add` (origin `agent`), both get `storage`
 *  and `theme` free (`manifestOf`), so `workspace.read` (the page's Read button) is the scope
 *  that tells them apart. Variant `c` (`server-fixture-c`, Remote Works Like Local T-E-23.4.06)
 *  is `a` with build marker `c` and an Open link button that opens the link in its Link field
 *  (`links.open`). The unit tests' `SERVER_MANIFEST` is left as it is. */
export const SERVER_FIXTURE_A_MANIFEST = { ...SERVER_MANIFEST, cateApi: ['storage', 'workspace.read'] } as const
export const SERVER_FIXTURE_B_MANIFEST = SERVER_MANIFEST

/** Each fixture: its manifest and the folders under `e2e/fixtures/extensions/` its files come from (later ones win). */
const FIXTURES = {
  'notes-fixture': { manifest: NOTES_MANIFEST, files: ['notes-fixture'] },
  'notes-fixture-format-2': { manifest: NOTES_V2_MANIFEST, files: ['notes-fixture', 'notes-fixture-format-2'] },
  'tracker-fixture': { manifest: TRACKER_MANIFEST, files: ['tracker-fixture'] },
  'dashboard-fixture': { manifest: DASHBOARD_MANIFEST, files: ['dashboard-fixture'] },
  'broken-fixture': { manifest: BROKEN_MANIFEST, files: ['broken-fixture'] },
  'invalid-fixture': { manifest: INVALID_MANIFEST, files: ['invalid-fixture'] },
  'kit-fixture': { manifest: KIT_MANIFEST, files: ['kit-fixture'] },
  'server-fixture': { manifest: SERVER_FIXTURE_A_MANIFEST, files: ['server-fixture'] },
  'server-fixture-b': { manifest: SERVER_FIXTURE_B_MANIFEST, files: ['server-fixture', 'server-fixture-b'] },
  'server-fixture-c': { manifest: SERVER_FIXTURE_A_MANIFEST, files: ['server-fixture', 'server-fixture-c'] },
  'drag-fixture': { manifest: DRAG_MANIFEST, files: ['drag-fixture'] },
  'host-global-fixture': { manifest: HOST_GLOBAL_MANIFEST, files: ['host-global-fixture'] },
  'links-fixture': { manifest: LINKS_MANIFEST, files: ['links-fixture'] },
} as const
export type FixtureName = keyof typeof FIXTURES

const FIXTURE_FILES = path.join(__dirname, 'extensions')
export const REFERENCE_EXTENSION = path.resolve(__dirname, '..', '..', 'resources', 'skills', `${BRAND.pinned.skillPrefix}build-extension`, 'reference')

/** `~/.cooperate/apps/<id>` under the launched app's HOME. */
export function appFolder(home: string, id: string): string {
  return path.join(home, '.cooperate', 'apps', id)
}

/** Write a fixture extension's source folder into the app home and return it.
 *  The format-2 variant lands in the notes fixture's own folder, as a new
 *  version of the same extension does. */
export function writeFixtureExtension(home: string, name: FixtureName): string {
  const fixture = FIXTURES[name]
  const folder = appFolder(home, fixture.manifest.id)
  mkdirSync(folder, { recursive: true })
  for (const source of fixture.files) cpSync(path.join(FIXTURE_FILES, source), folder, { recursive: true })
  writeFileSync(path.join(folder, 'manifest.json'), `${JSON.stringify(fixture.manifest, null, 2)}\n`)
  fillBrandTokens(folder)
  return folder
}

/** A copy of the reference extension in the app home (installing writes the version into the folder it is given),
 *  with its brand tokens filled as seeding the skill fills them (its code names the host API global by a token). */
export function writeReferenceExtension(home: string): string {
  const folder = appFolder(home, 'reading-shelf')
  cpSync(REFERENCE_EXTENSION, folder, { recursive: true })
  fillBrandTokens(folder)
  return folder
}

/** Fill the brand tokens (`{{brand.pinned.*}}`) in an extension folder's text files, as seeding fills them. */
function fillBrandTokens(folder: string): void {
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.(jsx?|html|md|json|ya?ml)$/.test(entry.name)) continue
    const file = path.join(entry.parentPath, entry.name)
    const text = readFileSync(file, 'utf8')
    const filled = applyBrandTokens(text)
    if (filled !== text) writeFileSync(file, filled)
  }
}

export interface ExtensionFixture {
  app: ElectronApplication
  page: Page
  workspace: string
  userData: string
  home: string
  /** A terminal whose `cooperate` calls are an agent's (no chat). */
  terminal: string
  /** Quit the way a user does (quitCleanly: exit code 0) and launch again with the same HOME, profile and workspace. */
  relaunch(whileClosed?: () => void): Promise<void>
  close(): Promise<void>
}

/** The app with a temp HOME, profile and workspace, and one agent terminal. */
export async function launchExtensionFixture(options: { env?: Record<string, string> } = {}): Promise<ExtensionFixture> {
  const userData = makeTestTemp('ext-userdata-')
  const workspace = realpathSync(makeTestTemp('ext-workspace-'))
  const home = realpathSync(makeTestTemp('ext-home-'))
  const bin = path.join(workspace, '.e2e-bin')
  mkdirSync(bin)
  writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nexec /bin/sh -i\n')
  chmodSync(path.join(bin, 'claude'), 0o755)
  const env = { PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`, ZDOTDIR: '/tmp/emptyzdot', CATE_E2E_AGENT_SHELL: '1', PI_OFFLINE: '1', ...options.env }
  const fixture = { workspace, userData, home } as ExtensionFixture
  let terminals = 0

  async function start(first: boolean): Promise<void> {
    const { electronApp, mainWindow } = await launchApp({ userDataDir: userData, homeDir: home, env, ...(first ? {} : { firstPaint: '[data-app-sidebar="left"]' }) })
    fixture.app = electronApp
    fixture.page = mainWindow
    const page = mainWindow
    const native = await electronApp.browserWindow(page)
    await native.evaluate(win => win.setBounds({ width: 1600, height: 1000 }))
    await expect.poll(() => page.evaluate(() => window.electronAPI.runtimeLocalStatus()), { timeout: 60_000 }).toMatchObject({ phase: 'connected' })
    if (first) {
      const opened = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), workspace)
      await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 10_000 }).catch(() => undefined)
      expect(await opened).toBe(true)
    } else {
      await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 5_000 }).catch(() => undefined)
      await expect.poll(() => page.evaluate(root => window.__cateE2E!.workspaceList().some(item => item.rootPath === root), workspace), { timeout: 30_000 }).toBe(true)
      const restored = await page.evaluate(root => window.__cateE2E!.workspaceList().find(item => item.rootPath === root)!.id, workspace)
      await page.evaluate(id => window.__cateE2E!.selectWorkspace(id), restored)
      await openFauxGate(fixture)
    }
    fixture.terminal = await readyActorTerminal(page, { x: 80, y: 80 + terminals++ * 300 })
  }

  fixture.close = async () => {
    if (fixture.app) await closeApp(fixture.app)
    removeTempFolders(userData, workspace, home)
  }
  fixture.relaunch = async whileClosed => {
    await quitCleanly(fixture.app)
    whileClosed?.()
    await start(false)
  }
  try { await start(true) } catch (error) { await fixture.close(); throw error }
  return fixture
}

/**
 * Quit the way a user does and require a clean exit, so everything the app saves
 * on quit is saved. The fixture always has a running agent terminal, so the quit
 * asks first; the answer is Quit. (closeApp would kill a quit still waiting on
 * that question.)
 */
export async function quitCleanly(running: ElectronApplication): Promise<void> {
  await test.step('quit the app the way a user does', async () => {
    const child = running.process()
    const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)))
    await running.evaluate(({ app: electronApp, dialog }) => {
      dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
      setTimeout(() => electronApp.quit(), 0)
    })
    expect(await exited, 'the app must quit cleanly').toBe(0)
  }, { box: true })
}

/** The host name the app takes, in an e2e run, for a remote workspace on this machine (`E2E_LOOPBACK_HOST`, main/ipc/runtime.ts). */
export const REMOTE_LOOPBACK_HOST = 'cate-e2e-loopback'

/**
 * Open a remote workspace on `root` (a folder of this machine) in place of the
 * fixture's local one, which closes first (a window holds one workspace). The app connects to it as it connects to
 * an SSH host: the Connect form's own call, a `cooperate-runtime://` root, a runtime
 * daemon of its own, and every rule for a workspace that is not local. Only the
 * transport is not SSH: the daemon is a second process on this machine.
 * Returns the workspace's id and its root as the app holds it.
 */
export async function openRemoteWorkspace(f: Pick<ExtensionFixture, 'page'>, root: string): Promise<{ id: string; rootPath: string }> {
  const { page } = f
  const id = await page.evaluate(async () => {
    await window.__cateE2E!.closeWorkspace()
    return window.__cateE2E!.addWorkspace('Remote')
  })
  await page.evaluate(workspace => window.__cateE2E!.selectWorkspace(workspace), id)
  const connected = page.evaluate(spec => window.__cateE2E!.connectRemoteWorkspace(spec), { kind: 'server' as const, host: REMOTE_LOOPBACK_HOST, user: 'e2e', remotePath: root })
  await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 10_000 }).catch(() => undefined)
  expect(await connected).toBe(true)
  const rootPath = await page.evaluate(workspace => window.__cateE2E!.workspaceList().find(item => item.id === workspace)!.rootPath, id)
  expect(rootPath).toMatch(/^cooperate-runtime:\/\/srv_/)
  return { id, rootPath }
}

/** Another agent terminal (its own actor). */
export async function agentTerminal(f: ExtensionFixture, name?: string, at = { x: 80, y: 700 }): Promise<string> {
  const terminal = await readyActorTerminal(f.page, at)
  if (name) await runCate(f.page, terminal, 'agent', 'name', name)
  return terminal
}

/** `cate … --json` from a terminal, parsed. */
export async function cateJson<T = Record<string, unknown>>(f: ExtensionFixture, terminal: string, ...args: string[]): Promise<T> {
  const output = await runCate(f.page, terminal, ...args, '--json')
  return parseJson<T>(output)
}

/** The JSON a command printed, whatever the shell wrapped around it. */
export function parseJson<T = Record<string, unknown>>(output: string): T {
  const start = output.search(/[{[]/)
  expect(start, output).toBeGreaterThanOrEqual(0)
  // A wide result wraps on the terminal's screen: the line breaks are the screen's, not the JSON's.
  return JSON.parse(output.slice(start).replace(/\n/g, '')) as T
}

/** The refusal a `--json` call printed after its `cooperate: …` line. */
export function parseRefusal(output: string): Record<string, unknown> {
  const start = output.indexOf('{"ok":false')
  expect(start, output).toBeGreaterThanOrEqual(0)
  return JSON.parse(output.slice(start).replace(/\n/g, '')) as Record<string, unknown>
}

/** A `cooperate` call that must be refused: its exit code and what it printed. */
export function cateRun(f: ExtensionFixture, terminal: string, ...args: string[]): Promise<{ code: number; output: string }> {
  return runInCateTerminal(f.page, terminal, cate(...args))
}

export interface ExtensionListRow { id: string; name: string; version: number; source: string }
export async function extensionList(f: ExtensionFixture, terminal = f.terminal): Promise<ExtensionListRow[]> {
  return (await cateJson<{ extensions: ExtensionListRow[] }>(f, terminal, 'extension', 'list')).extensions
}

/** The Needs input row of a terminal agent's request to install or replace. */
export function installRequestRow(page: Page, requestId: string): Locator {
  return page.locator(`[data-install-approval-request="${requestId}"]`).first()
}

/**
 * Install (or replace) an extension from a terminal agent: `cooperate extension add`,
 * then the user's click on Install in the request under Needs input. Returns
 * what `extension add` answered.
 */
export async function installFromTerminal(f: ExtensionFixture, folder: string, terminal = f.terminal): Promise<{ status: string; newVersion: number; extension: { id: string; name: string }; requestId?: string }> {
  const added = await cateJson<{ status: string; newVersion: number; extension: { id: string; name: string }; requestId?: string }>(f, terminal, 'extension', 'add', folder)
  if (added.status !== 'pending') return added
  const row = installRequestRow(f.page, added.requestId!)
  await expect(row).toBeVisible({ timeout: 15_000 })
  await row.getByRole('button', { name: /^(Install|Replace)$/ }).click()
  await expect(row).toHaveCount(0, { timeout: 15_000 })
  await expect.poll(async () => (await extensionList(f, terminal)).find(row => row.id === added.extension.id)?.version, { timeout: 15_000 }).toBe(added.newVersion)
  return added
}

/** Write a fixture and install it from the fixture's terminal. */
export async function installFixture(f: ExtensionFixture, name: FixtureName): Promise<string> {
  const folder = writeFixtureExtension(f.home, name)
  await installFromTerminal(f, folder)
  return folder
}

/** The install card `extension_add` left in a chat. */
export function installCard(scope: Page | Locator, extensionId: string): Locator {
  return scope.locator(`[data-install-card="${extensionId}"]`)
}

/** Panel ids of every extension panel in the main window. */
export function extensionPanels(page: Page): Promise<string[]> {
  return page.evaluate(() => window.__cateE2E!.panelIdsOfType('extension'))
}

/** The frame the app draws around an extension panel. */
export function frame(page: Page, panelId: string): Locator {
  return page.locator(`[data-extension-frame="${panelId}"]`)
}

/** Run a script inside an extension panel's page (the webview's guest). */
export async function inPanel<T>(app: ElectronApplication, page: Page, panelId: string, script: string): Promise<T> {
  const id = await page.evaluate(panel => {
    const webview = document.querySelector(`[data-extension-frame="${panel}"] webview`) as (HTMLElement & { getWebContentsId(): number }) | null
    try { return webview?.getWebContentsId() ?? null } catch { return null }
  }, panelId)
  if (id === null) throw new Error(`extension panel ${panelId} has no page`)
  return app.evaluate(async ({ webContents }, { id, script }) => webContents.fromId(id)!.executeJavaScript(script, true), { id, script }) as Promise<T>
}

/** The data-* attributes of the fixture panel's root element (`data-panel`), or null before it drew. */
export function panelData(app: ElectronApplication, page: Page, panelId: string): Promise<Record<string, string> | null> {
  return inPanel<Record<string, string> | null>(app, page, panelId,
    '(() => { const root = document.querySelector("[data-panel]"); return root ? { ...root.dataset } : null })()').catch(() => null)
}

/** Wait until a fixture panel has loaded its data and drawn. */
export async function panelLoaded(app: ElectronApplication, page: Page, panelId: string): Promise<Record<string, string>> {
  await expect.poll(async () => (await panelData(app, page, panelId))?.loaded, { timeout: 30_000, message: `extension panel ${panelId} loaded` }).toBe('true')
  return (await panelData(app, page, panelId))!
}

/** Click an element of the panel's page by script (arrange only: a user's press is pressInPanel). */
export function clickInPanel(app: ElectronApplication, page: Page, panelId: string, selector: string): Promise<boolean> {
  return inPanel<boolean>(app, page, panelId, `(() => { const element = document.querySelector(${JSON.stringify(selector)}); if (!element) return false; element.click(); return true })()`)
}

export interface Point { x: number; y: number }

async function panelPointerTarget(f: ExtensionFixture, panelId: string, selector: string) {
  const box = await frame(f.page, panelId).locator('webview').boundingBox()
  expect(box, 'the panel is on the page').not.toBeNull()
  const at = await inPanel<Point & { width: number }>(f.app, f.page, panelId,
    `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: window.innerWidth } })()`)
  const scale = box!.width / at.width
  return { box: box!, position: { x: at.x * scale, y: at.y * scale } }
}

/** The centre of an element of a panel's page, on the app's page (where the pointer is). */
export async function centreOnPage(f: ExtensionFixture, panelId: string, selector: string): Promise<Point> {
  const { box, position } = await panelPointerTarget(f, panelId, selector)
  return { x: box.x + position.x, y: box.y + position.y }
}

/** The user presses an element of a canvas panel's page: the panel is focused, then the real pointer clicks it. */
export async function pressInPanel(f: ExtensionFixture, panelId: string, selector: string): Promise<void> {
  await test.step(`press ${selector} in the panel`, async () => {
    await focusPanel(f, panelId)
    const webview = frame(f.page, panelId).locator('webview')
    const { position } = await panelPointerTarget(f, panelId, selector)
    // The canvas can recenter a focused view. A locator click waits for the
    // webview to finish moving and to receive input at this point.
    await webview.click({ position })
  }, { box: true })
}

/** The user types `text` into a panel's page: real key events sent to its page's web contents
 *  (`sendInputEvent`, as the artifact specs type into a guest), so they pass the page's own
 *  listeners, its preload's included. Playwright's keyboard stops at the app's page. */
export async function typeInPanel(f: Pick<ExtensionFixture, 'app' | 'page'>, panelId: string, text: string): Promise<void> {
  await test.step(`type "${text}" in the panel`, async () => {
    const id = await f.page.evaluate(panel => (document.querySelector(`[data-extension-frame="${panel}"] webview`) as unknown as { getWebContentsId(): number }).getWebContentsId(), panelId)
    await f.app.evaluate(({ webContents }, { id, text }) => {
      const contents = webContents.fromId(id)!
      contents.focus()
      for (const key of text) {
        contents.sendInputEvent({ type: 'keyDown', keyCode: key })
        contents.sendInputEvent({ type: 'char', keyCode: key })
        contents.sendInputEvent({ type: 'keyUp', keyCode: key })
      }
    }, { id, text })
  }, { box: true })
}

/** The notes the notes fixture's panel lists: id, text and the fields it shows. */
export function panelNotes(app: ElectronApplication, page: Page, panelId: string): Promise<Array<{ id: string; text: string; color: string; due: string }>> {
  return inPanel(app, page, panelId,
    'Array.from(document.querySelectorAll("[data-note]")).map(note => ({ id: note.dataset.note, text: note.textContent, color: note.dataset.color, due: note.dataset.due }))')
}

/** The newly opened extension panel, once there is exactly one more than `before`. */
export async function newPanel(page: Page, before: string[], timeout = 30_000): Promise<string> {
  await expect.poll(() => extensionPanels(page), { timeout }).toHaveLength(before.length + 1)
  return (await extensionPanels(page)).find(id => !before.includes(id))!
}

export async function closePanels(page: Page, ...ids: string[]): Promise<void> {
  for (const id of ids) await page.evaluate(panel => window.__cateE2E!.closePanel(panel), id)
}

export const folderExists = (folder: string): boolean => existsSync(folder)

// ---------------------------------------------------------------------------
// The scripted agent (fixtures/faux-pi.ts): real Pi on the faux provider.
// ---------------------------------------------------------------------------

/** One step of a script: a real tool call, optionally with what the agent says before it. */
export type ScriptedStep = { name: string; args: Record<string, unknown>; say?: string }
export const script = (steps: ScriptedStep[]) => `SCRIPT:${JSON.stringify(steps)}`

/**
 * Makes the tool calls a prompt carries in `SCRIPT:[…]`, in order, then says
 * "done". A message with no script (the outcome of an approval, Ask the agent
 * to fix, a typed request) is answered with what the agent was given: the
 * message itself, and whether Build an extension mode's instruction was in
 * what the model received.
 */
export const EXTENSION_AGENT = `(context) => {
  const messages = context.messages
  const textOf = message => typeof message.content === 'string' ? message.content : (message.content ?? []).map(part => part.text ?? '').join('')
  let last = -1
  let scripted = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role !== 'user') continue
    // The model gets the action index and lifecycle notes alongside the human request.
    if (/^Extensions(?: changed)?:/.test(textOf(messages[i]))) continue
    if (last < 0) last = i
    if (/SCRIPT:\\[/.test(textOf(messages[i]))) { scripted = i; break }
  }
  // A script is carried through to its end, whatever the agent is told meanwhile.
  if (scripted >= 0) {
    const steps = JSON.parse(textOf(messages[scripted]).match(/SCRIPT:(\\[[\\s\\S]*\\])/)[1])
    const done = messages.slice(scripted + 1).filter(message => message.role === 'toolResult').length
    if (done < steps.length) {
      const step = steps[done]
      return fauxAssistantMessage([...(step.say ? [fauxText(step.say)] : []), fauxToolCall(step.name, step.args, { id: 'call-' + scripted + '-' + done })])
    }
    if (last === scripted) return fauxAssistantMessage('done')
  }
  const given = String(context.systemPrompt ?? '') + JSON.stringify(messages)
  return fauxAssistantMessage('HEARD: ' + textOf(messages[last] ?? {}).slice(0, 600) + ' [build mode ' + (given.includes('<build_extension_mode>') ? 'on' : 'off') + ']')
}`

/** Type a prompt into a chat's composer and send it. */
export async function send(surface: Locator, prompt: string): Promise<void> {
  const composer = surface.locator('textarea').first()
  await composer.fill(prompt)
  await composer.press('Enter')
}

/** The chat panel's messages, as the chat's store holds them. */
export function chatMessages(page: Page, chatId: string): Promise<Array<Record<string, any>>> {
  return page.evaluate(id => window.__cateE2E!.cateAgentChatMessages(id) as unknown as Array<Record<string, any>>, chatId)
}

/** The result of a chat's finished tool call, parsed; undefined until it finished. */
export async function toolResult(page: Page, chatId: string, name: string, nth = 0): Promise<Record<string, any> | undefined> {
  const calls = (await chatMessages(page, chatId)).filter(message => message.type === 'tool' && message.name === name && message.status !== 'running')
  const call = calls[nth]
  if (!call) return undefined
  const raw = call.result
  if (raw && typeof raw === 'object') return raw as Record<string, any>
  try { return JSON.parse(String(raw)) } catch { return { text: String(raw), status: call.status } }
}

/** The "done" the scripted agent says when a script's last call has returned: one per finished script. */
export function turnsDone(chat: Locator): Locator {
  return chat.locator('[data-message-role="assistant"] p').filter({ hasText: /^done$/ })
}
