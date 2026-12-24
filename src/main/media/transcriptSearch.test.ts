// Video Support — transcript search: windows, speaker filter and the cache
// (REQ-016 AC3–7).
// Test Plan: video-support §4.3.5
import { afterEach, describe, expect, it } from 'vitest'
import type { Cue } from '../../shared/media/transcript'
import { buildWindows, TranscriptSearchCache, type TranscriptSearchRequest } from './transcriptSearch'

/** A cue every 10 s: Sam and Dana take turns; line = 4 + 4·index, as in a VTT. */
const cues: Cue[] = Array.from({ length: 12 }, (_, index) => ({
  index, start: index * 10, end: index * 10 + 8, speaker: index % 2 ? 'Dana' : 'Sam', line: 4 + 4 * index,
  text: index === 4 ? 'The export button breaks when the file is large' : index === 7 ? 'Which deadline did we agree?' : `filler ${index}`,
}))

const caches: TranscriptSearchCache[] = []
const cache = (max?: number) => { const c = new TranscriptSearchCache(max); caches.push(c); return c }
afterEach(() => { while (caches.length) caches.pop()!.close() })

const request = (extra: Partial<TranscriptSearchRequest> = {}): TranscriptSearchRequest => ({ path: '/r/call.vtt', mtimeMs: 1, size: 100, cues, query: 'export', ...extra })

describe('windows (REQ-016 AC3)', () => {
  it('T-U-036 ~30 s windows overlap by half, with start, end, speakers, first cue and first line', () => {
    const windows = buildWindows(cues)
    expect(windows.slice(0, 3)).toStrictEqual([
      { start: 0, end: 28, speakers: ['Sam', 'Dana'], firstCueIndex: 0, lastCueIndex: 2, firstLine: 4 },
      { start: 20, end: 48, speakers: ['Sam', 'Dana'], firstCueIndex: 2, lastCueIndex: 4, firstLine: 12 },
      { start: 30, end: 58, speakers: ['Dana', 'Sam'], firstCueIndex: 3, lastCueIndex: 5, firstLine: 16 },
    ])
    // Each window overlaps the one before it.
    for (let i = 1; i < windows.length; i++) expect(windows[i].firstCueIndex).toBeLessThanOrEqual(windows[i - 1].lastCueIndex)
    expect(windows.at(-1)!.lastCueIndex).toBe(11)
  })

  it('T-U-036 a silent stretch starts the next window at the next cue', () => {
    const gappy: Cue[] = [0, 5, 400, 405, 410].map((start, index) => ({ index, start, text: `t${index}` }))
    expect(buildWindows(gappy).map(w => [w.start, w.firstCueIndex, w.lastCueIndex])).toStrictEqual([[0, 0, 1], [400, 2, 4]])
    expect(buildWindows([])).toStrictEqual([])
  })
})

describe('search (REQ-016 AC3–5)', () => {
  it('T-U-036 a hit gives the window with its label, speakers, snippet, first cue and line, and the cues around it', () => {
    const [first, ...rest] = cache().search(request())
    expect(first).toStrictEqual(expect.objectContaining({
      start: 20, startLabel: '0:20', end: 48, speakers: ['Sam', 'Dana'], firstCueIndex: 2, firstLine: 12, score: 1,
      before: { index: 1, start: 10, startLabel: '0:10', end: 18, speaker: 'Dana', text: 'filler 1', line: 8 },
      after: { index: 5, start: 50, startLabel: '0:50', end: 58, speaker: 'Dana', text: 'filler 5', line: 24 },
    }))
    expect(first.snippet).toContain('export button')
    expect(rest.every(hit => hit.score <= 1)).toBe(true)
  })

  it('T-U-036 the speaker filter searches only that speaker\'s words; stemming matches; no hits is an empty list', () => {
    const c = cache()
    expect(c.search(request({ query: 'deadline', speaker: 'dana' })).length).toBeGreaterThan(0)
    expect(c.search(request({ query: 'deadline', speaker: 'Sam' }))).toStrictEqual([])
    expect(c.search(request({ query: 'breaking' }))[0].snippet).toContain('breaks')
    expect(c.search(request({ query: 'zebra' }))).toStrictEqual([])
  })

  it('T-U-036 limit defaults to 5 and caps at 20; labels use h:mm:ss for an hour-long recording', () => {
    const many: Cue[] = Array.from({ length: 400 }, (_, index) => ({ index, start: index * 10, text: 'same words everywhere' }))
    const c = cache()
    expect(c.search(request({ cues: many, query: 'words' }))).toHaveLength(5)
    expect(c.search(request({ path: '/r/b.vtt', cues: many, query: 'words', limit: 99 }))).toHaveLength(20)
    expect(c.search(request({ path: '/r/c.vtt', query: 'export', duration: 6570 }))[0].startLabel).toBe('0:00:20')
  })
})

describe('cache (REQ-016 AC6)', () => {
  it('T-U-037 rebuilds when the modified time or size changes, and not otherwise', () => {
    const c = cache()
    expect(c.search(request())).not.toStrictEqual([])
    // Same signature: the old index answers even though the cues sent changed.
    const renamed = cues.map(cue => ({ ...cue, text: cue.text.replace('export', 'import') }))
    expect(c.search(request({ cues: renamed }))).not.toStrictEqual([])
    expect(c.search(request({ cues: renamed, mtimeMs: 2 }))).toStrictEqual([])
    expect(c.search(request({ cues, mtimeMs: 2, size: 101 }))).not.toStrictEqual([])
  })

  it('T-U-037 keeps at most 16 transcripts, evicting the least recently used', () => {
    const c = cache()
    for (let i = 0; i < 16; i++) c.search(request({ path: `/r/${i}.vtt` }))
    c.search(request({ path: '/r/0.vtt' }))
    c.search(request({ path: '/r/16.vtt' }))
    expect(c.size).toBe(16)
    // 0 was used again, so 1 was the oldest and was evicted: changed cues under the same signature now show.
    const empty = cues.map(cue => ({ ...cue, text: 'nothing' }))
    expect(c.search(request({ path: '/r/0.vtt', cues: empty }))).not.toStrictEqual([])
    expect(c.search(request({ path: '/r/1.vtt', cues: empty }))).toStrictEqual([])
  })
})
