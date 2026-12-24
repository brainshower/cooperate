// Test Plan: agent-ui-redesign §5.2
import React, { act } from 'react'
import { afterEach, expect, vi, test } from 'vitest'
import { render, type Rendered } from '../test-support/overviewFixtures'
import { emptyTimeline, type ChatTimelineFile } from '../../../shared/timeline'
import { TimelinePane, useTimeline } from './TimelinePane'
import { TimelineShading, timelineColor } from './TimelineShading'

let view: Rendered
afterEach(() => { view?.unmount(); vi.useRealTimers(); vi.unstubAllGlobals() })
const file = (minutes: number[]) => ({
  ...emptyTimeline('chat'), sentThrough: 6,
  entries: minutes.map((minute, i) => ({
    start: i * 3 + 1, id: 'part' + i, startEntryId: 'u' + (1 + i * 3),
    startedAt: new Date(2026,11,14,10,minute).getTime(), label: 'Activity ' + i,
  })),
})
const pane = (data: ChatTimelineFile) => <TimelinePane data={data} model="Sample" overlay={false} active={0} onSelect={vi.fn()} onClose={vi.fn()}/>

test('T-U-26.1.89 an unsupported joined server does not offer a button or throw', async () => {
  vi.stubGlobal('electronAPI', { projectTimelineLoad: async () => null, onProjectTimelineChanged: () => () => {} })
  function Chat() { return useTimeline('/workspace','chat') ? <button/> : null }
  await act(async () => { view = render(<Chat/>) })
  expect(view.host.childElementCount).toBe(0)
})

test.each([
  ['no-key','there is no key for Sample'], ['model-gone','Sample is no longer available'],
  ['unreachable',"the server for Sample can't be reached"], ['no-answer',"the model didn't answer"],
] as const)('T-U-26.1.90 T-U-26.1.91 T-I-26.1.26 muted failure for %s after two attempts', (reason, label) => {
  const data = file([])
  data.failures = { count: 1, reason }
  view = render(pane(data))
  expect(view.host.textContent).not.toContain(label)
  act(() => view.root.render(pane({ ...data, failures: { count: 2, reason } })))
  const line = view.host.querySelector('[data-timeline-failure]')!
  expect(line.textContent).toContain(label)
  expect(line.textContent).toContain('Change the model in Global Settings')
  expect(line.className).toContain('text-muted')
  expect(view.host.innerHTML).not.toContain('needs-input')
  expect(view.host.querySelectorAll('[data-timeline-failure] button')).toHaveLength(1)
  act(() => view.root.render(pane(file([]))))
  expect(view.host.textContent).not.toContain(label)
})

test('T-U-26.1.93 T-U-26.1.94 dates and gaps start at an hour on the same day', () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026,11,16,15))
  view = render(pane(file([0,59,119,1440,2880])))
  const headings = [...view.host.querySelectorAll('h3')]
  expect(headings.map(h => h.textContent)).toStrictEqual(['Monday, December 14','Yesterday','Today'])
  expect(headings[2].className).toContain('uppercase')
  expect(view.host.querySelector('time')?.textContent).toBe('10:00 AM')
  expect(view.host.textContent?.match(/later/g)).toHaveLength(1)
  expect(view.host.textContent).toContain('1 hr later')
})

test('T-U-26.1.95 T-U-26.1.96 an empty note gives way to a read-only list preserving scroll', () => {
  view = render(pane(file([])))
  expect(view.host.textContent).toContain('The timeline starts after your first few messages.')
  act(() => view.root.render(pane(file([0]))))
  const list = view.host.querySelector('[data-timeline-list]')!
  list.scrollTop = 80
  act(() => view.root.render(pane(file([0,30]))))
  expect(view.host.querySelector('[data-timeline-list]')!.scrollTop).toBe(80)
  for (const button of view.host.querySelectorAll('button')) expect(button.classList.contains('focus-visible:ring-agent')).toBe(true)
  expect(list.querySelectorAll('button')).toHaveLength(2)
  expect(list.querySelector('button')!.style.boxShadow).toContain('--tw-ring-shadow')
  expect(list.textContent).not.toContain('Latest')
})

test('T-U-26.1.97 T-U-26.1.98 T-U-26.1.99 shading follows the top, cycles, and leaves the tail untouched', () => {
  const onActive = vi.fn()
  const rows = Array.from({length:11}, (_, i) => <div key={i}>{i+1}</div>)
  const show = (data?:ChatTimelineFile) => <div data-pi-transcript><TimelineShading data={data} active={0}
    turns={rows.map((_,i)=>i+1)} onActive={onActive}>{rows}</TimelineShading></div>
  view = render(show(file([0,60])))
  const parts = view.host.querySelectorAll<HTMLElement>('[data-timeline-part]')
  expect([...parts].map(p=>p.textContent)).toStrictEqual(['123','456'])
  expect(parts[0].nextElementSibling).toBe(parts[1])
  expect(parts[1].nextElementSibling?.textContent).toBe('7')
  for (let i=0;i<20;i++) expect(timelineColor(i)).not.toBe(timelineColor(i+1))
  vi.spyOn(parts[0],'getBoundingClientRect').mockReturnValue(new DOMRect(0,-250,600,250))
  vi.spyOn(parts[1],'getBoundingClientRect').mockReturnValue(new DOMRect(0,0,600,300))
  act(()=>view.host.firstChild!.dispatchEvent(new Event('scroll')))
  expect(onActive).toHaveBeenLastCalledWith(1)
  act(()=>view.root.render(show()))
  expect(view.host.querySelector('[data-timeline-part]')).toBeNull()
})

test('measures the pause from the last reply, excluding time spent in the preceding part',()=>{
  const data=file([0,120])
  view=render(<TimelinePane data={data} overlay={false} active={0} model="" onClose={vi.fn()} onSelect={vi.fn()}
    messages={[{type:'assistant',id:'reply',text:'Done',streaming:false,createdAt:data.entries[1].startedAt-60000},
      {type:'user',id:'next',entryId:'u4',text:'Next',createdAt:data.entries[1].startedAt}]}/>)
  expect(view.host.textContent).not.toContain('later')
})

test('T-I-26.1.28 the edited transcript can resolve every surviving jump',async()=>{
  const {fileWith}=await import('../../../shared/timeline/fixtures')
  const {truncateTimeline}=await import('../../../shared/timeline')
  const {findChatRow}=await import('../chatJumpRequests')
  const {ChatThread}=await import('../ChatThread')
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
  const rows=[1,2,3].map(n=>({type:'user' as const,id:'row'+n,entryId:'id'+n,text:n===3?'Edited':'Question '+n}))
  const remaining=truncateTimeline(fileWith(2),2)
  view=render(<ChatThread messages={rows} running={false} scrollKey="edited"/>)
  expect(remaining.entries).toHaveLength(1)
  const jump=(entryId:string)=>findChatRow(view.host,{chatId:'chat',role:'user',entryId,text:''})
  expect(jump('id7')).toBeNull()
  for(const entry of remaining.entries) expect(jump(entry.startEntryId)?.textContent).toContain('Question 1')
})

test('measures a live pause even before transcript IDs arrive',()=>{
  const data=file([0,120])
  const start=data.entries[1].startedAt
  const users=[1,2,3,4].map(i=>({type:'user' as const,text:'Question '+i,id:String(i),createdAt:start-(4-i)*60000}))
  view=render(<TimelinePane data={data} overlay={false} active={0} model="" onClose={vi.fn()} onSelect={vi.fn()}
    messages={[...users.slice(0,3),{type:'assistant',id:'reply',text:'Done',streaming:false,createdAt:start-30000},users[3]]}/>)
  expect(view.host.textContent).not.toContain('later')
})
