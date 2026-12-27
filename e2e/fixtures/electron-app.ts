// E2E fixture: launch the built Electron app with an isolated userData dir,
// home folder and runtime root.
//
// Each spec calls `launchApp()` in beforeEach. CATE_E2E=1 causes:
//   - main process to point app.setPath('userData', tmpdir)
//   - renderer to install window.__cateE2E (see src/renderer/lib/e2eHarness.ts)
//
// The app never sees the real home folder (INV-06): every launch gets its own
// temporary HOME, so the per-user folder, ~/.claude/skills, shell rc files and
// the local daemon installs all land in throwaway folders. See isolatedEnv().

import { settleCamera } from './camera'
import { expect, test } from '@playwright/test'
import { _electron as electron, type ElectronApplication, type Page } from 'playwright'
import path from 'node:path'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { buildSync } from 'esbuild'
import { startTelemetry } from './telemetry'
import { BRAND } from '../../src/shared/brand'
import { ENV_NAMES } from '../../src/shared/processEnvNames'
import { makeTestTemp } from '../../src/test/testTempFolder'

export interface LaunchResult {
  electronApp: ElectronApplication
  mainWindow: Page
}

const REPO_ROOT = path.resolve(__dirname, '..', '..')
let cateCliBin: string | null = null

export function currentCateCliBin(): string {
  if (cateCliBin) return cateCliBin
  const root = realpathSync(makeTestTemp('e2e-cli-'))
  const cli = path.join(root, 'cli.cjs')
  buildSync({
    entryPoints: [path.join(REPO_ROOT, 'src', 'cli', 'workspaceCli.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: [path.join(REPO_ROOT, 'scripts', 'harness-journal.mjs')],
    outfile: cli,
  })
  const bin = path.join(root, 'bin')
  mkdirSync(bin)
  // Named like the shipped launchers: the registry's command name.
  const launcher = path.join(bin, BRAND.pinned.cliCommand)
  writeFileSync(launcher, `#!/bin/sh\nexec "${process.execPath}" "${cli}" "$@"\n`)
  chmodSync(launcher, 0o755)
  writeFileSync(path.join(bin, `${BRAND.pinned.cliCommand}.cmd`), `@echo off\r\n"${process.execPath}" "${cli}" %*\r\n`)
  cateCliBin = bin
  return bin
}

/** Non-`*_API_KEY` variables through which pi-ai discovers a real provider. */
const HOST_PROVIDER_CREDENTIALS = new Set([
  'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_OAUTH_TOKEN', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_PROFILE',
  'AWS_BEARER_TOKEN_BEDROCK', 'AWS_WEB_IDENTITY_TOKEN_FILE', 'AWS_CONTAINER_CREDENTIALS_FULL_URI',
  'AWS_CONTAINER_CREDENTIALS_RELATIVE_URI', 'COPILOT_GITHUB_TOKEN', 'GOOGLE_APPLICATION_CREDENTIALS', 'HF_TOKEN',
])

function localRuntimeEnv(): Record<string, string> {
  const version = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')).version
  const tarballName = `cooperate-runtime-${version}-${process.platform}-${process.arch}.tgz`
  const roots = [REPO_ROOT, path.resolve(REPO_ROOT, '..', '..', '..')]
  const tarball = roots
    .map((root) => path.join(root, 'dist-runtime', tarballName))
    .find(existsSync)
  const bundle = path.join(REPO_ROOT, 'dist-runtime', 'runtime.cjs')
  // Without a runtime tarball no terminal can be seeded, so every CLI-dependent
  // spec would fail 60s later with "The runtime isn't connected on this host
  // yet". Name the real precondition instead.
  if (!tarball && !process.env.CATE_E2E_RUNTIME_TARBALL)
    throw new Error(
      `E2E precondition missing: dist-runtime/${tarballName} was not found. ` +
        'Run `npm run runtime:tarball` (part of `npm run setup`) first. ' +
        'CATE_E2E_RUNTIME_TARBALL=<path> overrides the location.',
    )
  return {
    CATE_E2E_CATE_BIN: currentCateCliBin(),
    ...(tarball ? { CATE_E2E_RUNTIME_TARBALL: tarball } : {}),
    ...(existsSync(bundle) ? { CATE_E2E_RUNTIME_BUNDLE: bundle } : {}),
  }
}

// --- Home folder and runtime root isolation (INV-06) -----------------------
// HOME is per launch. A relaunch with the same userDataDir (a restart case) gets
// the same home back, so what the first launch installed under it is still there.
// The runtime root is per test run: extracting the daemon tarball costs ~3.6 s
// and 266 MB, so the launches of one run share one temporary root (they all
// install the same tarball, i.e. the same content-keyed install folder).
const homesByUserData = new Map<string, string>()
const createdFolders: string[] = []
let runRuntimeRoot: string | null = null

function tempFolder(prefix: string): string {
  // The real path: macOS temp folders sit behind the /var -> /private/var link, and the
  // app and its shells report real paths, so a linked HOME would never shorten to ~.
  const folder = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)))
  if (createdFolders.length === 0) {
    process.once('exit', () => {
      for (const created of createdFolders) {
        try { rmSync(created, { recursive: true, force: true }) } catch { /* best effort at exit */ }
      }
    })
  }
  createdFolders.push(folder)
  return folder
}

function launchHome(userDataDir: string | undefined): string {
  if (!userDataDir) return tempFolder('cate-e2e-home-')
  const key = path.resolve(userDataDir)
  let home = homesByUserData.get(key)
  if (!home) { home = tempFolder('cate-e2e-home-'); homesByUserData.set(key, home) }
  return home
}

function runtimeRoot(): string {
  // One root for the whole run, made by the global setup (runtime-root.setup.ts), so a
  // worker that replaces a failed one finds the runtime already installed; a launcher
  // used outside a Playwright run makes its own.
  runRuntimeRoot ??= process.env.CATE_E2E_RUN_RUNTIME_ROOT || tempFolder('cate-e2e-runtime-')
  return runRuntimeRoot
}

/** While the built-in runtime installs or connects, the canvas sits under a blurred
 *  loading cover that swallows clicks and drags. The first launch in a fresh runtime
 *  root takes a few seconds; later launches are connected at once. Waits, never fails:
 *  a spec about a runtime that does not come up checks that state itself. */
async function waitForLocalRuntime(page: Page): Promise<void> {
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline) {
    const phase = await page.evaluate(async () => {
      const status = await window.electronAPI.runtimeLocalStatus()
      // On restore, the renderer can still show its loading cover after main connects.
      return document.querySelector('[data-testid="local-runtime-loading"]') ? null : status?.phase ?? null
    }).catch(() => 'unknown')
    if (phase !== null && phase !== 'installing' && phase !== 'connecting') return
    await new Promise(resolve => setTimeout(resolve, 250))
  }
}

/** Point every home-folder variable of the child at its own folders. Variables
 *  that would steer the app or its shells back into the real home are dropped. */
function isolateHome(env: Record<string, string>, home: string, ownRuntimeRoot?: string): void {
  for (const key of ['ZDOTDIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME', ENV_NAMES.EXTENSIONS_ROOT, ENV_NAMES.MCP_CONFIG]) {
    delete env[key]
  }
  env.HOME = home
  env.CATE_E2E_JOURNAL_HOME = home
  if (process.platform === 'win32') {
    env.USERPROFILE = home
    env.HOMEDRIVE = path.parse(home).root.replace(/[\\/]$/, '')
    env.HOMEPATH = home.slice(env.HOMEDRIVE.length)
  }
  env.CATE_E2E_RUNTIME_ROOT = ownRuntimeRoot ?? runtimeRoot()
}

/** The opt-in real-focus tier (`npm run test:e2e:focus`). */
const REAL_FOCUS = process.env.E2E_REAL_FOCUS === '1'
/** Runs that may put windows on screen: the real-focus tier and the perf / profile
 *  lanes, which measure rendering on screen. Every other run keeps the screen free. */
const SCREEN_LANE = REAL_FOCUS || process.env.E2E_INCLUDE_PERF === '1' || process.env.E2E_INCLUDE_PROFILE === '1'

/** The suite runs on a machine someone is using. The app keeps its windows hidden
 *  under CATE_E2E (src/main/windows/reveal.ts); this makes it impossible for anything
 *  else — a spec, a fixture or an app path that calls show() directly — to put a window
 *  on screen or bring the app in front: showing and app activation become no-ops. */
async function keepOffScreen(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ app: electronApp, BrowserWindow }) => {
    for (let proto = BrowserWindow.prototype; proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
      for (const name of ['show', 'showInactive'] as const) {
        if (Object.prototype.hasOwnProperty.call(proto, name)) (proto as unknown as Record<string, () => void>)[name] = () => {}
      }
    }
    electronApp.focus = () => {}
    electronApp.show = () => {}
  })
}

/** Make the hidden window behind `page` the focused one, the way the app checks: its
 *  isFocused() is true and every other window's false (getFocusedWindow, menu
 *  commands, notification deferral), its `focus` event fires (main's last-focused
 *  record), and its page has CDP focus. Nothing appears on screen. Real OS focus
 *  (`webContents.getFocusedWebContents()`) needs `takeRealFocus` and the @focus tier. */
export async function focusHiddenWindow(app: ElectronApplication, page: Page): Promise<void> {
  await page.bringToFront()
  const native = await app.browserWindow(page)
  try {
    const id = await native.evaluate(win => win.id)
    await app.evaluate(({ app: electronApp, BrowserWindow }, targetId) => {
      for (const win of BrowserWindow.getAllWindows()) {
        const focused = win.id === targetId
        ;(win as unknown as { isFocused: () => boolean }).isFocused = () => focused
      }
      const target = BrowserWindow.fromId(targetId)
      if (!target) return
      target.webContents.focus()
      target.emit('focus')
      electronApp.emit('browser-window-focus', {}, target)
    }, id)
  } finally { await native.dispose() }
}

/** Real OS focus for the window behind `page`. It brings the app in front of whatever
 *  the person at the machine is using, so only tests tagged `@focus` may call it, and
 *  that tier runs only on request (`npm run test:e2e:focus`). */
export async function takeRealFocus(app: ElectronApplication, page: Page): Promise<void> {
  if (!REAL_FOCUS) throw new Error('takeRealFocus takes the screen: tag the test @focus and run it with npm run test:e2e:focus (E2E_REAL_FOCUS=1)')
  // Drop any simulated focus (focusHiddenWindow), so the check below reads the OS.
  await app.evaluate(({ BrowserWindow }) => {
    for (const win of BrowserWindow.getAllWindows()) delete (win as unknown as { isFocused?: unknown }).isFocused
  })
  const native = await app.browserWindow(page)
  try {
    await native.evaluate(win => { win.show(); win.focus() })
    await expect.poll(() => native.evaluate(win => win.isFocused()), { message: 'the window must hold real OS focus' }).toBe(true)
  } finally { await native.dispose() }
}

/** The environment `launchApp` starts the app with (also for a copy started some
 *  other way, such as the server copy a joining copy starts: server-pair.ts). */
/** How a test copy starts (Remote Works Like Local REQ-020, src/main/launchOptions.ts).
 *  Unset: without the chooser — the copy reopens what its profile saved and, with
 *  nothing saved, opens a fresh temporary folder (named `Workspace`) as its
 *  workspace. `'chooser'`: at the Workspace Chooser, as a real launch. A path: that
 *  folder instead of a fresh one. */
export type StartOption = 'chooser' | string

export function appLaunchEnv(opts: { perf?: boolean; visible?: boolean; chromiumArgs?: string[]; env?: Record<string, string>; userDataDir?: string; homeDir?: string; runtimeRoot?: string; start?: StartOption } = {}): Record<string, string> {
  const env: Record<string, string> = {
    ...process.env as Record<string, string>,
    CATE_E2E: '1',
    NODE_ENV: 'production',
    ...localRuntimeEnv(),
    // Activate the resource profiler (main getAppMetrics sampler + counters,
    // renderer FPS/long-task/render counters, window.__catePerf) for the
    // perf-stress spec. Harmless no-op for other specs that don't set it.
    CATE_PERF: opts.perf ? '1' : '0',
    CATE_PERF_VISIBLE: opts.visible ? '1' : '0',
    CATE_E2E_CHROMIUM_ARGS: JSON.stringify(opts.chromiumArgs ?? []),
    // The scripted provider (fixtures/faux-pi.ts) is safe to restart; let idle chats sleep with it loaded.
    CATE_E2E_SLEEP_EXTENSIONS: 'header-faux.ts',
    ...(opts.userDataDir ? { CATE_E2E_USER_DATA: opts.userDataDir } : {}),
    ...opts.env,
  }
  // The start option is the launch's alone, never inherited from the shell.
  delete env.CATE_E2E_START
  if (opts.start) env.CATE_E2E_START = opts.start
  // Playwright forces colored reporter output while some hosts also export
  // NO_COLOR. Passing both into a real terminal makes every bundled Node CLI
  // print a warning before its own stdout, which is not a Cate behavior.
  delete env.NO_COLOR
  // Some Node-hosted automation environments export this for helper scripts.
  // Electron must launch in browser mode for Playwright's debugging transport.
  delete env.ELECTRON_RUN_AS_NODE
  // Applied after opts.env: no spec can hand the app the real home by accident.
  const home = opts.homeDir ?? launchHome(opts.userDataDir)
  isolateHome(env, home, opts.runtimeRoot)
  // The serve folder (join socket, info file, server identity) is never the real one
  // (Always-On Server INV-13): per launch under its home unless the spec names one.
  env.CATE_SERVE_ROOT = opts.env?.CATE_SERVE_ROOT ?? path.join(home, 'serve')
  // Host provider credentials (e.g. ANTHROPIC_API_KEY exported by the shell)
  // put real models in the catalog, so a faux default falls back to a live
  // provider and scripted turns never settle. Specs opt in through opts.env.
  for (const key of Object.keys(env)) {
    if (opts.env?.[key] === undefined && (/_API_KEY$/.test(key) || HOST_PROVIDER_CREDENTIALS.has(key))) delete env[key]
  }
  return env
}

/** The secure-storage stand-in (`secure-storage-stand-in.cjs`), loaded into every copy. */
export const SECURE_STORAGE_STAND_IN = path.join(__dirname, 'secure-storage-stand-in.cjs')

export async function launchApp(opts: {
  chromiumArgs?: string[]
  perf?: boolean
  visible?: boolean
  env?: Record<string, string>
  userDataDir?: string
  /** What must be on screen before the launch counts as done. Default: a
   *  canvas. A restored tabs-only workspace has none, so pass another selector. */
  firstPaint?: string
  /** Use this folder as the app's home instead of a fresh temporary one (e.g. a
   *  test that seeds files the app reads from the home folder). */
  homeDir?: string
  /** CommonJS modules main loads before the app's own code (Electron's `-r`). Playwright
   *  drops NODE_OPTIONS from the launch, so this is the way in. */
  mainPreload?: string[]
  /** Install the built-in runtime under this folder instead of the run's shared root
   *  (an app copy that must not share its back end's install with another copy). */
  runtimeRoot?: string
  /** How the copy starts (StartOption); with `'chooser'` the launch is done when the
   *  chooser shows, unless `firstPaint` says otherwise. */
  start?: StartOption
} = {}): Promise<LaunchResult> {
  const env = appLaunchEnv(opts)
  if (opts.visible && !SCREEN_LANE) {
    throw new Error('launchApp({ visible: true }) puts windows on screen; it belongs to an opt-in lane (perf, profile or @focus). Size the hidden window and use focusHiddenWindow instead.')
  }
  // Every copy's secure storage is a stand-in loaded before the app, so no copy asks the
  // system's keychain or reads the installed app's item (Remote Works Like Local INV-08).
  // Live voice keeps its real storage policy. The spec's own modules load after it.
  const preloads = [...(env.CATE_LIVE_VOICE === '1' ? [] : [SECURE_STORAGE_STAND_IN]), ...(opts.mainPreload ?? [])]
  const electronApp = await electron.launch({
    args: [...preloads.flatMap(module => ['-r', module]), ...(opts.chromiumArgs ?? []), '.'],
    cwd: REPO_ROOT,
    env,
  })
  let mainWindow: Page
  try {
    if (!SCREEN_LANE) await keepOffScreen(electronApp)
    mainWindow = await electronApp.firstWindow()
    await mainWindow.waitForLoadState('domcontentloaded')
    // After Electron has initialized storage, opt in to the isolated basic-text
    // backend Playwright uses on Linux. Live voice keeps its real storage policy.
    if (process.platform === 'linux' && env.CATE_LIVE_VOICE !== '1') {
      await electronApp.evaluate(({ safeStorage }) => {
        if (safeStorage.getSelectedStorageBackend() === 'basic_text') safeStorage.setUsePlainTextEncryption(true)
      })
    }
    // Wait for the canvas as well as the renderer bridge: the harness is ready
    // before App's async initialization restores or creates the workspace.
    await waitForFirstPaint(mainWindow, opts.firstPaint ?? (opts.start === 'chooser' ? '[data-chooser]' : '[data-canvas-panel-id]'))
    await waitForLocalRuntime(mainWindow)
    await startFailureEvidence(electronApp, mainWindow)
  } catch (error) {
    await closeApp(electronApp).catch(closeError => console.warn(`[e2e cleanup] failed launch: ${closeError}`))
    throw error
  }
  if (process.env.CATE_E2E_TELEMETRY === '1') {
    try {
      const info = test.info()
      const inBeforeAll = (info as any)._currentHookType?.() === 'beforeAll'
      const collector = await startTelemetry(electronApp, {
        enabled: true, spec: path.relative(REPO_ROOT, info.file),
        testTitle: inBeforeAll ? 'beforeAll' : info.titlePath.join(' > '),
        scope: inBeforeAll ? 'beforeAll' : 'test',
        attach: file => info.attach('telemetry', { path: file, contentType: 'application/json' }),
      })
      if (collector) telemetry.set(electronApp, collector)
    } catch (error) { console.warn(`[telemetry] startup: ${error}`) }
  }
  return { electronApp, mainWindow }
}

/** Wait for both the renderer bridge and the requested first paint. Neither
 * bridge installation nor BrowserWindow creation guarantees React has mounted. */
export async function waitForFirstPaint(page: Page, selector: string): Promise<void> {
  await expect.poll(async () => {
    if (!await page.evaluate(() => window.__cateE2E?.ready === true)) return false
    return page.locator(selector).first().isVisible()
  }, { timeout: 30_000, message: `Renderer ready and first paint visible: ${selector}` }).toBe(true)
}

const telemetry = new WeakMap<ElectronApplication, { stop(): Promise<void> }>()

// --- Failure evidence -------------------------------------------------------
// The config's `use.trace` / `use.screenshot` never reach an app started with
// _electron.launch(), so the launcher records them itself: a Playwright trace while
// the test runs, kept only if the test fails, plus a screenshot of the main window
// at the point of failure. Both are attached to the test and land under
// test-results/ (gitignored: evidence stays local). Recorded for apps closed by
// closeApp after the test body (afterEach, fixture teardown). E2E_TRACE=0 turns the trace off; the failure screenshot is always taken.
const evidence = new WeakMap<ElectronApplication, { page: Page; tracing: boolean; label: string }>()
const appsPerTest = new Map<string, number>()

function currentTest(): ReturnType<typeof test.info> | null {
  try { return test.info() } catch { return null }
}

async function startFailureEvidence(electronApp: ElectronApplication, page: Page): Promise<void> {
  const info = currentTest()
  if (!info) return
  // A test that launches several apps (a restart) gets one set of files per app.
  const n = (appsPerTest.get(info.testId) ?? 0) + 1
  appsPerTest.set(info.testId, n)
  const label = n === 1 ? 'app' : `app-${n}`
  let tracing = process.env.E2E_TRACE !== '0'
  if (tracing) {
    tracing = await electronApp.context().tracing.start({ screenshots: true, snapshots: true })
      .then(() => true, error => { console.warn(`[evidence] trace not started: ${error}`); return false })
  }
  evidence.set(electronApp, { page, tracing, label })
}

/** Bound a step that talks to an app that may be wedged. */
function bounded<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([work, new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), ms) })])
    .finally(() => clearTimeout(timer))
}

async function finishFailureEvidence(electronApp: ElectronApplication): Promise<void> {
  const record = evidence.get(electronApp)
  if (!record) return
  evidence.delete(electronApp)
  const info = currentTest()
  // Known only after the test body: an app closed in afterEach or a fixture's
  // teardown. Inside the body the status still reads "passed", so a test that closes
  // its own app there gets no evidence (close in afterEach or a fixture instead).
  const failed = !!info && info.status !== info.expectedStatus
  if (failed && !record.page.isClosed()) {
    const file = info.outputPath(`${record.label}-failure.png`)
    await bounded(record.page.screenshot({ path: file })
      .then(() => info.attach(`${record.label}-failure`, { path: file, contentType: 'image/png' }))
      .catch(error => console.warn(`[evidence] screenshot not taken: ${error}`)), 5_000)
  }
  if (!record.tracing) return
  if (failed) {
    const file = info.outputPath(`${record.label}-trace.zip`)
    await bounded(electronApp.context().tracing.stop({ path: file })
      .then(() => info.attach(`${record.label}-trace`, { path: file, contentType: 'application/zip' }))
      .catch(error => console.warn(`[evidence] trace not saved: ${error}`)), 15_000)
  } else {
    await bounded(electronApp.context().tracing.stop().catch(() => undefined), 5_000)
  }
}

export async function closeApp(electronApp: ElectronApplication): Promise<void> {
  await finishFailureEvidence(electronApp)
  const collector = telemetry.get(electronApp)
  if (collector) { await collector.stop().catch(error => console.warn(`[telemetry] close: ${error}`)); telemetry.delete(electronApp) }
  // A test may already have quit its app (a clean-quit test): there is nothing left to close.
  let child: ReturnType<ElectronApplication['process']>
  try { child = electronApp.process() } catch { return }
  if (child.exitCode !== null || child.signalCode !== null) return
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      electronApp.close(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Electron close timed out')), 10_000)
      }),
    ])
  } catch {
    // A wedged runtime/PTY must not hold the entire Playwright worker open after
    // the assertions have completed. This child belongs exclusively to the
    // current isolated E2E app instance.
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  } finally {
    if (timer) clearTimeout(timer)
  }
  // Killing requests termination; Chromium can still be writing until exit.
  await expect.poll(() => child.exitCode !== null || child.signalCode !== null, {
    timeout: 5_000,
    message: 'Electron child must exit before its temporary folders are removed',
  }).toBe(true)
}

/**
 * Remove a closed app's temporary folders. Something can still be writing into
 * one for a moment after the app has exited, so removal is retried for two
 * seconds. If a folder still won't go, the test has already passed or failed on
 * its own checks: say what was left in it (which names the late writer) and
 * leave it in the temp folder rather than fail the test on its cleanup.
 */
export function removeTempFolders(...folders: Array<string | undefined>): void {
  for (const folder of folders) {
    if (!folder) continue
    try {
      rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    } catch (error) {
      const left: string[] = []
      const walk = (dir: string, depth: number) => {
        let entries: string[] = []
        try { entries = readdirSync(dir) } catch { return }
        for (const name of entries) { left.push(path.relative(folder, path.join(dir, name))); if (depth < 4) walk(path.join(dir, name), depth + 1) }
      }
      walk(folder, 0)
      console.warn(`[e2e cleanup] could not remove ${folder}: ${(error as Error).message}\n  still in it: ${left.slice(0, 20).join(', ') || '(nothing)'}`)
    }
  }
}

// -----------------------------------------------------------------------------
// Drag helpers
// -----------------------------------------------------------------------------

export async function dragMouse(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
  opts: { steps?: number; holdDownMs?: number; pauseAtEnd?: number } = {},
): Promise<void> {
  const steps = opts.steps ?? 20
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  // eslint-disable-next-line playwright/no-wait-for-timeout -- The caller supplies the duration of the held mouse gesture; it is an input, not a readiness wait.
  if (opts.holdDownMs) await page.waitForTimeout(opts.holdDownMs)
  await page.mouse.move(to.x, to.y, { steps })
  // eslint-disable-next-line playwright/no-wait-for-timeout -- The caller supplies the duration of the held drop gesture before release.
  if (opts.pauseAtEnd) await page.waitForTimeout(opts.pauseAtEnd)
  await page.mouse.up()
}

export async function getNodeRect(
  page: Page,
  nodeId: string,
): Promise<{ x: number; y: number; width: number; height: number } | null> {
  const node = page.locator(`[data-node-id="${nodeId}"]`)
  if (!await node.count()) return null
  return node.boundingBox()
}

export async function getNodeOrigin(
  page: Page,
  nodeId: string,
): Promise<{ x: number; y: number } | null> {
  return page.evaluate((id) => {
    const n = window.__cateE2E?.nodes().find((x) => x.id === id)
    return n ? n.origin : null
  }, nodeId)
}

export async function seedTerminal(
  page: Page,
  point: { x: number; y: number } = { x: 200, y: 200 },
): Promise<string> {
  const hint = await page.evaluate((p) => window.__cateE2E!.createTerminal(p), point)
  // createTerminal returns the node id only if the canvas store has already
  // registered the node synchronously; under CI's throttled rAF that can lag,
  // in which case it returns the panel id instead. Resolve the real node id
  // from the live store (matching either) so we wait on the right selector.
  const nodeId = await page
    .waitForFunction(
      (h) => {
        const n = window.__cateE2E!.nodes().find((x) => x.id === h || x.panelId === h)
        return n ? n.id : null
      },
      hint,
      { timeout: 15_000 },
    )
    .then((handle) => handle.jsonValue() as Promise<string>)
  await settleCamera(page)
  // Wait for the entering animation to settle so opacity/transform are at
  // their final values before tests interact with the node.
  const node = page.locator(`[data-node-id="${nodeId}"]`)
  await node.waitFor({ state: 'visible' })
  await node.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(animation => animation.finished)))
  return nodeId
}

export async function seedCanvasPanel(
  page: Page,
  point: { x: number; y: number } = { x: 200, y: 200 },
): Promise<string> {
  return page.evaluate((p) => window.__cateE2E!.createCanvasPanel(p), point)
}

export async function setZoom(page: Page, zoom: number): Promise<void> {
  await page.evaluate((z) => window.__cateE2E!.setZoom(z), zoom)
  await settleCamera(page)
}

export async function resetViewport(page: Page): Promise<void> {
  await page.evaluate(() => window.__cateE2E!.resetViewport())
  await settleCamera(page)
}

export async function dragSnapshot(page: Page) {
  return page.evaluate(() => window.__cateE2E!.dragSnapshot())
}

export async function titleBarCentre(
  page: Page,
  nodeId: string,
): Promise<{ x: number; y: number } | null> {
  const rect = await getNodeRect(page, nodeId)
  if (!rect) return null
  // Aim INSIDE the first tab (the tab handler routes to dock-tab drag, which
  // resolveDrop maps to canvas-reposition for same-canvas drops). The empty
  // tab-bar spacer absorbs mousedown without dispatching to the host's
  // onTabBarMouseDown, so we deliberately target a real tab element.
  return { x: rect.x + 40, y: rect.y + 6 }
}

/** Size a window so a whole new agent chat (760 by 720) fits below its toolbar: at the
 *  default size the chat's composer and review buttons are below the window's edge. */
export async function roomForChat(app: ElectronApplication, page: Page): Promise<void> {
  const native = await app.browserWindow(page)
  await native.evaluate(win => win.setBounds({ width: 1600, height: 1000 }))
  await native.dispose()
  await expect.poll(() => page.evaluate(() => innerHeight)).toBeGreaterThan(900)
}

/**
 * Park a node at a known point in the window, whatever the zoom.
 *
 * The canvas camera is not otherwise constrained, so at zoom < 1 a node seeded
 * near the canvas origin renders up in the app's top chrome — a press there
 * hits a toolbar icon, not the node, and the drag silently never starts.
 *
 * Self-calibrating rather than arithmetic: view-space offsets are relative to
 * the canvas surface while getBoundingClientRect is relative to the window, and
 * the two differ by the sidebar width. Parking the camera at offset 0 and
 * shifting by the observed difference needs no constant for that inset and
 * cannot rot if the chrome changes.
 */
export async function bringNodeIntoView(
  page: Page,
  nodeId: string,
  at: { x: number; y: number } = { x: 420, y: 260 },
): Promise<void> {
  await page.evaluate(() => window.__cateE2E!.setViewport({ x: 0, y: 0 }))
  await settleCamera(page)
  const zero = await getNodeRect(page, nodeId)
  if (!zero) throw new Error(`bringNodeIntoView: no node ${nodeId}`)
  await page.evaluate(
    (o) => window.__cateE2E!.setViewport(o),
    { x: at.x - zero.x, y: at.y - zero.y },
  )
  await settleCamera(page)
}

/**
 * A pressable point inside a node's first tab, derived from the tab's own rect
 * so it survives a zoom change.
 *
 * `titleBarCentre`'s fixed `+40px` is a different fraction of the tab at every
 * zoom — at 0.5 it lands past the label, on whatever is stacked behind. It is
 * left alone because six specs depend on it at zoom 1; this is for the cases
 * that change zoom.
 *
 * Scans left to right because a tab puts its label on the left and its controls
 * on the right, and takes the first point whose topmost element is the tab
 * itself. Throws rather than returning null: a press that lands on nothing
 * produces no drag and no error, which is indistinguishable from the drag being
 * broken.
 */
export async function tabGrabPoint(
  page: Page,
  nodeId: string,
): Promise<{ x: number; y: number }> {
  const point = await page.evaluate((id) => {
    const tab = document.querySelector(`[data-node-id="${id}"] [data-dock-panel-id]`)
    if (!tab) return null
    const r = tab.getBoundingClientRect()
    const y = r.y + r.height / 2
    for (let frac = 0.08; frac <= 0.92; frac += 0.04) {
      const x = r.x + r.width * frac
      const el = document.elementFromPoint(x, y)
      if (el && el.closest(`[data-node-id="${id}"] [data-dock-panel-id]`) && !el.closest('button')) {
        return { x, y }
      }
    }
    return null
  }, nodeId)
  if (!point) {
    throw new Error(
      `tabGrabPoint: no pressable point inside ${nodeId}'s tab — it is covered, `
      + 'off-screen, or has no tab. A drag from here would do nothing silently.',
    )
  }
  return point
}

export async function waitForGhost(
  page: Page,
  timeout = 2000,
): Promise<{ x: number; y: number; width: number; height: number } | null> {
  try {
    const ghost = page.locator('[data-drag-overlay-ghost="true"]')
    await ghost.waitFor({ state: 'attached', timeout })
    return ghost.boundingBox()
  } catch {
    return null
  }
}

/** Pick the first canvas-node currently in the DOM. */
export async function firstNodeInfo(page: Page): Promise<{
  nodeId: string
  rect: { x: number; y: number; width: number; height: number }
  grab: { x: number; y: number }
} | null> {
  const handle = page.locator('[data-node-id]').first()
  if (!await handle.count()) return null
  const nodeId = (await handle.getAttribute('data-node-id')) ?? ''
  const rect = await handle.boundingBox()
  if (!rect) return null
  return {
    nodeId,
    rect,
    grab: { x: rect.x + rect.width / 2, y: rect.y + 14 },
  }
}
