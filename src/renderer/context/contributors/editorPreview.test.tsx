// jsdom: the preview-mode heading walk over rendered h1–h6 elements (REQ-013 AC2).
// Test Plan: context-service §4.1.13
import { describe, expect, it } from 'vitest'
import { previewHeadingChain } from './editorPreview'
import { headingChainAt } from './markdownHeadings'
import { contributeEditor } from './editor'
import type { EditorSelectionRead } from '../readers'

const source = ['# Title', 'intro', '## A', 'under a', '### B', 'under b', '## C', 'under c']

function renderPreview(): HTMLElement {
  const container = document.createElement('div')
  container.innerHTML = '<h1>Title</h1><p>intro</p><h2>A</h2><p>under a</p><h3>B</h3><p id="target">under b</p><h2>C</h2><p id="last">under c</p>'
  document.body.appendChild(container)
  return container
}

function selectInside(element: Element): Selection {
  const range = document.createRange()
  range.selectNodeContents(element)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  return selection
}

describe(previewHeadingChain, () => {
  it('T-U-027 walking back from a DOM selection gives the same chain as the source scan', () => {
    const container = renderPreview()
    const target = container.querySelector('#target')!
    const selection = selectInside(target)
    const preview = previewHeadingChain(container, selection.anchorNode).map((h) => [h.level, h.text])
    const scanned = headingChainAt(source, 6).map((h) => [h.level, h.text])
    expect(preview).toStrictEqual(scanned)
    expect(preview).toStrictEqual([[1, 'Title'], [2, 'A'], [3, 'B']])

    const last = selectInside(container.querySelector('#last')!)
    expect(previewHeadingChain(container, last.anchorNode).map((h) => h.text)).toStrictEqual(headingChainAt(source, 8).map((h) => h.text))
    container.remove()
  })

  it('contributes a range-less selection leaf inside the container and the file alone outside it', () => {
    const container = renderPreview()
    const outside = document.createElement('p')
    outside.textContent = 'elsewhere'
    document.body.appendChild(outside)
    const read: EditorSelectionRead = {
      filePath: '/abs/voice.md', languageId: 'markdown', mode: 'preview', cursor: { line: 1, column: 1 }, selection: null,
      lines: () => source, previewContainer: container, enclosingSymbols: null,
    }
    const inside = contributeEditor(read, 'voice.md', selectInside(container.querySelector('#target')!), null)
    expect(inside.mode).toBe('preview')
    expect(inside.levels.map((level) => level.kind)).toStrictEqual(['file', 'heading', 'heading', 'heading', 'selection'])
    expect(inside.levels.at(-1)).toStrictEqual({
      kind: 'selection', id: null, label: '(rendered selection)', range: null,
      rangeUnavailable: 'preview-mode: sourcePos not enabled', detail: { truncated: false, text: 'under b' },
    })
    const elsewhere = contributeEditor(read, 'voice.md', selectInside(outside), null)
    expect(elsewhere.levels).toStrictEqual([{ kind: 'file', id: '/abs/voice.md', label: 'voice.md', detail: { truncated: false } }])

    // T-U-027: a backward drag from "under c" up into "under b" anchors
    // at the END; the chain must come from the START ("under b" → Title › A › B).
    const backward = window.getSelection()!
    const target = container.querySelector('#target')!.firstChild!
    const last = container.querySelector('#last')!.firstChild!
    backward.setBaseAndExtent(last, 3, target, 2)
    expect(backward.anchorNode).toBe(last)
    const dragged = contributeEditor(read, 'voice.md', backward, null)
    expect(dragged.levels.map((level) => level.label)).toStrictEqual(['voice.md', 'Title', 'A', 'B', '(rendered selection)'])
    expect(dragged.levels.at(-1)!.detail?.text).toContain('der b')

    // A range that starts in the preview and ends outside it is not this panel's.
    const leaking = window.getSelection()!
    leaking.setBaseAndExtent(target, 0, outside.firstChild!, 4)
    const leaked = contributeEditor(read, 'voice.md', leaking, null)
    expect(leaked.levels).toStrictEqual([{ kind: 'file', id: '/abs/voice.md', label: 'voice.md', detail: { truncated: false } }])
    window.getSelection()?.removeAllRanges()
    const none = contributeEditor(read, 'voice.md', window.getSelection(), null)
    expect(none.levels).toHaveLength(1)
    container.remove(); outside.remove()
  })
})
