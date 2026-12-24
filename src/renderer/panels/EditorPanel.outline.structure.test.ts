import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

const source = readFileSync('src/renderer/panels/EditorPanel.tsx', 'utf8')
const outlineSource = readFileSync('src/renderer/panels/OutlinePanel.tsx', 'utf8')
const css = readFileSync('src/renderer/styles/globals.css', 'utf8')

describe('EditorPanel Outline wiring', () => {
  it('delegates source-line flashes to the behavioural highlighter', () => {
    expect(source).toContain('createSourceLineHighlighter')
    expect(source).toContain('sourceLineHighlighterRef.current?.highlight(editor, lineNumber)')
    expect(source).toContain('sourceLineHighlighterRef.current?.dispose()')
  })

  it('T-I-042 publishes the exact preview contract through the active-editor registry', () => {
    expect(source).toContain('updateActiveEditorPreview(workspaceId, panelId')
    expect(source).toContain('markdownPreview: markdownPreview && isMarkdown')
    expect(source).toContain('scrollPreviewToHeading')
    expect(source).toContain('highlightSourceLine')
  })

  it('T-I-050 contains no chunk resolver or preview selection-store coupling', () => {
    expect(outlineSource).not.toContain('chunkId')
    expect(outlineSource).not.toContain('previewSelectionStore')
    expect(outlineSource).not.toContain('resolvePreviewChunkIdForHeading')
  })

  it('T-I-052 carries the nearest source heading into preview without a chunk store', () => {
    expect(source).toContain('pendingPreviewHeadingRef')
    expect(source).toMatch(/headings\.filter\(\(candidate\) => candidate\.line <= cursorLine\)\.at\(-1\)/)
    expect(source).toContain('withPreviewHeading(pending.text, pending.occurrence, ')
  })

  it('T-I-053 / Outline T-I-057–T-I-058 hides the shared editor header in diff mode', () => {
    expect(source).toMatch(/\{!diffMode && \(\s*<EditorPanelHeader\b/)
  })

  it('T-U-055 maps row and flash states exclusively through semantic theme tokens', () => {
    expect(outlineSource).not.toMatch(/(?:bg|text|border)-(?:blue|yellow|neutral)-/)
    expect(outlineSource).not.toContain('dark:')
    expect(outlineSource).toContain('border-focus bg-agent/15')
    expect(outlineSource).toContain('bg-warning-tint')
    expect(css).toMatch(/\.monaco-editor \.cate-outline-target-line[\s\S]*var\(--focus-blue\)/)
    expect(css).toMatch(/\.prose-markdown \.cate-preview-target-heading[\s\S]*var\(--focus-blue\)/)
  })
})
