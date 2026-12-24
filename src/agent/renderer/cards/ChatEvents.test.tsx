import React, { act } from 'react'
import { afterEach, expect, test } from 'vitest'
import { MessageRow } from '../ChatMessageRow'
import { render, seed, overview, stubElectron, type Rendered } from '../test-support/overviewFixtures'
import { isWorkerResultDelivery, workerResultMarker } from '../../../shared/workerResultMarker'
let view: Rendered | undefined
afterEach(() => { view?.unmount(); view = undefined })
test('T-U-087 return cards use Markdown and failed source styling', () => {
  view = render(<MessageRow msg={{ type: 'event', id: 'r', event: { kind: 'return', at: '2026-09-27T14:00:00Z', actorId: 'worker', name: 'Lookup', outcome: 'failed', summary: '**Could not** read `plan.md`', failure: { source: 'tool-call', text: 'Access denied' } } }} />)
  expect(view.host.querySelector('strong')!.textContent).toBe('Could not')
  expect(view.host.querySelector('code')!.textContent).toBe('plan.md')
  expect(view.host.textContent).toContain('Lookup returned · failed')
  expect(view.host.textContent).toContain('Why it failed · last failed tool call')
  expect(view.host.querySelector('[data-chat-event]')!.firstElementChild!.getAttribute('style')).toContain('var(--status-failed)')
})
test('T-U-088 goal cards share slim anatomy and strike the old goal', () => {
  view = render(<MessageRow msg={{ type: 'event', id: 'g', event: { kind: 'goal', at: '2026-09-27T14:00:00Z', actorId: 'worker', subject: 'Lookup', from: 'Old', to: 'New', by: { kind: 'agent', name: 'Lead' } } }} />)
  const card = view.host.querySelector<HTMLElement>('[data-chat-event="goal"]')!
  expect(card.querySelector('[data-activity-family="agents"]')).not.toBeNull()
  act(() => card.querySelector<HTMLElement>('[aria-label="Expand details"]')!.click())
  expect(card.textContent).toContain('for Lookup, by Lead')
  expect([...card.querySelectorAll<HTMLElement>('div')].find(node => node.textContent === 'Old')!.style.textDecoration).toBe('line-through')
})
test('T-U-128 close is a divider and spawn mappings have no own row', () => {
  view = render(<><MessageRow msg={{ type: 'event', id: 's', event: { kind: 'spawn', at: '', toolCallId: 's', workers: [] } }} /><MessageRow msg={{ type: 'event', id: 'c', event: { kind: 'close', at: '2026-09-27T14:00:00Z', actorId: 'w', name: 'Lookup', how: 'window closed by you' } }} /></>)
  expect(view.host.children).toHaveLength(1)
  const line = view.host.firstElementChild as HTMLElement
  expect(line.querySelector('[data-activity-family="agents"]')).not.toBeNull()
  expect(line.textContent).toContain('ClosedLookup')
})
test('T-U-085 partial spawn preserves declined worker with no navigation link', () => {
  stubElectron(); seed(overview({ actor: { id: 'w', name: 'Started', workspaceId: 'ws', host: 'pi', panelId: 'p', color: '#3b82f6' } }))
  view = render(<MessageRow msg={{ type: 'tool', id: 's', toolCallId: 'spawn', name: 'spawn_agent', args: {}, status: 'success', result: JSON.stringify({ spawnResults: [{ started: true, actorId: 'w', name: 'Started', role: 'reader', goal: 'Read' }, { started: false, name: 'Declined', role: 'reader', goal: 'Read more', reason: 'you declined' }] }) }} />)
  expect(view.host.textContent).toContain('Spawned 1 of 2 sub-agents')
  expect(view.host.textContent).toContain('Not started · you declined')
  expect(view.host.querySelectorAll('button')).toHaveLength(1)
})
test('T-U-106 structured prefix alone identifies delivery; ordinary user prose survives', () => {
  expect(isWorkerResultDelivery(`${workerResultMarker('w')}\nWorker W returned: {}`)).toBe(true)
  expect(isWorkerResultDelivery('Worker W returned: {}')).toBe(false)
  expect(isWorkerResultDelivery('Please explain <cate-worker-result actor="w"/>')).toBe(false)
})
test('a spawn reason a person reads comes from the result code; any other reason is the stored text', () => {
  stubElectron()
  view = render(<MessageRow msg={{ type: 'tool', id: 's', toolCallId: 'spawn', name: 'spawn_agent', args: {}, status: 'success', result: JSON.stringify({ spawnResults: [{ started: false, name: 'A', role: 'reader', goal: 'Read', code: 'spawn-declined', reason: 'stored text' }, { started: false, name: 'B', role: 'reader', goal: 'Read', code: 'provider-unavailable', reason: 'stored text' }, { started: false, name: 'C', role: 'reader', goal: 'Read', code: 'name-taken', reason: "Name 'C' is already taken" }] }) }} />)
  expect(view.host.textContent).toContain('Not started · you declined')
  expect(view.host.textContent).toContain('Not started · Connect a provider before spawning workers')
  expect(view.host.textContent).toContain("Not started · Name 'C' is already taken")
  expect(view.host.textContent).not.toContain('stored text')
})
