import { exceptionRecord, journalErrorCode } from './errorRecord'
import { Methods, type HelloFrame } from '../../runtime/protocol'
import type { JournalInput } from './envelope'

interface RuntimeClockClient {
  call(method: string, params: unknown[], opts: { timeoutMs: number }): Promise<unknown>
}

export async function runtimeClockOffset(
  client: RuntimeClockClient, features: readonly string[] | undefined,
  wall = Date.now, mono = () => performance.now(),
): Promise<number | null> {
  if (!features?.includes('clock')) return null
  const sent = wall()
  const started = mono()
  const remote = await client.call(Methods.clock, [], { timeoutMs: 1_500 }).catch(() => null)
  if (typeof remote !== 'number' || !Number.isFinite(remote)) return null
  return remote - (sent + (mono() - started) / 2)
}

export function runtimeConnectEvent(
  ws: string, host: string, remote: 'ssh' | 'wsl', hello: HelloFrame, clockOffset: number | null
): JournalInput {
  return {
    kind: 'ws.runtime.connect', ws, runtime: hello.runtimeVersion,
    data: { host, remote, runtimeVersion: hello.runtimeVersion, clockOffset, cliMarked: hello.features?.includes('cli.marker') === true }
  }
}

/** A request to the runtime daemon that failed (REQ-053 AC7, REQ-055 AC2): the daemon's stack and
 *  reference when it sent them, and which side stalled on a timeout. `runtime` is the daemon's
 *  version (REQ-005), when it said hello. */
export function runtimeFailureEvent(ws: string | undefined, method: string, thrown: unknown, runtimeVersion?: string): JournalInput {
  const { code, ...error } = runtimeErrorRecord(thrown)
  return { kind: 'ws.runtime.fail', ws, ...(runtimeVersion && { runtime: runtimeVersion }), data: { code, message: error.exception.message, error: {
    code, layer: error.layer, reference: error.reference, request: { action: method }, exception: error.exception, timing: error.timing,
  } } }
}

type RuntimeDiagnostic = { reference: string; stack?: string }
const runtimeDiagnosticOf = (thrown: unknown): RuntimeDiagnostic | undefined =>
  (thrown as { runtimeDiagnostic?: RuntimeDiagnostic } | null | undefined)?.runtimeDiagnostic

/** The `runtime-rpc` record of a failed daemon request: its code, the daemon's reference and
 *  stack when the runtime offers them (the `error.record` feature), and the stalled side. */
export function runtimeErrorRecord(thrown: unknown) {
  const exception = exceptionRecord(thrown)
  const remote = runtimeDiagnosticOf(thrown)
  const code = journalErrorCode((thrown as { code?: unknown } | undefined)?.code, 'runtime-rpc-failed')
  return {
    code, layer: 'runtime-rpc' as const, reference: remote?.reference,
    exception: { ...exception, stack: remote?.stack },
    timing: { phase: 'rpc' as const, ...(code === 'runtime-request-timeout' && { timedOutSide: 'runtime' as const }) },
  }
}

/** The daemon failure inside an error a caller rethrew: the error itself or one of its causes
 *  that came back from the daemon (it carries the daemon's reference) or that timed out waiting
 *  for it. An error with neither is not known to be the runtime's. */
function runtimeFailureIn(thrown: unknown): unknown {
  const seen = new Set<unknown>()
  for (let error = thrown; error && typeof error === 'object' && !seen.has(error) && seen.size < 6; error = (error as { cause?: unknown }).cause) {
    seen.add(error)
    if (runtimeDiagnosticOf(error) || (error as { code?: unknown }).code === 'runtime-request-timeout') return error
  }
  return undefined
}

// REQ-053 AC7: an agent tool that failed because a daemon request failed carries the daemon's
// record. The reverse endpoint answers the tool `{ error: 'internal', reference }`; its failure
// is kept here by that reference until the tool's error is written, which takes it. A tool
// fails within moments of the reply, so a record not taken within a minute is dropped.
const REVERSE_RUNTIME_FAILURES_KEPT = 256
const REVERSE_RUNTIME_FAILURE_MS = 60_000
const reverseRuntimeFailures = new Map<string, { at: number; record: ReturnType<typeof runtimeErrorRecord> }>()

export function rememberReverseRuntimeFailure(reference: string, thrown: unknown, now = Date.now()): void {
  const failure = runtimeFailureIn(thrown)
  if (!failure) return
  if (reverseRuntimeFailures.size >= REVERSE_RUNTIME_FAILURES_KEPT) reverseRuntimeFailures.delete(reverseRuntimeFailures.keys().next().value!)
  reverseRuntimeFailures.set(reference, { at: now, record: runtimeErrorRecord(failure) })
}

/** The daemon record behind a tool's failure, found by the reply's own `reference`: the
 *  result's `details.reference`, or the `"reference"` field of the reply's JSON in its text.
 *  Taken, so it joins one tool error only. */
export function takeReverseRuntimeFailure(detailsReference: string | undefined, text: string | undefined, now = Date.now()): ReturnType<typeof runtimeErrorRecord> | undefined {
  if (!reverseRuntimeFailures.size) return undefined
  const reference = detailsReference ?? text?.match(/"reference"\s*:\s*"([A-Za-z0-9_-]{4,64})"/)?.[1]
  const kept = reference ? reverseRuntimeFailures.get(reference) : undefined
  if (!kept) return undefined
  reverseRuntimeFailures.delete(reference!)
  return now - kept.at <= REVERSE_RUNTIME_FAILURE_MS ? kept.record : undefined
}

/** Which failed daemon requests are runtime failures: a timeout, or an exception the daemon
 *  didn't turn into a coded answer. A coded answer (`ENOENT` for a missing file, a refusal with
 *  its message) is the request's ordinary outcome for its caller, not a daemon failure. */
export function isRuntimeDaemonFailure(thrown: unknown): boolean {
  const error = thrown as { code?: unknown; ref?: unknown } | null | undefined
  if (error?.code === 'runtime-request-timeout') return true
  return !!error && typeof error === 'object' && error.code === undefined && error.ref === undefined
}

const NETWORK_CODES = /^(ECONNREFUSED|ECONNRESET|ETIMEDOUT|EPIPE|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|EHOSTDOWN|ENOTFOUND)$/

/** A runtime that couldn't be reached or started (REQ-030 AC1). The layer is `connection` only
 *  when a network code says so; otherwise it is left out rather than guessed (REQ-052 AC3). */
export function runtimeConnectFailureEvent(ws: string | undefined, thrown: unknown): JournalInput {
  const exception = exceptionRecord(thrown)
  const code = journalErrorCode((thrown as { code?: unknown } | undefined)?.code, 'runtime-connect-failed')
  const networkCode = [exception, ...(exception.causes ?? [])].map(entry => entry.code).find(value => value && NETWORK_CODES.test(value))
  const timedOut = code === 'runtime-handshake-timeout'
  return { kind: 'ws.runtime.fail', ws, data: { code, message: exception.message, error: {
    code, ...(networkCode && { layer: 'connection', connection: { networkCode } }),
    ...(timedOut && { layer: 'runtime-rpc' }),
    exception, timing: { phase: 'connect', ...(timedOut && { timedOutSide: 'runtime' }) }
  } } }
}

/** A live runtime connection that dropped (REQ-030 AC1): the transport closed under it. */
export function runtimeDropEvent(ws: string | undefined, message: string, exitCode: number | null, runtimeVersion?: string): JournalInput {
  return { kind: 'ws.runtime.fail', ws, ...(runtimeVersion && { runtime: runtimeVersion }), data: {
    code: 'connection-closed', message,
    error: { code: 'connection-closed', layer: 'connection', process: { exitCode } }
  } }
}

export function journalMachineRole(windowless: boolean, setUp: boolean, serverId: () => string) {
  return windowless || setUp ? { role: 'server' as const, serverId: serverId() } : { role: 'computer' as const }
}

type WorkspacePlace =
  | { kind: 'local' | 'ssh' | 'wsl' }
  | { kind: 'joined'; server: string; clockOffset: number | null }

export function workspaceOpenEvent(ws: string, name: string, place: WorkspacePlace): JournalInput {
  return {
    kind: 'ws.open', ws, data: {
      name, remote: place.kind,
      ...(place.kind === 'joined' && { server: place.server, clockOffset: place.clockOffset })
    }
  }
}

export function workspaceWatchFailure(ws: string | undefined, thrown: unknown): JournalInput {
  const error = exceptionRecord(thrown)
  const code = journalErrorCode((thrown as { code?: unknown } | undefined)?.code, 'watch-failed')
  return { kind: 'ws.watch.fail', ws, data: { code, error: error.message } }
}

export function workspaceCloseEvent(ws: string): JournalInput {
  return { kind: 'ws.close', ws }
}
