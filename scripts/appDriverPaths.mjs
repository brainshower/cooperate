// Where scripts/app-driver.mjs keeps things: the app's dev profile it copies
// settings from, and the own copy's folder. Built from the brand registry
// (REQ-005), kept apart from app-driver.mjs so it can be checked without
// launching anything.
import { existsSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BRAND } from './brand.mjs'

/** The app data root for this platform; `dataRoot` replaces it (app-driver's
 *  own tests, APP_DRIVER_DATA_ROOT, so they never use the real Driver folders). */
export function appDataRoot({ platform = process.platform, homedir = os.homedir(), xdgConfigHome = process.env.XDG_CONFIG_HOME, dataRoot } = {}) {
  if (dataRoot) return dataRoot
  return platform === 'darwin' ? path.join(homedir, 'Library', 'Application Support') : xdgConfigHome || path.join(homedir, '.config')
}

/** The `where` app-driver.mjs runs with, from its environment:
 *  APP_DRIVER_DATA_ROOT and APP_DRIVER_PORT_BASE (its own tests), and
 *  APP_DRIVER_REMOTE (a run for another computer over `--on`). */
export function driverWhere(env = process.env) {
  const portBase = /^\d+$/.test(env.APP_DRIVER_PORT_BASE ?? '') ? Number(env.APP_DRIVER_PORT_BASE) : undefined
  return {
    ...(env.APP_DRIVER_DATA_ROOT ? { dataRoot: env.APP_DRIVER_DATA_ROOT } : {}),
    ...(portBase ? { portBase } : {}),
    ...(env.APP_DRIVER_REMOTE === '1' ? { onAnother: true } : {}),
  }
}

/** Every folder and file app-driver.mjs reads or writes, from the registry `brand`. */
export function appDriverPaths({ brand = BRAND, ...where } = {}) {
  const appData = appDataRoot(where)
  const { userDataDirName, agentDirName } = brand.pinned
  const devProfile = path.join(appData, userDataDirName, 'Dev')
  const home = path.join(appData, userDataDirName, 'Driver')
  const profile = path.join(home, 'profile')
  return {
    appData,
    devProfile,
    home,
    profile,
    state: path.join(home, 'driver.json'),
    /** The agent subfolder inside a profile (holds auth.json, models.json). */
    agentDirName,
  }
}

/** The copies app-driver can run side by side, each with its own folder and debugging
 *  port: the own copy (the default), and the server and joining copies of the
 *  always-on server (Always-On Server REQ-028 AC4). */
export const DRIVER_COPIES = {
  own: { folder: 'Driver', port: 9339 },
  serve: { folder: 'Driver-serve', port: 9340 },
  join: { folder: 'Driver-join', port: 9341 },
}

/** Non-`*_API_KEY` variables through which the agent finds a real provider
 *  (the list e2e/fixtures/electron-app.ts strips as well). */
const HOST_PROVIDER_CREDENTIALS = new Set([
  'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_OAUTH_TOKEN', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_PROFILE',
  'AWS_BEARER_TOKEN_BEDROCK', 'AWS_WEB_IDENTITY_TOKEN_FILE', 'AWS_CONTAINER_CREDENTIALS_FULL_URI',
  'AWS_CONTAINER_CREDENTIALS_RELATIVE_URI', 'COPILOT_GITHUB_TOKEN', 'GOOGLE_APPLICATION_CREDENTIALS', 'HF_TOKEN',
])

/**
 * Everything one copy uses. The own copy is what app-driver always ran: the Driver
 * folder, your sign-ins shared (never copied) and your models, search keys and settings
 * copied in. The server and joining copies each have their own folder, profile, serve
 * folder and runtime install, and sign-ins of their own: an empty auth.json and
 * models.json in their profile (later steps sign the server copy in), nothing copied
 * from your app but settings.json, and no provider keys from the environment.
 */
export function driverCopy(role = 'own', where = {}) {
  const spec = DRIVER_COPIES[role]
  if (!spec) throw new Error(`Unknown copy "${role}". Use one of: ${Object.keys(DRIVER_COPIES).join(', ')}.`)
  const port = where.portBase ? where.portBase + Object.keys(DRIVER_COPIES).indexOf(role) : spec.port
  const paths = appDriverPaths(where)
  const home = path.join(paths.appData, (where.brand ?? BRAND).pinned.userDataDirName, spec.folder)
  const profile = path.join(home, 'profile')
  const isolated = role !== 'own'
  const sharedAuth = path.join(paths.devProfile, paths.agentDirName, 'auth.json')
  return {
    role,
    home,
    profile,
    state: path.join(home, 'driver.json'),
    port,
    serveRoot: path.join(home, 'serve'),
    /** null: the own copy installs the runtime where your app does, as it always has
     *  here. Run for another computer (`--on`), every copy has its own (REQ-020 AC3). */
    runtimeRoot: isolated || where.onAnother ? path.join(home, 'runtime') : null,
    authFile: isolated ? path.join(profile, paths.agentDirName, 'auth.json') : sharedAuth,
    /** Sign-in files created empty (when missing) in the copy's own profile. */
    emptySignIns: isolated ? [`${paths.agentDirName}/auth.json`, `${paths.agentDirName}/models.json`] : [],
    /** Files copied from your app's profile on every start. */
    copyFromDev: isolated ? ['settings.json'] : [`${paths.agentDirName}/models.json`, 'search-api-keys.json', 'settings.json'],
    /** The own copy drops a stale copied auth.json: it reads yours through authFile. */
    removeProfileAuth: !isolated,
    /** Where the copy's runtime keeps the extensions it installs: its own folder, never
     *  the home's (~/.cooperate/extensions), which is your app's. Null: the own copy. */
    extensionsRoot: isolated ? path.join(home, 'host-extensions') : null,
    /** The joining copy is told where the server copy's serve folder is. */
    joinServeRoot: role === 'join' ? path.join(paths.appData, (where.brand ?? BRAND).pinned.userDataDirName, DRIVER_COPIES.serve.folder, 'serve') : null,
    isolatedSignIns: isolated,
    /** The server copy's own home folder (HOME), as the E2E pair gives it: what a joining
     *  copy browses on the server is made-up folders there, never your real ones (INV-08).
     *  Null: your home — the own and joining copies, and a server copy started for
     *  another computer (`--on`, the two-computer round), whose sshd signs in to the
     *  real account there. */
    homeDir: role === 'serve' && !where.onAnother ? path.join(home, 'home') : null,
  }
}

/** The look a joining copy takes at the other computer it joins (`start --join
 *  --server`), over SSH: its platform, home and XDG config folder. */
export const OTHER_COMPUTER_PROBE = 'uname -s; printf \'%s\\n\' "$HOME" "${XDG_CONFIG_HOME:-}"'

/** The probe's answer: `{ platform, homedir, xdgConfigHome }`, or null when it
 *  isn't one (no home). Any system but macOS is taken as Linux, the only other
 *  platform the server supports. */
export function parseOtherComputer(stdout) {
  const [system = '', homedir = '', xdg = ''] = String(stdout).split('\n').map(line => line.trim())
  if (!homedir.startsWith('/')) return null
  return { platform: /^darwin$/i.test(system) ? 'darwin' : 'linux', homedir, xdgConfigHome: xdg || undefined }
}

/** The copies' folders on the other computer, for its platform and home
 *  (REQ-020 AC3, AC4): the same layout app-driver.mjs makes when it runs there,
 *  each with its own runtime install. */
export function otherComputerCopy(role, computer, { brand = BRAND } = {}) {
  // '' when it has none: undefined would fall back to this computer's XDG_CONFIG_HOME.
  return driverCopy(role, { brand, platform: computer.platform, homedir: computer.homedir, xdgConfigHome: computer.xdgConfigHome ?? '', onAnother: true })
}

/** The environment a copy is started with, from `base` (process.env).
 *  `joinServer`: a joining copy that joins a server copy on another computer
 *  (`start --join --server`): its host, and its server copy's serve folder there. */
export function driverCopyEnv(copy, { base = process.env, tarball, bundle, joinServer, visible = false, agentShell = false, chooser = false } = {}) {
  const env = {
    ...base,
    CATE_E2E: '1',
    CATE_E2E_USER_DATA: copy.profile,
    CATE_E2E_AUTH_FILE: copy.authFile,
    CATE_SERVE_ROOT: copy.serveRoot,
    NODE_ENV: 'production',
    ...(tarball ? { CATE_E2E_RUNTIME_TARBALL: tarball } : {}),
    ...(bundle ? { CATE_E2E_RUNTIME_BUNDLE: bundle } : {}),
  }
  delete env.ELECTRON_RUN_AS_NODE
  // A copy is hidden (never on screen, never taking focus) unless a person is to
  // use it: the app's own switch shows its window on the main display, unfocused.
  delete env.CATE_PERF_VISIBLE
  if (visible) env.CATE_PERF_VISIBLE = '1'
  // `--agent-shell`: a coding agent's terminal starts as a plain shell with the agent's
  // identity (src/main/ipc/terminal.ts e2eAgentShell), so a step can run the CLI as an
  // agent (extension add) without starting a real agent.
  delete env.CATE_E2E_AGENT_SHELL
  if (agentShell) env.CATE_E2E_AGENT_SHELL = '1'
  // `--chooser`: the copy starts at the Workspace Chooser, as a real launch does
  // (src/main/launchOptions.ts); without it, it starts on its workspace (REQ-020 AC3).
  delete env.CATE_E2E_START
  if (chooser) env.CATE_E2E_START = 'chooser'
  delete env.CATE_E2E_JOIN_SERVE_ROOT
  if (copy.runtimeRoot) env.CATE_E2E_RUNTIME_ROOT = copy.runtimeRoot
  delete env.CATE_E2E_JOIN_HOST
  if (copy.joinServeRoot) env.CATE_E2E_JOIN_SERVE_ROOT = copy.joinServeRoot
  // A home of its own (as e2e/fixtures/electron-app.ts isolateHome): no shell, XDG or
  // journal folder of yours either.
  if (copy.homeDir) {
    for (const key of ['ZDOTDIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME']) delete env[key]
    env.HOME = copy.homeDir
    env.CATE_E2E_JOURNAL_HOME = copy.homeDir
  }
  if (copy.role === 'join' && joinServer) {
    env.CATE_E2E_JOIN_SERVE_ROOT = joinServer.serveRoot
    env.CATE_E2E_JOIN_HOST = joinServer.host
  }
  // The runtime reads this for its extensions root (src/runtime/capabilities/extensions.ts).
  const extensionsRootVariable = `${BRAND.pinned.envPrefix}EXTENSIONS_ROOT`
  if (copy.extensionsRoot) env[extensionsRootVariable] = copy.extensionsRoot
  if (copy.isolatedSignIns) {
    for (const key of Object.keys(env)) if (/_API_KEY$/.test(key) || HOST_PROVIDER_CREDENTIALS.has(key)) delete env[key]
  }
  return env
}

/** The files a server copy writes in its serve folder once it is serving: a
 *  joining copy that arrives before them finds nobody there (the round's swapped
 *  half on a slower computer, 2026-12-12). Names as src/main/serve/joinServer.ts. */
export const SERVING_FILES = ['serve.json', 'bridge']

/** Whether a server copy started at `since` (ms) is serving: both files are in
 *  its serve folder, written by this start and not left from an earlier one. */
export function isServing(serveRoot, since) {
  return SERVING_FILES.every(name => {
    const file = path.join(serveRoot, name)
    return existsSync(file) && statSync(file).mtimeMs >= since
  })
}
