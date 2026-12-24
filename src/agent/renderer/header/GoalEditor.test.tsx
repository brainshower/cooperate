// Test Plan: pi-agent-panel §4.2.3
import React, { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, test } from 'vitest'
import { AgentHeader } from './AgentHeader'
import { GOAL_MAX } from './GoalEditor'
import { WS, click, key, overview, render, seed, stubElectron, type Rendered } from '../test-support/overviewFixtures'

let view: Rendered | undefined
let api: ReturnType<typeof stubElectron>
beforeEach(() => { api = stubElectron() })
afterEach(() => { view?.unmount(); view = undefined })

function open(goal: string | null = 'Compare three payment providers', extra: Parameters<typeof overview>[0] = {}) {
  const data = overview({ goal, ...extra })
  seed(data)
  view = render(<AgentHeader workspaceId={WS} actorId={data.actor.id} overview={data} stacked standalone />)
  // With a goal, the goal itself opens the editor; without one, the pencil on the status line (Voice REQ-044 c4).
  click(view.host.querySelector('[data-header-goal]') ?? view.host.querySelector('[data-goal-pencil="line"]'))
  return view.host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Goal"]')!
}
/** React listens for `input`; set the native value the way typing does. */
function type(field: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  act(() => { setter.call(field, value); field.dispatchEvent(new Event('input', { bubbles: true })) })
}
function paste(field: HTMLTextAreaElement, text: string) {
  const event = new Event('paste', { bubbles: true, cancelable: true }) as Event & { clipboardData: { getData(): string } }
  event.clipboardData = { getData: () => text }
  act(() => { field.dispatchEvent(event) })
}
const counter = () => view!.host.querySelector('[data-goal-counter]')!.textContent

describe('GoalEditor (REQ-029)', () => {
  it('T-U-067 typing and paste stop at 110, the counter shows from the start, Enter and blur save, Esc restores', async () => {
    let field = open()
    expect(field.value).toBe('Compare three payment providers')
    expect(field.selectionStart).toBe(0)
    expect(field.selectionEnd).toBe(field.value.length)
    expect(counter()).toBe('31 / 110')
    expect(view!.host.textContent).toContain('↵ save')
    expect(view!.host.textContent).toContain('Esc cancel')
    type(field, 'x'.repeat(110))
    type(field, 'x'.repeat(111))
    expect(field.value).toHaveLength(GOAL_MAX)
    expect(counter()).toBe('110 / 110')
    type(field, '')
    act(() => field.setSelectionRange(0, 0))
    paste(field, '🙂'.repeat(120))
    expect([...field.value]).toHaveLength(GOAL_MAX)
    type(field, 'Pick one provider for launch')
    await act(async () => key(field, 'Enter'))
    expect(api.agentSetGoal).toHaveBeenCalledWith('lead', 'Pick one provider for launch')
    expect(view!.host.querySelector('textarea')).toBeNull()

    view!.unmount(); view = undefined; api.agentSetGoal.mockClear()
    field = open()
    type(field, 'Saved by clicking away')
    await act(async () => { field.blur() })
    expect(api.agentSetGoal).toHaveBeenCalledWith('lead', 'Saved by clicking away')

    view!.unmount(); view = undefined; api.agentSetGoal.mockClear()
    field = open()
    type(field, 'Discarded')
    key(field, 'Escape')
    expect(api.agentSetGoal).not.toHaveBeenCalled()
    expect(view!.host.querySelector('[data-header-goal]')!.textContent).toBe('Compare three payment providers')
  })

  it('T-U-067 refuses mid-text overflow and clips only the pasted text, preserving the tail', () => {
    const original = 'A'.repeat(100) + 'END-OF-TXT'
    const field = open(original)
    act(() => field.setSelectionRange(5, 5))
    type(field, original.slice(0, 5) + 'Z' + original.slice(5))
    expect(field.value).toBe(original)
    act(() => field.setSelectionRange(5, 5))
    paste(field, 'PASTED')
    expect(field.value).toBe(original)
    act(() => field.setSelectionRange(5, 8))
    paste(field, '🙂🙂🙂🙂')
    expect(field.value).toBe(original.slice(0, 5) + '🙂🙂🙂' + original.slice(8))
    expect(counter()).toBe('110 / 110')
  })

  it('T-U-068 an empty goal is never saved; closed and read-only agents show no edit affordance', async () => {
    let field = open()
    type(field, '   ')
    await act(async () => key(field, 'Enter'))
    expect(api.agentSetGoal).not.toHaveBeenCalled()
    expect(view!.host.querySelector('textarea')).not.toBeNull()
    await act(async () => { field.blur() })
    expect(api.agentSetGoal).not.toHaveBeenCalled()
    expect(view!.host.querySelector('textarea')).toBeNull()
    expect(view!.host.querySelector('[data-header-goal]')!.textContent).toBe('Compare three payment providers')
    view!.unmount(); view = undefined

    for (const [extra, readOnly] of [[{ status: 'closed', outcome: 'done' }, false], [{ status: 'idle' }, true]] as const) {
      const data = overview(extra)
      seed(data)
      view = render(<AgentHeader workspaceId={WS} actorId={data.actor.id} overview={data} readOnly={readOnly} stacked standalone />)
      const goal = view.host.querySelector<HTMLElement>('[data-header-goal]')!
      expect(goal.getAttribute('data-editable')).toBeNull()
      expect(view.host.querySelector('[aria-label="Edit goal"]')).toBeNull()
      expect(view.host.querySelector('[data-goal-pencil]')).toBeNull()
      click(goal)
      expect(view.host.querySelector('textarea')).toBeNull()
      view.unmount(); view = undefined
    }

    // A primary with no goal yet may set one.
    field = open(null, { status: 'idle' })
    type(field, 'First goal')
    await act(async () => key(field, 'Enter'))
    expect(api.agentSetGoal).toHaveBeenCalledWith('lead', 'First goal')
  })
})

test('T-U-067 typing and middle paste count emoji as one code point and preserve the tail', () => {
  const base = '🙂'.repeat(50) + 'A'.repeat(55)
  const field = open(base)
  expect(counter()).toBe('105 / 110')
  type(field, base + '12345')
  expect(field.value).toBe(base + '12345')
  expect(counter()).toBe('110 / 110')
  type(field, base + '123456')
  expect(field.value).toBe(base + '12345')
  type(field, base)
  act(() => field.setSelectionRange(100, 100))
  paste(field, '🙂🙂🙂🙂🙂🙂')
  expect(field.value).toBe('🙂'.repeat(55) + 'A'.repeat(55))
  expect(counter()).toBe('110 / 110')
})
