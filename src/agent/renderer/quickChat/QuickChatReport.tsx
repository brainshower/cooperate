import { FOCUS_RING } from '../header/focusRing'
import {ArrowUp,Check} from '@phosphor-icons/react'
import {useRef,useState,type ReactNode} from 'react'
import {ComposerDictation} from '../../../renderer/chat/ComposerDictation'
import {useT} from '../../../renderer/i18n'
import {AskUserToolView} from '../AskUserToolView'
import {closeAborts} from './closedAsk'
import {AskLeadIn,AskReason,blockedReason} from './AskReason'
import {AnswerLinks,useAnswerData} from '../AnswerLinks'
import {dropPaths,madeItems} from '../answerItems'
import {inlineCard,QuickDetails,QuickToolCard} from './QuickCards'
import {AgentReadsContext} from '../SearchParts'
import {CanvasIndexContext} from '../ChatCanvasCard'
import {opensIntoReadyCard} from '../ExtensionItemLinkCard'
import type {CodingMessage} from '../codingStore'
import {stepText, stepWording} from '../stepWording'

export function QuickChatReport({chatId,quote,messages,rootPath,working}:{
  chatId?:string;quote:string;messages:CodingMessage[];rootPath:string;working:boolean
}) {
  const t=useT()
  const {canvasIndex:index,reads,records}=useAnswerData(messages,rootPath,chatId,working)
  const items=madeItems(messages,rootPath,index)
  const calls=new Map(messages.flatMap(m=>m.type==='tool'?[[m.toolCallId,m] as const]:[]))
  const sources=records.filter(({activity})=>{
    const call=calls.get(activity.toolCallId)
    return call && (!call.entryId || call.entryId===activity.entryId)
  })
  const aborts=closeAborts(messages)
  const rows:ReactNode[]=[]
  const steps=new Map<string,number>()
  let revising=false
  const target=(message?:CodingMessage)=>message && {
    'data-message-id':message.id,'data-message-role':message.type,
    'data-tool-call-id':message.type==='tool' ? message.toolCallId : undefined,
    'data-entry-id':'entryId' in message ? message.entryId : undefined,
  }
  let answer:CodingMessage|undefined
  let result=''
  for (const [i,message] of messages.entries()) {
    if (message.type==='assistant' && message.text.trim()) { answer=message; result=message.text }
    if (message.type==='system' && message.kind==='error' && !aborts.has(message.id)) rows.push(<p key={message.id} role="alert">{message.text}</p>)
    if (message.type==='user' && i>0) {
      result=''
      revising=true
      rows.push(<div key={message.id} {...target(message)} className="mb-3.5 mt-2">
        <div className="text-[11px] uppercase tracking-[.06em] text-muted">{t('chat:selection.yourNote')}</div>
        <div className="border-l-2 border-[var(--focus-blue)] pl-2.5 text-sm text-primary">{message.text}</div>
      </div>)
    }
    if (message.type!=='tool') continue
    const live=message.status==='running'||message.status==='pending'
    if (message.name==='ask_user') {
      // Text written before a question stays before it: only the report's last sentence is its result.
      // A couldn't-do-it ask that gives no reason of its own has it in this text.
      const reasonHere=(message.args as {reason?:unknown}|undefined)?.reason==='blocked' && !blockedReason(message.args)
      if (result.trim()) rows.push(<div key={message.id+':lead'} {...target(answer)}>{reasonHere ? <AskReason text={result}/> : <p className="mb-2 mt-1">{result}</p>}</div>)
      result=''
      // A waiting ask's reason or narrative is drawn with its form; once closed, it stays above the Asked row.
      if (!live) rows.push(<AskLeadIn key={message.id+':reason'} args={message.args}/>,<div key={message.id} {...target(message)}><AskUserToolView msg={message} defaultOpen/></div>)
      continue
    }
    if(opensIntoReadyCard(message)) continue
    if(inlineCard(message)){
      rows.push(<div key={message.id} {...target(message)} className="mb-2 empty:hidden">
        <QuickToolCard msg={message} running={working} last={false}/>
      </div>)
      continue
    }
    const step=stepWording(message,index,live)
    const key=message.name+' '+(step.target?.id??step.subject)
    const position=(revising ? steps.get(key) : undefined)??rows.length
    steps.set(key,position)
    rows[position]=<div key={message.id} {...target(message)} data-testid="quick-step" data-live={live}
      className={`mb-2 flex items-center gap-2.5 ${live?'text-[14.5px] text-secondary':'text-sm text-muted'}`}>
      {live ? <span className="mx-[3.5px] size-[7px] shrink-0 rounded-full bg-[var(--status-working)] shadow-[0_0_0_4px_rgb(var(--agent-rgb)_/_.18)]"/> :
        <Check size={14} className="shrink-0"/>}
      <span>{stepText(step)}</span>
    </div>
  }
  const details=messages.filter(m=>m.type==='tool' && m.name!=='ask_user' && !inlineCard(m) && !opensIntoReadyCard(m))
  return <AgentReadsContext.Provider value={reads}><CanvasIndexContext.Provider value={index}>
    <div data-testid="quick-chat-report" className="select-text break-words text-[15px] leading-[1.6] text-secondary">
    <blockquote {...target(messages[0]?.type==='user' ? messages[0] : undefined)} className="mb-4 border-l-2 border-[var(--surface-5)] py-0.5 pl-3 text-[14px] leading-[1.55] text-muted whitespace-pre-wrap">{quote}</blockquote>
    {rows}
    {details.length>0 && <QuickDetails>{details.map(m=>m.type==='tool' &&
      <QuickToolCard key={m.id} msg={m} running={working} last={false}/>)}</QuickDetails>}
    {!working && result && <p {...target(answer)} className="mt-2.5 text-primary">{dropPaths(result,items,rootPath)}</p>}
    {!working && <AnswerLinks messages={messages} items={items} records={sources}/>}
  </div></CanvasIndexContext.Provider></AgentReadsContext.Provider>
}

export function ReportFooter({send,continueButton,onClose}:{send:(note:string)=>Promise<boolean>;continueButton:ReactNode;onClose:()=>void}) {
  const t=useT()
  const field=useRef<HTMLTextAreaElement>(null)
  const [note,edit]=useState('')
  const [busy,setBusy]=useState(false)
  async function submit(){
    if (!note.trim() || busy) return
    setBusy(true)
    try {
      if (await send(note.trim())) edit(current=>current===note?'':current)
    } finally {setBusy(false)}
  }
  return <footer className="shrink-0 px-[18px] pb-4">
    <div className="flex h-10 items-center gap-1 rounded-[10px] border border-strong bg-surface-0 pl-3 pr-1">
      <textarea rows={1} wrap="off" ref={field} className="min-w-0 flex-1 resize-none truncate bg-transparent text-sm text-primary outline-none placeholder:text-muted"
        placeholder={t('chat:selection.note')} value={note} onChange={e=>edit(e.target.value.replace(/[\n\r]+/g,' '))}
        onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing){e.preventDefault();void submit()}}}/>
      <ComposerDictation textareaRef={field} disabled={busy}/>
      <button type="button" disabled={busy||!note.trim()} aria-label={t('chat:selection.sendNote')} onClick={()=>void submit()}
        className={`${FOCUS_RING} grid size-[30px] place-items-center rounded-full bg-surface-3 text-secondary`}><ArrowUp size={16}/></button>
    </div>
    <div className="mt-3 flex gap-2 border-t border-subtle pt-3">
      {continueButton}
      <button type="button" className={`${FOCUS_RING} h-8 rounded-lg bg-surface-3 px-[18px] text-[13px] text-primary`} onClick={onClose}>{t('common:modal.close')}</button>
    </div>
  </footer>
}
