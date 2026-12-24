// T-U-23.2.03 — a failed join in the connection card's terms (Always-On Server
// REQ-003 AC1–AC4, REQ-005 AC4; Build Spec C-1): the bridge's and the start
// command's results map to not running (nobody logged in, or quit there), can't
// start (a start that ran and failed only: a start with no known app is not
// installed, T-U-23.2.27), and can't reach (may be asleep only when nothing
// answered); every message names the server as typed, never an id, socket path
// or code.
// T-U-23.2.27 — not installed on the server and a folder held by another copy
// map to their own card states, never "couldn't start"; the server's platform
// from the last join is kept on the workspace for the asleep card (REQ-003 AC2,
// AC5; REQ-001 AC2; fixture-user, 2026-12-08).
// Test Plans: always-on-server §4.1.3, always-on-server-fixes §4.3.2
import { describe, expect, it } from 'vitest'
import { englishText } from '../../shared/i18n'
import { refOf } from '../../shared/i18n/messageError'
import { BRIDGE_EXIT, BRIDGE_FAILED, BRIDGE_NOT_RUNNING } from '../../runtime/joinBridge'
import { retryClass } from '../runtime/remoteReconnect'
import { openSshFailure } from '../runtime/transports/sshTransport'
import { recordJoin } from '../../shared/workspaceEntry'
import type { ServerConnection } from '../../shared/workspaceEntry'
import {
  START_NOT_INSTALLED, START_NOT_LOGGED_IN, START_NO_XVFB, bridgeOutcome, cantStartError, contractError, folderLockedError, isNoAnswer, joinCardState,
  joinFailedError, noXvfbError, notInstalledError, notLoggedInError, notRunningError, refusedError, servingOffError, startOutcome,
} from './joinFailure'
import { parseJoinAnswer, parseJoinEnded, parseJoinHello } from './joinHello'

const TARGET = 'fixture-user@home-mac'
/** Internal words no message may carry (INV-11). */
const INTERNAL = /srv_|\.sock|runtime|daemon|bridge|E[A-Z]{3,}|COOPERATE_|join-/

describe('T-U-23.2.03 the bridge\'s end, read', () => {
  it('not running: its marker, its exit code, or a launcher that is gone (exit 127)', () => {
    expect(bridgeOutcome({ code: BRIDGE_EXIT.notRunning, stderr: `${BRIDGE_NOT_RUNNING}\n` })).toBe('not-running')
    expect(bridgeOutcome({ code: BRIDGE_EXIT.notRunning, stderr: '' })).toBe('not-running')
    expect(bridgeOutcome({ code: 127, stderr: 'sh: /home/m/.cooperate/serve/bridge: No such file or directory' })).toBe('not-running')
  })

  it('SSH\'s own failure (255) is read from SSH\'s output, not as "not running"', () => {
    expect(bridgeOutcome({ code: 255, stderr: 'ssh: connect to host h port 22: Operation timed out' })).toBe('ssh')
  })

  it('another connect failure, and a close with nothing said, are neither', () => {
    expect(bridgeOutcome({ code: BRIDGE_EXIT.failed, stderr: `${BRIDGE_FAILED} EACCES\n` })).toBe('failed')
    expect(bridgeOutcome({ code: 0, stderr: '' })).toBe('closed')
    expect(bridgeOutcome({ code: null, stderr: '' })).toBe('closed')
  })
})

describe('T-U-23.2.03 the start command\'s run, read', () => {
  it('nobody logged in there: its marker, whatever the exit code', () => {
    expect(startOutcome({ code: 0, stdout: `${START_NOT_LOGGED_IN}\n` })).toBe('not-logged-in')
    expect(startOutcome({ code: 1, stdout: `${START_NOT_LOGGED_IN}\n` })).toBe('not-logged-in')
  })

  it('no app there to start: its own marker, never "failed" (T-U-23.2.27)', () => {
    expect(startOutcome({ code: 0, stdout: `${START_NOT_INSTALLED}\n` })).toBe('not-installed')
    expect(startOutcome({ code: 1, stdout: `${START_NOT_INSTALLED}\n` })).toBe('not-installed')
  })

  it('started on exit 0; failed otherwise', () => {
    expect(startOutcome({ code: 0, stdout: '' })).toBe('started')
    expect(startOutcome({ code: 1, stdout: '' })).toBe('failed')
    expect(startOutcome({ code: 127, stdout: '' })).toBe('failed')
  })
})

describe('T-U-23.2.03 card states', () => {
  it('nobody logged in: not running, "log in there" (AC1)', () => {
    expect(joinCardState(notLoggedInError(TARGET))).toStrictEqual({ phase: 'notRunning', quit: false })
  })

  it('quit there: not running, "Start it there" (run log Parked 4 A)', () => {
    expect(joinCardState(notRunningError(TARGET, true))).toStrictEqual({ phase: 'notRunning', quit: true })
  })

  it('no answer at all: can\'t reach, may be asleep (AC2); a refusal or a wrong address keeps the plain card', () => {
    for (const detail of [
      'ssh: connect to host home-mac port 22: Operation timed out',
      'ssh: connect to host home-mac port 22: No route to host',
      'ssh: connect to host home-mac port 22: Host is down',
      'ssh: connect to host 10.0.0.2 port 22: Network is unreachable',
    ]) {
      const error = openSshFailure('ssh', TARGET, detail)
      expect(isNoAnswer(error)).toBe(true)
      expect(joinCardState(error)).toStrictEqual({ phase: 'unreachable', asleep: true })
      // The automatic retries continue (AC2).
      expect(retryClass(error)).toBe('keepTrying')
    }
    for (const detail of [
      'ssh: connect to host home-mac port 22: Connection refused',
      'ssh: Could not resolve hostname home-mac: nodename nor servname provided, or not known',
      'fixture-user@home-mac: Permission denied (publickey).',
    ]) {
      expect(joinCardState(openSshFailure('ssh', TARGET, detail))).toStrictEqual({ phase: 'unreachable', asleep: false })
    }
  })

  it('the start ran but nothing answered: can\'t start, with Retry (AC3)', () => {
    expect(joinCardState(cantStartError(TARGET))).toStrictEqual({ phase: 'cantStart' })
  })

  it('outside the join contract: the update card, never a back end of this computer\'s (REQ-005 AC4)', () => {
    const info = { side: 'server' as const, serverRelease: '0.1.0', localRelease: '0.2.0', joined: true }
    expect(joinCardState(contractError(info))).toStrictEqual({ phase: 'updateNeeded', info })
  })

  it('a refused folder is the plain can\'t-reach card; a join that may pass is too', () => {
    expect(joinCardState(refusedError(TARGET, 'folder'))).toStrictEqual({ phase: 'unreachable', asleep: false })
    expect(joinCardState(joinFailedError(TARGET))).toStrictEqual({ phase: 'unreachable', asleep: false })
  })

  it('the stopped states don\'t retry on a timer; a join that may pass does', () => {
    for (const error of [notLoggedInError(TARGET), notRunningError(TARGET, true), cantStartError(TARGET), refusedError(TARGET, 'folder'),
      notInstalledError(TARGET), folderLockedError(TARGET),
      contractError({ side: 'computer', localRelease: '0.2.0', joined: true })]) {
      expect(retryClass(error)).toBe('stop')
    }
    expect(retryClass(joinFailedError(TARGET))).toBe('keepTrying')
  })

  it('every message names the server as typed and carries no id, path or code (AC4, INV-11)', () => {
    const errors = [
      notLoggedInError(TARGET), notRunningError(TARGET, false), notRunningError(TARGET, true), cantStartError(TARGET),
      notInstalledError(TARGET), folderLockedError(TARGET), refusedError(TARGET, 'folder'), refusedError(TARGET, 'malformed'), joinFailedError(TARGET),
    ]
    for (const error of errors) {
      const text = englishText(refOf(error)!)
      expect(text).toContain(TARGET)
      expect(text).not.toMatch(INTERNAL)
      expect(text).not.toMatch(/\{\{/)
    }
    expect(englishText(refOf(contractError({ side: 'server', localRelease: '0.2.0' }))!)).not.toMatch(INTERNAL)
  })
})

describe('T-U-23.2.27 not installed, folder held by another copy, and the server\'s platform', () => {
  it('not installed there is its own state, not "couldn\'t start" (REQ-003 AC5)', () => {
    expect(joinCardState(notInstalledError(TARGET))).toStrictEqual({ phase: 'notInstalled' })
    expect(joinCardState(notInstalledError(TARGET))).not.toStrictEqual({ phase: 'cantStart' })
  })

  it('a folder held by another copy there is its own state, not the plain can\'t-reach card (REQ-001 AC2)', () => {
    expect(joinCardState(folderLockedError(TARGET))).toStrictEqual({ phase: 'folderLocked' })
  })

  it('their messages name the server as typed, with no id, path or code', () => {
    expect(englishText(refOf(notInstalledError(TARGET))!)).toBe(`CoOperate isn't installed on "${TARGET}"`)
    expect(englishText(refOf(folderLockedError(TARGET))!)).toContain(TARGET)
    for (const error of [notInstalledError(TARGET), folderLockedError(TARGET)]) expect(englishText(refOf(error)!)).not.toMatch(INTERNAL)
  })

  it('the hello\'s platform is read when valid and dropped otherwise (an older server: unknown)', () => {
    const hello = { t: 'join-hello', serverId: '0123456789abcdef0123', release: '1.0.0', contract: { oldest: 1, newest: 1 }, features: [] }
    expect(parseJoinHello({ ...hello, platform: 'linux' })?.platform).toBe('linux')
    expect(parseJoinHello({ ...hello, platform: 'darwin' })?.platform).toBe('darwin')
    expect(parseJoinHello({ ...hello, platform: 'win32' })).not.toHaveProperty('platform')
    expect(parseJoinHello(hello)).not.toHaveProperty('platform')
  })

  it('a join keeps the server\'s platform on the workspace; the next join with another platform replaces it; none reported keeps it (AC2)', () => {
    const connection: ServerConnection = { kind: 'server', runtimeId: 'srv_a', host: 'home-mac', user: 'fixture-user', remotePath: '/fixture/local-account/p' }
    const joined = recordJoin(connection, { serverId: 'srv_0123456789abcdef0123456789abcdef', platform: 'darwin' })
    expect(joined.serverPlatform).toBe('darwin')
    expect(recordJoin(joined, { serverId: joined.serverId!, platform: 'linux' }).serverPlatform).toBe('linux')
    expect(recordJoin(joined, { serverId: joined.serverId! }).serverPlatform).toBe('darwin')
  })
})

// T-U-23.2.29 — needs xvfb and serving off (REQ-003 AC3, AC7, AC8; REQ-027 AC2).
describe('T-U-23.2.29 needs xvfb and serving off', () => {
  it('the Linux start command\'s missing-xvfb result is its own, never couldn\'t start; a crash at start still is', () => {
    expect(startOutcome({ code: 0, stdout: `${START_NO_XVFB}\n` })).toBe('no-xvfb')
    expect(startOutcome({ code: 1, stdout: `${START_NO_XVFB}\n` })).toBe('no-xvfb')
    expect(START_NO_XVFB).not.toBe(START_NOT_INSTALLED)
    expect(START_NO_XVFB).not.toBe(START_NOT_LOGGED_IN)
    expect(startOutcome({ code: 1, stdout: 'Segmentation fault\n' })).toBe('failed')
    expect(startOutcome({ code: 0, stdout: '' })).toBe('started')
    expect(joinCardState(noXvfbError(TARGET))).toStrictEqual({ phase: 'noXvfb' })
    expect(joinCardState(cantStartError(TARGET))).toStrictEqual({ phase: 'cantStart' })
  })

  it('a serving-off refusal, or a join ended for it, reads as the serving-off card and stops automatic retries; other refusals keep theirs', () => {
    expect(parseJoinAnswer({ t: 'join-refused', reason: 'serving-off' })).toStrictEqual({ t: 'join-refused', reason: 'serving-off' })
    expect(parseJoinEnded({ t: 'join-ended', reason: 'serving-off' })).toStrictEqual({ t: 'join-ended', reason: 'serving-off' })
    expect(parseJoinEnded({ t: 'join-ended', reason: 'other' })).toBeNull()
    expect(joinCardState(servingOffError(TARGET))).toStrictEqual({ phase: 'servingOff' })
    expect(retryClass(servingOffError(TARGET))).toBe('stop')
    expect(retryClass(noXvfbError(TARGET))).toBe('stop')
    expect(joinCardState(folderLockedError(TARGET))).toStrictEqual({ phase: 'folderLocked' })
    expect(joinCardState(refusedError(TARGET, 'malformed'))).toStrictEqual({ phase: 'unreachable', asleep: false })
    expect(retryClass(joinFailedError(TARGET))).toBe('keepTrying')
  })

  it('their messages name the server as typed and carry no id, path or code (INV-11)', () => {
    for (const error of [servingOffError(TARGET), noXvfbError(TARGET)]) {
      const text = englishText(refOf(error)!)
      expect(text).toContain(TARGET)
      expect(text).not.toMatch(INTERNAL)
    }
  })
})

// T-U-23.3.10 — a clear Local Network block gives its own card state; anything
// unclear keeps today's states exactly; the block is judged by this computer's
// platform, not the server's (Always-On Server Fixes REQ-008 AC5, AC7, AC8).
// Test Plan §4.3.2.
describe('T-U-23.3.10 the blocked card state, or today\'s', () => {
  const blockedSsh = (address: string, elapsedMs: number, words = 'No route to host') =>
    openSshFailure('ssh', `fixture-user@${address}`, `ssh: connect to host ${address} port 22: ${words}`, undefined, { address, elapsedMs })

  it('blocked: can\'t reach with the block and its platform, and the asleep card\'s retries still run (AC7)', () => {
    const error = blockedSsh('192.168.1.10', 3)
    expect(joinCardState(error, 'darwin')).toStrictEqual({ phase: 'unreachable', asleep: true, networkBlock: { kind: 'local-network-blocked', platform: 'darwin' } })
    expect(retryClass(error)).toBe('keepTrying')
  })

  it('unclear gives exactly today\'s states: an immediate "no route" to a Tailscale address, a slow one, a timeout, a refusal', () => {
    expect(joinCardState(blockedSsh('192.0.2.103', 3), 'darwin')).toStrictEqual({ phase: 'unreachable', asleep: true })
    expect(joinCardState(blockedSsh('192.168.1.10', 5_000), 'darwin')).toStrictEqual({ phase: 'unreachable', asleep: true })
    expect(joinCardState(blockedSsh('192.168.1.10', 20_000, 'Operation timed out'), 'darwin')).toStrictEqual({ phase: 'unreachable', asleep: true })
    expect(joinCardState(blockedSsh('192.168.1.10', 3, 'Connection refused'), 'darwin')).toStrictEqual({ phase: 'unreachable', asleep: false })
    // The join's own states are untouched.
    expect(joinCardState(notRunningError(TARGET, false), 'darwin')).toStrictEqual({ phase: 'notRunning', quit: false })
    expect(joinCardState(refusedError(TARGET, 'folder'), 'darwin')).toStrictEqual({ phase: 'unreachable', asleep: false })
  })

  it('this computer\'s platform decides (AC8): a Linux laptop joining a Mac is unclear; a Mac joining a Linux server can be blocked', () => {
    const error = blockedSsh('192.168.1.10', 3)
    // The server's platform is not an input at all: only the one making the connection is.
    expect(joinCardState(error, 'linux')).toStrictEqual({ phase: 'unreachable', asleep: true })
    expect(joinCardState(error, 'darwin')).toMatchObject({ networkBlock: { platform: 'darwin' } })
  })
})
