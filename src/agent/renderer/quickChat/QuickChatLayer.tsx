import { FOCUS_RING } from '../header/focusRing'
import {useLayoutEffect,useRef,useState,type PointerEvent} from 'react'
import {createPortal} from 'react-dom'
import {X} from '@phosphor-icons/react'
import {PANEL_ICONS} from '../../../renderer/panels/panelIcons'
import {statusGlow} from '../../../renderer/canvas/statusGlow'
import {useT} from '../../../renderer/i18n'
import type {QuickChatState} from '../../../shared/types'
import {useQuickHistory} from './PreviousQuickChats'
import {QuickChatBody} from './QuickChatBody'
import {QuickChatLine} from './QuickChatLine'
import {canDrag,dragCursor,openAtPointer,placeQuickChat,type Frame} from './quickChatPlacement'
import {openPointOf} from '../../../renderer/lib/quickChatShortcut'
import type {Entry} from './QuickChatPicker'

const RELEASE_GRACE_MS = 100

interface Props {
  stack:HTMLElement
  workspaceId:string
  rootPath:string
  chats:QuickChatState[]
  entries:Entry[]
  answerReveal?:{chatId:string}|null
  save:(items:QuickChatState[])=>void
  close:(id:string)=>void
}

function measure(button:Element,area:Element) {
  const rect = button.getBoundingClientRect()
  const node = (button.closest('[data-node-id]') ?? area).getBoundingClientRect()
  const bounds = area.getBoundingClientRect()
  return { x:rect.x+rect.width/2-bounds.x, y:rect.y+rect.height/2-bounds.y,
    right:node.right-bounds.x,width:bounds.width,height:bounds.height }
}

export function QuickChatLayer(props:Props) {
  const standalone = props.entries.every(entry=>entry.alone) && props.stack.querySelector('[data-canvas-area]')
  const area = standalone || props.stack.closest('[data-canvas-area]') || props.stack.closest('[data-canvas-container]')
  const button = standalone || props.stack.querySelector('[data-attach-chat]')
  if(!area || !button) return null
  return createPortal(<Floating {...props} area={area} button={button}/>,area)
}

function Floating({area,button,workspaceId,rootPath,chats,entries,answerReveal,save,close}:Props & {area:Element;button:Element}) {
  const t = useT()
  const [anchor,setAnchor] = useState(()=>measure(button,area))
  const [raised,raise] = useState('')
  const [editing,edit] = useState<{id:string;frame:Frame}>()
  const cancelGesture = useRef<() => void>()
  useLayoutEffect(() => () => cancelGesture.current?.(), [])
  useLayoutEffect(()=>{
    let raf:number
    function update(){
      const next = measure(button,area)
      if(Object.keys(next).some(k=>next[k as keyof typeof next]!==anchor[k as keyof typeof next])) setAnchor(next)
      raf = requestAnimationFrame(update)
    }
    update()
    return ()=>cancelAnimationFrame(raf)
  },[button,area,anchor])
  const [preview,setPreview]=useState<Frame>()
  let frames:Frame[]=[]
  for(const chat of chats) {
    const entry=entries[frames.length]
    if(entry.readOnly){
      const [first]=placeQuickChat([],{...anchor,buttonY:anchor.y})
      frames.push(preview ?? (entry.alone?{...first,left:(anchor.width-first.width)/2,top:(anchor.height-first.height)/2}:first))
      continue
    }
    if(chat.offset && chat.size) frames.push({left:anchor.x+chat.offset.x,top:anchor.y+chat.offset.y,width:chat.size.w,height:chat.size.h,manual:chat.manual})
    else {
      frames=placeQuickChat(frames,{...anchor,buttonY:anchor.y})
      // Opened from the key with the title bar off screen: at the pointer (REQ-034 AC9).
      const at=openPointOf(chat.chatId)
      if(at){
        const bounds=area.getBoundingClientRect()
        frames[frames.length-1]=openAtPointer(frames[frames.length-1],{width:anchor.width,height:anchor.height,buttonX:anchor.x,buttonY:anchor.y},{x:at.x-bounds.x,y:at.y-bounds.y})
      }
    }
  }
  function persist(boxes:Frame[]){
    const index=entries.findIndex(entry=>entry.readOnly)
    if(index>=0) setPreview(boxes[index])
    save(chats.map(({chatId},i)=>{
      const f=boxes[i]
      return {chatId,offset:{x:f.left-anchor.x,y:f.top-anchor.y},size:{w:f.width,h:f.height},manual:f.manual}
    }))
  }
  useLayoutEffect(()=>{
    if(chats.some((c,i)=>!entries[i].readOnly && (!c.offset || !c.size))) {
      persist(frames)

    }
  })
  const newest=chats.at(-1)?.chatId
  useLayoutEffect(()=>{
    setPreview(undefined)
    if(!newest) return
    raise(newest)
    const panel=area.querySelector<HTMLElement>(`[data-quick-floating="${CSS.escape(newest)}"]`)
    if(panel) (panel.querySelector<HTMLElement>('textarea:not(:disabled),input:not(:disabled)') ?? panel).focus({preventScroll:true})
  },[area,newest])
  useLayoutEffect(()=>{
    if (!answerReveal) return
    const {chatId}=answerReveal
    const panel=area.querySelector<HTMLElement>(`[data-quick-floating="${CSS.escape(chatId)}"]`)
    if (panel) {
      raise(chatId)
      panel.focus({preventScroll:true})
    }
  },[area,answerReveal])
  if(editing) frames[chats.findIndex(c=>c.chatId===editing.id)]=editing.frame
  function change(i:number,dx:number,dy:number,edge:string|null):Frame {
    const f=frames[i]
    if (!edge) return {...f,manual:true,left:Math.max(0,Math.min(anchor.width-f.width,f.left+dx)),top:Math.max(0,Math.min(anchor.height-f.height,f.top+dy))}

    const next = { ...f, manual: true }
    if (edge === 'left' || edge === 'right' || edge === 'corner') {
      const delta = edge === 'left' ? -dx : dx
      next.width = Math.max(300, Math.min(anchor.width - 48, f.width + delta))
      if (edge === 'left') next.left += f.width - next.width
    }
    if (edge === 'top' || edge === 'bottom' || edge === 'corner') {
      const delta = edge === 'top' ? -dy : dy
      next.height = Math.max(280, Math.min(anchor.height - 48, f.height + delta))
      if (edge === 'top') next.top += f.height - next.height
    }
    return next
  }
  function start(e:PointerEvent<HTMLElement>,i:number){
    const target=e.target as Element
    const resize=target.closest('[data-resize]')?.getAttribute('data-resize') ?? null
    if(e.button!==0 || (!resize && !canDrag(target,e.nativeEvent.offsetX))) return
    e.preventDefault()
    cancelGesture.current?.()
    const element=e.currentTarget
    const {pointerId,clientX,clientY}=e
    const frame=(event:globalThis.PointerEvent)=>change(i,event.clientX-clientX,event.clientY-clientY,resize)
    let held:Frame|undefined
    let releaseTimer:number|undefined

    function move(event:globalThis.PointerEvent){
      if(event.pointerId!==pointerId || releaseTimer!==undefined) return
      held=frame(event)
      edit({id:chats[i].chatId,frame:held})
    }
    function stop(){
      cancelGesture.current=undefined
      element.style.cursor=""
      element.removeEventListener('pointermove',move)
      element.removeEventListener('lostpointercapture',lostCapture)
      window.clearTimeout(releaseTimer)
      window.removeEventListener('pointerdown',stop,true)
      window.removeEventListener('pointerup',finish,true)
      window.removeEventListener('pointercancel',cancelPointer,true)
      window.removeEventListener('blur',stop)
      if(element.hasPointerCapture(pointerId)) element.releasePointerCapture(pointerId)
      edit(undefined)
    }
    function cancelPointer(event:globalThis.PointerEvent){
      if(event.pointerId===pointerId) stop()
    }
    function lostCapture(event:globalThis.PointerEvent){
      if(event.pointerId!==pointerId) return
      if(event.buttons!==0 || !held) return stop()
      // Chromium can end capture immediately before the matching pointer-up.
      // Keep the displayed frame while that release is still pending.
      window.addEventListener('pointerdown',stop,true)
      releaseTimer=window.setTimeout(stop,RELEASE_GRACE_MS)
    }
    function finish(event:globalThis.PointerEvent){
      if(event.pointerId!==pointerId) return
      const next=releaseTimer!==undefined ? held
        : event.clientX!==clientX || event.clientY!==clientY ? frame(event) : undefined
      stop()
      if(next) persist(frames.map((f,j)=>j===i?next:f))
    }

    cancelGesture.current=stop
    element.style.cursor=dragCursor(target,e.nativeEvent.offsetX,true)
    element.setPointerCapture(pointerId)
    element.addEventListener('pointermove',move)
    element.addEventListener('lostpointercapture',lostCapture)
    window.addEventListener('pointerup',finish,true)
    window.addEventListener('pointercancel',cancelPointer,true)
    window.addEventListener('blur',stop)
  }
  const reduced=window.matchMedia('(prefers-reduced-motion: reduce)').matches
  // Portal clicks still bubble through the canvas React tree. A result card
  // can start placement, which the same click would cancel as empty canvas.
  return <div className="pointer-events-none absolute inset-0 z-[51] overflow-hidden" onClick={e=>e.stopPropagation()} onMouseDown={e=>e.stopPropagation()} onWheel={e=>e.stopPropagation()}>
    <svg className="absolute inset-0 size-full">{entries.map((entry,i)=>!entry.alone && <QuickChatLine key={entry.id} x={anchor.x} y={anchor.y} left={frames[i].left} top={frames[i].top} working={entry.status==='working'} reduced={reduced}/>)}</svg>
    {entries.map(({id,status},i)=><section key={id} data-attached-chat="" data-testid="quick-chat-floating" data-quick-floating={id} aria-label={t('canvas:attachedChat.title')} tabIndex={-1}
      onPointerMove={e=>{if(!e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.style.cursor=dragCursor(e.target as Element,e.nativeEvent.offsetX,false)}}
      onFocus={()=>raise(id)} onPointerDown={e=>{raise(id);start(e,i)}}
      className="pointer-events-auto absolute rounded-[14px] border border-strong bg-surface-1 outline-none"
      style={{left:frames[i].left,top:frames[i].top,width:frames[i].width,height:frames[i].height,zIndex:id===raised?1:0,
        boxShadow:status==='done'?'0 18px 48px var(--shadow-node)':statusGlow(status==='asking'?'needs-input':'working')}}>
      <div className="flex size-full flex-col overflow-hidden rounded-[13px]">
        <FloatingContents entry={entries[i]} workspaceId={workspaceId} rootPath={rootPath} close={close}/>
      </div>
      {/* Straddle the border so the scrollbar remains usable. */}
      <div data-resize="left" className="absolute inset-y-2 -left-[3px] w-[6px]" />
      <div data-resize="right" className="absolute inset-y-2 -right-[3px] w-[6px]" />
      <div data-resize="top" className="absolute inset-x-2 -top-[3px] h-[6px]" />
      <div data-resize="bottom" className="absolute inset-x-2 -bottom-[3px] h-[6px]" />
      <button data-resize="corner" data-testid="quick-chat-floating-resize" className={`${FOCUS_RING} absolute bottom-[3px] right-[3px] size-2.5 cursor-nwse-resize rounded-br border-b-2 border-r-2 border-[var(--surface-5)]`} aria-label={t('canvas:attachedChat.resize')}
        onKeyDown={e=>{
          if(!e.key.startsWith('Arrow')) return
          e.preventDefault()
          const dx=e.key==='ArrowRight'?16:e.key==='ArrowLeft'?-16:0
          const dy=e.key==='ArrowDown'?16:e.key==='ArrowUp'?-16:0
          persist(frames.map((f,j)=>i===j?change(i,dx,dy,'corner'):f))
        }}/>
    </section>)}
  </div>
}

function FloatingContents({ entry, workspaceId, rootPath, close }: Pick<Props,'workspaceId'|'rootPath'|'close'> & { entry: Entry }) {
  const { id, status, readOnly } = entry
  const history = useQuickHistory(workspaceId, rootPath, id)
  const title = history.open ? history.title : entry.title
  const t = useT()
  return <>
      <header className="flex h-[46px] shrink-0 cursor-grab select-none items-center gap-2 border-b border-subtle pl-4 pr-1.5 active:cursor-grabbing">
        {history.open ? history.back : <PANEL_ICONS.cateAgent size={16} color="rgb(var(--agent-rgb))"/>}
        <span data-testid="quick-chat-floating-title" className="flex-1 truncate text-[13.5px] font-medium text-primary">{title.startsWith(t('canvas:attachedChat.title')+' · ')?<>{t('canvas:attachedChat.title')}<span className="font-normal text-muted">{title.slice(t('canvas:attachedChat.title').length)}</span></>:title}</span>
        {history.button}
        <button data-testid="quick-chat-floating-close" className={`${FOCUS_RING} grid size-8 cursor-default place-items-center rounded-lg text-muted hover:bg-hover hover:text-primary`} aria-label={t('canvas:attachedChat.close')} disabled={status==='working'} onClick={()=>close(id)}><X size={15}/></button>
      </header>
      {history.body}
      <div className={history.open ? "hidden" : "flex min-h-0 flex-1 flex-col"}><QuickChatBody workspaceId={workspaceId} rootPath={rootPath} chatId={id} readOnly={!!readOnly} onClose={()=>close(id)}/></div>
  </>
}
