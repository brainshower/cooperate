// Test Plans: context-service §4.1.16, video-support §4.7.1
import { describe, expect, it } from 'vitest'
import { contributeDocument } from './document'
import type { MediaMomentRead } from '../readers'
import { parseTranscript, type Cue, type TranscriptFormat } from '../../../shared/media/transcript'

describe('document contributor (REQ-016)', () => {
  it('T-U-030 PDF → file › page(null, "p. n") with detail.page; DOCX/image → file leaf; loading PDF → page 1', () => {
    expect(contributeDocument('/abs/contract.pdf', 'contract.pdf', 'pdf', 7).levels).toStrictEqual([
      { kind: 'file', id: '/abs/contract.pdf', label: 'contract.pdf' },
      { kind: 'page', id: null, label: 'p. 7', detail: { truncated: false, page: 7 } },
    ])
    expect(contributeDocument('/abs/contract.pdf', 'contract.pdf', 'pdf', undefined).levels[1]).toMatchObject({ label: 'p. 1', detail: { page: 1 } })
    expect(contributeDocument('/abs/memo.docx', 'memo.docx', 'docx', 3).levels).toStrictEqual([{ kind: 'file', id: '/abs/memo.docx', label: 'memo.docx', detail: { truncated: false } }])
    expect(contributeDocument('/abs/photo.png', 'photo.png', 'image', undefined).levels).toStrictEqual([{ kind: 'file', id: '/abs/photo.png', label: 'photo.png', detail: { truncated: false } }])
    // The rendered type from the reader wins over a missing or stale record type.
    expect(contributeDocument('/abs/contract.pdf', 'contract.pdf', undefined, 4, { page: 4, documentType: 'pdf' }).levels[1]).toStrictEqual({ kind: 'page', id: null, label: 'p. 4', detail: { truncated: false, page: 4 } })
    expect(contributeDocument('/abs/contract.pdf', 'contract.pdf', 'docx', 4, { page: 4, documentType: 'pdf' }).levels.map((level) => level.kind)).toStrictEqual(['file', 'page'])
    // The mirror case (a stale `pdf` record over DOCX bytes) is asserted through
    // the component that registers the reader: DocumentPanel.component.test.tsx.
    // No document text anywhere.
    for (const level of contributeDocument('/abs/contract.pdf', 'contract.pdf', 'pdf', 2).levels) expect(level.detail?.text).toBeUndefined()
  })
})

// Video Support Test Plan §4.7 (REQ-029 AC2–4, AC8).
describe('media moment (Video Support)', () => {
  const VTT = 'WEBVTT\n\n1\n00:00:01.000 --> 00:00:02.000\nSam: red\n\n2\n00:00:03.000 --> 00:00:04.000\nDana: yellow\n\n3\n00:00:05.000 --> 00:00:06.000\ncyan\n'
  const cuesOf = (text: string, format: TranscriptFormat): Cue[] => { const r = parseTranscript(text, format); if (!r.ok) throw new Error(r.reason); return r.cues }
  const read = (time: number, extra: Partial<MediaMomentRead> = {}, format: TranscriptFormat = 'vtt', text = VTT): MediaMomentRead => ({
    media: 'video', time, playing: false, duration: 6,
    transcript: { path: '/ws/rec/colors.vtt', relativePath: 'rec/colors.vtt', format, cues: cuesOf(text, format), sparse: false, chosen: false }, ...extra,
  })
  const moment = (r: MediaMomentRead | undefined, type: 'video' | 'audio' = 'video') => contributeDocument('/ws/rec/colors.mp4', 'colors.mp4', type, undefined, undefined, null, null, r).levels

  it('T-U-054 video gives file › moment with the time, playing state, transcript path, line and the current cue', () => {
    const levels = moment(read(3.2, { playing: true }))
    expect(levels.map(l => l.kind)).toStrictEqual(['file', 'moment'])
    expect(levels[1]).toStrictEqual({ kind: 'moment', id: null, label: '0:03', detail: {
      truncated: false, text: 'Dana: yellow', media: 'video', time: 3.2, timeLabel: '0:03', playing: true, duration: 6,
      transcript: { path: 'rec/colors.vtt', format: 'vtt', line: 8, cueIndex: 1, cueStart: 3, chosen: false },
    } })
  })

  it('T-U-054 between cues the last started cue is used; before the first there is no cue and no text', () => {
    expect(moment(read(4.5))[1].detail).toStrictEqual(expect.objectContaining({ text: 'Dana: yellow', transcript: expect.objectContaining({ cueIndex: 1 }) }))
    const before = moment(read(0.5))[1].detail!
    expect(before.text).toBeUndefined()
    expect(before.transcript).toStrictEqual({ path: 'rec/colors.vtt', format: 'vtt', chosen: false })
    expect(moment(read(5.5))[1].detail!.text).toBe('cyan')
  })

  it('T-U-054 lines follow each format; docx text has none', () => {
    const srt = '1\n00:00:01,000 --> 00:00:02,000\nSam: red\n\n2\n00:00:03,000 --> 00:00:04,000\nDana: yellow\n\n3\n00:00:05,000 --> 00:00:06,000\ncyan\n'
    expect((moment(read(3.2, {}, 'srt', srt))[1].detail!.transcript as { line: number }).line).toBe(6)
    const txt = '[00:00:01] Sam: red\n[00:00:03] Dana: yellow\n[00:00:05] cyan'
    expect((moment(read(3.2, {}, 'txt', txt))[1].detail!.transcript as { line: number }).line).toBe(2)
    expect((moment(read(3.2, {}, 'md', `# Notes\n\n${txt}`))[1].detail!.transcript as { line: number }).line).toBe(4)
    expect(moment(read(3.2, {}, 'docx-text', txt))[1].detail!.transcript).not.toHaveProperty('line')
  })

  it('T-U-054 no transcript says none; a refused one says unusable; audio says audio; there is never an image', () => {
    const none = moment(read(1, { transcript: null, transcriptStatus: 'none' }))[1].detail!
    expect([none.transcript, none.transcriptStatus, none.text]).toStrictEqual([null, 'none', undefined])
    expect(moment(read(1, { transcript: null, transcriptStatus: 'unusable' }))[1].detail!.transcriptStatus).toBe('unusable')
    const audio = moment(read(1, { media: 'audio' }), 'audio')[1]
    expect(audio.detail!.media).toBe('audio')
    expect(JSON.stringify(moment(read(3.2)))).not.toMatch(/image|png|data:/i)
  })

  it('T-U-054 with no reader (the player is not mounted) the file alone is captured', () => {
    expect(moment(undefined).map(l => l.kind)).toStrictEqual(['file'])
  })
})
