import { describe, expect, it } from 'vitest'
import type { ContextEnvelope, ContextLevel } from './contextCapture'
import { livesInPanel, openWith } from './contextOpenHints'
import type { PanelType } from './types'

const capture = (type: PanelType, path: ContextLevel[], panelId = 'p-1'): ContextEnvelope => ({
  capturedAt: '2026-11-03T10:00:00.000Z',
  path: [{ kind: 'workspace', id: 'ws', label: 'acme-site' }, ...path],
  rendering: { windowId: 1, panel: { id: panelId, type }, location: null },
})

describe(openWith, () => {
  it('board card and comment', () => {
    const card: ContextLevel = { kind: 'card', id: 'c-142', label: 'CSV parser' }
    expect(openWith(capture('kanban', [{ kind: 'board', id: 'b-3', label: 'Roadmap' }, card]))).toBe('board_read {"card":"c-142"}')
    expect(openWith(capture('kanban', [{ kind: 'board', id: 'b-3', label: 'Roadmap' }, card, { kind: 'comment', id: null, label: 'Dana', index: 2 }])))
      .toBe('board_read {"card":"c-142"} (comment 3)')
  })
  it('map node', () => {
    expect(openWith(capture('map', [{ kind: 'map', id: 'm-12', label: 'Design' }, { kind: 'node', id: 'n-1', label: 'Parsing' }, { kind: 'node', id: 'n-88', label: 'Streaming' }])))
      .toBe('map_read {"map":"m-12","id":"n-88"}')
  })
  it('browser, terminal and another Pi window use the panel id', () => {
    expect(openWith(capture('browser', [{ kind: 'page', id: 'https://x.dev', label: 'X' }], 'p-7'))).toBe('browser_read {"panelId":"p-7"}')
    expect(openWith(capture('terminal', [{ kind: 'terminal', id: 'p-3', label: 'npm test' }], 'p-3')))
      .toBe('terminal_select {"panelId":"p-3"} then terminal_read {} (read only)')
    expect(openWith(capture('cateAgent', [{ kind: 'session', id: 'ch-4', label: 'Reviewer' }], 'p-9'))).toBe('read_panel_messages {"panelId":"p-9","chatId":"ch-4"}')
  })
  it('editor selection reads just those lines', () => {
    const range = { startLine: 42, startColumn: 1, endLine: 44, endColumn: 2 }
    expect(openWith(capture('editor', [{ kind: 'file', id: 'src/a.ts', label: 'a.ts' }, { kind: 'selection', id: null, label: 'L42', range }])))
      .toBe('read {"path":"src/a.ts","offset":42,"limit":3}')
  })
  it('PDF page', () => {
    expect(openWith(capture('document', [{ kind: 'file', id: 'docs/Spec.pdf', label: 'Spec.pdf' }, { kind: 'page', id: null, label: 'p. 4', detail: { truncated: false, page: 4 } }])))
      .toBe('workspace_outline {"path":"docs/Spec.pdf"} then workspace_read that file\'s page 4')
  })
  it('no tool for a nested canvas', () => {
    expect(openWith(capture('canvas', [{ kind: 'canvas', id: 'p-5', label: 'Canvas' }]))).toBeNull()
  })
})

describe(livesInPanel, () => {
  it('panel-bound kinds only', () => {
    expect(livesInPanel(capture('terminal', []))).toBe(true)
    expect(livesInPanel(capture('kanban', []))).toBe(false)
  })
})

describe('context blocks with notes', () => {
  it('still parse back to the typed text and the envelope', async () => {
    const { encodePromptedText, parsePromptedText } = await import('./contextCapture')
    const envelope = capture('kanban', [{ kind: 'board', id: 'b-3', label: 'Roadmap' }, { kind: 'card', id: 'c-1', label: 'Card' }])
    const text = encodePromptedText('typed', [envelope], () => ['Open it with: board_read {"card":"c-1"}', 'line\nbreak'])
    const parsed = parsePromptedText(text)
    expect(parsed.typed).toBe('typed')
    expect(parsed.blocks.map((block) => block.envelope)).toStrictEqual([envelope])
    expect(text).toContain('line break')
  })
})
