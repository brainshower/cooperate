import {agentErrorText} from '../../shared/agentErrorMessage'
import { FOCUS_RING } from './header/focusRing'
import {artifactCardRef} from './ArtifactLinkCard'
import {itemCardRef} from './ExtensionItemLinkCard'
import {madeItems} from './answerItems'
import {openArtifact} from '../../renderer/artifacts/openArtifact'
import {openExtensionItemAsUser} from '../../renderer/extensions/openExtensionItem'
import {t as translate} from '../../shared/i18n'
import {create} from 'zustand'
import {useT} from '../../renderer/i18n'
import type {Chat} from '../../shared/types'
import {PANEL_ICONS} from '../../renderer/panels/panelIcons'
import {goToCanvasTarget,openActivityFile,useActivityContext} from './activityNavigation'

interface Preview {id:string;after:string[];alone?:boolean}
export const useQuickPreview=create<Record<string,Preview|undefined>>(()=>({}))

export function withPreview<T extends {chatId?:string}>(items:T[],preview?:Preview) {
  if(!preview || items.some(item=>item.chatId===preview.id)) return items
  const result:(T|{chatId:string})[]=[...items]
  const index=items.filter(item=>item.chatId && preview.after.includes(item.chatId)).length
  result.splice(index,0,{chatId:preview.id})
  return result
}

export function quickOutcomes(chats:Chat[],source:string,ids:string[]){
  return chats.filter(c=>c.quickSource?.chatId===source && ids.includes(c.quickSource.entryId) && c.archivedAt)
    .sort((a,b)=>a.archivedAt!-b.archivedAt!)
}

export function QuickOutcomeLines({chats,onShow}:{chats:Chat[];onShow:(id:string)=>void}){
  const t=useT()
  const context=useActivityContext()
  if(!chats.length) return null
  const link=`${FOCUS_RING} text-[var(--link)] underline underline-offset-[3px]`
  return <div className="!mt-3.5 space-y-2 text-[13.5px] leading-normal text-muted">
    {chats.map(chat=>{
      const made=chat.quickOutcome?.made
      const line=chat.quickOutcome?.line || made?.name || t('canvas:attachedChat.closed')
      const index=made?line.indexOf(made.name):-1
      const Icon=made?.kind==='board'?PANEL_ICONS.kanban:made?.kind==='map'?PANEL_ICONS.map:made?.kind==='artifact'?PANEL_ICONS.artifact:made?.kind==='extension'?PANEL_ICONS.extension:PANEL_ICONS.document
      function open(){
        if(!context || !made) return
        if(made.kind==='document') void openActivityFile(context,made.id)
        else if(made.kind==='artifact') void openArtifact(context.workspaceId,made.id,context.sourcePanelId)
        else if(made.kind==='extension') void openExtensionItemAsUser(context.workspaceId,made.id,{originPanelId:context.sourcePanelId})
        else if(made.kind==='board'||made.kind==='map') void goToCanvasTarget(context,{kind:made.kind,id:made.id})
      }
      return <div key={chat.id}>
        <div className="pl-[22px]">{t('canvas:attachedChat.asked',{instruction:chat.quickSource!.instruction})}</div>
        {/* The icon or its spacer keeps 14px however long the line wraps; "·" (8px each side) and Show follow the last word. */}
        <div className="flex items-start gap-2">
          {made?<Icon size={14} className="mt-[3px] shrink-0"/>:<span className="w-3.5 shrink-0"/>}
          <span className="min-w-0">{made?<>{index<0?line+' ':line.slice(0,index)}<button className={link} onClick={open}>{made.name}</button>{index<0?'':line.slice(index+made.name.length)}</>:line}
            <span className="mx-2">·</span><button className={link} onClick={()=>onShow(chat.id)}>{t('canvas:attachedChat.show')}</button></span>
        </div>
      </div>
    })}
  </div>
}

export function previewAlone(chat:Chat,panelId:string){
  return !!chat.archivedAt && chat.quickOriginPanelId!==panelId
}

export function quickResources(chats:Chat[],source:string){
  const entries=new Map<string,import('../../shared/agentOverview').ResourceEntry>()
  for(const chat of chats){
    const made=chat.quickOutcome?.made
    if(!chat.archivedAt || chat.quickSource?.chatId!==source || !made?.id || !['board','map','artifact','extension'].includes(made.kind)) continue
    const key=made.kind+':'+made.id
    entries.set(key,{key,type:made.kind==='board'?'kanban':made.kind,name:made.name,access:'write',open:false,
      lastAt:new Date(chat.archivedAt).toISOString(),history:[]})
  }
  return [...entries.values()].sort((a,b)=>b.lastAt.localeCompare(a.lastAt))
}

export function quickFiles(chats:Chat[],source:string){
  const files=new Map<string,import('../../shared/agentOverview').FileEntry>()
  for(const chat of chats){
    const made=chat.quickOutcome?.made
    if(!chat.archivedAt || chat.quickSource?.chatId!==source || made?.kind!=='document' || !made.id) continue
    files.set(made.id,{path:made.id,marker:'write',writeDeleted:false,lastAt:new Date(chat.archivedAt).toISOString(),history:[]})
  }
  return [...files.values()].sort((a,b)=>b.lastAt.localeCompare(a.lastAt))
}

type Message=import('./codingStore').CodingMessage
// Live rows have transient IDs. Match identical replies from the end of the
// session, including when the renderer has loaded only recent messages.
export function sourceEntry(id:string,live:Message[],persisted:Message[]){
  const index=live.findIndex(m=>m.id===id)
  const selected=live[index]
  if(selected?.type!=='assistant') return id
  const same=(m:Message)=>m.type==='assistant' && m.text.trim()===selected.text.trim()
  const match=persisted.filter(same).at(-live.slice(index).filter(same).length)
  return match?.type==='assistant' && match.entryId ? match.entryId : id
}


function resultIdentity(messages:Message[],root?:string) {
  const item=madeItems(messages,root).at(-1)
  if(!item) return
  const {kind}=item
  if(item.kind==='artifact'){
    const ref=artifactCardRef(item.msg)
    if(ref.id) return {kind,id:ref.id,name:ref.label || ref.given || ref.id}
  } else if(item.kind==='extension'){
    const ref=itemCardRef(item.msg)
    if(ref) return {kind,id:ref.itemId,name:ref.name || ref.itemId}
  } else if('name' in item) {
    return {kind,id:item.kind==='document'?item.path:item.id ?? '',name:item.name}
  }
}

/** The after-Close line of a quick chat started from a selection: what the whole chat did,
 *  including after Continue. None for one opened from a window's button. */
export function closedOutcome(chat:Chat|undefined,messages:Message[],root?:string) {
  return chat?.quickSource ? selectionOutcome(messages,root) : undefined
}

export function selectionOutcome(messages:Message[],root?:string):NonNullable<Chat['quickOutcome']> {
  const made=resultIdentity(messages,root)
  const last=messages.findLast(m=>m.type==='user'||m.type==='assistant'||(m.type==='system' && m.kind==='error'))
  const sentence=(text:string)=>text.trim().split(/\n|(?<=[.!?。！？])\s+/,1)[0]
  const failed=(reason:string)=>({line:translate('canvas:attachedChat.failed',{reason}),made})
  if(last?.type==='system'||(last?.type==='assistant' && last.stopReason==='error')){
    // A provider's raw message may contain private request data.
    const code=last.type==='system' && last.failureCode
    return failed(code && code!=='generic' ? sentence(agentErrorText(code)) : translate('canvas:attachedChat.noResponse'))
  }
  const short=(text:string)=>{const first=sentence(text);return first.length<=180 ? first : ''}
  const summary=last?.type==='assistant' ? short(last.text) : ''
  // A report that couldn't do the task marks its ask `blocked` and gives the
  // reason (chat:selection.system); any other waiting question was closed unfinished.
  const tool=messages.at(-1)
  if(tool?.type==='tool' && tool.name==='ask_user' && (tool.status==='pending'||tool.status==='running')){
    const args=(tool.args ?? {}) as {reason?:unknown;narrative?:unknown}
    const reason=args.reason!=='blocked' ? '' : typeof args.narrative==='string' && args.narrative.trim() ? short(args.narrative) : last?.type==='assistant' && !last.streaming ? summary : ''
    return reason ? failed(reason) : {line:translate('canvas:attachedChat.unfinished'),made}
  }
  if(last?.type==='user'||(last?.type==='assistant' && (last.streaming||last.stopReason==='aborted'||last.stopReason==='length'||last.stopReason==='toolUse')))
    return {line:translate('canvas:attachedChat.unfinished'),made}
  return {line:summary || made?.name || translate('canvas:attachedChat.closed'),made}
}
