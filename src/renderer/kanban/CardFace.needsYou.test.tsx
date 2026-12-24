import React, { act } from 'react'
import { afterEach, expect, vi, test } from 'vitest'
vi.mock('./ActorDot', () => ({ ActorDot: () => null, useActorPresentation: () => ({ fill: '#123456' }) }))
vi.mock(import('../interrupts/NeedsInputSection'), () => ({ revealInterrupt: vi.fn() }))
import CardFace from './CardFace'
import { card } from './fixtures.test-support'
import { useInterruptStore } from '../interrupts/interruptStore'
import { revealInterrupt } from '../interrupts/NeedsInputSection'
import { render, click, type Rendered } from '../../agent/renderer/test-support/overviewFixtures'
let view: Rendered | undefined
afterEach(() => { view?.unmount(); view = undefined; useInterruptStore.setState({ pending: [], resolvedIds: [] }); vi.clearAllMocks() })
test('T-I-069 a Kanban card with three pending questions shows one count-free pill and reveals the first without opening the card', () => {
  const value = card({ blocked_on: 'human', linked_interrupts: ['q1', 'q2', 'q3'] })
  useInterruptStore.setState({ pending: ['q1', 'q2', 'q3'].map(id => ({ id, state: 'pending', sourceCard: value.id, actor: { id: 'ask' }, askerPanelId: 'ask-panel' })) as never })
  const open = vi.fn()
  view = render(<CardFace card={value} now={Date.now()} longRunningAfter={60} writable={false} onOpen={open} />)
  expect(view.host.querySelectorAll('[data-panel-needs-input]')).toHaveLength(1)
  const pill = view.host.querySelector<HTMLButtonElement>('[data-panel-needs-input]')!
  expect(pill.textContent).toBe('Needs You')
  expect(pill.getAttribute('aria-label')).toBe('Needs You')
  expect(pill.querySelector('[data-needs-you-count]')).toBeNull()
  click(pill)
  expect(revealInterrupt).toHaveBeenCalledExactlyOnceWith('q1')
  expect(open).not.toHaveBeenCalled()
  act(() => useInterruptStore.setState({ pending: useInterruptStore.getState().pending.map(record => ({ ...record, seenAt: 10 })) }))
  expect(view.host.querySelector('[data-panel-needs-input]')).toBeNull()
})
