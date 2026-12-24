// =============================================================================
// The joining app's end of the join channel's opening (Always-On Server
// REQ-001, REQ-005, REQ-016; Spec §7.2). Given the raw channel to the bridge
// (stdio of `ssh … <serve root>/bridge`), it reads the server's
// `join-hello`, checks the join contract, sends `join`, waits for `join-ok`,
// and hands back a channel that carries only the back end's protocol, ready for
// `RuntimeRpcClient` exactly as a per-connection back end's stdio was. On that
// channel it answers the server's pings and pings the server itself; when the
// server misses three, the channel is closed (its `onClose` fires).
//
// Lines whose `t` starts with `join-` are taken out; all others pass through
// byte for byte. Every join frame is written with `t` first (joinHello.ts,
// liveness.ts, joinServer.ts), so the check reads only the line's start.
// =============================================================================

import { LineSplitter } from '../../runtime/jsonl'
import { englishT } from '../../shared/i18n'
import type { RuntimeChannel } from '../runtime/transports/transport'
import { JOIN_CONTRACT_RANGE, joinContractFit, type JoinFit, type JoinOwnTerms, JOIN_REQUIRED_FEATURES } from './joinContract'
import type { ServerWorkItem } from '../../shared/types'
import {
  parseJoinAnswer, parseJoinEnded, parseJoinHello, parseUpdateResult, parseWork, parseWorkUpdate, type JoinUpdateState,
  type JoinFrame, type JoinHelloFrame, type JoinRefusedReason, type JoinUpdateAnswer, type ScreenKind,
} from './joinHello'
import { pongFor, startLiveness, type LivenessClock } from './liveness'

const JOIN_LINE = '{"t":"join-'

export type JoinFailureReason =
  /** No `join-hello` came, or it wasn't one. */
  | 'no-hello'
  /** The hello's contract or features don't fit (JoinFit.reason says which). */
  | 'contract'
  /** The server refused (JoinRefusedReason). */
  | JoinRefusedReason
  /** The channel closed during the opening. */
  | 'closed'
  /** The hello came from another server than the workspace's (REQ-004 AC4):
   *  no `join` was sent. */
  | 'different-server'

export class JoinFailure extends Error {
  constructor(
    readonly reason: JoinFailureReason,
    readonly fit?: JoinFit,
    readonly hello?: JoinHelloFrame,
    /** A server too old to join: what runs there now, when it could say (REQ-005 AC2). */
    readonly work?: ServerWorkItem[],
    /** With `work`: whether its update is ready, and what stopped the last one. */
    readonly update?: JoinUpdateState,
  ) {
    super(englishT('main:serve.joinFailed'))
  }
}

/** How long a server too old to join gets to list its work before the card shows without it. */
const WORK_WAIT_MS = 10_000


export interface JoinRequest {
  folder: string
  screen: { name: string; kind: ScreenKind }
  /** The id this app gives the server's back end (its `RemoteRuntime`'s id). */
  runtimeId?: string
  /** The server identity the workspace has recorded: a hello from any other
   *  server is never sent `join`, so it never opens this folder (REQ-004 AC4). */
  serverId?: string
}

export interface JoinedChannel {
  hello: JoinHelloFrame
  /** `join` or `join-with-update-note` (REQ-005 AC1). */
  fit: JoinFit
  screenId: string
  folder: string
  /** The server's computer name from `join-ok`, when it sent one. */
  serverName?: string
  /** The back end's protocol only; the server's `hello` is its first line. */
  channel: RuntimeChannel
  /** Why the server ended this join, when it said so before closing
   *  (`serving-off`: its switch was turned off, REQ-029 AC6); else null. */
  endedBy(): 'serving-off' | null
}

export interface JoinClientOptions {
  own?: JoinOwnTerms
  timeoutMs?: number
  liveness?: { intervalMs?: number; missLimit?: number; clock?: LivenessClock }
}

export function joinOverChannel(raw: RuntimeChannel, request: JoinRequest, opts: JoinClientOptions = {}): Promise<JoinedChannel> {
  const own = opts.own ?? { range: JOIN_CONTRACT_RANGE, required: JOIN_REQUIRED_FEATURES }
  const send = (frame: object) => raw.write(`${JSON.stringify(frame)}\n`)
  let downstream: ((chunk: string | Buffer) => void) | null = null
  const early: Buffer[] = []
  const closeListeners: Array<(info: { code: number | null }) => void> = []
  let closed: { code: number | null } | null = null
  let liveness: ReturnType<typeof startLiveness> | null = null
  let opening: ((frame: Record<string, unknown>) => void) | null = null
  let openingClosed: (() => void) | null = null
  let endedBy: 'serving-off' | null = null

  const control = (frame: Record<string, unknown>) => {
    const pong = pongFor(frame)
    if (pong) { send(pong); return }
    if (opening) { opening(frame); return }
    const ended = parseJoinEnded(frame)
    if (ended) endedBy = ended.reason
  }
  const line = (bytes: Buffer) => {
    if (bytes.subarray(0, JOIN_LINE.length).toString('utf8') === JOIN_LINE) {
      try { control(JSON.parse(bytes.toString('utf8')) as Record<string, unknown>) } catch { /* not a frame */ }
      return
    }
    const withNewline = Buffer.concat([bytes, Buffer.from('\n')])
    if (downstream) downstream(withNewline)
    else early.push(withNewline)
  }
  // One splitter for the channel: a binary frame's bytes (a picture, REQ-024)
  // go downstream whole after their header line, never cut on a newline.
  const splitter = new LineSplitter(whole => { if (whole.length) line(whole) }, body => {
    if (downstream) downstream(body)
    else early.push(body)
  })
  raw.onData(chunk => {
    liveness?.heard()
    splitter.push(chunk)
  })
  raw.onClose(info => {
    closed = info
    liveness?.stop()
    openingClosed?.()
    for (const listener of closeListeners) listener(info)
  })

  return new Promise<JoinedChannel>((resolve, reject) => {
    let hello: JoinHelloFrame | null = null
    let fit: JoinFit | null = null
    /** Waiting for a too-old server's work list (REQ-005 AC2). */
    let askingWork = false
    const fail = (reason: JoinFailureReason, work?: ServerWorkItem[], update?: JoinUpdateState) => {
      clearTimeout(timer)
      opening = null
      openingClosed = null
      try { raw.kill() } catch { /* already gone */ }
      reject(new JoinFailure(reason, fit ?? undefined, hello ?? undefined, work, update))
    }
    let timer = setTimeout(() => fail(hello ? 'closed' : 'no-hello'), opts.timeoutMs ?? 30_000)
    timer.unref?.()
    openingClosed = () => fail(askingWork ? 'contract' : hello ? 'closed' : 'no-hello')
    opening = frame => {
      if (askingWork) {
        // The switch there is off: that comes before the update card (REQ-029 AC4).
        const refused = parseJoinAnswer(frame)
        if (refused?.t === 'join-refused') { fail(refused.reason); return }
        const work = parseWork(frame)
        if (work) fail('contract', work, parseWorkUpdate(frame))
        return
      }
      if (!hello) {
        hello = parseJoinHello(frame)
        if (!hello) { fail('no-hello'); return }
        if (request.serverId && hello.serverId !== request.serverId) { fail('different-server'); return }
        fit = joinContractFit(hello, own)
        if (fit.kind === 'refuse') {
          // A server too old to join may still say what runs there, so the
          // card can list it before offering the update (REQ-005 AC2).
          if (fit.reason !== 'server-newer' && hello.features.includes('work-list')) {
            askingWork = true
            clearTimeout(timer)
            timer = setTimeout(() => fail('contract'), Math.min(WORK_WAIT_MS, opts.timeoutMs ?? WORK_WAIT_MS))
            timer.unref?.()
            send({ t: 'join-work' })
            return
          }
          fail('contract')
          return
        }
        const join: JoinFrame = {
          t: 'join',
          contract: own.range,
          folder: request.folder,
          screen: request.screen,
          ...(request.runtimeId ? { runtimeId: request.runtimeId } : {}),
        }
        send(join)
        return
      }
      const answer = parseJoinAnswer(frame)
      if (!answer) return
      if (answer.t === 'join-refused') { fail(answer.reason); return }
      clearTimeout(timer)
      opening = null
      openingClosed = null
      liveness = startLiveness({ sendPing: ping => send(ping), onGone: () => { try { raw.kill() } catch { /* gone */ } }, ...opts.liveness })
      const channel: RuntimeChannel = {
        write: text => raw.write(text),
        onData: cb => {
          downstream = cb
          for (const chunk of early.splice(0)) cb(chunk)
        },
        onStderr: cb => raw.onStderr?.(cb),
        onClose: cb => {
          if (closed) cb(closed)
          else closeListeners.push(cb)
        },
        kill: () => { liveness?.stop(); raw.kill() },
      }
      resolve({
        hello,
        fit: fit!,
        screenId: answer.screenId,
        folder: answer.folder,
        ...(answer.serverName ? { serverName: answer.serverName } : {}),
        channel,
        endedBy: () => endedBy,
      })
    }
  })
}

/** Read only the server's hello, then close (the Add-an-address check, REQ-004
 *  AC3, AC4): nothing is joined and no folder opened. Rejects with
 *  `JoinFailure('no-hello')` when none comes. */
export function readJoinHello(raw: RuntimeChannel, timeoutMs = 30_000): Promise<JoinHelloFrame> {
  return new Promise<JoinHelloFrame>((resolve, reject) => {
    let buffered = ''
    let done = false
    const finish = (hello: JoinHelloFrame | null) => {
      if (done) return
      done = true
      clearTimeout(timer)
      try { raw.kill() } catch { /* already gone */ }
      if (hello) resolve(hello)
      else reject(new JoinFailure('no-hello'))
    }
    const timer = setTimeout(() => finish(null), timeoutMs)
    timer.unref?.()
    raw.onData(chunk => {
      buffered += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      const nl = buffered.indexOf('\n')
      if (nl < 0) { if (buffered.length > 65_536) finish(null); return }
      let parsed: unknown = null
      try { parsed = JSON.parse(buffered.slice(0, nl)) } catch { /* not a frame */ }
      finish(parseJoinHello(parsed))
    })
    raw.onClose(() => finish(null))
  })
}

/** Ask the server app on the far end of `raw` to update itself (REQ-005 AC2,
 *  AC3), whatever its join contract: `stopWork` false updates only if nothing
 *  runs there now ("Wait until it's idle"), true stops the work ("Update now and
 *  stop this work"). Resolves with its answer; rejects with `JoinFailure` when
 *  no hello or answer comes, or the server can't be asked. */
export function askServerToUpdate(
  raw: RuntimeChannel,
  request: { stopWork: boolean; serverId?: string },
  timeoutMs = 30_000,
): Promise<JoinUpdateAnswer> {
  return new Promise<JoinUpdateAnswer>((resolve, reject) => {
    let buffered = ''
    let hello: JoinHelloFrame | null = null
    let done = false
    const finish = (answer: JoinUpdateAnswer | JoinFailureReason) => {
      if (done) return
      done = true
      clearTimeout(timer)
      try { raw.kill() } catch { /* already gone */ }
      if (answer === 'updating' || answer === 'busy' || answer === 'unavailable') resolve(answer)
      else reject(new JoinFailure(answer, undefined, hello ?? undefined))
    }
    const timer = setTimeout(() => finish(hello ? 'closed' : 'no-hello'), timeoutMs)
    timer.unref?.()
    raw.onData(chunk => {
      buffered += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      for (let nl = buffered.indexOf('\n'); nl >= 0 && !done; nl = buffered.indexOf('\n')) {
        const text = buffered.slice(0, nl)
        buffered = buffered.slice(nl + 1)
        let parsed: unknown = null
        try { parsed = JSON.parse(text) } catch { /* not a frame */ }
        if (!hello) {
          hello = parseJoinHello(parsed)
          if (!hello) { finish('no-hello'); return }
          if (request.serverId && hello.serverId !== request.serverId) { finish('different-server'); return }
          if (!hello.features.includes('update')) { finish('unavailable'); return }
          raw.write(`${JSON.stringify({ t: 'join-update', stopWork: request.stopWork })}\n`)
          continue
        }
        const answer = parseUpdateResult(parsed)
        if (answer) finish(answer)
      }
      if (buffered.length > 65_536) finish('closed')
    })
    raw.onClose(() => finish(hello ? 'closed' : 'no-hello'))
  })
}
