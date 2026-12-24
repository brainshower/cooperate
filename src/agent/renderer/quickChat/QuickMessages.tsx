import {highlightChatRow} from '../chatJump'
import {CHAT_JUMP_WAIT_MS,findChatRow,pendingChatJump,settleChatJump,subscribeChatJumps} from '../chatJumpRequests'
import {flashWords} from '../ReplyThreadMarks'
import {AskUserToolView} from '../AskUserToolView'
import {stripContextBlocks} from '../../../shared/contextCapture'
import {createContext,Fragment,useLayoutEffect,useRef,useState,type ReactNode} from 'react'
import {t} from '../../../shared/i18n'
import {buildCanvasIndex} from '../canvasActivity'
import {stepText,stepWording} from '../stepWording'
import {Markdown} from '../ChatMarkdown'
import type {CodingMessage} from '../codingStore'
import {closeAborts} from './closedAsk'
import {AskLeadIn} from './AskReason'

export interface ConversationOptions {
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

export function QuickMessages({messages,running,chatId,beforeMessages,fromIndex=0,afterMessages,answerId,answerSlot}:ConversationOptions & {messages:CodingMessage[];running:boolean}){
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
  return <div data-pi-transcript="" className="min-h-0 flex-1 overflow-y-auto" ref={scroll}>
    <div className="flex min-h-full flex-col justify-end px-[18px] pb-1 pt-4 text-[15px]">
      {beforeMessages}
      {messages.slice(fromIndex).map(m=>{
        if(m.type==='system' && aborts.has(m.id)) return null
        if(m.type==='user') return <div key={m.id} data-message-id={m.id} data-entry-id={m.entryId} data-message-role="user" data-testid="message-role-user" className="mb-3.5 max-w-[85%] self-end whitespace-pre-wrap break-words rounded-[14px] bg-surface-2 px-[13px] py-[9px] leading-normal text-primary">{stripContextBlocks(m.text)}</div>
        if(m.type==='assistant' && m.text) return <div key={m.id} data-message-id={m.id} data-entry-id={m.entryId} data-message-role="assistant" data-testid="message-role-assistant" className="mb-3.5 break-words leading-[1.6] text-secondary [&_p]:leading-[1.6] [&_li]:leading-[1.6]"><Markdown text={m.text} streaming={m.streaming}/></div>
        if(m.type==='tool' && m.name==='ask_user' && m.askUser &&
          (m.askUser.resolution==='answer'||m.askUser.resolution==='reply'||m.askUser.resolution==='closed'))
          return <Fragment key={m.id}><AskLeadIn args={m.args}/><AskUserToolView msg={m} defaultOpen/></Fragment>
        if(m.type==='tool' && m.id===activity) return <div key={m.id} data-testid="quick-chat-activity"
          data-message-id={m.id} data-entry-id={m.entryId} data-tool-call-id={m.toolCallId} data-message-role="tool"
          className="mb-3.5 break-words text-sm text-muted">{stepText(stepWording(m,buildCanvasIndex(messages),false))}</div>
        if(m.type==='system') return <div key={m.id} className="mb-3.5 text-muted">{m.text}</div>
        return null
      })}
      {running && !afterMessages && !answerSlot && <div className="mb-3.5 flex items-center gap-2 text-sm text-muted"><span className="size-[7px] rounded-full bg-[var(--status-working)]"/>{t('canvas:attachedChat.working')}</div>}
      {afterMessages && <div ref={question}>{afterMessages}</div>}
    </div>
  </div>
}

export function useQuickJump(scroll:React.RefObject<HTMLDivElement|null>,chatId:string|undefined,messages:CodingMessage[]){
  // Quick conversations normally omit tool activity. Reveal just the linked step.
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
