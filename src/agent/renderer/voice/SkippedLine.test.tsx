// Test Plan: voice-interface §4.3.12
import { afterEach, expect, it, test } from 'vitest'
import { MessageRow } from '../ChatMessageRow'
import type { CodingMessage } from '../codingStore'
import { SkippedLine } from './SkippedLine'
import { voiceThread } from './voiceThread'
import { render, type Rendered } from './test-support/voiceFixtures'

let views: Rendered[] = []
afterEach(() => { views.forEach(view => view.unmount()); views = [] })
const show = (element: React.ReactElement) => { const view = render(element); views.push(view); return view.host }

const user = (id: string, text: string): CodingMessage => ({ type: 'user', id, text })
const tool = (id: string, status: 'success' | 'error', error?: string): CodingMessage => ({ type: 'tool', id, toolCallId: id, name: 'map_apply', args: {}, status, ...(error ? { error } : {}) })
const skip = (toolCallId: string): CodingMessage => ({ type: 'event', id: `skip-${toolCallId}`, event: { kind: 'voice-skip', at: '2026-09-29T14:11:00.000Z', toolName: 'map_apply', toolCallId } })

test('T-U-094 the voice-skip event renders "Skipped", the struck tool name and "— same as the previous call", with no status or error colour', () => {
  const host = show(<MessageRow msg={skip('t2')} />)
  const line = host.querySelector('[data-voice-skipped]')!
  expect(line.getAttribute('data-voice-skipped')).toBe('map_apply')
  expect(line.querySelector('[data-activity-family]')).not.toBeNull()
  expect(line.textContent).toBe('Skippedmap_apply— same as the previous call')
  expect(line.querySelector('svg')).not.toBeNull()
  expect(line.querySelector('.voice-skipped-tool')!.textContent).toBe('map_apply')
  // Neutral: nothing on it names a status, an error or a failure.
  const markup = line.outerHTML
  expect(markup).not.toMatch(/status-|text-danger|text-warning|failed|error|activity-orange|voice-new|voice-continue/)
  expect(line.getAttribute('role')).toBeNull()
  // The same component stands alone.
  expect(show(<SkippedLine toolName="board_add" />).textContent).toBe('Skippedboard_add— same as the previous call')
})

test("T-U-094 the line stands in the blocked call's place, and that call's error row is not shown", () => {
  const thread = voiceThread([
    user('u1', 'Add a Bugs child under this.'), tool('t1', 'success'),
    user('u2', 'Add a Bugs child under Beta feedback triage.'),
    tool('t2', 'error', 'Skipped: this call is identical to your previous call'),
    { type: 'assistant', id: 'a2', text: "That's the same as the last change, so I skipped it.", streaming: false },
    skip('t2'),
  ])
  expect(thread.map(row => row.id)).toStrictEqual(['u1', 't1', 'u2', 'skip-t2', 'a2'])
  expect(thread.some(row => row.type === 'tool' && row.status === 'error')).toBe(false)
  const host = show(<div>{thread.map(row => <MessageRow key={row.id} msg={row} />)}</div>)
  expect(host.querySelectorAll('[data-voice-skipped]')).toHaveLength(1)
  expect(host.textContent).not.toContain('identical to your previous call')
  expect(host.querySelector('.text-danger')).toBeNull()
  // The call that ran keeps its ordinary tool row.
  expect(host.textContent).toContain('map_apply')
})

test('T-U-094 a skip whose call row has not arrived holds its own place; a call that was not skipped keeps its error row', () => {
  const early = voiceThread([user('u1', 'again'), skip('t9')])
  expect(early.map(row => row.id)).toStrictEqual(['u1', 'skip-t9'])
  const failed = voiceThread([user('u1', 'go'), tool('t1', 'error', 'No such node')])
  expect(failed.map(row => row.id)).toStrictEqual(['u1', 't1'])
})
