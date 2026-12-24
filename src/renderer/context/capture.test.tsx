// jsdom: the capture pipeline over injected reads — synchronous read timing,
// bounded enrichment, contributor failure (REQ-005 AC4, REQ-008).
// Test Plans: context-service §4.1.5, context-service §4.1.8, context-service §4.4.1, optimization-capture §4.5.2
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PanelState, PanelType } from '../../shared/types'
import { DEFAULT_CAPTURE_CONFIG, type CaptureRecord, type ContextContribution, type ContextLevel } from '../../shared/contextCapture'
import { capture, resetCaptureSequence, type CaptureReads } from './capture'
import { defineContributor, type ContextContributor } from './contributors/contributor'
import { useCaptureStore } from './captureStore'
import { kanbanContributor } from './contributors/kanban'
import { mapContributor } from './contributors/map'
import { terminalContributor } from './contributors/terminal'
import { browserContributor } from './contributors/browser'
import { editorContributor } from './contributors/editor'
import { canvasContributor } from './contributors/canvas'
import { cateAgentContributor } from './contributors/agentChat'
import { documentContributor } from './contributors/document'
import { searchContributor } from './contributors/search'
import { extensionContributor } from './contributors/extension'
import { useBoardStore } from '../kanban/boardStore'
import { useMapStore } from '../map/mapStore'
import { portalRegistry } from '../lib/portalRegistry'

const editor: PanelState = { id: 'p-1', type: 'editor', title: 'a.md', isDirty: false, owner: null, creatorActorId: 'human:me', filePath: '/abs/a.md' }
const board: PanelState = { id: 'p-2', type: 'kanban', title: 'Plan', isDirty: false, owner: null, creatorActorId: 'human:me', boardId: 'b-1' }

function makeReads(overrides: Partial<CaptureReads> & { contributors?: Partial<Record<string, ContextContributor | 'none'>> } = {}): CaptureReads & { sent: CaptureRecord[] } {
  const sent: CaptureRecord[] = []
  const { contributors = {}, ...rest } = overrides
  return {
    sent,
    now: () => '2026-09-21T10:00:00.000Z',
    windowId: () => 3,
    workspace: () => ({ id: 'ws', name: 'Cate' }),
    activePanel: () => editor,
    panelById: (id) => [editor, board].find((panel) => panel.id === id) ?? null,
    contributorFor: (type) => contributors[type],
    location: () => ({ type: 'dock', zone: 'center', stackId: 's-1' }),
    selection: () => window.getSelection(),
    panelElement: () => null,
    send: (record) => { sent.push(record) },
    ...rest,
  }
}

function selectText(text: string): HTMLElement {
  const element = document.createElement('p')
  element.textContent = text
  document.body.appendChild(element)
  const range = document.createRange()
  range.selectNodeContents(element)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  return element
}

beforeEach(() => { resetCaptureSequence(); useCaptureStore.setState({ lastRecord: null, floating: null }) })
afterEach(() => { vi.useRealTimers(); document.body.innerHTML = '' })

describe('capture pipeline', () => {
  it('T-U-015 a throwing contributor degrades to the shallowest level and the capture still resolves', async () => {
    const failing = defineContributor({
      kind: 'file',
      identity: () => ({ kind: 'file', id: '/abs/a.md', label: 'a.md' }),
      deepen: () => { throw new Error('monaco exploded') },
    })
    const record = await capture('readout', makeReads({ contributors: { editor: failing } }))
    expect(record.envelope.path.map((level) => level.kind)).toStrictEqual(['workspace', 'file'])
    expect(record.envelope.path[1].detail).toStrictEqual({ truncated: false })
    expect(record.contributorError).toBe('monaco exploded')
    expect(JSON.stringify(record.envelope)).not.toContain('exploded')

    // A throw in the identity read still yields the panel's shallowest
    // level, built from the declared kind and the panel record, with the mode.
    // The id comes from the spec's `fallbackId` — the absolute path for an
    // editor (§7.1) — and is null, never the panel id, when the spec has none.
    const identityThrows = defineContributor({
      kind: 'file',
      fallbackId: (panel) => panel.filePath ?? null,
      identity: () => { throw new Error('store missing') },
      mode: () => 'source',
      deepen: () => { throw new Error('unreachable') },
    })
    const shallow = await capture('readout', makeReads({ contributors: { editor: identityThrows } }))
    expect(shallow.envelope.path).toStrictEqual([
      { kind: 'workspace', id: 'ws', label: 'Cate' },
      { kind: 'file', id: '/abs/a.md', label: 'a.md', detail: { truncated: false } },
    ])
    expect(shallow.envelope.rendering.panel).toStrictEqual({ id: 'p-1', type: 'editor', mode: 'source' })
    expect(shallow.contributorError).toBe('store missing')
    const noFallbackId = defineContributor({ kind: 'session', identity: () => { throw new Error('store missing') }, deepen: () => { throw new Error('unreachable') } })
    const nullId = await capture('readout', makeReads({ contributors: { editor: noFallbackId } }))
    expect(nullId.envelope.path[1]).toStrictEqual({ kind: 'session', id: null, label: 'a.md', detail: { truncated: false } })
    expect(JSON.stringify(nullId.envelope.path)).not.toContain('p-1')
    // A fallbackId that itself throws is caught like any identity failure.
    const fallbackThrows = defineContributor({ kind: 'file', fallbackId: () => { throw new Error('record unreadable') }, identity: () => { throw new Error('unreachable') }, deepen: () => { throw new Error('unreachable') } })
    const caught = await capture('readout', makeReads({ contributors: { editor: fallbackThrows } }))
    expect(caught.envelope.path[1]).toStrictEqual({ kind: 'file', id: null, label: 'a.md', detail: { truncated: false } })
    expect(caught.contributorError).toBe('record unreadable')

    // A throwing location read: the capture still resolves, location is null,
    // and the reason is in the diagnostics only.
    const ok = defineContributor({ kind: 'file', identity: () => ({ kind: 'file', id: '/abs/a.md', label: 'a.md' }), deepen: (_p, _c, identity) => ({ levels: [{ ...identity, detail: { truncated: false } }] }) })
    const noLocation = await capture('readout', makeReads({ contributors: { editor: ok }, location: () => { throw new Error('canvas store gone') } }))
    expect(noLocation.envelope.rendering.location).toBeNull()
    expect(noLocation.envelope.path.map((level) => level.kind)).toStrictEqual(['workspace', 'file'])
    expect(noLocation.contributorError).toBe('canvas store gone')
    expect(JSON.stringify(noLocation.envelope)).not.toContain('canvas store gone')
    // A throwing workspace read: the capture still resolves with a workspace level.
    const noWorkspace = await capture('readout', makeReads({ contributors: { editor: ok }, workspace: () => { throw new Error('no app store') } }))
    expect(noWorkspace.envelope.path[0]).toStrictEqual({ kind: 'workspace', id: null, label: 'workspace' })
    expect(noWorkspace.contributorError).toBe('no app store')

    // A raw (non-defineContributor) throw has no identity to fall back to.
    const raw: ContextContributor = () => { throw new Error('total failure') }
    const bare = await capture('readout', makeReads({ contributors: { editor: raw } }))
    expect(bare.envelope.path.map((level) => level.kind)).toStrictEqual(['workspace'])
    expect(bare.envelope.rendering.panel).toStrictEqual({ id: 'p-1', type: 'editor' })
    expect(bare.contributorError).toBe('total failure')
  })

  it('T-I-001 a DOM selection present at the key event and cleared right after the call is still reported', async () => {
    selectText('the selected words')
    const contributor: ContextContributor = (_panel, ctx) => ({
      levels: [
        { kind: 'file', id: '/abs/a.md', label: 'a.md' },
        { kind: 'selection', id: null, label: '(rendered selection)', range: null, rangeUnavailable: 'preview', detail: { truncated: false, text: ctx.selection?.toString() ?? '' } },
      ],
      mode: 'preview',
    })
    const pending = capture('readout', makeReads({ contributors: { editor: contributor } }))
    window.getSelection()?.removeAllRanges()
    const record = await pending
    expect(record.envelope.path[2].detail).toStrictEqual({ truncated: false, text: 'the selected words' })
    expect(record.envelope.rendering.panel).toStrictEqual({ id: 'p-1', type: 'editor', mode: 'preview' })
  })

  it('T-I-002 enrichment that never settles completes at the bound with descriptionUnavailable: "timeout"', async () => {
    vi.useFakeTimers()
    const contributor: ContextContributor = () => ({
      levels: [{ kind: 'board', id: 'b-1', label: 'Plan' }, { kind: 'card', id: 'k-1', label: 'Card', detail: { truncated: false, assignee: null } }],
      enrich: new Promise(() => {}),
      enrichField: 'description',
    })
    const reads = makeReads({ activePanel: () => board, contributors: { kanban: contributor } })
    const pending = capture('readout', reads, { ...DEFAULT_CAPTURE_CONFIG, enrichmentTimeoutMs: 500 })
    await vi.advanceTimersByTimeAsync(499)
    let settled = false
    void pending.then(() => { settled = true })
    await Promise.resolve()
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(2)
    const record = await pending
    expect(record.envelope.path[2].detail).toStrictEqual({ truncated: false, assignee: null, descriptionUnavailable: 'timeout' })
    expect(record.envelope.path[2].label).toBe('Card')
  })

  it('T-I-003 enrichment that rejects carries the reason', async () => {
    const contributor: ContextContributor = () => ({
      levels: [{ kind: 'board', id: 'b-1', label: 'Plan' }, { kind: 'card', id: 'k-1', label: 'Card' }],
      enrich: Promise.reject(new Error('boardDetail failed')),
      enrichField: 'description',
    })
    const record = await capture('readout', makeReads({ activePanel: () => board, contributors: { kanban: contributor } }))
    expect(record.envelope.path[2].detail).toStrictEqual({ truncated: false, descriptionUnavailable: 'boardDetail failed' })
    const settled = await capture('readout', makeReads({ activePanel: () => board, contributors: { kanban: () => ({
      levels: [{ kind: 'board', id: 'b-1', label: 'Plan' }, { kind: 'card', id: 'k-1', label: 'Card' }],
      enrich: Promise.resolve({ detail: { description: 'ok' } }),
      enrichField: 'description',
    }) } }))
    expect(settled.envelope.path[2].detail).toStrictEqual({ truncated: false, description: 'ok' })
  })

  it('T-I-004 the active panel and selection changing during enrichment leaves the key-press state intact', async () => {
    let active: PanelState = board
    selectText('at the key press')
    let resolveEnrichment: (value: { detail: Record<string, unknown> }) => void = () => {}
    const contributor: ContextContributor = (panel, ctx) => ({
      levels: [{ kind: 'board', id: panel.boardId ?? null, label: panel.title }, { kind: 'card', id: 'k-1', label: 'Card', detail: { truncated: false, text: ctx.selection?.toString() ?? '' } }],
      enrich: new Promise((resolve) => { resolveEnrichment = resolve }),
      enrichField: 'description',
    })
    const reads = makeReads({ activePanel: () => active, contributors: { kanban: contributor, editor: () => ({ levels: [{ kind: 'file', id: '/x', label: 'x' }] }) } })
    const pending = capture('readout', reads)
    active = editor
    window.getSelection()?.removeAllRanges()
    selectText('something else')
    resolveEnrichment({ detail: { description: 'late but for k-1' } })
    const record = await pending
    expect(record.envelope.rendering.panel).toStrictEqual({ id: 'p-2', type: 'kanban' })
    expect(record.envelope.path[1]).toStrictEqual({ kind: 'board', id: 'b-1', label: 'Plan' })
    expect(record.envelope.path[2].detail).toStrictEqual({ truncated: false, text: 'at the key press', description: 'late but for k-1' })
  })

  describe('browser page selection (REQ-039 AC4, AC6; INV-11, INV-14)', () => {
    const url = 'https://example.com/path'
    const browser: PanelState = { id: 'p-b', type: 'browser', title: 'Browser', isDirty: false, owner: null, creatorActorId: 'human:me', activeTabId: 't1', tabs: [{ id: 't1', url, title: 'Example Domain' }] }
    const browserReads = (read: () => Promise<string | null>) => {
      portalRegistry.register(browser.id, { readSelection: read } as any)
      return makeReads({ activePanel: () => browser, panelById: () => browser, contributors: { browser: browserContributor } })
    }
    afterEach(() => { portalRegistry.unregister(browser.id) })

    it('T-I-020 a selection read that never settles → the page leaf carries selectionUnavailable: "timeout" at the bound, no selection level', async () => {
      vi.useFakeTimers()
      const pending = capture('readout', browserReads(() => new Promise(() => {})), { ...DEFAULT_CAPTURE_CONFIG, enrichmentTimeoutMs: 500 })
      await vi.advanceTimersByTimeAsync(499)
      let settled = false
      void pending.then(() => { settled = true })
      await Promise.resolve()
      expect(settled).toBe(false)
      await vi.advanceTimersByTimeAsync(2)
      const record = await pending
      expect(record.envelope.path.map((level) => level.kind)).toStrictEqual(['workspace', 'page'])
      expect(record.envelope.path[1]).toStrictEqual({ kind: 'page', id: url, label: 'Example Domain', detail: { truncated: false, url, selectionUnavailable: 'timeout' } })
    })

    it('T-I-020 a selection read that rejects carries the reason on the page leaf', async () => {
      const record = await capture('readout', browserReads(() => Promise.reject(new Error('guest destroyed'))))
      expect(record.envelope.path.map((level) => level.kind)).toStrictEqual(['workspace', 'page'])
      expect(record.envelope.path[1].detail).toStrictEqual({ truncated: false, url, selectionUnavailable: 'guest destroyed' })
      expect(JSON.stringify(record.envelope)).not.toContain('"text"')
    })

    it('T-I-021 the read is issued in the key-press task: what was selected then is reported, a later selection is not', async () => {
      let pageSelection: string | null = 'selected before the key press'
      const read = vi.fn(async () => pageSelection)
      const pending = capture('readout', browserReads(read))
      // Synchronously after the call: the read has already been issued (INV-11).
      expect(read).toHaveBeenCalledExactlyOnceWith()
      pageSelection = 'selected after the key press'
      const record = await pending
      expect(record.envelope.path[2].detail).toStrictEqual({ truncated: false, text: 'selected before the key press' })
      expect(read).toHaveBeenCalledExactlyOnceWith()

      // Nothing between captures: a second capture reads again rather than reusing anything (INV-14).
      pageSelection = null
      const again = await capture('readout', browserReads(read))
      expect(read).toHaveBeenCalledTimes(2)
      expect(again.envelope.path.map((level) => level.kind)).toStrictEqual(['workspace', 'page'])
      expect(JSON.stringify(again.envelope)).not.toContain('selected')
    })
  })

  it('records hotkey captures locally and sends them to main; live reads are neither recorded nor sent', async () => {
    const reads = makeReads({ contributors: { editor: () => ({ levels: [{ kind: 'file', id: '/abs/a.md', label: 'a.md' }] }) } })
    const first = await capture('readout', reads)
    const second = await capture('copy', reads)
    expect([first.seq, second.seq]).toStrictEqual([1, 2])
    expect(reads.sent.map((record) => record.seq)).toStrictEqual([1, 2])
    expect(useCaptureStore.getState().lastRecord?.seq).toBe(2)
    const live = await capture('live', reads)
    expect(live.seq).toBe(3)
    expect(live.source).toBe('live')
    expect(reads.sent).toHaveLength(2)
    expect(useCaptureStore.getState().lastRecord?.seq).toBe(2)
    expect(first.windowId).toBe(3)
    expect(first.assemblyMs).toBeTypeOf('number')
  })

  it('a canvas contribution redirects to the focused node\'s leaf panel', async () => {
    const canvas: PanelState = { id: 'cv', type: 'canvas', title: 'Canvas', isDirty: false, owner: null, creatorActorId: 'human:me' }
    const reads = makeReads({
      activePanel: () => canvas,
      panelById: (id) => (id === 'p-1' ? editor : null),
      contributors: {
        canvas: () => ({ levels: [], redirectTo: 'p-1' }),
        editor: () => ({ levels: [{ kind: 'file', id: '/abs/a.md', label: 'a.md' }, { kind: 'cursor', id: null, label: 'L1:C1', position: { line: 1, column: 1 } }], mode: 'source' }),
      },
    })
    const record = await capture('readout', reads)
    expect(record.envelope.path.map((level) => level.kind)).toStrictEqual(['workspace', 'file', 'cursor'])
    expect(record.envelope.rendering.panel).toStrictEqual({ id: 'p-1', type: 'editor', mode: 'source' })
  })

  it('a readout-focused capture is [workspace] with the readout as the rendering panel and is flagged', async () => {
    const readout: PanelState = { id: 'r-1', type: 'contextReadout', title: 'Context Capture', isDirty: false, owner: null, creatorActorId: 'human:me' }
    const record = await capture('readout', makeReads({ activePanel: () => readout, contributors: { contextReadout: 'none' } }))
    expect(record.readoutFocused).toBe(true)
    expect(record.envelope.path).toStrictEqual([{ kind: 'workspace', id: 'ws', label: 'Cate', detail: { truncated: false } }])
    expect(record.envelope.rendering.panel).toStrictEqual({ id: 'r-1', type: 'contextReadout' })
  })
})


describe('T-U-24.1.41 a flag capture', () => {
  const selected: ContextContributor = (_panel, ctx) => ({
    levels: [
      { kind: 'file', id: '/abs/a.md', label: 'a.md' },
      { kind: 'selection', id: null, label: '(rendered selection)', range: null, rangeUnavailable: 'preview', detail: { truncated: false, text: ctx.selection?.toString() ?? '' } },
    ],
    mode: 'preview',
  })

  it('reads the selection before its first await, and is neither recorded as the last capture nor sent to main', async () => {
    selectText('the flagged words')
    const seen = vi.spyOn(useCaptureStore.getState(), 'seen')
    const reads = makeReads({ contributors: { editor: selected } })
    const pending = capture('flag', reads)
    window.getSelection()?.removeAllRanges()
    const record = await pending
    expect(record.source).toBe('flag')
    expect(record.envelope.path[2].detail).toStrictEqual({ truncated: false, text: 'the flagged words' })
    expect(seen).not.toHaveBeenCalled()
    expect(useCaptureStore.getState().lastRecord).toBeNull()
    expect(reads.sent).toStrictEqual([])
    // The same capture from the readout key is recorded and sent: the check is the source, not the reads.
    await capture('readout', reads)
    expect(reads.sent).toHaveLength(1)
  })

  it('with the pinned readout focused, returns the readout panel and no item', async () => {
    const readout: PanelState = { id: 'r-1', type: 'contextReadout', title: 'Context Capture', isDirty: false, owner: null, creatorActorId: 'human:me' }
    const reads = makeReads({ activePanel: () => readout, contributors: { contextReadout: 'none' } })
    const record = await capture('flag', reads)
    expect(record.readoutFocused).toBe(true)
    expect(record.envelope.path).toStrictEqual([{ kind: 'workspace', id: 'ws', label: 'Cate', detail: { truncated: false } }])
    expect(record.envelope.rendering.panel).toStrictEqual({ id: 'r-1', type: 'contextReadout' })
    expect(reads.sent).toStrictEqual([])
  })
})

// -----------------------------------------------------------------------------
// The REAL registry contributors, each with its identity read failing,
// keep the panel's shallowest level with the id the panel record carries
// (REQ-005 AC4, REQ-012 AC2, §7.1). Deleting any contributor's `fallbackId`
// line makes its row here fail.
// -----------------------------------------------------------------------------

/** A panel record whose `field` reads normally once (the label read before the
 *  identity), then throws — so the failure lands inside the identity read. */
function throwingAfterFirstRead<T extends PanelState>(panel: T, field: keyof T, error = 'record unreadable'): T {
  let reads = 0
  const value = panel[field]
  const copy = { ...panel }
  Object.defineProperty(copy, field, { configurable: true, enumerable: true, get: () => { if (reads++ >= 1) throw new Error(error); return value } })
  return copy
}

/** A panel record whose `field` throws on every read. */
function throwingRead<T extends PanelState>(panel: T, field: keyof T, error = 'record unreadable'): T {
  const copy = { ...panel }
  Object.defineProperty(copy, field, { configurable: true, enumerable: true, get: () => { throw new Error(error) } })
  return copy
}

const base = { isDirty: false, owner: null, creatorActorId: 'human:me' } as const

describe('real contributors keep their shallowest level (with its id) when the identity read fails', () => {
  const cases: Array<{ type: PanelType; contributor: ContextContributor; panel: PanelState; arrange?: () => void; expected: Partial<ContextLevel> & { kind: string; id: string | null }; mode?: 'source' | 'preview' }> = [
    { type: 'kanban', contributor: kanbanContributor, panel: { ...base, id: 'p-k', type: 'kanban', title: 'Plan', boardId: 'b-1' }, arrange: () => { vi.spyOn(useBoardStore, 'getState').mockImplementation(() => { throw new Error('store missing') }) }, expected: { kind: 'board', id: 'b-1', label: 'Plan' } },
    { type: 'map', contributor: mapContributor, panel: { ...base, id: 'p-m', type: 'map', title: 'Knowledge', mapId: 'm-1' }, arrange: () => { vi.spyOn(useMapStore, 'getState').mockImplementation(() => { throw new Error('store missing') }) }, expected: { kind: 'map', id: 'm-1', label: 'Knowledge' } },
    { type: 'editor', contributor: editorContributor, panel: throwingAfterFirstRead({ ...base, id: 'p-e', type: 'editor', title: 'a.md', filePath: '/abs/a.md' }, 'title'), expected: { kind: 'file', id: '/abs/a.md', label: 'a.md' }, mode: 'source' },
    { type: 'document', contributor: documentContributor, panel: throwingAfterFirstRead({ ...base, id: 'p-d', type: 'document', title: 'c.pdf', filePath: '/abs/c.pdf' }, 'title'), expected: { kind: 'file', id: '/abs/c.pdf', label: 'c.pdf' } },
    { type: 'terminal', contributor: terminalContributor, panel: throwingAfterFirstRead({ ...base, id: 'p-t', type: 'terminal', title: 'zsh' }, 'title'), expected: { kind: 'terminal', id: 'p-t', label: 'zsh' } },
    { type: 'canvas', contributor: canvasContributor, panel: throwingAfterFirstRead({ ...base, id: 'p-c', type: 'canvas', title: 'Board' }, 'title'), expected: { kind: 'canvas', id: 'p-c', label: 'Board' } },
    { type: 'search', contributor: searchContributor, panel: throwingRead({ ...base, id: 'p-s', type: 'search', title: 'Search: x', search: { workspaceId: 'ws', query: 'x', mode: 'ranked', includes: [], excludes: [] } as never }, 'search'), expected: { kind: 'search', id: 'p-s', label: 'Search: x' } },
    { type: 'extension', contributor: extensionContributor, panel: throwingAfterFirstRead({ ...base, id: 'p-x', type: 'extension', title: 'Probe', extensionId: 'e2e.probe' }, 'title'), expected: { kind: 'extension', id: 'e2e.probe', label: 'Probe' } },
    // By design, no fallback id: a Pi session id and a browser page id cannot
    // be read from the panel record.
    { type: 'cateAgent', contributor: cateAgentContributor, panel: throwingAfterFirstRead({ ...base, id: 'p-a', type: 'cateAgent', title: 'Cate Agent' }, 'title'), expected: { kind: 'session', id: null, label: 'Cate Agent' } },
    { type: 'browser', contributor: browserContributor, panel: throwingRead({ ...base, id: 'p-b', type: 'browser', title: 'Web', tabs: [] }, 'tabs'), expected: { kind: 'page', id: null, label: 'Web' } },
  ]

  it.each(cases)('$type → $expected.kind($expected.id)', async ({ type, contributor, panel, arrange, expected, mode }) => {
    arrange?.()
    const record = await capture('readout', makeReads({ activePanel: () => panel, contributors: { [type]: contributor } }))
    expect(record.envelope.path).toStrictEqual([
      { kind: 'workspace', id: 'ws', label: 'Cate' },
      { ...expected, detail: { truncated: false } },
    ])
    expect(record.envelope.rendering.panel).toStrictEqual({ id: panel.id, type, ...(mode ? { mode } : {}) })
    expect(record.contributorError).toMatch(/record unreadable|store missing/)
    expect(JSON.stringify(record.envelope)).not.toMatch(/unreadable|missing/)
    vi.restoreAllMocks()
  })
})
