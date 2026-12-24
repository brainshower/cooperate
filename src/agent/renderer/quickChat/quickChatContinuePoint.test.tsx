// Phase 26 — Agent UI Redesign: a quick chat's Continue point (REQ-043, REQ-045 AC2; C-24, C-31).
// Test Plans: agent-ui-redesign §4.8, provenance-foundations §4.5.3
// Phase 25 — Provenance Foundations (REQ-020)
// NO-TRACE: Additional report regressions cover saved errors and message jumps.
// The same conversation is played live through the chat's events and read back through the
// session-file reader; the report and the chat after Continue must hold the same messages.
import {act,type ReactNode} from 'react'
import {createRoot} from 'react-dom/client'
import {afterEach,beforeEach,describe,expect,it,test,vi} from 'vitest'
import {useChatsStore} from '../../../renderer/stores/chatsStore'
import {useInterruptStore} from '../../../renderer/interrupts/interruptStore'
import {useAnswerSessions} from '../../../renderer/interrupts/answerSessions'
import type {Chat} from '../../../shared/types'
import {handleCodingEvent,useCodingStore,type CodingMessage} from '../codingStore'
import {parseSessionTranscript} from '../../main/sessionFiles'
import {QuickChatBody} from './QuickChatBody'

vi.mock('electron',()=>({app:{getPath:vi.fn(()=>'/tmp')}}))
vi.mock('../../../main/runtime/runtimeManager',()=>({runtimes:{resolve:vi.fn()}}))
vi.mock(import('../../../renderer/chat/ComposerDictation'),()=>({ComposerDictation:()=>null}))
// The chat layout: the report, then each message after the Continue point as its text.
const none:CodingMessage[]=[]
vi.mock('./QuickChatConversation',()=>({QuickChatConversation:({beforeMessages,fromIndex=0}:{beforeMessages:ReactNode;fromIndex?:number})=>{
  const messages:CodingMessage[]=useCodingStore(s=>s.panels['cate-direct:q']?.messages??none)
  return <>{beforeMessages}<div data-after-continue="">{messages.slice(fromIndex).map(m=><p key={m.id}>{
    m.type==='tool' ? `[${m.name}]` : m.type==='user'||m.type==='assistant'||m.type==='system' ? m.text : ''}</p>)}</div></>
}}))

const ws='ws',rootPath='/workspace',key='cate-direct:q'
const chat:Chat={id:'q',quick:true,title:'Publish',attachedToPanelId:'p',createdAt:1,updatedAt:1,
  quickSource:{chatId:'src',entryId:'reply',quote:'Synthetic quote',instruction:'Publish'}}

// One Pi message in the shape the session file keeps; `continue` is the user pressing Continue.
type PiMessage=Record<string,unknown> & {role:'user'|'assistant'|'toolResult'}
type Step=PiMessage | 'continue' | 'reply starts'
const user=(text:string):PiMessage=>({role:'user',content:[{type:'text',text}]})
const reply=(text:string):PiMessage=>({role:'assistant',stopReason:'stop',content:[{type:'text',text}]})
const call=(id:string,name:string,args:Record<string,unknown>={}):PiMessage=>({role:'assistant',stopReason:'toolUse',content:[{type:'toolCall',id,name,arguments:args}]})
const result=(id:string,text:string,details?:unknown):PiMessage=>({role:'toolResult',toolCallId:id,content:[{type:'text',text}],...(details?{details}:{})})
const blockedAsk=call('alternative','ask_user',{reason:'blocked',narrative:'There is no sticky board.',
  questions:[{question:'Where instead?',options:[{label:'Create one'},{label:'Use notes'}]}]})
const answered=result('alternative','Create one',{resolution:'answer',questions:[{question:'Where instead?',options:[{label:'Create one'},{label:'Use notes'}]}],answers:[['Create one']]})

function live(message:PiMessage) {
  if (message.role==='user') return handleCodingEvent(key,{type:'message_start',message})
  if (message.role==='toolResult') return handleCodingEvent(key,{type:'tool_execution_end',toolCallId:message.toolCallId,result:{content:message.content,details:message.details}})
  handleCodingEvent(key,{type:'message_start',message:{role:'assistant'}})
  const content=message.content as Array<Record<string,unknown>>
  for (const block of content) if (block.type==='text') handleCodingEvent(key,{type:'message_update',assistantMessageEvent:{type:'text_delta',delta:block.text}})
  handleCodingEvent(key,{type:'message_end',message})
  for (const block of content) if (block.type==='toolCall') handleCodingEvent(key,{type:'tool_execution_start',toolCallId:block.id,toolName:block.name,args:block.arguments})
}

let host:HTMLDivElement, root:ReturnType<typeof createRoot>
const render=()=>act(()=>root.render(<QuickChatBody workspaceId={ws} rootPath={rootPath} chatId="q" onClose={vi.fn()}/>))
const pressContinue=async()=>{
  render()
  const button=[...host.querySelectorAll('button')].find(b=>b.textContent==='Continue in a quick chat')!
  await act(async()=>button.click())
}
function split() {
  return {report:host.querySelector('[data-testid=quick-chat-report]')?.textContent ?? '',
    chat:[...host.querySelectorAll('[data-after-continue] p')].map(p=>p.textContent)}
}

/** Plays the steps live, then reads the same messages back from a session file; returns both splits. */
async function liveAndReadBack(steps:Step[],{hydrated=false}={}) {
  const saved=steps.filter((s):s is PiMessage=>typeof s!=='string')
  const file=(messages:PiMessage[])=>messages.map((message,i)=>JSON.stringify({type:'message',id:`e${i}`,timestamp:new Date(1000+i).toISOString(),message})).join('\n')
  useCodingStore.getState().init(key)
  let played=0
  for (const step of steps) {
    if (step==='continue') {
      // A chat reopened from its file before Continue holds the file's rows, not the live ones.
      if (hydrated) useCodingStore.getState().loadMessages(key,parseSessionTranscript(file(saved.slice(0,played)),'').messages as CodingMessage[])
      await pressContinue()
    } else if (step==='reply starts') handleCodingEvent(key,{type:'message_start',message:{role:'assistant'}})
    else { live(step); played++ }
  }
  render()
  const shown=split()
  act(()=>{
    useCodingStore.getState().loadMessages(key,parseSessionTranscript(file(saved),'').messages as CodingMessage[])
    useChatsStore.getState().patchChat(rootPath,'q',{archivedAt:2})
  })
  render()
  return {shown,readBack:split()}
}

beforeEach(()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  const savePoint=async(_ws:string,_panel:string,_action:string,options:{index:number;entryId?:string})=>
    ({...chat,quickContinueAt:options.index,quickContinueEntryId:options.entryId})
  Object.assign(window,{electronAPI:{attachedChat:vi.fn<typeof savePoint>(savePoint)}})
  useAnswerSessions.setState({sessions:[]})
  useInterruptStore.setState({pending:[]})
  useCodingStore.setState({panels:{}})
  useChatsStore.setState({chatsByRoot:{[rootPath]:[chat]}})
  host=document.createElement('div')
  root=createRoot(host)
})
afterEach(()=>{act(()=>root.unmount());vi.unstubAllGlobals()})

describe('T-U-26.2.21 a continued quick chat reads back with its Continue point where it was',()=>{
  it('keeps the first reply after Continue in the chat when the report ended on a question with no text',async()=>{
    const {shown,readBack}=await liveAndReadBack([user('Publish'),blockedAsk,'continue',answered,reply('Added the beacon to Launch.')])
    expect(shown.chat).toContain('Added the beacon to Launch.')
    expect(shown.report).not.toContain('Added the beacon to Launch.')
    expect(readBack).toEqual(shown)
  })
  it('keeps a note sent after Continue out of a report whose step had no text',async()=>{
    const {shown,readBack}=await liveAndReadBack([user('Publish'),call('make','board_create',{name:'Launch'}),result('make','{}'),reply('Made Launch.'),
      'continue',user('Also add a date'),reply('Added the date.')])
    expect(shown.chat).toEqual(['Also add a date','Added the date.'])
    expect(readBack).toEqual(shown)
  })
  it('holds after two steps with no text',async()=>{
    const {shown,readBack}=await liveAndReadBack([user('Publish'),call('list','board_list'),result('list','[]'),call('make','board_create',{name:'Launch'}),result('make','{}'),
      reply('Made Launch.'),'continue',user('Also add a date'),reply('Added the date.')])
    expect(shown.chat).toEqual(['Also add a date','Added the date.'])
    expect(readBack).toEqual(shown)
  })
  it('holds when Continue was pressed on a chat reopened from its file',async()=>{
    const {shown,readBack}=await liveAndReadBack([user('Publish'),blockedAsk,'continue',answered,reply('Added the beacon to Launch.')],{hydrated:true})
    expect(shown.chat).toContain('Added the beacon to Launch.')
    expect(readBack).toEqual(shown)
  })
  it('puts a reply that had started, with no text yet, after Continue',async()=>{
    const {shown,readBack}=await liveAndReadBack([user('Publish'),call('make','board_create',{name:'Launch'}),result('make','{}'),'reply starts','continue',reply('Made Launch.')])
    expect(shown.chat).toEqual(['Made Launch.'])
    expect(readBack).toEqual(shown)
  })
  it('reads a chat saved before this change as it read before',async()=>{
    // A saved point counted every live row; on the file's rows it is an index, as before.
    useChatsStore.setState({chatsByRoot:{[rootPath]:[{...chat,quickContinueAt:2,archivedAt:2}]}})
    useCodingStore.getState().init(key)
    act(()=>useCodingStore.getState().loadMessages(key,parseSessionTranscript([user('Publish'),reply('Made Launch.'),user('Also add a date')]
      .map((message,i)=>JSON.stringify({type:'message',id:`e${i}`,message})).join('\n'),'').messages as CodingMessage[]))
    render()
    expect(split().chat).toEqual(['Also add a date'])
  })
})


// Requirement: REQ-020: When an archived quick chat lacks a live notice before Continue, the quick chat panel shall keep the report and follow-up messages separated at the saved entry.
test('T-U-25.2.05 keeps the first follow-up in the chat when a live notice disappears before the Continue point',async()=>{
  const transcript=(messages:PiMessage[])=>parseSessionTranscript(messages.map((message,i)=>
    JSON.stringify({type:'message',id:`e${i}`,timestamp:new Date(1000+i).toISOString(),message})).join('\n'),'').messages
  const report=[user('Publish'),reply('Made Launch.')]
  const followUp=[user('Also add a date'),reply('Added the date.')]
  useChatsStore.setState({chatsByRoot:{[rootPath]:[{...chat,sessionFile:'quick.jsonl'}]}})
  useCodingStore.getState().init(key)
  useCodingStore.getState().setSessionReady(key,true)
  Object.assign(window.electronAPI,{agentLoadSessionMessages:async()=>transcript(report)})
  handleCodingEvent(key,{type:'extension_error',extensionPath:'tools.ts',event:'session_start',error:'Load failed'})
  report.forEach(live)
  await pressContinue()
  act(()=>followUp.forEach(live))
  expect(split().report).toContain('Made Launch.')
  expect(split().chat).toStrictEqual(['Also add a date','Added the date.'])

  act(()=>{
    useCodingStore.getState().loadMessages(key,transcript([...report,...followUp]) as CodingMessage[])
    useChatsStore.getState().patchChat(rootPath,'q',{archivedAt:2})
  })
  expect(split().chat).toStrictEqual(['Also add a date','Added the date.'])
  expect(split().report).toContain('Made Launch.')
  expect(split().report).not.toContain('Also add a date')
  expect(window.electronAPI.attachedChat).toHaveBeenCalledWith(ws,'p','continue',expect.objectContaining({entryId:'e1'}),'q')
})

// Requirement: REQ-020: The saved report shall retain the last failed retry before Continue.
test('a retry replacing an earlier error stays above the first follow-up',async()=>{
  const failed=(errorMessage:string):PiMessage=>({role:'assistant',stopReason:'error',errorMessage,content:[]})
  const report=[user('Publish'),failed('Unavailable'),failed('Rate limited')]
  const transcript=(items:PiMessage[])=>parseSessionTranscript(items.map((message,i)=>
    JSON.stringify({type:'message',id:`e${i}`,message})).join('\n'),'').messages as CodingMessage[]
  useChatsStore.setState({chatsByRoot:{[rootPath]:[{...chat,sessionFile:'quick.jsonl'}]}})
  useCodingStore.getState().init(key)
  useCodingStore.getState().setSessionReady(key,true)
  Object.assign(window.electronAPI,{agentLoadSessionMessages:async()=>transcript(report)})
  report.forEach(live)
  await pressContinue()
  act(()=>{
    useCodingStore.getState().loadMessages(key,transcript([...report,user('Try tomorrow')]))
    useChatsStore.getState().patchChat(rootPath,'q',{archivedAt:2})
  })
  expect(split().report).toContain('Rate limited')
  expect(split().chat).toStrictEqual(['Try tomorrow'])
})

// Requirement: REQ-020 AC4: An archived selection report shall outline a linked reply even before Continue.
test('a saved report opens at the requested answer',async()=>{
  const {requestChatJump,settleChatJump}=await import('../chatJumpRequests')
  useChatsStore.setState({chatsByRoot:{[rootPath]:[{...chat,archivedAt:2}]}})
  useCodingStore.getState().init(key)
  useCodingStore.getState().loadMessages(key,parseSessionTranscript([user('Publish'),reply('Made Launch.')]
    .map((message,i)=>JSON.stringify({type:'message',id:`e${i}`,message})).join('\n'),'').messages as CodingMessage[])
  requestChatJump({chatId:'q',entryId:'e1',role:'assistant',text:'Made Launch.'},()=>{})
  try {
    render()
    expect(host.querySelector('[data-jump-highlight=true]')?.textContent).toBe('Made Launch.')
  } finally { settleChatJump('q',false) }
})

// Requirement: REQ-020 AC4: A link to a saved tool call shall highlight the corresponding report step.
test('a saved report jumps to its tool step',async()=>{
  const {requestChatJump,settleChatJump}=await import('../chatJumpRequests')
  useChatsStore.setState({chatsByRoot:{[rootPath]:[{...chat,archivedAt:2}]}})
  useCodingStore.getState().init(key)
  useCodingStore.getState().loadMessages(key,parseSessionTranscript([user('Publish'),call('make','board_create',{name:'Launch'}),result('make','{}')]
    .map((message,i)=>JSON.stringify({type:'message',id:`e${i}`,message})).join('\n'),'').messages as CodingMessage[])
  requestChatJump({chatId:'q',toolCallId:'make',role:'tool',text:''},()=>{})
  try {
    render()
    expect(host.querySelector('[data-jump-highlight=true]')).toHaveAttribute('data-testid','quick-step')
  } finally { settleChatJump('q',false) }
})
