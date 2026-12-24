// @vitest-environment jsdom
// Test Plan: agent-ui-redesign §5.2
import { useInterruptStore } from '../../renderer/interrupts/interruptStore'
import React, { act } from 'react'
import { beforeEach, afterEach, expect, vi, test } from 'vitest'
import { ChatThread } from './ChatThread'
import { ListBullets } from '@phosphor-icons/react'
import { FOCUS_RING } from './header/focusRing'
import { AgentHeader } from './header/AgentHeader'
import { useExtensionsStore } from '../../renderer/stores/extensionsStore'
import { useSettingsStore } from '../../renderer/stores/settingsStore'
import { overview, seed, seedWorkspace, render, stubElectron, WS, type Rendered } from './test-support/overviewFixtures'
import type { CodingMessage, ToolMessage } from './codingStore'

let mounted: Rendered | undefined
beforeEach(() => {
  stubElectron()
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} })
})
afterEach(() => { mounted?.unmount(); mounted = undefined; vi.unstubAllGlobals() })
const tool = (name: string, status: ToolMessage['status'] = 'success'): ToolMessage =>
  ({ type:'tool', name, id:name, toolCallId:name, args:{path:'notes.md'}, status })
const question: CodingMessage = {type:'user', id:'user', text:'Check this'}
const answer: CodingMessage = {type:'assistant',id:'answer',text:'The answer',streaming:false,stopReason:'stop',model:'Example model'}
const messages = [question,tool('read'),tool('bash'),answer]
function thread(details: 'hidden'|'shown', rows: CodingMessage[] = messages, running = false) {
  const element = <ChatThread workspaceId={WS} details={details} messages={rows} running={running} scrollKey="reading" />
  if (!mounted) mounted = render(element)
  else act(() => mounted!.root.render(element))
  return mounted.host
}
test('T-U-26.1.09 Collapse finished work has no effect while details are hidden', () => {
  for (const agentCollapseFinishedWork of [true,false]) {
    act(() => useSettingsStore.setState({ agentCollapseFinishedWork }))
    const host = thread('hidden')
    expect(host.textContent).toContain('The answer')
    expect(host.querySelector('[data-work-run]')).toBeNull()
  }
})
test('T-U-26.1.10 finished work, events, notices and the model return only in Shown', () => {
  const rows: CodingMessage[] = [question,tool('read'),tool('bash'),
    {type:'event',id:'goal',event:{kind:'goal',at:'2026-09-27T12:00:00Z',actorId:'a',from:null,to:'New goal',by:{kind:'human',name:'you'}}},
    {type:'system',id:'info',text:'Informational',kind:'info'},
    {type:'assistant',id:'thought',text:'',thinking:'Planning',streaming:false},answer]
  const host = thread('hidden',rows)
  expect(host.querySelector('[data-work-run]')).toBeNull()
  expect(host.textContent).not.toMatch(/New goal|Informational|Example model|Planning/)
  thread('shown',rows)
  expect(host.querySelector('[data-work-run]')).toBeTruthy()
  for (const text of ['New goal','Informational','Example model']) expect(host.textContent).toContain(text)
})
test('T-U-26.1.11 user and agent text and errors survive hiding work', () => {
  const host = thread('hidden',[...messages,{type:'system',kind:'error',text:'Cannot continue',id:'e'}])
  for (const text of ['Check this','The answer']) expect(host.textContent).toContain(text)
  expect(host.querySelector('[data-activity-family="error"]')).toBeTruthy()
  expect(host.querySelector('[data-message-role="tool"]')).toBeNull()
})
test('T-U-26.1.15 the hidden header shows only a bold meter at the threshold', () => {
  for (const [used,hidden,expected] of [[84,true,undefined],[85,true,'85%'],[48,false,'48%·9.1k']] as const) {
    const data = overview({stats:{...overview().stats,context:{used,window:100}}})
    seed(data)
    mounted = render(<AgentHeader workspaceId={WS} actorId={data.actor.id} overview={data} hideDetails={hidden} />)
    const line = mounted.host.querySelector<HTMLElement>('[data-stat-line]')
    expect(line?.textContent).toBe(expected)
    if (used===85) expect(line?.style.fontWeight).toBe('800')
    mounted.unmount()
    mounted = undefined
  }
})
test('T-U-26.1.16 needs input and failures stay visible when status is hidden', () => {
  for (const status of ['working','needs-input','failed'] as const) {
    const data = overview({status, failure:status==='failed' ? {source:'turn-error',text:'failed'} : undefined})
    seed(data)
    mounted = render(<AgentHeader workspaceId={WS} actorId={data.actor.id} overview={data} hideDetails />)
    if (status === 'failed') expect(mounted.host.querySelector('[data-status-chip]')?.textContent).toBe('Failed')
    else expect(mounted.host.querySelector('[data-status-chip]')).toBeNull()
    expect(!!mounted.host.querySelector('[data-panel-needs-input]')).toBe(status==='needs-input')
    expect(!!mounted.host.querySelector('[data-why-failed]')).toBe(status==='failed')
    mounted.unmount()
    mounted = undefined
  }
})
test('T-U-26.1.18 one running step gives way to the work mark', () => {
  const host = thread('hidden',[question,tool('read','running')],true)
  expect(host.querySelector('[data-live-line]')?.textContent).toContain('notes.md')
  thread('hidden')
  expect(host.querySelector('[data-live-line]')).toBeNull()
  expect(host.querySelector('[data-work-mark]')).toBeTruthy()
})
test('T-U-26.1.19 two steps have one live line, or the shipped run with details shown', () => {
  const steps = [question,tool('bash'),tool('edit','running')]
  const host = thread('hidden',steps,true)
  expect(host.querySelectorAll('[data-live-line]')).toHaveLength(1)
  thread('shown',steps,true)
  expect(host.querySelector('[data-live-line]')).toBeNull()
  expect(host.querySelector('[data-work-run-live]')).toBeTruthy()
})

test('T-U-26.1.12 Shown retains the shipped activity sequence and labels', () => {
  const host = thread('shown')
  expect([...host.querySelectorAll('[data-message-id], [data-work-run]')].map(el =>
    el.getAttribute('data-message-id') ?? 'work')).toMatchInlineSnapshot(`
    [
      "user",
      "work",
      "read",
      "bash",
      "answer",
    ]
  `)
  expect(host.textContent).toContain('Example model')
})

test('T-U-26.1.13 changing details keeps the same reader offset', () => {
  const host = thread('hidden')
  const scroller = host.querySelector<HTMLElement>('[data-pi-transcript]')!
  const answerRow = host.querySelector<HTMLElement>('[data-message-id="answer"]')!
  Object.defineProperty(scroller,'clientHeight',{ value:300 })
  Object.defineProperty(scroller,'scrollHeight',{ value:1100 })
  scroller.scrollTop = 400
  vi.spyOn(scroller,'getBoundingClientRect').mockReturnValue(new DOMRect(0,0,500,300))
  const measure = vi.spyOn(HTMLElement.prototype,'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.dataset.messageId !== answerRow.dataset.messageId) return new DOMRect(0,-300,500,10)
    return new DOMRect(0,(host.querySelector('[data-work-run]') ? 520 : 380)-scroller.scrollTop,500,120)
  })
  try {
    expect(answerRow.getBoundingClientRect().top).toBe(-20)
    thread('shown')
    expect(host.querySelector('[data-message-id="answer"]')!.getBoundingClientRect().top).toBe(-20)
    thread('hidden')
    expect(host.querySelector('[data-message-id="answer"]')!.getBoundingClientRect().top).toBe(-20)
  } finally { measure.mockRestore() }
})

test('T-U-26.1.10 hides acted-on controls, event cards and subordinate work until Shown', () => {
  const at = '2026-12-14T13:10:00Z'
  const rows: CodingMessage[] = [question,
    ...['plan_complete','external_tools_propose','subagent','spawn_agent','create_coding_agent','orchestrate','show_target','extension_add'].map(name=>tool(name)),
    {type:'event',id:'returned',event:{kind:'return',actorId:'w',name:'Research',at,outcome:'done',summary:'Found three articles'}},
    {type:'event',id:'closed',event:{kind:'close',actorId:'w',name:'Research',at,how:'Closed'}},
    {type:'event',id:'snapshot',event:{kind:'snapshot',at,trigger:'click',stats:overview().stats,tree:{tokens:100,costUsd:0,subAgents:0,notMetered:0}}},
    answer]
  const host=thread('hidden',rows)
  const visible = () => [...host.querySelectorAll<HTMLElement>('[data-message-id]:not([hidden])')].map(el=>el.dataset.messageId)
  expect(visible()).toStrictEqual(['user','answer'])
  thread('shown',rows)
  for (const row of rows) expect(visible()).toContain(row.id)
})

test('T-U-26.1.11 questions, approvals, pending setup and a waiting plan remain reachable', () => {
  const old=useInterruptStore.getState().pending
  const approval = { id:'permit', state:'pending', payload:{toolApproval:{
    variant:'journal',callId:'journal',callerKind:'agent',toolId:'cooperate-journal',service:'CoOperate',
    action:'read-journal',group:'reads',catchAll:false,items:[{id:'only',args:{},schemaRef:{type:'object'},summary:'Review'}],
  }} }
  useInterruptStore.setState({ pending:[approval] as never })
  try {
    const asked={...tool('ask_user'),args:{questions:[{question:'Which month?'}]},result:'June'}
    const rows: CodingMessage[] = [question,asked,tool('journal','running'),tool('external_tools_propose','pending'),
      {...tool('ask_user','running'),id:'waiting',toolCallId:'waiting'},tool('plan_complete')]
    const host=thread('hidden',rows,true)
    expect(host.querySelector('[data-tool-approval="permit"]')).toBeTruthy()
    for(const m of rows) expect(host.querySelector('[data-message-id="'+m.id+'"]:not([hidden])')).toBeTruthy()
  } finally { act(()=>useInterruptStore.setState({pending:old})) }
})

test('P-28 hidden return rows target the answer and active tools target the live line',async()=>{
  const { highlightChatRow }=await import('./chatJump')
  const { findChatRow }=await import('./chatJumpRequests')
  const host=thread('hidden',[question,
    {type:'event',id:'returned',event:{kind:'return',actorId:'w',name:'Research',at:'2026-12-14T13:10:00Z',outcome:'done',summary:'Checked'}},
    answer])
  const returned=host.querySelector<HTMLElement>('[data-message-id="returned"]')
  expect(returned).toBeTruthy()
  highlightChatRow(returned!)
  expect(host.querySelector('[data-message-id="answer"]')?.hasAttribute('data-jump-highlight')).toBe(true)
  thread('hidden',[question,tool('read','running')],true)
  const current=findChatRow(host,{chatId:'chat',role:'tool',text:'',toolCallId:'read'})
  expect(current).toBeTruthy()
  highlightChatRow(current!)
  expect(host.querySelector('[data-live-line]')?.hasAttribute('data-jump-highlight')).toBe(true)
})

test('T-U-26.1.16 the dismissed question still offers Waiting for you with details hidden', () => {
  const data = overview({ status: 'waiting-on-user' })
  seed(data)
  mounted = render(<AgentHeader workspaceId={WS} actorId={data.actor.id} overview={data} hideDetails />)
  expect(mounted.host.querySelector('button[data-status-chip]')?.textContent).toBe('Waiting for you')
})

test('T-U-26.1.11 an extension request appears in place before the reply ends and folds after Not now', () => {
  const old = useExtensionsStore.getState()
  const result = { status:'pending', requestId:'install', extension:{ id:'notes', name:'Notes' }, newVersion:1, installedVersion:null, accessEntries:[] }
  const rows = [question, { ...tool('extension_add'), result:JSON.stringify(result) }]
  const approval = { ...result, extensionId:'notes', name:'Notes', state:'pending' }
  useExtensionsStore.setState({ installedLoaded:true, approvals:[], refresh:vi.fn() })
  try {
    const host = thread('hidden',rows,true)
    act(() => useExtensionsStore.setState({ approvals:[approval] as never }))
    const card = () => host.querySelector('[data-message-id="extension_add"] [data-install-card]')
    expect(card()?.textContent).toContain('Not now')
    act(() => useExtensionsStore.setState({ approvals:[{ ...approval, state:'declined' }] as never }))
    expect(card()).toBeNull()
    thread('shown',rows,true)
    expect(card()?.getAttribute('data-install-card-state')).toBe('not-installed')
  } finally { act(() => useExtensionsStore.setState(old)) }
})

test('T-U-26.1.11 a live coding run offers its decision in place only from completion until Keep', () => {
  const run = { panelId:'terminal', worktreeId:'tree', ownsWorktree:true }
  const update = (changes: object) => act(() => seedWorkspace({ terminal:{ codingAgentRun:{ ...run, ...changes } } }))
  update({})
  try {
    const rows = [question, { ...tool('create_coding_agent'), result:JSON.stringify({ panelId:'terminal', status:'working' }) }, answer]
    const host = thread('hidden',rows)
    const card = () => host.querySelector('[data-message-id="create_coding_agent"] [data-tool-name="create_coding_agent"]')
    expect(card()).toBeNull()
    update({ endedAt:1, exitCode:0 })
    expect(card()?.textContent).toContain('Keep')
    update({ endedAt:1, exitCode:0, keptAt:2 })
    expect(card()).toBeNull()
    thread('shown',rows)
    expect(card()?.textContent).toContain('Kept')
  } finally { act(() => seedWorkspace()) }
})

test('T-U-26.1.74 Timeline has the list glyph and the shared keyboard focus ring', () => {
  mounted = render(<>
    <AgentHeader workspaceId={WS} timeline={{ open:false, toggle:vi.fn() }} hideDetails />
    <ListBullets size={13} />
  </>)
  const button = mounted.host.querySelector('button[aria-label="Timeline"]')
  expect.soft(button?.className).toContain(FOCUS_RING)
  expect(button?.querySelector('svg')?.outerHTML).toBe(mounted.host.lastElementChild?.outerHTML)
})

test('T-U-26.1.16 a closed failed run keeps its outcome and failure link with details hidden', () => {
  const data = overview({ status:'closed', outcome:'failed', failure:{ source:'turn-error', text:'Disconnected' } })
  seed(data)
  mounted = render(<AgentHeader workspaceId={WS} actorId={data.actor.id} overview={data} hideDetails />)
  expect(mounted.host.querySelector('[data-status-chip]')?.textContent).toBe('Closed · failed')
  expect(mounted.host.querySelector('[data-why-failed]')?.textContent).toBe('Why it failed')
})
