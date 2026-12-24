// Test Plan: phase-5-multi-agent-research §4.2
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, vi, test } from 'vitest'
import { SingleGroupSlideout as AnswerForm } from '../questionSlideout/singleGroupTestHarness'
import type { Interrupt } from '../../shared/types'
import { WorkerModelQuestion } from './WorkerModelQuestion'
import type { CodingModelDescriptor } from '../../shared/types'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const cleanups: Array<() => void> = []
afterEach(() => { cleanups.splice(0).forEach(close => close()) })
test.each([7])('T-U-5.2.55 REQ-054 picker is searchable with %i models and First available remains explicit', count => {
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host)
  cleanups.push(() => { act(() => root.unmount()); host.remove() })
  const onChange = vi.fn()
  const models = Array.from({ length: count }, (_, i) => ({ provider: i % 2 ? 'a' : 'b', id: `m${i}`, label: `Model ${i}` })) as CodingModelDescriptor[]
  act(() => root.render(<WorkerModelQuestion question={{ text: 'Model', modelPicker: models, choices: [] }} value="b/m0" onChange={onChange} />))
  const button = (text: string) => [...host.querySelectorAll('button')].find(button => button.textContent?.includes(text))!
  act(() => button('Model 0').click())
  expect(host.textContent).toContain('First available')
  const input = host.querySelector('input')!
  act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Model 2'); input.dispatchEvent(new Event('input', { bubbles: true })) })
  expect(host.textContent).toContain('Model 2')
  expect(host.textContent).not.toContain('Model 1')
  act(() => button('Model 2').click())
  expect(onChange).toHaveBeenLastCalledWith('b/m2')
  act(() => button('Model 0').click())
  act(() => button('Clear selection').click())
  expect(onChange).toHaveBeenLastCalledWith(undefined)
})

test.each([[3, true], [5, true], [7, true], [7, false]] as const)('T-U-5.2.55 AnswerForm uses the D-120 threshold for %i choices (model=%s)', (count, model) => {
  const host = document.createElement('div'); document.body.appendChild(host); const root = createRoot(host)
  cleanups.push(() => { act(() => root.unmount()); host.remove() })
  const models = Array.from({ length: count }, (_, i) => ({ provider: i % 2 ? 'a' : 'b', id: `m${i}`, label: `Model ${i}` })) as CodingModelDescriptor[]
  const record: Interrupt = { id: 'model', actor: { id: 'lead', kind: 'agent', displayName: 'Lead', color: '#123456' }, workspaceId: 'ws', source: 'ask_user', reason: 'authorize', blocking: true, tier: 'active', reversibility: 'reversible', state: 'pending', createdAt: 1, affordances: { accept: true, decline: true, cancel: true }, payload: { questions: [{ text: 'Model', choices: models.map(m => `${m.provider}/${m.id}`), ...(model ? { modelPicker: models, suggestedModel: 'b/m0' } : {}) }] } }
  act(() => root.render(<AnswerForm interrupt={record} onRespond={vi.fn()} />))
  expect(host.querySelectorAll('[role=radio]')).toHaveLength(model && count > 5 ? 0 : count)
  expect(!!host.querySelector('[data-worker-model-picker]')).toBe(model && count > 5)
  expect(host.querySelectorAll('textarea')).toHaveLength(0)
  act(() => [...host.querySelectorAll('button')].find(b => b.textContent === '＋ Add a note')!.click())
  expect(host.querySelectorAll('textarea')).toHaveLength(1)
  if (model && count <= 5) expect(host.querySelector<HTMLElement>('[role=radio]')?.getAttribute('aria-checked')).toBe('true')
})

test('phase17 T-I-152 worker questions preserve payment labels in closed buttons and same-name entries',()=>{
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host)
 cleanups.push(()=>{act(()=>root.unmount());host.remove()})
 const models=[{provider:'openai',id:'gpt',label:'GPT',method:'api_key'},{provider:'openai-codex',id:'gpt',label:'GPT',method:'oauth'}] as CodingModelDescriptor[]
 const onChange=vi.fn()
 act(()=>root.render(<WorkerModelQuestion question={{text:'Model',modelPicker:models}} value="openai/gpt" onChange={onChange}/>))
 const trigger=host.querySelector<HTMLButtonElement>('[data-worker-model-picker]')!
 expect(trigger.textContent).toContain('GPT · API key')
 act(()=>trigger.click())
 act(()=>[...host.querySelectorAll('button')].find(button=>button.textContent==='openai-codex1')!.click())
 expect(host.textContent).toContain('GPT · ChatGPT subscription')
 act(()=>[...host.querySelectorAll('button')].find(button=>button.textContent?.includes('GPT · ChatGPT subscription'))!.click())
 expect(onChange).toHaveBeenCalledWith('openai-codex/gpt')
})
