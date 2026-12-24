// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { guestDictationEdit } from './guestDictationEdit'

function field(value: string) {
  const element = document.createElement('textarea')
  document.body.append(element)
  element.value = value
  element.focus()
  return element
}

afterEach(() => {
  delete (document as Partial<Document>).execCommand
  document.body.replaceChildren()
  for (const tint of document.querySelectorAll('[data-cate-dictation-tint]')) tint.remove()
})

it('restores the captured selection for a single native edit and gives focus back', () => {
  const original = field('alpha beta gamma')
  original.setSelectionRange(6, 10)
  expect(guestDictationEdit('capture', 'original')).toBe(true)
  const other = field('other')
  document.execCommand = vi.fn(() => {
    expect(document.activeElement).toBe(original)
    expect([original.selectionStart, original.selectionEnd]).toStrictEqual([6, 10])
    return true
  })

  expect(guestDictationEdit('insert', 'original', 'spoken')).toBe(true)
  expect(document.execCommand).toHaveBeenCalledExactlyOnceWith('insertText', false, 'spoken')
  expect(document.activeElement).toBe(other)
  expect(guestDictationEdit('insert', 'original', 'duplicate')).toBe(false)
})

it.each(['removed', 'readonly', 'disabled'] as const)('rejects a target that is %s at completion', change => {
  const original = field('alpha')
  expect(guestDictationEdit('capture', change)).toBe(true)
  if (change === 'removed') original.remove()
  if (change === 'readonly') original.readOnly = true
  if (change === 'disabled') original.disabled = true
  const other = field('other')
  document.execCommand = vi.fn()

  expect(guestDictationEdit('insert', change, 'spoken')).toBe(false)
  expect(document.execCommand).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(other)
})

it('leaves the full transcript for fallback when the field would truncate it', () => {
  const original = field('alpha')
  original.maxLength = 8
  original.setSelectionRange(5, 5)
  expect(guestDictationEdit('capture', 'limited')).toBe(true)
  document.execCommand = vi.fn()

  expect(guestDictationEdit('insert', 'limited', ' spoken')).toBe(false)
  expect(document.execCommand).not.toHaveBeenCalled()
  expect(original.value).toBe('alpha')
})

// Voice Models Test Plan T-I-014: words as you speak in a web page, through the guest's own script.
it('T-I-014 live words replace themselves in a page field with no undo entry; the final text is one edit', () => {
  const element = field('Draft: ')
  element.setSelectionRange(7, 7)
  expect(guestDictationEdit('capture', 'live-field')).toBe(true)
  const inputs = vi.fn()
  element.addEventListener('input', inputs)
  document.execCommand = vi.fn((_command: string, _ui: boolean, text: string) => {
    element.setRangeText(text, element.selectionStart!, element.selectionEnd!, 'end'); return true
  }) as typeof document.execCommand
  expect(guestDictationEdit('live', 'live-field', 'first')).toBe(true)
  expect(guestDictationEdit('live', 'live-field', 'first second')).toBe(true)
  expect(element.value).toBe('Draft: first second')
  expect(inputs).toHaveBeenCalledTimes(2)
  expect(document.execCommand).not.toHaveBeenCalled()
  expect(guestDictationEdit('insert', 'live-field', 'The final text.')).toBe(true)
  expect(element.value).toBe('Draft: The final text.')
  expect(document.execCommand).toHaveBeenCalledExactlyOnceWith('insertText', false, 'The final text.')
})

it('T-I-014 release takes the live words away; a run the page changed is left alone and the final text is refused', () => {
  const element = field('keep ')
  element.setSelectionRange(5, 5)
  expect(guestDictationEdit('capture', 'cancelled')).toBe(true)
  guestDictationEdit('live', 'cancelled', 'spoken')
  expect(guestDictationEdit('release', 'cancelled')).toBe(false)
  expect(element.value).toBe('keep ')

  expect(guestDictationEdit('capture', 'changed')).toBe(true)
  guestDictationEdit('live', 'changed', 'spoken')
  element.value = 'keep spoken, edited by hand'
  document.execCommand = vi.fn(() => true)
  expect(guestDictationEdit('live', 'changed', 'spoken more')).toBe(false)
  expect(guestDictationEdit('insert', 'changed', 'The final text.')).toBe(false)
  expect(element.value).toBe('keep spoken, edited by hand')
  expect(document.execCommand).not.toHaveBeenCalled()
})

it('T-I-014 live words in an editable page stand in for the selection, which comes back on release', () => {
  const editor = document.createElement('div')
  editor.contentEditable = 'true'
  Object.defineProperty(editor, 'isContentEditable', { value: true })
  editor.innerHTML = 'Hello <b>bold</b> world'
  editor.tabIndex = 0
  document.body.append(editor)
  editor.focus()
  const range = document.createRange()
  range.selectNodeContents(editor.querySelector('b')!)
  document.getSelection()!.removeAllRanges(); document.getSelection()!.addRange(range)
  expect(guestDictationEdit('capture', 'page')).toBe(true)
  expect(guestDictationEdit('live', 'page', 'spoken')).toBe(true)
  expect(guestDictationEdit('live', 'page', 'spoken words')).toBe(true)
  expect(editor.textContent).toBe('Hello spoken words world')
  guestDictationEdit('release', 'page')
  expect(editor.innerHTML).toBe('Hello <b>bold</b> world')
})

it('T-I-014 in a page field only the words that may still change are tinted, over the field; the tint goes with the run', () => {
  const element = field('Draft: ')
  element.setSelectionRange(7, 7)
  expect(guestDictationEdit('capture', 'tinted-field')).toBe(true)
  const tints = () => [...document.querySelectorAll<HTMLElement>('[data-cate-dictation-tint]')]
  expect(guestDictationEdit('live', 'tinted-field', 'first second', 6, '#2dd4bf')).toBe(true)
  expect(tints()).toHaveLength(1)
  const words = tints()[0].querySelector('span')!
  expect(words.textContent).toBe('second')
  expect(words.style.background).toContain('rgb(45, 212, 191)')
  expect(words.style.borderRadius).toBe('3px')
  expect(tints()[0].textContent).toBe('Draft: first second\n')
  expect(tints()[0].style.pointerEvents).toBe('none')
  expect(tints()[0].getAttribute('aria-hidden')).toBe('true')
  // The next words replace the tint; settled words alone carry none.
  expect(guestDictationEdit('live', 'tinted-field', 'first second third', 5, '#2dd4bf')).toBe(true)
  expect(tints().map(tint => tint.querySelector('span')!.textContent)).toStrictEqual(['third'])
  expect(guestDictationEdit('live', 'tinted-field', 'first second third')).toBe(true)
  expect(tints()).toStrictEqual([])
  expect(guestDictationEdit('live', 'tinted-field', 'first second third four', 4, '#2dd4bf')).toBe(true)
  document.execCommand = vi.fn(() => true)
  guestDictationEdit('insert', 'tinted-field', 'The final text.')
  expect(tints()).toStrictEqual([])
})

it('T-I-014 in an editable page a mark lies over each line of the words that may still change; release takes it away', () => {
  const editor = document.createElement('div')
  editor.contentEditable = 'true'
  Object.defineProperty(editor, 'isContentEditable', { value: true })
  editor.textContent = 'Hello world'
  editor.tabIndex = 0
  document.body.append(editor)
  editor.focus()
  const range = document.createRange()
  range.setStart(editor.firstChild!, 6); range.setEnd(editor.firstChild!, 6)
  document.getSelection()!.removeAllRanges(); document.getSelection()!.addRange(range)
  expect(guestDictationEdit('capture', 'tinted-page')).toBe(true)
  // jsdom lays nothing out: the tail's line boxes are given.
  const measured: string[] = []
  Range.prototype.getClientRects = function (this: Range) {
    measured.push(this.toString())
    return [{ left: 10, top: 20, width: 60, height: 18 }, { left: 0, top: 0, width: 0, height: 0 }] as unknown as DOMRectList
  }
  try {
    expect(guestDictationEdit('live', 'tinted-page', 'first second', 6, 'rgb(45, 212, 191)')).toBe(true)
    expect(measured).toStrictEqual(['second'])
    const tints = () => [...document.querySelectorAll<HTMLElement>('[data-cate-dictation-tint]')]
    expect(tints()).toHaveLength(1)
    expect(tints()[0].style.left).toBe('10px')
    expect(tints()[0].style.background).toContain('rgb(45, 212, 191)')
    guestDictationEdit('release', 'tinted-page')
    expect(tints()).toStrictEqual([])
    expect(editor.textContent).toBe('Hello world')
  } finally {
    delete (Range.prototype as Partial<Range>).getClientRects
  }
})
