// Video Support — the transcript parser (REQ-012), plus the caption and
// moment cue lookups it exports (REQ-008 AC2, REQ-029 AC3).
// Test Plan: video-support §4.3.1
import { fastestRun } from '../../test/fastestRun'
import { describe, expect, it } from 'vitest'
import { captionCueAt, cueAt, isSparse, parseTranscript, transcriptFormatFor, type Cue } from './transcript'

const ok = (result: ReturnType<typeof parseTranscript>): { cues: Cue[]; sparse: boolean } => {
  if (!result.ok) throw new Error(`expected a parse, got ${result.reason}`)
  return result
}

const ZOOM = `WEBVTT

1
00:00:09.690 --> 00:00:11.010
us344969: Hi, Matt!

2
00:00:11.900 --> 00:00:13.200
Matt Genovese: Hi, Dana!

3
00:00:14.000 --> 00:00:18.500
us344969: Thanks for making the time.
We have a lot to cover.

4
00:01:49.420 --> 00:01:52.000
Matt Genovese: Sure: let's start.
`

describe('VTT and SRT (REQ-012 AC2)', () => {
  it('T-U-019 a Zoom-style VTT gives speakers from Name: (ids too), times, text, indexes and the timing line', () => {
    const { cues } = ok(parseTranscript(ZOOM, 'vtt'))
    expect(cues).toStrictEqual([
      { index: 0, start: 9.69, end: 11.01, speaker: 'us344969', text: 'Hi, Matt!', line: 4 },
      { index: 1, start: 11.9, end: 13.2, speaker: 'Matt Genovese', text: 'Hi, Dana!', line: 8 },
      { index: 2, start: 14, end: 18.5, speaker: 'us344969', text: 'Thanks for making the time. We have a lot to cover.', line: 12 },
      { index: 3, start: 109.42, end: 112, speaker: 'Matt Genovese', text: "Sure: let's start.", line: 17 },
    ])
  })

  it('T-U-020 a Teams VTT takes speakers from <v>; NOTE, STYLE, cue settings and other tags are dropped', () => {
    const teams = `WEBVTT

STYLE
::cue { color: lime }

NOTE recorded by Teams
on a Tuesday

a1b2/10-0
00:00:01.000 --> 00:00:03.000 align:start position:10%
<v Sam Rivera>So <b>when</b> I click export</v>

a1b2/11-0
00:00:04.000 --> 00:00:06.000
<v.loud Dana Lee>It <i>breaks</i> &amp; stops.</v>

00:00:07.000 --> 00:00:09.000
<c.yellow>No voice tag</c>: just text
`
    const { cues } = ok(parseTranscript(teams, 'vtt'))
    expect(cues.map(c => [c.speaker, c.text, c.line])).toStrictEqual([
      ['Sam Rivera', 'So when I click export', 10],
      ['Dana Lee', 'It breaks & stops.', 14],
      ['No voice tag', 'just text', 17],
    ])
    expect(cues[0].text).not.toMatch(/align|position|STYLE|NOTE/)
  })

  it('T-U-021 SRT with a comma millisecond separator, and mm:ss.mmm VTT times', () => {
    const srt = `1\r\n00:00:01,500 --> 00:00:02,750\r\nAlex: one\r\n\r\n2\r\n00:00:03,000 --> 00:00:04,000\r\ntwo\r\n\r\n3\r\n01:02:03,004 --> 01:02:05,000\r\nthree\r\n`
    const { cues } = ok(parseTranscript(srt, 'srt'))
    expect(cues.map(c => [c.start, c.end, c.speaker, c.text, c.line])).toStrictEqual([
      [1.5, 2.75, 'Alex', 'one', 2],
      [3, 4, undefined, 'two', 6],
      [3723.004, 3725, undefined, 'three', 10],
    ])
    const short = ok(parseTranscript('WEBVTT\n\n00:01.000 --> 00:02.000\na\n\n00:03.500 --> 00:04.000\nb\n\n01:05.250 --> 01:06.000\nc\n', 'vtt'))
    expect(short.cues.map(c => c.start)).toStrictEqual([1, 3.5, 65.25])
  })

  it('T-U-021 a malformed timing line is skipped and its text folds into the previous cue', () => {
    const text = 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\none\n\n00:00:xx --> nope\nlost line\n\n00:00:03.000 --> 00:00:04.000\ntwo\n\n00:00:05.000 --> 00:00:06.000\nthree\n'
    const { cues } = ok(parseTranscript(text, 'vtt'))
    expect(cues.map(c => c.text)).toStrictEqual(['one lost line', 'two', 'three'])
  })
})

describe('Whisper JSON (REQ-012 AC3)', () => {
  const segments = [
    { id: 0, start: 0.5, end: 2, text: ' First thing.', words: [{ start: 0.5, end: 1 }] },
    { id: 1, start: 2.5, end: 4, text: ' Second thing.', speaker: 'SPEAKER_01' },
    { id: 2, start: 5, end: 7, text: ' Third.' },
  ]

  it('T-U-022 pretty-printed JSON gives lines at each segment; single-line JSON gives none', () => {
    const pretty = ok(parseTranscript(JSON.stringify({ text: 'x', segments }, null, 2), 'json'))
    expect(pretty.cues.map(c => [c.start, c.end, c.text, c.speaker])).toStrictEqual([
      [0.5, 2, 'First thing.', undefined], [2.5, 4, 'Second thing.', 'SPEAKER_01'], [5, 7, 'Third.', undefined],
    ])
    const prettyText = JSON.stringify({ text: 'x', segments }, null, 2).split('\n')
    for (const cue of pretty.cues) {
      expect(prettyText[cue.line! - 1].trim()).toBe('{')
      expect(prettyText[cue.line!]).toContain(`"id": ${cue.index}`)
    }
    const flat = ok(parseTranscript(JSON.stringify({ segments }), 'json'))
    expect(flat.cues.every(c => c.line === undefined)).toBe(true)
  })

  it('T-U-022 any other JSON is not a transcript', () => {
    for (const text of ['{"a":1}', '[1,2,3]', '{"segments":[{"start":"0","end":1,"text":"x"}]}', '{nope']) {
      expect(parseTranscript(text, 'json')).toStrictEqual({ ok: false, reason: 'not-transcript' })
    }
  })
})

describe('TXT, MD and DOCX text layouts (REQ-012 AC4)', () => {
  it('T-U-023 each layout parses, with mm:ss too', () => {
    const layouts: Array<[string, Array<[number, string | undefined, string]>]> = [
      ['Sam Rivera  00:01:23\nSo when I click\nexport here\n\nDana Lee  00:01:30\nIt breaks\n\nSam Rivera  00:02:00\nRight', [[83, 'Sam Rivera', 'So when I click export here'], [90, 'Dana Lee', 'It breaks'], [120, 'Sam Rivera', 'Right']]],
      ['[00:01:23] Sam: one\n[00:01:30] Dana: two\n[00:02:00] three', [[83, 'Sam', 'one'], [90, 'Dana', 'two'], [120, undefined, 'three']]],
      ['(00:01:23) one\n(00:01:30) two\n(00:02:00) three', [[83, undefined, 'one'], [90, undefined, 'two'], [120, undefined, 'three']]],
      ['00:01:23 Sam: one\n00:01:30 Dana: two\n00:02:00 Sam: three', [[83, 'Sam', 'one'], [90, 'Dana', 'two'], [120, 'Sam', 'three']]],
      ['[01:23] Sam: one\n[01:30] Dana: two\n[02:00] Sam: three', [[83, 'Sam', 'one'], [90, 'Dana', 'two'], [120, 'Sam', 'three']]],
      ['Sam  1:23\none\nDana  1:30\ntwo\nSam  2:00\nthree', [[83, 'Sam', 'one'], [90, 'Dana', 'two'], [120, 'Sam', 'three']]],
    ]
    for (const [text, expected] of layouts) {
      const { cues } = ok(parseTranscript(text, 'txt'))
      expect(cues.map(c => [c.start, c.speaker, c.text]), text.slice(0, 30)).toStrictEqual(expected)
    }
  })

  it('T-U-023 untimed lines join the previous cue and are never dropped; lines are where each cue begins', () => {
    const md = '# Call notes\n\n- **[00:00:05] Sam:** first\ncontinued here\n- [00:00:10] Dana: second\n\n> more of second\n[00:00:20] Sam: third'
    const { cues } = ok(parseTranscript(md, 'md'))
    expect(cues.map(c => [c.text, c.line])).toStrictEqual([['first continued here', 3], ['second more of second', 5], ['third', 8]])
  })

  it('T-U-023 docx-text cues have no line', () => {
    const { cues } = ok(parseTranscript('Sam  00:00:01\nhello\nDana  00:00:02\nhi\nSam  00:00:03\nbye', 'docx-text'))
    expect(cues).toHaveLength(3)
    expect(cues.every(c => c.line === undefined)).toBe(true)
  })
})

describe('refusals (REQ-012 AC6–7, INV-06)', () => {
  it('T-U-024 clock times give clock-times', () => {
    expect(parseTranscript('10:32 AM Sam: hi\n10:33 AM Dana: yo\n10:35 PM Sam: bye', 'txt')).toStrictEqual({ ok: false, reason: 'clock-times' })
    expect(parseTranscript('[14:05:00] Sam: hi\n[14:06:10] Dana: yo\n[14:09:00] Sam: bye', 'txt')).toStrictEqual({ ok: false, reason: 'clock-times' })
  })

  it('T-U-024 empty, binary, garbage and too few timestamps give their reasons, and nothing throws', () => {
    expect(parseTranscript('', 'vtt')).toStrictEqual({ ok: false, reason: 'empty' })
    expect(parseTranscript('   \n\n ', 'txt')).toStrictEqual({ ok: false, reason: 'empty' })
    expect(parseTranscript('PK\u0003\u0004\u0000\u0000binary', 'txt')).toStrictEqual({ ok: false, reason: 'not-transcript' })
    expect(parseTranscript('Just a summary of the meeting.\nNo times here.', 'md')).toStrictEqual({ ok: false, reason: 'not-transcript' })
    expect(parseTranscript('[00:12:34] Decided to ship.\n[00:40:00] Agreed on dates.', 'md')).toStrictEqual({ ok: false, reason: 'too-few-timestamps' })
    expect(parseTranscript('WEBVTT\n', 'vtt')).toStrictEqual({ ok: false, reason: 'not-transcript' })
    const junk = Array.from({ length: 200 }, (_, i) => String.fromCharCode((i * 7919) % 0xffff)).join('')
    for (const format of ['vtt', 'srt', 'json', 'txt', 'md', 'docx-text'] as const) {
      expect(() => parseTranscript(junk, format)).not.toThrow()
      expect(parseTranscript(junk, format).ok).toBe(false)
      expect(() => parseTranscript(undefined as unknown as string, format)).not.toThrow()
    }
  })
})

describe('sparse and size (REQ-012 AC8, AC10)', () => {
  it('T-U-025 a Google-Meet-style file with timestamps every few minutes is sparse; Zoom is not', () => {
    const meet = Array.from({ length: 10 }, (_, i) => `Speaker ${i % 2}  00:${String(i * 4).padStart(2, '0')}:00\nsaid something`).join('\n')
    expect(ok(parseTranscript(meet, 'txt')).sparse).toBe(true)
    expect(ok(parseTranscript(ZOOM, 'vtt')).sparse).toBe(false)
    expect(isSparse([])).toBe(false)
  })

  it('T-U-025 50,000 cues parse in under 1 s', () => {
    const parts = ['WEBVTT', '']
    for (let i = 0; i < 50_000; i++) {
      const s = i * 2
      const t = (n: number) => `${String(Math.floor(n / 3600)).padStart(2, '0')}:${String(Math.floor(n / 60) % 60).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}.000`
      parts.push(String(i + 1), `${t(s)} --> ${t(s + 1)}`, `Speaker ${i % 3}: line ${i}`, '')
    }
    const text = parts.join('\n')
    expect(ok(parseTranscript(text, 'vtt')).cues).toHaveLength(50_000)
    expect(fastestRun(1000, () => parseTranscript(text, 'vtt'))).toBeLessThan(1000)
  })
})

describe('cue lookups (REQ-008 AC2, REQ-029 AC3)', () => {
  const cues = ok(parseTranscript(ZOOM, 'vtt')).cues

  it('T-U-019 cueAt is the last cue starting at or before the time; none before the first', () => {
    expect(cueAt(cues, 5)).toBeNull()
    expect(cueAt(cues, 12)?.text).toBe('Hi, Dana!')
    expect(cueAt(cues, 50)?.index).toBe(2)
  })

  it('T-U-019 captionCueAt honours the cue end, and a cue with no end runs to the next start', () => {
    expect(captionCueAt(cues, 10)?.index).toBe(0)
    expect(captionCueAt(cues, 11.5)).toBeNull()
    expect(captionCueAt(cues, 20)).toBeNull()
    const open: Cue[] = [{ index: 0, start: 1, text: 'a' }, { index: 1, start: 5, text: 'b' }]
    expect(captionCueAt(open, 4.9)?.text).toBe('a')
    expect(captionCueAt(open, 99)?.text).toBe('b')
  })

  it('T-U-019 transcript formats come from the extension', () => {
    expect(['a.VTT', 'b.srt', 'c.json', 'd.txt', 'e.md', 'f.docx', 'g.pdf'].map(transcriptFormatFor)).toStrictEqual(['vtt', 'srt', 'json', 'txt', 'md', 'docx-text', null])
  })
})
