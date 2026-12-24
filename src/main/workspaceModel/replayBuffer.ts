// =============================================================================
// A terminal's recent output, kept in the server app's main (Always-On Server
// REQ-008 AC2, Spec §7.3): the last lines a terminal printed, so any screen that
// shows it later (a window opened again, a screen joining or rejoining) starts
// with what it missed, then carries on live.
//
// `ReplayBuffer` keeps at most `maxLines` line breaks and `maxBytes` UTF-8
// bytes, dropping the oldest output first, at a line start where it can (so a
// colour or cursor sequence in a kept line is never cut in half).
//
// `TerminalOutput` is one terminal's output: the buffer and the screens that
// follow it. `attach` takes what is kept and starts following in one
// synchronous step, so nothing printed in between is lost or sent twice.
// =============================================================================

/** As many lines as the terminal's own scrollback setting allows (10 000 at most). */
export const REPLAY_MAX_LINES = 10_000
export const REPLAY_MAX_BYTES = 4 * 1024 * 1024

export interface ReplayLimits {
  maxLines: number
  maxBytes: number
}

interface Chunk {
  text: string
  bytes: number
  lines: number
}

function countLines(text: string): number {
  let lines = 0
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) lines++
  return lines
}

function chunkOf(text: string): Chunk {
  return { text, bytes: Buffer.byteLength(text, 'utf8'), lines: countLines(text) }
}

export class ReplayBuffer {
  private chunks: Chunk[] = []
  private bytes = 0
  private lines = 0
  private readonly limits: ReplayLimits

  constructor(limits: Partial<ReplayLimits> = {}) {
    // At least one line and one byte, whatever is asked.
    this.limits = {
      maxLines: Math.max(1, Math.floor(limits.maxLines ?? REPLAY_MAX_LINES) || 1),
      maxBytes: Math.max(1, Math.floor(limits.maxBytes ?? REPLAY_MAX_BYTES) || 1),
    }
  }

  append(data: string): void {
    if (!data) return
    const chunk = chunkOf(data)
    this.chunks.push(chunk)
    this.bytes += chunk.bytes
    this.lines += chunk.lines
    this.trim()
  }

  /** What is kept, oldest first. */
  text(): string {
    if (this.chunks.length > 1) {
      // Join once and keep the joined form: later reads are cheap.
      const joined = chunkOf(this.chunks.map(chunk => chunk.text).join(''))
      this.chunks = [joined]
    }
    return this.chunks[0]?.text ?? ''
  }

  get byteLength(): number { return this.bytes }
  get lineCount(): number { return this.lines }

  clear(): void {
    this.chunks = []
    this.bytes = 0
    this.lines = 0
  }

  private over(): boolean {
    return this.lines > this.limits.maxLines || this.bytes > this.limits.maxBytes
  }

  private dropFirst(): void {
    const first = this.chunks.shift()!
    this.bytes -= first.bytes
    this.lines -= first.lines
  }

  private trim(): void {
    while (this.over() && this.chunks.length > 1) {
      const first = this.chunks[0]
      // Whole chunks go while what follows still fits on its own.
      if (this.lines - first.lines >= this.limits.maxLines || this.bytes - first.bytes >= this.limits.maxBytes) {
        this.dropFirst()
        continue
      }
      break
    }
    if (!this.over()) return
    // Cut inside the oldest chunk (or the joined text): first by lines, then by bytes.
    const text = this.text()
    let start = 0
    const extraLines = this.lines - this.limits.maxLines
    if (extraLines > 0) {
      let seen = 0
      for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) {
        if (++seen === extraLines) { start = i + 1; break }
      }
    }
    let kept = text.slice(start)
    if (Buffer.byteLength(kept, 'utf8') > this.limits.maxBytes) {
      // Keep the last maxBytes, moved on to the next line start when there is one.
      const encoded = Buffer.from(kept, 'utf8')
      let cut = encoded.length - this.limits.maxBytes
      // Not inside a multi-byte character.
      while (cut < encoded.length && (encoded[cut] & 0xc0) === 0x80) cut++
      const tail = encoded.subarray(cut).toString('utf8')
      const newline = tail.indexOf('\n')
      kept = newline !== -1 && newline + 1 < tail.length ? tail.slice(newline + 1) : tail
    }
    const chunk = chunkOf(kept)
    this.chunks = kept ? [chunk] : []
    this.bytes = kept ? chunk.bytes : 0
    this.lines = kept ? chunk.lines : 0
  }
}

/** Why a terminal ended when not on its own: the connection to the back end
 *  that ran it closed (the server app quitting). */
export type OutputEndReason = 'connectionClosed'

/** Where a screen following a terminal gets its output. */
export interface OutputSink {
  data(data: string): void
  exit(exitCode: number, reason?: OutputEndReason): void
}

export interface Attached {
  /** What the terminal printed before, as kept. */
  replay: string
  /** Stop following; never stops the terminal. */
  detach(): void
}

/** One terminal's output: what is kept, and who follows it. */
export class TerminalOutput {
  readonly buffer: ReplayBuffer
  private readonly sinks = new Set<OutputSink>()
  private exitCode: number | null = null

  constructor(limits: Partial<ReplayLimits> = {}) {
    this.buffer = new ReplayBuffer(limits)
  }

  get exited(): boolean { return this.exitCode !== null }
  get followers(): number { return this.sinks.size }

  write(data: string): void {
    if (this.exited) return
    this.buffer.append(data)
    for (const sink of [...this.sinks]) {
      try { sink.data(data) } catch { /* one screen's failure is its own */ }
    }
  }

  end(exitCode: number, reason?: OutputEndReason): void {
    if (this.exited) return
    this.exitCode = exitCode
    for (const sink of [...this.sinks]) {
      try { sink.exit(exitCode, reason) } catch { /* as above */ }
    }
    this.sinks.clear()
  }

  /** Take what is kept and follow from here on: one synchronous step, so no
   *  output falls between the replay and the first live chunk, or lands in both. */
  attach(sink: OutputSink): Attached {
    const replay = this.buffer.text()
    if (!this.exited) this.sinks.add(sink)
    return { replay, detach: () => { this.sinks.delete(sink) } }
  }
}
