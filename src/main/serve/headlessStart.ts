// =============================================================================
// The headless start (Always-On Server REQ-027 AC2): on a machine with no
// display, one command starts the server app on a virtual display and leaves it
// serving:
//
//     <the app's executable> --serve-headless
//
// On Linux with no display (no DISPLAY or WAYLAND_DISPLAY), the app starts itself
// again under `xvfb-run` (a virtual X display), windowless and in keep-running
// mode as a start from a joining app is (`--serve-windowless`), in the background,
// and the command returns. Where `xvfb-run` isn't installed it refuses, saying so
// and how to install it. With a display, and on a Mac (whose start needs the
// logged-in session, REQ-002), the app simply starts windowless in this process.
//
// The decision is plain (injected environment and file checks), so it is tested
// on every platform; running the virtual display is tested on Linux only.
// =============================================================================

import { accessSync, constants, statSync } from 'node:fs'
import path from 'node:path'
import type { MessageRef } from '../../shared/i18n'
import { SERVE_HEADLESS_ARG, SERVE_WINDOWLESS_ARG } from './startServer'

/** The argument for the headless start (startServer.ts, where a start from a
 *  joining app on Linux with no display uses it too). */
export { SERVE_HEADLESS_ARG }
/** The program that runs a command on a fresh virtual X display. */
export const XVFB_RUN = 'xvfb-run'
/** The virtual screen: large enough for any page the server draws. */
export const VIRTUAL_SCREEN = '-screen 0 1920x1080x24'

export type HeadlessStart =
  /** Start windowless in this process: there is a display (or this is a Mac). */
  | { kind: 'here' }
  /** Start the app again under the virtual display, in the background. */
  | { kind: 'virtualDisplay'; command: string; args: string[] }
  /** It can't start here; the message says why. */
  | { kind: 'refused'; messageRef: MessageRef }

/** True when `file` is an executable file. */
function isExecutable(file: string): boolean {
  try {
    if (!statSync(file).isFile()) return false
    accessSync(file, constants.X_OK)
    return true
  } catch {
    return false
  }
}

/** The first executable `name` on `searchPath` (a PATH value), or null. */
export function findOnPath(name: string, searchPath: string | undefined, executable: (file: string) => boolean = isExecutable): string | null {
  for (const dir of (searchPath ?? '').split(path.delimiter)) {
    if (!dir) continue
    const candidate = path.join(dir, name)
    if (executable(candidate)) return candidate
  }
  return null
}

export interface HeadlessStartInput {
  platform: NodeJS.Platform
  env: NodeJS.ProcessEnv
  /** This process's executable (the app to start again). */
  exePath: string
  /** The arguments after the executable (an unpackaged app's own folder first). */
  args: readonly string[]
  /** Where a program is found (default: the env's PATH). */
  find?: (name: string) => string | null
}

/** How `--serve-headless` starts the server app here. */
export function headlessStart(input: HeadlessStartInput): HeadlessStart {
  if (input.platform !== 'linux') return { kind: 'here' }
  if (input.env.DISPLAY || input.env.WAYLAND_DISPLAY) return { kind: 'here' }
  const xvfbRun = (input.find ?? (name => findOnPath(name, input.env.PATH)))(XVFB_RUN)
  if (!xvfbRun) return { kind: 'refused', messageRef: { key: 'main:serve.headless.noVirtualDisplay' } }
  const kept = input.args.filter(arg => arg !== SERVE_HEADLESS_ARG)
  // `-a`: the first free display number, so a second server on the machine doesn't collide.
  return { kind: 'virtualDisplay', command: xvfbRun, args: ['-a', '-s', VIRTUAL_SCREEN, input.exePath, ...kept, SERVE_WINDOWLESS_ARG] }
}

/** Spawns a detached program (child_process.spawn's shape, injected in tests). */
export type SpawnDetached = (command: string, args: string[]) => { unref(): void }

/** Runs `--serve-headless` before the app starts. Returns true when this process
 *  goes on to start windowless; otherwise it has printed what happened and the
 *  caller exits with `exitCode`. */
export function runHeadlessStart(decision: HeadlessStart, io: { spawn: SpawnDetached; print(line: string): void; text(ref: MessageRef): string }): { goOn: true } | { goOn: false; exitCode: number } {
  if (decision.kind === 'here') return { goOn: true }
  if (decision.kind === 'refused') {
    io.print(io.text(decision.messageRef))
    return { goOn: false, exitCode: 1 }
  }
  io.spawn(decision.command, decision.args).unref()
  io.print(io.text({ key: 'main:serve.headless.started' }))
  return { goOn: false, exitCode: 0 }
}
