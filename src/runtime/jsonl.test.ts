import { describe, expect, vi, it } from 'vitest'
import { FrameDecoder, LineSplitter, serializeBinFrame, serializeFrame } from './jsonl'
import type { AnyFrame } from './protocol'

describe('jsonl framing', () => {
  it('serializeFrame emits exactly one newline-terminated line', () => {
    const line = serializeFrame({ t: 'req', id: 1, method: 'ping', params: [] })
    expect(line.endsWith('\n')).toBe(true)
    expect(line.slice(0, -1)).not.toContain('\n')
    expect(JSON.parse(line)).toStrictEqual({ t: 'req', id: 1, method: 'ping', params: [] })
  })

  it('decodes frames split across arbitrary chunk boundaries', () => {
    const frames: AnyFrame[] = []
    const dec = new FrameDecoder((f) => frames.push(f))
    const whole = serializeFrame({ t: 'res', id: 7, ok: true, data: { a: 1 } })
    // Feed it one byte at a time.
    for (const ch of whole) dec.push(ch)
    expect(frames).toStrictEqual([{ t: 'res', id: 7, ok: true, data: { a: 1 } }])
    expect(dec.pending).toBe(0)
  })

  it('decodes multiple frames delivered in a single chunk', () => {
    const frames: AnyFrame[] = []
    const dec = new FrameDecoder((f) => frames.push(f))
    dec.push(
      serializeFrame({ t: 'req', id: 1, method: 'a', params: [] }) +
        serializeFrame({ t: 'req', id: 2, method: 'b', params: [] }),
    )
    expect(frames.map((f) => (f as { id: number }).id)).toStrictEqual([1, 2])
  })

  it('tolerates a trailing carriage return (WSL/Windows pipes)', () => {
    const frames: AnyFrame[] = []
    const dec = new FrameDecoder((f) => frames.push(f))
    dec.push(JSON.stringify({ t: 'req', id: 3, method: 'a', params: [] }) + '\r\n')
    expect((frames[0] as { id: number }).id).toBe(3)
  })

  it('skips blank lines and reports malformed JSON without throwing', () => {
    const frames: AnyFrame[] = []
    const onError = vi.fn()
    const dec = new FrameDecoder((f) => frames.push(f), onError)
    dec.push('\n')
    dec.push('not json\n')
    dec.push(serializeFrame({ t: 'req', id: 9, method: 'ok', params: [] }))
    expect(onError).toHaveBeenCalledTimes(1)
    expect((frames[0] as { id: number }).id).toBe(9)
  })

  it('keeps a character whose bytes arrive in different chunks', () => {
    const frames: AnyFrame[] = []
    const dec = new FrameDecoder((f) => frames.push(f))
    const sent: AnyFrame = { t: 'res', id: 1, ok: true, data: 'naïve – 日本 😀' }
    for (const byte of Buffer.from(serializeFrame(sent))) dec.push(Buffer.of(byte))
    expect(frames).toStrictEqual([sent])
  })

  it('keeps frames whole when chunks end just before, on and just after a newline', () => {
    const one = serializeFrame({ t: 'req', id: 1, method: 'é', params: [] })
    const two = serializeFrame({ t: 'req', id: 2, method: 'b', params: [] })
    const bytes = Buffer.from(one + two)
    const end = Buffer.byteLength(one)
    for (const cut of [end - 1, end, end + 1]) {
      const ids: number[] = []
      const dec = new FrameDecoder((f) => ids.push((f as { id: number }).id))
      dec.push(bytes.subarray(0, cut)); dec.push(bytes.subarray(cut))
      expect(ids).toStrictEqual([1, 2])
      expect(dec.pending).toBe(0)
    }
  })

  // What each chunk costs must not grow with what came before it: a chat of 60 MB once held the
  // app's main process for many seconds. Counted in bytes looked at, not in time.
  it('looks at each byte of a long frame a fixed number of times', () => {
    const frames: AnyFrame[] = []
    const dec = new FrameDecoder((f) => frames.push(f))
    const bytes = Buffer.from(serializeFrame({ t: 'res', id: 1, ok: true, data: 'x'.repeat(2_000_000) }))
    let searched = 0
    const search = vi.spyOn(Buffer.prototype, 'indexOf')
    try {
      for (let i = 0; i < bytes.length; i += 8192) dec.push(bytes.subarray(i, i + 8192))
      searched = search.mock.contexts.reduce((sum: number, buffer) => sum + (buffer as Buffer).length, 0)
    } finally { search.mockRestore() }
    expect(frames).toHaveLength(1)
    expect(searched).toBeGreaterThan(0)
    expect(searched).toBeLessThan(bytes.length * 2)
  })
})

// Always-On Server T-U-23.2.23 (binary frames, the trial's adjust item 2):
// a browser picture travels as raw bytes after a header line, never base64.
describe('binary frames', () => {
  const picture = Buffer.from([0xff, 0xd8, 0x0a, 0x0a, 0x7b, 0x0d, 0x0a, 0x00, 0xff, 0xd9])

  it('a binary frame whose bytes hold newlines is decoded whole, between JSON lines', () => {
    const frames: AnyFrame[] = []
    const dec = new FrameDecoder((f) => frames.push(f))
    const wire = Buffer.concat([
      Buffer.from(serializeFrame({ t: 'evt', streamId: 's', payload: { a: 1 } })),
      serializeBinFrame('s', { channel: 'serve:browser', args: [{ seq: 1 }] }, picture),
      Buffer.from(serializeFrame({ t: 'res', id: 3, ok: true, data: null })),
    ])
    dec.push(wire)
    expect(frames.map(f => f.t)).toStrictEqual(['evt', 'bin', 'res'])
    const bin = frames[1] as { data?: Buffer; payload: unknown; n: number }
    expect(bin.n).toBe(picture.length)
    expect(bin.data?.equals(picture)).toBe(true)
    expect(bin.payload).toStrictEqual({ channel: 'serve:browser', args: [{ seq: 1 }] })
    expect(dec.pending).toBe(0)
  })

  it('a header and its bytes split across chunks, one byte at a time', () => {
    const frames: AnyFrame[] = []
    const dec = new FrameDecoder((f) => frames.push(f))
    const wire = Buffer.concat([serializeBinFrame('s', {}, picture), Buffer.from(serializeFrame({ t: 'res', id: 1, ok: true, data: 2 }))])
    for (let i = 0; i < wire.length; i++) dec.push(wire.subarray(i, i + 1))
    expect(frames.map(f => f.t)).toStrictEqual(['bin', 'res'])
    expect((frames[0] as { data?: Buffer }).data?.equals(picture)).toBe(true)
  })

  it('the bytes are raw on the wire: no base64, one header line', () => {
    const wire = serializeBinFrame('s', { channel: 'c', args: [] }, picture)
    const header = wire.subarray(0, wire.indexOf(0x0a) + 1)
    expect(wire).toHaveLength(header.length + picture.length)
    expect(wire).not.toContain(Buffer.from(picture.toString('base64')))
  })

  it('the line splitter passes a body whole and keeps lines apart', () => {
    const lines: string[] = []
    const bodies: Buffer[] = []
    const split = new LineSplitter(l => lines.push(l.toString()), b => bodies.push(b))
    const wire = Buffer.concat([Buffer.from('{"t":"join-ping","n":1}\n'), serializeBinFrame('s', {}, picture), Buffer.from('{"t":"x"}\n')])
    split.push(wire.subarray(0, 30))
    split.push(wire.subarray(30))
    expect(lines).toHaveLength(3)
    expect(lines[2]).toBe('{"t":"x"}')
    expect(bodies).toHaveLength(1)
    expect(bodies[0].equals(picture)).toBe(true)
  })

  it('a line that only looks like a header (bad length) is an ordinary line, so the stream stays aligned', () => {
    const frames: AnyFrame[] = []
    const dec = new FrameDecoder((f) => frames.push(f))
    dec.push('{"t":"bin","streamId":"s","n":-4,"payload":{}}\n' + serializeFrame({ t: 'res', id: 1, ok: true, data: 1 }))
    expect(frames.map(f => f.t)).toStrictEqual(['bin', 'res'])
    expect((frames[0] as { data?: Buffer }).data).toBeUndefined()
  })
})
