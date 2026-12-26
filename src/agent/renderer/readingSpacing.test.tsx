// Agent reading transcript — user message spacing in ordinary and timeline rows
// Test Plan: agent-ui-redesign §4.1.1
import { readFileSync } from 'node:fs'
import { URL as NodeURL } from 'node:url'
import { render, screen, within } from '@testing-library/react'
import { expect, test, vi } from 'vitest'
import { emptyTimeline } from '../../shared/timeline'
import { ChatThread } from './ChatThread'
import type { CodingMessage } from './codingStore'
import { fileWith } from '../../shared/timeline/fixtures'
import { TimelineContext, TimelineShading } from './timeline/TimelineShading'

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

// Requirement: REQ-001: A shaded prompt shall keep the turn gap outside its tint.
test('T-U-26.1.113 a timeline prompt starts 16px inside its own shading', () => {
  render(<>
    <style>{readingStyles}</style>
    <main data-reading-area>
      <div data-pi-transcript>
        <TimelineShading data={fileWith(1, 1)} active={0} onActive={() => {}} turns={[1]}>
          {[<div key="prompt" data-message-role="user">Check the date.</div>]}
        </TimelineShading>
      </div>
    </main>
  </>)
  const row = screen.getByText('Check the date.')
  expect(getComputedStyle(row).paddingTop).toBe('16px')
  expect(getComputedStyle(row).marginTop).toBe('3em')
})

// Requirement: REQ-001: A prompt following a pause shall retain separate shading when the reply arrives.
test('T-I-26.1.32 a reply after a pause leaves the prompt in its own tint', () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  const messages: CodingMessage[] = [
    { type: 'user', id: 'first', text: 'Record the notes.', createdAt: 1 },
    { type: 'assistant', id: 'answer', text: 'Saved.', streaming: false, createdAt: 2 },
    { type: 'user', id: 'second', text: 'Check the date.', createdAt: 7200002 },
  ]
  const timeline = fileWith(1, 2)
  const thread = (rows: CodingMessage[]) => (
    <main data-reading-area>
      <style>{readingStyles}</style>
      <TimelineContext.Provider value={{ data: timeline, active: 0, onActive: () => {} }}>
        <ChatThread messages={rows} running scrollKey="pause" details="hidden" />
      </TimelineContext.Provider>
    </main>
  )
  const view = render(thread(messages))
  const prompt = screen.getByText('Check the date.')
  expect(screen.getByRole('separator')).toBeVisible()
  view.rerender(thread([...messages, { type: 'assistant', id: 'date', text: 'Tuesday.', streaming: true }]))
  expect(screen.getByText('Tuesday.')).toBeVisible()
  const shade = screen.getAllByTestId('timeline-prompt')[1]
  expect(shade).toContainElement(prompt)
  expect(shade).not.toHaveTextContent('Tuesday.')
  const meta = within(shade).getByTestId('user-message-meta')
  expect(getComputedStyle(meta).paddingRight).toBe('14px')
})
