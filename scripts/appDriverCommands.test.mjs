// REQ-019 (Remote Connection, phase 23): the app driver's `start --restore` and
// `connect` parsing. T-U-23.1.34.
// Test Plans: remote-connection §4.7.2, remote-works-like-local §4.4.1, always-on-server-fixes §4.6.2, always-on-server-fixes §4.8.2
import { describe, expect, it } from 'vitest'
import { buildConnectSpec, connectSpecForTarget, parseSshTarget } from '../src/renderer/lib/sshTarget'
import { servePlatform } from '../src/main/serve/platform'
import { VIRTUAL_SCREEN } from '../src/main/serve/headlessStart'
import {
  CONNECT_SETTLED, DARWIN_SESSION_CHECK, LINUX_TAKE_SESSION_DISPLAY, REMOTE_MARKERS, copyArgs, copyLaunch, describeConnectState, describeRemoteFailure,
  joinConnectProblem, parseConnectArgs, parseDriverArgs, parseOnTarget, remoteCheckoutWord, remoteInvocation, sshArgs, startPlan, keepAwakeArgs, viewportShowing, TURN_START_TIMEOUT_MS,
  turnStartTimeoutMs, turnWatch, withoutMarkers,
} from './appDriverCommands.mjs'
import { driverCopy, driverCopyEnv } from './appDriverPaths.mjs'

const parse = (...words) => { const { command, rest, opts } = parseDriverArgs(words); return { command, rest, opts } }

describe('app driver start', () => {
  it('T-U-23.1.34 start --restore skips the scratch folder and the trust click; plain start keeps both', () => {
    expect(startPlan(parse('start', '--restore').opts)).toStrictEqual({ restore: true, chooser: false, openScratchWorkspace: false, acceptTrust: false })
    expect(startPlan(parse('start').opts)).toStrictEqual({ restore: false, chooser: false, openScratchWorkspace: true, acceptTrust: true })
    expect(startPlan(parse('start', '--workspace', '/tmp/x', '--fresh').opts)).toMatchObject({ openScratchWorkspace: true })
  })

  it('T-U-23.4.24 start opens a workspace by default; --chooser starts at the Workspace Chooser with nothing opened', () => {
    // Default: the copy starts on a workspace (its scratch folder), with no chooser.
    expect(startPlan(parse('start').opts)).toMatchObject({ chooser: false, openScratchWorkspace: true })
    expect(driverCopyEnv(driverCopy('own', { platform: 'darwin', homedir: '/Users/tester' }), { base: { CATE_E2E_START: 'chooser' } }).CATE_E2E_START).toBeUndefined()
    // --chooser: no scratch folder, no trust click, and the copy is told to start at the chooser.
    expect(startPlan(parse('start', '--chooser').opts)).toStrictEqual({ restore: false, chooser: true, openScratchWorkspace: false, acceptTrust: false })
    expect(driverCopyEnv(driverCopy('own', { platform: 'darwin', homedir: '/Users/tester' }), { base: {}, chooser: true }).CATE_E2E_START).toBe('chooser')
  })

  it('T-U-23.3.42 a panel out of view is brought in from where the canvas keeps it, at any zoom', () => {
    expect(viewportShowing({ x: 360, y: 4240 })).toStrictEqual({ x: -280, y: -4160 })
    expect(viewportShowing({ x: 360, y: 4240 }, 0.5)).toStrictEqual({ x: -100, y: -2040 })
    expect(viewportShowing({ x: 0, y: 0 })).toStrictEqual({ x: 80, y: 80 })
  })

  it('T-U-23.3.42 a copy keeps its Mac from idle sleep while it runs, but a closed lid still sleeps it (no -s)', () => {
    expect(keepAwakeArgs(4321)).toStrictEqual(['-dim', '-w', '4321'])
    expect(keepAwakeArgs(4321).join(' ')).not.toMatch(/-\w*s/)
  })

  it('keeps the existing options working', () => {
    const { command, rest, opts } = parse('shot', 'a.png', '--selector', '#x', '--live')
    expect(command).toBe('shot')
    expect(rest).toStrictEqual(['a.png'])
    expect(opts).toMatchObject({ selector: '#x', live: true })
  })
})

describe('app driver connect', () => {
  it('T-U-23.1.34 connect user@host:2222 /path --key k --setup carries what the Connect form would parse', () => {
    const { command, rest, opts } = parse('connect', 'user@host:2222', '/srv/project', '--key', '/keys/id', '--setup')
    expect(command).toBe('connect')
    const args = parseConnectArgs(rest, opts)
    expect(args).toStrictEqual({ target: 'user@host:2222', remotePath: '/srv/project', keyPath: '/keys/id', setup: true })
    // The app splits the address with the form's own parser.
    expect(parseSshTarget(args.target)).toStrictEqual({ user: 'user', host: 'host', port: '2222' })
    // ...and builds the spec the Connect form builds for the same fields.
    const spec = connectSpecForTarget(args)
    expect(spec).toStrictEqual(buildConnectSpec('server', {
      host: 'host', user: 'user', port: '2222', remotePath: '/srv/project', keyPath: '/keys/id',
      passphrase: '', useAgent: true, distro: '', distroPath: '',
    }))
    expect(spec).toStrictEqual({ kind: 'server', host: 'host', user: 'user', port: 2222, remotePath: '/srv/project', auth: { keyPath: '/keys/id', passphrase: undefined, useAgent: true } })
  })

  it('accepts a bare host without key or setup', () => {
    const { rest, opts } = parse('connect', 'box', '/home/dev')
    expect(parseConnectArgs(rest, opts)).toStrictEqual({ target: 'box', remotePath: '/home/dev', setup: false })
  })

  it('T-U-23.1.34 rejects bad targets, relative paths and missing arguments', () => {
    const bad = (...words) => { const { rest, opts } = parse('connect', ...words); return () => parseConnectArgs(rest, opts) }
    expect(bad()).toThrow(/Usage/)
    expect(bad('host')).toThrow(/Usage/)
    expect(bad('user@', '/p')).toThrow(/No host/)
    expect(bad(':2222', '/p')).toThrow(/No host/)
    expect(bad('host', 'relative/path')).toThrow(/absolute/)
    expect(bad('host', '/p', 'extra')).toThrow(/Unexpected/)
    expect(bad('host', '/p', '--key')).toThrow(/--key/)
  })

  it('T-U-23.1.34 connect settles on connected and on every stop state, and names each in plain words', () => {
    for (const phase of ['connected', 'missing', 'unreachable', 'disconnected', 'incompatible', 'updateNeeded', 'notRunning', 'cantStart']) expect(CONNECT_SETTLED.has(phase)).toBe(true)
    for (const phase of ['connecting', 'installing', 'reconnecting']) expect(CONNECT_SETTLED.has(phase)).toBe(false)
    expect(describeConnectState('missing')).toBe('not set up')
    expect(describeConnectState('unreachable')).toBe('unreachable')
    expect(describeConnectState('connected')).toBe('connected')
    expect(describeConnectState('incompatible')).toBe("doesn't work with this computer")
    expect(describeConnectState('updateNeeded')).toBe('update needed')
    // A joining copy's states (Always-On Server).
    expect(describeConnectState('notRunning')).toBe('not running there')
    expect(describeConnectState('cantStart')).toBe("couldn't start there")
  })
})

// Always-On Server Fixes REQ-020 AC1, AC2, AC5 (Test Plan T-U-23.3.17): `--on
// user@host` runs the same command with the checkout on another computer over
// SSH, copies back a file it writes, and says plainly when it can't. Pure:
// nothing is run.
describe('app driver --on another computer', () => {
  const run = (words, extra = {}) => {
    const argv = words
    const { opts } = parseDriverArgs(argv)
    const on = parseOnTarget(opts.on)
    const checkoutWord = remoteCheckoutWord({ checkout: opts.checkout, localRepo: '/Users/me/Projects/notes-app/app', homedir: '/Users/me' })
    return { on, checkoutWord, plan: remoteInvocation({ argv, on, checkoutWord, runId: 'r1', cwd: '/Users/me/work', ...extra }) }
  }

  it('T-U-23.3.17 --on [user@]host[:port] is parsed, and a bad one refused in plain words', () => {
    expect(parseDriverArgs(['status', '--on', 'fixture-user@mini:2222', '--serve']).opts).toMatchObject({ on: 'fixture-user@mini:2222', serve: true })
    expect(parseOnTarget('fixture-user@mini:2222')).toStrictEqual({ user: 'fixture-user', host: 'mini', port: '2222', target: 'fixture-user@mini:2222' })
    expect(parseOnTarget('laptop.tail1234.ts.net')).toMatchObject({ user: undefined, host: 'laptop.tail1234.ts.net', port: undefined })
    expect(() => parseOnTarget(true)).toThrow(/--on needs the other computer/)
    expect(() => parseOnTarget('fixture-user@')).toThrow(/No host/)
    expect(() => parseOnTarget(':22')).toThrow(/No host/)
  })

  // GAP-017: a target can never be read by ssh as one of its own options.
  for (const target of ['-oProxyCommand=x', '-F/x@h', 'a b@h', 'h;x', '-h', 'u@-h', 'h\tx', 'h\nx', 'h$(id)', 'h`id`', "h'x", 'h:99999']) {
    it(`T-U-23.3.17 a target ssh could take as an option, or with a space, control character or shell character, is refused: ${JSON.stringify(target)}`, () => {
      expect(() => parseOnTarget(target)).toThrow(/^--on "/)
      expect(() => parseOnTarget(target, '--server')).toThrow(/^--server "/)
    })
  }

  it('T-U-23.3.17 the destination always follows --, the end of ssh\'s options', () => {
    for (const on of [parseOnTarget('mini'), parseOnTarget('fixture-user@mini.tail1234.ts.net:2222'), parseOnTarget('m_1.example-x')]) {
      const args = sshArgs(on, 'true')
      expect(args.at(-3), on.target).toBe('--')
      expect(args.slice(0, -3).every(word => word.startsWith('-') || /^\d+$/.test(word) || word.includes('=')), on.target).toBe(true)
    }
    // parseDriverArgs hands a value starting with a single dash to --on; it is refused there.
    expect(() => parseOnTarget(parseDriverArgs(['status', '--on', '-oProxyCommand=x']).opts.on)).toThrow(/isn't a computer's address/)
  })

  it('T-U-23.3.17 the SSH command never waits on a password, and runs the same command with the checkout there', () => {
    const { plan } = run(['start', '--serve', '--on', 'fixture-user@mini:2222', '--fresh'])
    expect(plan.ssh.slice(0, 8)).toStrictEqual(['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-p', '2222', '--', 'fixture-user@mini'])
    // One remote command: the login shell there, so node is on the PATH as in a terminal there.
    expect(plan.ssh).toHaveLength(9)
    expect(plan.ssh[8]).toMatch(/^exec "\$\{SHELL:-\/bin\/sh\}" -lc '/)
    // The checkout's place under this home, taken as the same place under that home.
    expect(plan.script).toContain(`cd "$HOME"/'Projects/notes-app/app'`)
    // The command, with --on gone and every other word kept, marked as a run for another computer.
    expect(plan.script).toContain("APP_DRIVER_REMOTE=1 exec node scripts/app-driver.mjs 'start' '--serve' '--fresh'")
    expect(plan.script).not.toContain('--on')
    expect(plan.copyBack).toBeNull()
  })

  it('T-U-23.3.17 --checkout names the cate folder there, absolute or under its home; a relative one is refused', () => {
    expect(run(['status', '--on', 'mini', '--checkout', '/srv/cate']).plan.script).toContain("cd '/srv/cate'")
    expect(run(['status', '--on', 'mini', '--checkout', '~/code/cate']).plan.script).toContain(`cd "$HOME"/'code/cate'`)
    expect(run(['status', '--on', 'mini', '--checkout', '/srv/cate']).plan.script).not.toContain('--checkout')
    expect(() => remoteCheckoutWord({ checkout: 'code/cate', localRepo: '/x', homedir: '/Users/me' })).toThrow(/absolute or start with ~\//)
    expect(() => remoteCheckoutWord({ checkout: true, localRepo: '/x', homedir: '/Users/me' })).toThrow(/--checkout needs/)
    // A checkout outside this home is taken as the same absolute path there.
    expect(remoteCheckoutWord({ localRepo: '/Volumes/Ext/cate', homedir: '/Users/me' })).toBe("'/Volumes/Ext/cate'")
  })

  it('T-U-23.3.17 a file the command writes is written there and copied back here, then removed there', () => {
    const { plan } = run(['shot', 'shots/joined.png', '--selector', '#strip', '--on', 'mini', '--join'])
    expect(plan.script).toContain("exec node scripts/app-driver.mjs 'shot' '/tmp/app-driver-r1/joined.png' '--selector' '#strip' '--join'")
    expect(plan.script).toContain("mkdir -p '/tmp/app-driver-r1'")
    expect(plan.copyBack).toMatchObject({ local: '/Users/me/work/shots/joined.png', remote: '/tmp/app-driver-r1/joined.png' })
    expect(plan.copyBack.ssh.slice(-2)).toStrictEqual(['mini', "cat '/tmp/app-driver-r1/joined.png' && rm -rf '/tmp/app-driver-r1'"])
    // No file named: the command's own default, here.
    expect(run(['shot', '--on', 'mini']).plan.copyBack).toMatchObject({ local: '/Users/me/work/app.png', remote: '/tmp/app-driver-r1/app.png' })
    expect(run(['shot', '--on', 'mini']).plan.script).toContain("'shot' '/tmp/app-driver-r1/app.png'")
    // Commands that write nothing here copy nothing back.
    for (const command of ['status', 'eval', 'click', 'stop']) expect(run([command, '--on', 'mini']).plan.copyBack).toBeNull()
  })

  it('T-U-23.3.17 a start there checks the desktop session first: the logged-in Mac user, or the Linux desktop\'s display', () => {
    const { script } = run(['start', '--join', '--on', 'mini']).plan
    expect(script).toContain(`if [ "$(uname -s)" = Darwin ] && ! ${DARWIN_SESSION_CHECK}; then echo ${REMOTE_MARKERS.notLoggedIn}; exit 3; fi`)
    expect(script).toContain(`if [ "$(uname -s)" = Linux ]; then ${LINUX_TAKE_SESSION_DISPLAY}; fi`)
    // The same tests as the server app's own start into the logged-in session (S2 REQ-002 AC5).
    expect(DARWIN_SESSION_CHECK).toBe(servePlatform('darwin').sessionCheck)
    expect(LINUX_TAKE_SESSION_DISPLAY).toBe(servePlatform('linux').startPrelude({ windowlessArg: 'W', headlessArg: 'H' }).split('\n')[0])
    // Other commands don't.
    expect(run(['status', '--on', 'mini']).plan.script).not.toContain('uname')
    // Every command but stop needs the build there.
    expect(run(['status', '--on', 'mini']).plan.script).toContain(REMOTE_MARKERS.notBuilt)
    expect(run(['stop', '--on', 'mini']).plan.script).not.toContain(REMOTE_MARKERS.notBuilt)
  })

  it('T-U-23.3.17 "can\'t reach" and "not built there" are said in plain words; a run that got there passes its own output on', () => {
    const on = parseOnTarget('fixture-user@mini')
    const checkoutWord = `"$HOME"/'cate'`
    expect(describeRemoteFailure({ status: 255, stderr: 'ssh: connect to host mini port 22: Operation timed out\n', on, checkoutWord }))
      .toBe("Can't reach mini over SSH (connect to host mini port 22: Operation timed out). Check that it is on and on the network, that Remote Login (SSH) is on there, and that this computer's key is added.")
    expect(describeRemoteFailure({ status: 3, stdout: `${REMOTE_MARKERS.notBuilt}\n`, on, checkoutWord })).toBe(`The checkout on mini isn't built: run npm run build in ${checkoutWord} there.`)
    expect(describeRemoteFailure({ status: 3, stdout: `${REMOTE_MARKERS.notInstalled}\n`, on, checkoutWord })).toMatch(/isn't built: run npm install and npm run build/)
    expect(describeRemoteFailure({ status: 3, stdout: `${REMOTE_MARKERS.noCheckout}\n`, on, checkoutWord })).toMatch(/^There is no checkout at .* on mini\. Give the path of its cate folder with --checkout\.$/)
    expect(describeRemoteFailure({ status: 3, stdout: `${REMOTE_MARKERS.noNode}\n`, on, checkoutWord })).toMatch(/^Node isn't on the PATH on mini/)
    expect(describeRemoteFailure({ status: 3, stdout: `${REMOTE_MARKERS.notLoggedIn}\n`, on, checkoutWord })).toMatch(/^Nobody is logged in at mini's screen/)
    // The command ran there: its own words and status stand (app-driver's own "not running" and so on).
    expect(describeRemoteFailure({ status: 1, stdout: '', stderr: 'The server copy is not running.', on, checkoutWord })).toBeNull()
    expect(describeRemoteFailure({ status: 0, stdout: '{"title":"x"}', on, checkoutWord })).toBeNull()
    expect(withoutMarkers(`a\n${REMOTE_MARKERS.notBuilt}\nb`)).toBe('a\nb')
  })

  it('T-U-23.3.17 connect on the joining copy takes a real address once the copy was started for it, and says how otherwise', () => {
    const { rest, opts } = parse('connect', 'fixture-user@192.0.2.103', '/fixture/local-account/work', '--join')
    expect(parseConnectArgs(rest, opts)).toStrictEqual({ target: 'fixture-user@192.0.2.103', remotePath: '/fixture/local-account/work', setup: false })
    expect(joinConnectProblem({ target: 'fixture-user@192.0.2.103', server: 'fixture-user@192.0.2.103' })).toBeNull()
    expect(joinConnectProblem({ target: 'fixture-user@mini.local:22', server: 'mini.local' })).toBeNull()
    // This machine's names always work, as before.
    for (const host of ['cate-e2e-loopback', '127.0.0.1', 'localhost']) expect(joinConnectProblem({ target: `e2e@${host}`, server: undefined })).toBeNull()
    expect(joinConnectProblem({ target: 'fixture-user@mini.local', server: undefined })).toBe('The joining copy was started to join a server copy on this computer. To join fixture-user@mini.local, stop it and start it again with: start --join --server fixture-user@mini.local')
    expect(joinConnectProblem({ target: 'fixture-user@laptop', server: 'fixture-user@mini' })).toMatch(/^The joining copy was started to join fixture-user@mini\. To join fixture-user@laptop/)
  })

  it('T-U-23.3.17 a copy starts on a display: directly on a Mac or a Linux desktop, under xvfb-run on Linux with none, refused with neither', () => {
    const base = { electron: '/e', args: ['.', '--remote-debugging-port=9340'] }
    expect(copyLaunch({ ...base, platform: 'darwin', env: {}, xvfbRun: '' })).toStrictEqual({ command: '/e', args: base.args })
    expect(copyLaunch({ ...base, platform: 'linux', env: { DISPLAY: ':0' }, xvfbRun: '' })).toStrictEqual({ command: '/e', args: base.args })
    expect(copyLaunch({ ...base, platform: 'linux', env: { WAYLAND_DISPLAY: 'wayland-0' }, xvfbRun: '/usr/bin/xvfb-run' })).toStrictEqual({ command: '/e', args: base.args })
    expect(copyLaunch({ ...base, platform: 'linux', env: {}, xvfbRun: '/usr/bin/xvfb-run' })).toStrictEqual({ command: '/usr/bin/xvfb-run', args: ['-a', '-s', VIRTUAL_SCREEN, '/e', ...base.args] })
    expect(copyLaunch({ ...base, platform: 'linux', env: {}, xvfbRun: '' })).toStrictEqual({ noDisplay: true })
  })

  it('agent visual fixtures use fake media and require an isolated driver sandbox', () => {
    const { opts } = parse('start', '--agent-fixtures')
    const options = { repo: '/repo/cate', port: 9340, fixtures: opts['agent-fixtures'] }
    expect(() => copyArgs(options)).toThrow(/CATE_APP_DRIVER_SANDBOX/)
    const args = copyArgs({ ...options, isolated: true })
    expect(args).toContain('--use-fake-device-for-media-stream')
    expect(args).toContain('--use-fake-ui-for-media-stream')
    expect(args.slice(0, args.indexOf('.'))).toContain('/repo/cate/scripts/fixtures/agent-visual.cjs')
  })

  it('every driver copy loads the secure-storage stand-in before the app, so none asks the system keychain (Remote Works Like Local INV-08, GAP-035)', () => {
    const args = copyArgs({ repo: '/repo/cate', port: 9340 })
    expect(args).toStrictEqual(['-r', '/repo/cate/e2e/fixtures/secure-storage-stand-in.cjs', '.', '--remote-debugging-port=9340'])
    // Electron's -r loads it before the app's own entry ('.').
    expect(args.indexOf('-r')).toBeLessThan(args.indexOf('.'))
  })
})

// 2026-12-12: waiting for a chat turn, app-driver took an idle header after 8 s as the turn's
// end even when the turn had never started (a slow local model takes longer to start). A turn
// must start first (busy, a changed header, or a new reply), within a start timeout.
describe('app driver: waiting for an agent turn', () => {
  /** A clock the test moves. */
  const clock = () => { let t = 1_000; return { now: () => t, pass: ms => { t += ms } } }

  it('an idle header before the turn starts is not its end: it waits, then ends as not started after the start timeout', () => {
    const time = clock()
    const watch = turnWatch({ before: { status: 'idle', replies: 2 }, now: time.now })
    for (const passed of [1_000, 8_000, 60_000]) { time.pass(passed); expect(watch.see({ status: 'idle', replies: 2 }), `${passed} ms more`).toBe('waiting') }
    time.pass(TURN_START_TIMEOUT_MS)
    expect(watch.see({ status: 'idle', replies: 2 })).toBe('not-started')
    expect(TURN_START_TIMEOUT_MS).toBe(120_000)
  })

  it('a turn seen busy runs until the header settles', () => {
    const time = clock()
    const watch = turnWatch({ before: { status: 'idle', replies: 0 }, now: time.now })
    time.pass(90_000)
    expect(watch.see({ status: 'idle', replies: 0 })).toBe('waiting')
    expect(watch.see({ status: 'thinking', replies: 0 })).toBe('running')
    time.pass(500_000)
    expect(watch.see({ status: 'tool', replies: 0 }), 'no start timeout once started').toBe('running')
    expect(watch.see({ status: 'idle', replies: 1 })).toBe('ended')
    expect(watch.started).toBe(true)
  })

  it('a turn that ended between two looks is told by a new reply, and one that failed at once by its failed header; no other settled header starts it', () => {
    const quick = turnWatch({ before: { status: 'idle', replies: 3 }, now: clock().now })
    expect(quick.see({ status: 'idle', replies: 4 })).toBe('ended')
    const failed = turnWatch({ before: { status: 'idle', replies: 3 }, now: clock().now })
    expect(failed.see({ status: 'failed', replies: 3 })).toBe('ended')
    // Other settled headers are no sign of this turn: an unread baseline, an old error cleared, a question answered.
    for (const [from, to] of [[null, 'idle'], [undefined, 'idle'], ['failed', 'idle'], ['needs-input', 'idle'], ['waiting-on-user', 'idle'], ['failed', 'failed']]) {
      const time = clock()
      const watch = turnWatch({ before: { status: from, replies: 3 }, now: time.now })
      expect(watch.see({ status: to, replies: 3 }), `${from} then ${to}`).toBe('waiting')
      time.pass(TURN_START_TIMEOUT_MS + 1)
      expect(watch.see({ status: to, replies: 3 }), `${from} then ${to}, past the start timeout`).toBe('not-started')
    }
    // A header not read yet is no answer either way.
    const unread = turnWatch({ before: { status: 'idle', replies: 0 }, now: clock().now })
    expect(unread.see({ status: null, replies: null })).toBe('waiting')
  })

  it('the start timeout is given in seconds, and refused when it isn\'t a number above 0', () => {
    const time = clock()
    const watch = turnWatch({ before: { status: 'idle', replies: 0 }, startTimeoutMs: turnStartTimeoutMs({ 'start-timeout': '5' }), now: time.now })
    time.pass(5_001)
    expect(watch.see({ status: 'idle', replies: 0 })).toBe('not-started')
    expect(turnStartTimeoutMs({})).toBe(TURN_START_TIMEOUT_MS)
    for (const bad of ['0', '-3', 'soon', true]) expect(() => turnStartTimeoutMs({ 'start-timeout': bad }), String(bad)).toThrow(/--start-timeout is the seconds/)
  })

  it('pi --no-wait, --start-timeout and start --agent-shell are read as options', () => {
    expect(parse('pi', 'hello there', '--no-wait', '--start-timeout', '300', '--join')).toStrictEqual({ command: 'pi', rest: ['hello there'], opts: { 'no-wait': true, 'start-timeout': '300', join: true } })
    expect(parse('wait-turn', '--timeout', '900', '--join').opts).toStrictEqual({ timeout: '900', join: true })
    expect(parse('start', '--serve', '--fresh', '--agent-shell').opts).toStrictEqual({ serve: true, fresh: true, 'agent-shell': true })
  })
})
