import { afterEach, describe, expect, it } from 'vitest'
import { assemble } from '../assemble'
import { DEFAULT_CAPTURE_CONFIG, encodePromptedText } from '../../../shared/contextCapture'
import type { PanelState } from '../../../shared/types'
import { hasSelection, takeVoiceCapture } from '../../../agent/renderer/voice/voiceCapture'
import { contributeDocument, documentContributor } from './document'

afterEach(() => { window.getSelection()?.removeAllRanges(); document.body.innerHTML = '' })

describe('Word document selection capture', () => {
  function setup() {
    const panel = document.createElement('div')
    panel.innerHTML = '<div class="docx-content"><p>First paragraph</p><p>Second paragraph</p></div><p>Panel controls</p>'
    document.body.append(panel)
    const content = panel.querySelector('.docx-content')!
    const first = content.querySelectorAll('p')[0].firstChild!
    const second = content.querySelectorAll('p')[1].firstChild!
    const outside = panel.lastElementChild!.firstChild!
    const selection = window.getSelection()!
    const capture = (type: 'docx' | 'pdf' | 'image' = 'docx', rendered = type) =>
      contributeDocument('/abs/memo.docx', 'memo.docx', type, 2, { page: 2, documentType: rendered }, selection, panel)
    return { panel, first, second, outside, selection, capture }
  }

  it('captures forward and backward selections spanning rendered elements', () => {
    const { first, second, selection, capture } = setup()
    selection.setBaseAndExtent(first, 6, second, 6)
    const forward = capture()
    expect(forward.levels).toStrictEqual([
      { kind: 'file', id: '/abs/memo.docx', label: 'memo.docx' },
      { kind: 'selection', id: null, label: '(rendered selection)', range: null,
        rangeUnavailable: 'Word document: no source range', detail: { truncated: false, text: selection.toString() } },
    ])
    expect(selection.toString()).toContain('paragraph')
    selection.setBaseAndExtent(second, 6, first, 6)
    expect(capture()).toStrictEqual(forward)
    expect(capture('pdf', 'docx')).toStrictEqual(forward)
    expect(capture('docx', 'pdf').levels.at(-1)?.kind).toBe('page')
    expect(capture('image').levels).toHaveLength(1)
  })

  it('ignores collapsed, outside, and cross-boundary selections', () => {
    const { first, outside, selection, capture } = setup()
    for (const [start, startOffset, end, endOffset] of [
      [first, 2, first, 2], [outside, 0, outside, 5], [first, 0, outside, 5],
    ] as const) {
      selection.setBaseAndExtent(start, startOffset, end, endOffset)
      expect(capture().levels).toStrictEqual([{ kind: 'file', id: '/abs/memo.docx', label: 'memo.docx', detail: { truncated: false } }])
    }
  })

  it('passes the file and truncated selection through the context envelope and prompt', () => {
    const { panel, selection, capture } = setup()
    const content = panel.querySelector('.docx-content')!
    content.textContent = 'x'.repeat(DEFAULT_CAPTURE_CONFIG.leafTextBudget + 1)
    selection.selectAllChildren(content)
    const envelope = assemble(
      { workspaceId: 'ws', workspaceName: 'Workspace', windowId: 1, panel: { id: 'p', type: 'document' }, location: null },
      { levels: capture().levels }, '2026-01-01T00:00:00.000Z', DEFAULT_CAPTURE_CONFIG,
    )
    expect(envelope.path.at(-2)).toMatchObject({ kind: 'file', id: '/abs/memo.docx' })
    expect(envelope.path.at(-1)?.detail).toStrictEqual({ text: 'x'.repeat(DEFAULT_CAPTURE_CONFIG.leafTextBudget), truncated: true })
    expect(encodePromptedText('Explain this', [envelope])).toContain('x'.repeat(DEFAULT_CAPTURE_CONFIG.leafTextBudget))
  })

  it('takes the same selected text in a voice capture before the selection changes', async () => {
    const { panel, first, selection } = setup()
    selection.setBaseAndExtent(first, 0, first, 5)
    const record: PanelState = { id: 'p', type: 'document', title: 'memo.docx', filePath: '/abs/memo.docx', documentType: 'docx', isDirty: false, owner: null, creatorActorId: 'human:me' }
    const pending = takeVoiceCapture({
      now: () => '2026-01-01T00:00:00.000Z', windowId: () => 1,
      workspace: () => ({ id: 'ws', name: 'Workspace' }), activePanel: () => record,
      panelById: () => record, contributorFor: () => documentContributor, location: () => null,
      selection: () => selection, panelElement: () => panel, send: () => {},
    })
    selection.removeAllRanges()
    const result = await pending.ready
    expect(result?.source).toBe('voice')
    expect(result?.envelope.path.at(-1)?.detail?.text).toBe('First')
    expect(hasSelection(result?.envelope)).toBe(true)
    expect(encodePromptedText('Explain this', [result!.envelope])).toContain('First')
  })
})
