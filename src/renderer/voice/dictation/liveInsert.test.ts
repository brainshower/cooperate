// @vitest-environment jsdom
// Voice Models Test Plan T-I-013: words as you speak typed at the cursor (Build Spec C-09) — the run
// is replaced in place, the unsettled tail is tinted, the final text replaces the run as one edit,
// cancel takes it away, and a run the person changed (or a box that went away) is left alone.
// jsdom has no undo stack, so "one undo step" is shown here as the number of undoable edits
// (insertText calls, Monaco undo stops); voice-live-words.spec.ts T-E-008 presses undo in the app.
import { afterEach, expect, vi, test } from 'vitest'
const registry = vi.hoisted(() => ({ snapshot: null as unknown }))
vi.mock('../../lib/editor/activeEditorRegistry', () => ({ getEditorSnapshotForPanel: () => registry.snapshot }))
import { startLiveInsert } from './liveInsert'
import type { DictationTarget } from './target'

afterEach(() => { document.body.replaceChildren(); vi.useRealTimers(); delete (document as Partial<Document>).execCommand })

/** A text box whose execCommand insertText is counted (jsdom has none). */
function textBox(value: string, start: number, end = start) {
  const element = document.createElement('textarea')
  element.value = value
  document.body.append(element)
  element.focus()
  element.setSelectionRange(start, end)
  const edits: string[] = []
  document.execCommand = vi.fn((_command: string, _ui: boolean, text: string) => {
    edits.push(text)
    element.setRangeText(text, element.selectionStart!, element.selectionEnd!, 'end')
    return true
  }) as typeof document.execCommand
  const inputs = vi.fn()
  element.addEventListener('input', inputs)
  return { element, edits, inputs, target: { kind: 'field', element, start, end } as DictationTarget }
}
const tint = () => document.querySelector('[data-dictation-live-tint]')

test('T-I-013 a text box: the words replace themselves in place, with the newest tinted, and no undoable edit', () => {
  const { element, edits, inputs, target } = textBox('Draft: and more', 7)
  const live = startLiveInsert(target)
  expect(live.update({ settled: '', unsettled: 'first' })).toBe(true)
  expect(element.value).toBe('Draft: firstand more')
  expect(live.update({ settled: 'first words', unsettled: 'then a tail' })).toBe(true)
  expect(element.value).toBe('Draft: first words then a tailand more')
  // The page hears typing (React's onChange), but nothing went on the undo stack.
  expect(inputs).toHaveBeenCalledTimes(2)
  expect(edits).toEqual([])
  expect(tint()!.querySelector('.cate-dictation-inserted')!.textContent).toBe('then a tail')
  expect(element.classList.contains('cate-dictation-field')).toBe(true)
})

test('T-I-013 a text box: the final text replaces the run as one edit, from the text before dictation', () => {
  const { element, edits, target } = textBox('Draft: ', 7)
  const live = startLiveInsert(target)
  live.update({ settled: 'first', unsettled: 'second' })
  expect(live.finish('The final text.')).toBe(true)
  expect(element.value).toBe('Draft: The final text.')
  expect(edits).toEqual(['The final text.'])
  expect(tint()).toBeNull()
})

test('T-I-013 a text box: cancel takes the run away, and a selection the words replaced comes back', () => {
  const { element, edits, target } = textBox('keep this replaced keep that', 10, 18)
  const live = startLiveInsert(target)
  live.update({ settled: '', unsettled: 'spoken' })
  expect(element.value).toBe('keep this spoken keep that')
  live.clear()
  expect(element.value).toBe('keep this replaced keep that')
  expect(edits).toEqual([])
  expect(tint()).toBeNull()
})

test('T-I-013 a text box the person changed is left alone: typing stops and the final text goes to the pop-up', () => {
  const { element, edits, target } = textBox('Draft: ', 7)
  const live = startLiveInsert(target)
  live.update({ settled: '', unsettled: 'spoken' })
  element.value = 'Draft: spoken and typed by hand'
  expect(live.update({ settled: 'spoken', unsettled: 'more' })).toBe(false)
  expect(element.value).toBe('Draft: spoken and typed by hand')
  expect(live.finish('Final.')).toBe(false)
  live.clear()
  expect(element.value).toBe('Draft: spoken and typed by hand')
  expect(edits).toEqual([])
})

test('T-I-013 a text box that went away stops the typing', () => {
  const { element, target } = textBox('', 0)
  const live = startLiveInsert(target)
  live.update({ settled: '', unsettled: 'spoken' })
  element.remove()
  expect(live.update({ settled: 'spoken', unsettled: '' })).toBe(false)
  expect(live.finish('Final.')).toBe(false)
})

test('T-I-013 an editable page: one text node in place of the selection, tail tinted; final is one edit; cancel restores', () => {
  const highlights = new Map<string, unknown>()
  vi.stubGlobal('CSS', { highlights })
  vi.stubGlobal('Highlight', class { constructor(readonly range: Range) {} })
  const element = document.createElement('div')
  element.contentEditable = 'true'
  element.innerHTML = 'Hello <b>bold</b> world'
  Object.defineProperty(element, 'isContentEditable', { value: true })
  document.body.append(element)
  const range = document.createRange()
  range.setStart(element.querySelector('b')!.firstChild!, 0); range.setEnd(element.querySelector('b')!.firstChild!, 4)
  const target = { kind: 'editable', element, range } as DictationTarget
  const live = startLiveInsert(target)
  expect(live.update({ settled: 'said', unsettled: 'so far' })).toBe(true)
  expect(element.textContent).toBe('Hello said so far world')
  expect((highlights.get('cate-dictation') as { range: Range }).range.toString()).toBe('so far')
  live.update({ settled: 'said so far', unsettled: '' })
  expect(element.textContent).toBe('Hello said so far world')
  expect(highlights.has('cate-dictation')).toBe(false)
  live.clear()
  expect(element.innerHTML).toBe('Hello <b>bold</b> world')
  vi.unstubAllGlobals()
})

test('T-I-013 the code editor: live edits and the final one sit between two undo stops — one undo step', () => {
  vi.useFakeTimers()
  const lines = ['let x = ']
  const model = { isDisposed: () => false, getLineCount: () => lines.length, getLineContent: (n: number) => lines[n - 1] }
  const order: string[] = []
  const editor = {
    getModel: () => model, getRawOptions: () => ({}), pushUndoStop: () => { order.push('stop'); return true },
    executeEdits: vi.fn((_source: string, [edit]: { range: { startColumn: number; endColumn: number }; text: string }[]) => {
      order.push(`edit:${edit.text}`)
      lines[0] = lines[0].slice(0, edit.range.startColumn - 1) + edit.text + lines[0].slice(edit.range.endColumn - 1)
      return true
    }),
    createDecorationsCollection: vi.fn(() => ({ clear: () => {} })),
  }
  registry.snapshot = { editor, model }
  const selection = { startLineNumber: 1, startColumn: 9, endLineNumber: 1, endColumn: 9 }
  const live = startLiveInsert({ kind: 'monaco', workspaceId: 'w', panelId: 'p', editor, model, selection } as unknown as DictationTarget)
  live.update({ settled: '', unsettled: 'one' })
  live.update({ settled: 'one', unsettled: 'two' })
  expect(lines[0]).toBe('let x = one two')
  expect(editor.createDecorationsCollection).toHaveBeenLastCalledWith([{ range: { startLineNumber: 1, startColumn: 13, endLineNumber: 1, endColumn: 16 },
    options: { inlineClassName: 'cate-dictation-inserted' } }])
  expect(live.finish('42')).toBe(true)
  expect(lines[0]).toBe('let x = 42')
  expect(order).toEqual(['stop', 'edit:one', 'edit:one two', 'edit:42', 'stop'])
})

// DGAP-017: in the agent chat box the ring goes around the rounded box a person sees, not the bare
// textarea inside it, while recording and for the brief highlight after the final text.
test('T-I-013 a field inside a ring host: the host carries the dictation ring, the field doesn\'t, until the run ends', () => {
  vi.useFakeTimers()
  const { element, target } = textBox('Draft: ', 7)
  const host = document.createElement('div')
  host.dataset.dictationRingHost = ''
  document.body.append(host)
  host.append(element)
  element.focus(); element.setSelectionRange(7, 7)
  const live = startLiveInsert(target)
  expect(live.update({ settled: '', unsettled: 'spoken' })).toBe(true)
  expect(host.classList.contains('cate-dictation-field')).toBe(true)
  expect(element.classList.contains('cate-dictation-field')).toBe(false)
  expect(live.finish('Spoken.')).toBe(true)
  expect(host.classList.contains('cate-dictation-field')).toBe(true)
  vi.advanceTimersByTime(1500)
  expect(host.classList.contains('cate-dictation-field')).toBe(false)
  const cancelled = startLiveInsert({ ...target, start: element.value.length, end: element.value.length } as DictationTarget)
  cancelled.update({ settled: '', unsettled: 'more' })
  expect(host.classList.contains('cate-dictation-field')).toBe(true)
  cancelled.clear()
  expect(host.classList.contains('cate-dictation-field')).toBe(false)
  expect(element.classList.contains('cate-dictation-field')).toBe(false)
})
