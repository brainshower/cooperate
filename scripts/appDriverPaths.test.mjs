// The app driver's folders come from the brand registry (Phase 20, REQ-005;
// Test Plan T-U-20.1.10). Pure paths: nothing is launched or written.
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BRAND } from './brand.mjs'
import { OTHER_COMPUTER_PROBE, appDataRoot, appDriverPaths, driverCopy, driverCopyEnv, driverWhere, isServing, otherComputerCopy, parseOtherComputer, SERVING_FILES } from './appDriverPaths.mjs'

const SWAPPED = { ...BRAND, pinned: { ...BRAND.pinned, userDataDirName: 'ZzUserData', agentDirName: 'zzagent' } }
const MAC = { platform: 'darwin', homedir: '/Users/tester' }

// This computer's XDG_CONFIG_HOME (CI runners set one) must not reach paths built
// from the values given: each test pins it to a folder no expected path uses.
beforeEach(() => { vi.stubEnv('XDG_CONFIG_HOME', '/fixture/this-computer-xdg') })
afterEach(() => { vi.unstubAllEnvs() })

describe('app driver paths', () => {
  it('T-U-20.1.10 Dev and Driver are built from the registry app data folder name', () => {
    const paths = appDriverPaths({ brand: SWAPPED, ...MAC })
    const appData = '/Users/tester/Library/Application Support'
    expect(paths.devProfile).toBe(path.join(appData, 'ZzUserData', 'Dev'))
    expect(paths.home).toBe(path.join(appData, 'ZzUserData', 'Driver'))
    expect(paths.profile).toBe(path.join(appData, 'ZzUserData', 'Driver', 'profile'))
    expect(paths.state).toBe(path.join(appData, 'ZzUserData', 'Driver', 'driver.json'))
    expect(paths.agentDirName).toBe('zzagent')
    expect(JSON.stringify(paths)).not.toContain(BRAND.pinned.userDataDirName)
  })

  it('T-U-20.1.10 the default is the real registry', () => {
    const paths = appDriverPaths(MAC)
    expect(paths.devProfile).toBe(path.join('/Users/tester/Library/Application Support', BRAND.pinned.userDataDirName, 'Dev'))
    expect(paths.agentDirName).toBe(BRAND.pinned.agentDirName)
  })

  it('T-U-20.1.10 Linux uses XDG_CONFIG_HOME, else ~/.config', () => {
    expect(appDataRoot({ platform: 'linux', homedir: '/home/t', xdgConfigHome: '/xdg' })).toBe('/xdg')
    expect(appDataRoot({ platform: 'linux', homedir: '/home/t', xdgConfigHome: '' })).toBe(path.join('/home/t', '.config'))
    expect(appDriverPaths({ brand: SWAPPED, platform: 'linux', homedir: '/home/t', xdgConfigHome: '' }).home).toBe(path.join('/home/t', '.config', 'ZzUserData', 'Driver'))
    // Given no value, this computer's own XDG_CONFIG_HOME is the one used.
    expect(appDataRoot({ platform: 'linux', homedir: '/home/t' })).toBe('/fixture/this-computer-xdg')
  })
})

// Always-On Server Fixes REQ-020 AC3, AC4 (Test Plan T-U-23.3.18, PV): the copies'
// profile, serve and runtime folders on the other computer, for its own platform
// and home, never the installed app's.
describe('app driver paths on the other computer', () => {
  const DARWIN = { platform: 'darwin', homedir: '/fixture/local-account' }
  const LINUX = { platform: 'linux', homedir: '/fixture/remote-account' }
  const NAME = BRAND.pinned.userDataDirName
  /** The installed app's own places there: its profile, serve folder and runtime install. */
  const installed = computer => ({
    profile: path.join(appDataRoot(computer), NAME),
    serve: path.join(computer.homedir, BRAND.pinned.homeDirName, 'serve'),
    runtime: path.join(computer.homedir, BRAND.pinned.homeDirName, 'runtime'),
  })

  it('T-U-23.3.18 the probe\'s answer gives the platform, the home and the XDG folder', () => {
    expect(OTHER_COMPUTER_PROBE).toBe(`uname -s; printf '%s\\n' "$HOME" "\${XDG_CONFIG_HOME:-}"`)
    expect(parseOtherComputer('Darwin\n/fixture/local-account\n\n')).toStrictEqual({ platform: 'darwin', homedir: '/fixture/local-account', xdgConfigHome: undefined })
    expect(parseOtherComputer('Linux\n/fixture/remote-account\n/fixture/remote-account/.cfg\n')).toStrictEqual({ platform: 'linux', homedir: '/fixture/remote-account', xdgConfigHome: '/fixture/remote-account/.cfg' })
    // Any other system is the only other platform the server supports.
    expect(parseOtherComputer('FreeBSD\n/home/m\n')).toMatchObject({ platform: 'linux' })
    expect(parseOtherComputer('')).toBeNull()
    expect(parseOtherComputer('Linux\nnot-a-path\n')).toBeNull()
  })

  for (const [name, computer, appData] of [
    ['darwin', DARWIN, '/fixture/local-account/Library/Application Support'],
    ['linux', LINUX, '/fixture/remote-account/.config'],
  ]) {
    it(`T-U-23.3.18 ${name}: each copy has its own profile, serve folder and runtime install there`, () => {
      for (const role of ['own', 'serve', 'join']) {
        const copy = otherComputerCopy(role, computer)
        const folder = { own: 'Driver', serve: 'Driver-serve', join: 'Driver-join' }[role]
        expect(copy).toMatchObject({
          home: path.join(appData, NAME, folder),
          profile: path.join(appData, NAME, folder, 'profile'),
          serveRoot: path.join(appData, NAME, folder, 'serve'),
          // Run there, even the own copy installs the runtime in its own folder.
          runtimeRoot: path.join(appData, NAME, folder, 'runtime'),
        })
      }
    })

    it(`T-U-23.3.18 ${name}: no copy's folder there is the installed app's`, () => {
      const app = installed(computer)
      for (const role of ['own', 'serve', 'join']) {
        const copy = otherComputerCopy(role, computer)
        expect(copy.profile).not.toBe(app.profile)
        for (const folder of [copy.profile, copy.serveRoot, copy.runtimeRoot]) {
          expect(folder.startsWith(app.serve)).toBe(false)
          expect(folder.startsWith(app.runtime)).toBe(false)
          expect(folder.startsWith(path.join(computer.homedir, BRAND.pinned.homeDirName))).toBe(false)
        }
      }
    })
  }

  it('T-U-23.3.18 linux follows XDG_CONFIG_HOME there; an empty one means ~/.config', () => {
    expect(otherComputerCopy('serve', { ...LINUX, xdgConfigHome: '/fixture/remote-account/.cfg' }).serveRoot).toBe(path.join('/fixture/remote-account/.cfg', NAME, 'Driver-serve', 'serve'))
    expect(otherComputerCopy('serve', { ...LINUX, xdgConfigHome: '' }).serveRoot).toBe(path.join('/fixture/remote-account/.config', NAME, 'Driver-serve', 'serve'))
  })

  it('T-U-23.3.18 a joining copy for another computer is pointed at that computer\'s server copy, by host', () => {
    const join = driverCopy('join', MAC)
    const there = otherComputerCopy('serve', LINUX).serveRoot
    const env = driverCopyEnv(join, { base: { PATH: '/bin', CATE_E2E_JOIN_HOST: 'stale' }, joinServer: { host: 'box', serveRoot: there } })
    expect(env).toMatchObject({ CATE_E2E_JOIN_SERVE_ROOT: there, CATE_E2E_JOIN_HOST: 'box' })
    // Without one it joins this computer's server copy only, as before.
    const plain = driverCopyEnv(join, { base: { PATH: '/bin', CATE_E2E_JOIN_HOST: 'stale' } })
    expect(plain.CATE_E2E_JOIN_SERVE_ROOT).toBe(driverCopy('serve', MAC).serveRoot)
    expect(plain).not.toHaveProperty('CATE_E2E_JOIN_HOST')
    // Only a joining copy takes one.
    expect(driverCopyEnv(driverCopy('serve', MAC), { base: {}, joinServer: { host: 'box', serveRoot: there } })).not.toHaveProperty('CATE_E2E_JOIN_HOST')
  })

  it('T-U-23.3.18 app-driver\'s own tests move every folder and port away from the real ones', () => {
    expect(driverWhere({ APP_DRIVER_DATA_ROOT: '/tmp/d', APP_DRIVER_PORT_BASE: '9450', APP_DRIVER_REMOTE: '1' })).toStrictEqual({ dataRoot: '/tmp/d', portBase: 9450, onAnother: true })
    expect(driverWhere({})).toStrictEqual({})
    const serve = driverCopy('serve', { ...MAC, ...driverWhere({ APP_DRIVER_DATA_ROOT: '/tmp/d', APP_DRIVER_PORT_BASE: '9450' }) })
    expect(serve).toMatchObject({ home: path.join('/tmp/d', NAME, 'Driver-serve'), port: 9451 })
    expect(appDriverPaths({ ...MAC, dataRoot: '/tmp/d' }).devProfile).toBe(path.join('/tmp/d', NAME, 'Dev'))
  })
})

describe('app driver: a server copy is started when it serves', () => {
  it('T-U-23.3.19 serving needs both files, written by this start; files left from an earlier start, or one missing, are not serving', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'driver-serve-'))
    try {
      const since = Date.now() - 1000
      expect(isServing(root, since)).toBe(false)
      writeFileSync(path.join(root, 'serve.json'), '{}')
      expect(isServing(root, since)).toBe(false)
      writeFileSync(path.join(root, 'bridge'), '#!/bin/sh\n')
      expect(isServing(root, since)).toBe(true)
      const earlier = new Date(since - 60_000)
      utimesSync(path.join(root, 'bridge'), earlier, earlier)
      expect(isServing(root, since)).toBe(false)
      // The names are the server's own (src/main/serve/joinServer.ts).
      expect(SERVING_FILES).toStrictEqual(['serve.json', 'bridge'])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('app driver: a copy shown for a person', () => {
  it('T-U-23.3.19 a copy is hidden unless started visible, whatever the calling shell has set', () => {
    const copy = driverCopy('serve', { ...MAC, dataRoot: '/tmp/d' })
    expect(driverCopyEnv(copy, { base: { CATE_PERF_VISIBLE: '1' } }).CATE_PERF_VISIBLE).toBeUndefined()
    expect(driverCopyEnv(copy, { base: {}, visible: true }).CATE_PERF_VISIBLE).toBe('1')
  })
})

// A copy's runtime keeps the extensions it installs in the copy's own folder, never the
// home's (~/.cooperate/extensions, your app's); `--agent-shell` gives a coding agent's
// terminal a plain shell, so a step can run the CLI as an agent with no real agent.
describe('app driver: what a server or joining copy installs stays its own', () => {
  const VARIABLE = `${BRAND.pinned.envPrefix}EXTENSIONS_ROOT`
  it('the server and joining copies each have their own extensions root; the own copy keeps what it was given', () => {
    for (const role of ['serve', 'join']) {
      const copy = driverCopy(role, MAC)
      expect(copy.extensionsRoot).toBe(path.join(copy.home, 'host-extensions'))
      expect(driverCopyEnv(copy, { base: { [VARIABLE]: '/Users/tester/.cooperate/extensions' } })[VARIABLE]).toBe(copy.extensionsRoot)
    }
    expect(driverCopy('own', MAC).extensionsRoot).toBeNull()
    expect(driverCopyEnv(driverCopy('own', MAC), { base: {} })).not.toHaveProperty(VARIABLE)
  })

  it('agent shells are on only when asked for', () => {
    const copy = driverCopy('serve', MAC)
    expect(driverCopyEnv(copy, { base: { CATE_E2E_AGENT_SHELL: '1' } })).not.toHaveProperty('CATE_E2E_AGENT_SHELL')
    expect(driverCopyEnv(copy, { base: {}, agentShell: true }).CATE_E2E_AGENT_SHELL).toBe('1')
  })
})
