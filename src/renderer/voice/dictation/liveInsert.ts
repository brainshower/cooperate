import { getEditorSnapshotForPanel } from '../../lib/editor/activeEditorRegistry'
import type { SpeechWordsUpdate } from '../../../shared/voice'
import { dictationRingHost, insertDictation } from './insert'
import { contentEditable, editableField, type DictationTarget } from './target'

/** Words as you speak, typed at the dictation's cursor (Build Spec C-09). The words replace
 *  themselves in place as they change, without undo entries; the words that may still change
 *  carry the dictation tint. When dictation finishes, the final text replaces the whole run as
 *  one edit (one undo step); cancel takes the run away. If the person changed the text around
 *  it, or the box went away, the run is left alone and typing stops: the words then show in the
 *  pill and the final text in the pop-up. */
export interface LiveInsert {
  /** Types the words in place of the last ones; false when it can no longer type here. */
  update(words: SpeechWordsUpdate): boolean
  /** Replaces the run with the final text as one edit; false when it couldn't (the pop-up shows it). */
  finish(text: string): boolean
  /** Takes the run away, leaving the text as it was before dictation. */
  clear(): void
}

const FIELD_RING = 'cate-dictation-field'

function joined(words: SpeechWordsUpdate): { text: string; tail: number } {
  const settled = words.settled.trim(), unsettled = words.unsettled.trim()
  const text = settled && unsettled ? `${settled} ${unsettled}` : settled || unsettled
  return { text, tail: unsettled.length }
}

export function startLiveInsert(target: DictationTarget): LiveInsert {
  if (target.kind === 'field') return fieldInsert(target)
  if (target.kind === 'editable') return editableInsert(target)
  return monacoInsert(target)
}

// ---------------------------------------------------------------------------
// Text boxes: the value is set as the page would see typing (an input event), with no undo entry.

function setFieldValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(element, value)
  element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText' }))
}

function fieldInsert(target: Extract<DictationTarget, { kind: 'field' }>): LiveInsert {
  const { element, start, end } = target
  const before = element.value
  let typed: string | null = null
  let tint: FieldTint | undefined
  const expected = () => before.slice(0, start) + (typed ?? before.slice(start, end)) + before.slice(end)
  const usable = () => element.isConnected && !element.closest('[inert]') && editableField(element) && element.value === expected()
  // The ring goes around the box a person sees as the field (the agent chat box's rounded box).
  const ring = dictationRingHost(element)
  const stop = () => { tint?.remove(); tint = undefined; ring.classList.remove(FIELD_RING) }
  return {
    update(words) {
      if (!usable()) { stop(); return false }
      const { text, tail } = joined(words)
      setFieldValue(element, before.slice(0, start) + text + before.slice(end))
      typed = text
      // The caret follows the words.
      if (document.activeElement === element) element.setSelectionRange(start + text.length, start + text.length)
      ring.classList.add(FIELD_RING)
      tint ??= fieldTint(element)
      tint.show(element.value, start + text.length - tail, start + text.length)
      return true
    },
    finish(text) {
      if (typed === null) { stop(); return insertDictation(target, text) }
      if (!usable()) { stop(); return false }
      stop()
      setFieldValue(element, before)
      typed = null
      return insertDictation(target, text)
    },
    clear() {
      const typedBefore = typed !== null && usable()
      stop()
      if (typedBefore) { setFieldValue(element, before); typed = null }
    },
  }
}

interface FieldTint { show(value: string, from: number, to: number): void; remove(): void }

/** A text box can't colour part of its own text, so a see-through copy of the box, laid exactly
 *  over it, carries the tint on the words that may still change. */
function fieldTint(element: HTMLInputElement | HTMLTextAreaElement): FieldTint {
  const overlay = document.createElement('div')
  overlay.setAttribute('aria-hidden', 'true')
  overlay.dataset.dictationLiveTint = ''
  document.body.appendChild(overlay)
  const place = () => {
    const style = getComputedStyle(element), rect = element.getBoundingClientRect()
    const copied = ['font', 'fontSize', 'fontFamily', 'fontWeight', 'lineHeight', 'letterSpacing', 'wordSpacing', 'textIndent', 'textTransform',
      'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
      'boxSizing', 'tabSize', 'direction', 'textAlign'] as const
    for (const name of copied) overlay.style[name] = style[name]
    Object.assign(overlay.style, {
      position: 'fixed', left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`,
      margin: '0', borderStyle: 'solid', borderColor: 'transparent', color: 'transparent', background: 'transparent',
      overflow: 'hidden', pointerEvents: 'none', zIndex: '2147483646',
      whiteSpace: element instanceof HTMLTextAreaElement ? 'pre-wrap' : 'pre', overflowWrap: element instanceof HTMLTextAreaElement ? 'break-word' : 'normal',
    })
  }
  return {
    show(value, from, to) {
      place()
      overlay.replaceChildren(document.createTextNode(value.slice(0, from)))
      if (to > from) {
        const mark = document.createElement('span')
        mark.className = 'cate-dictation-inserted'
        mark.textContent = value.slice(from, to)
        overlay.append(mark)
      }
      overlay.append(document.createTextNode(value.slice(to) + (element instanceof HTMLTextAreaElement ? '\n' : '')))
      overlay.scrollTop = element.scrollTop
      overlay.scrollLeft = element.scrollLeft
    },
    remove() { overlay.remove() },
  }
}

// ---------------------------------------------------------------------------
// Editable pages: the words are one text node in place of the selection, tinted with the
// dictation highlight; the selection's own content comes back when the run goes.

const LIVE_HIGHLIGHT = 'cate-dictation'

function editableInsert(target: Extract<DictationTarget, { kind: 'editable' }>): LiveInsert {
  const { element } = target
  let node: Text | null = null
  let removed: DocumentFragment | null = null
  let typed = ''
  const usable = () => element.isConnected && !element.closest('[inert]') && contentEditable(element)
    && (!node || (node.isConnected && element.contains(node) && node.data === typed))
  const untint = () => { if (typeof CSS !== 'undefined' && 'highlights' in CSS) CSS.highlights.delete(LIVE_HIGHLIGHT) }
  const takeAway = () => {
    if (!node) return
    if (removed?.childNodes.length) node.replaceWith(removed)
    else node.remove()
    node = null; removed = null; typed = ''
  }
  return {
    update(words) {
      if (!usable()) { untint(); return false }
      const { text, tail } = joined(words)
      if (!node) {
        const range = target.range.cloneRange()
        if (!element.contains(range.startContainer) || !element.contains(range.endContainer)) return false
        removed = range.extractContents()
        node = document.createTextNode(text)
        range.insertNode(node)
      } else node.data = text
      typed = text
      if (typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined' && tail) {
        const range = document.createRange()
        range.setStart(node, text.length - tail); range.setEnd(node, text.length)
        CSS.highlights.set(LIVE_HIGHLIGHT, new Highlight(range))
      } else untint()
      return true
    },
    finish(text) {
      untint()
      if (!node) return insertDictation(target, text)
      if (!usable()) return false
      takeAway()
      return insertDictation(target, text)
    },
    clear() { untint(); if (usable()) takeAway() },
  }
}

// ---------------------------------------------------------------------------
// The code editor: every live edit and the final one sit between two undo stops, one undo step.

type EditorRange = Extract<DictationTarget, { kind: 'monaco' }>['selection']
type EditorModel = Extract<DictationTarget, { kind: 'monaco' }>['model']

/** The text in a range, from the model's lines. */
function valueIn(model: EditorModel, range: EditorRange): string {
  const lines: string[] = []
  for (let line = range.startLineNumber; line <= range.endLineNumber; line++) {
    const content = model.getLineContent(line)
    lines.push(content.slice(line === range.startLineNumber ? range.startColumn - 1 : 0, line === range.endLineNumber ? range.endColumn - 1 : content.length))
  }
  return lines.join('\n')
}

/** Where `text` ends up when typed at the start of `from`. */
function typedRange(from: EditorRange, text: string): EditorRange {
  const lines = text.split(/\r\n|\r|\n/)
  return { startLineNumber: from.startLineNumber, startColumn: from.startColumn, endLineNumber: from.startLineNumber + lines.length - 1,
    endColumn: lines.length === 1 ? from.startColumn + text.length : lines.at(-1)!.length + 1 }
}

function monacoInsert(target: Extract<DictationTarget, { kind: 'monaco' }>): LiveInsert {
  const { editor, model, selection } = target
  const original = valueIn(model, selection)
  let run: EditorRange = { ...selection }
  let typed: string | null = null
  let tint: { clear(): void } | undefined
  const usable = () => {
    const current = getEditorSnapshotForPanel(target.workspaceId, target.panelId)
    return current.editor === editor && current.model === model && editor.getModel() === model && !model.isDisposed?.()
      && !editor.getRawOptions?.().readOnly && !editor.getRawOptions?.().domReadOnly && !!editor.executeEdits
      && (typed === null || valueIn(model, run) === typed)
  }
  const edit = (text: string) => {
    const done = editor.executeEdits!('cate-dictation', [{ range: run, text, forceMoveMarkers: true }])
    if (done) run = typedRange(run, text)
    return done
  }
  return {
    update(words) {
      tint?.clear()
      if (!usable()) return false
      const { text, tail } = joined(words)
      // One undo stop before the first words; none between live edits.
      if (typed === null) editor.pushUndoStop?.()
      if (!edit(text)) return false
      typed = text
      if (tail && tail < run.endColumn) tint = editor.createDecorationsCollection?.([{ range: { ...run, startLineNumber: run.endLineNumber,
        startColumn: run.endColumn - tail }, options: { inlineClassName: 'cate-dictation-inserted' } }])
      return true
    },
    finish(text) {
      tint?.clear()
      if (typed === null) return insertDictation(target, text)
      if (!usable()) return false
      const done = edit(text)
      editor.pushUndoStop?.()
      typed = null
      if (!done) return false
      const shown = editor.createDecorationsCollection?.([{ range: run, options: { inlineClassName: 'cate-dictation-inserted' } }])
      if (shown) setTimeout(() => shown.clear(), 1500)
      return true
    },
    clear() {
      tint?.clear()
      if (typed === null || !usable()) return
      edit(original)
      editor.pushUndoStop?.()
      typed = null
    },
  }
}
