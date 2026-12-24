// Video Support — resolving a media file's transcript in the renderer: DOCX
// extraction (REQ-012 via the caller) and chosen transcripts (REQ-015).
// Test Plan: video-support §4.3.1, video-support §4.3.4
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ chosen: {} as Record<string, string> }))

vi.mock('../stores/appStore', () => ({
  useAppStore: {
    getState: () => ({
      workspaces: [{ id: 'ws', rootPath: '/ws', mediaTranscripts: h.chosen }],
      setMediaTranscript: (_ws: string, media: string, transcript: string | null) => {
        if (transcript) h.chosen[media] = transcript
        else delete h.chosen[media]
      },
    }),
  },
}))
vi.mock('../lib/workspace/workspacePath', () => ({
  resolveWorkspacePath: (_ws: string, p: string) => {
    const abs = p.startsWith('/') ? p : `/ws/${p}`
    return abs.startsWith('/ws/') && !abs.includes('..') ? abs : null
  },
}))

import { chooseTranscript, clearChosenTranscript, onTranscriptChange, resolveTranscript, type TranscriptResolveDeps } from './transcriptResolve'

const VTT = (speaker: string) => `WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n${speaker}: one\n\n00:00:03.000 --> 00:00:04.000\n${speaker}: two\n\n00:00:05.000 --> 00:00:06.000\n${speaker}: three\n`

function fakeFs(files: Record<string, string>, docx: Record<string, string> = {}): TranscriptResolveDeps {
  return {
    readText: vi.fn(async (_ws, path) => { if (path in files) return files[path]; throw new Error('ENOENT') }),
    readBinary: vi.fn(async (_ws, path) => { if (path in docx) return new TextEncoder().encode(path).buffer as ArrayBuffer; throw new Error('ENOENT') }),
    listFolder: vi.fn(async (_ws, dir) => [...Object.keys(files), ...Object.keys(docx)].filter(p => p.slice(0, p.lastIndexOf('/')) === dir).map(p => p.slice(p.lastIndexOf('/') + 1))),
    exists: vi.fn(async (_ws, path) => path in files || path in docx),
    extractDocx: vi.fn(async (bytes: ArrayBuffer) => docx[new TextDecoder().decode(bytes)]),
  }
}

beforeEach(() => { h.chosen = {} })

describe('DOCX (REQ-012 via the caller)', () => {
  it('T-U-026 a .docx transcript goes through mammoth raw text into docx-text cues without lines', async () => {
    const fs = fakeFs({ '/ws/rec/call.mp4': '' }, { '/ws/rec/call.docx': 'Sam  00:00:01\nhello\nDana  00:00:03\nhi\nSam  00:00:05\nbye' })
    const result = await resolveTranscript('ws', '/ws/rec/call.mp4', null, fs)
    expect(fs.extractDocx).toHaveBeenCalledTimes(1)
    expect(result.ok && result.transcript).toStrictEqual(expect.objectContaining({ path: '/ws/rec/call.docx', format: 'docx-text', chosen: false }))
    expect(result.ok && result.transcript.cues.map(c => [c.speaker, c.text, c.line])).toStrictEqual([['Sam', 'hello', undefined], ['Dana', 'hi', undefined], ['Sam', 'bye', undefined]])
  })
})

describe('chosen transcripts (REQ-015)', () => {
  const files = { '/ws/rec/call.mp4': '', '/ws/rec/call.vtt': VTT('Auto'), '/ws/notes/mine.vtt': VTT('User'), '/ws/notes/agent.srt': VTT('Agent').replace('WEBVTT\n\n', '').replace(/\./g, ','), '/ws/notes/summary.md': 'Just a summary.' }

  it('T-U-033 a chosen transcript beats the automatic match and skips coverage', async () => {
    const fs = fakeFs(files)
    // Six seconds of cues don't cover an hour: the automatic match fails coverage…
    await expect(resolveTranscript('ws', '/ws/rec/call.mp4', 3600, fs)).resolves.toStrictEqual({ ok: false, candidates: [{ path: '/ws/rec/call.vtt', reason: 'failed-coverage' }] })
    // …while a chosen file is used regardless.
    h.chosen['/ws/rec/call.mp4'] = '/ws/notes/mine.vtt'
    const result = await resolveTranscript('ws', '/ws/rec/call.mp4', 3600, fs)
    expect(result.ok && [result.transcript.path, result.transcript.chosen, result.transcript.cues[0].speaker]).toStrictEqual(['/ws/notes/mine.vtt', true, 'User'])
  })

  it('T-U-033 an agent choice replaces a user choice and vice versa, and listeners hear each change', async () => {
    const fs = fakeFs(files)
    const heard = vi.fn()
    const stop = onTranscriptChange(heard)
    await expect(chooseTranscript('ws', '/ws/rec/call.mp4', 'notes/mine.vtt', fs)).resolves.toStrictEqual({ ok: true, transcript: expect.objectContaining({ path: '/ws/notes/mine.vtt', chosen: true }) })
    await expect(chooseTranscript('ws', '/ws/rec/call.mp4', '/ws/notes/agent.srt', fs)).resolves.toStrictEqual({ ok: true, transcript: expect.objectContaining({ path: '/ws/notes/agent.srt', format: 'srt' }) })
    expect(h.chosen['/ws/rec/call.mp4']).toBe('/ws/notes/agent.srt')
    await chooseTranscript('ws', '/ws/rec/call.mp4', 'notes/mine.vtt', fs)
    expect(h.chosen['/ws/rec/call.mp4']).toBe('/ws/notes/mine.vtt')
    expect(heard).toHaveBeenCalledTimes(3)
    stop()
  })

  it('T-U-033 Use automatic match removes the choice and matching runs again', async () => {
    const fs = fakeFs(files)
    h.chosen['/ws/rec/call.mp4'] = '/ws/notes/mine.vtt'
    clearChosenTranscript('ws', '/ws/rec/call.mp4')
    expect(h.chosen).toStrictEqual({})
    const result = await resolveTranscript('ws', '/ws/rec/call.mp4', null, fs)
    expect(result.ok && result.transcript.path).toBe('/ws/rec/call.vtt')
  })

  it('T-U-033 a chosen file that no longer exists drops the entry and falls back to matching', async () => {
    const fs = fakeFs(files)
    h.chosen['/ws/rec/call.mp4'] = '/ws/notes/deleted.vtt'
    const result = await resolveTranscript('ws', '/ws/rec/call.mp4', null, fs)
    expect(h.chosen).toStrictEqual({})
    expect(result.ok && result.transcript.path).toBe('/ws/rec/call.vtt')
  })

  it('T-U-033 a path outside the workspace and an unparseable file are refused, and nothing changes', async () => {
    const fs = fakeFs(files)
    h.chosen['/ws/rec/call.mp4'] = '/ws/notes/mine.vtt'
    await expect(chooseTranscript('ws', '/ws/rec/call.mp4', '../elsewhere/x.vtt', fs)).resolves.toStrictEqual({ ok: false, reason: 'outside-workspace' })
    await expect(chooseTranscript('ws', '/ws/rec/call.mp4', '/other/x.vtt', fs)).resolves.toStrictEqual({ ok: false, reason: 'outside-workspace' })
    await expect(chooseTranscript('ws', '/ws/rec/call.mp4', 'notes/summary.md', fs)).resolves.toStrictEqual({ ok: false, reason: 'not-transcript' })
    await expect(chooseTranscript('ws', '/ws/rec/call.mp4', 'notes/missing.vtt', fs)).resolves.toStrictEqual({ ok: false, reason: 'unreadable' })
    await expect(chooseTranscript('ws', '/ws/rec/call.mp4', 'rec/call.mp4', fs)).resolves.toStrictEqual({ ok: false, reason: 'not-transcript' })
    expect(h.chosen).toStrictEqual({ '/ws/rec/call.mp4': '/ws/notes/mine.vtt' })
  })

  it('T-U-033 no transcript at all gives the candidates and why each was refused', async () => {
    const fs = fakeFs({ '/ws/a/x.mp4': '', '/ws/a/y.mp4': '', '/ws/a/notes.vtt': VTT('Sam') })
    await expect(resolveTranscript('ws', '/ws/a/x.mp4', null, fs)).resolves.toStrictEqual({ ok: false, candidates: [{ path: '/ws/a/notes.vtt', reason: 'ambiguous' }] })
  })
})
