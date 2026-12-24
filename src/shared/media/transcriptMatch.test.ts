// Video Support — automatic transcript matching (REQ-013) and coverage
// validation (REQ-014).
// Test Plan: video-support §4.3.2, video-support §4.3.3
import { describe, expect, it, vi } from 'vitest'
import { coverageMargin, coversDuration, findTranscript, validateTranscript } from './transcriptMatch'
import { parseTranscript, type Cue } from './transcript'

/** A VTT with a cue every `step` seconds from 5 s up to `last`. */
function vtt(last: number, step = 30): string {
  const t = (n: number) => `${String(Math.floor(n / 3600)).padStart(2, '0')}:${String(Math.floor(n / 60) % 60).padStart(2, '0')}:${String(Math.floor(n % 60)).padStart(2, '0')}.000`
  const parts = ['WEBVTT', '']
  for (let s = 5, i = 1; s <= last; s += step, i++) parts.push(String(i), `${t(s)} --> ${t(s + 2)}`, `Sam: line ${i}`, '')
  return parts.join('\n')
}

const DURATION = 6570 // 1 h 49 m 30 s
const FULL = vtt(6560)
const SUMMARY_MD = '# Summary\n\n- [00:12:34] Decided to ship.\n- [00:40:00] Dates agreed.\n- [01:05:10] Owner named.\n'

function reader(files: Record<string, string>) {
  return vi.fn(async (path: string) => (path in files ? files[path] : null))
}

describe('rules (REQ-013 AC1)', () => {
  it('T-U-027 rule 1 prefers vtt, srt, json, txt, md, docx in that order', async () => {
    const files = { '/r/call.srt': FULL, '/r/call.vtt': FULL, '/r/call.txt': FULL }
    const result = await findTranscript('/r/call.mp4', ['call.mp4', 'call.txt', 'call.srt', 'call.vtt'], reader(files), DURATION)
    expect(result.path).toBe('/r/call.vtt')
  })

  it.each(['call.transcript.vtt', 'call-transcript.vtt', 'call transcript.vtt', 'call_TRANSCRIPT.vtt', 'call.en.vtt', 'call.en-US.vtt'])('T-U-027 rule 2 finds %s', async (name) => {
    const result = await findTranscript('/r/call.mp4', ['call.mp4', 'other.mp4', name], reader({ [`/r/${name}`]: FULL }), DURATION)
    expect(result.path).toBe(`/r/${name}`)
  })

  it('T-U-027 rule 1 wins over rule 2; an unrelated suffix is not rule 2', async () => {
    const files = { '/r/call.en.vtt': FULL, '/r/call.md': FULL }
    expect((await findTranscript('/r/call.mp4', ['call.mp4', 'call.en.vtt', 'call.md'], reader(files), DURATION)).path).toBe('/r/call.md')
    const other = await findTranscript('/r/call.mp4', ['call.mp4', 'b.mp4', 'callback.vtt'], reader({ '/r/callback.vtt': FULL }), DURATION)
    expect(other.path).toBeNull()
  })

  it('T-U-027 rule 3: the only transcript beside the only media file', async () => {
    const result = await findTranscript('/r/Recording 1.mov', ['Recording 1.mov', 'notes.vtt', 'cover.png'], reader({ '/r/notes.vtt': FULL }), DURATION)
    expect(result).toStrictEqual(expect.objectContaining({ path: '/r/notes.vtt', format: 'vtt', sparse: false }))
  })

  it('T-U-028 a listing shaped like the reference folder picks the same-name vtt', async () => {
    const base = 'Q&A Session with Dana (13-Nov-2026)'
    const listing = [`${base}.mp4`, `${base}.vtt`, `${base} - Summary (Gemini).md`, 'Deck.pdf', 'Deck.pptx', 'shot 1.png', 'shot 2.png']
    const read = reader({ [`/rec/${base}.vtt`]: FULL, [`/rec/${base} - Summary (Gemini).md`]: SUMMARY_MD })
    const result = await findTranscript(`/rec/${base}.mp4`, listing, read, DURATION)
    expect(result.path).toBe(`/rec/${base}.vtt`)
    expect(read).toHaveBeenCalledTimes(1)
  })
})

describe('none and fall-through (REQ-013 AC2, AC3, AC5)', () => {
  it('T-U-029 two media files and one unrelated transcript give none, listed as ambiguous', async () => {
    const result = await findTranscript('/r/a.mp4', ['a.mp4', 'b.mp4', 'notes.vtt'], reader({ '/r/notes.vtt': FULL }), DURATION)
    expect(result).toStrictEqual({ path: null, candidates: [{ path: '/r/notes.vtt', reason: 'ambiguous' }] })
  })

  it('T-U-029 a failed rule-1 candidate falls through to rule 2; candidates list every reason', async () => {
    const files = { '/r/call.md': SUMMARY_MD, '/r/call.en.vtt': FULL }
    expect((await findTranscript('/r/call.mp4', ['call.mp4', 'call.md', 'call.en.vtt'], reader(files), DURATION)).path).toBe('/r/call.en.vtt')
    const none = await findTranscript('/r/call.mp4', ['call.mp4', 'call.md', 'call.txt', 'call.json', 'x.vtt', 'y.vtt'], reader({
      '/r/call.md': SUMMARY_MD, '/r/call.txt': 'no times at all', '/r/x.vtt': FULL, '/r/y.vtt': FULL,
    }), DURATION)
    expect(none.path).toBeNull()
    expect(none.path === null && Object.fromEntries(none.candidates.map(c => [c.path, c.reason]))).toStrictEqual({
      '/r/call.md': 'failed-coverage', '/r/call.txt': 'not-transcript', '/r/call.json': 'unreadable', '/r/x.vtt': 'ambiguous', '/r/y.vtt': 'ambiguous',
    })
  })

  it('T-U-029 an empty folder gives none with no candidates', async () => {
    await expect(findTranscript('/r/a.mp4', ['a.mp4'], reader({}), DURATION)).resolves.toStrictEqual({ path: null, candidates: [] })
  })
})

describe('coverage (REQ-014)', () => {
  const cues = (starts: number[]): Cue[] => starts.map((start, index) => ({ index, start, text: 'x' }))

  it('T-U-030 a full transcript passes; a summary and one that stops at minute 40 fail coverage', async () => {
    expect(validateTranscript(parseTranscript(FULL, 'vtt'), DURATION)).toBeNull()
    const summary = '[00:00:10] a\n[00:12:34] b\n[00:40:00] c\n[01:05:10] d\n'
    expect(validateTranscript(parseTranscript(summary, 'md'), DURATION)).toBe('failed-coverage')
    expect(validateTranscript(parseTranscript(vtt(40 * 60), 'vtt'), DURATION)).toBe('failed-coverage')
    const stops = await findTranscript('/r/call.mp4', ['call.mp4', 'call.vtt'], reader({ '/r/call.vtt': vtt(40 * 60) }), DURATION)
    expect(stops).toStrictEqual({ path: null, candidates: [{ path: '/r/call.vtt', reason: 'failed-coverage' }] })
  })

  it('T-U-030 the margin is 10% of the duration or 300 s, whichever is larger, and the boundaries are exact', () => {
    expect(coverageMargin(6570)).toBeCloseTo(657)
    expect(coverageMargin(600)).toBe(300)
    // 1 h 49 m 30 s: margin 657 s. The last cue may start at 6570 − 657 = 5913, not before.
    expect(coversDuration(cues([0, 600, 1200, 1800, 2400, 3000, 3600, 4200, 4800, 5400, 5913]), 6570)).toBe(true)
    expect(coversDuration(cues([0, 600, 1200, 1800, 2400, 3000, 3600, 4200, 4800, 5400, 5912.9]), 6570)).toBe(false)
    // A gap of exactly the margin passes; a hair more fails.
    expect(coversDuration(cues([0, 657, 1314, 1971, 2628, 3285, 3942, 4599, 5256, 5913]), 6570)).toBe(true)
    expect(coversDuration(cues([0, 657.1, 1314, 1971, 2628, 3285, 3942, 4599, 5256, 5913]), 6570)).toBe(false)
    // A 10-minute clip: the 300 s floor applies.
    expect(coversDuration(cues([0, 150, 300]), 600)).toBe(true)
    expect(coversDuration(cues([0, 150, 299]), 600)).toBe(false)
    expect(coversDuration([], 600)).toBe(false)
  })

  it('T-U-031 an unknown duration checks only the parse; a chosen transcript skips coverage but must parse', () => {
    expect(validateTranscript(parseTranscript(SUMMARY_MD + '[01:20:00] e\n', 'md'), null)).toBeNull()
    expect(validateTranscript(parseTranscript(vtt(40 * 60), 'vtt'), DURATION, { chosen: true })).toBeNull()
    expect(validateTranscript(parseTranscript('nothing', 'txt'), DURATION, { chosen: true })).toBe('not-transcript')
    expect(validateTranscript(parseTranscript(vtt(40 * 60), 'vtt'), Number.NaN)).toBeNull()
  })
})
