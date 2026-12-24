// Server-pair E2E fixture (Always-On Server, phase 23 sub-phase 2, REQ-028 AC1; Test
// Plan §2.3): two built app copies on this machine, a server copy and a joining copy.
//
// Each copy owns one temporary root holding everything it writes:
//   <root>/user-data   its profile (CATE_E2E_USER_DATA)
//   <root>/home        its home folder (HOME; the per-user folder lands under it)
//   <root>/serve       its serve folder (CATE_SERVE_ROOT; join socket, info file, identity)
//   <root>/runtime     its own built-in runtime install (CATE_E2E_RUNTIME_ROOT), so the two
//                      copies never share a back end install
// The joining copy is also told where the server copy's serve folder is
// (CATE_E2E_JOIN_SERVE_ROOT), for the join channel built in later steps. Nothing here
// touches the real ~/.cooperate or the installed app's data (INV-13).
//
// Both copies are launched by `launchApp` (electron-app.ts), so their windows stay off
// screen and failure evidence is recorded for each. `serverCopy` starts the server copy
// alone, with the same folders. The helpers below drive the always-on server's own
// controls: the second quit, the windowless menu-bar item and a second launch. `close()` closes both apps and
// removes both roots; it is idempotent, so a test whose objective is the teardown can
// call it in its body while the fixture's own teardown still runs after a failure.
//
// `stoppedServerPair` is the pair with the server copy NOT running: only the joining
// copy is launched, told to start the server copy with a start script of the test's
// own (CATE_E2E_SERVE_START_CMD; never `open -a` or an installed app). The script
// starts the test build on the server copy's folders, windowless as the real start
// command does, in the background, with a DevTools port so the test can count the
// started copy's windows (it is not a Playwright launch). Teardown ends it by the
// process id the script recorded, then whatever still names its root, and removes
// its join socket folder if a killed copy left one.

import { test as base, expect } from '@playwright/test'
import type { ElectronApplication, Page } from 'playwright'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, rmdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import path from 'node:path'
import electronPath from 'electron'
import { appLaunchEnv, closeApp, launchApp, removeTempFolders } from './electron-app'
import { testTempFolder } from '../../src/test/testTempFolder'

const REPO_ROOT = path.resolve(__dirname, '..', '..')

export type PairRole = 'server' | 'joining'

export interface PairCopy {
  role: PairRole
  app: ElectronApplication
  page: Page
  /** The Electron main process. */
  pid: number
  /** The temporary folder that holds every folder below; removed by `close()`. */
  root: string
  userData: string
  home: string
  serveRoot: string
  runtimeRoot: string
  /** The environment this test gave the copy on top of the pair's own (`serverEnv` for the
   *  server copy); a relaunch keeps it. */
  env: Record<string, string>
}

export interface ServerPair {
  server: PairCopy
  joining: PairCopy
  /** Both copies' temporary roots. */
  roots: string[]
  /** Close both apps and remove both roots. Safe to call more than once. */
  close(): Promise<void>
  /** Quit the joining copy (cleanly, `quitCopy`) and start it again on the same folders (its profile is kept);
   *  `joining` is the new copy from then on, closed with the pair. */
  relaunchJoining(): Promise<PairCopy>
  /** Quit the server copy (cleanly, `quitCopy`) and start it again on the same folders (its profile
   *  is kept, so it restores its last session); `server` is the new copy from then on, closed with
   *  the pair. The joining copy is left as it is (its join drops). */
  relaunchServer(): Promise<PairCopy>
}

interface CopyFolders { root: string; userData: string; home: string; serveRoot: string; runtimeRoot: string }

function copyFolders(role: PairRole): CopyFolders {
  // The real path: macOS temp folders sit behind /var -> /private/var, and the app
  // reports real paths.
  const root = realpathSync(mkdtempSync(path.join(testTempFolder(), `pair-${role}-`)))
  const folders = {
    root,
    userData: path.join(root, 'user-data'),
    home: path.join(root, 'home'),
    serveRoot: path.join(root, 'serve'),
    runtimeRoot: path.join(root, 'runtime'),
  }
  for (const folder of [folders.userData, folders.home, folders.serveRoot, folders.runtimeRoot]) mkdirSync(folder)
  return folders
}

/** The join socket a copy serves on, from its info file (null when not serving). */
function servedSocket(serveRoot: string): string | null {
  try {
    return (JSON.parse(readFileSync(path.join(serveRoot, 'serve.json'), 'utf8')) as { socketPath?: string }).socketPath ?? null
  } catch { return null }
}

/** Remove a join socket a killed copy left behind, with its short folder outside the root. */
function removeLeftSocket(socketPath: string | null, root: string): void {
  if (!socketPath || socketPath.startsWith(root)) return
  rmSync(socketPath, { force: true })
  try { rmdirSync(path.dirname(socketPath)) } catch { /* not empty, or already gone */ }
}

/** Each copy's computer name (its `CATE_E2E_COMPUTER_NAME`). */
export const COMPUTER_NAMES: Record<PairRole, string> = { server: 'Server Copy', joining: 'Joining Copy' }

async function launchCopy(role: PairRole, folders: CopyFolders, env: Record<string, string> = {}): Promise<PairCopy> {
  const { electronApp: app, mainWindow: page } = await launchApp({
    userDataDir: folders.userData,
    homeDir: folders.home,
    runtimeRoot: folders.runtimeRoot,
    // A coding-agent terminal is a plain shell bound to its agent (no real agent CLI runs).
    // A computer that sleeps after 10 minutes, as the sleep setting's stub reports it
    // (never the real setting: under e2e it is always the stub).
    // Each copy is a computer with its own name (the control strip names the screen in
    // control so), never the real one: no `scutil` runs under e2e.
    env: { CATE_SERVE_ROOT: folders.serveRoot, CATE_E2E_AGENT_SHELL: '1', CATE_E2E_SLEEP_SETTING: '10', CATE_E2E_COMPUTER_NAME: COMPUTER_NAMES[role], ...env },
    // How the copy starts (REQ-020): a pair's env may carry CATE_E2E_START (`chooser`
    // for a copy that starts at the Workspace Chooser); unset, without it.
    ...(env.CATE_E2E_START ? { start: env.CATE_E2E_START } : {}),
  })
  const pid = app.process().pid
  if (pid === undefined) throw new Error(`the ${role} copy has no process id`)
  return { role, app, page, pid, ...folders, env }
}

/** Quit a copy the way a person does: any quit question (a running terminal, Warn before
 *  quit) answered Quit, then `app.quit()`, and require a clean exit (code 0), as
 *  browser-partitions.spec.ts `restart()` does; a kill would skip what the app saves on
 *  quit. `closeApp` then only finishes the copy's evidence (its app has exited). A copy
 *  the test has already quit (with this helper) is not quit again. */
export async function quitCopy(copy: PairCopy): Promise<void> {
  await base.step(`quit the ${copy.role} copy`, async () => {
    let child: ReturnType<ElectronApplication['process']>
    // Already quit and closed by this helper (its connection is gone): nothing left to do.
    try { child = copy.app.process() } catch { return }
    if (child.exitCode !== null || child.signalCode !== null) {
      expect(child.exitCode, `the ${copy.role} copy had quit cleanly`).toBe(0)
      await closeApp(copy.app)
      return
    }
    const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)))
    await copy.app.evaluate(({ app, dialog }) => {
      dialog.showMessageBox = (async () => ({ response: 0, checkboxChecked: false })) as typeof dialog.showMessageBox
      setTimeout(() => app.quit(), 0)
    })
    expect(await exited, `the ${copy.role} copy quits cleanly`).toBe(0)
    await closeApp(copy.app)
  }, { box: true })
}

/** Copies started again by `relaunchCopy` during a `serverCopy` test; the fixture closes them. */
const relaunched = new Set<PairCopy>()

/** Quit a `serverCopy` copy (cleanly, `quitCopy`) and start it again on the same folders
 *  (its profile is kept), as the person restarting the app does. The fixture closes the new copy. */
export async function relaunchCopy(copy: PairCopy): Promise<PairCopy> {
  await quitCopy(copy)
  const again = await launchCopy(copy.role, { root: copy.root, userData: copy.userData, home: copy.home, serveRoot: copy.serveRoot, runtimeRoot: copy.runtimeRoot }, copy.env)
  relaunched.add(again)
  return again
}

/** The server copy withholds extension mirroring (`serve.extensions`) from its hello, so it
 *  stands for an older server (Always-On Server REQ-030 AC11): the E2E-only withhold switch
 *  (`CATE_E2E_SERVE_WITHHOLD`, runtimeContract.ts). Without it a server copy offers mirroring,
 *  as a shipped server does (GAP-060). */
export const SERVE_WITHHOLD_EXTENSIONS_ENV: Record<string, string> = { CATE_E2E_SERVE_WITHHOLD: 'serve.extensions' }

/** The server copy's extension programs stop `ms` after their last panel closes, in place of
 *  30 s (the E2E-only `CATE_E2E_EXTENSION_GRACE_MS`, ExtensionServerManager.ts). */
export function extensionGraceEnv(ms: number): Record<string, string> {
  return { CATE_E2E_EXTENSION_GRACE_MS: String(ms) }
}

/** Start the server copy, then the joining copy. A failed start closes what started
 *  and removes both roots before the error propagates. `serverEnv` is added to the server
 *  copy's environment (e.g. `SERVE_WITHHOLD_EXTENSIONS_ENV`). */
export async function launchServerPair(options: { serverEnv?: Record<string, string>; joiningEnv?: Record<string, string> } = {}): Promise<ServerPair> {
  const serverFolders = copyFolders('server')
  const joiningFolders = copyFolders('joining')
  const roots = [serverFolders.root, joiningFolders.root]
  const started: PairCopy[] = []
  let closed = false
  const close = async () => {
    if (closed) return
    closed = true
    // Every copy is closed and both roots removed even when one close fails; a copy
    // killed on a failed close leaves its join socket, removed here too.
    const sockets = started.map(copy => [servedSocket(copy.serveRoot), copy.root] as const)
    try {
      const results = await Promise.allSettled(started.map(copy => closeApp(copy.app)))
      const failed = results.find((result): result is PromiseRejectedResult => result.status === 'rejected')
      if (failed) throw failed.reason
    } finally {
      for (const [socket, root] of sockets) removeLeftSocket(socket, root)
      removeTempFolders(...roots)
    }
  }
  const joiningEnv = { ...options.joiningEnv, CATE_E2E_JOIN_SERVE_ROOT: serverFolders.serveRoot }
  try {
    started.push(await launchCopy('server', serverFolders, options.serverEnv))
    started.push(await launchCopy('joining', joiningFolders, joiningEnv))
  } catch (error) {
    await close()
    throw error
  }
  const pair: ServerPair = { server: started[0], joining: started[1], roots, close,
    async relaunchJoining() {
      await quitCopy(pair.joining)
      const again = await launchCopy('joining', joiningFolders, joiningEnv)
      started[1] = again
      pair.joining = again
      return again
    },
    async relaunchServer() {
      await quitCopy(pair.server)
      const again = await launchCopy('server', serverFolders, options.serverEnv)
      started[0] = again
      pair.server = again
      return again
    },
  }
  return pair
}

/** A server copy the joining copy starts (`stoppedServerPair`). */
export interface StartableServer extends CopyFolders {
  /** The start script the joining copy runs (its CATE_E2E_SERVE_START_CMD). */
  startCommand: string
  /** The started copy's Electron main process (recorded by the start script), or null before it ran. */
  startedPid(): number | null
  /** The started copy's windows, counted by its DevTools endpoint (page targets). */
  windowCount(): Promise<number>
  /** End the started copy and everything naming its root. Safe to call more than once. */
  stop(): Promise<void>
}

export interface StoppedServerPair {
  server: StartableServer
  joining: PairCopy
  roots: string[]
  close(): Promise<void>
}

const shellWord = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      probe.close(() => typeof address === 'object' && address ? resolve(address.port) : reject(new Error('no free port')))
    })
  })
}

async function startableServer(folders: CopyFolders): Promise<StartableServer> {
  const port = await freePort()
  const pidFile = path.join(folders.root, 'started.pid')
  const script = path.join(folders.root, 'start.sh')
  const env = appLaunchEnv({ userDataDir: folders.userData, homeDir: folders.home, runtimeRoot: folders.runtimeRoot, env: { CATE_SERVE_ROOT: folders.serveRoot, CATE_E2E_SLEEP_SETTING: '10' } })
  const assignments = Object.entries(env).map(([key, value]) => shellWord(`${key}=${value}`)).join(' ')
  // As the real start command does: windowless, in the background, detached from the
  // joining copy's command (its output goes to a log file, not the joining copy).
  writeFileSync(script, [
    '#!/bin/sh',
    `cd ${shellWord(REPO_ROOT)} || exit 70`,
    `env -i ${assignments} ${shellWord(electronPath as unknown as string)} . --serve-windowless --remote-debugging-port=${port} </dev/null >>${shellWord(path.join(folders.root, 'started.log'))} 2>&1 &`,
    `echo $! > ${shellWord(pidFile)}`,
    '',
  ].join('\n'))
  const startedPid = () => existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8').trim()) || null : null
  let stopped = false
  return {
    ...folders,
    startCommand: `sh ${shellWord(script)}`,
    startedPid,
    async windowCount() {
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as Array<{ type: string }>
      return targets.filter(target => target.type === 'page').length
    },
    async stop() {
      if (stopped) return
      stopped = true
      const socketPath = servedSocket(folders.serveRoot)
      const pid = startedPid()
      if (pid !== null && processAlive(pid)) {
        process.kill(pid, 'SIGTERM')
        const deadline = Date.now() + 10_000
        while (processAlive(pid) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 200))
        if (processAlive(pid)) process.kill(pid, 'SIGKILL')
      }
      // Its back end and helpers: only processes naming this test's own temporary root.
      for (const left of processesNaming([folders.root])) {
        try { process.kill(left.pid, 'SIGKILL') } catch { /* already gone */ }
      }
      removeLeftSocket(socketPath, folders.root)
    },
  }
}

/** The joining copy alone, told to start the (not running) server copy with the
 *  test's start script. A failed start closes what started and removes both roots. */
export async function launchStoppedServerPair(): Promise<StoppedServerPair> {
  const serverFolders = copyFolders('server')
  const joiningFolders = copyFolders('joining')
  const roots = [serverFolders.root, joiningFolders.root]
  let joining: PairCopy | undefined
  let server: StartableServer | undefined
  let closed = false
  const close = async () => {
    if (closed) return
    closed = true
    try {
      if (joining) await closeApp(joining.app)
    } finally {
      try { await server?.stop() } finally { removeTempFolders(...roots) }
    }
  }
  try {
    server = await startableServer(serverFolders)
    joining = await launchCopy('joining', joiningFolders, { CATE_E2E_JOIN_SERVE_ROOT: serverFolders.serveRoot, CATE_E2E_SERVE_START_CMD: server.startCommand })
  } catch (error) {
    await close()
    throw error
  }
  return { server, joining, roots, close }
}

/** Running processes whose command line names any of `paths` (an app copy's Electron
 *  processes and its runtime back end all name a folder of its root). `ps` as on macOS
 *  and Linux; `-ww` so long command lines are not cut. */
export function processesNaming(paths: string[]): Array<{ pid: number; command: string }> {
  const out = execFileSync('ps', ['-A', '-ww', '-o', 'pid=,command='], { encoding: 'utf8' })
  return out.split('\n').flatMap(line => {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line)
    if (!match || Number(match[1]) === process.pid) return []
    return paths.some(p => match[2].includes(p)) ? [{ pid: Number(match[1]), command: match[2] }] : []
  })
}

/** True while a process with `pid` exists. */
export function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM' }
}

/** The app's own windows, counted in its main process (every window stays hidden in
 *  e2e, so "open" means existing). */
export function windowCount(copy: PairCopy): Promise<number> {
  return copy.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
}

/** Open `folder` (created here) as the copy's workspace, trusting it: the canvas is
 *  saved with its workspace folder, so a reopened window can show it again. */
export async function openWorkspaceFolder(copy: PairCopy, folder: string): Promise<void> {
  mkdirSync(folder, { recursive: true })
  const opened = copy.page.evaluate(root => window.__cateE2E!.setWorkspaceRoot(root), folder)
  const trustButton = copy.page.getByRole('button', { name: 'Trust and open' })
  await Promise.race([
    trustButton.waitFor({ state: 'visible' }).then(() => trustButton.click()),
    opened.then(() => undefined),
  ])
  if (!await opened) throw new Error(`the ${copy.role} copy did not open ${folder}`)
}

/** Choose Quit and Keep Server Running from the app menu, as the person does (the
 *  menu item's own click handler; no native menu is opened in e2e). */
export async function chooseQuitAndKeepRunning(copy: PairCopy): Promise<void> {
  await base.step('choose Quit and Keep Server Running in the app menu', async () => {
    await copy.app.evaluate(({ Menu }) => {
      const item = Menu.getApplicationMenu()?.getMenuItemById('quit-keep-running')
      if (!item) throw new Error('the app menu has no Quit and Keep Server Running item')
      item.click()
    })
  }, { box: true })
}

/** Click an item of the windowless menu-bar item through its e2e hook
 *  (`globalThis.__cateE2E.serverTray`; no real item is put in the menu bar). */
export async function clickServerTray(copy: PairCopy, id: 'server-tray-open' | 'server-tray-quit'): Promise<void> {
  await base.step(`click ${id} in the menu-bar item`, async () => {
    await copy.app.evaluate((_electron, itemId) => {
      const tray = (globalThis as { __cateE2E?: { serverTray?: { click(id: string): void } } }).__cateE2E?.serverTray
      if (!tray) throw new Error('the menu-bar item hook is missing')
      tray.click(itemId)
    }, id)
  }, { box: true })
}

/** The menu-bar item as the e2e hook reports it. */
export function serverTrayState(copy: PairCopy): Promise<{ visible: boolean; items: string[] }> {
  return copy.app.evaluate(() => {
    const tray = (globalThis as { __cateE2E?: { serverTray?: { visible(): boolean; items(): Array<{ id: string }> } } }).__cateE2E?.serverTray
    if (!tray) throw new Error('the menu-bar item hook is missing')
    return { visible: tray.visible(), items: tray.items().map(item => item.id) }
  })
}

/** Launch the app again on `copy`'s profile, with the same environment, the way a
 *  second double-click does. Spawned directly: it is expected to hand over and exit at
 *  once, which Playwright's launch would wait on forever. Resolves with its exit code;
 *  `kill()` ends it if it is still running (cleanup when the hand-over fails). */
export async function launchAgain(copy: PairCopy): Promise<{ pid: number | undefined; exited: Promise<number | null>; kill(): void }> {
  const env = await copy.app.evaluate(() => ({ ...process.env })) as Record<string, string>
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(electronPath as unknown as string, ['.'], { cwd: REPO_ROOT, env, stdio: 'ignore' })
  const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)))
  return { pid: child.pid, exited, kill: () => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL') } }
}

/** `test` with a `serverPair` fixture (the pair starts before the test and is closed,
 *  and its roots removed, after it, also when the test fails) and a `serverCopy`
 *  fixture: the server copy alone, for what needs no joining copy. The `serverEnv` option
 *  (`test.use({ serverEnv: extensionGraceEnv(2_000) })`) is
 *  added to the server copy's environment in both; none by default. The
 *  `joiningEnv` option is added to the joining copy's in `serverPair`. */
export const test = base.extend<{ serverEnv: Record<string, string>; joiningEnv: Record<string, string>; serverPair: ServerPair; serverCopy: PairCopy; stoppedServerPair: StoppedServerPair }>({
  serverEnv: [{}, { option: true }],
  // Added to the joining copy's environment in `serverPair` (for example
  // `CATE_E2E_CONNECT_PLATFORM: 'linux'`, the platform its connections are judged by).
  joiningEnv: [{}, { option: true }],
  serverPair: async ({ serverEnv, joiningEnv }, runFixture) => {
    const pair = await launchServerPair({ serverEnv, joiningEnv })
    await runFixture(pair)
    await pair.close()
  },
  // Playwright requires an object pattern for a fixture without dependencies.
  // eslint-disable-next-line no-empty-pattern
  stoppedServerPair: async ({}, runFixture) => {
    const pair = await launchStoppedServerPair()
    await runFixture(pair)
    await pair.close()
  },
  serverCopy: async ({ serverEnv }, runFixture) => {
    const folders = copyFolders('server')
    let copy: PairCopy | undefined
    let socket: string | null = null
    try {
      copy = await launchCopy('server', folders, serverEnv)
      await runFixture(copy)
    } finally {
      socket = servedSocket(folders.serveRoot)
      try {
        for (const again of relaunched) await closeApp(again.app)
        relaunched.clear()
        if (copy) await closeApp(copy.app)
      } finally {
        removeLeftSocket(socket, folders.root)
        removeTempFolders(folders.root)
      }
    }
  },
})

export { expect } from '@playwright/test'
