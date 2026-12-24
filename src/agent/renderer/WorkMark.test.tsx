// @vitest-environment jsdom
// Test Plan: agent-ui-redesign §5.2
import React, { act } from 'react'
import { expect, beforeEach, afterEach, vi, test } from 'vitest'
import { ChatThread } from './ChatThread'
import type { CodingMessage, ToolMessage } from './codingStore'
import { click, key, render, type Rendered } from './test-support/overviewFixtures'
import { workSteps } from './stepWording'
import { buildCanvasIndex } from './canvasActivity'

const tool = (name:string, args:object={}, id=name):ToolMessage => ({name,args,id,type:'tool',toolCallId:id,createdAt:1000,status:'success'})
const answer = (id:string):CodingMessage => ({type:'assistant',id,text:'First paragraph\n\nLast paragraph',createdAt:395000,streaming:false})
const read = tool('read',{path:'notes.md'})
const board = tool('board_read',{board:'Research'})
const web = tool('web_fetch',{url:'https://example.org/page'})
const steps = (rows: ToolMessage[]) => workSteps(rows,buildCanvasIndex(rows))
let view:Rendered
function mount(messages:CodingMessage[]=[read,answer('a')]) {
  view = render(<ChatThread details="hidden" messages={messages} running={false} scrollKey="work" />)
  return view.host.querySelector<HTMLElement>('[data-work-mark]')!
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
})
afterEach(() => {view?.unmount();vi.useRealTimers();vi.unstubAllGlobals()})
const hover = (el:HTMLElement, buttons=0) => act(()=>{el.dispatchEvent(new MouseEvent('mouseover',{bubbles:true,buttons}))})
const tick = (ms:number) => act(()=>{vi.advanceTimersByTime(ms)})
const box = () => document.querySelector<HTMLElement>('[data-work-box]')

test('T-U-26.1.20 anchors work to first and trailing paragraphs and skips lone thoughts',()=>{
  const first=mount([read,answer('one'),board,{type:'user',text:'Again',id:'u'}, {type:'assistant',id:'thought',text:'',thinking:'Only',streaming:false},answer('two')])
  expect(view.host.querySelectorAll('[data-work-mark]')).toHaveLength(2)
  expect(first.closest('p')?.textContent).toContain('First paragraph')
  expect(view.host.querySelectorAll('[data-work-mark]')[1].closest('p')?.textContent).toContain('Last paragraph')
})
test('T-U-26.1.21 focus and paragraph hover reveal a normally hidden mark',()=>{
  const mark=mount()
  expect(mark.style.opacity).toBe('0')
  hover(mark.closest('p')!)
  expect(mark.style.opacity).toBe('1')
  act(()=>{mark.closest('p')!.dispatchEvent(new MouseEvent('mouseout',{bubbles:true}))})
  expect(mark.style.opacity).toBe('0')
  act(()=>mark.focus())
  expect(mark.style.opacity).toBe('1')
})
test('T-U-26.1.22 hover waits and never disturbs selection',()=>{
  const mark=mount()
  hover(mark,1);tick(600)
  expect(box()).toBeNull()
  const selection = window.getSelection()!
  selection.selectAllChildren(mark.closest('p')!)
  const before=selection.toString()
  hover(mark);tick(600)
  expect(box()).toBeNull()
  expect(selection.toString()).toBe(before)
  selection.removeAllRanges()
  hover(mark);tick(300)
  expect(box()).toBeNull()
  tick(300)
  expect(box()?.role ?? box()?.getAttribute('role')).toBe('tooltip')
})
test('T-U-26.1.23 leave closes a preview, Escape and outside press close a pinned box',()=>{
  const mark=mount()
  const column = mark.closest('[data-reading-column]')!
  Object.defineProperty(column, 'clientWidth', { value: 480 })
  vi.spyOn(column,'getBoundingClientRect').mockReturnValue(new DOMRect(0,0,192,120))
  const leave=()=>act(()=>{mark.dispatchEvent(new MouseEvent('mouseout',{bubbles:true}))})
  hover(mark);tick(500)
  expect(box()?.style.width).toBe('480px')
  expect(box()?.firstElementChild?.className).toContain('text-primary')
  leave();tick(250)
  expect(box()).toBeNull()
  click(mark);leave();tick(250)
  expect(box()?.getAttribute('role')).toBe('dialog')
  key(mark,'Escape')
  expect(box()).toBeNull()
  click(mark)
  act(()=>{document.body.dispatchEvent(new MouseEvent('pointerdown',{bubbles:true}))})
  expect(box()).toBeNull()
})
test('T-U-26.1.24 duration, named links without icons and plain steps',()=>{
  click(mount([read,board,web,tool('unknown'),tool('extension_logs',{extension:'mystery-tool'}),answer('a')]))
  expect(box()?.textContent).toContain('Worked 6m 34s')
  expect(box()?.querySelectorAll('li')).toHaveLength(5)
  expect(box()?.querySelectorAll('li')[4].textContent).toBe("Read an extension's logs")
  expect([...box()!.querySelectorAll('button,a')].map(e=>e.textContent)).toStrictEqual(['notes.md','Research','example.org/page'])
  expect(box()?.querySelector('svg')).toBeNull()
})
// Requirement (draft): REQ-008: Each activity kind shall give a step line naming the thing it touched, with its target.
test('T-U-26.1.26 plain names and targets cover the activity families',()=>{
  const rows=[read,tool('edit',{path:'plan.md'}),board,tool('map_read',{map:'Roadmap'}),web,
    {...tool('artifact_open',{artifact:'art_1a2b3c'}),result:JSON.stringify({ok:true,id:'art_1a2b3c',label:'Invoice'})},
    {...tool('extension_open',{target:'itm_1d913e'}),result:JSON.stringify({item:{id:'itm_1d913e',name:'Ledger'}})}]
  expect(steps(rows).map(s=>s.subject)).toStrictEqual(['notes.md','plan.md','Research','Roadmap','example.org/page','Invoice','Ledger'])
  expect(steps(rows).map(s=>s.target?.kind)).toStrictEqual(['file','file','board','map','web','artifact','extension'])
})
test('T-U-26.1.27 repeat updates collapse without swallowing a read',()=>{
  const update=tool('map_apply',{map:'Plan'})
  expect(steps([update,update,update,tool('map_read',{map:'Plan'})]).map(s=>s.verb)).toStrictEqual(['Updated the map','Read the map'])
})
// Requirement (draft): REQ-008: A tool with no wording shall read "Used {extension}" when the chat knows the extension that adds it, and "Used a tool" otherwise.
test('T-U-26.1.28 a tool with no wording names its extension or says it used a tool',()=>{
  const board:ToolMessage = {...tool('extension_add',{folder:'/synthetic/apps/sticky-board'},'add'),result:JSON.stringify({extension:{id:'sticky-board',name:'Sticky Board'}})}

  const lines = steps([board,tool('sticky_board',{},'note'),tool('secret_action')]).slice(1).map(s=>`${s.verb}${s.subject ? ` ${s.subject}` : ''}`)

  expect(lines).toStrictEqual(['Used Sticky Board','Used a tool'])
})

test('keeps the work mark when a streaming paragraph replaces its text',async()=>{
  const row = {id:"stream",createdAt:395000,type:'assistant' as const,streaming:true,text:'The first'}
  mount([read,row])
  act(()=>view.root.render(<ChatThread details="hidden" running messages={[read,{...row,text:'The first answer'}]} scrollKey="work"/>))
  tick(1000)
  await act(async()=>{})
  expect(view.host.querySelector('[data-work-mark]')?.closest('p')?.textContent).toContain('The first answer')
})

test('keeps a finished tool-only turn reachable at its last paragraph',()=>{
  const mark=mount([{id:'question',type:'user',text:'Check',createdAt:0},read,{id:'next',type:'user',text:'Done',createdAt:4000}])
  expect(mark?.closest<HTMLElement>('[data-message-id]')?.dataset.messageId).toBe('question')
  expect(mark?.querySelector('[data-tool-call-id="read"]')).toBeTruthy()
})
test('list activity describes a read without a count',()=>{
  const list={...tool('map_list'),result:JSON.stringify({maps:[{name:'One'},{name:'Two'}]})}
  expect(steps([list])[0]).toMatchObject({verb:'Read the maps',subject:''})
})
