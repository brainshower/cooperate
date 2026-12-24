// Test Plan: agent-ui-redesign §5.2
import {act, type ReactNode} from 'react'
import {createRoot} from 'react-dom/client'
import {afterEach,beforeEach,describe,expect,it,vi, test} from 'vitest'
import {useChatsStore} from '../../../renderer/stores/chatsStore'
import {useInterruptStore} from '../../../renderer/interrupts/interruptStore'
import {useAnswerSessions} from '../../../renderer/interrupts/answerSessions'
import type {Chat, Interrupt} from '../../../shared/types'
import {t} from '../../../shared/i18n'
import {useCodingStore,type CodingMessage,type ToolMessage} from '../codingStore'
import {promptDirectChat} from '../directChatSession'
import {codingClient} from '../codingClient'
import {QuickChatBody} from './QuickChatBody'
import {selectionPrompt} from './selectionAction'

vi.mock('../../../renderer/chat/ComposerDictation',()=>({ComposerDictation:()=>null}))
vi.mock('../directChatSession',async original=>({...await original<typeof import('../directChatSession')>(),promptDirectChat:vi.fn(async()=>true)}))
vi.mock('./QuickChatConversation',()=>({QuickChatConversation:({beforeMessages,afterMessages}:{beforeMessages:ReactNode;afterMessages:ReactNode})=><>{beforeMessages}<textarea data-compose/>{afterMessages}</>}))
const ws='ws',rootPath='/workspace',key='cate-direct:q'
const quickSource={chatId:'src',entryId:'reply',quote:'Synthetic quote',instruction:'Publish'}
const chat:Chat={id:'q',quick:true,title:'Publish',quickSource,attachedToPanelId:'p',createdAt:1,updatedAt:1}
const board:ToolMessage={type:'tool',id:'board',toolCallId:'board',name:'board_create',args:{},status:'success',result:JSON.stringify({board:{id:'brd_123456',name:'Launch'}})}
const reply=(text:string):CodingMessage=>({type:'assistant',id:'reply',text,streaming:false})
const user=(text:string):CodingMessage=>({type:'user',id:text,text})
const ask:Interrupt={id:'ask',actor:{id:'cate-agent:ws:'+key,kind:'agent',displayName:'Agent',color:'#123456'},source:'ask_user',reason:'disambiguate-input',
  workspaceId:ws,state:'pending',tier:'active',createdAt:1,affordances:{accept:true},reversibility:'reversible',blocking:true,
  payload:{questions:[{text:'Where?',choices:['Here','There'],choiceRecommended:[true,false]},{text:'Which?',choices:['This','That']}]}}
const respond=vi.fn(async()=>{})
let host:HTMLDivElement, root:ReturnType<typeof createRoot>
function show(messages:CodingMessage[],waiting=false,running=waiting) {
  act(()=>{
    const panel=useCodingStore.getState().panels[key]
    useCodingStore.setState({panels:{[key]:{...panel,messages:[user('Publish'),...messages],running}}})
    useInterruptStore.setState({pending:waiting?[ask]:[]})
    root.render(<QuickChatBody workspaceId={ws} rootPath={rootPath} chatId="q" onClose={vi.fn()} readOnly={false}/>)
  })
}
const button=(name:string)=>[...host.querySelectorAll('button')].find(b=>b.textContent===name)!
beforeEach(()=>{
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true)
  vi.clearAllMocks()
  Object.assign(window,{electronAPI:{interruptRespond:respond,attachedChat:vi.fn(async()=>({...chat,quickContinueAt:1}))}})
  useAnswerSessions.setState({sessions:[]})
  useChatsStore.setState({chatsByRoot:{[rootPath]:[chat]}})
  useCodingStore.getState().appendUser(key,'Publish')
  host=document.createElement('div')
  root=createRoot(host)
})
afterEach(()=>{act(()=>root.unmount());vi.restoreAllMocks();vi.unstubAllGlobals()})

test('T-I-26.2.09 includes newest conversation prose only, without changing the source',()=>{
  const messages=[user('old'+'.'.repeat(80000)),board,reply('latest')]
  const text=selectionPrompt(quickSource,messages)
  expect(text).toContain('latest')
  expect(text).toContain(quickSource.quote)
  expect(text).toContain(quickSource.instruction)
  expect(text).not.toMatch(/Launch|old/)
  expect(messages).toHaveLength(3)
})
test('T-U-26.2.16 asks with alternatives when blocked',()=>{
  expect(t('chat:selection.system')).toMatch(/ask_user.*reason "blocked".*narrative.*alternatives.*Recommended/i)
})
// The ask as the agent's tool call while it waits: only its arguments say whether it is a couldn't-do-it ask.
const waitingAsk=(args:Record<string,unknown>):ToolMessage=>({type:'tool',id:'waiting',toolCallId:'waiting',name:'ask_user',status:'running',args:{questions:[],...args}})
const leadIn=reply('I found two teams that fit.')
const paragraph=(text:string)=>[...host.querySelectorAll('p')].filter(p=>p.textContent===text)
const before=(first:string,second:string)=>expect(host.textContent!.indexOf(first)).toBeLessThan(host.textContent!.indexOf(second))
test('T-U-26.2.12 T-U-26.2.17 the reason given on a blocked ask shows once in the report and stays after Continue',async()=>{
  const reason='There is no sticky board.'
  ask.narrative=reason
  try {
    show([waitingAsk({reason:'blocked',narrative:reason})],true)
    expect(host.textContent!.split(reason)).toHaveLength(2)
    await act(async()=>button('Continue in a quick chat').click())
    expect(host.querySelector('[data-compose]')).toBeTruthy()
    expect(host.textContent!.split(reason)).toHaveLength(2)
  } finally { delete ask.narrative }
})

describe('T-U-26.2.12 T-U-26.2.15 the open report puts a blocked reason before the form, an ordinary narrative in it',()=>{
  const reason='There is no sticky board.', narrative='Both are free this week.'
  afterEach(()=>{ delete ask.narrative })
  it('draws the blocked reason once, in the reason style, before "The agent is asking"',()=>{
    ask.narrative=reason
    show([waitingAsk({reason:'blocked',narrative:reason})],true)
    expect(paragraph(reason)).toHaveLength(1)
    expect(host.textContent!.split(reason)).toHaveLength(2)
    expect(paragraph(reason)[0].className).toBe('mb-2 mt-1 text-[15px] leading-[1.6] text-primary')
    before(reason,'The agent is asking')
    expect(host.querySelector('[data-agent-note]')).toBeNull()
  })
  it('leaves an ordinary narrative to the form\'s agent note, under "The agent is asking"',()=>{
    ask.narrative=narrative
    show([waitingAsk({narrative})],true)
    expect(host.textContent!.split(narrative)).toHaveLength(2)
    expect(host.querySelector('[data-agent-note]')?.textContent).toBe(narrative)
    expect(host.querySelector('[data-agent-note]')?.className).not.toContain('text-[15px]')
    before('The agent is asking',narrative)
    before(narrative,'Where?')
  })
  it('keeps a lead-in sentence above the form as the agent\'s text, not as the result',()=>{
    show([leadIn,waitingAsk({})],true)
    expect(paragraph('I found two teams that fit.')).toHaveLength(1)
    before('I found two teams that fit.','The agent is asking')
    expect(paragraph('I found two teams that fit.')[0].className).not.toContain('text-primary')
  })
})

describe('T-U-26.2.17 the chat layout draws an ordinary lead-in as agent text and a blocked one as its reason',()=>{
  beforeEach(()=>useChatsStore.setState({chatsByRoot:{[rootPath]:[{...chat,quickContinueAt:2}]}}))
  afterEach(()=>{ delete ask.narrative })
  it('draws an ordinary narrative as C-24 agent text before the question, both at 1.6',()=>{
    ask.narrative='Both are free this week.'
    show([waitingAsk({narrative:ask.narrative})],true)
    const [note]=paragraph('Both are free this week.')
    expect(note.className).toBe('mb-3.5 text-[15px] leading-[1.6] text-secondary')
    expect(paragraph('Where?')[0].className).toBe('mb-2.5 text-[15px] leading-[1.6] text-primary')
    before('Both are free this week.','Where?')
  })
  it('draws a blocked reason once, in the reason style, before the question',()=>{
    ask.narrative='There is no sticky board.'
    show([waitingAsk({reason:'blocked',narrative:ask.narrative})],true)
    expect(paragraph('There is no sticky board.')).toHaveLength(1)
    expect(paragraph('There is no sticky board.')[0].className).toBe('mb-2 mt-1 text-[15px] leading-[1.6] text-primary')
    before('There is no sticky board.','Where?')
  })
})

describe('T-U-26.2.13 T-U-26.2.21 a question\'s lead-in keeps its place once answered or read back',()=>{
  const answered=(args:Record<string,unknown>):ToolMessage=>({type:'tool',id:'assign',toolCallId:'assign',name:'ask_user',status:'success',
    args:{questions:[{question:'Which team?',options:[{label:'Flight'},{label:'Ground'}]}],...args},
    askUser:{resolution:'answer',questions:[{question:'Which team?',options:[{label:'Flight'},{label:'Ground'}]}],answers:[['Flight']]}})
  const closed=(args:Record<string,unknown>):ToolMessage=>{const ask=answered(args);return {...ask,askUser:{...ask.askUser!,resolution:'closed',answers:[]}}}
  const narrative='Both are free this week.'
  it('answered after Continue: the lead-in, then the narrative as the form\'s note, then the Asked row',()=>{
    useChatsStore.setState({chatsByRoot:{[rootPath]:[{...chat,quickContinueAt:3}]}})
    show([leadIn,answered({narrative}),reply('Thanks, noted.')])
    before('I found two teams that fit.',narrative)
    before(narrative,'Which team?')
    expect(paragraph('I found two teams that fit.')[0].className).not.toContain('text-primary')
    const note=host.querySelector('[data-agent-note]')!
    expect(note.textContent).toBe(narrative)
    expect(note.className).toBe('mb-2 text-[12px] leading-[1.5] text-secondary')
    expect(host.textContent!.split(narrative)).toHaveLength(2)
  })
  it('read back after a close while asking: the same order, and no result sentence',()=>{
    useChatsStore.setState({chatsByRoot:{[rootPath]:[{...chat,archivedAt:1}]}})
    show([leadIn,closed({narrative}),aborted])
    before('I found two teams that fit.',narrative)
    before(narrative,'Which team?')
    before('Which team?','Not answered')
    expect(paragraph('I found two teams that fit.')[0].className).not.toContain('text-primary')
    expect(host.querySelector('[data-agent-note]')?.textContent).toBe(narrative)
  })
  it('keeps the result style for the report\'s final sentence after the question',()=>{
    show([leadIn,answered({}),board,reply('Published.')])
    before('I found two teams that fit.','Which team?')
    before('Which team?','Published.')
    expect(paragraph('Published.')[0].className).toContain('text-primary')
    expect(paragraph('I found two teams that fit.')[0].className).not.toContain('text-primary')
  })
  it('draws a blocked reason, not a note, and a narrative-less ask with neither',()=>{
    show([answered({reason:'blocked',narrative:'There is no sticky board.'}),{...answered({}),id:'second',toolCallId:'second'}])
    expect(paragraph('There is no sticky board.')).toHaveLength(1)
    expect(host.querySelectorAll('[data-agent-note]')).toHaveLength(0)
  })
})
test('T-U-26.2.10 T-U-26.2.11 working and finished reports keep steps and pinned controls',()=>{
  show([board,{...board,id:'read',name:'board_list',status:'running'}],false,true)
  expect(host.querySelectorAll('[data-live=true]')).toHaveLength(1)
  expect.soft(host.querySelector('[data-live=true] span')?.className).toContain('var(--agent-rgb)')
  for (const button of host.querySelectorAll('button')) expect.soft(button.classList.contains('focus-visible:ring-agent')).toBe(true)
  expect(host.querySelector('blockquote')?.textContent).toBe(quickSource.quote)
  expect(button('Continue in a quick chat')?.className).toContain('min-h-8')
  expect(button('Close')?.className).toContain('h-8')
  show([board,reply('Published.')])
  expect(host.querySelector('[data-live=false]')).toBeTruthy()
  expect(host.querySelector('[data-made-card=board]')?.textContent).toContain('Launch')
  expect(host.querySelector('footer textarea')).toBeTruthy()
  expect(host.querySelector('[data-compose]')).toBeNull()
})
test('T-U-26.2.12 T-U-26.2.14 T-U-26.2.15 reason, inline form, count and asking footer',()=>{
  show([reply('No board.')],true)
  expect(host.textContent).toMatch(/No board.*The agent is asking.*0 of 2 answered.*Recommended.*Add a note/)
  expect(button('Send').disabled).toBe(true)
  expect(button('Close')).toBeFalsy()
  expect(host.querySelector('[data-question-slideout]')).toBeNull()
  act(()=>host.querySelector<HTMLElement>('[role=radio]')!.click())
  expect(button('Change')).toBeTruthy()
})
test('T-U-26.2.13 Asked row stays expanded with note until another question',()=>{
  show([{...board,name:'ask_user',askUser:{resolution:'answer',questions:[{question:'Where?',options:[{label:'Here'}]}],answers:[['Here']],text:'At top'}}])
  expect(host.querySelector('[data-ask-answers]')?.textContent).toContain('Here')
  show([],true)
  expect(button('Send')).toBeTruthy()
})
test('T-U-26.2.17 T-U-26.2.18 T-I-26.2.14 Continue keeps picks, asks one at a time, sends together',async()=>{
  show([],true)
  act(()=>host.querySelector<HTMLElement>('[role=radio]')!.click())
  await act(async()=>button('Continue in a quick chat').click())
  expect(host.querySelector('[data-compose]')).toBeTruthy()
  expect(host.querySelector('[data-question]')).toBeNull()
  expect(host.textContent).toContain('Which?')
  expect(host.textContent).toContain(quickSource.quote)
  await act(async()=>button('That').click())
  expect(respond).toHaveBeenCalledWith({id:'ask',resolution:'accept',answer:{choices:[['Here'],['That']]}})
})
test.each([false,true])('T-I-26.2.12 T-I-26.2.13 note uses same session and steering when running=%s',async running=>{
  const steer=vi.spyOn(codingClient,'steer').mockResolvedValue(undefined)
  show([board,reply('Original')],false,running)
  const field=host.querySelector('textarea')!
  act(()=>{
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(field,'Move')
    field.dispatchEvent(new Event('input',{bubbles:true}))
  })
  await act(async()=>host.querySelector<HTMLElement>('[aria-label="Send note"]')!.click())
  if(running) expect(steer.mock.calls[0].slice(0,2)).toStrictEqual([key,'Move'])
  else expect(promptDirectChat).toHaveBeenCalledWith(chat,ws,rootPath,'Move')
  show([board,reply('Original'),user('Move'),{...board,id:'second'},reply('Updated')])
  expect(host.textContent).toContain('Move')
  expect(host.textContent).not.toContain('Original')
  expect(host.querySelectorAll('[data-testid=quick-step]')).toHaveLength(1)
})

test('T-U-26.2.21 an archived report retains steps, expanded answers, result and card with no inputs',()=>{
  useChatsStore.setState({chatsByRoot:{[rootPath]:[{...chat,archivedAt:1}]}})
  show([{...board,id:'question',name:'ask_user',askUser:{resolution:'answer',questions:[{question:'Where?',options:[{label:'Here'}]}],answers:[['Here']],text:'At top'}},board,reply('Published.')])
  expect(host.querySelector('[data-ask-answers]')?.textContent).toContain('At top')
  expect(host.querySelector('[data-live=false]')).toBeTruthy()
  expect(host.querySelector('[data-made-card=board]')).toBeTruthy()
  expect(host.textContent).toContain('Published.')
  expect(host.textContent).toContain('This is an archived quick chat.')
  expect(host.innerHTML).toContain('py-3 px-3.5')
  expect(host.querySelector('textarea')).toBeNull()
  expect(button('Restore')).toBeFalsy()
})

// An ask the person dismissed (`cancel`); closing the chat while it waits records `closed` instead.
const closedAsk=(args:Record<string,unknown>):ToolMessage=>({type:'tool',id:'alternative',toolCallId:'alternative',name:'ask_user',status:'success',
  args:{questions:[{question:'Where instead?',options:[{label:'Create one'},{label:'Use notes'}]}],...args},
  askUser:{resolution:'cancel',questions:[{question:'Where instead?',options:[{label:'Create one'},{label:'Use notes'}]}],answers:[]}})
const aborted:CodingMessage={type:'system',id:'abort',text:'This operation was aborted',kind:'error'}

describe('T-U-26.2.21 a closed couldn\'t-do-it report reads back with its reason',()=>{
  const reason='There is no sticky board.'
  const reasonRows=()=>[...host.querySelectorAll('p')].filter(p=>p.textContent===reason)
  beforeEach(()=>useChatsStore.setState({chatsByRoot:{[rootPath]:[{...chat,archivedAt:1}]}}))

  it('shows the reason once, as the primary-colour sentence before the Asked row',()=>{
    show([closedAsk({reason:'blocked',narrative:reason})])
    expect(host.textContent).toContain('This is an archived quick chat.')
    expect(reasonRows()).toHaveLength(1)
    expect(host.textContent!.split(reason)).toHaveLength(2)
    expect(reasonRows()[0].className).toBe('mb-2 mt-1 text-[15px] leading-[1.6] text-primary')
    expect(host.textContent!.indexOf(reason)).toBeLessThan(host.textContent!.indexOf('Where instead?'))
  })
  it('keeps the reason when the ask was answered before closing',()=>{
    show([{...closedAsk({reason:'blocked',narrative:reason}),askUser:{resolution:'answer',questions:[{question:'Where instead?',options:[{label:'Use notes'}]}],answers:[['Use notes']]}}])
    expect(reasonRows()).toHaveLength(1)
    expect(host.querySelector('[data-ask-answers]')?.textContent).toContain('Use notes')
  })
  it('reads an ordinary closed question back with its narrative as the form\'s note, not as a reason',()=>{
    show([closedAsk({narrative:'Both are free this week.'})])
    expect(host.textContent).toContain('Where instead?')
    expect(host.textContent!.split('Both are free this week.')).toHaveLength(2)
    expect(host.querySelector('[data-agent-note]')?.textContent).toBe('Both are free this week.')
    expect(reasonRows()).toHaveLength(0)
  })
  it.each([undefined,'  '])('shows no empty reason row when a blocked ask has narrative %j',narrative=>{
    show([closedAsk({reason:'blocked',narrative})])
    expect(host.querySelectorAll('[data-testid=quick-chat-report] p.mt-1')).toHaveLength(0)
  })
})

describe('T-U-26.2.12 T-U-26.2.21 a couldn\'t-do-it reason given only in the reply is drawn as the reason',()=>{
  const reason='There is no sticky board here.'
  const reasonStyle='mb-2 mt-1 text-[15px] leading-[1.6] text-primary'
  const said=reply(reason)
  const closed:ToolMessage={...closedAsk({reason:'blocked'}),askUser:{resolution:'closed',questions:[{question:'Where instead?'}],answers:[]}}
  const answered:ToolMessage={...closedAsk({reason:'blocked'}),askUser:{resolution:'answer',questions:[{question:'Where instead?'}],answers:[['Create one']]}}
  const once=()=>{
    expect(paragraph(reason)).toHaveLength(1)
    expect(host.textContent!.split(reason)).toHaveLength(2)
    expect(paragraph(reason)[0].className).toBe(reasonStyle)
  }
  it('open, before "The agent is asking"',()=>{
    show([said,waitingAsk({reason:'blocked'})],true)
    once()
    before(reason,'The agent is asking')
  })
  it('after Continue, before the question',()=>{
    useChatsStore.setState({chatsByRoot:{[rootPath]:[{...chat,quickContinueAt:3}]}})
    show([said,waitingAsk({reason:'blocked'})],true)
    once()
    before(reason,'Where?')
  })
  it('once answered, and read back',()=>{
    show([said,answered,reply('Created a board.')])
    once()
    useChatsStore.setState({chatsByRoot:{[rootPath]:[{...chat,archivedAt:1}]}})
    show([said,closed,aborted])
    once()
    before(reason,'Not answered')
  })
  it('keeps a reply as body text when the ask gives its own reason',()=>{
    show([leadIn,waitingAsk({reason:'blocked',narrative:'There is no sticky board.'})],true)
    expect(paragraph('I found two teams that fit.')[0].className).not.toContain('text-primary')
    expect(paragraph('There is no sticky board.')[0].className).toBe(reasonStyle)
  })
  it('keeps an ordinary question\'s reply as body text',()=>{
    show([said,waitingAsk({})],true)
    expect(paragraph(reason)[0].className).not.toContain('text-primary')
  })
})

describe('T-U-26.2.21 a report closed while asking reads back as closed, not skipped',()=>{
  const closed=(args:Record<string,unknown>):ToolMessage=>{const ask=closedAsk(args);return {...ask,askUser:{...ask.askUser!,resolution:'closed'}}}
  const failure:CodingMessage={type:'system',id:'fail',text:'The model failed to respond.',kind:'error',failureCode:'generic'}
  beforeEach(()=>useChatsStore.setState({chatsByRoot:{[rootPath]:[{...chat,archivedAt:1}]}}))
  it.each([{},{reason:'blocked',narrative:'There is no sticky board.'}])('reads Not answered with no abort line for an ask recorded closed, args %j',args=>{
    show([closed(args),aborted])
    expect(host.querySelector('[data-ask-state]')?.getAttribute('data-ask-state')).toBe('closed')
    expect(host.textContent).toContain('Not answered')
    expect(host.textContent).toContain('You closed the chat before answering.')
    expect(host.textContent).not.toContain('Skipped')
    expect(host.textContent).not.toContain('You skipped these')
    expect(host.textContent).not.toContain('This operation was aborted')
    expect(host.querySelector('[role=alert]')).toBeNull()
  })
  it('keeps Skipped and the failure line for a skip after which the model failed',()=>{
    show([closedAsk({}),failure])
    expect(host.querySelector('[data-ask-state]')?.getAttribute('data-ask-state')).toBe('cancel')
    expect(host.textContent).toContain('You skipped these. The agent went ahead on its own judgement.')
    expect(host.querySelector('[role=alert]')?.textContent).toBe('The model failed to respond.')
  })
  it('keeps Skipped for a skip followed at once by Close',()=>{
    show([closedAsk({})])
    expect(host.querySelector('[data-ask-state]')?.getAttribute('data-ask-state')).toBe('cancel')
    expect(host.textContent).toContain('You skipped these')
  })
  it('keeps the reading of a chat closed before closes were recorded',()=>{
    show([closedAsk({}),aborted])
    expect(host.textContent).toContain('You skipped these')
    expect(host.querySelector('[role=alert]')?.textContent).toBe('This operation was aborted')
  })
})

test('T-U-26.2.11 closing a pending question stops only the waiting chat',async()=>{
  const {stopWaitingChat}=await import('../attachedChatLifetime')
  const stop=vi.spyOn(codingClient,'stop').mockImplementation(async()=>{
    show([],false,false)
    return {steering:[],followUp:[]}
  })
  show([],true)
  await stopWaitingChat(ws,'sibling')
  expect(stop).not.toHaveBeenCalled()
  await stopWaitingChat(ws,'q')
  expect(stop).toHaveBeenCalledWith(key,'close')
})

test('T-I-26.2.15 preserves a blocked report reason when stopping a pending question to archive it', async () => {
  const {closeAttachedChat}=await import('../attachedChatLifetime')
  const reason={line:"Couldn't do it: No board."}
  vi.spyOn(useChatsStore.getState(),'loadChats').mockResolvedValue(undefined)
  vi.spyOn(codingClient,'stop').mockImplementation(async()=>{
    show([],false,false)
    return {steering:[],followUp:[]}
  })
  show([reply('No board.')],true)
  await act(async()=>{ await closeAttachedChat(ws,rootPath,'p','q',reason) })
  expect(window.electronAPI.attachedChat).toHaveBeenCalledWith(ws,'p','close',reason,'q')
})
