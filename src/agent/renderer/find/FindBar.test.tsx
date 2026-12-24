// @vitest-environment jsdom
// Test Plan: agent-ui-redesign §5.2
import React, { act, useState } from 'react'
import { expect, afterEach, test } from 'vitest'
import { render, key, type Rendered } from '../test-support/overviewFixtures'
import { FindBar, agentFindKey } from './FindBar'
import { findInChat } from './findInChat'

let mounted: Rendered
afterEach(()=>mounted?.unmount())

test('T-U-26.1.44 matches offscreen messages from two characters, excluding diagrams and work boxes',()=>{
  const host=document.createElement('div')
  host.innerHTML='<div data-message-id="a">Basil <svg><text>Basil</text></svg><div data-work-box>Basil</div></div><div style="margin-top:5000px" data-message-id="b">basil</div>'
  expect(findInChat(host,'b')).toHaveLength(0)
  expect(findInChat(host,'BASil').map(hit=>hit.id)).toStrictEqual(['a','b'])
})
function Panel() {
  const [open,setOpen]=useState(false)
  return <div onKeyDown={e=>agentFindKey(e,()=>setOpen(true))}>
    {open&&<FindBar onClose={()=>setOpen(false)}/>}
    <div data-pi-transcript><div data-message-id="a">One two</div><div data-message-id="b">Two</div></div>
  </div>
}
function open() {
  mounted=render(<Panel/>)
  act(()=>{mounted.host.querySelector('[data-pi-transcript]')!.dispatchEvent(new KeyboardEvent('keydown',{key:'f',metaKey:true,bubbles:true}))})
  return mounted.host.querySelector('input')!
}
test('T-U-26.1.46 the panel owns Command F',()=>{
  const input=open()
  expect(input?.getAttribute('aria-label')).toBe('Find in this chat')
  expect(document.activeElement).toBe(input)
})
test('T-U-26.1.45 wrap, no matches and preservation when history grows',async()=>{
  const input=open()
  const fill=(text:string)=>act(()=>{
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,text)
    input.dispatchEvent(new Event('input',{bubbles:true}))
  })
  fill('none')
  expect(mounted.host.textContent).toContain('No matches')
  fill('two')
  expect(mounted.host.textContent).toContain('1 of 2')
  act(()=>{input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',shiftKey:true,bubbles:true}))})
  expect(mounted.host.textContent).toContain('2 of 2')
  key(input,'Enter')
  expect(mounted.host.textContent).toContain('1 of 2')
  await act(async()=>{
    const row=document.createElement('div')
    row.dataset.messageId='earlier'
    row.textContent='Two'
    mounted.host.querySelector('[data-pi-transcript]')!.prepend(row)
  })
  expect(mounted.host.textContent).toContain('2 of 3')
})

test('matches across inline formatting but stops at paragraph boundaries',()=>{
  const host=document.createElement('div')
  host.innerHTML='<div data-message-id="x"><p>Alpha <strong>beta</strong> text</p><p>Next</p></div>'
  expect(findInChat(host,'alpha beta')[0]?.range.toString()).toBe('Alpha beta')
  expect(findInChat(host,'textNext')).toHaveLength(0)
})

test('Escape from a bar button also closes Find',()=>{
  open()
  for (const button of mounted.host.querySelectorAll('button')) expect(button.classList.contains('focus-visible:ring-agent')).toBe(true)
  key(mounted.host.querySelectorAll('button')[2],'Escape')
  expect(mounted.host.querySelector('[data-chat-find]')).toBeNull()
})

test('outlines only the current range in the scrolling transcript',()=>{
  const input=open()
  const original=Range.prototype.getClientRects
  Object.defineProperty(Range.prototype,'getClientRects',{configurable:true,value:()=>[new DOMRect(24,30,16,18)]})
  try {
    act(()=>{
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,'two')
      input.dispatchEvent(new Event('input',{bubbles:true}))
    })
    expect(mounted.host.querySelectorAll('[data-find-ring]')).toHaveLength(1)
    key(input,'Escape')
    expect(mounted.host.querySelector('[data-find-ring]')).toBeNull()
  } finally { Object.defineProperty(Range.prototype,'getClientRects',{configurable:true,value:original}) }
})
