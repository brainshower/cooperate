// @vitest-environment jsdom
// Test Plan: agent-ui-redesign §5.2
import React from 'react'
import {renderToStaticMarkup} from 'react-dom/server'
import {describe,expect,it,vi, test} from 'vitest'
import {QuickMessages,quickPlaceholder} from './QuickMessages'
import {quickOutcomes, QuickOutcomeLines} from '../QuickOutcomeLines'
import type {Chat} from '../../../shared/types'
import {initI18n} from '../../../shared/i18n'
vi.mock(import('../ChatMarkdown'),()=>({Markdown:({text}:{text:string})=><p>{text}</p>}))
initI18n()
const source={chatId:'source',entryId:'answer',instruction:'Check dates',quote:'Tomorrow'}
const chat={id:'q',quick:true,quickSource:source,archivedAt:10,quickOutcome:{line:'Dates checked.'}} as Chat
test('T-U-26.2.08 uses document and item placeholders with the window title',()=>{
  expect(quickPlaceholder('document')).toBe('Ask about this document…')
  expect(quickPlaceholder('item')).toBe('Ask about this item…')
  const html=renderToStaticMarkup(<QuickMessages messages={[{type:'user',text:'Orbit',id:'u'},{type:'assistant',id:'a',text:'Done',streaming:false}]} running={false}/>)
  expect(html).toContain('rounded-[14px]')
  expect(html).toContain('Done')
})
test('T-U-26.2.19 puts both outcome lines and Show under the matching answer, oldest first',()=>{
  const chats=quickOutcomes([{...chat,id:'new',archivedAt:12},chat],'source',['answer'])
  expect(chats.map(c=>c.id)).toStrictEqual(['q','new'])
  const html=renderToStaticMarkup(<QuickOutcomeLines chats={chats} onShow={vi.fn()}/>)
  expect(html).toMatch(/You asked “Check dates”.*Dates checked.*Show/)
  expect.soft(html).toContain('!mt-3.5')
  expect(html).toContain('focus-visible:ring-agent')
  expect(quickOutcomes([chat],'source',['elsewhere'])).toStrictEqual([])
})
test('T-U-26.2.20 skips button chats and open reports',()=>{
  expect(quickOutcomes([{...chat,quickSource:undefined},{...chat,archivedAt:undefined}],'source',['answer'])).toStrictEqual([])
})

test('T-I-26.2.15 maps live selections to a persisted entry and exposes made boards once',async()=>{
  const {sourceEntry,quickResources}=await import('../QuickOutcomeLines')
  const live=[{id:'local',type:'assistant' as const,text:'Tomorrow',streaming:false}]
  const persisted=[{...live[0],id:'stored',entryId:'stable'}]
  expect(sourceEntry('local',live,persisted)).toBe('stable')
  const made={kind:'board',name:'Launch',id:'brd_123456'}
  const data={...chat,quickOutcome:{line:'Added to Launch',made}}
  expect(quickResources([data,data],'source')).toMatchObject([{key:'board:brd_123456',name:'Launch'}])
  expect(quickResources([data],'another')).toStrictEqual([])
})
test('T-U-26.2.22 only connects to the original panel',async()=>{
  const {previewAlone}=await import('../QuickOutcomeLines')
  expect(previewAlone({...chat,quickOriginPanelId:'old'},'old')).toBe(false)
  expect(previewAlone({...chat,quickOriginPanelId:'old'},'new')).toBe(true)
})

test('T-U-26.2.08 keeps captured context out of the visible user bubble',async()=>{
  const {encodePromptedText}=await import('../../../shared/contextCapture')
  const text=encodePromptedText('Orbit',[{capturedAt:'2026-12-18T00:00:00.000Z',path:[{kind:'workspace',id:'sample',label:'Example'}],rendering:{windowId:1,panel:null,location:null}}])
  const html=renderToStaticMarkup(<QuickMessages messages={[{type:'user',text,id:'message'}]} running={false}/>)
  expect(html).toContain('Orbit')
  expect(html).not.toContain('cate-context')
})

test('T-U-26.2.06 places chats opened after Show above the archived preview',async()=>{
  const {withPreview}=await import('../QuickOutcomeLines')
  expect(withPreview([{chatId:'live'},{chatId:'later'}],{id:'archived',after:['live']})).toStrictEqual([{chatId:'live'},{chatId:'archived'},{chatId:'later'}])
})

test('T-U-26.2.19 distinguishes interrupted, failed and missing summaries',async()=>{
  const {selectionOutcome}=await import('../QuickOutcomeLines')
  const reply={id:'a',type:'assistant' as const,text:'Part of a reply',streaming:false}
  expect(selectionOutcome([{...reply,stopReason:'aborted'}]).line).toBe('Closed before it finished')
  expect(selectionOutcome([{...reply,stopReason:'error'}]).line).toBe("Couldn't do it: the model failed to respond")
  expect(selectionOutcome([]).line).toBe('Closed')
  expect(selectionOutcome([{...reply,text:'Checked the dates.\nMore detail.'}]).line).toBe('Checked the dates.')
})

test('T-I-26.2.15 keeps the identity of files, artifacts and extension items for In this chat',async()=>{
  const {selectionOutcome,quickFiles,quickResources}=await import('../QuickOutcomeLines')
  function closed(name:string,result:unknown,args:unknown={}){
    return {...chat,quickOutcome:selectionOutcome([{type:'tool',id:'t',toolCallId:'t',status:'success',name,args,result:JSON.stringify(result)}],'/orbit')}
  }
  const file=closed('write',{}, {path:'/orbit/report.md'})
  const artifact=closed('artifact_create',{id:'art_123abc',label:'Map of the sky'})
  const item=closed('data_new',{item:{id:'itm_123abc',name:'Observations'}})
  expect(quickFiles([file,file],'source')).toMatchObject([{path:'/orbit/report.md',marker:'write'}])
  expect(quickResources([artifact,item],'source')).toMatchObject([{key:'artifact:art_123abc',name:'Map of the sky'},{key:'extension:itm_123abc',name:'Observations'}])
  expect(artifact.quickOutcome.line).toBe('Map of the sky')
})

test('T-U-26.2.19 keeps a long report out of the after-Close line',async()=>{
  const {selectionOutcome}=await import('../QuickOutcomeLines')
  const result=(text:string)=>selectionOutcome([{id:'a',type:'assistant',streaming:false,text}]).line
  expect(result('Saved report.md. '+'Details. '.repeat(100))).toBe('Saved report.md.')
  expect(result('word '.repeat(500))).toBe('Closed')
})

test('T-U-26.2.19 reads couldn\'t-do-it from the agent marking its ask blocked, not from a lead-in sentence', async () => {
  const {selectionOutcome} = await import('../QuickOutcomeLines')
  const leadIn = {id:'a',type:'assistant' as const,text:'I found two teams that fit. Which one?',streaming:false,stopReason:'toolUse' as const}
  const ask = {type:'tool' as const,id:'t',toolCallId:'t',name:'ask_user',args:{questions:[{question:'Which team?'}]},status:'running' as const}
  const blocked = {...ask,args:{...ask.args,reason:'blocked',narrative:'There is no sticky board. Nothing was added.'}}
  // Ordinary questions, with a lead-in in the reply or in the ask's narrative, were closed unfinished.
  expect(selectionOutcome([leadIn,ask]).line).toBe('Closed before it finished')
  expect(selectionOutcome([{...leadIn,text:'Added the beacon to Launch.'},ask]).line).toBe('Closed before it finished')
  expect(selectionOutcome([leadIn,{...ask,args:{...ask.args,narrative:'I found two teams that fit.'}}]).line).toBe('Closed before it finished')
  // A blocked ask gives its reason in the narrative, or else in the reply before it.
  expect(selectionOutcome([blocked]).line).toBe("Couldn't do it: There is no sticky board.")
  expect(selectionOutcome([leadIn,blocked]).line).toBe("Couldn't do it: There is no sticky board.")
  expect(selectionOutcome([{...leadIn,text:'There is no sticky board. Where instead?'},{...blocked,args:{reason:'blocked'}}]).line).toBe("Couldn't do it: There is no sticky board.")
  expect(selectionOutcome([{...blocked,args:{reason:'blocked',narrative:'  '}}]).line).toBe('Closed before it finished')
  expect(selectionOutcome([leadIn,{...blocked,name:'board_list'}]).line).toBe('Closed before it finished')
  expect(selectionOutcome([{type:'system',kind:'error',text:'raw secret',id:'e'}]).line).toBe("Couldn't do it: the model failed to respond")
})

describe('T-U-26.2.19 a quick chat continued after its report leaves a line about the whole chat',()=>{
  const ask={type:'tool' as const,id:'t',toolCallId:'t',name:'ask_user',args:{questions:[{question:'Which team?'}]},status:'running' as const}
  const answer={...ask,status:'success' as const,askUser:{resolution:'answer' as const,questions:[{question:'Which team?'}],answers:[['Flight']]}}
  const blocked={...ask,args:{...ask.args,reason:'blocked',narrative:'There is no sticky board.'}}
  const say=(id:string,text:string,stopReason:'stop'|'toolUse'='stop')=>({type:'assistant' as const,id,text,streaming:false,stopReason})
  const asked={type:'user' as const,id:'u',text:'Check dates'}
  const leadIn=say('lead','I found two teams that fit.','toolUse')
  const done=say('done','Added the beacon to Launch.')
  const continued={...chat,archivedAt:undefined,quickContinueAt:3}
  it('reads the final reply after an ordinary question answered in the chat',async()=>{
    const {closedOutcome}=await import('../QuickOutcomeLines')
    expect(closedOutcome(continued,[asked,leadIn,answer,done])?.line).toBe('Added the beacon to Launch.')
  })
  it('reads the final reply after a couldn\'t-do-it question answered in the chat',async()=>{
    const {closedOutcome}=await import('../QuickOutcomeLines')
    expect(closedOutcome({...continued,quickContinueAt:2},[asked,{...blocked,status:'success',askUser:answer.askUser},done])?.line).toBe('Added the beacon to Launch.')
  })
  it('links what was made after Continue',async()=>{
    const {closedOutcome}=await import('../QuickOutcomeLines')
    const made={type:'tool' as const,id:'b',toolCallId:'b',name:'board_create',args:{name:'Launch'},status:'success' as const,result:JSON.stringify({board:{id:'brd_123456',name:'Launch'}})}
    expect(closedOutcome({...continued,quickContinueAt:2},[asked,say('r','Checked the dates.'),{...asked,id:'u2',text:'Make a board'},made,say('m','Made Launch.')],'/orbit'))
      .toStrictEqual({line:'Made Launch.',made:{kind:'board',id:'brd_123456',name:'Launch'}})
  })
  it('keeps the settled readings for a question still waiting at Close',async()=>{
    const {closedOutcome}=await import('../QuickOutcomeLines')
    expect(closedOutcome(continued,[asked,leadIn,ask])?.line).toBe('Closed before it finished')
    expect(closedOutcome({...continued,quickContinueAt:2},[asked,blocked])?.line).toBe("Couldn't do it: There is no sticky board.")
    expect(closedOutcome(continued,[asked,leadIn,answer,{...done,id:'later'},{...asked,id:'u2'},say('l2','Which date?','toolUse'),{...ask,id:'t2',toolCallId:'t2'}])?.line).toBe('Closed before it finished')
  })
  it('leaves no line for a quick chat opened from a window\'s button',async()=>{
    const {closedOutcome}=await import('../QuickOutcomeLines')
    expect(closedOutcome({...continued,quickSource:undefined},[asked,done])).toBeUndefined()
  })
})

test('retains the question and chosen answer before the next quick reply', () => {
  const html=renderToStaticMarkup(<QuickMessages running={false} messages={[
    {type:'tool',name:'ask_user',args:{},id:'t',toolCallId:'t',status:'success',
      askUser:{resolution:'answer',questions:[{question:'Which team?',options:[{label:'Ground'}]}],answers:[['Ground']]}},
    {type:'assistant',id:'a',streaming:false,text:'Recorded.'},
  ]}/>)
  expect(html).toMatch(/Which team.*Ground.*Recorded/s)
})

test('T-U-26.2.21 reads a question closed while waiting in the chat layout as not answered, without the abort line', () => {
  const ask={type:'tool' as const,name:'ask_user',args:{},id:'t',toolCallId:'t',status:'success' as const,
    askUser:{resolution:'closed' as const,questions:[{question:'Which team?',options:[{label:'Ground'}]}],answers:[]}}
  const html=renderToStaticMarkup(<QuickMessages running={false} messages={[
    {type:'assistant',id:'a',streaming:false,text:'Which one?'}, ask,
    {type:'system',id:'s',kind:'error',text:'This operation was aborted'},
  ]}/>)
  expect(html).toMatch(/Which team.*Not answered.*You closed the chat before answering\./s)
  expect(html).not.toContain('This operation was aborted')
  // A real failure after a skip stays visible.
  const skipped=renderToStaticMarkup(<QuickMessages running={false} messages={[{...ask,askUser:{...ask.askUser,resolution:'cancel' as const}},
    {type:'system',id:'s',kind:'error',text:'The model failed to respond.'}]}/>)
  expect(skipped).toContain('The model failed to respond.')
  expect(skipped).not.toContain('You closed the chat')
})

test('T-U-26.2.21 keeps an answered question\'s lead-in before it in the chat layout: a narrative as the form\'s note, a blocked reason as the reason',()=>{
  const asked=(id:string,args:Record<string,unknown>)=>({type:'tool' as const,name:'ask_user',args,id,toolCallId:id,status:'success' as const,
    askUser:{resolution:'answer' as const,questions:[{question:'Which team?',options:[{label:'Ground'}]}],answers:[['Ground']]}})
  const html=renderToStaticMarkup(<QuickMessages running={false} messages={[
    {type:'assistant',id:'a',streaming:false,text:'I found two teams that fit.'},
    asked('t',{narrative:'Both are free this week.'}),
    asked('u',{reason:'blocked',narrative:'There is no sticky board.'}),
    {type:'assistant',id:'b',streaming:false,text:'Recorded.'},
  ]}/>)
  expect(html).toMatch(/I found two teams that fit.*<p data-agent-note="" class="mb-2 text-\[12px\] leading-\[1.5\] text-secondary">Both are free this week.<\/p>.*Which team/s)
  expect(html).toMatch(/<p class="mb-2 mt-1 text-\[15px\] leading-\[1.6\] text-primary">There is no sticky board.<\/p>.*Which team.*Recorded/s)
})

describe('T-U-26.2.19 a long after-Close line keeps its 22px indent and Show after its last word',()=>{
  const reason="Couldn't do it: "+'There is no sticky board in this workspace and no other board fits the passage. '.repeat(3)
  const render=(made?:{kind:'board';id:string;name:string})=>{
    const host=document.createElement('div')
    host.innerHTML=renderToStaticMarkup(<QuickOutcomeLines chats={[{...chat,quickOutcome:{line:made?'Put a passage on Launch':reason,made}}]} onShow={vi.fn()}/>)
    return host.querySelector('.pl-\\[22px\\]')!.nextElementSibling!
  }
  it('does not let the spacer or the icon shrink',()=>{
    expect(render().firstElementChild!.className).toContain('shrink-0')
    expect(render().firstElementChild!.className).toContain('w-3.5')
    expect(render({kind:'board',id:'b',name:'Launch'}).firstElementChild!.getAttribute('class')).toContain('shrink-0')
  })
  it('puts " · " and Show inside the line\'s text, after its last word',()=>{
    const text=render().children[1]
    expect(render().children).toHaveLength(2)
    expect(text.textContent).toBe(reason+'·Show')
    expect(text.lastElementChild!.textContent).toBe('Show')
  })
  it('gives the dot 8px on each side, as the board\'s gap, with no spaces around it',()=>{
    const dot=render().children[1].lastElementChild!.previousElementSibling!
    expect(dot.textContent).toBe('·')
    expect(dot.className.split(' ')).toContain('mx-2')
    expect(dot.previousSibling?.textContent?.endsWith(' · ')).toBe(false)
    expect(dot.nextSibling).toBe(dot.parentElement!.lastElementChild)
  })
})
