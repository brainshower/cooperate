type Field = HTMLInputElement | HTMLTextAreaElement
/** Words as you speak typed so far: a field's value before them and what was typed, or the
 *  text node standing in for an editable selection (with the selection's own content). */
type Live = { before: string; typed: string } | { node: Text; removed: DocumentFragment; typed: string }
/** `tint`: the marks over the words that may still change, laid over the page (Build Spec C-09). */
type Target =
  | { element: Field; start: number; end: number; live?: Live; tint?: HTMLElement[] }
  | { element: HTMLElement; range: Range; live?: Live; tint?: HTMLElement[] }

/** Serialized into a private Chromium world in the guest. Keep this function
 * self-contained. Only a boolean crosses back, never the field or its value.
 * `live` types words as you speak in place of the last ones (no undo entry), the last `tail`
 * characters (the words that may still change) tinted with `tint`, the dictation colour; `insert`
 * then replaces them with the final text as one edit, and `release` takes them away. */
export function guestDictationEdit(action: 'capture' | 'insert' | 'release' | 'live', id: string, text?: string, tail?: number, tint?: string): boolean {
  const world = globalThis as typeof globalThis & { cateDictationTargets?: Map<string, Target> }
  const targets = world.cateDictationTargets ??= new Map()

  function focusedElement(): Element | null {
    let element = document.activeElement
    while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement
    return element
  }
  function selectionFor(element: HTMLElement): Selection | null {
    const root = element.getRootNode() as Document | (ShadowRoot & { getSelection?: () => Selection | null })
    return root.getSelection?.() ?? document.getSelection()
  }
  function available(element: HTMLElement): boolean {
    if (!element.isConnected || element.ownerDocument !== document) return false
    let ancestor: Element | null = element
    while (ancestor) {
      if (ancestor.matches('[inert], [aria-disabled="true"], [aria-readonly="true"], .xterm, .xterm-helper-textarea')) return false
      ancestor = ancestor.parentElement ?? (ancestor.getRootNode() as ShadowRoot).host ?? null
    }
    return true
  }
  function isField(element: HTMLElement): element is Field {
    return (element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement)
      && !element.readOnly && !element.matches(':disabled')
      && element.selectionStart !== null && element.selectionEnd !== null
  }
  function hasRange(element: HTMLElement, range: Range): boolean {
    return element.contains(range.startContainer) && element.contains(range.endContainer)
  }

  if (action === 'capture') {
    const element = focusedElement()
    if (!(element instanceof HTMLElement) || !available(element)) return false
    if (isField(element)) {
      targets.set(id, { element, start: element.selectionStart!, end: element.selectionEnd! })
      return true
    }
    if (!element.isContentEditable) return false
    // Use the editing host even if the focused element is a tabbable child.
    let editor = element
    while (editor.parentElement?.isContentEditable) editor = editor.parentElement
    const selection = selectionFor(editor)
    if (!selection?.rangeCount) return false
    const range = selection.getRangeAt(0)
    if (!hasRange(editor, range)) return false
    targets.set(id, { element: editor, range: range.cloneRange() })
    return true
  }

  const target = targets.get(id)
  /** Takes the tint marks off the page. */
  function untint(): void {
    for (const mark of target?.tint ?? []) mark.remove()
    if (target) target.tint = undefined
  }
  /** The page can't be styled from here (its own CSS, its policy), so the tint is laid over it as
   *  marks styled one property at a time: see-through, never in the way of a click. */
  function mark(rect: { left: number; top: number; width: number; height: number }): HTMLElement {
    const box = document.createElement('div')
    box.setAttribute('aria-hidden', 'true')
    box.dataset.cateDictationTint = ''
    Object.assign(box.style, { position: 'fixed', left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`,
      margin: '0', padding: '0', border: '0', pointerEvents: 'none', zIndex: '2147483646', boxSizing: 'border-box' })
    return box
  }
  function tintColor(): string {
    return `color-mix(in srgb, ${tint} 14%, transparent)`
  }
  /** A field can't colour part of its own text: a see-through copy of it, laid exactly over it,
   *  carries the tint on the words that may still change. */
  function tintField(element: Field, from: number, to: number): void {
    const style = getComputedStyle(element), rect = element.getBoundingClientRect()
    const overlay = mark(rect)
    for (const name of ['font', 'fontSize', 'fontFamily', 'fontWeight', 'lineHeight', 'letterSpacing', 'wordSpacing', 'textIndent', 'textTransform',
      'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
      'boxSizing', 'tabSize', 'direction', 'textAlign'] as const) overlay.style[name] = style[name]
    const area = element instanceof HTMLTextAreaElement
    Object.assign(overlay.style, { borderStyle: 'solid', borderColor: 'transparent', color: 'transparent', background: 'transparent', overflow: 'hidden',
      whiteSpace: area ? 'pre-wrap' : 'pre', overflowWrap: area ? 'break-word' : 'normal' })
    const value = element.value
    const words = document.createElement('span')
    Object.assign(words.style, { background: tintColor(), borderRadius: '3px' })
    words.textContent = value.slice(from, to)
    overlay.append(document.createTextNode(value.slice(0, from)), words, document.createTextNode(value.slice(to) + (area ? '\n' : '')))
    document.documentElement.append(overlay)
    overlay.scrollTop = element.scrollTop
    overlay.scrollLeft = element.scrollLeft
    target!.tint = [overlay]
  }
  /** An editable page: a mark over each line box of the words that may still change. */
  function tintRange(node: Text, from: number, to: number): void {
    const range = document.createRange()
    range.setStart(node, from); range.setEnd(node, to)
    const marks = [...(range.getClientRects?.() ?? [])].filter(rect => rect.width > 0 && rect.height > 0).map(rect => {
      const box = mark(rect)
      Object.assign(box.style, { background: tintColor(), borderRadius: '3px' })
      document.documentElement.append(box)
      return box
    })
    target!.tint = marks
  }
  // A run the person changed, or whose box went away, is left as it is.
  function liveIntact(live: Live): boolean {
    if (!target) return false
    if ('node' in live) return live.node.isConnected && target.element.contains(live.node) && live.node.data === live.typed
    if (!('start' in target)) return false
    const { before } = live, { start, end, element } = target
    return element.value === before.slice(0, start) + live.typed + before.slice(end)
  }
  function setValue(element: Field, value: string): void {
    const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(element, value)
    element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText' }))
  }
  /** Puts the text back as it was before the words; false when the run was changed. */
  function takeAway(live: Live): boolean {
    untint()
    if (!target || !liveIntact(live)) return false
    if ('node' in live) {
      if (live.removed.childNodes.length) live.node.replaceWith(live.removed)
      else live.node.remove()
    } else if ('start' in target) setValue(target.element, live.before)
    target.live = undefined
    return true
  }

  if (action === 'live') {
    untint()
    if (!target || typeof text !== 'string' || !text) return false
    const { element } = target
    if (!available(element)) return false
    if (target.live && !liveIntact(target.live)) return false
    // Only the newest words may still change: the tint covers them alone.
    const tinted = typeof tint === 'string' && typeof tail === 'number' && tail > 0 ? Math.min(tail, text.length) : 0
    if ('start' in target) {
      if (!isField(target.element) || target.end > target.element.value.length) return false
      const before = target.live && 'before' in target.live ? target.live.before : target.element.value
      const { maxLength } = target.element
      if (maxLength >= 0 && before.length - (target.end - target.start) + text.length > maxLength) return false
      setValue(target.element, before.slice(0, target.start) + text + before.slice(target.end))
      target.live = { before, typed: text }
      if (tinted) tintField(target.element, target.start + text.length - tinted, target.start + text.length)
      return true
    }
    if (!element.isContentEditable) return false
    if (target.live && 'node' in target.live) {
      target.live.node.data = text; target.live.typed = text
      if (tinted) tintRange(target.live.node, text.length - tinted, text.length)
      return true
    }
    if (!hasRange(element, target.range)) return false
    const range = target.range.cloneRange()
    const removed = range.extractContents()
    const node = document.createTextNode(text)
    range.insertNode(node)
    target.live = { node, removed, typed: text }
    if (tinted) tintRange(node, text.length - tinted, text.length)
    return true
  }

  targets.delete(id)
  untint()
  if (target?.live) {
    const intact = takeAway(target.live)
    // A changed run is the person's text now: the final words go to the pop-up instead.
    if (!intact && action === 'insert') return false
  }
  if (action === 'release' || !target || !text?.trim()) return false
  const { element } = target
  const previous = focusedElement()
  if (!available(element)) return false
  if ('range' in target
    ? !element.isContentEditable || !hasRange(element, target.range)
    : !isField(element) || target.end > target.element.value.length) return false
  try {
    if (previous !== element) element.focus({ preventScroll: true })
    if (focusedElement() !== element || !available(element)) return false
    if ('range' in target) {
      const selection = selectionFor(element)
      if (!selection || !element.isContentEditable || !hasRange(element, target.range)) return false
      selection.removeAllRanges()
      selection.addRange(target.range)
    } else {
      if (!isField(target.element) || target.end > target.element.value.length) return false
      // Chromium may truncate at maxlength. Keep the full transcript available
      // in the popup if the entire edit will not fit.
      const { maxLength, value } = target.element
      if (maxLength >= 0 && value.length - (target.end - target.start) + text.length > maxLength) return false
      target.element.setSelectionRange(target.start, target.end)
    }
    return document.execCommand('insertText', false, text)
  } finally {
    if (previous instanceof HTMLElement && previous !== element && previous.isConnected) {
      previous.focus({ preventScroll: true })
    }
  }
}
