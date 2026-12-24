// Phase 23 sub-phase 2 (Always-On Server), REQ-008 AC2: a terminal's recent output,
// kept in the server app's main, and a screen following it from a replay into live
// output. T-U-23.2.10.
// Test Plan: always-on-server §4.2.3
import { describe, expect, it } from 'vitest'
import { ReplayBuffer, REPLAY_MAX_LINES, TerminalOutput, type OutputSink } from './replayBuffer'

const lines = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `line ${from + i}\r\n`).join('')

function collector(): OutputSink & { got: string; exits: number[] } {
  const sink = { got: '', exits: [] as number[], data(d: string) { sink.got += d }, exit(code: number) { sink.exits.push(code) } }
  return sink
}

describe('T-U-23.2.10 replay buffer: the last lines, bytes-bounded', () => {
  it('keeps everything while under both limits, in order, across chunks', () => {
    const buffer = new ReplayBuffer({ maxLines: 100, maxBytes: 10_000 })
    buffer.append('$ echo hi\r\n')
    buffer.append('hi\r')
    buffer.append('\n$ ')
    expect(buffer.text()).toBe('$ echo hi\r\nhi\r\n$ ')
    expect(buffer.lineCount).toBe(2)
  })

  it('keeps the last N lines: the oldest go first, whole', () => {
    const buffer = new ReplayBuffer({ maxLines: 3, maxBytes: 10_000 })
    for (let i = 1; i <= 10; i++) buffer.append(`line ${i}\n`)
    expect(buffer.text()).toBe('line 8\nline 9\nline 10\n')
    // The line being typed counts beside the last three breaks.
    buffer.append('$ ')
    expect(buffer.text()).toBe('line 8\nline 9\nline 10\n$ ')
  })

  it('cuts inside one big chunk at a line start', () => {
    const buffer = new ReplayBuffer({ maxLines: 2, maxBytes: 10_000 })
    buffer.append('a\nb\nc\nd\n')
    expect(buffer.text()).toBe('c\nd\n')
  })

  it('stays under the byte bound, cutting at a line start when one follows', () => {
    const buffer = new ReplayBuffer({ maxLines: 1_000, maxBytes: 40 })
    buffer.append(lines(1, 20))
    const kept = buffer.text()
    expect(Buffer.byteLength(kept)).toBeLessThanOrEqual(40)
    expect(kept.endsWith('line 20\r\n')).toBe(true)
    // Starts at the beginning of a line, never half of one.
    expect(kept.startsWith('line ')).toBe(true)
    expect(buffer.byteLength).toBe(Buffer.byteLength(kept))
  })

  it('a single line longer than the bound keeps its tail, never half a character', () => {
    const buffer = new ReplayBuffer({ maxLines: 1_000, maxBytes: 10 })
    buffer.append('ééééééééééééééé') // 2 bytes each, no line break
    const kept = buffer.text()
    expect(Buffer.byteLength(kept)).toBeLessThanOrEqual(10)
    expect(kept).toMatch(/^é+$/)
    expect(kept.length).toBeGreaterThan(0)
  })

  it('defaults to the most scrollback a terminal can keep, and ignores empty writes', () => {
    const buffer = new ReplayBuffer()
    buffer.append('')
    expect(buffer.text()).toBe('')
    buffer.append(lines(1, REPLAY_MAX_LINES + 5))
    expect(buffer.lineCount).toBe(REPLAY_MAX_LINES)
    expect(buffer.text().startsWith('line 6\r\n')).toBe(true)
  })

  it('limits below one are treated as one, not refused', () => {
    const buffer = new ReplayBuffer({ maxLines: 0, maxBytes: -5 })
    buffer.append('a\nb\n')
    expect(Buffer.byteLength(buffer.text())).toBeLessThanOrEqual(1)
  })
})

describe('T-U-23.2.10 replay then live: no gap, no doubled line', () => {
  it('a screen attaching mid-stream gets the kept output, then only what follows', () => {
    const output = new TerminalOutput({ maxLines: 1_000, maxBytes: 100_000 })
    const all: string[] = []
    const write = (d: string) => { all.push(d); output.write(d) }
    write('one\r\n')
    write('two\r\n')
    const late = collector()
    const { replay } = output.attach(late)
    write('three\r\n')
    write('four')
    expect(replay + late.got).toBe(all.join(''))
    expect(replay).toBe('one\r\ntwo\r\n')
    expect(late.got).toBe('three\r\nfour')
  })

  it('two screens follow one terminal: each chunk reaches each once', () => {
    const output = new TerminalOutput()
    const a = collector()
    const b = collector()
    output.attach(a)
    output.write('x\n')
    const { replay } = output.attach(b)
    output.write('y\n')
    expect(a.got).toBe('x\ny\n')
    expect(replay + b.got).toBe('x\ny\n')
    expect(output.followers).toBe(2)
  })

  it('when output was trimmed, the replay is the newest lines and live carries on after them', () => {
    const output = new TerminalOutput({ maxLines: 2, maxBytes: 100_000 })
    for (let i = 1; i <= 5; i++) output.write(`l${i}\n`)
    const sink = collector()
    const { replay } = output.attach(sink)
    output.write('l6\n')
    expect(replay + sink.got).toBe('l4\nl5\nl6\n')
  })

  it('a screen that leaves gets nothing more; the terminal and the other screen are untouched', () => {
    const output = new TerminalOutput()
    const stays = collector()
    const leaves = collector()
    output.attach(stays)
    const { detach } = output.attach(leaves)
    output.write('a')
    detach()
    output.write('b')
    expect(leaves.got).toBe('a')
    expect(stays.got).toBe('ab')
    expect(output.buffer.text()).toBe('ab')
  })

  it('a follower that throws does not stop the others', () => {
    const output = new TerminalOutput()
    output.attach({ data: () => { throw new Error('gone') }, exit: () => { throw new Error('gone') } })
    const fine = collector()
    output.attach(fine)
    output.write('z')
    output.end(3)
    expect(fine.got).toBe('z')
    expect(fine.exits).toStrictEqual([3])
  })

  it('the exit reaches every follower once; a screen attaching afterwards gets the replay and no subscription', () => {
    const output = new TerminalOutput()
    const sink = collector()
    output.attach(sink)
    output.write('bye\n')
    output.end(0)
    output.end(1)
    output.write('after')
    expect(sink.exits).toStrictEqual([0])
    expect(sink.got).toBe('bye\n')
    const late = collector()
    expect(output.attach(late).replay).toBe('bye\n')
    expect(output.followers).toBe(0)
    expect(output.exited).toBe(true)
  })
})
