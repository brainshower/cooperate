// =============================================================================
// The connection steps and Forget, for the screens (Remote Works Like Local
// REQ-012 to REQ-018; Spec §7.4). A screen starts an attempt (adding a server,
// or signing in again), follows its states (broadcast with the attempt id), and
// sends the person's answers back by that id. Forget removes the server here
// and this computer's key there.
//
// The screens are the chooser's Add a server and Sign in again steps (4B). A
// test copy (CATE_E2E) never runs OpenSSH here: no test reaches a real SSH
// account (INV-08). It runs the same steps against the made-up server its spec
// scripted (scriptedSignIn.ts), or can't start them at all.
// =============================================================================

import { app, clipboard, ipcMain, safeStorage } from 'electron'
import log from '../logger'
import { SERVER_FORGET, SERVER_SIGN_IN_ANSWER, SERVER_SIGN_IN_START, SERVER_SIGN_IN_STATE, SERVER_WORKSPACES_CLOSE } from '../../shared/ipc-channels'
import type { ForgetServerResult, ServerWorkspacesClose, SignInAnswer, SignInPurpose, SignInTarget } from '../../shared/serverSignIn'
import { scriptedSignInEffects, signInScript } from '../runtime/scriptedSignIn'
import { broadcastToAll } from '../windowRegistry'
import { getShellEnv } from '../shellEnv'
import { readComputerName } from '../serve/computerName'
import { BRIDGE_LAUNCHER } from '../serve/joinServer'
import { COMPUTER_KEYS_FEATURE } from '../serve/joinContract'
import { openServerSession, ServerSessionError, type ServerSession } from '../serve/serverSession'
import { bridgeOutcome, notRunningError } from '../serve/joinFailure'
import { tee } from '../runtime/transports/joinTransport'
import { runtimes } from '../runtime/runtimeManager'
import { SignInAttempts } from '../runtime/serverSignIn'
import { sshSignInEffects } from '../runtime/serverSignInSsh'
import { readComputerKey } from '../runtime/computerKey'
import { forgetServer, removeComputerKeyThere, type KeyRemoval, type ServerRecord } from '../runtime/serverRecords'
import { forgetServerRecord, saveSignedInServer, serverRecordById, serverRecordForTarget } from '../runtime/sshSecretStore'
import { SshTransport } from '../runtime/transports/sshTransport'
import { recordShells } from './runtime'
import { clearLoopbackFaults } from '../runtime/transports/e2eLoopbackTransport'
import { serverForgotten } from '../runtime/serverForgotten'
import { listWorkspaces } from '../workspaceManager'

const attempts = new SignInAttempts((attemptId, state) => broadcastToAll(SERVER_SIGN_IN_STATE, { attemptId, state }))

const ANSWER_KINDS: ReadonlyArray<SignInAnswer['kind']> = ['confirm', 'clear-identity', 'password', 'code', 'key-file', 'copy-key', 'try-again', 'sign-in-again', 'cancel']

/** A saved server's target: its account and first address (Sign in again from the chooser). */
async function recordTarget(value: unknown): Promise<SignInTarget | null> {
  const recordId = (value as { recordId?: unknown } | null)?.recordId
  if (typeof recordId !== 'string' || !recordId) return null
  const record = await serverRecordById(recordId).catch(() => undefined)
  const first = record?.addresses[0]
  return record && first ? { user: record.user, host: first.host, ...(first.port !== undefined ? { port: first.port } : {}) } : null
}

function asTarget(value: unknown): SignInTarget | null {
  if (typeof value !== 'object' || value === null) return null
  const { user, host, port } = value as Record<string, unknown>
  if (typeof host !== 'string' || !host.trim() || host.length > 255 || /\s/.test(host.trim())) return null
  if (user !== undefined && (typeof user !== 'string' || user.length > 255 || /\s/.test(user))) return null
  if (port !== undefined && (!Number.isInteger(port) || (port as number) < 1 || (port as number) > 65535)) return null
  return { user: (user as string | undefined) ?? '', host: host.trim(), ...(port !== undefined ? { port: port as number } : {}) }
}

function asAnswer(value: unknown): SignInAnswer | null {
  if (typeof value !== 'object' || value === null) return null
  const answer = value as Record<string, unknown>
  const kind = answer.kind as SignInAnswer['kind']
  if (!ANSWER_KINDS.includes(kind)) return null
  if ((kind === 'password' || kind === 'code') && (typeof answer.value !== 'string' || answer.value.length > 4096)) return null
  if (kind === 'key-file' && (typeof answer.path !== 'string' || !answer.path || (answer.passphrase !== undefined && typeof answer.passphrase !== 'string'))) return null
  return answer as SignInAnswer
}

/**
 * Ask a saved server something, signed in as its record says, at each of its
 * addresses in turn until one answers (Forget, the chooser's lists). Never prompts.
 * An answer carries the identity the server's hello named (`serverId`); keeping it
 * is the caller's choice (the chooser's lists keep it; Forget doesn't).
 */
export async function askServer<T>(record: ServerRecord, ask: (session: ServerSession) => Promise<T>, opts: { endShared?: boolean } = {}): Promise<{ ok: true; value: T; serverId?: string } | { ok: false; error?: unknown }> {
  const { shells, serveRoot } = await recordShells(record)
  // The last address's failure: the connection's own message, for the screens that say it (REQ-032 AC2).
  let lastError: unknown
  for (const shell of shells) {
    try {
      // Match JoinTransport: a missing launcher exits 127 when run directly.
      const { channel, ended } = tee(await shell.open(`${serveRoot}/${BRIDGE_LAUNCHER}`))
      const session = await openServerSession(channel, { timeoutMs: 20_000, ...(record.serverId ? { serverId: record.serverId } : {}) })
        .catch(async (error: unknown) => { throw await connectionFailure(shell, error, ended) })
      try {
        const value = await ask(session)
        return { ok: true, value, ...(session.hello.serverId ? { serverId: session.hello.serverId } : {}) }
      } finally {
        session.close()
      }
    } catch (error) {
      // Not reached at this address: the next one.
      lastError = error
    } finally {
      // Forget: no later connection rides the one this ask opened. Otherwise the
      // server's shared connection stays, with any workspace open on it.
      if (opts.endShared && shell instanceof SshTransport) await shell.endSharedConnection()
      await shell.dispose().catch(() => {})
    }
  }
  return { ok: false, ...(lastError !== undefined ? { error: lastError } : {}) }
}

/** Why a session didn't open, in the connection's own words where the bridge said (as a join
 *  says it, joinTransport.ts): CoOperate isn't running there, or the shell's own failure. */
async function connectionFailure(shell: { label: string; failure(stderr: string): Error }, error: unknown, ended: Promise<{ code: number | null; stderr: string }>): Promise<unknown> {
  if (!(error instanceof ServerSessionError) || (error.reason !== 'closed' && error.reason !== 'no-hello')) return error
  const exit = await Promise.race([ended, new Promise<{ code: null; stderr: string }>(resolve => setTimeout(() => resolve({ code: null, stderr: '' }), 5_000).unref?.())])
  const outcome = bridgeOutcome(exit)
  if (outcome === 'not-running') return notRunningError(shell.label, false)
  if (outcome === 'ssh') return shell.failure(exit.stderr)
  return error
}

/** Take this computer's line off the server (REQ-018 AC1): the server is asked even when
 *  this computer has no key, since whether it answers decides the second confirm (F3). */
async function removeKeyOnServer(record: ServerRecord): Promise<KeyRemoval> {
  // A test copy keeps no key: none is made or read through the system's key store (INV-08).
  const key = process.env.CATE_E2E === '1' ? null : await readComputerKey({ dataDir: app.getPath('userData'), safeStorage }).catch(() => null)
  return removeComputerKeyThere(key?.publicKey ?? null, question => askServer(record, question, { endShared: true }), COMPUTER_KEYS_FEATURE)
}

export function registerConnectionStepHandlers(): void {
  ipcMain.handle(SERVER_SIGN_IN_START, async (_event, rawTarget: unknown, rawPurpose: unknown): Promise<{ ok: true; attemptId: string } | { ok: false }> => {
    const target = asTarget(rawTarget) ?? await recordTarget(rawTarget)
    const purpose: SignInPurpose | null = rawPurpose === 'add' || rawPurpose === 'sign-in-again' ? rawPurpose : null
    if (!target || !purpose) return { ok: false }
    const record = await serverRecordForTarget(target).catch(() => undefined)
    const save = ({ account: _account, system }: { account: string; system?: 'darwin' | 'linux' }) => saveSignedInServer(
      { user: target.user || record?.user || '', host: target.host, ...(target.port !== undefined ? { port: target.port } : {}) },
      { ...(system ? { system } : {}) },
    )
    if (process.env.CATE_E2E === '1') {
      // A test copy: the made-up server its spec scripted, or none. Signed in, this computer's
      // key works there: the loopback's refusals of that server end (a spec's `failNext`).
      if (!signInScript()) return { ok: false }
      const saveAndAccept = async (info: { account: string; system?: 'darwin' | 'linux' }) => {
        const id = await save(info)
        const saved = await serverRecordById(id).catch(() => undefined)
        clearLoopbackFaults(saved?.runtimeIds[0] ?? id)
        return id
      }
      const attempt = attempts.start(target, purpose, scriptedSignInEffects({ target, record, save: saveAndAccept }))
      return { ok: true, attemptId: attempt.id }
    }
    const effects = sshSignInEffects({
      target,
      dataDir: app.getPath('userData'),
      safeStorage,
      env: getShellEnv(),
      computerName: () => readComputerName(),
      save: ({ target: kept, system, hostKeys }) => saveSignedInServer(
        { user: kept.user, host: kept.host, ...(kept.port !== undefined ? { port: kept.port } : {}) },
        { hostKeys, ...(system ? { system } : {}) },
      ),
      copy: text => clipboard.writeText(text),
      knownSystem: () => record?.system,
    })
    const attempt = attempts.start(target, purpose, effects)
    return { ok: true, attemptId: attempt.id }
  })

  ipcMain.handle(SERVER_SIGN_IN_ANSWER, (_event, attemptId: unknown, rawAnswer: unknown): boolean => {
    const answer = asAnswer(rawAnswer)
    if (typeof attemptId !== 'string' || !answer) return false
    return attempts.answer(attemptId, answer)
  })

  ipcMain.handle(SERVER_FORGET, async (_event, recordId: unknown, rawOpts: unknown): Promise<ForgetServerResult> => {
    if (typeof recordId !== 'string' || !recordId) return { forgotten: false, keyStillOnServer: false }
    // The second confirm (F3) forgets it here even though it can't be reached (REQ-031 AC3).
    const evenIfUnreachable = (rawOpts as { evenIfUnreachable?: unknown } | null)?.evenIfUnreachable === true
    const result = await forgetServer(recordId, {
      record: serverRecordById,
      // Closed as closing them does (AC5): every window closes them, their
      // connections end and no reconnect runs.
      closeOpen: async (runtimeIds, serverId) => {
        const close: ServerWorkspacesClose = { runtimeIds, ...(serverId ? { serverId } : {}) }
        broadcastToAll(SERVER_WORKSPACES_CLOSE, close)
        // Its windows close them before anything of it is forgotten, so a close
        // can't put one back in the history afterwards.
        await closedEverywhere(close)
        for (const id of runtimeIds) {
          runtimes.cancelReconnect(id)
          await runtimes.closeRemote(id).catch(error => log.warn('[forget] could not close a workspace: %O', error))
        }
      },
      removeKeyOnServer,
      forgetHere: forgetServerRecord,
      // Its workspaces leave this computer's history, sessions and cached list too (REQ-018 AC2).
      forgetKept: async record => serverForgotten({ recordId: record.id, runtimeIds: [...record.runtimeIds], ...(record.serverId ? { serverId: record.serverId } : {}) }),
    }, { evenIfUnreachable })
    if (result.forgotten) log.info('[forget] a server was forgotten (key %s)', result.keyStillOnServer ? 'still there' : 'removed')
    else if (result.unreachable) log.info('[forget] the server could not be reached; nothing was forgotten yet')
    return result
  })
}

/** Wait (a few seconds at most) until no window has a workspace on that server. */
async function closedEverywhere(close: ServerWorkspacesClose, timeoutMs = 5_000): Promise<void> {
  const onServer = () => listWorkspaces().some(ws => ws.connection?.kind === 'server'
    && (close.runtimeIds.includes(ws.connection.runtimeId) || (!!close.serverId && ws.connection.serverId === close.serverId)))
  const until = Date.now() + timeoutMs
  while (onServer() && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 50))
  if (onServer()) log.warn('[forget] a workspace on the server is still open')
}

/** Quitting: every attempt ends, its SSH processes stopped. */
export function cancelConnectionSteps(): void {
  attempts.cancelAll()
}
