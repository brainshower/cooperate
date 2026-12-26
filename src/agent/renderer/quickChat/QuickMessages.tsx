import {highlightChatRow} from '../chatJump'
import {CHAT_JUMP_WAIT_MS,findChatRow,pendingChatJump,settleChatJump,subscribeChatJumps} from '../chatJumpRequests'
import {flashWords} from '../ReplyThreadMarks'
import {AskUserToolView} from '../AskUserToolView'
import {agentErrorCode,showsFailureCard} from '../../../shared/agentErrorMessage'
import {stripContextBlocks} from '../../../shared/contextCapture'
import {createContext,Fragment,useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react'
import {t} from '../../../shared/i18n'
import {answerLinks,useAnswerData} from '../AnswerLinks'
import {useActivityContext} from '../activityNavigation'
import {AgentReadsContext} from '../SearchParts'
import {CanvasIndexContext} from '../ChatCanvasCard'
import {getChatActivityState} from '../ChatThread'
import {MessageRow,ThreadPanelContext} from '../ChatMessageRow'
import {opensIntoReadyCard} from '../ExtensionItemLinkCard'
import {inlineCard,QuickDetails,QuickToolCard,type PlanActions} from './QuickCards'
import {stepText,stepWording} from '../stepWording'
import {Markdown} from '../ChatMarkdown'
import type {CodingMessage} from '../codingStore'
import {closeAborts} from './closedAsk'
import {AskLeadIn} from './AskReason'

export interface ConversationOptions {
  sourcePanelId?:string
  chatId?:string
  beforeMessages?:ReactNode
  afterMessages?:ReactNode
  fromIndex?:number
  answer?:(text:string)=>void
  answerId?:string
  answerSlot?:ReactNode
}
export const QuickOptions=createContext<ConversationOptions | null>(null)

export function quickPlaceholder(type:'document'|'item'){
  return t(type==='document'?'canvas:attachedChat.askDocument':'canvas:attachedChat.askItem')
}

export function QuickMessages({messages,running,chatId,beforeMessages,fromIndex=0,afterMessages,answerId,answerSlot,sourcePanelId,onImplementPlan,onRefinePlan,onClearAndImplement}:ConversationOptions & PlanActions & {messages:CodingMessage[];running:boolean}){
  const scroll=useRef<HTMLDivElement>(null)
  const question=useRef<HTMLDivElement>(null)
  // Closing the chat while it asked shows as the question not answered, not as an error.
  const aborts=closeAborts(messages)
  useLayoutEffect(()=>{
    const el=scroll.current
    if(el && !answerId) el.scrollTop=el.scrollHeight
  },[messages,answerId])
  useLayoutEffect(()=>{
    const el=scroll.current
    if (el && question.current) el.scrollTop+=question.current.getBoundingClientRect().top-el.getBoundingClientRect().top
  },[answerId])
  const activity=useQuickJump(scroll,chatId,messages)
  const root=useActivityContext()?.rootPath ?? ''
  const visible=useMemo(()=>messages.slice(fromIndex),[messages,fromIndex])
  const {lastVisibleIdx}=getChatActivityState(visible,running)
  const {reads,canvasIndex,records}=useAnswerData(visible,root,chatId,running)
  const links=useMemo(()=>answerLinks(visible,records,root,canvasIndex),[visible,records,root,canvasIndex])
  const rows:ReactNode[]=[]
  let details:ReactNode[]=[]
  function flushDetails(){
    if(!details.length) return
    rows.push(<QuickDetails key={'details-'+rows.length}>{details}</QuickDetails>)
    details=[]
  }
  function renderRow(m:CodingMessage,i:number){
    if(m.type==='system' && aborts.has(m.id)) return null
    if(m.type==='user') return <div key={m.id} data-message-id={m.id} data-entry-id={m.entryId} data-message-role="user" data-testid="message-role-user" className="mb-3.5 max-w-[85%] self-end whitespace-pre-wrap break-words rounded-[14px] bg-surface-2 px-[13px] py-[9px] leading-normal text-primary">{stripContextBlocks(m.text)}</div>
    if(m.type==='assistant'){
      const text=links.cleaned.get(m.id) ?? m.text
      if(!text) return null
      return <div key={m.id} data-message-id={m.id} data-entry-id={m.entryId} data-message-role="assistant" data-testid="message-role-assistant" className="mb-3.5 has-[+_div_[data-answer-links]]:mb-0 break-words leading-[1.6] text-secondary [&_p]:leading-[1.6] [&_li]:leading-[1.6]"><Markdown text={text} streaming={m.streaming}/></div>
    }
    if(m.type==='tool' && m.name==='ask_user' && m.askUser &&
      (m.askUser.resolution==='answer'||m.askUser.resolution==='reply'||m.askUser.resolution==='closed'))
      return <Fragment key={m.id}><AskLeadIn args={m.args}/><AskUserToolView msg={m} defaultOpen/></Fragment>
    if(m.type==='tool' && m.name!=='ask_user' && !opensIntoReadyCard(m)) {
      const linked=m.id===activity && !inlineCard(m)
      return <div key={m.id} data-testid={linked?'quick-chat-activity':undefined}
        data-message-id={m.id} data-entry-id={m.entryId} data-tool-call-id={m.toolCallId} data-message-role="tool"
        className="mb-3.5 min-w-0 break-words text-sm text-muted empty:hidden">
        {linked ? stepText(stepWording(m,canvasIndex,false)) :
          <QuickToolCard msg={m} running={running} last={i===lastVisibleIdx}
            onImplementPlan={onImplementPlan} onRefinePlan={onRefinePlan} onClearAndImplement={onClearAndImplement}/>}
      </div>
    }
    if(m.type==='system'){
      const code=m.failureCode && m.failureCode!=='generic' ? m.failureCode : agentErrorCode(m.text)
      if(m.kind!=='error' || !showsFailureCard(code,!!m.failingModel))
        return <div key={m.id} className="mb-3.5 text-muted">{m.text}</div>
      return <MessageRow key={m.id} msg={m}/>
    }
    if(m.type==='event') return <MessageRow key={m.id} msg={m}/>
    return null
  }
  let footer=0
  for(let i=0;i<=visible.length;i++){
    while(links.footers[footer]?.before===i){
      flushDetails()
      rows.push(<div className="mb-3.5 empty:hidden" key={'answer-'+i}>{links.footers[footer++].node}</div>)
    }
    const m=visible[i]
    if(!m) break
    const row=renderRow(m,i)
    if(!row) continue
    if((m.type==='tool' && m.name!=='ask_user' && !inlineCard(m) && m.id!==activity) || m.type==='event') details.push(row)
    else { flushDetails(); rows.push(row) }
  }
  flushDetails()
  return <AgentReadsContext.Provider value={reads}>
    <CanvasIndexContext.Provider value={canvasIndex}>
    <ThreadPanelContext.Provider value={sourcePanelId}>
    <div data-pi-transcript="" className="min-h-0 flex-1 overflow-y-auto" ref={scroll}>
    <div className="flex min-h-full flex-col justify-end px-[18px] pb-1 pt-4 text-[15px]">
      {beforeMessages}
      {rows}
      {running && !afterMessages && !answerSlot && <div className="mb-3.5 flex items-center gap-2 text-sm text-muted"><span className="size-[7px] rounded-full bg-[var(--status-working)]"/>{t('canvas:attachedChat.working')}</div>}
      {afterMessages && <div ref={question}>{afterMessages}</div>}
    </div>
  </div>
  </ThreadPanelContext.Provider>
  </CanvasIndexContext.Provider>
  </AgentReadsContext.Provider>
}

export function useQuickJump(scroll:React.RefObject<HTMLDivElement|null>,chatId:string|undefined,messages:CodingMessage[]){
  // Reveal just the linked step when its Details section is folded.
  const [activity,showActivity]=useState<string>()
  useLayoutEffect(()=>{
    if (!chatId) return
    let timer:ReturnType<typeof setTimeout>
    function jump() {
      clearTimeout(timer)
      if (!chatId || !scroll.current) return
      const request=pendingChatJump(chatId)
      if (!request) return
      const row=findChatRow(scroll.current,request.target)
      if (row) {
        highlightChatRow(row)
        flashWords(row,request.target.terms ?? [])
        settleChatJump(chatId,true)
      } else {
        const {entryId,toolCallId}=request.target
        const tool=messages.find(m=>m.type==='tool' &&
          (toolCallId ? m.toolCallId===toolCallId : entryId && m.entryId===entryId))
        if (tool && tool.id!==activity) {
          showActivity(tool.id)
          return
        }
        const wait=CHAT_JUMP_WAIT_MS-(Date.now()-request.since)
        timer=setTimeout(()=>settleChatJump(chatId,false),Math.max(0,wait))
      }
    }
    jump()
    const unsubscribe=subscribeChatJumps(jump)
    return ()=>{ clearTimeout(timer); unsubscribe() }
  },[chatId,messages,scroll,activity])
  return activity
}
