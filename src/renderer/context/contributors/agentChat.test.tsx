// jsdom: message-level addressing from a DOM selection in the Pi thread (REQ-018).
// Test Plan: context-service §4.1.18
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CodingMessage } from '../../../agent/renderer/codingStore'
import type { PanelState } from '../../../shared/types'
import { useCateAgentStore } from '../../../agent/renderer/agentChatStore'
import { useChatsStore } from '../../stores/chatsStore'
import { cateAgentContributor, contributeAgent, messageLabel } from './agentChat'

const at = new Date(2026, 8, 21, 14, 3, 20).getTime()
const messages: CodingMessage[] = [
  { type: 'user', id: 'm-1', text: 'hello', createdAt: at - 60_000 },
  { type: 'assistant', id: 'm-2', text: 'reply', streaming: false, createdAt: at },
  { type: 'assistant', id: 'm-3', text: 'no time', streaming: false },
]

function select(element: Element): Selection {
  const range = document.createRange()
  range.selectNodeContents(element)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
  return selection
}

describe('cateAgent contributor', () => {
  it('T-U-032 selection in a row with data-message-id → message(id, "assistant, 14:03"); no timestamp → role only; composer selection → no message level', () => {
    const panel = document.createElement('div')
    panel.setAttribute('data-panel-host', 'p-7')
    panel.innerHTML = '<div data-message-id="m-1" data-message-role="user"><span>hello</span></div>'
      + '<div data-message-id="m-2" data-message-role="assistant"><span id="two">reply text here</span></div>'
      + '<div data-message-id="m-3" data-message-role="assistant"><span id="three">no time</span></div>'
      + '<div data-message-id="m-9" data-message-role="tool"><span id="tool">tool output</span></div>'
      + '<div data-message-id="m-10" data-message-role="system"><span id="system">system note</span></div>'
      + '<div data-message-id="m-2"><textarea id="composer">draft</textarea></div>'
    document.body.appendChild(panel)
    const base = { sessionId: 'chat-1', sessionLabel: 'Coding — voice POC', messages, panelElement: panel }

    const focused = contributeAgent({ ...base, selection: null })
    expect(focused.levels).toStrictEqual([{ kind: 'session', id: 'chat-1', label: 'Coding — voice POC', detail: { truncated: false } }])

    const selected = contributeAgent({ ...base, selection: select(panel.querySelector('#two')!) })
    expect(selected.levels).toStrictEqual([
      { kind: 'session', id: 'chat-1', label: 'Coding — voice POC' },
      { kind: 'message', id: 'm-2', label: 'assistant, 14:03', detail: { truncated: false, text: 'reply text here' } },
    ])
    expect(JSON.stringify(selected)).not.toContain('hello')

    const untimed = contributeAgent({ ...base, selection: select(panel.querySelector('#three')!) })
    expect(untimed.levels[1]).toMatchObject({ id: 'm-3', label: 'assistant' })

    const composer = panel.querySelector<HTMLTextAreaElement>('#composer')!
    const range = document.createRange()
    range.selectNode(composer)
    const selection = window.getSelection()!
    selection.removeAllRanges(); selection.addRange(range)
    const inComposer = contributeAgent({ ...base, selection })
    expect(inComposer.levels.map((level) => level.kind)).toStrictEqual(['session'])

    expect(messageLabel(undefined, 'assistant')).toBe('assistant')
    // REQ-018 AC3 admits `user` or `assistant` only — a tool call or a
    // system note is part of the assistant's turn.
    const tool = contributeAgent({ ...base, selection: select(panel.querySelector('#tool')!) })
    expect(tool.levels[1]).toMatchObject({ kind: 'message', id: 'm-9', label: 'assistant', detail: { text: 'tool output' } })
    const system = contributeAgent({ ...base, selection: select(panel.querySelector('#system')!) })
    expect(system.levels[1]).toMatchObject({ id: 'm-10', label: 'assistant' })
    expect(messageLabel({ type: 'tool', id: 't-1', createdAt: at } as never)).toBe('assistant, 14:03')
    expect(messageLabel(undefined, 'tool')).toBe('assistant')
    expect(messageLabel(undefined, undefined)).toBe('assistant')
    // A panel with no chat: the session id is null, never the panel id.
    const noChat = contributeAgent({ ...base, sessionId: null, sessionLabel: 'Pi', selection: null })
    expect(noChat.levels).toStrictEqual([{ kind: 'session', id: null, label: 'Pi', detail: { truncated: false } }])
    panel.remove()
  })

  afterEach(() => { vi.restoreAllMocks() })

  it('T-U-032 through cateAgentContributor: no active chat → session(null, panel title); the store read throwing → the same level with the error in diagnostics', () => {
    const piPanel: PanelState = { id: 'p-7', type: 'cateAgent', title: 'Pi', isDirty: false, owner: null, creatorActorId: 'human:me' }
    const ctx = { workspaceId: 'ws', windowId: 1, selection: null, panelElement: null }
    useCateAgentStore.setState({ activeChatByPanel: {} })
    const noChat = cateAgentContributor(piPanel, ctx)
    expect(noChat.levels).toStrictEqual([{ kind: 'session', id: null, label: 'Pi', detail: { truncated: false } }])
    expect(noChat.error).toBeUndefined()

    // With a chat: the chat id and title.
    useCateAgentStore.setState({ activeChatByPanel: { 'p-7': 'chat-1' } })
    useChatsStore.setState({ chatsByRoot: { '/root': [{ id: 'chat-1', title: 'Coding — voice POC' } as never] } })
    expect(cateAgentContributor(piPanel, ctx).levels).toStrictEqual([{ kind: 'session', id: 'chat-1', label: 'Coding — voice POC', detail: { truncated: false } }])

    // The store throwing in the identity read: session(null, …), never the
    // panel id, and the failure only in `error` (REQ-005 AC4).
    vi.spyOn(useCateAgentStore, 'getState').mockImplementation(() => { throw new Error('store gone') })
    const thrown = cateAgentContributor(piPanel, ctx)
    expect(thrown.levels).toStrictEqual([{ kind: 'session', id: null, label: 'Pi', detail: { truncated: false } }])
    expect(thrown.error).toBe('store gone')
    expect(JSON.stringify(thrown.levels)).not.toContain('p-7')
  })
})
