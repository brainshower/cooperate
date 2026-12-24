import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { AskUserToolView } from './ChatToolCard'
import type { ToolMessage } from './codingStore'
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true

const questions = [
  { question: 'Which source?', options: [{ label: 'Archive' }, { label: 'Current' }] },
  { question: 'Which checks?', options: [{ label: 'Dates' }, { label: 'Names' }], multiSelect: true },
  { question: 'Anything else?' },
]
const tool = (patch: Partial<ToolMessage>): ToolMessage => ({ type: 'tool', id: 'ask', toolCallId: 'ask', name: 'ask_user', args: { questions }, status: 'success', ...patch })
let host: HTMLDivElement; let root: ReturnType<typeof createRoot>
function render(msg: ToolMessage, open = true) {
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  act(() => root.render(<AskUserToolView msg={msg} />))
  if (open) act(() => host.querySelector<HTMLButtonElement>('.activity-chevron')!.click())
}
afterEach(() => { act(() => root.unmount()); host.remove() })
const pill = () => host.querySelector('[data-ask-pill]')?.textContent
const picked = () => [...host.querySelectorAll('[data-ask-option=picked]')].map(el => el.textContent)
const offered = () => [...host.querySelectorAll('[data-ask-option]')].map(el => el.textContent)

test('collapsed: first question, the count of the rest, and an answered pill', () => {
  render(tool({ askUser: { resolution: 'answer', questions, answers: [['Archive'], ['Dates', 'Names'], []], notes: ['', '', 'Ship it'] } }), false)
  expect(host.textContent).toContain('AskedWhich source? +2 more')
  expect(pill()).toBe('3 answered')
  expect(host.querySelector('[data-ask-option]')).toBeNull()
})

test('expanded: every option offered with the picks marked, plus notes and typed answers', () => {
  render(tool({ askUser: { resolution: 'answer', questions, answers: [['Archive'], ['Dates', 'Names'], []], notes: ['Older is fine', '', 'Ship it'] } }))
  expect(offered()).toStrictEqual(['Archive', 'Current', 'Dates', 'Names'])
  expect(picked()).toStrictEqual(['Archive', 'Dates', 'Names'])
  expect(host.querySelectorAll('[role=checkbox]')).toHaveLength(2)
  expect(host.querySelector('[data-ask-note]')!.textContent).toBe('Your noteOlder is fine')
  expect(host.querySelector('[data-ask-typed]')!.textContent).toBe('Your answerShip it')
})

test('partly answered: blanks keep their options and are flagged', () => {
  render(tool({ askUser: { resolution: 'answer', questions, answers: [['Current'], [], []], notes: ['', '', ''] } }))
  expect(pill()).toBe('1 of 3 answered')
  expect([...host.querySelectorAll('[data-ask-question]')].map(el => el.getAttribute('data-ask-question'))).toStrictEqual(['answered', 'open', 'open'])
  expect(offered()).toStrictEqual(['Archive', 'Current', 'Dates', 'Names'])
  expect(host.textContent!.match(/Not answered/g)).toHaveLength(2)
})

test.each([
  ['reply', 'Replied in chat', 'You answered in a chat message instead.'],
  ['cancel', 'Skipped', 'You skipped these.'],
  ['decline', 'Declined', 'You declined.'],
] as const)('%s keeps the questions visible with its own pill and banner', (resolution, label, banner) => {
  render(tool({ askUser: { resolution, questions, answers: [] } }))
  expect(pill()).toBe(label)
  expect(host.querySelector('[data-ask-banner]')!.textContent).toContain(banner)
  expect(offered()).toStrictEqual(['Archive', 'Current', 'Dates', 'Names'])
})

test('timeout states the wait and the agent plan', () => {
  render(tool({ askUser: { resolution: 'timeout', questions, answers: [], timeoutSeconds: 120, onTimeout: 'proceed' } }))
  expect(pill()).toBe('Timed out')
  expect(host.querySelector('[data-ask-banner]')!.textContent).toBe('No answer within 2 minutes. The agent\'s plan for that case: carry on without an answer.')
})

test('waiting shows the options unpicked; a stopped ask says so', () => {
  render(tool({ status: 'running' }))
  expect(pill()).toBe('Waiting for you'); expect(host.textContent).toContain('Asking'); expect(picked()).toStrictEqual([])
  act(() => root.unmount()); host.remove()
  render(tool({ status: 'error', error: 'Operation aborted' }))
  expect(pill()).toBe('Stopped')
})

test('long option lists show the pick first and fold the rest', () => {
  const options = Array.from({ length: 9 }, (_, i) => ({ label: `Model ${i + 1}` }))
  render(tool({ args: { questions: [{ question: 'Which model?', options }] }, askUser: { resolution: 'answer', questions: [{ question: 'Which model?', options }], answers: [['Model 4']] } }))
  expect(pill()).toBe('Answered'); expect(offered()).toStrictEqual(['Model 4'])
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === 'Show all 9 options')!.click())
  expect(offered()).toHaveLength(9); expect(picked()).toStrictEqual(['Model 4'])
})

test('older results without details are read from the result text', () => {
  render(tool({ result: 'The user answered:\n- Which source?\n  Current\n- Which checks?\n  Dates, Names\n- Anything else?\n  (no answer)\n- (in their own words) Anything else?\nShip it' }))
  expect(pill()).toBe('3 answered')
  expect(picked()).toStrictEqual(['Current', 'Dates', 'Names'])
  expect(host.querySelector('[data-ask-typed]')!.textContent).toBe('Your answerShip it')
})

test('an older reply maps its already-picked line back onto the options', () => {
  render(tool({ result: 'The user replied in the chat instead\nUse it\nAlready picked: 1. Which source? — Archive · keep context' }))
  expect(pill()).toBe('Replied in chat'); expect(picked()).toStrictEqual(['Archive'])
  expect(host.querySelector('[data-ask-note]')!.textContent).toBe('Your notekeep context')
})

test('an unrecognised result falls back to its raw text', () => {
  render(tool({ result: 'Something unexpected' }))
  expect(host.querySelector('pre')!.textContent).toBe('Something unexpected')
})
