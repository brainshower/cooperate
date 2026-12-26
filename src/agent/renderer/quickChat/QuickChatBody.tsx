import { FOCUS_RING } from '../header/focusRing'
import {useEffect,useRef} from 'react'
import {useT} from '../../../renderer/i18n'
import {useChatsStore} from '../../../renderer/stores/chatsStore'
import {useAppStore} from '../../../renderer/stores/appStore'
import {useWindowPanelStore} from '../../../renderer/stores/windowPanelStore'
import {useInterruptStore} from '../../../renderer/interrupts/interruptStore'
import {presentAnswer,updateAnswer,useAnswerSessions} from '../../../renderer/interrupts/answerSessions'
import {answerValue,choiceLabel,initialAnswer,isAnswered,questionsFor,sendFailure} from '../../../renderer/questionSlideout/answers'
import {ChoiceRow} from '../../../renderer/questionSlideout/QuestionBlock'
import {SlideoutContents} from '../../../renderer/questionSlideout/SlideoutContents'
import {ReviewBody} from '../../../renderer/questionSlideout/ReviewBody'
import {revealPanel} from '../../../renderer/lib/workspace/panelReveal'
import {ActivityNavigationProvider} from '../activityNavigation'
import {codingClient} from '../codingClient'
import {useCodingStore,type CodingMessage} from '../codingStore'
import {directAgentKey,hydrateDirectChatTranscript,promptDirectChat} from '../directChatSession'
import {useQuickJump} from './QuickMessages'
import {ArchivedBar} from './ArchivedBar'
import {AskReason,blockedReason,waitingAsk} from './AskReason'
import {QuickChatConversation} from './QuickChatConversation'
import {QuickChatReport,ReportFooter} from './QuickChatReport'
import {pendingQuickChatInterrupt} from './quickChatInterrupt'

// Live messages and older chats may lack entry ids. For this fallback a reply that only
// called a tool has no text, and the transcript drops it, so a plain count would move
// after a reload.
const kept=(m:CodingMessage)=>!(m.type==='assistant' && !m.text && !m.thinking)

/** Where the chat after Continue starts in these messages, live or read back. */
function continueIndex(messages:CodingMessage[],at:number|undefined,entryId?:string) {
  if (entryId) {
    const anchor=messages.findLastIndex(m=>'entryId' in m && m.entryId===entryId)
    if (anchor>=0) return anchor+1
  }
  if (at===undefined) return undefined
  let seen=0
  for (const [i,m] of messages.entries()) {
    if (seen===at) return i
    if (kept(m)) seen++
  }
  return messages.length
}

interface Props {
  workspaceId:string
  rootPath:string
  chatId:string
  readOnly?:boolean
  onClose:()=>void
}

export function QuickChatBody(props:Props) {
  const {workspaceId,rootPath,chatId,onClose}=props
  const t=useT()
  const key=directAgentKey(chatId)
  const chat=useChatsStore(s=>s.getChat(rootPath,chatId))
  const readOnly=!!(props.readOnly || chat?.archivedAt)
  const panel=useCodingStore(s=>s.panels[key])
  const pending=useInterruptStore(s=>readOnly ? undefined : pendingQuickChatInterrupt(s.pending,workspaceId,chatId))
  const targetId=pending?.surfaceId
  const target=useAppStore(s=>targetId?s.workspaces.find(w=>w.id===workspaceId)?.panels[targetId]:undefined)
  const remoteTarget=useWindowPanelStore(s=>s.panels.find(p=>p.workspaceId===workspaceId && p.panelId===targetId))
  const session=useAnswerSessions(s=>pending && s.sessions.find(a=>a.record.id===pending.id))
  const scroll=useRef<HTMLDivElement>(null)
  const source=chat?.quickSource
  const inReport=source && chat?.quickContinueAt===undefined
  useEffect(()=>{
    if (pending && !session) presentAnswer(pending,key)
  },[pending,session,key])
  useEffect(()=>{
    if (inReport && chat?.sessionFile && !panel?.sessionReady && !panel?.transcriptLoaded) void hydrateDirectChatTranscript(chat,workspaceId)
  },[inReport,chat,panel?.sessionReady,panel?.transcriptLoaded,workspaceId])
  useEffect(()=>{
    if (scroll.current && !readOnly) scroll.current.scrollTop=scroll.current.scrollHeight
  },[panel?.messages,readOnly])
  const messages=panel?.messages??[]
  useQuickJump(scroll,inReport ? chatId : undefined,messages)
  if (!chat) return null
  const index=continueIndex(messages,chat.quickContinueAt,chat.quickContinueEntryId)
  // Only the agent's tool call says whether the waiting question is a couldn't-do-it one.
  const reason=blockedReason(waitingAsk(messages)?.args)
  const report=source && <ActivityNavigationProvider workspaceId={workspaceId} rootPath={rootPath} sourcePanelId={chat.attachedToPanelId}>
    <QuickChatReport chatId={chatId} quote={source.quote} messages={messages.slice(0,index)} rootPath={rootPath} working={!!(inReport && panel?.running && !pending)}/>
  </ActivityNavigationProvider>
  async function proceed(){
    if (!chat?.attachedToPanelId) return
    // Live events lack transcript ids. Take the last saved entry before accepting follow-ups.
    const file=panel?.sessionFile ?? chat.sessionFile
    const saved=file ? await window.electronAPI.agentLoadSessionMessages(file,workspaceId).catch(()=>[]) as CodingMessage[] : messages
    const anchor=saved.findLast(m=>'entryId' in m && !!m.entryId)
    const entryId=anchor && 'entryId' in anchor ? anchor.entryId : undefined
    const updated=await window.electronAPI.attachedChat(workspaceId,chat.attachedToPanelId,'continue',{index:messages.filter(kept).length,entryId},chatId)
    if (updated) useChatsStore.getState().patchChat(rootPath,chatId,{quickContinueAt:updated.quickContinueAt,quickContinueEntryId:updated.quickContinueEntryId})
  }
  const continueButton=<button type="button" className={`${FOCUS_RING} flex min-h-8 items-center rounded-lg leading-[15px] hover:bg-hover flex-1 justify-center border border-strong px-3 text-[13px] text-secondary`} onClick={()=>void proceed()}>{t('chat:selection.continue')}</button>
  const about=target?.name ?? target?.title ?? remoteTarget?.name ?? remoteTarget?.title ?? pending?.concernedWindow?.title ?? pending?.concernedWindow?.url
  const onAbout=targetId ? ()=>{void revealPanel(workspaceId,targetId)} : undefined
  const sharedForm=session && <SlideoutContents key={session.record.id} sessions={[session]} form="overlay" about={about} onAbout={onAbout}
    report={inReport?{steps:report,continueButton,reason}:undefined}/>
  const approval=pending && 'toolApproval' in pending.payload ? pending.payload.toolApproval : undefined
  if (pending && approval) return <div className="min-h-0 flex-1 overflow-hidden"><ReviewBody key={pending.id} record={pending} approval={approval} onClose={()=>{}}/></div>
  if (inReport) {
    if (session) return sharedForm
    return <>
      <div ref={scroll} className="min-h-0 flex-1 overflow-y-auto px-[18px] py-4">{report}</div>
      {readOnly ? <ArchivedBar preview={!chat.archivedAt}/> : <ReportFooter continueButton={continueButton} onClose={onClose} send={async note=>{
        if (!panel?.running) return promptDirectChat(chat,workspaceId,rootPath,note)
        const store=useCodingStore.getState()
        const id=store.appendUser(key,note,'sending')
        try {
          await codingClient.steer(key,note,undefined,id)
          return true
        } catch {
          store.setUserDelivery(key,id,'failed')
          return false
        }
      }}/>}
    </>
  }
  if (!session) return <QuickChatConversation {...props} sourcePanelId={chat.attachedToPanelId} readOnly={readOnly} preview={!chat.archivedAt} fromIndex={index} beforeMessages={report}/>
  const {record}=session
  const questions=questionsFor(record)
  if (record.source!=='ask_user' || ['acquire','join-request','claim-return-request'].includes(record.reason)
    || questions.some(q=>q.file || q.serverSource || q.modelPicker || q.multi)) {
    return <QuickChatConversation {...props} sourcePanelId={chat.attachedToPanelId} beforeMessages={report} fromIndex={index} answerSlot={sharedForm}/>
  }
  const draft=session.draft??initialAnswer(record)
  const unanswered=questions.findIndex((q,i)=>!isAnswered(q,draft.selected[i],draft.texts[i]))
  const current=unanswered<0?questions.length-1:unanswered
  const question=questions[current]
  async function respond(text:string,choice?:string){
    const next={...draft,selected:draft.selected.map((v,i)=>i===current?(choice?[choice]:[]):v),
      texts:draft.texts.map((v,i)=>i===current?text:v)}
    updateAnswer(record.id,{draft:next,error:undefined})
    if (questions.every((q,i)=>isAnswered(q,next.selected[i],next.texts[i]))) {
      try {
        await window.electronAPI.interruptRespond({id:record.id,resolution:'accept',answer:answerValue(record,next)})
      } catch (error) {
        updateAnswer(record.id,{draft,error:sendFailure(error)})
      }
    }
  }
  return <QuickChatConversation {...props} sourcePanelId={chat.attachedToPanelId} readOnly={readOnly} beforeMessages={report} fromIndex={index} answer={text=>void respond(text)} answerId={`${record.id}:${current}`}
    afterMessages={question && <div className="mb-3 text-primary">
      {reason ? <AskReason text={reason}/> :
        record.narrative && <p className="mb-3.5 text-[15px] leading-[1.6] text-secondary">{record.narrative}</p>}
      <p className="mb-2.5 text-[15px] leading-[1.6] text-primary">{question.text}</p>
      {question.choices?.map((choice,i)=><ChoiceRow key={choice} checked={draft.selected[current].includes(choice)}
        inset={0} recommended={question.choiceRecommended?.[i]} detail={question.choiceDetails?.[i]}
        onPick={()=>void respond('',choice)}>{choiceLabel(question,choice)}</ChoiceRow>)}
      {session.error && <p role="alert">{session.error}</p>}
    </div>}/>
}
