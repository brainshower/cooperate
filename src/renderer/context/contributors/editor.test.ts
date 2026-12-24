// Test Plan: context-service §4.1.12
import { describe, expect, it } from 'vitest'
import { contributeEditor } from './editor'
import type { EditorSelectionRead } from '../readers'

function read(overrides: Partial<EditorSelectionRead> = {}): EditorSelectionRead {
  return {
    filePath: '/abs/notes/voice.md',
    languageId: 'plaintext',
    mode: 'source',
    cursor: { line: 4, column: 2 },
    selection: null,
    lines: () => [],
    previewContainer: null,
    enclosingSymbols: null,
    ...overrides,
  }
}

describe('editor contributor — source mode (REQ-012)', () => {
  it('T-U-026 cursor label, selection label with en dash and range, empty selection → cursor, untitled buffer', () => {
    const cursor = contributeEditor(read(), 'voice.md', null, null)
    expect(cursor.mode).toBe('source')
    expect(cursor.levels).toStrictEqual([
      { kind: 'file', id: '/abs/notes/voice.md', label: 'voice.md' },
      { kind: 'cursor', id: null, label: 'L4:C2', position: { line: 4, column: 2 }, detail: { truncated: false } },
    ])

    const selection = contributeEditor(read({
      selection: { range: { startLine: 142, startColumn: 8, endLine: 148, endColumn: 22 }, text: 'selected text' },
    }), 'voice.md', null, null)
    expect(selection.levels[1]).toStrictEqual({
      kind: 'selection',
      id: null,
      label: 'L142:C8–L148:C22',
      range: { startLine: 142, startColumn: 8, endLine: 148, endColumn: 22 },
      detail: { truncated: false, text: 'selected text' },
    })

    const untitled = contributeEditor(read({ filePath: null }), 'Untitled-1', null, null)
    expect(untitled.levels[0]).toStrictEqual({ kind: 'file', id: null, label: 'Untitled-1' })

    // No reader yet → the file alone, but still with the editor's mode.
    // The panel record's absolute path is the file id; an untitled
    // buffer (no path anywhere) stays null.
    const unmounted = contributeEditor(undefined, 'voice.md', null, null, 'source', '/abs/notes/voice.md')
    expect(unmounted.levels).toStrictEqual([{ kind: 'file', id: '/abs/notes/voice.md', label: 'voice.md', detail: { truncated: false } }])
    expect(unmounted.mode).toBe('source')
    expect(contributeEditor(undefined, 'Untitled-2', null, null).levels).toStrictEqual([{ kind: 'file', id: null, label: 'Untitled-2', detail: { truncated: false } }])
    expect(contributeEditor(undefined, 'voice.md', null, null, 'preview', '/abs/notes/voice.md').mode).toBe('preview')
  })

  it('adds the markdown heading chain between file and cursor', () => {
    const contribution = contributeEditor(read({
      languageId: 'markdown',
      cursor: { line: 5, column: 1 },
      lines: () => ['# T', '## A', 'x', '### B', 'y'],
    }), 'voice.md', null, null)
    expect(contribution.levels.map((level) => level.kind)).toStrictEqual(['file', 'heading', 'heading', 'heading', 'cursor'])
    expect(contribution.enrich).toBeUndefined()
  })

  it('asks the symbol provider for TS/JSON/CSS/HTML as enrichment and not for other languages', async () => {
    const calls: Array<[number, number]> = []
    const symbols = (line: number, column: number): Promise<string[]> => { calls.push([line, column]); return Promise.resolve(['outer', 'inner']) }
    for (const languageId of ['typescript', 'javascript', 'json', 'css', 'html']) {
      const contribution = contributeEditor(read({ languageId, enclosingSymbols: symbols }), 'a', null, null)
      expect(contribution.enrich, languageId).toBeDefined()
      await expect(contribution.enrich).resolves.toStrictEqual({ insertLevels: { afterIndex: 0, levels: [{ kind: 'symbol', id: null, label: 'outer' }, { kind: 'symbol', id: null, label: 'inner' }] } })
    }
    expect(calls).toHaveLength(5)
    const conf = contributeEditor(read({ languageId: 'ini', enclosingSymbols: symbols }), 'a.conf', null, null)
    expect(conf.enrich).toBeUndefined()
    expect(conf.levels.map((level) => level.kind)).toStrictEqual(['file', 'cursor'])
    // SCSS and LESS are outside REQ-012 AC6's list → file › cursor, no lookup.
    for (const languageId of ['scss', 'less']) {
      const dialect = contributeEditor(read({ languageId, enclosingSymbols: symbols }), 'a', null, null)
      expect(dialect.enrich, languageId).toBeUndefined()
      expect(dialect.levels.map((level) => level.kind), languageId).toStrictEqual(['file', 'cursor'])
    }
    expect(calls).toHaveLength(5)
    // A selection anchors the symbol lookup at its start.
    const selected = contributeEditor(read({
      languageId: 'typescript', enclosingSymbols: symbols,
      selection: { range: { startLine: 9, startColumn: 3, endLine: 12, endColumn: 1 }, text: 'x' },
    }), 'a', null, null)
    await selected.enrich
    expect(calls.at(-1)).toStrictEqual([9, 3])
  })
})
