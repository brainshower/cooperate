// =============================================================================
// Why a join didn't happen, in the connection card's terms (Always-On Server
// REQ-003; Build Spec C-1). The joining app runs two things over SSH (REQ-001
// AC5): the bridge launcher, and, when the bridge says nobody is serving, the
// start command (REQ-002). Their results map to the card's states here:
//
//   - the bridge's "not running" (exit 69 with its marker, or 127: the launcher
//     is gone after a clean quit) → start it, or the not-running card;
//   - the start command reporting nobody logged in there → not running, "log in
//     there" (AC1);
//   - the start command finding no {{appName}} there (no app it served from, and
//     none of the platform's name) → not installed, with Retry (AC5);
//   - the server refusing the join because another copy there holds the
//     folder's lock → folder open in another copy, with Retry (REQ-001 AC2);
//   - the start command failing, or the app not answering after it ran → can't
//     start, with Retry (AC3);
//   - SSH getting no answer at all (timeout, no route, host down) → can't reach,
//     may be asleep (AC2); a refusal keeps the plain can't-reach card; an
//     immediate "no route" to a home-network address on a Mac → can't reach,
//     macOS is blocking it (Always-On Server Fixes REQ-008, networkBlock.ts);
//   - the server's join contract outside this app's → the update card (REQ-005 AC4);
//   - the server refusing, or ending, a join because its switch "Let other
//     computers connect" is off → serving off, with Retry and no automatic retry
//     (REQ-003 AC7, REQ-029);
//   - the Linux start command finding no display and no `xvfb-run` → needs xvfb,
//     never couldn't start (REQ-003 AC8, REQ-027 AC2).
//
// Every message is a resource naming the server as the person typed it (INV-11):
// no id, socket path or code reaches the screen.
// =============================================================================

import { BRAND } from '../../shared/brand'
import { MessageError } from '../../shared/i18n/messageError'
import type { MessageRef } from '../../shared/i18n'
import type { NetworkBlock, RuntimeUpdateNeededInfo } from '../../shared/types'
import { connectFailureFact, connectPlatform, networkBlockOf } from './networkBlock'
import type { ServePlatformName } from './platform'
import { BRIDGE_EXIT, BRIDGE_FAILED, BRIDGE_NOT_RUNNING } from '../../runtime/joinBridge'

/** The start command prints this when nobody is logged in there (REQ-003 AC1). */
export const START_NOT_LOGGED_IN = `${BRAND.pinned.envPrefix}START_NOT_LOGGED_IN`
/** The start command prints this when it finds no {{appName}} there to start (REQ-003 AC5). */
export const START_NOT_INSTALLED = `${BRAND.pinned.envPrefix}START_NOT_INSTALLED`
/** The Linux start command prints this when there is no display and no `xvfb-run` to make one (REQ-003 AC8). */
export const START_NO_XVFB = `${BRAND.pinned.envPrefix}START_NO_XVFB`

/** The shell's own "command not found / can't open": the launcher is gone. */
const SHELL_CANT_RUN = 127
/** OpenSSH's own failure (it couldn't connect or sign in). */
const SSH_FAILED = 255

/** SSH error codes (sshTransport.ts). `ssh-no-answer`: the attempt got no answer at all. */
export const SSH_NO_ANSWER = 'ssh-no-answer'
/** What OpenSSH prints when nothing answers: a connect timeout, no route, a host that's down. */
export const NO_ANSWER = /timed out|no route to host|host is down|network is unreachable/i

export type BridgeOutcome =
  /** Nobody serves there: no socket, a stale one, or no launcher. */
  | 'not-running'
  /** The bridge couldn't connect for another reason. */
  | 'failed'
  /** SSH itself failed (classified from its own output). */
  | 'ssh'
  /** The channel closed without saying why. */
  | 'closed'

/** How a bridge that ended before the join reads. */
export function bridgeOutcome(exit: { code: number | null; stderr: string }): BridgeOutcome {
  if (exit.stderr.includes(BRIDGE_NOT_RUNNING) || exit.code === BRIDGE_EXIT.notRunning || exit.code === SHELL_CANT_RUN) return 'not-running'
  if (exit.code === SSH_FAILED) return 'ssh'
  if (exit.stderr.includes(BRIDGE_FAILED) || exit.code === BRIDGE_EXIT.failed) return 'failed'
  return 'closed'
}

export type StartOutcome = 'started' | 'not-logged-in' | 'not-installed' | 'no-xvfb' | 'failed'

/** How the start command's run reads: its markers first, then its exit code. */
export function startOutcome(result: { code: number; stdout: string }): StartOutcome {
  if (result.stdout.includes(START_NOT_LOGGED_IN)) return 'not-logged-in'
  if (result.stdout.includes(START_NOT_INSTALLED)) return 'not-installed'
  if (result.stdout.includes(START_NO_XVFB)) return 'no-xvfb'
  return result.code === 0 ? 'started' : 'failed'
}

/** What the card shows for a failed join. */
export type JoinCardState =
  | { phase: 'notRunning'; quit: boolean }
  | { phase: 'cantStart' }
  | { phase: 'notInstalled' }
  | { phase: 'folderLocked' }
  | { phase: 'servingOff' }
  | { phase: 'noXvfb' }
  /** `networkBlock`: this computer's operating system clearly blocked it from its
   *  home network (Always-On Server Fixes REQ-008): the card's blocked state. */
  | { phase: 'unreachable'; asleep: boolean; networkBlock?: NetworkBlock }
  | { phase: 'updateNeeded'; info: RuntimeUpdateNeededInfo }

/** The code of an address that reached another server (differentServerError). */
export const DIFFERENT_SERVER = 'join-different-server'

/** Codes of the join's stopped states: trying again on a timer can't help, so
 *  no automatic retry runs (remoteReconnect.ts STOP_CODES). */
export const JOIN_STOP_CODES = ['join-not-running', 'join-cant-start', 'join-not-installed', 'join-folder-locked', 'join-serving-off', 'join-no-xvfb', 'join-contract', 'join-refused', DIFFERENT_SERVER] as const

/** A join that ended in one of the card's own states. */
export class JoinStateError extends MessageError {
  constructor(readonly state: JoinCardState, ref: MessageRef, code: string) {
    super(ref, code)
  }
}

/** Not running there, and not started now. `quit`: it was quit there. */
export function notRunningError(target: string, quit: boolean): JoinStateError {
  return new JoinStateError({ phase: 'notRunning', quit }, { key: 'workspace:runtime.errors.join.notRunning', params: { target } }, 'join-not-running')
}

/** Nobody is logged in there, so it can't be started (REQ-003 AC1). */
export function notLoggedInError(target: string): JoinStateError {
  return new JoinStateError({ phase: 'notRunning', quit: false }, { key: 'workspace:runtime.errors.join.notLoggedIn', params: { target } }, 'join-not-running')
}

/** The start ran, but the app didn't come up there (REQ-003 AC3). */
export function cantStartError(target: string): JoinStateError {
  return new JoinStateError({ phase: 'cantStart' }, { key: 'workspace:runtime.errors.join.cantStart', params: { target } }, 'join-cant-start')
}

/** Nothing to start there: {{appName}} isn't installed on the server (REQ-003
 *  AC5). Nothing is copied there (INV-01). */
export function notInstalledError(target: string): JoinStateError {
  return new JoinStateError({ phase: 'notInstalled' }, { key: 'workspace:runtime.errors.join.notInstalled', params: { target } }, 'join-not-installed')
}

/** The server refused the join: another copy of {{appName}} there holds the
 *  folder's lock (REQ-001 AC2). Nothing was opened there. */
export function folderLockedError(target: string): JoinStateError {
  return new JoinStateError({ phase: 'folderLocked' }, { key: 'workspace:runtime.errors.join.folderLocked', params: { target } }, 'join-folder-locked')
}

/** The server has "Let other computers connect" off (REQ-003 AC7, REQ-029 AC4,
 *  AC6): it refused the join, or ended it. Nothing there is changed from here. */
export function servingOffError(target: string): JoinStateError {
  return new JoinStateError({ phase: 'servingOff' }, { key: 'workspace:runtime.errors.join.servingOff', params: { target } }, 'join-serving-off')
}

/** A Linux server with no display and no `xvfb-run` (REQ-003 AC8): nothing is
 *  installed from here. */
export function noXvfbError(target: string): JoinStateError {
  return new JoinStateError({ phase: 'noXvfb' }, { key: 'workspace:runtime.errors.join.noXvfb', params: { target } }, 'join-no-xvfb')
}

/** The server's join contract is outside this app's (REQ-005 AC4): the update card. */
export function contractError(info: RuntimeUpdateNeededInfo): JoinStateError {
  return new JoinStateError({ phase: 'updateNeeded', info }, { key: 'workspace:runtime.errors.updateNeeded' }, 'join-contract')
}

/** The server refused the join for a reason trying again can't fix (a folder it
 *  doesn't have, a frame it didn't understand): the plain can't-reach card. */
export function refusedError(target: string, reason: 'folder' | 'malformed'): JoinStateError {
  return new JoinStateError(
    { phase: 'unreachable', asleep: false },
    { key: reason === 'folder' ? 'workspace:runtime.errors.join.folderMissing' : 'workspace:runtime.errors.join.refused', params: { target } },
    'join-refused',
  )
}

/** The address reached another server than the workspace's (REQ-004 AC4): it
 *  is passed over for the workspace's next address; with none left, the plain
 *  can't-reach card names it. */
export function differentServerError(target: string): JoinStateError {
  return new JoinStateError({ phase: 'unreachable', asleep: false }, { key: 'workspace:runtime.errors.join.differentServer', params: { target } }, DIFFERENT_SERVER)
}

/** The join didn't happen for a reason that may pass (the server's back end not
 *  up yet, a channel that closed): can't reach, and retries go on. */
export function joinFailedError(target: string): MessageError {
  return new MessageError({ key: 'workspace:runtime.errors.join.failed', params: { target } }, 'join-failed')
}

/** True for an SSH failure that got no answer at all (Build Spec C-1, "which
 *  can't-reach card"). */
export function isNoAnswer(error: unknown): boolean {
  return (error as { code?: unknown } | null | undefined)?.code === SSH_NO_ANSWER
}

/** The card a failed join (or any failed connect of a joined workspace) shows.
 *  A clear Local Network block is judged first, by this computer's platform (the
 *  one making the connection, REQ-008 AC8); every other failure keeps today's
 *  mapping exactly (AC5). */
export function joinCardState(error: unknown, platform: ServePlatformName | NodeJS.Platform = connectPlatform()): JoinCardState {
  if (error instanceof JoinStateError) return error.state
  const networkBlock = networkBlockOf(platform, connectFailureFact(error))
  return { phase: 'unreachable', asleep: isNoAnswer(error), ...(networkBlock ? { networkBlock } : {}) }
}
