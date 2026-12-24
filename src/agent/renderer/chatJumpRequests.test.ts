// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { findChatRow, pendingChatJump, requestChatJump, settleChatJump, subscribeChatJumps } from './chatJumpRequests'

function transcript(html: string): HTMLElement {
  const element = document.createElement('div')
  element.innerHTML = html
  return element
}
const THREAD = `
  <div data-message-id="m1" data-message-role="user" data-entry-id="u1">Which **vendor** quote holds?</div>
  <div data-message-id="m2" data-message-role="assistant">Acme keeps the price until March.</div>
  <div data-message-id="m3" data-message-role="tool" data-tool-call-id="call_fly">Web search</div>`

describe('finding the row', () => {
  it('T-U-027 by entry id, then tool call, then role and the start of the text; none when nothing matches', () => {
    const thread = transcript(THREAD)
    expect(findChatRow(thread, { chatId: 'c', role: 'user', entryId: 'u1', text: 'anything' })?.getAttribute('data-message-id')).toBe('m1')
    expect(findChatRow(thread, { chatId: 'c', role: 'tool', toolCallId: 'call_fly', text: '' })?.getAttribute('data-message-id')).toBe('m3')
    // Live replies have no entry id: matched by role and text, markdown marks ignored.
    expect(findChatRow(thread, { chatId: 'c', role: 'assistant', entryId: 'gone', text: 'Acme keeps   the price' })?.getAttribute('data-message-id')).toBe('m2')
    expect(findChatRow(thread, { chatId: 'c', role: 'user', text: 'Which *vendor* quote' })?.getAttribute('data-message-id')).toBe('m1')
    expect(findChatRow(thread, { chatId: 'c', role: 'user', text: 'Acme keeps the price' })).toBeNull()
    expect(findChatRow(thread, { chatId: 'c', role: 'tool', toolCallId: 'other', text: '' })).toBeNull()
  })
})

describe('pending requests', () => {
  afterEach(() => settleChatJump('c', false))
  it('a request waits for its chat, tells listeners, and a newer one replaces it', () => {
    const listener = vi.fn()
    const stop = subscribeChatJumps(listener)
    const first = vi.fn(), second = vi.fn()
    requestChatJump({ chatId: 'c', role: 'user', text: 'a' }, first)
    expect(pendingChatJump('c')?.target.text).toBe('a')
    requestChatJump({ chatId: 'c', role: 'user', text: 'b' }, second)
    expect(first).toHaveBeenCalledWith(false)
    expect(listener).toHaveBeenCalledTimes(2)
    settleChatJump('c', true)
    expect(second).toHaveBeenCalledWith(true)
    expect(pendingChatJump('c')).toBeUndefined()
    stop()
  })
})
