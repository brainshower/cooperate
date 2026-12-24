// Command-line parsing for scripts/app-driver.mjs, kept apart so it can be
// tested without launching the app (Remote Connection REQ-019), and the SSH
// command `--on user@host` runs on the other computer (Always-On Server Fixes
// REQ-020).

import path from 'node:path'

/** Options that take no value; the rest take the next word as their value. */
const SWITCHES = new Set(['live', 'fresh', 'restore', 'setup', 'serve', 'join', 'visible', 'no-wait', 'agent-shell', 'agent-fixtures', 'chooser'])
const VALUED = new Set(['workspace', 'selector', 'panel', 'timeout', 'start-timeout', 'key', 'as', 'on', 'checkout', 'server'])

/** Split argv into the command, its positional arguments and the `--` options. */
export function parseDriverArgs(args) {
  const rest = []
  const opts = {}
  for (let i = 0; i < args.length; i++) {
    const word = args[i]
    const name = word.startsWith('--') ? word.slice(2) : undefined
    if (name && SWITCHES.has(name)) opts[name] = true
    else if (name && VALUED.has(name)) {
      const value = args[i + 1]
      if (value !== undefined && !value.startsWith('--')) { opts[name] = value; i++ } else opts[name] = true
    } else rest.push(word)
  }
  const [command, ...positional] = rest
  return { command, rest: positional, opts }
}

/** What `start` does: --restore keeps the last session as the app restores it,
 *  so no scratch folder is created or selected and no trust prompt is clicked.
 *  --chooser starts the copy at the Workspace Chooser, as a real launch does
 *  (Remote Works Like Local REQ-020 AC3): nothing is opened for it. */
export function startPlan(opts) {
  const restore = opts.restore === true
  const chooser = opts.chooser === true
  return { restore, chooser, openScratchWorkspace: !restore && !chooser, acceptTrust: !restore && !chooser }
}

/** caffeinate's words for a running copy: no idle sleep (display, idle, disk)
 *  while it runs, but never -s, which on power keeps a Mac with its lid closed
 *  awake, so a lid check couldn't put a laptop to sleep for real. */
export function keepAwakeArgs(pid) {
  return ['-dim', '-w', String(pid)]
}

/** The canvas offset that shows a panel at `origin` (canvas units) near the
 *  canvas's top left, with room around it, at `zoom`. */
export function viewportShowing(origin, zoom = 1) {
  return { x: 80 - origin.x * zoom, y: 80 - origin.y * zoom }
}

/** `[user@]host[:port]` split into its parts (the Connect form's own reading). */
export function splitTarget(target) {
  let s = String(target).trim()
  let user
  const at = s.indexOf('@')
  if (at >= 0) { user = s.slice(0, at) || undefined; s = s.slice(at + 1) }
  let port
  const colon = s.lastIndexOf(':')
  if (colon >= 0 && /^\d+$/.test(s.slice(colon + 1))) { port = s.slice(colon + 1); s = s.slice(0, colon) }
  return { user, host: s, port }
}

/** The host part of `[user@]host[:port]`. */
function hostOf(target) {
  return splitTarget(target).host
}

/** `connect <[user@]host[:port]> <remotePath> [--key <path>] [--setup]`.
 *  The address is handed to the app unparsed: the app splits it with the same
 *  parser as the Connect form. Throws a plain message for bad input. */
export function parseConnectArgs(positional, opts) {
  const [target, remotePath, ...extra] = positional
  if (!target || !remotePath) throw new Error('Usage: connect <[user@]host[:port]> <remotePath> [--key <path>] [--setup]')
  if (extra.length) throw new Error(`Unexpected argument: ${extra[0]}`)
  if (!hostOf(target)) throw new Error(`No host in "${target}". Use [user@]host[:port].`)
  if (!remotePath.startsWith('/')) throw new Error(`The remote path must be absolute: ${remotePath}`)
  if (opts.key === true) throw new Error('--key needs a path to a private key.')
  return { target, remotePath, ...(typeof opts.key === 'string' ? { keyPath: opts.key } : {}), setup: opts.setup === true }
}

/** Phases a `connect` stops waiting at: connected and every stop state (the
 *  card waits for a click there, so waiting on would only time out). */
export const CONNECT_SETTLED = new Set(['connected', 'missing', 'unreachable', 'disconnected', 'incompatible', 'updateNeeded', 'notRunning', 'cantStart'])

const CONNECT_WORDS = { missing: 'not set up', incompatible: "doesn't work with this computer", updateNeeded: 'update needed', notRunning: 'not running there', cantStart: "couldn't start there" }

/** The plain words `connect` prints for a settled phase. */
export function describeConnectState(status) {
  return CONNECT_WORDS[status] ?? status
}

/** Which copy a command is for: `--serve` / `--join` (with `start`, or any command),
 *  or `--as own|serve|join`; the own copy when none is given. Throws a plain message
 *  for a clash or an unknown name. */
export function driverRole(opts) {
  const named = []
  if (opts.serve) named.push('serve')
  if (opts.join) named.push('join')
  if (opts.as !== undefined) {
    if (opts.as === true || !['own', 'serve', 'join'].includes(opts.as)) throw new Error('--as needs one of: own, serve, join.')
    named.push(opts.as)
  }
  const roles = [...new Set(named)]
  if (roles.length > 1) throw new Error(`Choose one copy: ${roles.map(role => `--${role === 'own' ? 'as own' : role}`).join(' or ')}.`)
  if (opts.live && roles.length && roles[0] !== 'own') throw new Error('--live looks at your running app; it can\'t be combined with --serve, --join or --as.')
  return roles[0] ?? 'own'
}

// ---------------------------------------------------------------------------
// `--on [user@]host[:port]`: the same command, run by the checkout on another
// computer over SSH (REQ-020 AC1). Nothing here runs anything; app-driver.mjs
// runs what these build.
// ---------------------------------------------------------------------------

/** A shell word for any string. */
export function shellQuote(word) {
  return `'${String(word).replace(/'/g, `'\\''`)}'`
}

/** What the remote side prints, on its own line, when it stops before the
 *  command runs; describeRemoteFailure turns each into plain words. */
export const REMOTE_MARKERS = {
  noCheckout: '__APP_DRIVER_NO_CHECKOUT__',
  notInstalled: '__APP_DRIVER_NOT_INSTALLED__',
  notBuilt: '__APP_DRIVER_NOT_BUILT__',
  noNode: '__APP_DRIVER_NO_NODE__',
  notLoggedIn: '__APP_DRIVER_NOT_LOGGED_IN__',
}

/** Commands that write a file here, and which positional argument names it.
 *  With --on the file is written there and copied back to this path. */
export const WRITES_FILE = { shot: { index: 0, fallback: 'app.png' } }

/** The macOS session check: this user is logged in at the screen there (the
 *  same test as the server app's start, src/main/serve/platform.ts). */
export const DARWIN_SESSION_CHECK = '[ "$(stat -f %Su /dev/console 2>/dev/null)" = "$(id -un)" ]'
/** Linux: take the logged-in desktop's display when SSH gave none (the same
 *  lines as the server app's start, src/main/serve/platform.ts). */
export const LINUX_TAKE_SESSION_DISPLAY = 'if [ -z "$DISPLAY$WAYLAND_DISPLAY" ]; then for n in DISPLAY WAYLAND_DISPLAY XAUTHORITY XDG_RUNTIME_DIR DBUS_SESSION_BUS_ADDRESS; do v=$(systemctl --user show-environment 2>/dev/null | sed -n "s/^$n=//p" | head -n 1); if [ -n "$v" ]; then export "$n=$v"; fi; done; fi'

/** The environment variable that tells app-driver.mjs it runs for another computer. */
export const REMOTE_RUN_VARIABLE = 'APP_DRIVER_REMOTE'

/** A user or host name: letters, digits, dots, dashes and underscores, not
 *  starting with a dash or a dot (so ssh can never read it as an option). */
const TARGET_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/

/** A computer's `[user@]host[:port]`, checked before it reaches ssh or a command
 *  (Always-On Server Fixes GAP-016, GAP-017): no space or control character, a
 *  user and host made of plain name characters and not starting with `-`, a port
 *  of digits. `flag` names the option in the message. Throws plain words. */
export function checkTarget(value, flag = '--on') {
  if (value === undefined || value === true || !String(value).trim()) throw new Error(`${flag} needs the other computer: ${flag} [user@]host[:port].`)
  const text = String(value)
  const shown = JSON.stringify(text)
  if (/[\s\p{Cc}]/u.test(text)) throw new Error(`${flag} ${shown} has a space or a control character in it. Use ${flag} [user@]host[:port].`)
  const { user, host, port } = splitTarget(text)
  if (!host) throw new Error(`No host in ${shown}. Use ${flag} [user@]host[:port].`)
  for (const part of [user, host]) {
    if (part !== undefined && !TARGET_NAME.test(part)) throw new Error(`${flag} ${shown} isn't a computer's address: a user and host are letters, digits, dots, dashes and underscores, and don't start with a dash. Use ${flag} [user@]host[:port].`)
  }
  if (port !== undefined && !(Number(port) >= 1 && Number(port) <= 65535)) throw new Error(`${flag} ${shown} has no port between 1 and 65535.`)
  return { user, host, port, target: text }
}

/** `--on`'s target, checked (checkTarget). */
export function parseOnTarget(value, flag = '--on') {
  return checkTarget(value, flag)
}

/** Where the checkout is on the other computer, as a shell word there:
 *  `--checkout` (absolute, or `~/…` for under its home), else this checkout's
 *  place under this home, taken as the same place under its home. */
export function remoteCheckoutWord({ checkout, localRepo, homedir }) {
  if (checkout === true) throw new Error('--checkout needs the path of the cate folder on the other computer.')
  const underHome = rel => `"$HOME"/${shellQuote(rel)}`
  if (typeof checkout === 'string') {
    if (checkout === '~') return '"$HOME"'
    if (checkout.startsWith('~/')) return underHome(checkout.slice(2))
    if (!checkout.startsWith('/')) throw new Error(`--checkout must be absolute or start with ~/: ${checkout}`)
    return shellQuote(checkout)
  }
  const home = homedir.endsWith('/') ? homedir : `${homedir}/`
  return localRepo.startsWith(home) ? underHome(localRepo.slice(home.length)) : shellQuote(localRepo)
}

/** argv without --on and --checkout and their values. */
function withoutOnOptions(argv) {
  const out = []
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--on' || argv[i] === '--checkout') {
      if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) i++
      continue
    }
    out.push(argv[i])
  }
  return out
}

/**
 * The SSH run of one app-driver command on the other computer.
 * - `ssh`: the arguments for the ssh program. BatchMode, so it never waits on a
 *   password prompt; a connect timeout, so an unreachable host says so.
 * - `copyBack`: for a command that writes a file (`shot`), the file's place there
 *   and here, and the ssh arguments that print it and remove it there.
 * `runId` names the scratch folder there (unique per run).
 */
export function remoteInvocation({ argv, on, checkoutWord, runId, cwd }) {
  const words = withoutOnOptions(argv)
  const { command, rest } = parseDriverArgs(words)
  const remoteDir = `/tmp/app-driver-${runId}`
  let copyBack = null
  const writes = WRITES_FILE[command]
  if (writes) {
    const given = rest[writes.index]
    const local = absolutePath(given ?? writes.fallback, cwd)
    const remote = `${remoteDir}/${local.split('/').pop()}`
    const at = given === undefined ? -1 : words.indexOf(given, words.indexOf(command) + 1)
    if (at >= 0) words[at] = remote
    else words.splice(words.indexOf(command) + 1, 0, remote)
    copyBack = { local, remote, ssh: sshArgs(on, `cat ${shellQuote(remote)} && rm -rf ${shellQuote(remoteDir)}`) }
  }
  const startsCopy = command === 'start'
  const needsBuild = command !== 'stop' && command !== undefined
  const m = REMOTE_MARKERS
  const script = [
    `cd ${checkoutWord} 2>/dev/null && [ -f scripts/app-driver.mjs ] || { echo ${m.noCheckout}; exit 3; }`,
    `command -v node >/dev/null 2>&1 || { echo ${m.noNode}; exit 3; }`,
    `[ -d node_modules/playwright ] || { echo ${m.notInstalled}; exit 3; }`,
    ...(needsBuild ? [`[ -f dist/main/index.js ] || { echo ${m.notBuilt}; exit 3; }`] : []),
    ...(startsCopy ? [
      `if [ "$(uname -s)" = Darwin ] && ! ${DARWIN_SESSION_CHECK}; then echo ${m.notLoggedIn}; exit 3; fi`,
      `if [ "$(uname -s)" = Linux ]; then ${LINUX_TAKE_SESSION_DISPLAY}; fi`,
    ] : []),
    ...(copyBack ? [`mkdir -p ${shellQuote(remoteDir)}`] : []),
    `${REMOTE_RUN_VARIABLE}=1 exec node scripts/app-driver.mjs ${words.map(shellQuote).join(' ')}`,
  ].join('\n')
  return { ssh: sshArgs(on, loginShell(script)), script, copyBack, command }
}

/** A script for the other computer, run there in its login shell, so node is on
 *  its PATH as in a terminal there (Homebrew, nvm). The prefix is constant; the
 *  script is one quoted word. */
export function loginShell(script) {
  return `exec "\${SHELL:-/bin/sh}" -lc ${shellQuote(script)}`
}

function absolutePath(file, cwd) {
  return file.startsWith('/') ? file : `${cwd.replace(/\/$/, '')}/${file}`
}

/** ssh's arguments to run `remoteCommand` on `on`. */
export function sshArgs(on, remoteCommand) {
  return [
    '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10',
    ...(on.port ? ['-p', on.port] : []),
    // The end of ssh's options: whatever follows is the destination and the command.
    '--',
    on.user ? `${on.user}@${on.host}` : on.host,
    remoteCommand,
  ]
}

/** A run's output with the markers taken out. */
export function withoutMarkers(text) {
  const markers = new Set(Object.values(REMOTE_MARKERS))
  return String(text).split('\n').filter(line => !markers.has(line.trim())).join('\n')
}

/** Plain words for a run that stopped before its command ran there (REQ-020
 *  AC5), or null when the command itself ran (its own output says the rest). */
export function describeRemoteFailure({ status, stdout = '', stderr = '', on, checkoutWord }) {
  const host = on.host
  const has = marker => String(stdout).split('\n').some(line => line.trim() === marker)
  const m = REMOTE_MARKERS
  if (status === 255) {
    const why = String(stderr).trim().split('\n').filter(Boolean).pop()
    return `Can't reach ${host} over SSH${why ? ` (${why.replace(/^ssh: /, '')})` : ''}. Check that it is on and on the network, that Remote Login (SSH) is on there, and that this computer's key is added.`
  }
  if (has(m.noCheckout)) return `There is no checkout at ${checkoutWord} on ${host}. Give the path of its cate folder with --checkout.`
  if (has(m.noNode)) return `Node isn't on the PATH on ${host} (in a login shell). Install Node there, or add it to the login shell's PATH.`
  if (has(m.notInstalled)) return `The checkout on ${host} isn't built: run npm install and npm run build in ${checkoutWord} there.`
  if (has(m.notBuilt)) return `The checkout on ${host} isn't built: run npm run build in ${checkoutWord} there.`
  if (has(m.notLoggedIn)) return `Nobody is logged in at ${host}'s screen as this user, so a copy can't start in its desktop session. Log in there and try again.`
  return null
}

/** The copy's Electron arguments: the secure-storage stand-in loaded before the app's
 *  own code, so no driver copy asks the system's keychain or reads the installed app's
 *  item (Remote Works Like Local INV-08), then the app and its debugging port. */
export function copyArgs({ repo, port, fixtures = false, isolated = false }) {
  const args = ['-r', path.join(repo, 'e2e', 'fixtures', 'secure-storage-stand-in.cjs')]
  if (fixtures) {
    if (!isolated) throw new Error('--agent-fixtures requires CATE_APP_DRIVER_SANDBOX')
    args.push('-r', path.join(repo, 'scripts', 'fixtures', 'agent-visual.cjs'),
      '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream')
  }
  return [...args, '.', `--remote-debugging-port=${port}`]
}

/** How app-driver.mjs starts a copy on this platform: directly where there is
 *  a display (macOS always; Linux with DISPLAY or WAYLAND_DISPLAY), else on
 *  Linux under xvfb-run, a virtual display (REQ-020 AC4). `noDisplay`: Linux
 *  with neither. */
export function copyLaunch({ platform, env, xvfbRun, electron, args }) {
  if (platform !== 'linux' || env.DISPLAY || env.WAYLAND_DISPLAY) return { command: electron, args }
  if (!xvfbRun) return { noDisplay: true }
  return { command: xvfbRun, args: ['-a', '-s', '-screen 0 1920x1080x24', electron, ...args] }
}

/** This machine's names for a joining copy (main/ipc/runtime.ts E2E_JOIN_HOSTS). */
export const LOOPBACK_HOSTS = ['cate-e2e-loopback', '127.0.0.1', 'localhost']

/** `connect` on the joining copy (REQ-020 AC2): this machine's names always
 *  work; another computer only when the copy was started for it (`start --join
 *  --server`). A plain message otherwise, else null. */
export function joinConnectProblem({ target, server }) {
  const { host } = splitTarget(target)
  if (LOOPBACK_HOSTS.includes(host)) return null
  if (server && splitTarget(server).host === host) return null
  return server
    ? `The joining copy was started to join ${server}. To join ${target}, stop it and start it again with: start --join --server ${target}`
    : `The joining copy was started to join a server copy on this computer. To join ${target}, stop it and start it again with: start --join --server ${target}`
}

/** Header states that mean the agent's turn is over. */
export const TURN_SETTLED = new Set(['idle', 'needs-input', 'waiting-on-user', 'failed', 'closed'])
/** How long a prompt may take to start a turn by default: a slow local model takes a while. */
export const TURN_START_TIMEOUT_MS = 120_000

/**
 * Watch one agent turn, from just after a prompt is sent. A settled header counts
 * as the turn's end only once the turn has started: the header was seen busy, or
 * turned to failed (a turn that failed at once), or the chat has more replies than
 * before (a turn that ended between two looks). Until
 * then a settled header is a turn not started yet; after `startTimeoutMs` with
 * none, `see` says so ('not-started'), and the caller ends there. `before` is the
 * header and the reply count read just before the prompt was sent.
 * `see({ status, replies })` answers 'waiting', 'running', 'ended' or 'not-started'.
 */
export function turnWatch({ before = {}, startTimeoutMs = TURN_START_TIMEOUT_MS, now = Date.now } = {}) {
  const since = now()
  let started = false
  return {
    see({ status, replies }) {
      if (status && !TURN_SETTLED.has(status)) started = true
      // A turn that failed at once shows failed and no reply; any other settled header
      // (idle after an old error, a question answered) is no sign of this turn.
      if (status === 'failed' && before.status !== 'failed') started = true
      if (typeof replies === 'number' && typeof before.replies === 'number' && replies > before.replies) started = true
      if (started) return status && TURN_SETTLED.has(status) ? 'ended' : 'running'
      return now() - since > startTimeoutMs ? 'not-started' : 'waiting'
    },
    get started() { return started },
  }
}

/** The start timeout given (`--start-timeout SECONDS`), in ms; the default when none. */
export function turnStartTimeoutMs(opts) {
  if (opts['start-timeout'] === undefined) return TURN_START_TIMEOUT_MS
  const seconds = typeof opts['start-timeout'] === 'string' ? Number(opts['start-timeout']) : NaN
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('--start-timeout is the seconds a turn may take to start, a number above 0.')
  return seconds * 1000
}
