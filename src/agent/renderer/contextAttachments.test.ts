// T-U-051 (REQ-035 AC3–6) — chip identity and the token ↔ chip sync rules,
// plus the HTML-flavor reader the paste handler uses.
// Test Plans: context-service §4.2.4, video-support §4.7.1
/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, test } from 'vitest'
import { buildContextHtml, buildContextToken, type ContextEnvelope } from '../../shared/contextCapture'
import {
  attachPasted,
  attachedForSend,
  attachmentKey,
  composerContextChips,
  contextPayloadsFromPaste,
  detachAttachment,
  readContextPayloadsFromHtml,
  syncAttachmentsToDraft,
} from './contextAttachments'

function card(id: string, label: string, capturedAt = '2026-09-22T10:00:00.000Z'): ContextEnvelope {
  return {
    capturedAt,
    path: [{ kind: 'workspace', id: 'ws', label: 'Cate' }, { kind: 'board', id: 'b', label: 'Plan' }, { kind: 'card', id, label, detail: { truncated: false } }],
    rendering: { windowId: 1, panel: { id: 'p-1', type: 'kanban' }, location: null },
  }
}

const a = card('k-1', 'Alpha')
const b = card('k-2', 'Beta')
const tokenA = buildContextToken(a)
const tokenB = buildContextToken(b)

describe('contextAttachments', () => {
  it('T-U-051 identity is capturedAt + ref: the same capture twice is one chip, two captures are two chips in paste order', () => {
    expect(attachmentKey(a)).toBe('2026-09-22T10:00:00.000Z|card:k-1')
    const once = attachPasted([], [a])
    const twice = attachPasted(once, [a])
    expect(twice).toHaveLength(1)
    const draft = `${tokenA} and again ${tokenA}`
    expect(composerContextChips(draft, twice)).toHaveLength(1)
    const both = attachPasted(attachPasted([], [b]), [a])
    expect(both.map((attachment) => attachment.key)).toStrictEqual([attachmentKey(b), attachmentKey(a)])
    const chips = composerContextChips(`${tokenB} ${tokenA}`, both)
    expect(chips.map((chip) => chip.attached && chip.label)).toStrictEqual(['Beta', 'Alpha'])
    expect(chips[0]).toMatchObject({ attached: true, kind: 'card', panelType: 'kanban' })
    // The same focus captured at a different time is a different capture.
    const later = card('k-1', 'Alpha', '2026-09-22T10:05:00.000Z')
    expect(attachPasted(once, [later])).toHaveLength(2)
  })

  it('T-U-051 deleting all of a capture\'s tokens drops its chip; removing the chip keeps the token but detaches the payload', () => {
    const attachments = attachPasted([], [a, b])
    expect(composerContextChips(`${tokenA} ${tokenB}`, attachments)).toHaveLength(2)
    // One of A's two tokens deleted: still attached.
    expect(composerContextChips(`${tokenA} ${tokenB}`, attachments).filter((chip) => chip.attached)).toHaveLength(2)
    // All of A's tokens deleted: A's chip is gone and A no longer travels.
    const withoutA = `see ${tokenB}`
    expect(composerContextChips(withoutA, attachments).map((chip) => chip.key)).toStrictEqual([attachmentKey(b)])
    expect(syncAttachmentsToDraft(withoutA, attachments).map((attachment) => attachment.key)).toStrictEqual([attachmentKey(b)])
    expect(attachedForSend(withoutA, attachments)).toStrictEqual([b])
    // Removing A's chip: the token text is still in the draft, shown as unattached.
    const detached = detachAttachment(attachments, attachmentKey(a))
    const chips = composerContextChips(`${tokenA} ${tokenB}`, detached)
    expect(chips).toStrictEqual([
      expect.objectContaining({ attached: true, label: 'Beta' }),
      { key: `text:${tokenA}`, attached: false, kind: 'card', label: 'Alpha', token: tokenA },
    ])
    expect(attachedForSend(`${tokenA} ${tokenB}`, detached)).toStrictEqual([b])
  })

  it('T-U-051 a token with no attachment (typed, plain-text pasted or restored) is marked unattached, once per distinct token', () => {
    const typed = `@context[cursor "voice.md L1"] then @context[cursor "voice.md L1"] and @context[card:k-9 "Nine"]`
    const chips = composerContextChips(typed, [])
    expect(chips).toStrictEqual([
      { key: 'text:@context[cursor "voice.md L1"]', attached: false, kind: 'cursor', label: 'voice.md L1', token: '@context[cursor "voice.md L1"]' },
      { key: 'text:@context[card:k-9 "Nine"]', attached: false, kind: 'card', label: 'Nine', token: '@context[card:k-9 "Nine"]' },
    ])
    expect(attachedForSend(typed, [])).toStrictEqual([])
    // Text the pattern matches but that is not one of §7.4's two forms is not
    // a token: no chip, as the thread renders no pill for it.
    expect(composerContextChips('@context[nonsense]', [])).toStrictEqual([])
    expect(composerContextChips('@context[card:k-9 "Nine"] and @context[nonsense]', [])).toStrictEqual([
      { key: 'text:@context[card:k-9 "Nine"]', attached: false, kind: 'card', label: 'Nine', token: '@context[card:k-9 "Nine"]' },
    ])
  })

  it('reads every decodable payload from the HTML flavor and ignores HTML without one or with an undecodable one (AC6)', () => {
    const html = `<meta charset="utf-8">${buildContextHtml(a)} and ${buildContextHtml(b)}`
    expect(readContextPayloadsFromHtml(html)).toStrictEqual([a, b])
    expect(readContextPayloadsFromHtml('<p>plain rich text</p>')).toStrictEqual([])
    expect(readContextPayloadsFromHtml('')).toStrictEqual([])
    expect(readContextPayloadsFromHtml(`<span data-cate-context="!!!">@context[card:k-1 "Alpha"]</span>`)).toStrictEqual([])
    expect(readContextPayloadsFromHtml(`<span data-cate-context="${btoa('{"a":1}')}">x</span>${buildContextHtml(b)}`)).toStrictEqual([b])
    // DOMParser runs no scripts: a script tag in the flavor is inert.
    expect(readContextPayloadsFromHtml(`<script>globalThis.__pwned = true</script>${buildContextHtml(a)}`)).toStrictEqual([a])
    expect((globalThis as { __pwned?: boolean }).__pwned).toBeUndefined()
    expect(contextPayloadsFromPaste({ getData: (type: string) => (type === 'text/html' ? html : '') })).toStrictEqual([a, b])
    expect(contextPayloadsFromPaste({ getData: () => { throw new Error('denied') } })).toStrictEqual([])
    expect(contextPayloadsFromPaste(null)).toStrictEqual([])
  })
})

// Video Support Test Plan §4.7 (REQ-029 AC5).
test('T-I-028 a moment chip\'s kind reads video or audio (shown uppercase), never moment', () => {
  const video: ContextEnvelope = { capturedAt: '2026-11-16T10:00:00.000Z', path: [{ kind: 'workspace', id: 'ws', label: 'ws' }, ...[{ kind: 'file', id: '/ws/rec/colors.mp4', label: 'colors.mp4' }, { kind: 'moment', id: null, label: '0:03', detail: { truncated: false, text: 'Dana: Yellow means the export button broke', media: 'video', time: 3.2, timeLabel: '0:03', playing: false, duration: 6, transcript: { path: 'rec/colors.vtt', format: 'vtt', line: 16, cueIndex: 3, cueStart: 3, chosen: false } } }] as ContextEnvelope['path']], rendering: { windowId: 1, panel: { id: 'p-1', type: 'document' }, location: null } }
  const audio: ContextEnvelope = { ...video, capturedAt: '2026-11-16T10:00:01.000Z', path: [video.path[0], { kind: 'file', id: '/ws/a.m4a', label: 'a.m4a' }, { kind: 'moment', id: null, label: '0:01', detail: { truncated: false, media: 'audio' } }] }
  const both = attachPasted([], [video, audio])
  const chips = composerContextChips(`${buildContextToken(video)} ${buildContextToken(audio)}`, both)
  expect(chips.map(chip => [chip.kind, chip.label])).toStrictEqual([['video', 'colors.mp4 at 0:03'], ['audio', 'a.m4a at 0:01']])
})
