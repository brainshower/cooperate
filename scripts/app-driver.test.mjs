// The app driver's server and joining copies (Always-On Server REQ-028 AC4; Test Plan
// T-U-23.2.25): `--serve` / `--join` / `--as` parse to the right copy, and each copy
// has its own profile, serve folder, runtime install and sign-ins, apart from the own
// copy, whose behaviour is unchanged. Pure: nothing is launched or written.
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { BRAND } from './brand.mjs'
import { driverRole, parseDriverArgs } from './appDriverCommands.mjs'
import { DRIVER_COPIES, appDriverPaths, driverCopy, driverCopyEnv } from './appDriverPaths.mjs'

const MAC = { platform: 'darwin', homedir: '/Users/tester' }
const ROOT = path.join('/Users/tester/Library/Application Support', BRAND.pinned.userDataDirName)
const AGENT = BRAND.pinned.agentDirName
const roleOf = (...words) => driverRole(parseDriverArgs(words).opts)

describe('app driver copies: parsing', () => {
  it('T-U-23.2.25 start --serve and start --join pick the server and joining copies', () => {
    expect(parseDriverArgs(['start', '--serve'])).toEqual({ command: 'start', rest: [], opts: { serve: true } })
    expect(roleOf('start', '--serve')).toBe('serve')
    expect(roleOf('start', '--join')).toBe('join')
    expect(roleOf('start', '--join', '--fresh', '--workspace', '/tmp/w')).toBe('join')
  })

  it('T-U-23.2.25 --as targets either copy from any command, and --serve / --join work there too', () => {
    expect(roleOf('shot', 'a.png', '--as', 'serve')).toBe('serve')
    expect(roleOf('eval', '1+1', '--as', 'join')).toBe('join')
    expect(roleOf('stop', '--join')).toBe('join')
    expect(roleOf('status', '--as', 'own')).toBe('own')
    expect(roleOf('status', '--serve', '--as', 'serve')).toBe('serve')
    expect(parseDriverArgs(['click', '#x', '--as', 'serve']).rest).toEqual(['#x'])
  })

  it('T-U-23.2.25 no copy named means the own copy, as before', () => {
    expect(roleOf('start')).toBe('own')
    expect(roleOf('shot', 'a.png', '--live')).toBe('own')
  })

  it('T-U-23.2.25 refuses two copies at once, an unknown or missing --as, and --live with a copy', () => {
    expect(() => roleOf('start', '--serve', '--join')).toThrow(/Choose one copy/)
    expect(() => roleOf('start', '--serve', '--as', 'join')).toThrow(/Choose one copy/)
    expect(() => roleOf('status', '--as', 'server')).toThrow(/--as needs one of/)
    expect(() => roleOf('status', '--as')).toThrow(/--as needs one of/)
    expect(() => roleOf('shot', 'a.png', '--live', '--serve')).toThrow(/--live/)
  })
})

describe('app driver copies: folders and sign-ins', () => {
  const own = driverCopy('own', MAC)
  const serve = driverCopy('serve', MAC)
  const join = driverCopy('join', MAC)
  const paths = appDriverPaths(MAC)

  it('T-U-23.2.25 the own copy keeps its folder, port and your shared sign-ins', () => {
    expect(own).toMatchObject({ home: paths.home, profile: paths.profile, state: paths.state, port: 9339, runtimeRoot: null, isolatedSignIns: false })
    expect(own.authFile).toBe(path.join(paths.devProfile, AGENT, 'auth.json'))
    expect(own.copyFromDev).toEqual([`${AGENT}/models.json`, 'search-api-keys.json', 'settings.json'])
    expect(own.removeProfileAuth).toBe(true)
    expect(own.emptySignIns).toEqual([])
  })

  it('T-U-23.2.25 each copy picks its own profile, state, port, serve folder and runtime install', () => {
    expect(serve).toMatchObject({
      home: path.join(ROOT, 'Driver-serve'), profile: path.join(ROOT, 'Driver-serve', 'profile'), state: path.join(ROOT, 'Driver-serve', 'driver.json'),
      port: 9340, serveRoot: path.join(ROOT, 'Driver-serve', 'serve'), runtimeRoot: path.join(ROOT, 'Driver-serve', 'runtime'),
    })
    expect(join).toMatchObject({
      home: path.join(ROOT, 'Driver-join'), profile: path.join(ROOT, 'Driver-join', 'profile'), state: path.join(ROOT, 'Driver-join', 'driver.json'),
      port: 9341, serveRoot: path.join(ROOT, 'Driver-join', 'serve'), runtimeRoot: path.join(ROOT, 'Driver-join', 'runtime'),
    })
    for (const key of ['home', 'profile', 'state', 'port', 'serveRoot']) expect(new Set([own[key], serve[key], join[key]]).size).toBe(3)
    expect(Object.values(DRIVER_COPIES).map(copy => copy.port)).toEqual([9339, 9340, 9341])
  })

  it('T-U-23.2.25 the joining copy is pointed at the server copy\'s serve folder; the others at none', () => {
    expect(join.joinServeRoot).toBe(serve.serveRoot)
    expect(serve.joinServeRoot).toBeNull()
    expect(own.joinServeRoot).toBeNull()
  })

  it('T-U-23.2.25 the server and joining copies have empty sign-ins of their own, never yours', () => {
    for (const copy of [serve, join]) {
      expect(copy.isolatedSignIns).toBe(true)
      expect(copy.authFile).toBe(path.join(copy.profile, AGENT, 'auth.json'))
      expect(copy.authFile.startsWith(paths.devProfile)).toBe(false)
      expect(copy.emptySignIns).toEqual([`${AGENT}/auth.json`, `${AGENT}/models.json`])
      expect(copy.copyFromDev).toEqual(['settings.json'])
      expect(copy.removeProfileAuth).toBe(false)
    }
  })

  it('refuses an unknown copy', () => {
    expect(() => driverCopy('nope', MAC)).toThrow(/Unknown copy/)
  })
})

describe('app driver copies: environment', () => {
  const base = {
    PATH: '/bin', ELECTRON_RUN_AS_NODE: '1', ANTHROPIC_API_KEY: 'k', ANTHROPIC_OAUTH_TOKEN: 't', AWS_PROFILE: 'p',
    CATE_E2E_RUNTIME_ROOT: '/elsewhere', CATE_E2E_JOIN_SERVE_ROOT: '/stale',
  }

  it('T-U-23.2.25 the server and joining copies start on their own folders, without provider keys', () => {
    const serve = driverCopy('serve', MAC)
    const join = driverCopy('join', MAC)
    const serveEnv = driverCopyEnv(serve, { base, tarball: '/t.tgz' })
    expect(serveEnv).toMatchObject({
      CATE_E2E: '1', CATE_E2E_USER_DATA: serve.profile, CATE_E2E_AUTH_FILE: serve.authFile, CATE_SERVE_ROOT: serve.serveRoot,
      CATE_E2E_RUNTIME_ROOT: serve.runtimeRoot, CATE_E2E_RUNTIME_TARBALL: '/t.tgz', PATH: '/bin',
    })
    expect(serveEnv).not.toHaveProperty('CATE_E2E_JOIN_SERVE_ROOT')
    const joinEnv = driverCopyEnv(join, { base })
    expect(joinEnv).toMatchObject({ CATE_E2E_USER_DATA: join.profile, CATE_SERVE_ROOT: join.serveRoot, CATE_E2E_RUNTIME_ROOT: join.runtimeRoot, CATE_E2E_JOIN_SERVE_ROOT: serve.serveRoot })
    for (const env of [serveEnv, joinEnv]) {
      for (const key of ['ELECTRON_RUN_AS_NODE', 'ANTHROPIC_API_KEY', 'ANTHROPIC_OAUTH_TOKEN', 'AWS_PROFILE']) expect(env).not.toHaveProperty(key)
    }
  })

  it('T-U-23.2.25 the server copy has a home folder of its own, so what is browsed on it is never your real folders (INV-08)', () => {
    const serve = driverCopy('serve', MAC)
    const env = driverCopyEnv(serve, { base: { ...base, HOME: '/Users/you', ZDOTDIR: '/Users/you/.zsh', XDG_CONFIG_HOME: '/Users/you/.config' } })
    expect(serve.homeDir).toBe(path.join(serve.home, 'home'))
    expect(env).toMatchObject({ HOME: serve.homeDir, CATE_E2E_JOURNAL_HOME: serve.homeDir })
    expect(env).not.toHaveProperty('ZDOTDIR')
    expect(env).not.toHaveProperty('XDG_CONFIG_HOME')
    // The joining and own copies keep yours; so does a server copy started for another computer.
    expect(driverCopyEnv(driverCopy('join', MAC), { base: { ...base, HOME: '/Users/you' } }).HOME).toBe('/Users/you')
    expect(driverCopy('serve', { ...MAC, onAnother: true }).homeDir).toBeNull()
  })

  it('T-U-23.2.25 the own copy\'s environment is as before: your sign-ins, the inherited runtime root and keys', () => {
    const own = driverCopy('own', MAC)
    const env = driverCopyEnv(own, { base, bundle: '/r.cjs' })
    expect(env).toMatchObject({
      CATE_E2E: '1', CATE_E2E_USER_DATA: own.profile, CATE_E2E_AUTH_FILE: own.authFile, NODE_ENV: 'production',
      CATE_E2E_RUNTIME_BUNDLE: '/r.cjs', CATE_E2E_RUNTIME_ROOT: '/elsewhere', ANTHROPIC_API_KEY: 'k',
    })
    expect(env).not.toHaveProperty('ELECTRON_RUN_AS_NODE')
    expect(env).not.toHaveProperty('CATE_E2E_JOIN_SERVE_ROOT')
    expect(env).not.toHaveProperty('CATE_E2E_RUNTIME_TARBALL')
  })
})

// Always-On Server Fixes REQ-020 AC1, AC3, AC5 (Test Plan T-I-23.3.21): `--on`
// against this machine through a stand-in ssh, which runs the command here, so
// no test opens SSH to a real host. It launches a real server copy from the
// build (npm run build first), in a temporary app data folder and on ports of
// its own, so it never meets the real Driver copies or anyone's profile.
// A fresh clone and CI's unit test jobs have no build: there it is skipped with a note.
// CI's build job sets EXPECT_BUILT_APP, so it still fails without one. The test that launches the copy runs
// on a developer's computer only: a CI runner has no display (Linux) and is too slow
// to have the copy serving within its 60 s (macOS), and the driver is a local tool.
const BUILT = existsSync(path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), 'dist', 'main', 'index.js'))
const SKIP_BUILT = !BUILT && !process.env.EXPECT_BUILT_APP
if (SKIP_BUILT) console.warn('T-I-23.3.21 skipped: it launches the built app; run npm run build first.')
describe.skipIf(SKIP_BUILT)('app driver --on through a stand-in ssh', () => {
  const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const PORT_BASE = 9460
  let tmp, dataRoot, standIn, standInLog, env
  const driver = (...args) => spawnSync(process.execPath, ['scripts/app-driver.mjs', ...args], { cwd: REPO, env, encoding: 'utf8', timeout: 150_000 })
  const serveState = () => path.join(dataRoot, BRAND.pinned.userDataDirName, 'Driver-serve', 'driver.json')
  const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }

  beforeAll(() => {
    if (!existsSync(path.join(REPO, 'dist', 'main', 'index.js'))) throw new Error('T-I-23.3.21 launches the built app: run npm run build first.')
    tmp = mkdtempSync(path.join(os.tmpdir(), 'app-driver-on-'))
    dataRoot = path.join(tmp, 'data')
    standIn = path.join(tmp, 'ssh')
    standInLog = path.join(tmp, 'ssh.log')
    writeFileSync(standIn, [
      '#!/bin/sh',
      '# A stand-in for ssh: it takes ssh\'s options and host and runs the command on',
      '# this machine. Only made-up .invalid hosts; one ending in unreachable.invalid',
      '# answers as ssh does when it can\'t connect.',
      'while [ $# -gt 0 ]; do case "$1" in --) shift; break ;; -o|-p|-i|-l) shift 2 ;; -*) shift ;; *) break ;; esac; done',
      'host=$1; shift',
      'case "$host" in',
      '  *unreachable.invalid) echo "ssh: connect to host ${host#*@} port 22: Operation timed out" >&2; exit 255 ;;',
      '  *.invalid) ;;',
      '  *) echo "stand-in ssh: not a made-up host ($host)" >&2; exit 255 ;;',
      'esac',
      'echo "$host" >> "$STAND_IN_LOG"',
      'exec /bin/sh -c "$*"',
      '',
    ].join('\n'), { mode: 0o755 })
    env = {
      ...process.env, APP_DRIVER_SSH: standIn, STAND_IN_LOG: standInLog, APP_DRIVER_DATA_ROOT: dataRoot,
      APP_DRIVER_PORT_BASE: String(PORT_BASE), SHELL: '/bin/sh',
    }
  })

  afterAll(() => {
    // Whatever the test reached, no copy is left running.
    const state = existsSync(serveState()) ? JSON.parse(readFileSync(serveState(), 'utf8')) : null
    if (state && alive(state.pid)) { try { process.kill(-state.pid, 'SIGKILL') } catch { /* gone */ } }
    if (tmp) rmSync(tmp, { recursive: true, force: true })
  })

  it('T-I-23.3.21 says plainly when the other computer can\'t be reached, or its checkout isn\'t built', () => {
    const unreachable = driver('status', '--serve', '--on', 'tester@unreachable.invalid', '--checkout', REPO)
    expect(unreachable.status).toBe(1)
    expect(unreachable.stderr).toContain("Can't reach unreachable.invalid over SSH (connect to host unreachable.invalid port 22: Operation timed out).")
    // A checkout there that was never built: the scripts and packages, no dist.
    const unbuilt = path.join(tmp, 'unbuilt')
    mkdirSync(path.join(unbuilt, 'scripts'), { recursive: true })
    mkdirSync(path.join(unbuilt, 'node_modules', 'playwright'), { recursive: true })
    writeFileSync(path.join(unbuilt, 'scripts', 'app-driver.mjs'), '')
    const notBuilt = driver('start', '--serve', '--on', 'tester@box.invalid', '--checkout', unbuilt)
    expect(notBuilt.status).toBe(1)
    expect(notBuilt.stderr).toContain(`The checkout on box.invalid isn't built: run npm run build in '${unbuilt}' there.`)
    const none = driver('status', '--on', 'tester@box.invalid', '--checkout', path.join(tmp, 'nowhere'))
    expect(none.stderr).toContain(`There is no checkout at '${path.join(tmp, 'nowhere')}' on box.invalid.`)
    expect(existsSync(serveState())).toBe(false)
  })

  it.skipIf(process.env.CI)('T-I-23.3.21 start --serve, status, shot and stop work there, and the copy is in test mode with its own profile', { timeout: 240_000 }, () => {
    const on = ['--serve', '--on', 'tester@box.invalid', '--checkout', REPO]
    const started = driver('start', ...on)
    expect(started.stderr).toBe('')
    expect(started.status).toBe(0)
    expect(started.stdout).toMatch(/^Started \(pid \d+, port 9461\)/)
    // Each command went through ssh, to the host named.
    expect(readFileSync(standInLog, 'utf8').trim().split('\n').at(-1)).toBe('tester@box.invalid')

    const status = driver('status', ...on)
    expect(status.status).toBe(0)
    expect(JSON.parse(status.stdout)).toMatchObject({ url: 'http://127.0.0.1:9461' })

    // The screenshot is written there and copied back here, under the name asked for.
    const shot = path.join(tmp, 'shots', 'server.png')
    const shotRun = driver('shot', shot, ...on)
    expect(shotRun.status, shotRun.stderr).toBe(0)
    expect(shotRun.stdout.trim()).toBe(shot)
    expect(readFileSync(shot).subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))

    // Test mode: the app's test harness is there, and the copy runs on its own
    // profile in the temporary folder, off-screen (CATE_E2E keeps every window hidden).
    expect(JSON.parse(driver('eval', '!!window.__cateE2E', ...on).stdout)).toBe(true)
    const { pid } = JSON.parse(readFileSync(serveState(), 'utf8'))
    const copyEnv = spawnSync('ps', ['eww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).stdout
    expect(copyEnv).toContain('CATE_E2E=1')
    expect(copyEnv).toContain(`CATE_E2E_USER_DATA=${path.join(dataRoot, BRAND.pinned.userDataDirName, 'Driver-serve', 'profile')}`)
    expect(copyEnv).toContain(`CATE_E2E_RUNTIME_ROOT=${path.join(dataRoot, BRAND.pinned.userDataDirName, 'Driver-serve', 'runtime')}`)

    const stopped = driver('stop', ...on)
    expect(stopped.status).toBe(0)
    expect(stopped.stdout.trim()).toBe('Stopped.')
    expect(alive(pid)).toBe(false)
    // Nothing it started is left: its whole process group is gone.
    expect(alive(-pid)).toBe(false)
  })
})
