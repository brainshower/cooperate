// @vitest-environment jsdom
// Test Plan: agent-ui-redesign §5.2
import React,{act} from 'react'
import {createRoot} from 'react-dom/client'
import { expect, vi, test } from 'vitest'
import {QuickChatPicker} from './QuickChatPicker'

Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true})
const host = document.createElement('div')
const root = createRoot(host)
const select = vi.fn()
function render(id:string, working:boolean) {
  const entries = [{id:'b',title:'Blue',status:working?'working' as const:'done' as const},{id:'a',title:'Amber',status:'done' as const}]
  act(()=>root.render(<QuickChatPicker entries={entries} selected={id} onPick={select}/>))
}
function toggle(){ act(()=>host.querySelector('button')!.click()) }
test('T-U-26.2.06 lists newest first and counts from one',()=>{
  render('b',true)
  expect(host.textContent).toContain('1 of 2')
  expect.soft(host.querySelector('button svg')?.classList.contains('text-muted')).toBe(true)
  expect.soft(host.querySelector<HTMLElement>('button span')?.style.boxShadow).toContain('var(--agent-rgb)')
  expect(host.querySelector("button")?.className).toContain("text-primary")
  toggle()
  for (const button of host.querySelectorAll('button')) expect.soft(button.classList.contains('focus-visible:ring-agent')).toBe(true)
  expect(host.querySelector("[role=option]")?.className).toContain("text-primary")
  expect([...host.querySelectorAll('[role=option]')].map(el=>el.textContent)).toStrictEqual(['BlueWorking','AmberDone'])
  toggle()
})
test('T-U-26.2.07 picks the older chat and reflects completion in the hidden one',()=>{
  render('b',true)
  toggle()
  act(()=>host.querySelectorAll<HTMLElement>('[role=option]')[1].click())
  expect(select).toHaveBeenCalledWith('a')
  render('a',false)
  expect(host.textContent).toContain('2 of 2')
  toggle()
  expect(host.querySelector('[role=option]')?.textContent).toBe('BlueDone')
})

test('T-U-26.2.06 moves by keyboard and shows the asking edge and label',async()=>{
  const {paneEdge}=await import('./QuickChatPicker')
  document.body.append(host)
  act(()=>root.render(<QuickChatPicker entries={[{id:'b',title:'Blue',status:'asking'},{id:'a',title:'Amber',status:'done'}]} selected="b" onPick={select}/>))
  const trigger=host.querySelector('button')!
  if(trigger.getAttribute('aria-expanded')==='true') toggle()
  toggle()
  const options=host.querySelectorAll('button[role=option]')
  act(()=>trigger.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true})))
  expect(document.activeElement).toBe(options[1])
  expect(options[0].innerHTML).toContain('var(--status-needs-input)')
  expect(paneEdge('asking')).toBe('inset 3px 0 0 var(--status-needs-input)')
  expect(paneEdge('done')).toBeUndefined()
})
