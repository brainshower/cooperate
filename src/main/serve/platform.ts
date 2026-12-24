// =============================================================================
// The server app's platform-specific parts, behind one interface (Always-On
// Server REQ-027 AC1, INV-09): starting the app from SSH, finding the join
// socket, keeping the machine awake, the machine's own sleep setting, reading
// the server's secrets and the single-instance lock. Built Mac-first; each part
// has its Linux path here, checked in the Linux round (Spec §8.6).
//
// Nothing here runs a system command by itself: commands go through `run`, which
// the app supplies. Under test (e2e or Vitest) the sleep setting is always a
// stub (`testSleepSetting`): no test, and no app-driver copy, ever runs `pmset`
// or `osascript` or changes the machine's settings.
// =============================================================================

import { execFile } from 'node:child_process'
import { KEEP_AWAKE_TYPE } from './keepAwake'
import { serveSocketPath } from './serveRoot'
import { holdSingleInstanceLock } from '../lifecycle/singleInstance'
import type { SleepChange, SleepReading } from '../../shared/sleepSetting'

export type { SleepChange, SleepReading }

export type ServePlatformName = 'darwin' | 'linux'

export interface SleepSetting {
  read(): Promise<SleepReading>
  /** Turn sleep off on mains power, by the system's own means (it asks for the
   *  password itself). Only ever called after the person's yes (INV-08). */
  turnOff(): Promise<SleepChange>
  /** Sleep after `minutes` on mains power again (Turn sleep back on…, REQ-011
   *  AC3), by the same system means. Only ever after the person asked. */
  turnOn(minutes: number): Promise<SleepChange>
}

export interface StartCommand {
  command: string
  args: string[]
}

export interface ServePlatform {
  name: ServePlatformName
  /** How a start from SSH opens the server app with no window in the logged-in
   *  session (REQ-002 AC5). Filled in with the join channel (step 5). */
  startCommand(opts: { appPath: string; windowlessArg: string }): StartCommand
  /** A shell test, run over SSH at the server, that succeeds only when this user
   *  has a desktop session there to start into (REQ-003 AC1). Null: the start
   *  needs no session (Linux starts on a virtual display with none, so a Linux
   *  server never shows the nobody-logged-in card, REQ-003 AC8). */
  sessionCheck: string | null
  /** A shell test, run over SSH at the server after the session check, that
   *  succeeds when an app named `appWord` (a shell word) can be started there:
   *  the app {{appName}} isn't installed otherwise (REQ-003 AC5). */
  appFound(appWord: string): string
  /** Shell lines run after the session check, before the start, that set `W` to
   *  the argument to start with (none: the windowless argument as given). */
  startPrelude?(args: { windowlessArg: string; headlessArg: string }): string
  /** Shell lines run after the app is found, just before the start, that print
   *  `noXvfbMarker` and exit when the start can't work (Linux: no display and
   *  no `xvfb-run`, REQ-003 AC8, REQ-027 AC2). The start itself runs apart from
   *  SSH, so its own refusal would never reach the joining app. */
  startGuard?(args: { headlessArg: string; noXvfbMarker: string }): string
  /** The start command returns at once by itself (`open`); otherwise it is put in
   *  the background, apart from the SSH session, so ending SSH doesn't end it. */
  startDetaches: boolean
  /** Where a joining app finds the server's join socket. */
  socketPath(serverId: string, root: string): string
  /** The blocker that keeps the machine awake, the display free to sleep. */
  keepAwakeType: typeof KEEP_AWAKE_TYPE
  sleepSetting: SleepSetting
  /** Where the server's safeStorage secrets live, and whether they can be read now. */
  secrets: {
    store: 'keychain' | 'secret-service'
    readable(safeStorage: { isEncryptionAvailable(): boolean }): boolean
  }
  /** The single-instance lock (Electron's, keyed on the profile folder). */
  singleInstance: { hold: typeof holdSingleInstanceLock }
}

export type RunCommand = (command: string, args: string[]) => Promise<{ stdout: string }>

const runCommand: RunCommand = (command, args) => new Promise((resolve, reject) => {
  execFile(command, args, { timeout: 120_000 }, (error, stdout, stderr) => {
    if (error) reject(Object.assign(error, { stderr: String(stderr ?? '') }))
    else resolve({ stdout: String(stdout) })
  })
})

/** `pmset -g custom` lists each power source's settings; the mains one is
 *  "AC Power". On a desktop Mac it is the only one. */
export function parsePmsetCustom(output: string): SleepReading {
  const sections = output.split(/^(?=\S.*Power:\s*$)/m)
  const ac = sections.find(section => /^AC Power:/m.test(section))
  const match = ac ? /^\s*sleep\s+(\d+)/m.exec(ac) : null
  if (!match) return { state: 'unavailable' }
  const minutes = Number(match[1])
  return minutes === 0 ? { state: 'never' } : { state: 'sleeps', minutes }
}

/** The script for the administrator prompt: `-c` is mains power only, so a
 *  laptop's battery setting is never touched (REQ-011 failure mode). */
export const MAC_SLEEP_OFF_SCRIPT = 'do shell script "pmset -c sleep 0" with administrator privileges'
/** The same, back to `minutes` (a whole number, checked before it is used). */
export function macSleepOnScript(minutes: number): string {
  return `do shell script "pmset -c sleep ${Math.max(1, Math.floor(minutes))}" with administrator privileges`
}

async function runAdmin(run: RunCommand, script: string): Promise<SleepChange> {
  try {
    await run('osascript', ['-e', script])
    return { ok: true }
  } catch (error) {
    // osascript reports a dismissed password prompt as error -128.
    const stderr = String((error as { stderr?: string }).stderr ?? '')
    return { ok: false, reason: /-128\b/.test(stderr) ? 'cancelled' : 'failed' }
  }
}

function macSleepSetting(run: RunCommand): SleepSetting {
  return {
    async read() {
      try {
        return parsePmsetCustom((await run('pmset', ['-g', 'custom'])).stdout)
      } catch {
        return { state: 'unavailable' }
      }
    },
    turnOff: () => runAdmin(run, MAC_SLEEP_OFF_SCRIPT),
    turnOn: minutes => runAdmin(run, macSleepOnScript(minutes)),
  }
}

/** Linux, designed now and built in the Linux round: the desktop's power
 *  settings (GNOME `sleep-inactive-ac-timeout` through its own authorisation
 *  prompt) or a systemd sleep target mask. Until then: a clear "not available". */
function linuxSleepSetting(): SleepSetting {
  return {
    read: async () => ({ state: 'unavailable' }),
    turnOff: async () => ({ ok: false, reason: 'unavailable' }),
    turnOn: async () => ({ ok: false, reason: 'unavailable' }),
  }
}

const darwin = (run: RunCommand): ServePlatform => ({
  name: 'darwin',
  // `open -g` launches into the logged-in session without bringing it forward;
  // the argument tells the app to start with no window.
  startCommand: ({ appPath, windowlessArg }) => ({ command: 'open', args: ['-g', '-a', appPath, '--args', windowlessArg] }),
  // The console's owner is this user only while they are logged in at the
  // screen (the login window owns it as root). A locked screen still counts.
  sessionCheck: '[ "$(stat -f %Su /dev/console 2>/dev/null)" = "$(id -un)" ]',
  // Launch Services knows the app by name; `-R` only reveals, so nothing starts.
  appFound: appWord => `open -Ra ${appWord} >/dev/null 2>&1`,
  startDetaches: true,
  socketPath: (serverId, root) => serveSocketPath(serverId, { root, platform: 'darwin' }),
  keepAwakeType: KEEP_AWAKE_TYPE,
  sleepSetting: macSleepSetting(run),
  secrets: { store: 'keychain', readable: safeStorage => safeStorage.isEncryptionAvailable() },
  singleInstance: { hold: holdSingleInstanceLock },
})

/** The logged-in desktop's variables the app needs to draw there, as its
 *  systemd user manager holds them (an SSH session has none of them). */
const SESSION_VARIABLES = ['DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS']

/** Linux: take the logged-in session's display (systemd's user environment)
 *  when SSH gave none; with still no display, start headless (a virtual
 *  display, or a refusal saying why: headlessStart.ts, REQ-027 AC2). */
function linuxStartPrelude({ windowlessArg, headlessArg }: { windowlessArg: string; headlessArg: string }): string {
  const take = `for n in ${SESSION_VARIABLES.join(' ')}; do v=$(systemctl --user show-environment 2>/dev/null | sed -n "s/^$n=//p" | head -n 1); `
    + 'if [ -n "$v" ]; then export "$n=$v"; fi; done'
  return [
    `if [ -z "$DISPLAY$WAYLAND_DISPLAY" ]; then ${take}; fi`,
    `W=${windowlessArg}; if [ -z "$DISPLAY$WAYLAND_DISPLAY" ]; then W=${headlessArg}; fi`,
  ].join('\n')
}

const linux = (): ServePlatform => ({
  name: 'linux',
  // The logged-in session's display, taken by the start prelude; with none, the
  // one-command virtual display (REQ-027 AC2) through the headless start.
  startCommand: ({ appPath, windowlessArg }) => ({ command: appPath, args: [windowlessArg] }),
  startPrelude: linuxStartPrelude,
  // No session needed: with nobody logged in it starts on a virtual display, or
  // says xvfb is missing (REQ-003 AC8: never the nobody-logged-in card).
  sessionCheck: null,
  startGuard: ({ headlessArg, noXvfbMarker }) => `if [ "$W" = ${headlessArg} ] && ! command -v xvfb-run >/dev/null 2>&1; then echo ${noXvfbMarker}; exit 0; fi`,
  appFound: appWord => `command -v ${appWord} >/dev/null 2>&1`,
  startDetaches: false,
  socketPath: (serverId, root) => serveSocketPath(serverId, { root, platform: 'linux' }),
  keepAwakeType: KEEP_AWAKE_TYPE,
  sleepSetting: linuxSleepSetting(),
  // The Secret Service (GNOME Keyring, KWallet); with no keyring (a headless
  // virtual display) safeStorage falls back to plain text, which it reports.
  secrets: { store: 'secret-service', readable: safeStorage => safeStorage.isEncryptionAvailable() },
  singleInstance: { hold: holdSingleInstanceLock },
})

/** The platform's parts: macOS gets the Mac paths, every other platform the
 *  Linux ones (the only other platform this feature supports). */
export function servePlatform(platform: NodeJS.Platform = process.platform, run: RunCommand = runCommand): ServePlatform {
  return platform === 'darwin' ? darwin(run) : linux()
}

type Env = Record<string, string | undefined>

/** True in a test process: the app under e2e or a Vitest worker. */
function underTest(env: Env): boolean {
  return env.CATE_E2E === '1' || !!env.VITEST
}

/**
 * The stub every test and app-driver copy uses. `CATE_E2E_SLEEP_SETTING` is the
 * reading: minutes, `never`, or unset / anything else for unavailable.
 * `CATE_E2E_SLEEP_CHANGE` is what turning sleep off does: `ok` (default; the
 * reading becomes `never`), `cancelled` or `failed`. `changes` counts the calls.
 */
export function testSleepSetting(env: Env): SleepSetting & { changes: () => number } {
  const configured = env.CATE_E2E_SLEEP_SETTING
  let reading: SleepReading = configured === 'never'
    ? { state: 'never' }
    : configured && /^\d+$/.test(configured) && Number(configured) > 0
      ? { state: 'sleeps', minutes: Number(configured) }
      : { state: 'unavailable' }
  let changes = 0
  return {
    read: async () => reading,
    async turnOff() {
      changes += 1
      if (reading.state === 'unavailable') return { ok: false, reason: 'unavailable' }
      const outcome = env.CATE_E2E_SLEEP_CHANGE
      if (outcome === 'cancelled' || outcome === 'failed') return { ok: false, reason: outcome }
      reading = { state: 'never' }
      return { ok: true }
    },
    async turnOn(minutes) {
      changes += 1
      if (reading.state === 'unavailable') return { ok: false, reason: 'unavailable' }
      const outcome = env.CATE_E2E_SLEEP_CHANGE
      if (outcome === 'cancelled' || outcome === 'failed') return { ok: false, reason: outcome }
      reading = { state: 'sleeps', minutes }
      return { ok: true }
    },
    changes: () => changes,
  }
}

/** The sleep setting the app uses: the platform's, or under test always the stub. */
export function appSleepSetting(env: Env = process.env, platform: ServePlatform = servePlatform()): SleepSetting {
  return underTest(env) ? testSleepSetting(env) : platform.sleepSetting
}
