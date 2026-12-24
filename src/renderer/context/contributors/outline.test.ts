// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import type { PanelState } from '../../../shared/types'
import { useAppStore } from '../../stores/appStore'
import { editorSelectionReaders, type EditorSelectionRead } from '../readers'
import { outlineContributor } from './outline'

const outline: PanelState = {
  id: 'outline-1', type: 'outline', title: 'Outline', isDirty: false,
  owner: null, creatorActorId: 'human:test', sourceEditorPanelId: 'editor-1',
}
const editor: PanelState = {
  id: 'editor-1', type: 'editor', title: 'notes.md', filePath: '/work/notes.md',
  isDirty: false, owner: null, creatorActorId: 'human:test',
}

function read(overrides: Partial<EditorSelectionRead> = {}): EditorSelectionRead {
  return {
    filePath: '/work/notes.md', languageId: 'markdown', mode: 'source',
    cursor: { line: 4, column: 1 }, selection: null,
    lines: () => ['# Project', '## Area', 'text', '### Target'],
    previewContainer: null, enclosingSymbols: null, ...overrides,
  }
}

function capture(selection: Selection | null = null) {
  return outlineContributor(outline, {
    workspaceId: 'ws-1', windowId: 1, selection, panelElement: document.createElement('div'),
  })
}

describe('outline context contributor', () => {
  beforeEach(() => {
    useAppStore.setState({
      selectedWorkspaceId: 'ws-1',
      workspaces: [{ id: 'ws-1', name: 'Workspace', color: '', rootPath: '/work', worktrees: [], panels: { [outline.id]: outline, [editor.id]: editor } }],
    } as never)
  })
  afterEach(() => editorSelectionReaders.unregister(editor.id))

  it('delegates source capture with the full heading chain and cursor', () => {
    editorSelectionReaders.register(editor.id, () => read())
    expect(capture()).toMatchObject({
      mode: 'source',
      levels: [
        { kind: 'file', id: '/work/notes.md', label: 'notes.md' },
        { kind: 'heading', label: 'Project' },
        { kind: 'heading', label: 'Area' },
        { kind: 'heading', label: 'Target' },
        { kind: 'cursor', label: 'L4:C1' },
      ],
    })
  })

  it('delegates a rendered preview selection while Outline owns focus', () => {
    const container = document.createElement('div')
    container.innerHTML = '<h1>Project</h1><h2>Target heading</h2>'
    document.body.appendChild(container)
    const target = container.querySelector('h2')!
    const range = document.createRange(); range.selectNodeContents(target)
    const selection = window.getSelection()!; selection.removeAllRanges(); selection.addRange(range)
    editorSelectionReaders.register(editor.id, () => read({ mode: 'preview', previewContainer: container }))
    const contribution = capture(selection)
    expect(contribution.mode).toBe('preview')
    expect(contribution.levels.at(-1)).toMatchObject({
      kind: 'selection', label: '(rendered selection)', range: null,
      rangeUnavailable: 'preview-mode: sourcePos not enabled', detail: { text: 'Target heading' },
    })
    container.remove()
  })

  it('degrades to the Outline identity with a reported error', () => {
    const contribution = capture()
    expect(contribution.levels).toStrictEqual([{ kind: 'file', id: null, label: 'Outline', detail: { truncated: false } }])
    expect(contribution.error).toContain('reader is unavailable')
  })

  it('T-U-051 structurally pins the deliberate null panelElement delegation', () => {
    const source = readFileSync('src/renderer/context/contributors/outline.ts', 'utf8')
    expect(source).toContain('The Outline host does not contain the editor preview')
    expect(source).toMatch(/ctx\.selection,\s*null,/)
  })

  it('T-U-052 delegates directly without redirecting the editor', () => {
    const source = readFileSync('src/renderer/context/contributors/outline.ts', 'utf8')
    expect(source).not.toContain('redirectTo')

  })

  it('T-U-053 keeps one preview ref shared by reader and preview navigation', () => {
    const source = readFileSync('src/renderer/panels/EditorPanel.tsx', 'utf8')
    expect(source.match(/const previewContainerRef =/g)).toHaveLength(1)
    expect(source).toContain('previewContainer: previewContainerRef.current')
    expect(source).toContain('previewHeadingElements(previewContainerRef.current)')
  })

  it('T-U-054 reports the mode supplied by the bound editor reader', () => {
    editorSelectionReaders.register(editor.id, () => read({ mode: 'preview' }))
    expect(capture().mode).toBe('preview')
    editorSelectionReaders.register(editor.id, () => read({ mode: 'source' }))
    expect(capture().mode).toBe('source')
  })
})
