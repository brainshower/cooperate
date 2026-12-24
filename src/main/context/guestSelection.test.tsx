import { afterEach, beforeAll, expect, vi, test } from 'vitest'
import { installSelectionReader } from './guestSelection'

vi.mock('electron', () => ({ session: {} }))
vi.mock('../extensions/proxyServer', () => ({ getProxyOrigin: () => undefined }))

const read = () => (globalThis as typeof globalThis & { cooperateReadSelection: () => unknown }).cooperateReadSelection()

beforeAll(installSelectionReader)
afterEach(() => {
  window.getSelection()?.removeAllRanges()
  document.body.replaceChildren()
})

test('returns the common item and exact backwards DOM selection', () => {
  document.body.innerHTML = '<section data-context-id="group" data-context-label="Group"><p data-context-id="a" data-context-label="First">One word</p><p data-context-id="b" data-context-label="Second">Two words</p></section>'
  const first = document.querySelector('[data-context-id=a]')!.firstChild!
  const second = document.querySelector('[data-context-id=b]')!.firstChild!
  const selection = window.getSelection()!
  selection.setBaseAndExtent(second, 3, first, 3)
  expect(read()).toStrictEqual({ items: [{ id: 'group', label: 'Group' }], text: ' wordTwo' })
  selection.setBaseAndExtent(first, 8, first, 3)
  expect(read()).toStrictEqual({ items: [{ id: 'group', label: 'Group' }, { id: 'a', label: 'First' }], text: ' word' })
})

test('reads highlighted editor text and omits password values', () => {
  document.body.innerHTML = '<section data-context-id="note" data-context-label="Note"><textarea>Draft a message</textarea><input type="password" value="secret"></section>'
  const textarea = document.querySelector('textarea')!
  textarea.focus()
  textarea.setSelectionRange(6, 15)
  expect(read()).toStrictEqual({ items: [{ id: 'note', label: 'Note' }], text: 'a message' })
  const password = document.querySelector('input')!
  password.focus()
  password.select()
  expect(read()).toStrictEqual({ items: [{ id: 'note', label: 'Note' }], text: '' })
})

test('uses a single declared selection when nothing inside the guest has focus', () => {
  document.body.innerHTML = '<p data-context-id="a" data-context-label="First" data-context-selected="true"></p><p data-context-id="b" data-context-label="Second"></p>'
  expect(read()).toStrictEqual({ items: [{ id: 'a', label: 'First' }], text: '' })
  document.querySelector('[data-context-id=b]')!.setAttribute('data-context-selected', 'true')
  expect(read()).toStrictEqual({ items: [], text: '' })
})
