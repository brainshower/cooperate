// =============================================================================
// JoinTransport — how a joining app reaches a remote workspace (Always-On
// Server REQ-001, REQ-002, REQ-003, REQ-005; Spec §7.2). It runs no back end of
// its own and copies nothing (REQ-001 AC5, INV-01): over the remote shell (the
// user's SSH login, or the E2E loopback's local `sh`) it runs only
//
//   1. the server app's executable bridge launcher, `<serve root>/bridge`, whose stdio
//      is the join channel: `joinOverChannel` reads the hello, checks the join
//      contract, joins the folder, and hands back the back end's own protocol
//      for `RuntimeRpcClient`, exactly as a back end's stdio was;
//   2. when the bridge says nobody serves there, a probe (the server's platform,
//      whether it was quit there) and, when this attempt may start it, the start
//      script (startServer.ts), then the bridge again until it answers.
//
// A join that fails never falls back to anything else: it ends in one of the
// card's states (joinFailure.ts). Reconnects build a new JoinTransport from the
// saved connection, so they rejoin the same server app (REQ-001 AC4).
// =============================================================================

import { RUNTIME_VERSION } from '../../../runtime/version'
import type { RuntimeServerInfo, ServerAddress } from '../../../shared/types'
import { BRIDGE_LAUNCHER } from '../../serve/joinServer'
import { JoinFailure, joinOverChannel, type JoinClientOptions, type JoinedChannel } from '../../serve/joinClient'
import { JOIN_CONTRACT_RANGE, JOIN_REQUIRED_FEATURES } from '../../serve/joinContract'
import { computerName } from '../../serve/computerName'
import {
  bridgeOutcome, cantStartError, contractError, differentServerError, folderLockedError, joinFailedError, noXvfbError, notInstalledError, notLoggedInError, notRunningError,
  refusedError, servingOffError, startOutcome,
} from '../../serve/joinFailure'
import { parseProbe, probeCommand, startScript } from '../../serve/startServer'
import { shellQuote, type RemoteExecResult, type RuntimeChannel, type RuntimeTransport } from './transport'

/** What the joining app needs from the way it reaches the server. */
export interface RemoteShell {
  /** The server as the person typed it: the only name messages use (INV-11). */
  readonly label: string
  /** Run a command to its end; throws when the shell itself can't reach the server. */
  exec(cmd: string): Promise<RemoteExecResult>
  /** Run a long-lived command whose stdio is the channel. */
  open(cmd: string): Promise<RuntimeChannel>
  /** The failure the shell's own output (exit 255) stands for. */
  failure(stderr: string): Error
  dispose(): Promise<void>
}

/** Whether an attempt may run the start command when nobody serves there:
 *  `always` for what the person asked for (Connect, Retry, Start it there);
 *  `unlessQuit` for what runs by itself (reconnects, a restored workspace),
 *  which never starts a copy quit there (run log Parked 4 A); `never` for the
 *  look a joined screen makes every 10 s while its quit card shows, which only
 *  joins a copy already serving (Always-On Server Fixes REQ-022). */
export type StartPolicy = 'always' | 'unlessQuit' | 'never'

export interface JoinTransportOptions {
  shell: RemoteShell
  /** The workspace's folder on the server. */
  folder: string
  /** The id this app gives the server's back end (its `RemoteRuntime`'s id). */
  runtimeId: string
  /** The server identity the workspace has recorded (REQ-004 AC4): another
   *  server answering at this address is never joined. */
  serverId?: string
  /** The address this transport's shell reaches (reported after the join, so
   *  the entry puts the one that worked first). */
  address?: ServerAddress
  /** The serve folder on the server, as a shell word (startServer.ts `serveRootWord`). */
  serveRoot: string
  startPolicy: StartPolicy
  /** The start script to run instead of the platform's (E2E: the test build);
   *  `null`: never start (a test with none given must not reach an installed app). */
  startOverride?: string | null
  /** How long a started app has to answer on the socket. */
  startTimeoutMs?: number
  startPollMs?: number
  screenName?: string
  join?: JoinClientOptions
}

type BridgeTry =
  | { kind: 'joined'; joined: JoinedChannel }
  | { kind: 'not-running' }
  | { kind: 'error'; error: Error }

/** A raw channel with its stderr and close shared out, so the join can use them
 *  and this transport can still read how the bridge ended. */
export function tee(raw: RuntimeChannel): { channel: RuntimeChannel; ended: Promise<{ code: number | null; stderr: string }> } {
  const stderrListeners: Array<(chunk: string | Buffer) => void> = []
  const closeListeners: Array<(info: { code: number | null }) => void> = []
  let stderr = ''
  let closed: { code: number | null } | null = null
  let ended!: (exit: { code: number | null; stderr: string }) => void
  const endedPromise = new Promise<{ code: number | null; stderr: string }>(resolve => { ended = resolve })
  raw.onStderr?.(chunk => {
    if (stderr.length < 8192) stderr += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
    for (const listener of stderrListeners) listener(chunk)
  })
  raw.onClose(info => {
    closed = info
    ended({ code: info.code, stderr })
    for (const listener of closeListeners) listener(info)
  })
  return {
    ended: endedPromise,
    channel: {
      write: line => raw.write(line),
      onData: cb => raw.onData(cb),
      onStderr: cb => { stderrListeners.push(cb) },
      onClose: cb => {
        if (closed) cb(closed)
        else closeListeners.push(cb)
      },
      kill: () => raw.kill(),
    },
  }
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

export class JoinTransport implements RuntimeTransport {
  readonly kind = 'server'
  private joined: JoinedChannel | null = null

  constructor(private readonly opts: JoinTransportOptions) {}

  /** How the server is reached (tests). */
  get shell(): RemoteShell {
    return this.opts.shell
  }

  /** Whether this attempt may run the start command (tests). */
  get startPolicy(): StartPolicy {
    return this.opts.startPolicy
  }

  /** Nothing of this computer's is copied to a joined server (REQ-001 AC5). */
  async bootstrap(): Promise<void> {}

  /** What the join told of the server: its release (the Server section's note,
   *  REQ-005 AC1), and nothing to remove or update from here (Build Spec C-4). */
  serverInfo(): RuntimeServerInfo | null {
    if (!this.joined) return null
    return {
      setUpCopy: false,
      serverRelease: this.joined.hello.release,
      localRelease: RUNTIME_VERSION,
      processorsMatch: false,
      canSupply: false,
      joined: true,
      serverId: this.joined.hello.serverId,
      serverFolder: this.joined.folder,
      ...(this.joined.hello.platform ? { serverPlatform: this.joined.hello.platform } : {}),
      ...(this.joined.serverName ? { serverName: this.joined.serverName } : {}),
      ...(this.opts.address ? { address: this.opts.address } : {}),
    }
  }

  async launch(): Promise<RuntimeChannel> {
    const first = await this.tryBridge()
    if (first.kind === 'joined') return this.accept(first.joined)
    if (first.kind === 'error') throw first.error

    // Nobody serves there. Look once, then start it if this attempt may.
    const target = this.opts.shell.label
    // A look runs only while the quit card shows, and keeps it: nothing is run there.
    if (this.opts.startPolicy === 'never') throw notRunningError(target, true)
    const probe = parseProbe((await this.opts.shell.exec(`sh -c ${shellQuote(probeCommand(this.opts.serveRoot))}`)).stdout)
    if (this.opts.startPolicy === 'unlessQuit' && probe.quit) throw notRunningError(target, true)
    const script = this.opts.startOverride === undefined ? startScript(probe.platform, this.opts.serveRoot) : this.opts.startOverride
    // No start command known for this server (a test given none): nothing to start there.
    if (script === null) throw notInstalledError(target)
    const started = startOutcome(await this.opts.shell.exec(`sh -c ${shellQuote(script)}`))
    if (started === 'not-logged-in') throw notLoggedInError(target)
    if (started === 'not-installed') throw notInstalledError(target)
    if (started === 'no-xvfb') throw noXvfbError(target)
    if (started === 'failed') throw cantStartError(target)

    const deadline = Date.now() + (this.opts.startTimeoutMs ?? 60_000)
    while (Date.now() < deadline) {
      await sleep(this.opts.startPollMs ?? 1_000)
      const next = await this.tryBridge()
      if (next.kind === 'joined') return this.accept(next.joined)
      if (next.kind === 'error') throw next.error
    }
    throw cantStartError(target)
  }

  /** The server ended the join because its switch was turned off (REQ-029 AC6):
   *  the serving-off card, with no automatic retry. */
  closeError(): Error | null {
    return this.joined?.endedBy() === 'serving-off' ? servingOffError(this.opts.shell.label) : null
  }

  private accept(joined: JoinedChannel): RuntimeChannel {
    this.joined = joined
    return joined.channel
  }

  private async tryBridge(): Promise<BridgeTry> {
    const { shell } = this.opts
    // Invoke the executable directly so a missing launcher returns 127.
    // On Linux, dash can return 2 when asked to interpret a missing script.
    const raw = await shell.open(`${this.opts.serveRoot}/${BRIDGE_LAUNCHER}`)
    const { channel, ended } = tee(raw)
    try {
      const joined = await joinOverChannel(channel, {
        folder: this.opts.folder,
        // This computer by its own name ("the laptop"), never an id (Matt, 2026-12-08).
        screen: { name: this.opts.screenName ?? await computerName(), kind: 'computer' },
        runtimeId: this.opts.runtimeId,
        ...(this.opts.serverId ? { serverId: this.opts.serverId } : {}),
      }, {
        ...this.opts.join,
        own: this.opts.join?.own ?? { range: JOIN_CONTRACT_RANGE, required: JOIN_REQUIRED_FEATURES, release: RUNTIME_VERSION },
      })
      return { kind: 'joined', joined }
    } catch (error) {
      if (!(error instanceof JoinFailure)) return { kind: 'error', error: error as Error }
      switch (error.reason) {
        case 'contract': {
          const newer = error.fit?.kind === 'refuse' && error.fit.reason === 'server-newer'
          return {
            kind: 'error',
            error: contractError({
              side: newer ? 'computer' : 'server',
              ...(error.hello?.release ? { serverRelease: error.hello.release } : {}),
              localRelease: RUNTIME_VERSION,
              joined: true,
              ...(!newer && error.work ? { work: error.work, updateReady: error.update?.ready === true } : {}),
              ...(!newer && error.update?.blocked ? { updateBlocked: error.update.blocked } : {}),
            }),
          }
        }
        case 'folder-locked':
          return { kind: 'error', error: folderLockedError(shell.label) }
        case 'serving-off':
          return { kind: 'error', error: servingOffError(shell.label) }
        case 'folder':
        case 'malformed':
          return { kind: 'error', error: refusedError(shell.label, error.reason) }
        case 'unavailable':
          return { kind: 'error', error: joinFailedError(shell.label) }
        case 'different-server':
          return { kind: 'error', error: differentServerError(shell.label) }
        case 'no-hello':
        case 'closed': {
          // joinOverChannel has killed the channel; read how the bridge ended.
          const exit = await Promise.race([ended, sleep(5_000).then(() => ({ code: null, stderr: '' }))])
          const outcome = bridgeOutcome(exit)
          if (outcome === 'not-running') return { kind: 'not-running' }
          if (outcome === 'ssh') return { kind: 'error', error: shell.failure(exit.stderr) }
          return { kind: 'error', error: joinFailedError(shell.label) }
        }
      }
    }
  }

  async dispose(): Promise<void> {
    await this.opts.shell.dispose()
  }
}
