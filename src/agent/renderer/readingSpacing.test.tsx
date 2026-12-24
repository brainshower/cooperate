// Agent reading transcript — user message spacing in ordinary and timeline rows
// Test Plan: agent-ui-redesign §4.1.1
import { readFileSync } from 'node:fs'
import { URL as NodeURL } from 'node:url'
import { render, screen, within } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { emptyTimeline } from '../../shared/timeline'
import { ChatThread } from './ChatThread'
import type { CodingMessage } from './codingStore'
import { TimelineContext } from './timeline/TimelineShading'

// Vitest stubs CSS imports. Give jsdom the stylesheet to test its computed styles.
const readingStyles = readFileSync(new NodeURL('./reading.css', import.meta.url), 'utf8')

// Requirement: REQ-001: The first user row and a consecutive user row shall each reserve 3em above the message.
test('T-U-26.1.112 the first user row gets the same margin as the next user row', () => {
  render(<>
    <style>{readingStyles}</style>
    <main data-reading-area>
      <div data-pi-transcript>
        <div data-message-role="user" data-testid="first">First prompt</div>
        <div data-message-role="user" data-testid="next">Another prompt</div>
      </div>
    </main>
  </>)

  expect(['first', 'next'].map(id => getComputedStyle(screen.getByTestId(id)).marginTop))
    .toStrictEqual(['3em', '3em'])
})

// Requirement: REQ-001: A user row inside a timeline section shall reserve 3em above the message after an answer card.
test('T-I-26.1.31 the follow-up after a card keeps its margin in a timeline section', () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  const messages: CodingMessage[] = [
    { type: 'user', id: 'first', text: 'Record the notes.' },
    { type: 'tool', id: 'write', toolCallId: 'write', name: 'write', args: { path: 'Notes.md' }, status: 'success', result: '' },
    { type: 'assistant', id: 'answer', text: 'I saved the notes.', streaming: false },
    { type: 'user', id: 'follow-up', text: 'Check the date.' },
  ]
  const timeline = {
    ...emptyTimeline('notes'),
    sentThrough: 2,
    entries: [{ id: 'part', start: 1, startEntryId: 'first', startedAt: 0, label: 'Notes' }],
  }
  render(<>
    <style>{readingStyles}</style>
    <main data-reading-area>
      <TimelineContext.Provider value={{ data: timeline, active: 0, onActive: () => {} }}>
        <ChatThread messages={messages} running={false} scrollKey="reading-spacing" details="shown" />
      </TimelineContext.Provider>
    </main>
  </>)

  const rows = screen.getAllByTestId('message-role-user')
  expect(screen.getByRole('button', { name: 'Open Notes.md' })).toBeVisible()
  expect(within(rows[1]).getByText('Check the date.')).toBeVisible()
  expect(getComputedStyle(rows[1]).marginTop).toBe('3em')
})
