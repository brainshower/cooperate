// Assembler unit tests — node environment on purpose (REQ-007 AC4): a DOM
// dependency in the assembler would fail here before the structure test does.
// Test Plan: context-service §4.1.1, context-service §4.1.2, context-service §4.1.3, context-service §4.1.4, context-service §4.1.5, context-service §4.1.7, context-service §4.4.1
import { describe, expect, it } from 'vitest'
import { assemble, toPlain, truncateText } from './assemble'
import {
  CONTEXT_LEVEL_KINDS,
  DEFAULT_CAPTURE_CONFIG,
  type CaptureSnapshot,
  type ContextLevel,
  type ResolvedContribution,
} from '../../shared/contextCapture'

const NOW = '2026-09-21T10:00:00.000Z'
const config = DEFAULT_CAPTURE_CONFIG

function snapshot(overrides: Partial<CaptureSnapshot> = {}): CaptureSnapshot {
  return {
    workspaceId: 'ws-1',
    workspaceName: 'Cate',
    windowId: 7,
    panel: { id: 'p-1', type: 'kanban' },
    location: { type: 'canvas', canvasId: 'cv-1', canvasLabel: 'Canvas', canvasNodeId: 'n-1' },
    ...overrides,
  }
}

const contribution = (levels: ContextLevel[], extra: Partial<ResolvedContribution> = {}): ResolvedContribution =>
  ({ levels, ...extra })

/** One constructed contribution per surface (REQ-001 test fixtures). */
const SURFACES: Record<string, { snapshot: CaptureSnapshot; contribution: ResolvedContribution }> = {
  kanbanCard: {
    snapshot: snapshot(),
    contribution: contribution([
      { kind: 'board', id: 'b-1', label: 'Plan' },
      { kind: 'column', id: 'c-1', label: 'Doing' },
      { kind: 'card', id: 'k-73', label: 'Wire PTT', detail: { truncated: false, description: 'desc', assignee: null, updated_at: NOW }, relations: { blocks: [{ id: 'k-1', label: 'Other' }], waitsFor: [] } },
    ]),
  },
  kanbanComment: {
    snapshot: snapshot(),
    contribution: contribution([
      { kind: 'board', id: 'b-1', label: 'Plan' },
      { kind: 'column', id: 'c-1', label: 'Doing' },
      { kind: 'card', id: 'k-73', label: 'Wire PTT' },
      { kind: 'comment', id: null, label: 'alex · 2026-09-21 09:12', index: 3, author: 'alex', timestamp: NOW, detail: { truncated: false, text: 'hi' } },
    ]),
  },
  mapNode: {
    snapshot: snapshot({ panel: { id: 'p-2', type: 'map' } }),
    contribution: contribution([
      { kind: 'map', id: 'm-1', label: 'Roadmap' },
      { kind: 'node', id: 'n-1', label: 'Root' },
      { kind: 'node', id: 'n-2', label: 'Child', detail: { truncated: false, body: 'body' }, relations: { related: [{ id: 'n-9', label: 'Nine', note: null }] } },
    ]),
  },
  editorCursor: {
    snapshot: snapshot({ panel: { id: 'p-3', type: 'editor', mode: 'source' } }),
    contribution: contribution([
      { kind: 'file', id: '/abs/voice.md', label: 'voice.md' },
      { kind: 'heading', id: null, label: 'Intro', level: 2 },
      { kind: 'cursor', id: null, label: 'L4:C2', position: { line: 4, column: 2 }, detail: { truncated: false } },
    ]),
  },
  editorSelection: {
    snapshot: snapshot({ panel: { id: 'p-3', type: 'editor', mode: 'source' } }),
    contribution: contribution([
      { kind: 'file', id: '/abs/token.ts', label: 'token.ts' },
      { kind: 'symbol', id: null, label: 'parse' },
      { kind: 'selection', id: null, label: 'L1:C1–L2:C3', range: { startLine: 1, startColumn: 1, endLine: 2, endColumn: 3 }, detail: { truncated: false, text: 'abc' } },
    ]),
  },
  editorPreview: {
    snapshot: snapshot({ panel: { id: 'p-3', type: 'editor', mode: 'preview' } }),
    contribution: contribution([
      { kind: 'file', id: '/abs/voice.md', label: 'voice.md' },
      { kind: 'selection', id: null, label: '(rendered selection)', range: null, rangeUnavailable: 'preview-mode: sourcePos not enabled', detail: { truncated: false, text: 'rendered' } },
    ]),
  },
  terminal: {
    snapshot: snapshot({ panel: { id: 'p-4', type: 'terminal' }, location: { type: 'dock', zone: 'bottom', stackId: 's-1' } }),
    contribution: contribution([{ kind: 'terminal', id: 'p-4', label: 'zsh', detail: { truncated: false } }]),
  },
  browser: {
    snapshot: snapshot({ panel: { id: 'p-5', type: 'browser' } }),
    contribution: contribution([{ kind: 'page', id: 'https://example.com', label: 'Example', detail: { truncated: false, url: 'https://example.com' } }]),
  },
  document: {
    snapshot: snapshot({ panel: { id: 'p-6', type: 'document' } }),
    contribution: contribution([
      { kind: 'file', id: '/abs/contract.pdf', label: 'contract.pdf' },
      { kind: 'page', id: null, label: 'p. 7', detail: { truncated: false, page: 7 } },
    ]),
  },
  canvas: {
    snapshot: snapshot({ panel: { id: 'cv-1', type: 'canvas' }, location: { type: 'dock', zone: 'center', stackId: 's-0' } }),
    contribution: contribution([{ kind: 'canvas', id: 'cv-1', label: 'Canvas', detail: { truncated: false } }]),
  },
  cateAgent: {
    snapshot: snapshot({ panel: { id: 'p-7', type: 'cateAgent' } }),
    contribution: contribution([
      { kind: 'session', id: 'chat-1', label: 'Coding — voice POC' },
      { kind: 'message', id: 'm-3', label: 'assistant, 14:03', detail: { truncated: false, text: 'selected' } },
    ]),
  },
  extension: {
    snapshot: snapshot({ panel: { id: 'p-8', type: 'extension' } }),
    contribution: contribution([{ kind: 'extension', id: 'acme.ext', label: 'Acme', detail: { truncated: false } }]),
  },
  search: {
    snapshot: snapshot({ panel: { id: 'p-9', type: 'search' } }),
    contribution: contribution([
      { kind: 'search', id: 'p-9', label: 'negotiation' },
      { kind: 'file', id: '/abs/notes.txt', label: 'notes.txt', position: { line: 3, column: 1 }, detail: { truncated: false, text: 'line' } },
    ]),
  },
  workspaceOnly: {
    snapshot: snapshot({ panel: null, location: null }),
    contribution: contribution([]),
  },
}

describe('assemble — REQ-001 envelope shape', () => {
  it('T-U-001 every surface yields exactly capturedAt/path/rendering with well-formed levels', () => {
    for (const [name, fixture] of Object.entries(SURFACES)) {
      const envelope = assemble(fixture.snapshot, fixture.contribution, NOW, config)
      expect(Object.keys(envelope).sort(), name).toStrictEqual(['capturedAt', 'path', 'rendering'])
      expect(envelope.path[0], name).toMatchObject({ kind: 'workspace', id: 'ws-1', label: 'Cate' })
      for (const level of envelope.path) {
        expect(CONTEXT_LEVEL_KINDS, `${name} kind`).toContain(level.kind)
        expect(level.id === null || typeof level.id === 'string', `${name} id`).toBe(true)
        expect(typeof level.label === 'string' && level.label.length > 0, `${name} label`).toBe(true)
      }
    }
    const cursor = assemble(SURFACES.editorCursor.snapshot, SURFACES.editorCursor.contribution, NOW, config)
    expect(cursor.path[2]).toMatchObject({ kind: 'heading', level: 2 })
    expect(cursor.path[3]).toMatchObject({ kind: 'cursor', position: { line: 4, column: 2 } })
    const selection = assemble(SURFACES.editorSelection.snapshot, SURFACES.editorSelection.contribution, NOW, config)
    expect(selection.path[3].range).toStrictEqual({ startLine: 1, startColumn: 1, endLine: 2, endColumn: 3 })
    const preview = assemble(SURFACES.editorPreview.snapshot, SURFACES.editorPreview.contribution, NOW, config)
    expect(preview.path[2]).toMatchObject({ range: null, rangeUnavailable: 'preview-mode: sourcePos not enabled' })
    const comment = assemble(SURFACES.kanbanComment.snapshot, SURFACES.kanbanComment.contribution, NOW, config)
    expect(comment.path[4]).toMatchObject({ kind: 'comment', index: 3, author: 'alex', timestamp: NOW })
    const search = assemble(SURFACES.search.snapshot, SURFACES.search.contribution, NOW, config)
    expect(search.path[2]).toMatchObject({ kind: 'file', position: { line: 3, column: 1 } })
  })

  it('T-U-002 non-serializable contributions are normalised and every surface round-trips through JSON', () => {
    const messy = contribution([
      { kind: 'map', id: 'm-1', label: 'Roadmap' },
      {
        kind: 'node', id: 'n-1', label: '',
        detail: { truncated: false, body: 'b', when: new Date(NOW), tags: new Set(['a', 'b']), missing: undefined, fn: () => 1 } as never,
      },
    ])
    const envelope = assemble(snapshot(), messy, NOW, config)
    expect(JSON.parse(JSON.stringify(envelope))).toStrictEqual(envelope)
    const leaf = envelope.path[2]
    expect(leaf.label).toBe('node')
    expect(leaf.detail).toMatchObject({ when: NOW, tags: ['a', 'b'] })
    expect('missing' in leaf.detail!).toBe(false)
    expect('fn' in leaf.detail!).toBe(false)
    for (const [name, fixture] of Object.entries(SURFACES)) {
      const built = assemble(fixture.snapshot, fixture.contribution, NOW, config)
      expect(JSON.parse(JSON.stringify(built)), name).toStrictEqual(built)
    }
    // A level with a kind outside §7.1 is dropped, never turned into a
    // second workspace level — the path stays workspace › board › card.
    const bogus = assemble(snapshot(), contribution([
      { kind: 'board', id: 'b-1', label: 'Plan' },
      { kind: 'bogus' as never, id: 'x', label: 'What' },
      { kind: 'card', id: 'k-1', label: 'Card', detail: { truncated: false } },
    ]), NOW, config)
    expect(bogus.path.map((level) => level.kind)).toStrictEqual(['workspace', 'board', 'card'])
    expect(bogus.path.filter((level) => level.kind === 'workspace')).toHaveLength(1)
    const bogusLeaf = assemble(snapshot(), contribution([{ kind: 'board', id: 'b-1', label: 'Plan' }, { kind: 'nope' as never, id: null, label: 'x' }]), NOW, config)
    expect(bogusLeaf.path.map((level) => level.kind)).toStrictEqual(['workspace', 'board'])
  })

  it('T-U-003 capturedAt is the passed now, not the wall clock', () => {
    const before = Date.now()
    const envelope = assemble(SURFACES.terminal.snapshot, SURFACES.terminal.contribution, '2001-01-01T00:00:00.000Z', config)
    expect(envelope.capturedAt).toBe('2001-01-01T00:00:00.000Z')
    expect(Date.parse(envelope.capturedAt)).toBeLessThan(before)
  })
})

describe('assemble — REQ-002 resource path, not rendering topology', () => {
  const card = SURFACES.kanbanCard.contribution
  it('T-U-004 canvas, dock and detached snapshots give identical paths and differ only in rendering', () => {
    const onCanvas = assemble(snapshot(), card, NOW, config)
    const docked = assemble(snapshot({ location: { type: 'dock', zone: 'right', stackId: 's-2' } }), card, NOW, config)
    const detached = assemble(snapshot({ windowId: 9, location: { type: 'detached', windowId: 9 } }), card, NOW, config)
    expect(docked.path).toStrictEqual(onCanvas.path)
    expect(detached.path).toStrictEqual(onCanvas.path)
    expect(onCanvas.rendering.location).toStrictEqual({ type: 'canvas', canvasId: 'cv-1', canvasLabel: 'Canvas', canvasNodeId: 'n-1' })
    expect(docked.rendering.location).toStrictEqual({ type: 'dock', zone: 'right', stackId: 's-2' })
    expect(detached.rendering).toStrictEqual({ windowId: 9, panel: { id: 'p-1', type: 'kanban' }, location: { type: 'detached', windowId: 9 } })
    for (const envelope of [onCanvas, docked, detached]) {
      expect(envelope.path.map((level) => level.kind)).not.toContain('canvas')
      expect(envelope.path.every((level) => !['window', 'dock', 'stack', 'split'].includes(level.kind))).toBe(true)
    }
  })

  it('T-U-005 canvas location carries canvasLabel; panel.mode appears for editors only', () => {
    const editor = assemble(SURFACES.editorCursor.snapshot, SURFACES.editorCursor.contribution, NOW, config)
    expect(editor.rendering.panel).toStrictEqual({ id: 'p-3', type: 'editor', mode: 'source' })
    expect(editor.rendering.location).toMatchObject({ type: 'canvas', canvasLabel: 'Canvas' })
    const board = assemble(snapshot(), card, NOW, config)
    expect(board.rendering.panel).toStrictEqual({ id: 'p-1', type: 'kanban' })
    expect('mode' in board.rendering.panel!).toBe(false)
  })
})

describe('assemble — REQ-003 bounded leaf content', () => {
  const text = (length: number, char = 'x'): string => char.repeat(length)
  const selectionWith = (value: string): ResolvedContribution => contribution([
    { kind: 'file', id: '/abs/a.md', label: 'a.md' },
    { kind: 'selection', id: null, label: 'L1:C1–L9:C9', range: { startLine: 1, startColumn: 1, endLine: 9, endColumn: 9 }, detail: { truncated: false, text: value } },
  ])

  it('T-U-006 exactly 1,000 code points stay whole; 1,001 are cut to 1,000 and flagged', () => {
    const whole = assemble(snapshot(), selectionWith(text(1000)), NOW, config)
    expect(whole.path[2].detail).toMatchObject({ truncated: false })
    expect(Array.from(whole.path[2].detail!.text!)).toHaveLength(1000)
    const cut = assemble(snapshot(), selectionWith(text(1001)), NOW, config)
    expect(cut.path[2].detail!.truncated).toBe(true)
    expect(Array.from(cut.path[2].detail!.text!)).toHaveLength(1000)
  })

  it('T-U-007 a surrogate pair straddling the budget is never split', () => {
    const emoji = '😀'
    expect(emoji).toHaveLength(2)
    const value = text(999) + emoji + 'tail'
    const cut = truncateText(value, 1000)
    expect(cut.truncated).toBe(true)
    expect(cut.text.endsWith(emoji)).toBe(true)
    expect(Array.from(cut.text)).toHaveLength(1000)
    const shorter = truncateText(text(999) + emoji, 999)
    expect(shorter.text).toBe(text(999))
    expect(shorter.text.endsWith('\uD83D')).toBe(false)
  })

  it('T-U-008 truncated is present on text-less leaves and ancestors never carry detail or relations', () => {
    for (const name of ['editorCursor', 'canvas', 'terminal', 'workspaceOnly'] as const) {
      const envelope = assemble(SURFACES[name].snapshot, SURFACES[name].contribution, NOW, config)
      const leaf = envelope.path[envelope.path.length - 1]
      expect(leaf.detail, name).toStrictEqual({ truncated: false })
    }
    const card = assemble(SURFACES.kanbanCard.snapshot, contribution([
      { kind: 'board', id: 'b-1', label: 'Plan', detail: { truncated: false, text: 'leaked' }, relations: { blocks: [] } },
      { kind: 'column', id: 'c-1', label: 'Doing', detail: { truncated: false } },
      { kind: 'card', id: 'k-1', label: 'Card', detail: { truncated: false } },
    ]), NOW, config)
    for (const ancestor of card.path.slice(0, -1)) {
      expect('detail' in ancestor).toBe(false)
      expect('relations' in ancestor).toBe(false)
    }
  })

  it('T-U-009 a truncated editor selection keeps its full original range', () => {
    const cut = assemble(snapshot(), selectionWith(text(2500)), NOW, config)
    expect(cut.path[2].range).toStrictEqual({ startLine: 1, startColumn: 1, endLine: 9, endColumn: 9 })
    expect(cut.path[2].detail!.truncated).toBe(true)
  })

  it('T-U-010 the budget comes from config.leafTextBudget', () => {
    const small = assemble(snapshot(), selectionWith(text(12)), NOW, { ...config, leafTextBudget: 10 })
    expect(small.path[2].detail!.text).toBe(text(10))
    expect(small.path[2].detail!.truncated).toBe(true)
    const description = assemble(snapshot(), contribution([
      { kind: 'board', id: 'b', label: 'B' },
      { kind: 'card', id: 'k', label: 'K', detail: { truncated: false, description: text(30), text: text(5) } },
    ]), NOW, { ...config, leafTextBudget: 10 })
    expect(description.path[2].detail).toMatchObject({ description: text(10), text: text(5), truncated: true })
  })
})

describe('assemble — REQ-004 relations', () => {
  it('T-U-013 non-map/board leaves omit relations; no relation carries a body, fields or a visibility marker', () => {
    for (const name of ['editorCursor', 'terminal', 'browser', 'document', 'canvas', 'cateAgent', 'extension', 'search'] as const) {
      const envelope = assemble(SURFACES[name].snapshot, SURFACES[name].contribution, NOW, config)
      expect('relations' in envelope.path[envelope.path.length - 1], name).toBe(false)
    }
    const messy = assemble(snapshot(), contribution([
      { kind: 'board', id: 'b', label: 'B' },
      { kind: 'card', id: 'k', label: 'K', relations: { blocks: [{ id: 'x', label: 'X', description: 'no', fields: {}, visibility: 'agent-only' } as never], waitsFor: [] } },
    ]), NOW, config)
    expect(messy.path[2].relations).toStrictEqual({ blocks: [{ id: 'x', label: 'X' }], waitsFor: [] })
    const map = assemble(SURFACES.mapNode.snapshot, SURFACES.mapNode.contribution, NOW, config)
    expect(map.path[3].relations).toStrictEqual({ related: [{ id: 'n-9', label: 'Nine', note: null }] })
  })
})

describe('assemble — REQ-005 short paths', () => {
  it('T-U-014 no panel focused → [workspace] with truncated:false and null rendering', () => {
    const envelope = assemble(SURFACES.workspaceOnly.snapshot, SURFACES.workspaceOnly.contribution, NOW, config)
    expect(envelope.path).toStrictEqual([{ kind: 'workspace', id: 'ws-1', label: 'Cate', detail: { truncated: false } }])
    expect(envelope.rendering).toStrictEqual({ windowId: 7, panel: null, location: null })
  })
})

describe('assemble — REQ-007 purity and REQ-008 enrichment', () => {
  it('T-U-018 identical inputs give deep-equal envelopes across repeated calls', () => {
    for (const fixture of Object.values(SURFACES)) {
      const first = assemble(fixture.snapshot, fixture.contribution, NOW, config)
      const second = assemble(fixture.snapshot, fixture.contribution, NOW, config)
      expect(second).toStrictEqual(first)
      expect(JSON.stringify(second)).toBe(JSON.stringify(first))
    }
  })

  it('merges settled enrichment into the leaf and inserts structural levels', () => {
    const enriched = assemble(snapshot(), contribution([
      { kind: 'board', id: 'b', label: 'B' },
      { kind: 'card', id: 'k', label: 'K', detail: { truncated: false, assignee: null } },
    ], { enrichment: { detail: { description: 'from boardDetail' } } }), NOW, config)
    expect(enriched.path[2].detail).toStrictEqual({ truncated: false, assignee: null, description: 'from boardDetail' })

    const symbols = assemble(SURFACES.editorCursor.snapshot, contribution([
      { kind: 'file', id: '/abs/token.ts', label: 'token.ts' },
      { kind: 'cursor', id: null, label: 'L4:C2', position: { line: 4, column: 2 }, detail: { truncated: false } },
    ], { enrichment: { insertLevels: { afterIndex: 0, levels: [{ kind: 'symbol', id: null, label: 'parse' }, { kind: 'symbol', id: null, label: 'inner' }] } } }), NOW, config)
    expect(symbols.path.map((level) => level.kind)).toStrictEqual(['workspace', 'file', 'symbol', 'symbol', 'cursor'])
  })

  it('replaces the enriched field with an …Unavailable reason on failure', () => {
    const failed = assemble(snapshot(), contribution([
      { kind: 'board', id: 'b', label: 'B' },
      { kind: 'card', id: 'k', label: 'K', detail: { truncated: false, assignee: 'me' } },
    ], { enrichmentFailure: { field: 'description', reason: 'timeout' } }), NOW, config)
    expect(failed.path[2].detail).toStrictEqual({ truncated: false, assignee: 'me', descriptionUnavailable: 'timeout' })
  })
})

describe('assemble — REQ-039 page selection', () => {
  it('T-U-058 an over-budget page selection is cut at the budget and flagged; the page ancestor keeps only its id', () => {
    const url = 'https://example.com/docs'
    const text = 'y'.repeat(config.leafTextBudget + 1)
    const envelope = assemble(snapshot({ panel: { id: 'p-b', type: 'browser' } }), contribution(
      [{ kind: 'page', id: url, label: 'Docs', detail: { truncated: false, url } }],
      { enrichment: { insertLevels: { afterIndex: 0, levels: [{
        kind: 'selection', id: null, label: '(page selection)', range: null, rangeUnavailable: 'browser page: no source range',
        detail: { truncated: false, text },
      }] } } },
    ), NOW, config)
    expect(envelope.path.map((level) => level.kind)).toStrictEqual(['workspace', 'page', 'selection'])
    expect(envelope.path[1]).toStrictEqual({ kind: 'page', id: url, label: 'Docs' })
    expect(envelope.path[1]).not.toHaveProperty('detail')
    const leaf = envelope.path[2]
    expect(leaf).toMatchObject({ kind: 'selection', id: null, label: '(page selection)', range: null, rangeUnavailable: 'browser page: no source range' })
    expect(leaf.detail).toStrictEqual({ truncated: true, text: 'y'.repeat(config.leafTextBudget) })
    // The URL survives only as the ancestor's id.
    expect(JSON.stringify(envelope).split(url).length - 1).toBe(1)
  })
})

describe(toPlain, () => {
  it('drops undefined and functions, converts Date/Set/Map, and cuts cycles', () => {
    const cyclic: Record<string, unknown> = { a: 1 }
    cyclic.self = cyclic
    expect(toPlain({ u: undefined, f: () => 1, d: new Date(NOW), s: new Set([1]), m: new Map([['k', 'v']]), c: cyclic, n: Number.NaN }))
      .toStrictEqual({ d: NOW, s: [1], m: [['k', 'v']], c: { a: 1 }, n: null })
  })
})
