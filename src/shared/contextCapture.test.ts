import { BRAND } from './brand'
import { describe, expect, it } from 'vitest'
import {
  blockForToken,
  buildContextBlock,
  buildContextHtml,
  buildContextToken,
  CONTEXT_TOKEN_PATTERN,
  contextRef,
  contextTokensIn,
  decodeContextPayload,
  displayLabelFor,
  encodeContextPayload,
  encodePromptedText,
  framingLine,
  isContextEnvelope,
  parseContextToken,
  parsePromptedText,
  stripContextBlocks,
  tokenLabel,
  type ContextEnvelope,
  type ContextLevel,
} from './contextCapture'

const AT = '2026-09-21T10:00:00.000Z'

function envelope(levels: ContextLevel[]): ContextEnvelope {
  return {
    capturedAt: AT,
    path: [{ kind: 'workspace', id: 'ws', label: 'Cate' }, ...levels],
    rendering: { windowId: 1, panel: null, location: null },
  }
}

describe('framing lines (REQ-029 AC3, REQ-030 AC4, §7.4)', () => {
  it('T-U-046 produces the exact last/pasted and live forms', () => {
    const last = `Context: what the user had selected in ${BRAND.name} when they pressed the capture key (captured ${AT}). Format: ${BRAND.name} context capture. For the latest capture run \`cooperate context\`; for what is selected right now run \`cooperate context --live\`.`
    expect(framingLine('last', AT)).toBe(last)
    expect(framingLine('pasted', AT)).toBe(last)
    expect(framingLine('live', AT)).toBe(
      `Context: what the user had selected in ${BRAND.name} when this command ran (captured ${AT}). Format: ${BRAND.name} context capture. For the latest hotkey capture run \`cooperate context\`.`,
    )
    expect(framingLine('last', AT)).not.toContain('\n')
  })
})

describe('display labels and tokens (§7.4)', () => {
  it('uses the focus label for resources and compact positions for positional leaves', () => {
    expect(displayLabelFor(envelope([{ kind: 'board', id: 'b', label: 'Plan' }, { kind: 'card', id: 'k-73', label: 'Wire PTT turn boundary' }]))).toBe('Wire PTT turn boundary')
    expect(displayLabelFor(envelope([
      { kind: 'file', id: '/a/voice.md', label: 'voice.md' },
      { kind: 'heading', id: null, label: 'Intro', level: 2 },
      { kind: 'selection', id: null, label: 'L142:C8–L148:C22', range: { startLine: 142, startColumn: 8, endLine: 148, endColumn: 22 } },
    ]))).toBe('voice.md L142–148')
    expect(displayLabelFor(envelope([
      { kind: 'file', id: '/a/voice.md', label: 'voice.md' },
      { kind: 'selection', id: null, label: 'L3:C1–L3:C9', range: { startLine: 3, startColumn: 1, endLine: 3, endColumn: 9 } },
    ]))).toBe('voice.md L3')
    expect(displayLabelFor(envelope([
      { kind: 'file', id: '/a/voice.md', label: 'voice.md' },
      { kind: 'selection', id: null, label: '(rendered selection)', range: null, rangeUnavailable: 'preview' },
    ]))).toBe('voice.md selection')
    expect(displayLabelFor(envelope([
      { kind: 'terminal', id: 'p-5', label: 'zsh — cate' },
      { kind: 'selection', id: null, label: '(buffer selection)' },
    ]))).toBe('zsh — cate selection')
    expect(displayLabelFor(envelope([
      { kind: 'file', id: '/a/token.ts', label: 'token.ts' },
      { kind: 'cursor', id: null, label: 'L142:C8', position: { line: 142, column: 8 } },
    ]))).toBe('token.ts L142')
    expect(displayLabelFor(envelope([
      { kind: 'file', id: '/a/contract.pdf', label: 'contract.pdf' },
      { kind: 'page', id: null, label: 'p. 7', detail: { truncated: false, page: 7 } },
    ]))).toBe('contract.pdf p. 7')
    expect(displayLabelFor(envelope([
      { kind: 'session', id: 'c', label: 'Coding — voice POC' },
      { kind: 'message', id: 'm', label: 'assistant, 14:03' },
    ]))).toBe('Coding — voice POC · assistant, 14:03')
    expect(displayLabelFor(envelope([
      { kind: 'board', id: 'b', label: 'Plan' },
      { kind: 'card', id: 'k', label: 'Fix auth timeout' },
      { kind: 'comment', id: null, label: 'alex · 2026-09-21 09:12', author: 'alex' },
    ]))).toBe('Fix auth timeout · comment by alex')
    // A browser page names a resource itself, so its label stands.
    expect(displayLabelFor(envelope([{ kind: 'page', id: 'https://example.com', label: 'Example Domain', detail: { truncated: false, url: 'https://example.com' } }]))).toBe('Example Domain')
  })

  it('builds the token with and without an id, sanitised and cut at 60', () => {
    expect(buildContextToken(envelope([{ kind: 'board', id: 'b', label: 'Plan' }, { kind: 'card', id: 'k-73', label: 'Wire PTT turn boundary' }])))
      .toBe('@context[card:k-73 "Wire PTT turn boundary"]')
    expect(buildContextToken(envelope([{ kind: 'file', id: '/a/voice.md', label: 'voice.md' }, { kind: 'cursor', id: null, label: 'L1:C1', position: { line: 1, column: 1 } }])))
      .toBe('@context[cursor "voice.md L1"]')
    expect(tokenLabel('say "hi"] now\nplease')).toBe("say 'hi') now please")
    expect(tokenLabel('x'.repeat(80))).toHaveLength(60)
    const token = buildContextToken(envelope([{ kind: 'card', id: 'k', label: 'quote "a" [b]' }]))
    expect(token.match(CONTEXT_TOKEN_PATTERN)).toStrictEqual([token])
  })
})

describe(isContextEnvelope, () => {
  it('accepts a well-formed envelope and rejects malformed ones', () => {
    expect(isContextEnvelope(envelope([{ kind: 'board', id: 'b', label: 'Plan' }]))).toBe(true)
    expect(isContextEnvelope(null)).toBe(false)
    expect(isContextEnvelope({ capturedAt: AT, path: [], rendering: {} })).toBe(false)
    expect(isContextEnvelope({ capturedAt: AT, path: [{ kind: 'card', id: 'k', label: 'x' }], rendering: {} })).toBe(false)
    expect(isContextEnvelope({ capturedAt: AT, path: [{ kind: 'workspace', id: 'w', label: '' }], rendering: {} })).toBe(false)
  })
})

// -----------------------------------------------------------------------------
// Phase 7.2 — HTML flavor, token builder/recogniser, block encoder and parser
// -----------------------------------------------------------------------------

const card = envelope([{ kind: 'board', id: 'b', label: 'Plan' }, { kind: 'card', id: 'k-73', label: 'Wire PTT turn boundary', detail: { truncated: false } }])
const nonAscii = envelope([{ kind: 'file', id: '/a/café.md', label: 'café.md' }, { kind: 'heading', id: null, label: '日本語 見出し 🚀', level: 2, detail: { truncated: false, text: 'naïve — “quotes” 🎉' } }])

describe('HTML flavor (REQ-033 AC3–4)', () => {
  it('T-U-049 round-trips é, CJK and an emoji through base64 → bytes → TextDecoder; a plain atob string decode differs', () => {
    const encoded = encodeContextPayload(nonAscii)
    expect(encoded).toMatch(/^[A-Za-z0-9+/]+=*$/)
    expect(decodeContextPayload(encoded)).toStrictEqual(nonAscii)
    // The POC finding: atob alone yields latin-1 code units, not the JSON.
    expect(atob(encoded)).not.toBe(JSON.stringify(nonAscii))
    expect(() => JSON.parse(atob(encoded))).not.toThrow()
    expect(JSON.parse(atob(encoded))).not.toStrictEqual(nonAscii)
    // Decoding rejects anything that is not a base64 UTF-8 envelope.
    expect(decodeContextPayload('not base64!')).toBeNull()
    expect(decodeContextPayload(btoa('{"capturedAt":"x"}'))).toBeNull()
    expect(decodeContextPayload(btoa('nonsense'))).toBeNull()
  })

  it('builds a single span carrying the attribute and the escaped token', () => {
    const html = buildContextHtml(card)
    expect(html).toBe(`<span data-cate-context="${encodeContextPayload(card)}">@context[card:k-73 &quot;Wire PTT turn boundary&quot;]</span>`)
    expect(html.match(/<span/g)).toHaveLength(1)
  })
})

describe('token builder and recogniser (REQ-035, §7.4)', () => {
  it('T-U-050 builds every display-label row, sanitises, cuts at 60 code points, and the pattern matches each built token', () => {
    const tokens = [
      [envelope([{ kind: 'file', id: '/a/voice.md', label: 'voice.md' }, { kind: 'selection', id: null, label: 'L142:C8–L148:C22', range: { startLine: 142, startColumn: 8, endLine: 148, endColumn: 22 } }]), '@context[selection "voice.md L142–148"]'],
      [envelope([{ kind: 'file', id: '/a/voice.md', label: 'voice.md' }, { kind: 'selection', id: null, label: 'selection', range: null }]), '@context[selection "voice.md selection"]'],
      [envelope([{ kind: 'terminal', id: 'p-9', label: 'zsh — cate' }, { kind: 'selection', id: null, label: 'selection' }]), '@context[selection "zsh — cate selection"]'],
      [envelope([{ kind: 'file', id: '/a/token.ts', label: 'token.ts' }, { kind: 'cursor', id: null, label: 'L142:C3', position: { line: 142, column: 3 } }]), '@context[cursor "token.ts L142"]'],
      [envelope([{ kind: 'file', id: '/a/contract.pdf', label: 'contract.pdf' }, { kind: 'page', id: null, label: 'p. 7', detail: { truncated: false, page: 7 } }]), '@context[page "contract.pdf p. 7"]'],
      [envelope([{ kind: 'session', id: 'c', label: 'Coding — voice POC' }, { kind: 'message', id: 'm-1', label: 'assistant, 14:03' }]), '@context[message:m-1 "Coding — voice POC · assistant, 14:03"]'],
      [envelope([{ kind: 'board', id: 'b', label: 'Plan' }, { kind: 'card', id: 'k', label: 'Fix auth timeout' }, { kind: 'comment', id: null, label: 'alex · 09:12', author: 'alex' }]), '@context[comment "Fix auth timeout · comment by alex"]'],
      // REQ-039 consequences for §7.4: a page names itself by URL; a page selection is `selection:null`.
      [envelope([{ kind: 'page', id: 'https://example.com/docs?q=1', label: 'Example Domain', detail: { truncated: false, url: 'https://example.com/docs?q=1' } }]), '@context[page:https://example.com/docs?q=1 "Example Domain"]'],
      [envelope([{ kind: 'page', id: 'https://example.com/docs', label: 'Example Domain' }, { kind: 'selection', id: null, label: '(page selection)', range: null, rangeUnavailable: 'browser page: no source range' }]), '@context[selection "Example Domain selection"]'],
      [card, '@context[card:k-73 "Wire PTT turn boundary"]'],
    ] as const
    for (const [env, expected] of tokens) {
      const token = buildContextToken(env)
      expect(token).toBe(expected)
      expect(token.match(CONTEXT_TOKEN_PATTERN)).toStrictEqual([token])
      const parsed = parseContextToken(token)
      expect(parsed?.ref).toBe(contextRef(env))
      expect(parsed?.label).toBe(tokenLabel(displayLabelFor(env)))
    }
    // Sanitisation: `"`→`'`, `]`→`)`, every line-break form → space.
    expect(tokenLabel('say "hi"] now\r\nplease\rand\nagain')).toBe("say 'hi') now please and again")
    // 60 code points, never a split surrogate pair.
    const emoji = '🚀'.repeat(70)
    expect(Array.from(tokenLabel(emoji))).toHaveLength(60)
    expect(tokenLabel(emoji).endsWith('🚀')).toBe(true)
    // An id holding `]`, `"` or a newline cannot break the pattern (Phase 7.1 reminder).
    const hostile = envelope([{ kind: 'file', id: '/a/we]ird\n"name".md', label: 'x' }])
    const hostileToken = buildContextToken(hostile)
    expect(hostileToken).toBe(`@context[file:/a/we)ird 'name'.md "x"]`)
    expect(hostileToken.match(CONTEXT_TOKEN_PATTERN)).toStrictEqual([hostileToken])
    expect(parseContextToken(hostileToken)?.ref).toBe(contextRef(hostile))
  })

  it('parses tokens and rejects malformed ones; contextTokensIn keeps order and offsets', () => {
    expect(parseContextToken('@context[card:k-73 "Wire"]')).toStrictEqual({ kind: 'card', id: 'k-73', label: 'Wire', ref: 'card:k-73' })
    expect(parseContextToken('@context[cursor "voice.md L1"]')).toStrictEqual({ kind: 'cursor', id: null, label: 'voice.md L1', ref: 'cursor:null' })
    expect(parseContextToken('@context[file:/Users/me/My Docs/a.md "a.md L1"]')).toStrictEqual({ kind: 'file', id: '/Users/me/My Docs/a.md', label: 'a.md L1', ref: 'file:/Users/me/My Docs/a.md' })
    expect(parseContextToken('@context[card:k-73]')).toBeNull()
    expect(parseContextToken('@context[thing:k "x"]')).toBeNull()
    expect(parseContextToken('@context[card: "x"]')).toBeNull()
    const text = 'see @context[card:k-1 "A"] and @context[card:k-2 "B"] plus @context[bogus]'
    const found = contextTokensIn(text)
    expect(found.map((entry) => entry.token)).toStrictEqual(['@context[card:k-1 "A"]', '@context[card:k-2 "B"]', '@context[bogus]'])
    expect(found[1].index).toBe(text.indexOf('@context[card:k-2'))
    expect(found[2].parsed).toBeNull()
  })
})

describe('block encoder (REQ-036, §7.4)', () => {
  it('T-U-052 typed text first, then one block per capture in order, each with ref, capturedAt, the pasted framing line and the JSON; no captures → the typed text alone', () => {
    const typed = 'Look at @context[card:k-73 "Wire PTT turn boundary"] and @context[heading "café.md 日本語 見出し 🚀"]'
    const prompted = encodePromptedText(typed, [card, nonAscii])
    const expectedBlock = (env: ContextEnvelope): string => [
      `<cate-context ref="${contextRef(env)}" capturedAt="${AT}">`,
      framingLine('pasted', AT),
      JSON.stringify(env),
      '</cate-context>',
    ].join('\n')
    expect(prompted).toBe(`${typed}\n\n${expectedBlock(card)}\n\n${expectedBlock(nonAscii)}`)
    expect(buildContextBlock(card).split('\n')).toHaveLength(4)
    expect(encodePromptedText(typed, [])).toBe(typed)
    // A token-only message still sends: it is text.
    expect(encodePromptedText('@context[card:k-73 "Wire PTT turn boundary"]', [card]).startsWith('@context[card:k-73')).toBe(true)
  })
})

describe('block parser (REQ-037, REQ-038, §7.4)', () => {
  const typed = 'Look at @context[card:k-73 "Wire PTT turn boundary"] please'

  it('T-U-053 recognises trailing blocks only; mid-message or non-envelope blocks stay as typed; tokens match blocks by ref, and by label for null ids', () => {
    const prompted = encodePromptedText(typed, [card, nonAscii])
    const parsed = parsePromptedText(prompted)
    expect(parsed.typed).toBe(typed)
    expect(parsed.blocks.map((block) => block.ref)).toStrictEqual([contextRef(card), contextRef(nonAscii)])
    expect(parsed.blocks[0]).toStrictEqual({ ref: 'card:k-73', capturedAt: AT, envelope: card })
    expect(parsed.blocks[1].envelope).toStrictEqual(nonAscii)
    expect(stripContextBlocks(prompted)).toBe(typed)

    // Mid-message: a block followed by more typed text is not trailing.
    const mid = `${buildContextBlock(card)}\n\nand then more text`
    expect(parsePromptedText(mid)).toStrictEqual({ typed: mid, blocks: [] })
    // Not on its own paragraph: text runs straight into the header line.
    const glued = `${typed}\n${buildContextBlock(card)}`
    expect(parsePromptedText(glued)).toStrictEqual({ typed: glued, blocks: [] })
    // Body does not parse as an envelope.
    const bogus = `${typed}\n\n<cate-context ref="card:k-73" capturedAt="${AT}">\n${framingLine('pasted', AT)}\n{"not":"an envelope"}\n</cate-context>`
    expect(parsePromptedText(bogus)).toStrictEqual({ typed: bogus, blocks: [] })
    // A valid trailing block after a bogus one: only the valid one is stripped.
    const mixed = `${bogus}\n\n${buildContextBlock(card)}`
    expect(parsePromptedText(mixed)).toStrictEqual({ typed: bogus, blocks: [{ ref: 'card:k-73', capturedAt: AT, envelope: card }] })
    // Trailing whitespace after the last block is tolerated; no block → text unchanged.
    expect(parsePromptedText(`${prompted}\n\n  `).blocks).toHaveLength(2)
    expect(parsePromptedText('plain text\n\n')).toStrictEqual({ typed: 'plain text\n\n', blocks: [] })
    expect(parsePromptedText('')).toStrictEqual({ typed: '', blocks: [] })

    // Token ↔ block matching.
    const blocks = parsed.blocks
    expect(blockForToken(parseContextToken('@context[card:k-73 "anything"]')!, blocks)?.envelope).toStrictEqual(card)
    expect(blockForToken(parseContextToken('@context[card:k-74 "Wire PTT turn boundary"]')!, blocks)).toBeNull()
    // Null id: the ref matches and the label must equal the recomputed display label.
    expect(blockForToken(parseContextToken(buildContextToken(nonAscii))!, blocks)?.envelope).toStrictEqual(nonAscii)
    expect(blockForToken(parseContextToken('@context[heading "some other heading"]')!, blocks)).toBeNull()
  })
})

// Video Support Test Plan §4.7 (REQ-029 AC1, AC5).
describe('moment level (Video Support)', () => {
  const moment = envelope([{ kind: 'file', id: '/ws/rec/colors.mp4', label: 'colors.mp4' }, { kind: 'moment', id: null, label: '0:03', detail: { truncated: false, text: 'Dana: Yellow means the export button broke', media: 'video', time: 3.2, timeLabel: '0:03', playing: false, duration: 6, transcript: { path: 'rec/colors.vtt', format: 'vtt', line: 16, cueIndex: 3, cueStart: 3, chosen: false } } }])
  it('T-U-053 a moment is a known kind: tokens parse and envelopes validate; the label is `<file> at <time>`', () => {
    expect(isContextEnvelope(moment)).toBe(true)
    expect(displayLabelFor(moment)).toBe('colors.mp4 at 0:03')
    const token = buildContextToken(moment)
    expect(token).toBe('@context[moment "colors.mp4 at 0:03"]')
    expect(parseContextToken(token)).toStrictEqual(expect.objectContaining({ kind: 'moment', id: null, label: 'colors.mp4 at 0:03' }))
  })

  it('T-U-053 the chip kind reads video or audio, never moment', async () => {
    const { contextKindText } = await import('./contextCapture')
    expect(contextKindText('moment', moment)).toBe('video')
    const audio = envelope([{ kind: 'file', id: '/ws/a.m4a', label: 'a.m4a' }, { kind: 'moment', id: null, label: '0:01', detail: { truncated: false, media: 'audio' } }])
    expect(contextKindText('moment', audio)).toBe('audio')
    expect(contextKindText('card', moment)).toBe('card')
  })
})
