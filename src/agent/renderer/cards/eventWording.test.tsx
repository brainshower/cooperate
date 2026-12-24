// Close and goal cards render from the event's code; events saved before the
// code existed fall back to the English they were stored with.
import React from 'react'
import { afterEach, expect, vi, test } from 'vitest'
vi.mock(import('../chatShared'), async importOriginal => ({ ...await importOriginal<typeof import('../chatShared')>(), formatTime: vi.fn(() => 'CLOCK') }))
import { closeHowRef, type ChatEvent } from '../../../shared/chatEvents'
import { englishText } from '../../../shared/i18n'
import { render, click, type Rendered } from '../test-support/overviewFixtures'
import { CloseLine } from './CloseLine'
import { GoalEvent } from './GoalEvent'

let view: Rendered | undefined
afterEach(() => { view?.unmount(); view = undefined })
const at = '2026-09-27T14:32:00Z'

test('a close line reads from its cause, and from the stored words when there is none', () => {
  expect([closeHowRef({ code: 'window-closed' }), closeHowRef({ code: 'window-closed', by: 'Lead' }), closeHowRef({ code: 'ended' })].map(englishText))
    .toStrictEqual(['window closed by you', 'window closed by Lead', 'ended without returning'])
  const line = (event: Partial<Extract<ChatEvent, { kind: 'close' }>>) => {
    view?.unmount()
    view = render(<CloseLine event={{ kind: 'close', at, actorId: 'w', name: 'Worker', how: 'stored words', ...event }} />)
    return view.host.querySelector('[data-activity-meta]')!.textContent
  }
  expect(line({ cause: { code: 'window-closed' } })).toBe('window closed by you · CLOCK')
  expect(line({ cause: { code: 'window-closed', by: 'Lead' } })).toBe('window closed by Lead · CLOCK')
  expect(line({ cause: { code: 'ended' } })).toBe('ended without returning · CLOCK')
  expect(line({})).toBe('stored words · CLOCK')
})

test('a goal event names who set it from its code, and from the stored name when there is none', () => {
  const detail = (by: Extract<ChatEvent, { kind: 'goal' }>['by'], subject?: string) => {
    view?.unmount()
    view = render(<GoalEvent event={{ kind: 'goal', at, actorId: 'w', from: null, to: 'Read', by, ...(subject ? { subject } : {}) }} />)
    click(view.host.querySelector('button[aria-expanded]')!)
    return view.host.querySelector('.activity-detail')!.firstElementChild!.textContent
  }
  expect(detail({ kind: 'human', name: 'stored', who: 'you' })).toBe('by you')
  expect(detail({ kind: 'agent', name: 'stored', who: 'agent' })).toBe('by the agent')
  expect(detail({ kind: 'agent', name: 'Lead' })).toBe('by Lead')
  expect(detail({ kind: 'human', name: 'you' })).toBe('by you')
  expect(detail({ kind: 'human', name: 'stored', who: 'you' }, 'Worker')).toBe('for Worker, by you')
  expect(detail({ kind: 'agent', name: 'stored', who: 'agent' }, 'Worker')).toBe('for Worker, by the agent')
  expect(detail({ kind: 'agent', name: 'Lead' }, 'Worker')).toBe('for Worker, by Lead')
})
