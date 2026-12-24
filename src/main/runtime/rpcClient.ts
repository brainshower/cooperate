// =============================================================================
// RuntimeRpcClient — the main-process half. Writes `req` frames, correlates
// `res` frames by id, dispatches `evt` frames to per-streamId listeners, and
// resolves a `ready` promise on the daemon's `hello`. Transport-agnostic: it is
// handed a `write` function and fed input chunks, so the same client sits on a
// local child process, an SSH exec channel, or wsl.exe stdio.
// =============================================================================

import { FrameDecoder, serializeFrame } from '../../runtime/jsonl'
import type { HelloFrame } from '../../runtime/protocol'
import { MessageError } from '../../shared/i18n/messageError'
import { fromWireError } from './runtimeErrors'
import { missingFeature, serverNeedsUpdate, OPTIONAL_METHOD_FEATURES } from './runtimeContract'

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000
// A cold runtime may start under architecture emulation (for example an x64
// development Node on Apple Silicon). A healthy first launch was measured at
// 25 seconds there, so the former 10-second deadline reported it unreachable.
const DEFAULT_HELLO_TIMEOUT_MS = 30_000

interface Pending {
  method: string
  resolve: (value: unknown) => void
  reject: (err: Error) => void
  timer: ReturnType<typeof setTimeout> | null
  answered: (bytes: number) => void
}

export interface RuntimeRpcClientOptions {
  requestTimeoutMs?: number
  /** Timeout for the initial handshake. */
  helloTimeoutMs?: number
  /** Told of each answer: how long it took and how large it was. */
  onAnswer?: (method: string, params: unknown[], ms: number, bytes: number) => void
  /** Told of each request that failed with an error answer or timed out (not of the
   *  rejections a closed connection causes, which the connection's own close reports). */
  onFailure?: (method: string, error: Error) => void
  /** Methods that need a listed feature (method → feature). Tests pass their
   *  own; production uses OPTIONAL_METHOD_FEATURES. */
  optionalMethods?: Readonly<Record<string, string>>
}

/** The default reason a client is disposed: its transport went away. */
export function connectionClosed(): Error {
  return new MessageError({ key: 'workspace:runtime.errors.connectionClosed' }, 'runtime-connection-closed')
}

export class RuntimeRpcClient {
  private readonly decoder: FrameDecoder
  private readonly pending = new Map<number, Pending>()
  private readonly streams = new Map<string, (payload: unknown) => void>()
  /** Per stream: told once, with the reason, if the connection closes while
   *  the stream is still registered (INV-09). */
  private readonly streamEnds = new Map<string, (reason: Error) => void>()
  private nextId = 1
  private disposed = false

  private helloFrame: HelloFrame | null = null
  readonly ready: Promise<HelloFrame>
  private resolveReady!: (h: HelloFrame) => void
  private rejectReady!: (err: Error) => void
  private helloTimer: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly write: (line: string) => void,
    private readonly opts: RuntimeRpcClientOptions = {},
  ) {
    this.ready = new Promise<HelloFrame>((resolve, reject) => {
      this.resolveReady = resolve
      this.rejectReady = reject
    })
    // Swallow unhandled rejection if nobody awaits `ready` before a failure.
    this.ready.catch(() => { /* surfaced to callers that await it */ })
    const helloTimeout = opts.helloTimeoutMs ?? DEFAULT_HELLO_TIMEOUT_MS
    this.helloTimer = setTimeout(() => {
      this.rejectReady(new MessageError({ key: 'workspace:runtime.errors.handshakeTimedOut' }, 'runtime-handshake-timeout'))
    }, helloTimeout)

    this.decoder = new FrameDecoder((frame, bytes) => {
      if (frame.t === 'hello') {
        this.helloFrame = frame
        if (this.helloTimer) { clearTimeout(this.helloTimer); this.helloTimer = null }
        this.resolveReady(frame)
      } else if (frame.t === 'res') {
        const p = this.pending.get(frame.id)
        if (!p) return
        this.pending.delete(frame.id)
        if (p.timer) clearTimeout(p.timer)
        p.answered(bytes)
        if (frame.ok) p.resolve(frame.data)
        else {
          const error = fromWireError(frame.error)
          const diagnostic = this.helloFrame?.features?.includes('error.record') ? frame.diagnostic : undefined
          if (diagnostic && typeof diagnostic.reference === 'string' && /^[A-Za-z0-9_-]{4,64}$/.test(diagnostic.reference)) {
            Object.defineProperty(error, 'runtimeDiagnostic', { value: {
              reference: diagnostic.reference,
              stack: typeof diagnostic.stack === 'string' ? diagnostic.stack.slice(0, 16_384) : undefined
            } })
          }
          this.failed(p.method, error)
          p.reject(error)
        }
      } else if (frame.t === 'evt') {
        this.streams.get(frame.streamId)?.(frame.payload)
      } else if (frame.t === 'bin') {
        // A stream event with bytes (a browser picture): the bytes as `bin`.
        const payload = frame.payload && typeof frame.payload === 'object' ? frame.payload : {}
        this.streams.get(frame.streamId)?.({ ...payload, bin: frame.data ?? Buffer.alloc(0) })
      }
    })
  }

  private failed(method: string, error: Error): void {
    try { this.opts.onFailure?.(method, error) } catch { /* reporting never changes the caller's rejection */ }
  }

  get hello(): HelloFrame | null {
    return this.helloFrame
  }

  /** Feed raw bytes from the transport. */
  handleChunk(chunk: string | Buffer): void {
    this.decoder.push(chunk)
  }

  /**
   * Issue a request and await its response. `opts.timeoutMs` overrides the
   * default deadline for this call; pass `0` to disable it entirely (long ops
   * like tarball install, network git, full-tree search, or a byte upload, which
   * legitimately outrun a fixed timeout on a real remote host). Liveness for
   * untimed calls comes from the transport closing, which rejects all pending.
   */
  call(method: string, params: unknown[] = [], opts: { timeoutMs?: number } = {}): Promise<unknown> {
    if (this.disposed) return Promise.reject(new MessageError({ key: 'workspace:runtime.errors.connectionIsClosed' }, 'runtime-connection-closed'))
    // Never call a method the server program didn't list (REQ-020 AC4): the
    // feature says the server needs updating; every other call goes on working.
    const lacking = missingFeature(method, this.helloFrame, this.opts.optionalMethods ?? OPTIONAL_METHOD_FEATURES)
    if (lacking) return Promise.reject(serverNeedsUpdate(lacking))
    const id = this.nextId++
    return new Promise<unknown>((resolve, reject) => {
      const timeoutMs = opts.timeoutMs ?? this.opts.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              this.pending.delete(id)
              const timedOut = new MessageError({ key: 'workspace:runtime.errors.requestTimedOut', params: { method } }, 'runtime-request-timeout')
              this.failed(method, timedOut)
              reject(timedOut)
            }, timeoutMs)
          : null
      const started = performance.now()
      this.pending.set(id, { method, resolve, reject, timer, answered: bytes => this.opts.onAnswer?.(method, params, performance.now() - started, bytes) })
      try {
        this.write(serializeFrame({ t: 'req', id, method, params }))
      } catch (err) {
        this.pending.delete(id)
        if (timer) clearTimeout(timer)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  /** `onEnd` is called once if the connection closes while the stream is still
   *  registered, so no stream is dropped silently (INV-09). */
  registerStream(streamId: string, onPayload: (payload: unknown) => void, onEnd?: (reason: Error) => void): void {
    this.streams.set(streamId, onPayload)
    if (onEnd) this.streamEnds.set(streamId, onEnd)
    else this.streamEnds.delete(streamId)
  }

  unregisterStream(streamId: string): void {
    this.streams.delete(streamId)
    this.streamEnds.delete(streamId)
  }

  /** Reject every in-flight request and stop accepting new ones. `reason`
   *  builds the error each of them is rejected with. */
  dispose(reason: () => Error = connectionClosed): void {
    if (this.disposed) return
    this.disposed = true
    if (this.helloTimer) { clearTimeout(this.helloTimer); this.helloTimer = null }
    this.rejectReady(reason())
    for (const [, p] of this.pending) {
      if (p.timer) clearTimeout(p.timer)
      p.reject(reason())
    }
    this.pending.clear()
    // Every stream still open gets its end before the records go (INV-09).
    const ends = [...this.streamEnds.values()]
    this.streams.clear()
    this.streamEnds.clear()
    for (const end of ends) {
      try { end(reason()) } catch { /* one listener's failure doesn't stop the rest */ }
    }
  }
}
