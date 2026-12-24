// Test Plan: journal-improvements §3.1
import { describe, expect, it } from 'vitest'
import {
  applySourcePositions, journalSourceFile, lineAndColumn, PROFILE_TOP, resolveSourcePositions, summarizeCpuProfile, type CpuProfile,
} from './profileSummary'

const BUNDLE = 'file:///Applications/Synthetic.app/Contents/Resources/app.asar/dist/renderer/assets/index-CYDDHqBo.js'
const MAIN = 'file:///Users/synthetic-person/Projects/app/dist/main/index.js'
const frame = (functionName: string, url = '', lineNumber = -1, columnNumber = -1) => ({ functionName, url, lineNumber, columnNumber })

/** A made-up profile: `counts` self samples for each call frame, in that order. */
function profile(entries: Array<[ReturnType<typeof frame>, number]>): CpuProfile {
  const nodes = [{ id: 1, callFrame: frame('(root)') }, ...entries.map(([callFrame], i) => ({ id: i + 2, callFrame }))]
  const samples = entries.flatMap(([, count], i) => Array<number>(count).fill(i + 2))
  return { nodes, samples, startTime: 1_000_000, endTime: 11_000_000 }
}

/** Base64 VLQ, for a made-up source map. */
function vlq(value: number): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let rest = value < 0 ? (-value << 1) | 1 : value << 1, out = ''
  do { let digit = rest & 31; rest >>>= 5; if (rest) digit |= 32; out += chars[digit] } while (rest)
  return out
}
/** A map where generated line `g` (0-based) column 0 comes from `sources[s]` line `l`, column 0. */
function sourceMap(sources: string[], lines: Array<[g: number, s: number, l: number]>) {
  const byLine = new Map(lines.map(([g, s, l]) => [g, [s, l]]))
  const last = Math.max(...lines.map(([g]) => g))
  let source = 0, line = 0
  const mappings: string[] = []
  for (let g = 0; g <= last; g++) {
    const hit = byLine.get(g)
    if (!hit) { mappings.push(''); continue }
    mappings.push(vlq(0) + vlq(hit[0] - source) + vlq(hit[1] - line) + vlq(0))
    source = hit[0]; line = hit[1]
  }
  return { version: 3, sources, names: [], mappings: mappings.join(';') }
}

describe('profile summaries', () => {
  it('T-U-24.3.15 names CoOperate\'s own files relative to the build, never a full path, and drops pages that aren\'t CoOperate\'s', () => {
    expect(journalSourceFile(BUNDLE)).toBe('dist/renderer/assets/index-CYDDHqBo.js')
    expect(journalSourceFile(MAIN)).toBe('dist/main/index.js')
    expect(journalSourceFile('/Users/synthetic-person/app/node_modules/synthetic-lib/index.js')).toBe('node_modules/synthetic-lib/index.js')
    expect(journalSourceFile('node:internal/fs/promises')).toBe('node:internal/fs/promises')
    // The dev build serves sources from the window's own origin.
    expect(journalSourceFile('http://localhost:5173/src/renderer/synthetic/Board.tsx?t=1712', 'http://localhost:5173')).toBe('src/renderer/synthetic/Board.tsx')
    // Browser panel pages and other sites are never reported here (REQ-070 covers them).
    expect(journalSourceFile('https://video.example/player.js', 'http://localhost:5173')).toBeUndefined()
    expect(journalSourceFile('http://127.0.0.1:43111/main.js', 'http://localhost:5173')).toBeUndefined()
    expect(journalSourceFile('chrome-extension://abc/x.js')).toBeUndefined()
    expect(journalSourceFile('/Users/synthetic-person/Desktop/loose.js')).toBe('loose.js')
    expect(journalSourceFile('')).toBe('')
  })

  it('T-U-24.3.15 keeps the 15 functions with the most self time, one line each however many nodes they had, with their share of all samples', () => {
    const entries: Array<[ReturnType<typeof frame>, number]> = [[frame('(idle)'), 500], [frame('(garbage collector)'), 40], [frame('(program)'), 30]]
    for (let i = 0; i < 20; i++) entries.push([frame(`work${i}`, BUNDLE, 100 + i, 4), 20 - i])
    // The same function reached by another path is the same line.
    entries.push([frame('work0', BUNDLE, 100, 4), 25])
    entries.push([frame('pagePlayer', 'https://video.example/player.js', 1, 1), 300])
    const summary = summarizeCpuProfile(profile(entries), 'http://localhost:5173')
    const total = entries.reduce((sum, [, count]) => sum + count, 0)
    expect(summary.ms).toBe(10_000)
    expect(summary.samples).toBe(total)
    expect(summary.top).toHaveLength(PROFILE_TOP)
    expect(summary.top[0]).toStrictEqual({ fn: 'work0', file: 'dist/renderer/assets/index-CYDDHqBo.js', line: 101, col: 5, pct: Math.round(1000 * 45 / total) / 10, url: BUNDLE })
    expect(summary.top.map(entry => entry.fn)).toContain('(garbage collector)')
    expect(summary.top.map(entry => entry.fn)).not.toContain('(idle)')
    // A page's script never appears, however busy.
    expect(summary.top.map(entry => entry.fn)).not.toContain('pagePlayer')
    expect(JSON.stringify(summary.top.map(({ url: _url, ...entry }) => entry))).not.toMatch(/synthetic-person|file:|https?:/)
  })

  it('T-U-24.3.15 an empty or malformed profile gives an empty summary', () => {
    expect(summarizeCpuProfile({ nodes: [], startTime: 0, endTime: 0 })).toStrictEqual({ ms: 0, samples: 0, top: [] })
    expect(summarizeCpuProfile({ nodes: [{ id: 1, callFrame: frame('x', BUNDLE, 1, 1) }], samples: [99, 98], startTime: 0, endTime: 2000 }).top).toStrictEqual([])
  })

  it('T-U-24.3.15 resolves bundle positions through the build\'s source map to CoOperate\'s source files, and keeps the bundle position when it can\'t', () => {
    const map = sourceMap(['../../src/renderer/synthetic/Board.tsx', '../../node_modules/synthetic-lib/index.js'], [[100, 0, 41], [102, 1, 7]])
    const resolved = resolveSourcePositions(map, [{ line: 101, col: 5 }, { line: 103, col: 1 }, { line: 400, col: 1 }])
    expect(resolved).toStrictEqual([
      { source: 'src/renderer/synthetic/Board.tsx', line: 42, col: 1 },
      { source: 'node_modules/synthetic-lib/index.js', line: 8, col: 1 },
      undefined,
    ])
    expect(resolveSourcePositions('not a map', [{ line: 1, col: 1 }])).toStrictEqual([undefined])
    const top = [
      { fn: 'layoutCards', file: 'dist/renderer/assets/index-CYDDHqBo.js', line: 101, col: 5, pct: 30, url: BUNDLE },
      { fn: 'readIndex', file: 'dist/main/index.js', line: 4410, col: 17, pct: 4, url: MAIN },
    ]
    expect(applySourcePositions(top, [resolved[0], undefined])).toStrictEqual([
      { fn: 'layoutCards', file: 'src/renderer/synthetic/Board.tsx', line: 42, pct: 30 },
      { fn: 'readIndex', file: 'dist/main/index.js', line: 4410, col: 17, pct: 4 },
    ])
  })

  it('T-U-24.3.14 turns a long-animation-frame script\'s character position into its line and column', () => {
    const text = 'first line\nsecond\n\nfourth line here'
    expect(lineAndColumn(text, 0)).toStrictEqual({ line: 1, col: 1 })
    expect(lineAndColumn(text, 13)).toStrictEqual({ line: 2, col: 3 })
    expect(lineAndColumn(text, text.indexOf('here'))).toStrictEqual({ line: 4, col: 13 })
    expect(lineAndColumn(text, 10_000)).toStrictEqual({ line: 4, col: 17 })
  })
})
