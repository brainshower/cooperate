// @vitest-environment jsdom
// Quick chat links — targeting a saved entry and reusing the live frame
// Test Plan: provenance-foundations §4.5.3
// NO-TRACE: Lower-level regression for the quick chat search and link journey.
import { render, screen } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { requestChatJump, settleChatJump } from '../chatJumpRequests'
import { QuickMessages } from './QuickMessages'

// Requirement: REQ-020 AC4: Opening an archived quick chat at an entry shall outline the target once its messages arrive.
test('a pending jump selects the saved entry even when two prompts are identical', () => {
  const done = vi.fn<(found: boolean) => void>()
  requestChatJump({ chatId: 'a', entryId: 'two', role: 'user', text: 'Which file?' }, done)
  try {
    const view = render(<QuickMessages chatId="a" messages={[]} running={false}/>)
    expect(done).not.toHaveBeenCalled()
    view.rerender(<QuickMessages chatId="a" messages={['one', 'two'].map(id => ({
      type: 'user' as const, id, entryId: id, text: 'Which file?'
    }))} running={false}/>)
    const rows = screen.getAllByText('Which file?')
    expect(rows[0]).not.toHaveAttribute('data-jump-highlight')
    expect(rows[1]).toHaveAttribute('data-jump-highlight', 'true')
    expect(done).toHaveBeenCalledExactlyOnceWith(true)
  } finally { settleChatJump('a', false) }
})

// Requirement: REQ-008 AC3: Previewing an already open quick chat shall retain one panel with its original layout.
test('a live quick chat preview reuses its existing frame', async () => {
  const { withPreview } = await import('../QuickOutcomeLines')
  const frames = [{ chatId: 'q', offset: { x: 50, y: 40 } }]
  expect(withPreview(frames, { id: 'q', after: ['q'] })).toStrictEqual(frames)
})

// Requirement: REQ-020 AC4: Opening a retained page read shall reveal and outline just the matching activity in a quick conversation.
test('a page read target reveals the matching saved tool without exposing other steps', () => {
  const done = vi.fn<(found: boolean) => void>()
  const messages = ['first', 'second'].map(id => ({
    type: 'tool' as const, id, entryId: id, toolCallId: 'read-' + id, name: 'browser_read',
    args: {}, status: 'success' as const, result: JSON.stringify({url: 'https://example.test/' + id}),
  }))
  requestChatJump({chatId: 'note', role: 'tool', toolCallId: 'read-second', entryId: 'second', text: ''}, done)
  try {
    const view = render(<QuickMessages chatId="note" messages={[]} running={false}/>)
    view.rerender(<QuickMessages chatId="note" messages={messages} running={false}/>)
    const step = screen.getByTestId('quick-chat-activity')
    expect(step).toBeVisible()
    expect(step).toHaveAttribute('data-entry-id', 'second')
    expect(step).toHaveAttribute('data-tool-call-id', 'read-second')
    expect(step).toHaveAttribute('data-jump-highlight', 'true')
    expect(done).toHaveBeenCalledExactlyOnceWith(true)
  } finally { settleChatJump('note', false) }
})
