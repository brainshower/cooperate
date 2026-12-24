import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useT } from '../../renderer/i18n'
import { openArtifact } from '../../renderer/artifacts/openArtifact'
import { openExtensionItemAsUser } from '../../renderer/extensions/openExtensionItem'
import { goToCanvasTarget, openActivityFile, useActivityContext, useActivityNavigation } from './activityNavigation'
import type { ToolMessage } from './codingStore'
import type { CanvasIndex } from './canvasActivity'
import { formatRunDuration } from './WorkRun'
import { workSteps, type WorkStep } from './stepWording'

function Step({step,jump}:{step:WorkStep;jump?:string}) {
  const context=useActivityContext()
  const navigation=useActivityNavigation(step.calls[0])
  const {target,subject,verb,after}=step
  const open=()=>{
    if (navigation.onNavigate && target?.kind !== 'board' && target?.kind !== 'map') return navigation.onNavigate()
    if (!target || !context) return
    switch(target.kind) {
      case 'web': void window.electronAPI.openExternalUrl(target.id); break
      case 'file': void openActivityFile(context,target.id); break
      case 'artifact': void openArtifact(context.workspaceId,target.id,context.sourcePanelId); break
      case 'extension': void openExtensionItemAsUser(context.workspaceId,target.id,{originPanelId:context.sourcePanelId}); break
      case 'board': case 'map': void goToCanvasTarget(context,{...target,attention:true})
    }
  }
  return <li data-testid={`work-step-${step.calls[0].toolCallId ?? step.calls[0].id}`} data-jump-highlight={step.calls.some(c=>c.toolCallId===jump) ? jump : undefined} className="mb-1.5">{verb}{subject && <> {target || navigation.onNavigate
    ? <button type="button" className="text-[var(--link)] underline underline-offset-[3px]" onClick={open}>{subject}</button>
    : subject}</>}{after}</li>
}

export interface Stretch { tools:ToolMessage[]; trailing:boolean; endedAt?:number }

export function WorkMark({stretch,index}:{stretch:Stretch;index:CanvasIndex}) {
  const t=useT()
  const headingId=useId()
  const marker=useRef<HTMLSpanElement>(null)
  const trigger=useRef<HTMLButtonElement>(null)
  const box=useRef<HTMLDivElement>(null)
  const [slot]=useState(()=>document.createElement("span"))
  const [paragraph,setParagraph]=useState<HTMLElement>()
  const [over,setOver]=useState(false)
  const [focused,setFocused]=useState(false)
  const [mode,setMode]=useState<'preview'|'pinned'>()
  const [jump,setJump]=useState<string>()
  const timer=useRef<ReturnType<typeof setTimeout>>()
  // A text drag that began in the box: where the pointer is, and the last selection it made inside the box.
  const drag=useRef<{inside:boolean;range?:[Node,number,Node,number]}>()
  const cancel=useCallback(()=>clearTimeout(timer.current), [])
  const close=useCallback(()=>{ cancel(); setMode(undefined); setJump(undefined) }, [cancel])
  // A drag that selects text in the box may wander outside it: the box stays open while text in it is selected.
  const selectingInBox=()=>{
    const selection=window.getSelection()
    return !!selection && !selection.isCollapsed && !!box.current?.contains(selection.anchorNode)
  }
  const leave=()=>{
    cancel()
    if (mode==='preview') timer.current=setTimeout(close,220)
  }
  useLayoutEffect(()=>{
    const host=marker.current!.parentElement!
    // Markdown can replace its text nodes independently as a reply streams.
    // Keep React's portal in its own node and reattach it to the current paragraph.
    slot.style.display='contents'
    const attach=()=>{
      const paragraphs=host.querySelectorAll<HTMLElement>('.agent-markdown p')
      const target=paragraphs[stretch.trailing ? paragraphs.length-1 : 0] ?? host
      if (slot.parentElement!==target) {
        target.append(slot)
        setParagraph(target)
      }
    }
    attach()
    const observer=new MutationObserver(attach)
    observer.observe(host,{childList:true,subtree:true})
    return ()=>{observer.disconnect();slot.remove()}
  },[stretch.trailing,slot])
  useLayoutEffect(()=>{
    const enter=()=>setOver(true)
    const exit=()=>setOver(false)
    paragraph?.addEventListener('mouseover',enter)
    paragraph?.addEventListener('mouseout',exit)
    return ()=>{
      paragraph?.removeEventListener('mouseover',enter)
      paragraph?.removeEventListener('mouseout',exit)
    }
  },[paragraph])
  useEffect(()=>{
    const button=trigger.current
    const reveal=(event:Event)=>{
      const id=(event.target as HTMLElement).dataset.toolCallId
      if (!id) return
      button?.dispatchEvent(new CustomEvent('cate-chat-jump', { bubbles:true }))
      button?.scrollIntoView?.({block:'center'})
      setJump(id)
      setMode('pinned')
    }
    button?.addEventListener('cate-activity-reveal',reveal)
    return ()=>button?.removeEventListener('cate-activity-reveal',reveal)
  },[paragraph])
  useEffect(()=>{
    const outside=(event:PointerEvent)=>{
      if (!box.current?.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) close()
    }
    const key=(event:KeyboardEvent)=>{
      if (mode && event.key==='Escape') {
        event.stopPropagation()
        close()
        trigger.current?.focus()
      }
    }
    document.addEventListener('pointerdown',outside,true)
    document.addEventListener('keydown',key,true)
    return ()=>{
      cancel()
      document.removeEventListener('pointerdown',outside,true)
      document.removeEventListener('keydown',key,true)
    }
  },[mode,close,cancel])
  useEffect(()=>{
    if (!mode) return
    // Past the box's edge Chromium collapses the selection, since what lies there cannot be selected.
    // While the drag is outside, keep what the drag selected inside the box.
    const change=()=>{
      const selection=window.getSelection(), state=drag.current
      if (!selection || !state) return
      if (state.inside) {
        if (selection.anchorNode && selection.focusNode && box.current?.contains(selection.focusNode))
          state.range=[selection.anchorNode,selection.anchorOffset,selection.focusNode,selection.focusOffset]
      } else if (state.range && (selection.isCollapsed || !box.current?.contains(selection.focusNode))) selection.setBaseAndExtent(...state.range)
    }
    const up=()=>{drag.current=undefined}
    document.addEventListener('selectionchange',change)
    document.addEventListener('mouseup',up,true)
    return ()=>{
      document.removeEventListener('selectionchange',change)
      document.removeEventListener('mouseup',up,true)
    }
  },[mode])
  useLayoutEffect(()=>{
    if (!mode || !box.current || !trigger.current || !paragraph) return
    const panel=box.current
    const rect=trigger.current.getBoundingClientRect()
    const column=paragraph.closest('[data-reading-column]')!
    panel.style.width=Math.min(560,column.clientWidth,innerWidth-16)+'px'
    panel.style.left=Math.max(8,Math.min(innerWidth-panel.offsetWidth-8,column.getBoundingClientRect().left-20))+'px'
    panel.style.top=Math.max(8,Math.min(innerHeight-panel.offsetHeight-8,rect.top-14))+'px'
    if (jump) panel.querySelector('[data-jump-highlight]')?.scrollIntoView?.({block:'nearest'})
  },[mode,paragraph,jump])
  const {tools,endedAt}=stretch
  const duration=formatRunDuration(Math.max(0,(endedAt ?? tools.at(-1)?.createdAt ?? 0)-(tools[0].createdAt ?? endedAt ?? 0)),t)
  const heading=t('agent:work.heading',{duration})
  return <>
    <span ref={marker} hidden />
    {paragraph && createPortal(<button type="button" ref={trigger} aria-expanded={!!mode} aria-label={t('agent:work.mark',{heading})}
      data-work-mark data-testid="work-mark" className="absolute grid place-items-center transition-opacity duration-[120ms]"
      style={{opacity:over||focused||mode?1:0,width:20,height:26,left:'calc(-10px - clamp(12px, var(--reading-side, 52px) - 8px, 32px))',top:2}}
      onFocus={()=>setFocused(true)} onBlur={()=>setFocused(false)}
      onMouseEnter={event=>{
        cancel()
        if (event.buttons || mode || window.getSelection()?.toString()) return
        timer.current=setTimeout(()=>{if(!window.getSelection()?.toString()) setMode('preview')},450)
      }}
      onMouseLeave={leave}
      onClick={()=>{cancel();if(mode==='pinned')close();else setMode('pinned')}}>
      <span className="rounded-[2px]" style={{width:3,height:18,background:mode||focused?'var(--link)':'var(--text-muted)'}}/>
      {tools.map(tool=><span hidden key={tool.id} data-message-id={tool.id} data-entry-id={tool.entryId} data-tool-call-id={tool.toolCallId}
        data-testid={`work-mark-target-${tool.toolCallId ?? tool.id}`}
        />)}
    </button>,slot)}
    {mode && createPortal(<div ref={box} role={mode==='pinned'?'dialog':'tooltip'} aria-labelledby={headingId} data-work-box data-testid="work-box"
      className="fixed z-[10000] overflow-auto rounded-xl bg-surface-3 text-secondary text-[13.5px] leading-[1.5] py-3 px-[14px]"
      style={{maxHeight:'min(380px, calc(100vh - 16px))',border:'1px solid color-mix(in srgb,var(--text-primary) 32%,transparent)',boxShadow:'0 12px 32px var(--shadow-node)'}}
      // React carries events up through this portal to the canvas, whose mousedown clears any selection.
      onPointerDown={event=>event.stopPropagation()} onClick={event=>event.stopPropagation()}
      onMouseDown={event=>{event.stopPropagation();drag.current={inside:true}}}
      onMouseEnter={()=>{cancel();if (drag.current) drag.current.inside=true}}
      onMouseLeave={event=>{
        if (drag.current) drag.current.inside=false
        if (!event.buttons && !selectingInBox()) leave()
      }}>
      <div id={headingId} className="mb-2 font-medium text-primary">{heading}</div>
      <ul className="list-disc pl-4">{workSteps(tools,index).map(step=><Step key={step.calls[0].id} step={step} jump={jump} />)}</ul>
    </div>,document.body)}
  </>
}
