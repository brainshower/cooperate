// PPTX Presentations e2e fixture: one app with its own profile and a workspace
// folder holding the committed deck fixtures (fixtures/pptx/, made by
// make-pptx-fixtures.mjs) under `decks/`, and a terminal that runs the real
// `cooperate` CLI, which reaches the same cate.pptx.* methods the agent's tools use.

import { expect, test } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { closeApp, launchApp, seedTerminal } from './electron-app'
import { cate, readyTerminal, runInCateTerminal } from './workspace-cli-terminal'
import { openRemoteWorkspace } from './extensions'
import { makeTestTemp, testTempFolder } from '../../src/test/testTempFolder'

export const PPTX_FIXTURES = path.resolve(__dirname, 'pptx')

export interface PptxApp {
  electronApp: ElectronApplication
  page: Page
  workspace: string
  terminal: string
  /** The app's profile folder, so a restart can reopen the same app. */
  userData: string
}

const running: ElectronApplication[] = []
const folders: string[] = []

/** A folder of this machine for the test to use; removed by cleanupPptxApps, also when the test fails. */
export async function scratchFolder(prefix: string): Promise<string> {
  const folder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)))
  folders.push(folder)
  return folder
}

/** Close every app and remove every folder made by launchPptxApp; call from afterEach. */
export async function cleanupPptxApps(): Promise<void> {
  for (const app of running.splice(0)) await closeApp(app)
  for (const folder of folders.splice(0)) await fs.rm(folder, { recursive: true, force: true })
}

/** Launch an app whose workspace holds the named fixtures under `decks/`, with a ready terminal. */
export async function launchPptxApp(files: string[], options: { observeShell?: boolean; terminal?: boolean } = {}): Promise<PptxApp> {
  return test.step('launch the app on a workspace with decks', async () => {
    const workspace = await fs.realpath(makeTestTemp('pptx-'))
    const userData = await fs.mkdtemp(path.join(testTempFolder(), 'pptx-profile-'))
    folders.push(workspace, userData)
    await fs.mkdir(path.join(workspace, 'decks'))
    for (const file of files) await fs.copyFile(path.join(PPTX_FIXTURES, file), path.join(workspace, 'decks', file))
    const env: Record<string, string> = { PI_OFFLINE: '1', CATE_E2E_AUTH_FILE: '', ...(options.observeShell ? { CATE_E2E_SHELL_OBSERVE: '1' } : {}) }
    const { electronApp, mainWindow: page } = await launchApp({ userDataDir: userData, env })
    running.push(electronApp)
    await expect.poll(() => page.evaluate(() => window.electronAPI.runtimeLocalStatus()), { timeout: 60_000 }).toMatchObject({ phase: 'connected' })
    const opening = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), workspace)
    await page.getByRole('button', { name: 'Trust and open', exact: true }).click({ timeout: 10_000 }).catch(() => undefined)
    expect(await opening).toBe(true)
    const terminal = options.terminal === false ? '' : await readyTerminal(page, seedTerminal, { x: 900, y: 200 })
    return { electronApp, page, workspace, terminal, userData }
  }, { box: true })
}

/**
 * Quit the app the way a user does (answering any quit question with Quit), require a clean
 * exit, then relaunch it on the same profile and workspace, so what it saves on quit is read back.
 */
export async function restartPptxApp(app: PptxApp): Promise<PptxApp> {
  return test.step('quit and relaunch the app', async () => {
    const child = app.electronApp.process()
    const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)))
    await app.electronApp.evaluate(({ app: electronApp, dialog }) => {
      dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
      setTimeout(() => electronApp.quit(), 0)
    })
    expect(await exited, 'Cate must quit cleanly').toBe(0)
    running.splice(running.indexOf(app.electronApp), 1)
    const { electronApp, mainWindow: page } = await launchApp({ userDataDir: app.userData, env: { PI_OFFLINE: '1', CATE_E2E_AUTH_FILE: '' } })
    running.push(electronApp)
    await expect.poll(() => page.evaluate(() => window.electronAPI.runtimeLocalStatus()), { timeout: 60_000 }).toMatchObject({ phase: 'connected' })
    const opening = page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), app.workspace)
    await page.getByRole('button', { name: 'Trust and open', exact: true }).click({ timeout: 10_000 }).catch(() => undefined)
    expect(await opening).toBe(true)
    return { ...app, electronApp, page, terminal: '' }
  }, { box: true })
}

export interface RemoteDecks {
  page: Page
  /** The folder of this machine the remote workspace is on; its decks are under `decks/`. */
  host: string
  /** The workspace root as the app holds it (`cooperate-runtime://srv_…`). */
  rootPath: string
  /** A terminal of the remote workspace: its `cooperate` calls are that workspace's. */
  terminal: string
}

/**
 * Open a remote workspace (openRemoteWorkspace: the app's own connect path to a
 * `cooperate-runtime://` root with a runtime daemon of its own; only the transport is
 * not SSH) on a fresh folder holding the named fixtures under `decks/`, select it,
 * and give it a ready terminal. The folder is removed by cleanupPptxApps.
 */
export async function openRemoteDecks(app: PptxApp, files: string[], options: { terminal?: boolean } = {}): Promise<RemoteDecks> {
  return test.step('open a remote workspace with decks', async () => {
    const host = await fs.realpath(await fs.mkdtemp(path.join(testTempFolder(), 'pptx-remote-')))
    folders.push(host)
    await fs.mkdir(path.join(host, 'decks'))
    for (const file of files) await fs.copyFile(path.join(PPTX_FIXTURES, file), path.join(host, 'decks', file))
    const { rootPath } = await openRemoteWorkspace(app, host)
    const terminal = options.terminal === false ? '' : await readyTerminal(app.page, seedTerminal, { x: 900, y: 500 })
    return { page: app.page, host, rootPath, terminal }
  }, { box: true })
}

/** `cooperate pptx … --json`, parsed; the command must succeed. */
export async function pptxJson<T = Record<string, unknown>>(app: Pick<PptxApp, 'page' | 'terminal'>, ...args: string[]): Promise<T> {
  const result = await runInCateTerminal(app.page, app.terminal, cate('pptx', ...args, '--json'))
  expect(result.code, `${args.join(' ')}\n${result.output}`).toBe(0)
  return parseJson<T>(result.output)
}

/** A `cooperate pptx …` call that must fail: its exit code and output. */
export async function pptxRefused(app: PptxApp, ...args: string[]): Promise<{ code: number; output: string }> {
  const result = await runInCateTerminal(app.page, app.terminal, cate('pptx', ...args))
  expect(result.code, `${args.join(' ')}\n${result.output}`).not.toBe(0)
  return result
}

/** The JSON a command printed, whatever the shell wrapped around it. */
export function parseJson<T = Record<string, unknown>>(output: string): T {
  const start = output.search(/[{[]/)
  expect(start, output).toBeGreaterThanOrEqual(0)
  // A wide result wraps on the terminal's screen: the line breaks are the screen's, not the JSON's.
  return JSON.parse(output.slice(start).replace(/\n/g, '')) as T
}

/** Write a script file into the workspace for `cooperate pptx run`. */
export async function writeScript(app: PptxApp, name: string, source: string): Promise<string> {
  await fs.writeFile(path.join(app.workspace, name), source)
  return name
}

/** The shell actions main recorded instead of calling the OS (CATE_E2E_SHELL_OBSERVE). */
export async function shellActions(app: PptxApp): Promise<Array<{ action: string; path: string }>> {
  return app.electronApp.evaluate(() => (globalThis as { __cateE2EShellActions?: Array<{ action: string; path: string }> }).__cateE2EShellActions ?? [])
}
