// Test Plan: phase-5-multi-agent-research §4.3
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, vi, test } from 'vitest'
vi.mock('./ActorDot', () => ({ ActorDot: () => null, useActorPresentation: () => ({ fill: '#123456' }) }))
import CardFace from './CardFace'
import { card } from './fixtures.test-support'
import { stalledIdleMinutes } from '../../main/boards/stalled'

test('T-U-5.3.02 renders the shared evaluation independently of interrupt records and clears on activity', () => {
  let now = Date.parse('2026-09-15T00:06:00Z')
  const value = card({ assignee: 'agent:pi:alice', last_activity_at: '2026-09-15T00:00:00Z' })
  const props = { now, longRunningAfter: 60, writable: false, onOpen: vi.fn() }
  const evaluated = () => ({ ...value, stalledIdleMinutes: stalledIdleMinutes(value, false, 5, true, now) })
  expect(renderToStaticMarkup(<CardFace {...props} card={evaluated()} />)).toContain('no activity 6m')
  // No Interrupt store is supplied: removing its record cannot affect the face.
  now += 60_000
  expect(renderToStaticMarkup(<CardFace {...props} card={evaluated()} />)).toContain('no activity 7m')
  value.last_activity_at = new Date(now).toISOString()
  expect(renderToStaticMarkup(<CardFace {...props} card={evaluated()} />)).not.toContain('no activity')
})

test('T-U-5.3.02 Done has no inactivity line when the store omits stalledIdleMinutes', () => {
  const value = card({ assignee: 'agent:pi:alice', last_activity_at: '2026-09-15T00:00:00Z' })
  const now = Date.parse('2026-09-15T00:10:00Z')
  const evaluated = { ...value, stalledIdleMinutes: stalledIdleMinutes(value, true, 5, true, now) }
  expect(evaluated.stalledIdleMinutes).toBeUndefined()
  expect(renderToStaticMarkup(<CardFace card={evaluated} terminal now={now} longRunningAfter={60} writable={false} onOpen={vi.fn()} />)).not.toContain('no activity')
})
