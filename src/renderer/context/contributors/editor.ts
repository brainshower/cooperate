import { t } from '../../../shared/i18n'
// =============================================================================
// editor contributor — source mode (REQ-012) and preview mode (REQ-013).
//
// Levels: file → [structural path] → cursor | selection. The structural path
// is the markdown heading chain (synchronous scan) or, for TS/JS/JSON/CSS/
// HTML, the enclosing symbols from the language's Monaco worker, fetched as
// enrichment (REQ-008). Any other language goes straight from file to the
// cursor or selection.
// =============================================================================

import type { ContextContribution, ContextLevel } from '../../../shared/contextCapture'
import { editorSelectionReaders, type EditorSelectionRead } from '../readers'
import { baseName, defineContributor, rangeWithin, selectedText } from './contributor'
import { headingChainAt, headingLevels } from './markdownHeadings'
import { previewHeadingLevels } from './editorPreview'

/** REQ-012 AC6 names TypeScript, JavaScript, JSON, CSS and HTML; TSX/JSX are
 *  those languages' dialects. SCSS/LESS are not in the list (GAP-016). */
const SYMBOL_LANGUAGES = new Set(['typescript', 'javascript', 'typescriptreact', 'javascriptreact', 'json', 'css', 'html'])

export function fileLevel(filePath: string | null | undefined, title: string): ContextLevel {
  return filePath
    ? { kind: 'file', id: filePath, label: baseName(filePath) || title || 'file' }
    : { kind: 'file', id: null, label: title || t('context:editorCapture.untitled') }
}

export function cursorLevel(position: { line: number; column: number }): ContextLevel {
  return { kind: 'cursor', id: null, label: t('context:editorCapture.cursor', { line: String(position.line), column: String(position.column) }), position, detail: { truncated: false } }
}

export function selectionLevel(selection: NonNullable<EditorSelectionRead['selection']>): ContextLevel {
  const { range, text } = selection
  return {
    kind: 'selection',
    id: null,
    label: t('context:editorCapture.range', { startLine: String(range.startLine), startColumn: String(range.startColumn), endLine: String(range.endLine), endColumn: String(range.endColumn) }),
    range,
    detail: { truncated: false, text },
  }
}

/** Build the contribution from an editor read plus the DOM selection. Exported
 *  so the unit tests can drive it over constructed reads. */
export function contributeEditor(
  read: EditorSelectionRead | undefined,
  title: string,
  selection: Selection | null,
  panelElement: Element | null,
  fallbackMode: 'source' | 'preview' = 'source',
  /** The panel record's path, so an editor with no reader yet still reports
   *  the absolute path as `file.id` (Requirements §7.1, GAP-034). */
  fallbackPath: string | null = null,
): ContextContribution {
  const file = fileLevel(read?.filePath ?? fallbackPath ?? null, title)
  // No reader yet (the panel just opened): an editor panel still reports its
  // mode (REQ-002 AC3, GAP-013).
  if (!read) return { levels: [{ ...file, detail: { truncated: false } }], mode: fallbackMode }

  if (read.mode === 'preview') {
    const container = read.previewContainer
    // Both ends of the range must lie in the preview: a selection that starts
    // inside and ends outside is not this panel's (REQ-013 AC4, GAP-017).
    const inside = !!container && rangeWithin(selection, container) && (!panelElement || panelElement.contains(container))
    const text = inside ? selectedText(selection) : ''
    if (!inside || !text) return { levels: [{ ...file, detail: { truncated: false } }], mode: 'preview' }
    // The chain comes from the selection's START, not its anchor (a backward
    // drag anchors at the end) — REQ-013 failure mode.
    const headings = previewHeadingLevels(container!, selection!.getRangeAt(0).startContainer)
    const leaf: ContextLevel = {
      kind: 'selection',
      id: null,
      label: t('context:editorCapture.renderedSelection'),
      range: null,
      rangeUnavailable: 'preview-mode: sourcePos not enabled',
      detail: { truncated: false, text },
    }
    return { levels: [file, ...headings, leaf], mode: 'preview' }
  }

  if (!read.cursor) return { levels: [{ ...file, detail: { truncated: false } }], mode: 'source' }
  const leaf = read.selection ? selectionLevel(read.selection) : cursorLevel(read.cursor)
  const anchor = read.selection ? { line: read.selection.range.startLine, column: read.selection.range.startColumn } : read.cursor

  if (read.languageId === 'markdown') {
    const headings = headingLevels(headingChainAt(read.lines(), anchor.line))
    return { levels: [file, ...headings, leaf], mode: 'source' }
  }

  const contribution: ContextContribution = { levels: [file, leaf], mode: 'source' }
  if (SYMBOL_LANGUAGES.has(read.languageId) && read.enclosingSymbols) {
    const symbols = read.enclosingSymbols
    contribution.enrich = symbols(anchor.line, anchor.column).then((names) => ({
      insertLevels: { afterIndex: 0, levels: names.map((name): ContextLevel => ({ kind: 'symbol', id: null, label: name })) },
    }))
  }
  return contribution
}

export const editorContributor = defineContributor({
  kind: 'file',
  identity: (panel) => fileLevel(panel.filePath, panel.title),
  // `file.id` is the absolute path even when the identity read fails (GAP-011).
  fallbackId: (panel) => panel.filePath ?? null,
  mode: (panel) => (panel.markdownPreview ? 'preview' : 'source'),
  deepen: (panel, ctx) => contributeEditor(editorSelectionReaders.read(panel.id), panel.title, ctx.selection, ctx.panelElement, panel.markdownPreview ? 'preview' : 'source', panel.filePath ?? null),
})
