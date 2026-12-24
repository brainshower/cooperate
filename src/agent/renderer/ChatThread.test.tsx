// Test Plan: pi-agent-panel §4.3.1, pi-agent-panel §4.3.3
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, vi, test } from 'vitest'
import { ChatThread } from './ChatThread'
import { highlightChatRow } from './chatJump'
import { contributeAgent } from '../../renderer/context/contributors/agentChat'
import type { EventMessage } from '../../shared/chatEvents'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

test('T-U-083 renders a separate event row in the chat rhythm, highlights it, and excludes selected event text from capture', () => {
  vi.useFakeTimers()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const message: EventMessage = { type: 'event', id: 'event-1', event: { kind: 'goal', at: '2026-09-27T12:00:00Z', actorId: 'a', from: null, to: 'a private display event', by: { kind: 'human', name: 'you' } } }
  try {
    act(() => root.render(<ChatThread messages={[{ type: 'event', id: 'spawn-mapping', event: { kind: 'spawn', at: '2026-09-27T12:00:00Z', toolCallId: 'spawn-tool', workers: [] } }, message]} running={false} scrollKey="event-test" />))
    expect(host.querySelectorAll('[data-message-role="event"]')).toHaveLength(1)
    expect(host.querySelector('[data-message-id="spawn-mapping"]')).toBeNull()
    const row = host.querySelector<HTMLElement>('[data-message-role="event"]')!
    expect(row.parentElement!.classList.contains('space-y-3')).toBe(true)
    expect(host.querySelector('[data-pi-transcript]')!.classList.contains('px-4')).toBe(true)
    highlightChatRow(row)
    expect(row.hasAttribute('data-jump-highlight')).toBe(true)
    act(() => vi.advanceTimersByTime(2000))
    expect(row.hasAttribute('data-jump-highlight')).toBe(false)
    const range = document.createRange()
    range.selectNodeContents(row)
    const selection = window.getSelection()!
    selection.removeAllRanges(); selection.addRange(range)
    const captured = contributeAgent({ sessionId: 'chat', sessionLabel: 'chat', messages: [message], selection, panelElement: host })
    expect(captured.levels.map(level => level.kind)).toStrictEqual(['session'])
    expect(row.querySelector('[aria-label="Copy message"]')).toBeNull()
  } finally {
    act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.useRealTimers()
  }
})

test('T-U-106 displays ordinary Worker-return prose and hides only the structured delivery', () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  const host = document.createElement('div'); document.body.append(host)
  const root = createRoot(host)
  try {
    act(() => root.render(<ChatThread messages={[
      { type: 'user', id: 'plain', text: 'Worker X returned: this is my own message' },
      { type: 'user', id: 'marked', text: '<cate-worker-result actor="x"/>\nWorker X returned: hidden delivery' },
    ]} running={false} scrollKey="marker-test" />))
    expect(host.textContent).toContain('Worker X returned: this is my own message')
    expect(host.textContent).not.toContain('hidden delivery')
    expect(host.querySelectorAll('[data-message-role="user"]')).toHaveLength(1)
  } finally { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals() }
})

test('T-U-028 a search jump waits for the messages, then highlights the row; with no such row it gives up after the wait', async () => {
  const { requestChatJump, CHAT_JUMP_WAIT_MS } = await import('./chatJumpRequests')
  vi.useFakeTimers()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  Element.prototype.scrollIntoView ??= function () {}
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    const found = vi.fn()
    act(() => root.render(<ChatThread jumpChatId="chat-1" messages={[]} running={false} scrollKey="jump-test" />))
    act(() => requestChatJump({ chatId: 'chat-1', role: 'assistant', entryId: 'a1', text: 'Acme keeps', terms: ['Acme'] }, found))
    expect(found).not.toHaveBeenCalled()
    act(() => root.render(<ChatThread jumpChatId="chat-1" messages={[{ type: 'assistant', id: 'm1', entryId: 'a1', text: 'Acme keeps the price.', streaming: false }]} running={false} scrollKey="jump-test" />))
    expect(found).toHaveBeenCalledWith(true)
    expect(host.querySelector('[data-entry-id="a1"]')!.hasAttribute('data-jump-highlight')).toBe(true)

    // Restoring a quick chat replaces the cached row with the saved one.
    act(() => root.render(<ChatThread jumpChatId="chat-1" messages={[{ type: 'assistant', id: 'saved', entryId: 'a1', text: 'Acme keeps the price.', streaming: false }]} running={false} scrollKey="jump-test" />))
    expect(host.querySelector('[data-message-id="saved"]')!.hasAttribute('data-jump-highlight')).toBe(true)
    const transcript = host.querySelector<HTMLElement>('.overflow-y-auto')!
    Object.defineProperties(transcript, { scrollHeight: { value: 1400 }, clientHeight: { value: 400 } })
    transcript.scrollTop = 35
    const missing = vi.fn()
    act(() => requestChatJump({ chatId: 'chat-1', role: 'user', entryId: 'gone', text: 'not in this chat' }, missing))
    act(() => vi.advanceTimersByTime(CHAT_JUMP_WAIT_MS + 300))
    expect(missing).toHaveBeenCalledWith(false)
    expect(transcript.scrollTop).toBe(1000)
    // Another chat's request is left alone.
    const other = vi.fn()
    act(() => requestChatJump({ chatId: 'chat-2', role: 'user', text: 'Acme' }, other))
    act(() => vi.advanceTimersByTime(300))
    expect(other).not.toHaveBeenCalled()
  } finally {
    act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.useRealTimers()
  }
})

test('bounds message actions to the transcript and confirms removal from the selected anchor', () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const remove = vi.fn()
  let narrow = false
  const geometry = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute('data-pi-transcript')) return narrow ? new DOMRect(540, 40, 160, 500) : new DOMRect(360, 40, 340, 500)
    if (this.getAttribute('aria-haspopup') === 'menu') return new DOMRect(658, 110, 24, 24)
    if (this.getAttribute('role') === 'menu') return new DOMRect(0, 0, narrow ? 144 : 196, 50)
    return new DOMRect()
  })
  const menu = () => document.querySelector<HTMLElement>('[role="menu"]')!
  const row = () => host.querySelector<HTMLElement>('[data-message-id="keep"]')!
  const button = (label: string) => [...document.querySelectorAll('button')].find(element => element.textContent === label)!
  const open = () => {
    act(() => host.querySelector<HTMLButtonElement>('[aria-label="Message actions"]')!.click())
    act(() => button('Remove later messages…').click())
  }
  try {
    act(() => root.render(<ChatThread messages={[
      { type: 'user', id: 'keep', text: 'Keep this message' },
      { type: 'user', id: 'later', text: 'Remove this one' },
    ]} running={false} scrollKey="remove-history-test" historyAnchors={{ keep: 'pi-entry', later: 'pi-later' }} onRemoveAfter={remove} />))
    expect(host.querySelectorAll('[aria-label="Message actions"]')).toHaveLength(1)
    act(() => row().querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!.click())
    expect(menu().style.left).toBe('486px')
    expect(menu().style.maxWidth).toBe('324px')
    expect(menu().className).toContain('[&_button]:min-h-[28px]')
    act(() => host.querySelector('[data-pi-transcript]')!.dispatchEvent(new Event('scroll')))
    expect(menu()).toBeNull()
    narrow = true
    act(() => row().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 690, clientY: 150 })))
    expect(menu().style.left).toBe('548px')
    expect(menu().style.maxWidth).toBe('144px')
    act(() => window.dispatchEvent(new Event('resize')))
    expect(menu()).toBeNull()
    open()
    act(() => button('Cancel').click())
    expect(remove).not.toHaveBeenCalled()
    open()
    act(() => button('Remove messages').click())
    expect(remove).toHaveBeenCalledExactlyOnceWith('pi-entry')
  } finally {
    act(() => root.unmount())
    host.remove()
    geometry.mockRestore()
    vi.unstubAllGlobals()
  }
})
