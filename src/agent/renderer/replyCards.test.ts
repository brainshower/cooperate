import { describe, expect, it } from 'vitest'
import { encodeReplies, normalizeQuote, sourceLabel, splitQuoteBlocks, type ReplyCard } from './replyCards'
import type { ContextEnvelope, ContextLevel } from '../../shared/contextCapture'
import type { PanelType } from '../../shared/types'

const card = (quote: string, reply: string): ReplyCard => ({ id: quote, quote, sourceMessageId: 'm1', reply })

describe(encodeReplies, () => {
  it('writes each card as a quote then its answer, then the typed prompt', () => {
    expect(encodeReplies([card('large files', 'How large?'), card('line one\nline two', 'No')], 'Start with the parser.'))
      .toBe('> large files\n\nHow large?\n\n> line one\n> line two\n\nNo\n\n---\n\n## General comments\n\nStart with the parser.')
  })

  it('keeps a card with no answer and sends cards without a typed prompt', () => {
    expect(encodeReplies([card('just this', '')], ' \n ')).toBe('> just this')
  })

  it('returns the typed prompt alone when there are no cards', () => {
    expect(encodeReplies([], '  hello ')).toBe('hello')
    expect(encodeReplies([card(' ', ' ')], 'hello')).toBe('hello')
  })
})

describe(splitQuoteBlocks, () => {
  it('numbers quote blocks and keeps the text between them', () => {
    expect(splitQuoteBlocks('> a\n> b\n\nreply one\n\n> c\n\nreply two')).toStrictEqual([
      { kind: 'quote', text: 'a\nb', index: 1 },
      { kind: 'text', text: 'reply one' },
      { kind: 'quote', text: 'c', index: 2 },
      { kind: 'text', text: 'reply two' },
    ])
  })

  it('leaves a message without quotes as one text segment', () => {
    expect(splitQuoteBlocks('plain\nmessage')).toStrictEqual([{ kind: 'text', text: 'plain\nmessage' }])
  })

  it('round-trips what encodeReplies writes', () => {
    const segments = splitQuoteBlocks(encodeReplies([card('x\ny', 'r')], 't'))
    expect(segments).toStrictEqual([
      { kind: 'quote', text: 'x\ny', index: 1 },
      { kind: 'text', text: 'r' },
      { kind: 'generalComments' },
      { kind: 'text', text: 't' },
    ])
  })
})

describe(normalizeQuote, () => {
  it('collapses whitespace', () => {
    expect(normalizeQuote('  a \n  b\tc ')).toBe('a b c')
  })
})

describe('pasted sources', () => {
  const source = {
    capturedAt: '2026-11-03T10:00:00.000Z',
    path: [{ kind: 'workspace' as const, id: 'ws', label: 'acme-site' }, { kind: 'board' as const, id: 'b-3', label: 'Import roadmap' },
      { kind: 'column' as const, id: 'doing', label: 'Doing' }, { kind: 'card' as const, id: 'c-142', label: 'CSV parser', detail: { truncated: false, text: 'stream in chunks' } }],
    rendering: { windowId: 1, panel: { id: 'p-1', type: 'kanban' as const }, location: null },
  }
  it('names the source under the quote with its token', () => {
    const sourced: ReplyCard = { id: 'a', quote: 'stream in chunks', sourceMessageId: null, source, reply: 'Use this.' }
    expect(encodeReplies([sourced], '')).toBe('> stream in chunks\n> — @context[card:c-142 "CSV parser"]\n\nUse this.')
  })
  it('sends the token alone when nothing was selected', () => {
    const sourced: ReplyCard = { id: 'a', quote: '', sourceMessageId: null, source, reply: 'Plan this.' }
    expect(encodeReplies([sourced], '')).toBe('@context[card:c-142 "CSV parser"]\n\nPlan this.')
  })
})

describe('quoteParts', () => {
  it('splits the source line off a sent quote', async () => {
    const { quoteParts } = await import('./replyCards')
    expect(quoteParts('Better reliability\n— @context[message:m3 "assistant"]')).toStrictEqual({ body: 'Better reliability', attribution: '@context[message:m3 "assistant"]' })
    expect(quoteParts('plain quote')).toStrictEqual({ body: 'plain quote', attribution: null })
  })
})

describe('sourceLabel matches the mock-up per window type', () => {
  const at = (type: PanelType, path: ContextLevel[]): ContextEnvelope => ({
    capturedAt: '2026-11-03T10:00:00.000Z',
    path: [{ kind: 'workspace', id: 'ws', label: 'acme-site' }, ...path],
    rendering: { windowId: 1, panel: { id: 'p-1', type }, location: null },
  })
  const board: ContextLevel[] = [{ kind: 'board', id: 'b', label: 'Import roadmap' }, { kind: 'column', id: 'c', label: 'Doing' }, { kind: 'card', id: 'k', label: 'CSV parser' }]
  it.each<[string, ContextEnvelope, string]>([
    ['board card', at('kanban', board), 'Import roadmap › Doing › CSV parser'],
    ['board comment', at('kanban', [...board, { kind: 'comment', id: null, label: 'Dana · 14:05', index: 0 }]), 'CSV parser › Comment by Dana · 14:05'],
    ['map node', at('map', [{ kind: 'map', id: 'm', label: 'Import design' }, { kind: 'node', id: 'a', label: 'Parsing' }, { kind: 'node', id: 'b', label: 'Streaming' }]), 'Import design › Parsing › Streaming'],
    ['browser', at('browser', [{ kind: 'page', id: 'u', label: 'Papa Parse docs', detail: { truncated: false, url: 'https://www.papaparse.com/docs/' } }]), 'Papa Parse docs · papaparse.com/docs'],
    ['editor', at('editor', [{ kind: 'file', id: 'src/csvImport.ts', label: 'csvImport.ts' }, { kind: 'symbol', id: null, label: 'parseRows' }, { kind: 'selection', id: null, label: 'L42', range: { startLine: 42, startColumn: 1, endLine: 44, endColumn: 2 } }]), 'csvImport.ts · lines 42–44 · parseRows'],
    ['terminal', at('terminal', [{ kind: 'terminal', id: 'p-1', label: 'npm test' }, { kind: 'selection', id: null, label: '(buffer selection)' }]), 'Terminal · npm test'],
    ['another Pi window', at('cateAgent', [{ kind: 'session', id: 's', label: 'Reviewer' }, { kind: 'message', id: 'm', label: 'assistant, 2:14 PM' }]), 'Pi · Reviewer › reply at 2:14 PM'],
    ['PDF page', at('document', [{ kind: 'file', id: 'Import Spec.pdf', label: 'Import Spec.pdf' }, { kind: 'page', id: null, label: 'p. 4', detail: { truncated: false, page: 4 } }]), 'Import Spec.pdf · page 4'],
    ['search', at('search', [{ kind: 'search', id: 'p-1', label: 'batch size', detail: { truncated: false, resultCount: 14 } }]), 'Search · "batch size" · 14 results'],
    ['nested canvas', at('canvas', [{ kind: 'canvas', id: 'p-1', label: 'Sketches' }]), 'Sketches'],
    ['T-U-055 video moment', at('document', [{ kind: 'file', id: '/ws/rec/colors.mp4', label: 'colors.mp4' }, { kind: 'moment', id: null, label: '0:03', detail: { truncated: false, text: 'Dana: Yellow means the export button broke', media: 'video', time: 3.2, timeLabel: '0:03', playing: false, duration: 6, transcript: { path: 'rec/colors.vtt', format: 'vtt', line: 16, cueIndex: 3, cueStart: 3, chosen: false } } }]), 'colors.mp4 · 0:03'],
  ])('%s', (_name, envelope, label) => expect(sourceLabel(envelope)).toBe(label))
})
