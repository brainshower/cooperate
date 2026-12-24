import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { ReplyCards } from './ReplyCardList'
import { useReplyCardsStore } from './replyCardsStore'
import { buildContextHtml, buildContextToken, type ContextEnvelope } from '../../shared/contextCapture'
import { useVoiceUIStore } from '../../renderer/voice/voiceRuntime'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const chatKey = 'reply-list-test'
const store = useReplyCardsStore.getState()
let host: HTMLDivElement
let root: Root
const editComposer = (edit: () => void) => edit()

function render() {
  act(() => root.render(<ReplyCards chatKey={chatKey} editComposer={editComposer} />))
}

function paste(editor: HTMLTextAreaElement, text: string, html = '') {
  const event = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'clipboardData', { value: { getData: (type: string) => type === 'text/html' ? html : text } })
  act(() => { editor.dispatchEvent(event) })
  return event.defaultPrevented
}

beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  store.clear(chatKey)
  useReplyCardsStore.setState({ focusRequest: null })
  useVoiceUIStore.setState({ pendingDictations: [] })
  vi.restoreAllMocks()
})

test.each([
  { caseName: 'a clipped card', top: 270, height: 60, initialScroll: 0, expectedScroll: 30 },
  { caseName: 'a visible card', top: 90, height: 60, initialScroll: 40, expectedScroll: 40 },
  { caseName: 'an oversized card', top: 40, height: 350, initialScroll: 0, expectedScroll: 90 },
])('reveals $caseName inside the reply list', ({ top, height, initialScroll, expectedScroll }) => {
  store.add(chatKey, { quote: 'First quote', sourceMessageId: 'first' })
  render()
  const list = host.querySelector<HTMLElement>('[data-reply-card]')!.parentElement!
  Object.defineProperty(list, 'clientHeight', { value: 300 })
  list.scrollTop = initialScroll
  host.scrollTop = 125
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockReturnValue(top)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(height)

  act(() => { store.add(chatKey, { quote: 'Next quote', sourceMessageId: 'next' }) })

  expect(list.scrollTop).toBe(expectedScroll)
  expect(host.scrollTop).toBe(125)
  expect(document.activeElement).toBe(host.querySelector('textarea'))
})

test('opens a collapsed list and focuses the last of several added replies', () => {
  store.add(chatKey, { quote: 'First quote', sourceMessageId: 'first' })
  render()
  act(() => host.querySelector('button')!.click())
  expect(host.querySelector('[data-reply-card]')).toBeNull()

  let lastId: string
  act(() => {
    store.add(chatKey, { quote: 'Second quote', sourceMessageId: 'second' })
    lastId = store.add(chatKey, { quote: 'Last quote', sourceMessageId: 'last' })
  })

  const lastEditor = host.querySelector(`[data-reply-card="${lastId!}"] textarea`)
  expect(lastEditor).not.toBeNull()
  expect(document.activeElement).toBe(lastEditor)
})

test('shows pending dictation on its reply card without transferring it to a different card', () => {
  const other = store.add(chatKey, { quote: 'Other quote', sourceMessageId: 'first' })
  const active = store.add(chatKey, { quote: 'Quoted passage', sourceMessageId: 'second' })
  render()
  const button = (id: string, label: string) => host.querySelector<HTMLButtonElement>(`[data-reply-card="${id}"] button[aria-label="${label}"]`)
  const editor = host.querySelector<HTMLTextAreaElement>('textarea')!
  act(() => useVoiceUIStore.setState({ pendingDictations: [{ sessionId: 'reply', since: Date.now(), element: editor }] }))
  expect(button(active, 'Turning speech into text…')?.disabled).toBe(true)
  act(() => store.setEditing(chatKey, other))
  expect(button(other, 'Dictate')?.disabled).toBe(false)
  expect(button(other, 'Turning speech into text…')).toBeNull()
})

test('pastes any copied context into the active reply card as a removable, persistent chip', () => {
  const board: ContextEnvelope = {
    capturedAt: '2026-11-27T15:00:00.000Z',
    path: [{ kind: 'workspace', id: 'ws', label: 'Workspace' }, { kind: 'extension', id: 'sticky-board', label: 'Sticky Board' }],
    rendering: { windowId: 1, panel: { id: 'board', type: 'extension' }, location: null },
  }
  const file: ContextEnvelope = {
    ...board,
    path: [board.path[0], { kind: 'file', id: 'readme.md', label: 'readme.md' }],
    rendering: { windowId: 1, panel: { id: 'editor', type: 'editor' }, location: null },
  }
  const other = store.add(chatKey, { quote: 'Other quote', sourceMessageId: 'first' })
  const active = store.add(chatKey, { quote: 'Quoted passage', sourceMessageId: 'second' })
  store.setReply(chatKey, active, 'Add this to the plan.')
  render()
  const activeCard = () => host.querySelector(`[data-reply-card="${active}"]`)!
  const chips = () => [...activeCard().querySelectorAll('[data-testid="context-chip"]')]
  const editor = activeCard().querySelector('textarea')!
  editor.setSelectionRange(4, 8)

  expect(paste(editor, 'ordinary text', '<b>ordinary text</b>')).toBe(false)
  expect(paste(editor, buildContextToken(board))).toBe(false)
  expect(paste(editor, buildContextToken(board), buildContextHtml(board))).toBe(true)
  expect(paste(editor, buildContextToken(board), buildContextHtml(board))).toBe(true)
  expect(paste(editor, buildContextToken(file), buildContextHtml(file))).toBe(true)
  expect(chips().map((chip) => chip.querySelector('.ctx-label')?.textContent)).toStrictEqual(['Sticky Board', 'readme.md'])
  expect(host.querySelector(`[data-reply-card="${other}"] [data-testid="context-chip"]`)).toBeNull()
  expect(editor.value).toBe('Add this to the plan.')
  expect([editor.selectionStart, editor.selectionEnd]).toStrictEqual([4, 8])

  act(() => root.unmount())
  useReplyCardsStore.setState({ byChat: {}, editing: {} })
  root = createRoot(host)
  render()
  expect(activeCard().querySelector('textarea')).toBeNull()
  expect(chips()).toHaveLength(2)
  act(() => chips()[0].querySelector('button')!.click())
  expect(chips()).toHaveLength(1)
  expect(store.cards(chatKey).find((card) => card.id === active)?.attachments?.map((attachment) => attachment.envelope)).toStrictEqual([file])
})
