// Test Plan: panel-consistency §4.6.6
import React, { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { beforeEach, afterEach, expect, vi, test } from 'vitest'
import { QuestionView } from './QuestionView'
import type { InterruptQuestion } from '../../shared/types'
import { insertDictation } from '../voice/dictation/insert'
import { captureDictationTarget } from '../voice/dictation/target'

const runVoiceAction = vi.hoisted(() => vi.fn())
vi.mock('../voice/voiceRuntime', () => {
  const idle = { kind: 'idle' }
  return { runVoiceAction, usePendingDictation: () => false, voiceController: { subscribe: () => () => {}, getSnapshot: () => idle } }
})
;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement, root: Root
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) })
afterEach(() => { act(() => root.unmount()); host.remove() })
function Harness({ question, number }: { question: InterruptQuestion; number?: number }) {
  const [selected, setSelected] = useState<string[]>([]), [text, setText] = useState(''), [open, setOpen] = useState(true)
  return <QuestionView question={question} number={number} selected={selected} text={text} open={open} onOpen={() => setOpen(true)} onClose={() => setOpen(false)} onChange={(values, value) => { setSelected(values); setText(value) }} />
}
function render(question: InterruptQuestion, number?: number) { act(() => root.render(<Harness question={question} number={number} />)) }
function click(text: string) { act(() => [...host.querySelectorAll('button')].find(b => b.textContent?.includes(text))!.click()) }
test('T-I-087 / T-I-088 single choice collapses green, reopens with answer kept and supports changing it', () => {
  render({ text: 'Choose', choices: ['A', 'B'] }, 2)
  expect(host.querySelector('[data-question-number]')?.textContent).toBe('2')
  expect((host.querySelector('[data-question-text]') as HTMLElement).style.fontSize).toBe('13px')
  click('A'); expect(host.textContent).toContain('Change'); expect(host.querySelector('[data-answered=true]')).not.toBeNull()
  click('Change'); expect(host.querySelector('[aria-checked=true]')?.textContent).toContain('A')
  expect(host.querySelector('[data-answered=true]')).not.toBeNull(); click('B'); expect(host.textContent).toContain('B')
})
test('T-I-088 multi choices stay open and T-I-089 note is opt-in, single free text has no number', () => {
  render({ text: 'Choose', choices: ['A', 'B'], multi: true })
  click('A'); expect(host.querySelectorAll('[role=checkbox]')).toHaveLength(2)
  expect(host.querySelector('textarea')).toBeNull(); click('Add a note'); expect(host.querySelector('textarea')).not.toBeNull()
  act(() => root.render(<Harness key="free" question={{ text: 'Explain' }} />))
  expect(host.querySelector('textarea')).not.toBeNull(); expect(host.querySelector('[data-question-number]')).toBeNull()
})

test('dictates into the visible note draft for the clicked question and preserves its choice', async () => {
  const api = vi.spyOn(window, 'electronAPI', 'get').mockReturnValue({
    voiceKeyStatus: async () => ({ deepgram: 'stored', groq: 'stored' }),
    voiceMicAccess: async () => 'granted',
  } as typeof window.electronAPI)
  const execCommand = Object.getOwnPropertyDescriptor(document, 'execCommand')
  try {
    await act(async () => root.render(<>
      <Harness question={{ text: 'Choose', choices: ['Dates'], multi: true }} />
      <Harness question={{ text: 'Explain' }} />
    </>))
    const [choice, freeText] = host.querySelectorAll('[data-question]')
    const microphone = '[aria-label="Dictate"]'
    expect(choice.querySelector(microphone)).toBeNull()
    expect(freeText.querySelector(microphone)).not.toBeNull()
    click('Dates')
    const addNote = [...choice.querySelectorAll('button')].find(button => button.textContent?.includes('Add a note'))!
    await act(async () => addNote.click())

    const field = choice.querySelector('textarea')!
    const valueSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    function enterText(text: string) {
      valueSetter.call(field, text)
      field.dispatchEvent(new Event('input', { bubbles: true }))
    }
    act(() => {
      enterText('Keep old text')
      field.focus()
      field.setSelectionRange(5, 8)
    })
    const button = choice.querySelector<HTMLButtonElement>(microphone)!
    const capture = vi.fn(() => captureDictationTarget({ workspaceId: 'workspace' }))
    runVoiceAction.mockImplementation(capture)
    act(() => button.click())
    expect(runVoiceAction).toHaveBeenCalledWith('dictate')
    const target = capture.mock.results[0].value
    expect(target).toMatchObject({ kind: 'field', start: 5, end: 8 })
    expect(target?.kind === 'field' && target.element === field).toBe(true)

    Object.defineProperty(document, 'execCommand', { configurable: true, value: (_command: string, _ui: boolean, text: string) => {
      const { selectionStart, selectionEnd, value } = field
      enterText(value.slice(0, selectionStart) + text + value.slice(selectionEnd))
      return true
    } })
    act(() => expect(insertDictation(target, 'spoken')).toBe(true))
    expect(field.value).toBe('Keep spoken text')
    expect(freeText.querySelector('textarea')?.value).toBe('')
    expect(choice.querySelector('[aria-checked="true"]')?.textContent).toContain('Dates')
    click('Choose')
    expect(choice.querySelector('[data-question-answer]')?.textContent).toContain('Dates · Keep spoken text')
  } finally {
    runVoiceAction.mockReset()
    api.mockRestore()
    if (execCommand) Object.defineProperty(document, 'execCommand', execCommand)
    else Reflect.deleteProperty(document, 'execCommand')
  }
})

test('T-I-088 focusing a choice does not collapse another answer before the pointer click lands', () => {
  const onOpen = vi.fn(), onChange = vi.fn()
  act(() => root.render(<QuestionView question={{text:'Checks',choices:['Dates'],multi:true}} selected={[]} text="" open={false} onOpen={onOpen} onClose={() => {}} onChange={onChange} />))
  const choice = host.querySelector('[role=checkbox]') as HTMLButtonElement
  act(() => choice.focus())
  expect(onOpen).not.toHaveBeenCalled()
  act(() => choice.click())
  expect(onChange).toHaveBeenCalledWith(['Dates'], '')
  expect(onOpen).toHaveBeenCalledExactlyOnceWith()
})
test('a host-authored choice shows its label and answers with its value', () => {
  const changes: string[][] = []
  act(() => root.render(<QuestionView question={{ text: 'Allow?', choices: ['allow-value', 'Plain'], choiceLabels: [{ key: 'context:spawn.approval.notNow' }] }} selected={[]} text="" open onOpen={() => {}} onClose={() => {}} onChange={values => { changes.push(values) }} />))
  expect([...host.querySelectorAll('[role=radio]')].map(button => button.textContent)).toEqual(['Not now', 'Plain'])
  click('Not now')
  expect(changes).toEqual([['allow-value']])
  act(() => root.render(<QuestionView question={{ text: 'Allow?', choices: ['allow-value', 'Plain'], choiceLabels: [{ key: 'context:spawn.approval.notNow' }] }} selected={['allow-value']} text="" open={false} onOpen={() => {}} onClose={() => {}} onChange={() => {}} />))
  expect(host.querySelector('[data-question-answer]')?.textContent).toContain('Not now')
})

test('Extension Sources T-U-167 shows each reason and the recommended tag, picks nothing, and answers with the label', () => {
  render({ text: 'Match by?', choices: ['Email', 'Name'], choiceDetails: ['Unique.', 'Four repeat.'], choiceRecommended: [true, false] })
  const rows = [...host.querySelectorAll<HTMLElement>('[role=radio]')]
  expect(rows.map(row => [row.querySelector('small')?.textContent, row.querySelector('[data-recommended]')?.textContent, row.getAttribute('aria-checked')])).toEqual([['Unique.', 'Recommended', 'false'], ['Four repeat.', undefined, 'false']])
  click('Email')
  expect(host.querySelector('[data-question-answer]')?.textContent).toBe('✓Email')
})

test('Extension Sources T-U-167 names the recommended icon once, below the tiles', () => {
  render({ text: 'Icon?', choices: ['Note', 'Pin'], choiceIcons: ['note-pencil', 'push-pin'], choiceRecommended: [true, false] })
  expect(host.querySelectorAll('[data-question-tile]')).toHaveLength(2)
  expect(host.querySelectorAll('[data-recommended]')).toHaveLength(1)
  expect(host.querySelector('[data-question-tiles]')!.nextElementSibling?.textContent).toBe('Recommended')
})

test('phase17 T-I-152 worker radio choices and their collapsed answers include the connection label',()=>{
 const host=document.createElement('div');document.body.append(host);const root=createRoot(host)
 const question={text:'Model?',choices:['openai/gpt'],modelPicker:[{provider:'openai',id:'gpt',label:'GPT',method:'api_key' as const,contextWindow:1000,reasoning:false}]}
 try{
  act(()=>root.render(<QuestionView question={question} selected={[]} text="" open onOpen={()=>{}} onClose={()=>{}} onChange={()=>{}}/>))
  expect(host.querySelector('[role="radio"]')?.textContent).toContain('GPT · API key')
  act(()=>root.render(<QuestionView question={question} selected={['openai/gpt']} text="" open={false} onOpen={()=>{}} onClose={()=>{}} onChange={()=>{}}/>))
  expect(host.querySelector('[data-question-answer]')?.textContent).toContain('GPT · API key')
 }finally{act(()=>root.unmount());host.remove()}
})

// Extensions REQ-001.4 (Matt's ruling, 2026-11-12): the icon question shows tiles where it is answered.
test('T-U-143 a question whose options all carry known icons shows one tile per option, named by its label; choosing a tile answers with that label', () => {
  render({ text: 'Which icon?', choices: ['Note', 'Board', 'Books'], choiceIcons: ['note-pencil', 'kanban', 'books'] })
  const tiles = [...host.querySelectorAll('[data-question-tile]')] as HTMLButtonElement[]
  expect(tiles.map(tile => tile.getAttribute('aria-label'))).toEqual(['Note', 'Board', 'Books'])
  expect(tiles.every(tile => tile.style.width === '44px' && tile.style.height === '44px' && tile.querySelector('svg') && tile.style.color === 'var(--panel-extension)')).toBe(true)
  expect(host.querySelector('[role=radiogroup]')?.getAttribute('aria-label')).toBe('Which icon?')
  act(() => tiles[1]!.click())
  // Answered with the label, as a text option is.
  expect(host.querySelector('[data-question-answer]')?.textContent).toContain('Board')
  click('Change')
  expect(host.querySelector('[data-question-tile=picked]')?.getAttribute('aria-label')).toBe('Board')
})

test('T-U-144 one option without an icon, or with an unknown one, gives text options for the whole question', () => {
  render({ text: 'Which icon?', choices: ['Note', 'Board'], choiceIcons: ['note-pencil'] })
  expect(host.querySelector('[data-question-tile]')).toBeNull()
  expect(host.querySelectorAll('[role=radio]')).toHaveLength(2)
  act(() => root.render(<Harness key="unknown" question={{ text: 'Which icon?', choices: ['Note', 'Board'], choiceIcons: ['note-pencil', 'not-an-icon-at-all'] }} />))
  expect(host.querySelector('[data-question-tile]')).toBeNull()
  expect(host.textContent).toContain('Board')
  // No icons given: the shipped text options.
  act(() => root.render(<Harness key="none" question={{ text: 'Pick', choices: ['A', 'B'] }} />))
  expect(host.querySelector('[data-question-tile]')).toBeNull()
})
