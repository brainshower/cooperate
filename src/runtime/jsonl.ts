// =============================================================================
// LF-delimited JSON framing. One JSON object per line; '\n' terminates a frame.
// A trailing '\r' is tolerated (WSL / Windows pipes), so the decoder is safe
// over wsl.exe stdio. Mirrors the pi RpcClient framing; copied here so the
// runtime bundle has no dependency on pi.
// =============================================================================

import type { AnyFrame, BinFrame } from './protocol'

const NEWLINE = 0x0a

/** Serialize one frame to a single newline-terminated line. */
export function serializeFrame(frame: AnyFrame): string {
  // JSON.stringify never emits a raw newline, so one frame == one line.
  return JSON.stringify(frame) + '\n'
}

/** The most bytes one binary frame may carry (a picture is far smaller). */
export const BIN_FRAME_MAX = 64 * 1024 * 1024

/** The header line of a binary frame (`BinFrame`), then its bytes. */
export function serializeBinFrame(streamId: string, payload: unknown, data: Buffer): Buffer {
  const header = JSON.stringify({ t: 'bin', streamId, n: data.length, payload }) + '\n'
  return Buffer.concat([Buffer.from(header, 'utf-8'), data])
}

/** True when `line` (one JSON line, newline excluded) is a binary frame's
 *  header; then the number of bytes that follow it. Read cheaply: every
 *  header starts with the same bytes. */
const BIN_HEADER_START = Buffer.from('{"t":"bin"', 'utf-8')
export function binBodyLength(line: Buffer): number | null {
  if (line.length < BIN_HEADER_START.length || !line.subarray(0, BIN_HEADER_START.length).equals(BIN_HEADER_START)) return null
  try {
    const n = (JSON.parse(line.toString('utf-8')) as { n?: unknown }).n
    return typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= BIN_FRAME_MAX ? n : null
  } catch { return null }
}

/**
 * Splits a byte stream into lines, and passes a binary frame's bytes whole:
 * after a `bin` header line, the next `n` bytes are its body, whatever they
 * hold (a JPEG has newlines in it). Every reader of the join channel uses
 * this one splitter, so a body is never cut on a newline (Always-On Server
 * REQ-024).
 */
export class LineSplitter {
  private parts: Buffer[] = []
  /** Bytes still to come of the current binary body, or 0 when reading lines. */
  private body = 0
  private bodyParts: Buffer[] = []

  constructor(
    private readonly onLine: (line: Buffer) => void,
    private readonly onBody: (body: Buffer) => void,
  ) {}

  push(chunk: string | Buffer): void {
    let rest = typeof chunk === 'string' ? Buffer.from(chunk, 'utf-8') : chunk
    while (rest.length > 0) {
      if (this.body > 0) {
        const take = rest.subarray(0, this.body)
        this.bodyParts.push(take)
        this.body -= take.length
        rest = rest.subarray(take.length)
        if (this.body === 0) {
          const whole = this.bodyParts.length === 1 ? this.bodyParts[0] : Buffer.concat(this.bodyParts)
          this.bodyParts = []
          this.onBody(whole)
        }
        continue
      }
      const nl = rest.indexOf(NEWLINE)
      if (nl === -1) { this.parts.push(rest); return }
      this.parts.push(rest.subarray(0, nl))
      rest = rest.subarray(nl + 1)
      const line = this.parts.length === 1 ? this.parts[0] : Buffer.concat(this.parts)
      this.parts = []
      const n = binBodyLength(line)
      this.onLine(line)
      if (n !== null) {
        if (n === 0) this.onBody(Buffer.alloc(0))
        else this.body = n
      }
    }
  }

  /** Bytes buffered but not yet complete. */
  get pending(): number {
    return this.parts.reduce((sum, part) => sum + part.length, 0) + this.bodyParts.reduce((sum, part) => sum + part.length, 0)
  }
}

/**
 * Incremental line decoder. Feed it arbitrary chunks (string or Buffer); it
 * invokes `onFrame` once per complete line, ignoring blank lines and reporting
 * malformed JSON via `onError` instead of throwing (a single bad line must not
 * tear down the whole connection). A binary frame (`t: 'bin'`) is reported
 * once its bytes have arrived, with them as `data`.
 */
export class FrameDecoder {
  private readonly splitter: LineSplitter
  private waitingBin: { frame: BinFrame; bytes: number } | null = null

  constructor(
    private readonly onFrame: (frame: AnyFrame, bytes: number) => void,
    private readonly onError?: (line: string, err: unknown) => void,
  ) {
    this.splitter = new LineSplitter(line => this.decode(line), body => {
      const waiting = this.waitingBin
      this.waitingBin = null
      if (waiting) this.onFrame({ ...waiting.frame, data: body }, waiting.bytes + body.length)
    })
  }

  push(chunk: string | Buffer): void {
    this.splitter.push(chunk)
  }

  private decode(bytes: Buffer): void {
    let line = bytes.toString('utf-8')
    if (line.endsWith('\r')) line = line.slice(0, -1)
    if (line.length === 0) return
    let frame: AnyFrame
    try {
      frame = JSON.parse(line) as AnyFrame
    } catch (err) {
      this.onError?.(line, err)
      return
    }
    if (frame.t === 'bin' && binBodyLength(bytes) !== null) {
      this.waitingBin = { frame, bytes: bytes.length }
      return
    }
    try {
      this.onFrame(frame, bytes.length)
    } catch (err) {
      this.onError?.(line, err)
    }
  }

  /** Bytes buffered but not yet terminated by a newline (for diagnostics). */
  get pending(): number {
    return this.splitter.pending
  }
}
