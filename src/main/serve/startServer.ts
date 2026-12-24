// =============================================================================
// Starting the server app from a joining app (Always-On Server REQ-002 AC1, AC5,
// REQ-003; Spec §7.2 "Bridge"), and what the server app leaves in its serve
// folder for that.
//
// The server app, whenever it serves, records how it is started again
// (`app-path`, its own app) and, at the default quit only, that it was quit
// there (`stopped`; removed at its next start). Both outlive the quit, unlike
// the socket, `serve.json` and the launcher (joinServer.ts).
//
// The joining app, when the bridge says nobody serves, looks once (`probe`): the
// server's platform and whether it was quit there. Then, when it may start it
// (run log Parked 4 A: automatic retries never start a copy quit there), it runs
// the platform's start script: a session check (nobody logged in → the marker,
// REQ-003 AC1), then the platform's start command with the windowless argument.
// The app it starts comes up with no window, in keep-running mode (REQ-002 AC1,
// AC4; index.ts).
//
// Plain text and paths here; nothing runs a command by itself.
// =============================================================================

import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { BRAND } from '../../shared/brand'
import { HOME_DIR } from '../../shared/brandFolders'
import { shellQuote } from '../runtime/transports/transport'
import { START_NO_XVFB, START_NOT_INSTALLED, START_NOT_LOGGED_IN } from './joinFailure'
import { servePlatform, type ServePlatformName } from './platform'

/** The argument a start from a joining app gives the app: no window, keep running. */
export const SERVE_WINDOWLESS_ARG = '--serve-windowless'
/** The headless start (headlessStart.ts): on Linux with no display, the app
 *  starts itself again on a virtual display, or refuses saying why. */
export const SERVE_HEADLESS_ARG = '--serve-headless'
/** In the serve folder: the app to start there (one line). */
export const APP_POINTER_FILE = 'app-path'
/** In the serve folder: present after a default quit there, until the next start. */
export const STOPPED_MARKER = 'stopped'
/** The probe's line when the server was quit there. */
const PROBE_STOPPED = 'stopped'

/** True when this process was started by a joining app (REQ-002 AC1), or by the
 *  headless start where a display is already there (REQ-027 AC2, headlessStart.ts). */
export function startedWindowless(argv: readonly string[]): boolean {
  return argv.includes(SERVE_WINDOWLESS_ARG) || argv.includes(SERVE_HEADLESS_ARG)
}

/** The app a start command opens, from this process's executable: a Mac app's
 *  bundle (`…/X.app`), else the executable itself. */
export function ownAppPath(exePath: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'darwin') {
    const at = exePath.indexOf('.app/Contents/MacOS/')
    if (at !== -1) return exePath.slice(0, at + '.app'.length)
  }
  return exePath
}

/** The server app serves: record how it starts again, and that it isn't stopped. */
export function recordServing(root: string, appPath: string): void {
  mkdirSync(root, { recursive: true, mode: 0o700 })
  writeFileSync(path.join(root, APP_POINTER_FILE), `${appPath}\n`, { mode: 0o600 })
  rmSync(path.join(root, STOPPED_MARKER), { force: true })
}

/** The default quit there: a joining app's automatic retries won't start it again. */
export function recordStopped(root: string): void {
  writeFileSync(path.join(root, STOPPED_MARKER), `${new Date().toISOString()}\n`, { mode: 0o600 })
}

/** The serve folder on the server as a shell word: the default under the
 *  server's home, or a path given (tests). */
export function serveRootWord(root?: string): string {
  return root ? shellQuote(root) : `"$HOME"/${shellQuote(`${HOME_DIR}/serve`)}`
}

/** One look before starting: the server's platform, and whether it was quit there. */
export function probeCommand(rootWord: string): string {
  return `uname -s; if [ -f ${rootWord}/${STOPPED_MARKER} ]; then echo ${PROBE_STOPPED}; fi`
}

export function parseProbe(stdout: string): { platform: ServePlatformName; quit: boolean } {
  const lines = stdout.split('\n').map(line => line.trim())
  return { platform: /darwin/i.test(lines[0] ?? '') ? 'darwin' : 'linux', quit: lines.includes(PROBE_STOPPED) }
}

/** The app's name where the server has no pointer yet (it never served there). */
function defaultApp(platform: ServePlatformName): string {
  return platform === 'darwin' ? BRAND.name : BRAND.pinned.cliCommand
}

/**
 * The start script for the server's platform: nobody logged in there → prints
 * START_NOT_LOGGED_IN and exits 0; no app to start there (the pointer the server
 * left names an app that is gone, or there is no pointer and no app of the
 * platform's name) → prints START_NOT_INSTALLED and exits 0 (REQ-003 AC5); on
 * Linux with no display and no `xvfb-run` → prints START_NO_XVFB and exits 0
 * (REQ-003 AC8; Linux has no session check); otherwise starts the app windowless and exits with the start command's own
 * status.
 */
export function startScript(platformName: ServePlatformName, rootWord: string): string {
  const platform = servePlatform(platformName)
  const app = '__APP__'
  // Where the platform picks the start argument in the script (Linux: by the display it finds), it is "$W".
  const prelude = platform.startPrelude?.({ windowlessArg: SERVE_WINDOWLESS_ARG, headlessArg: SERVE_HEADLESS_ARG }) ?? null
  const arg = prelude ? '__ARG__' : SERVE_WINDOWLESS_ARG
  const { command, args } = platform.startCommand({ appPath: app, windowlessArg: arg })
  const words = [command, ...args].map(word => (word === app ? '"$A"' : word === '__ARG__' ? '"$W"' : shellQuote(word))).join(' ')
  const run = platform.startDetaches ? words : `nohup ${words} >/dev/null 2>&1 </dev/null &`
  return [
    ...(platform.sessionCheck ? [`if ! ${platform.sessionCheck}; then echo ${START_NOT_LOGGED_IN}; exit 0; fi`] : []),
    ...(prelude ? [prelude] : []),
    `A=$(head -n 1 ${rootWord}/${APP_POINTER_FILE} 2>/dev/null)`,
    `if [ -n "$A" ]; then [ -e "$A" ] || { echo ${START_NOT_INSTALLED}; exit 0; }; `
      + `else A=${shellQuote(defaultApp(platformName))}; ${platform.appFound('"$A"')} || { echo ${START_NOT_INSTALLED}; exit 0; }; fi`,
    ...(platform.startGuard ? [platform.startGuard({ headlessArg: SERVE_HEADLESS_ARG, noXvfbMarker: START_NO_XVFB })] : []),
    run,
  ].join('\n')
}
