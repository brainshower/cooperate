#!/usr/bin/env node
// Drive the built app from the command line, so an agent can see and check UI
// work itself. Two modes:
//
//   Own copy (default): a separate app instance with its own profile and a
//   scratch workspace. It uses your app's own provider sign-ins (shared, not copied), so Pi uses real
//   models. Runs in test mode: off-screen, out of the Dock, apart from your app.
//
//   --live: attach to the app you are running (dev build) to look only:
//   screenshots and reads. It never clicks or types in your session.
//
// Usage: node scripts/app-driver.mjs <command> [args] [--live]
//   start [--workspace DIR] [--fresh]   launch the own copy (build first: npm run build)
//   start --chooser                     launch it at the Workspace Chooser, as a real launch:
//                                       no scratch folder, nothing opened
//   start --agent-fixtures              synthetic cards, speech and archived timeline in
//                                       CATE_APP_DRIVER_SANDBOX (see capture-agent-states.mjs)
//   start --restore                     launch it with the last session as the app restores it:
//                                       no scratch folder, no trust click (a remote workspace
//                                       comes back by itself)
//   connect [user@]host[:port] REMOTE_PATH [--key FILE] [--setup]
//                                       add a workspace for a server, as the Connect form does;
//                                       prints connected, not set up or unreachable (--setup also
//                                       runs Set up). With --join: join the server copy through
//                                       its launcher (host cate-e2e-loopback, the server copy's
//                                       folder); prints connected, not running there, ….
//   stop | status
//   shot FILE [--selector CSS]          screenshot the main window, or one element
//   eval JS                             evaluate JS in the main window; prints JSON
//   click CSS | fill CSS TEXT | press KEY
//   pi PROMPT [--panel ID] [--timeout SECONDS] [--start-timeout SECONDS] [--no-wait]
//                                       send a prompt to a Pi panel (opens one if needed)
//                                       and wait until the turn ends; prints the panel id.
//                                       The turn must start first (busy, or a new reply)
//                                       within --start-timeout (default 120); --no-wait
//                                       returns once it has started (status busy)
//   wait-turn [--panel ID] [--timeout SECONDS]
//                                       wait until a Pi panel's turn (started by pi --no-wait)
//                                       ends; prints the panel id and status
//   reload                              reload the window (after npm run build; main-process
//                                       changes need stop + start)
//
// Always-on server copies (two more copies, side by side with the own one):
//   start --serve | start --join        launch the server copy or the joining copy; each has
//                                       its own profile, serve folder, runtime install and
//                                       empty sign-ins (never yours). The joining copy is told
//                                       the server copy's serve folder.
//   <command> --as serve|join|own       run any command against that copy (--serve / --join
//                                       work on any command too)
//   start ... --visible                 show the copy's window (without taking focus), for a
//                                       person to look at and use; copies are hidden otherwise
//   start ... --agent-shell             a coding agent's terminal starts as a plain shell with
//                                       the agent's identity, so a step can run the CLI as an
//                                       agent (extension add) without starting a real agent
//   start --join --server [user@]host[:port]
//                                       a joining copy for a server copy on another computer:
//                                       it looks there over SSH for that copy's serve folder,
//                                       then `connect --join [user@]host /folder` joins it by
//                                       its real address (home or Tailscale)
//
// Another computer (Mac or Linux), over SSH with keys:
//   <command> --on [user@]host[:port] [--checkout PATH]
//                                       run any command with the checkout there (built there
//                                       first); a file it writes (shot) is copied back here.
//                                       --checkout is that computer's cate folder (absolute or
//                                       ~/...); by default the same place under its home as
//                                       this one. Says plainly when it can't reach the computer
//                                       or the checkout there isn't built.
//
// The own copy's profile lives in <app data>/<app data folder>/Driver (the server and joining
// copies: Driver-serve, Driver-join) and persists between runs (workspace trust, chats);
// --fresh wipes it.

import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, openSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import electronPath from 'electron'
import { OTHER_COMPUTER_PROBE, appDriverPaths, driverCopy, driverCopyEnv, driverWhere, isServing, otherComputerCopy, parseOtherComputer } from './appDriverPaths.mjs'
import {
  CONNECT_SETTLED, copyArgs, copyLaunch, describeConnectState, describeRemoteFailure, driverRole, joinConnectProblem, parseConnectArgs, parseDriverArgs,
  parseOnTarget, remoteCheckoutWord, remoteInvocation, sshArgs, startPlan, TURN_SETTLED, turnStartTimeoutMs, turnWatch, withoutMarkers,
  keepAwakeArgs, viewportShowing,
} from './appDriverCommands.mjs'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { command, rest, opts } = parseDriverArgs(process.argv.slice(2))
let role
try { role = driverRole(opts) } catch (error) { console.error(error.message); process.exit(1) }
const isolatedRoot = process.env.CATE_APP_DRIVER_SANDBOX
const WHERE = isolatedRoot ? { homedir: isolatedRoot, xdgConfigHome: path.join(isolatedRoot, 'config') } : driverWhere(process.env)
const { devProfile: DEV_PROFILE, agentDirName: AGENT_DIR } = appDriverPaths(WHERE)
const COPY = driverCopy(role, WHERE)
/** The ssh program (a stand-in in app-driver's own tests). */
const SSH = process.env.APP_DRIVER_SSH || 'ssh'
if (isolatedRoot) {
  COPY.isolatedSignIns = true
  COPY.removeProfileAuth = false
  COPY.authFile = path.join(COPY.profile, AGENT_DIR, 'auth.json')
  COPY.emptySignIns = [`${AGENT_DIR}/auth.json`, `${AGENT_DIR}/models.json`]
  COPY.copyFromDev = []
  COPY.runtimeRoot = path.join(COPY.home, 'runtime')
  if (process.env.CATE_APP_DRIVER_PORT) COPY.port = Number(process.env.CATE_APP_DRIVER_PORT)
}
const { home: HOME, profile: PROFILE, state: STATE, port: PORT } = COPY
/** How to name this copy in messages and in the start hint. */
const COPY_FLAG = role === 'own' ? '' : ` --${role}`

const live = !!opts.live
const fail = message => { console.error(message); process.exit(1) }
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const state = () => existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : undefined
const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }
const portFree = port => new Promise(resolve => {
  const server = net.createServer().once('error', () => resolve(false))
  server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)))
})

// A copy that is still shutting down keeps the debugging port, so a new copy
// can't open it and the driver would attach to the dying one. Wait until the
// old copy has exited and the port is free; force-quit it if it hangs.
async function stopCopy() {
  const s = state()
  if (s && alive(s.pid)) {
    try { process.kill(-s.pid) } catch { /* already gone */ }
    for (let waited = 0; alive(s.pid) && waited < 10_000; waited += 200) await sleep(200)
    if (alive(s.pid)) { try { process.kill(-s.pid, 'SIGKILL') } catch { /* already gone */ } }
    // What the copy started in its group (a runtime still unpacking) can outlive it a moment.
    for (let waited = 0; alive(-s.pid) && waited < 10_000; waited += 200) await sleep(200)
    if (alive(-s.pid)) { try { process.kill(-s.pid, 'SIGKILL') } catch { /* already gone */ } }
  }
  rmSync(STATE, { force: true })
  await waitForPort()
}

async function waitForPort() {
  for (let waited = 0; waited < 10_000; waited += 200) {
    if (await portFree(PORT)) return
    await sleep(200)
  }
  fail(`Port ${PORT} is still in use by another process. Close it and try again.`)
}

function endpoint() {
  if (live) {
    const file = path.join(DEV_PROFILE, 'DevToolsActivePort')
    if (!existsSync(file)) fail('No running dev app found (no DevToolsActivePort in the Dev profile).')
    return `http://127.0.0.1:${readFileSync(file, 'utf8').split('\n')[0].trim()}`
  }
  const s = state()
  if (!s || !alive(s.pid)) fail(`The ${{ own: 'own', serve: 'server', join: 'joining' }[role]} copy is not running. Start it: node scripts/app-driver.mjs start${COPY_FLAG}`)
  return `http://127.0.0.1:${s.port}`
}

async function mainPage(url = endpoint(), timeout = 0) {
  const until = Date.now() + timeout
  for (;;) {
    try {
      const browser = await chromium.connectOverCDP(url)
      const page = browser.contexts().flatMap(context => context.pages()).find(p => p.url().includes('type=main'))
      if (page) return page
    } catch { /* not up yet */ }
    if (Date.now() > until) fail(`No main window at ${url}`)
    await sleep(500)
  }
}

async function shot(page, selector, file) {
  const target = typeof selector === 'string' ? page.locator(selector).first() : null
  if (process.platform !== 'linux' || live) {
    await (target ?? page).screenshot({ path: file })
    return
  }

  // A hidden Linux window can stop submitting compositor frames. Keep it
  // producing frames for the duration of the screenshot without showing it.
  const session = await page.context().newCDPSession(page)
  try {
    await session.send('Page.startScreencast', { maxWidth: 1, maxHeight: 1 })
    await (target ?? page).screenshot({ path: file })
  } finally {
    try { await session.send('Page.stopScreencast') } finally { await session.detach() }
  }
}

async function start() {
  const s = state()
  if (s && alive(s.pid)) return console.log(`Already running (pid ${s.pid}, port ${s.port}).`)
  if (!existsSync(path.join(REPO, 'dist', 'main', 'index.js'))) fail('No build found. Run: npm run build')
  await waitForPort()
  let joinServer
  if (opts.server !== undefined) {
    if (role !== 'join') fail('--server is for the joining copy: start --join --server [user@]host[:port].')
    joinServer = otherServer(opts.server)
  }
  if (opts.fresh) rmSync(HOME, { recursive: true, force: true })
  const plan = startPlan(opts)
  mkdirSync(HOME, { recursive: true })
  const workspace = plan.openScratchWorkspace ? path.resolve(typeof opts.workspace === 'string' ? opts.workspace : path.join(HOME, 'workspace')) : null
  if (workspace) mkdirSync(workspace, { recursive: true })
  // The own copy's provider sign-ins are not copied: it uses your app's own sign-in
  // file (CATE_E2E_AUTH_FILE). Each renewal replaces the refresh token, so a copy
  // that renewed its own copy would sign your app out. The server and joining copies
  // have sign-ins of their own instead, empty until something signs them in.
  if (COPY.removeProfileAuth) rmSync(path.join(PROFILE, AGENT_DIR, 'auth.json'), { force: true })
  for (const file of COPY.emptySignIns) {
    const to = path.join(PROFILE, file)
    if (existsSync(to)) continue
    mkdirSync(path.dirname(to), { recursive: true })
    writeFileSync(to, '{}\n', { mode: 0o600 })
  }
  if (COPY.runtimeRoot) for (const folder of [COPY.serveRoot, COPY.runtimeRoot]) mkdirSync(folder, { recursive: true })
  if (COPY.homeDir) mkdirSync(COPY.homeDir, { recursive: true })
  // Your settings (theme, permission cells), and for the own copy your models and
  // search keys, refreshed on every start so the copy behaves like your app.
  for (const file of COPY.copyFromDev) {
    const from = path.join(DEV_PROFILE, file)
    if (!existsSync(from)) continue
    mkdirSync(path.dirname(path.join(PROFILE, file)), { recursive: true })
    copyFileSync(from, path.join(PROFILE, file))
  }
  const version = JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf8')).version
  const tarball = path.join(REPO, 'dist-runtime', `cooperate-runtime-${version}-${process.platform}-${process.arch}.tgz`)
  const bundle = path.join(REPO, 'dist-runtime', 'runtime.cjs')
  const base = isolatedRoot ? {
    ...process.env,
    HOME: isolatedRoot,
    USERPROFILE: isolatedRoot,
    CATE_E2E_JOURNAL_HOME: isolatedRoot,
    CATE_E2E_COMPUTER_NAME: { own: 'Test Computer', serve: 'Test Server', join: 'Test Joining Computer' }[role],
  } : process.env
  const env = driverCopyEnv(COPY, { base, tarball: existsSync(tarball) ? tarball : undefined, bundle: existsSync(bundle) ? bundle : undefined, joinServer, visible: opts.visible === true, agentShell: opts['agent-shell'] === true, chooser: plan.chooser })
  // Linux with no display (a start over SSH with nobody's desktop to take): a virtual one.
  const xvfbRun = process.platform === 'linux' ? spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim() : ''
  const launch = copyLaunch({ platform: process.platform, env, xvfbRun, electron: electronPath, args: copyArgs({ repo: REPO, port: PORT, fixtures: opts['agent-fixtures'], isolated: !!isolatedRoot }) })
  if (launch.noDisplay) fail('This computer has no display (DISPLAY or WAYLAND_DISPLAY) and no xvfb-run to make one. Log in at its desktop, or install xvfb, and try again.')
  const log = openSync(path.join(HOME, 'app.log'), 'a')
  // A file's time can lag the clock read here by a little; allow a second.
  const startedAt = Date.now() - 1000
  const child = spawn(launch.command, launch.args, { cwd: REPO, env, detached: true, stdio: ['ignore', log, log] })
  child.unref()
  // A Mac set to sleep after a minute idle would sleep mid-run; stay awake while the copy runs. Not
  // -s: on power it would also keep a laptop awake with its lid closed (DarkWake),
  // and a closed lid must put the computer to sleep for real.
  if (process.platform === 'darwin') spawn('caffeinate', keepAwakeArgs(child.pid), { detached: true, stdio: 'ignore' }).unref()
  writeFileSync(STATE, JSON.stringify({ pid: child.pid, port: PORT, workspace, ...(joinServer ? { server: opts.server } : {}) }, null, 2))
  const page = await mainPage(`http://127.0.0.1:${PORT}`, 60_000)
  await page.waitForFunction(() => !!window.__cateE2E, null, { timeout: 60_000 })
  if (plan.restore) return console.log(`Started with the last session restored (pid ${child.pid}, port ${PORT}). Log: ${path.join(HOME, 'app.log')}`)
  if (plan.chooser) return console.log(`Started at the Workspace Chooser (pid ${child.pid}, port ${PORT}). Log: ${path.join(HOME, 'app.log')}`)
  const opened = page.evaluate(root => window.__cateE2E.setWorkspaceRoot(root), workspace)
  await page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 10_000 }).catch(() => undefined)
  if (!(await opened)) fail('Could not open the workspace.')
  // The server copy is started when a joining copy can join it, not when its
  // workspace opens: its file service can take seconds more on a slower computer.
  if (role === 'serve') {
    const until = Date.now() + 60_000
    while (!isServing(COPY.serveRoot, startedAt)) {
      if (Date.now() > until) fail(`The workspace opened, but the copy isn't serving after 60 s (nothing in ${COPY.serveRoot}). Log: ${path.join(HOME, 'app.log')}`)
      await sleep(250)
    }
  }
  console.log(`Started (pid ${child.pid}, port ${PORT}). Workspace: ${workspace}. Log: ${path.join(HOME, 'app.log')}`)
}

/** Add a workspace for a server and connect it as the Connect form does. Waits
 *  until it is connected, not set up, or can't be reached; --setup also runs
 *  Set up when it isn't set up. Prints the state. */
async function connect(positional) {
  let args
  try { args = parseConnectArgs(positional, opts) } catch (error) { return fail(error.message) }
  if (role === 'join') {
    const problem = joinConnectProblem({ target: args.target, server: state()?.server })
    if (problem) fail(problem)
  }
  const page = await mainPage()
  const started = page.evaluate(a => window.__cateE2E.connectRemoteTarget(a), args)
  // Connecting asks to trust the folder first; accept it as `start` does. The
  // click races the connect: a folder already trusted shows no prompt, and the
  // connect must not wait for a click that never comes.
  void page.getByRole('button', { name: 'Trust and open' }).click({ timeout: 20_000 }).catch(() => undefined)
  const { workspaceId, ok } = await started
  if (!ok) fail('Could not add the workspace (see the app log).')
  const settle = async () => {
    const until = Date.now() + Number(opts.timeout ?? 120) * 1000
    for (;;) {
      const phase = await page.evaluate(id => window.__cateE2E.runtimePhase(id), workspaceId)
      if (CONNECT_SETTLED.has(phase)) return phase
      if (Date.now() > until) fail(`Timed out; the workspace is still ${phase}.`)
      await sleep(500)
    }
  }
  let phase = await settle()
  if (phase === 'missing' && args.setup) {
    await page.evaluate(id => window.__cateE2E.installRuntime(id), workspaceId)
    await sleep(500)
    phase = await settle()
  }
  console.log(JSON.stringify({ workspaceId, state: describeConnectState(phase), phase }))
}

async function bringIntoView(page, panelId) {
  const nodeId = await page.evaluate(id => window.__cateE2E.nodeForPanel(id), panelId)
  if (!nodeId) return
  // From where the canvas keeps the panel, not from its box on screen: a panel out
  // of view isn't drawn, so it has no box (a new chat on a full canvas lands below
  // the others, and a restart shows the canvas from its top).
  const placed = await page.evaluate(id => ({ origin: window.__cateE2E.nodes().find(item => item.id === id)?.origin, zoom: window.__cateE2E.zoom() }), nodeId)
  if (placed.origin) await page.evaluate(offset => window.__cateE2E.setViewport(offset), viewportShowing(placed.origin, placed.zoom))
  await page.locator(`[data-node-id="${nodeId}"]`).waitFor({ timeout: 10_000 })
  const overlay = page.locator(`[data-node-id="${nodeId}"] [data-unfocused-overlay]`)
  if (await overlay.count() && await overlay.evaluate(el => getComputedStyle(el).pointerEvents !== 'none')) await overlay.click({ position: { x: 20, y: 20 } })
}

/** Click or fill an element the way a person would: an unfocused panel takes
 *  its first click to focus, so focus the panel holding the element first. */
async function act(selector, run) {
  const page = await mainPage()
  const target = page.locator(selector).first()
  try { await target.waitFor({ timeout: 10_000 }) } catch { fail(`Nothing matches ${selector}`) }
  const nodeId = await target.evaluate(el => el.closest('[data-node-id]')?.getAttribute('data-node-id') ?? null)
  const overlay = nodeId ? page.locator(`[data-node-id="${nodeId}"] [data-unfocused-overlay]`) : undefined
  if (overlay && await overlay.count() && await overlay.evaluate(el => getComputedStyle(el).pointerEvents !== 'none')) {
    await overlay.click({ position: { x: 20, y: 20 } })
    await page.waitForTimeout(200)
  }
  try { await run(target) } catch (error) { fail(`Couldn't act on ${selector}: ${String(error.message).split('\n')[0]}`) }
}

/** A Pi panel to talk to: the one given, the first with a transcript, or a new one. */
async function piPanel(page, { create }) {
  if (typeof opts.panel === 'string') return opts.panel
  const found = await page.evaluate(() => document.querySelector('[data-panel-host] [data-pi-transcript]')?.closest('[data-panel-host]')?.getAttribute('data-panel-host') ?? null)
  if (found || !create) return found
  return page.evaluate(() => window.__cateE2E.createCateAgentPanel({ x: 360, y: 80 }))
}

/** A Pi panel's header state and how many replies its chat has. */
function turnReader(page, panelId) {
  const host = page.locator(`[data-panel-host="${panelId}"]`)
  return async () => ({
    status: await host.locator('[data-agent-header]').first().getAttribute('data-agent-header').catch(() => null),
    replies: await page.evaluate(id => {
      const chat = window.__cateE2E.activeCateAgentChatId(id)
      return chat ? window.__cateE2E.cateAgentChatMessages(chat).filter(message => message.type === 'assistant').length : 0
    }, panelId).catch(() => null),
  })
}

async function pi(prompt) {
  const page = await mainPage()
  let startTimeoutMs
  try { startTimeoutMs = turnStartTimeoutMs(opts) } catch (error) { fail(error.message) }
  const panelId = await piPanel(page, { create: true })
  await bringIntoView(page, panelId)
  const composer = page.locator(`[data-panel-host="${panelId}"] textarea`).first()
  await composer.waitFor({ timeout: 20_000 })
  const read = turnReader(page, panelId)
  // What the panel shows before the prompt: a turn has started once it differs.
  const watch = turnWatch({ before: await read(), startTimeoutMs })
  await composer.fill(prompt)
  await composer.press('Enter')
  const deadline = Date.now() + Number(opts.timeout ?? 300) * 1000
  for (;;) {
    const now = await read()
    const seen = watch.see(now)
    if (seen === 'not-started') fail(`The agent's turn didn't start within ${startTimeoutMs / 1000} s: the panel is still ${now.status ?? 'without an agent header'} with no new reply (panel ${panelId}). A slow model may need --start-timeout SECONDS.`)
    if (seen === 'ended' || (seen === 'running' && opts['no-wait'] === true)) { console.log(JSON.stringify({ panelId, status: seen === 'ended' ? now.status : 'busy' })); return }
    if (Date.now() > deadline) fail(`Timed out; Pi is still ${now.status} (panel ${panelId}).`)
    await sleep(1000)
  }
}

/** Wait until the turn a `pi --no-wait` started ends. */
async function waitTurn() {
  const page = await mainPage()
  const panelId = await piPanel(page, { create: false })
  if (!panelId) fail('There is no Pi panel to wait for.')
  const read = turnReader(page, panelId)
  const deadline = Date.now() + Number(opts.timeout ?? 300) * 1000
  for (;;) {
    const now = await read()
    if (now.status && TURN_SETTLED.has(now.status)) { console.log(JSON.stringify({ panelId, status: now.status, replies: now.replies })); return }
    if (Date.now() > deadline) fail(`Timed out; Pi is still ${now.status} (panel ${panelId}).`)
    await sleep(1000)
  }
}

/** The server copy's serve folder on another computer, for a joining copy that
 *  joins it there (REQ-020 AC2): its platform and home, read over SSH. */
function otherServer(target) {
  let on
  try { on = parseOnTarget(target, '--server') } catch (error) { fail(error.message) }
  const look = spawnSync(SSH, sshArgs(on, OTHER_COMPUTER_PROBE), { encoding: 'utf8' })
  if (look.error) fail(`Couldn't run ${SSH}: ${look.error.message}`)
  const failure = describeRemoteFailure({ status: look.status, stdout: look.stdout, stderr: look.stderr, on, checkoutWord: '' })
  if (failure) fail(failure)
  const computer = look.status === 0 ? parseOtherComputer(look.stdout) : null
  if (!computer) fail(`Couldn't read ${on.host}'s home folder over SSH.`)
  return { host: on.host, serveRoot: otherComputerCopy('serve', computer).serveRoot }
}

/** `--on`: run this command with the checkout on another computer over SSH,
 *  print what it prints, and copy back a file it writes (REQ-020 AC1, AC5). */
function runOnAnother() {
  if (live) fail('--live looks at your running app on this computer; it can\'t be combined with --on.')
  let on, checkoutWord
  try {
    on = parseOnTarget(opts.on)
    checkoutWord = remoteCheckoutWord({ checkout: opts.checkout, localRepo: REPO, homedir: os.homedir() })
  } catch (error) { fail(error.message) }
  const plan = remoteInvocation({ argv: process.argv.slice(2), on, checkoutWord, runId: `${process.pid}-${Date.now().toString(36)}`, cwd: process.cwd() })
  const run = spawnSync(SSH, plan.ssh, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (run.error) fail(`Couldn't run ${SSH}: ${run.error.message}`)
  const failure = describeRemoteFailure({ status: run.status, stdout: run.stdout, stderr: run.stderr, on, checkoutWord })
  if (failure) fail(failure)
  let out = withoutMarkers(run.stdout)
  if (plan.copyBack && run.status === 0) {
    const copy = spawnSync(SSH, plan.copyBack.ssh, { maxBuffer: 256 * 1024 * 1024 })
    if (copy.status !== 0) fail(`${plan.command} ran on ${on.host}, but copying ${plan.copyBack.remote} back failed${copy.stderr?.length ? `: ${String(copy.stderr).trim()}` : '.'}`)
    mkdirSync(path.dirname(plan.copyBack.local), { recursive: true })
    writeFileSync(plan.copyBack.local, copy.stdout)
    out = out.split(plan.copyBack.remote).join(plan.copyBack.local)
  }
  process.stdout.write(out)
  process.stderr.write(run.stderr)
  process.exit(run.status ?? 1)
}

if (opts.on !== undefined) runOnAnother()

const READ_ONLY = new Set(['shot', 'eval', 'status'])
if (live && !READ_ONLY.has(command)) fail(`--live is for looking only (shot, eval, status); "${command}" would act in your session.`)

switch (command) {
  case 'start': await start(); break
  case 'connect': await connect(rest); break
  case 'stop': await stopCopy(); console.log('Stopped.'); break
  case 'status': { const page = await mainPage(); console.log(JSON.stringify({ url: endpoint(), title: await page.title(), piPanels: await page.locator('[data-pi-transcript]').count() })); break }
  case 'shot': {
    const page = await mainPage(), selector = opts.selector, file = path.resolve(rest[0] ?? 'app.png')
    await shot(page, selector, file)
    console.log(file); break
  }
  case 'eval': { const page = await mainPage(); console.log(JSON.stringify(await page.evaluate(rest.join(' ')), null, 2)); break }
  case 'click': await act(rest[0], target => target.click({ timeout: 10_000 })); break
  case 'fill': await act(rest[0], target => target.fill(rest.slice(1).join(' '), { timeout: 10_000 })); break
  case 'press': await (await mainPage()).keyboard.press(rest[0]); break
  case 'pi': await pi(rest.join(' ')); break
  case 'wait-turn': await waitTurn(); break
  case 'reload': { const page = await mainPage(); await page.reload(); await page.waitForFunction(() => !!window.__cateE2E, null, { timeout: 60_000 }); break }
  default: {
    // The usage: the comment at the top of this file.
    const lines = readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n')
    console.log(lines.slice(1, lines.findIndex((line, i) => i > 0 && !line.startsWith('//'))).map(line => line.replace(/^\/\/ ?/, '')).join('\n'))
  }
}
// Disconnect without closing the app.
process.exit(0)
