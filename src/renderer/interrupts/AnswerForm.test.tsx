import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, vi, test } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import type { Interrupt } from '../../shared/types'
import registerAskUser from '../../agent/extensions/cooperate-ask-user'
import { SingleGroupSlideout as AnswerForm } from '../questionSlideout/singleGroupTestHarness'
import { useInterruptStore } from './interruptStore'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement, root: Root
const respond = vi.fn()
export const record: Interrupt = { id: 'ask', actor: { id: 'actor', displayName: 'Ada', color: '#123456', kind: 'agent' }, workspaceId: 'ws', source: 'cate-ask', reason: 'disambiguate-input', blocking: true, reversibility: 'reversible', tier: 'active', affordances: { accept: true, decline: true, cancel: true }, payload: { questions: [{ text: 'Source?', choices: ['A', 'B'] }, { text: 'Formats?', choices: ['CSV', 'JSON'], multi: true }, { text: 'Notes?' }] }, state: 'pending', createdAt: 1 }
beforeEach(() => { respond.mockReset(); host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); useInterruptStore.setState({ pending: [], resolvedIds: [] }) })
afterEach(() => { act(() => root.unmount()); host.remove() })
function render(value = record) { act(() => root.render(<AnswerForm interrupt={value} onRespond={respond} />)) }
function button(text: string) { return [...host.querySelectorAll('button')].find(button => button.textContent === text)! }
function click(element: HTMLElement) { act(() => element.click()) }
function type(index: number, value: string) {
  const block = host.querySelectorAll<HTMLElement>('[data-question]')[index]
  const change = [...block.querySelectorAll('button')].find(b => b.textContent === 'Change')
  if (change) click(change)
  if (!block.querySelector('textarea')) click([...block.querySelectorAll('button')].find(b => b.textContent === '＋ Add a note')!)
  const element = block.querySelector('textarea')!
  act(() => { element.focus(); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(element, value); element.dispatchEvent(new Event('input', { bubbles: true })) })
}
function menu(text: string) { click(host.querySelector('[aria-label=More]')!); click(button(text)) }

test('T-I-089 / T-U-4.1.14 renders choices and reveals multiline notes on demand', () => {
  render(); expect(host.querySelectorAll('textarea')).toHaveLength(1)
  expect(host.querySelectorAll('[role=radio]')).toHaveLength(2); expect(host.querySelectorAll('[role=checkbox]')).toHaveLength(2)
  type(0, 'note'); type(1, 'other'); expect(host.querySelectorAll('textarea')).toHaveLength(2); expect(host.textContent).toContain('note')
  expect(host.querySelectorAll('[data-question]')).toHaveLength(3)
})
test('T-U-4.1.15 gates Send and sends all selections and attributed text as one accept', () => {
  render(); expect(button('Send').disabled).toBe(true); click(host.querySelector('[role=radio]')!); expect(button('Send').disabled).toBe(false)
  click(host.querySelector('[role=checkbox]')!); type(0, 'archive'); type(2, 'carefully'); click(button('Send'))
  expect(respond).toHaveBeenCalledExactlyOnceWith({ id: 'ask', resolution: 'accept', answer: { choices: [['A'], ['CSV'], []], text: 'Source?\narchive\n\nNotes?\ncarefully' } })
})
test.each(['metaKey', 'ctrlKey'])('T-U-4.1.15 %s Enter sends a typed character', modifier => {
  render(); type(2, 'x'); expect(button('Send').disabled).toBe(false)
  act(() => host.querySelectorAll('[data-question]')[2].querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', [modifier]: true, bubbles: true })))
  expect(respond).toHaveBeenCalledExactlyOnceWith({ id: 'ask', resolution: 'accept', answer: { choices: [[], [], []], text: 'Notes?\nx' } })
})
test('T-I-094 / T-U-4.1.16 Decline is in More and asks before discarding a selection', () => {
  render(); click(host.querySelector('[role=checkbox]')!); menu('Decline to answer')
  expect(host.textContent).toContain('Discard your answers and decline?'); expect(respond).not.toHaveBeenCalled()
  click(button('Keep')); expect(host.querySelector('[aria-checked=true]')).not.toBeNull()
  menu('Decline to answer'); click(button('Discard')); expect(respond).toHaveBeenCalledExactlyOnceWith({ id: 'ask', resolution: 'decline' })
})
test('T-I-094 / T-U-4.1.17 Skip needs inline confirmation only with an answer, never window.confirm', () => {
  render(); const confirm = vi.spyOn(window, 'confirm'); menu('Skip for now'); expect(respond).toHaveBeenCalledExactlyOnceWith({ id: 'ask', resolution: 'cancel' })
  respond.mockClear(); type(0, 'draft'); menu('Skip for now'); expect(respond).not.toHaveBeenCalled(); expect(host.textContent).toContain('Discard your answers and skip?')
  click(button('Discard')); expect(respond).toHaveBeenCalledExactlyOnceWith({ id: 'ask', resolution: 'cancel' }); expect(confirm).not.toHaveBeenCalled(); confirm.mockRestore()
})
test('T-U-4.1.18 single choice never submits and former submit-on-click branch is absent', () => {
  render({ ...record, payload: { questions: [{ text: 'Source?', choices: ['A', 'B'] }] } }); click(host.querySelector('[role=radio]')!); expect(host.textContent).toContain('Change'); expect(respond).not.toHaveBeenCalled()
  const source = readFileSync('src/agent/renderer/AgentPanelChrome.tsx', 'utf8')
  expect(source).not.toMatch(/total\s*===\s*1\s*&&\s*!q\.allowOther/)
  expect(source).not.toMatch(/onRespond\(\{[^\n]*JSON\.stringify\(\{\s*answers:/)
})
test('T-U-4.1.19 preserves a blank question array for the tool no-answer formatter', async () => {
  render(); click(host.querySelector('[role=radio]')!); type(2, 'finish'); click(button('Send'))
  expect(respond).toHaveBeenCalledExactlyOnceWith({ id: 'ask', resolution: 'accept', answer: { choices: [['A'], [], []], text: 'Notes?\nfinish' } })
  let tool: any
  registerAskUser({ registerTool: (value: any) => { tool = value }, on: () => {} } as any)
  const response = respond.mock.calls[0][0]
  const result = await tool.execute('call', { questions: [{ question: 'Source?' }, { question: 'Formats?' }, { question: 'Notes?' }] }, undefined, undefined, { ui: { input: async () => JSON.stringify({ resolution: response.resolution, answers: response.answer.choices, text: response.answer.text }) } })
  expect(result.content[0].text).toBe('The user answered:\n- Source?\n  A\n- Formats?\n  (no answer)\n- Notes?\n  (no answer)\n- (in their own words) Notes?\nfinish')
})
test('T-U-4.1.27 slideout keeps actor identity and the canonical response envelope', () => {
  render(); expect(host.textContent).toContain('Ada is asking')
  expect(host.querySelector<HTMLElement>('[data-slideout-header] span span')!.style.background).toBe('rgb(18, 52, 86)')
  menu('Decline to answer'); expect(respond).toHaveBeenLastCalledWith({ id: 'ask', resolution: 'decline' })
  type(0, 'yes'); click(button('Send')); expect(respond).toHaveBeenLastCalledWith({ id: 'ask', resolution: 'accept', answer: { choices: [[], [], []], text: 'Source?\nyes' } })
})
test('AUX-4.1.20 absent accept affordance cannot submit through keyboard or button', () => {
  render({ ...record, affordances: {} }); type(0, 'x')
  expect(button('Send').disabled).toBe(true)
  act(() => host.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true })))
  expect(respond).not.toHaveBeenCalled()
})
test('T-I-077 / AUX-4.1.80 removes the embedded wrapper and gives the slideout internal scrolling', () => {
  const view = readFileSync('src/agent/renderer/CodingChatView.tsx', 'utf8')
  expect(view).not.toMatch(/<ExtensionDialog/)
  render(); expect(host.querySelector('.overflow-y-auto')).not.toBeNull()
  expect(readFileSync('src/renderer/questionSlideout/SlideoutContents.tsx', 'utf8')).not.toContain('window.confirm')
  // The slideout is the only answer UI left in the tree.
  expect(existsSync('src/renderer/interrupts/AnswerForm.tsx')).toBe(false)
  expect(readFileSync('src/agent/renderer/AgentPanelChrome.tsx', 'utf8')).not.toMatch(/function ExtensionDialog/)
})
test('T-U-5.2.23 claim return offers exactly Decline and Give it back with its narrative', () => {
  const claim: Interrupt = { ...record, reason: 'claim-return-request', blocking: false, narrative: 'Need Sources to finish', payload: { panelId: 'Sources' } }
  act(() => root.render(<AnswerForm interrupt={claim} onRespond={respond} />))
  expect([...host.querySelectorAll('button')].map(button => button.textContent)).toStrictEqual(['Decline', 'Give it back'])
  expect(host.textContent).toContain('Need Sources to finish')
  click(button('Give it back'))
  expect(respond).toHaveBeenCalledExactlyOnceWith({ id: 'ask', resolution: 'accept' })
})

test('labels first ownership approval for an unclaimed terminal', () => {
  const claim: Interrupt = { ...record, reason: 'claim-return-request', blocking: false, narrative: 'Run build here', payload: { panelId: 'Build', initialClaim: true } }
  act(() => root.render(<AnswerForm interrupt={claim} onRespond={respond} />))
  expect([...host.querySelectorAll('button')].map(button => button.textContent)).toStrictEqual(['Decline', 'Grant ownership'])
})

test('T-U-5.2.23 ask_user claim return uses the nonblocking host route without opening a question', async () => {
  let tool: any
  registerAskUser({ registerTool: (value: any) => { tool = value }, on: () => {} } as any)
  const input = vi.fn()
  const fetcher = vi.fn(async (_url: unknown, _options: unknown) => ({ json: async () => ({ result: { interruptId: 'return-1' } }) }))
  vi.stubEnv('COOPERATE_API', 'http://127.0.0.1:9999')
  vi.stubEnv('COOPERATE_TOKEN', 'fixture')
  vi.stubGlobal('fetch', fetcher)
  try {
    const result = await tool.execute('call', { reason: 'claim-return-request', panelId: 'Sources', narrative: 'Need Sources to finish' }, undefined, undefined, { ui: { input } })
    expect(input).not.toHaveBeenCalled()
    expect(JSON.parse((fetcher.mock.calls[0][1] as { body: string }).body)).toStrictEqual({ method: 'cate.panel.requestClaim', args: { panelId: 'Sources', narrative: 'Need Sources to finish' } })
    expect(result.details).toStrictEqual({ interruptId: 'return-1' })
  } finally { vi.unstubAllEnvs(); vi.unstubAllGlobals() }
})

test.each([false, true])('T-U-5.2.53 T-U-5.2.54 model default permits untouched decline (combined=%s)', combined => {
  render({ ...record, payload: { questions: [
    ...(combined ? [{ text: 'Delegate?', choices: ['Proceed', 'Not now'] }] : []),
    { text: 'Model?', choices: ['provider/one', 'provider/two'], modelPicker: [{ provider: 'provider', id: 'one', label: 'One', contextWindow: 1000, reasoning: false }, { provider: 'provider', id: 'two', label: 'Two', contextWindow: 1000, reasoning: false }], suggestedModel: 'provider/one' },
  ] } })
  expect(button('Send').disabled).toBe(false)
  expect(host.querySelector('[data-answered=true]')).not.toBeNull()
  menu('Decline to answer'); expect(respond).toHaveBeenCalledExactlyOnceWith({ id: 'ask', resolution: 'decline' })
  respond.mockClear(); type(0, 'change'); menu('Decline to answer'); expect(respond).not.toHaveBeenCalled(); expect(host.textContent).toContain('Discard your answers and decline?')
  click(button('Discard')); expect(respond).toHaveBeenCalledExactlyOnceWith({ id: 'ask', resolution: 'decline' })
})

test('T-U-5.2.54 combined authorization preserves the human text without question prefixes', () => {
  render({ ...record, reason: 'authorize', payload: { questions: [
    { text: 'Lead wants to spawn 2 workers', choices: ['Allow', 'Not now'] },
    { text: 'Which model?', choices: ['provider/one'], modelPicker: [{ provider: 'provider', id: 'one', label: 'One', contextWindow: 1000, reasoning: false }], suggestedModel: 'provider/one' },
  ] } })
  type(0, 'Please compare editions first.')
  click(button('Send'))
  expect(respond).toHaveBeenCalledExactlyOnceWith({ id: 'ask', resolution: 'accept', answer: { choices: [[], ['provider/one']], text: 'Please compare editions first.' } })
})
