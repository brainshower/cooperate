import { FOCUS_RING } from '../header/focusRing'
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { CaretUp, CaretDown, MagnifyingGlass, X } from '@phosphor-icons/react'
import { panelKeyHandler } from '../../../renderer/shared/PanelKeys'
import { useT } from '../../../renderer/i18n'
import { findInChat, type Match } from './findInChat'

export function agentFindKey(event:KeyboardEvent,search:()=>void) {
  if (!(event.metaKey||event.ctrlKey) || event.key.toLowerCase()!=='f') return
  panelKeyHandler(event,{search,covered:'all',escape:()=>{},home:()=>{},move:()=>{},open:()=>{}})
}

// Each window contributes ranges to the same two CSS highlights. Never
// split React's text nodes, including while a reply is streaming.
function paint(matches:Match[],index:number) {
  if (typeof Highlight==='undefined') return
  const groups=matches.map(({range},i)=>{
    const key=i===index?'chat-current':'chat-match'
    let group=CSS.highlights.get(key)
    if (!group) {
      group=new Highlight()
      CSS.highlights.set(key,group)
    }
    group.add(range)
    return {key,group,range}
  })
  return ()=>{
    for (const {key,group,range} of groups) {
      group.delete(range)
      if (!group.size) CSS.highlights.delete(key)
    }
  }
}

export function FindBar({onClose}:{onClose:()=>void}) {
  const t=useT()
  const ref=useRef<HTMLInputElement>(null)
  const [query,setQuery]=useState('')
  const [{matches,index},setResults]=useState<{matches:Match[];index:number}>({matches:[],index:0})
  const count=matches.length
  const move=(delta:number)=>{if(count)setResults({matches,index:(index+delta+count)%count})}
  useLayoutEffect(()=>{
    const area=ref.current!.closest('[data-chat-find]')!.parentElement!
    const refresh=()=>{
      const next=findInChat(area,query)
      setResults(old=>{
        const current=old.matches[old.index]
        const i=next.findIndex(hit=>hit.id===current?.id && hit.offset===current.offset)
        return {matches:next,index:Math.max(0,i)}
      })
    }
    refresh()
    const observer=new MutationObserver(records=>{
      if (records.some(r=>{
        const target=r.target instanceof Element?r.target:r.target.parentElement
        if (!target?.closest('[data-pi-transcript]') || target.closest('[data-find-overlay]')) return false
        return r.type==='characterData' || [...r.addedNodes,...r.removedNodes].some(n=>!(n instanceof Element && n.hasAttribute('data-find-overlay')))
      })) refresh()
    })
    observer.observe(area,{childList:true,characterData:true,subtree:true})
    return ()=>observer.disconnect()
  },[query])
  useLayoutEffect(()=>{
    const hit=matches[index]
    if (!hit) return
    const element=hit.range.startContainer.parentElement!
    element.dispatchEvent(new CustomEvent('cate-chat-jump', { bubbles: true }))
    const area=element.closest<HTMLElement>('[data-pi-transcript]')
    const rect=hit.range.getBoundingClientRect?.()
    if (area && rect) {
      const bounds=area.getBoundingClientRect()
      area.scrollTop+=(rect.top+rect.height/2-bounds.top-bounds.height/2)*(area.offsetHeight/bounds.height)
    } else element.scrollIntoView?.({block:'center'})
    const clear=paint(matches,index)
    // CSS custom highlights support fill and text colour but not outlines.
    // Draw the light theme's edge in transcript coordinates, outside the prose.
    if (!area || !hit.range.getClientRects) return clear
    const layer=document.createElement('div')
    layer.setAttribute('data-find-overlay','')
    area.append(layer)
    const draw=()=>{
      const bounds=area.getBoundingClientRect()
      const scale=bounds.width/area.offsetWidth || 1
      layer.replaceChildren(...Array.from(hit.range.getClientRects(),line=>{
        const ring=document.createElement('span')
        ring.setAttribute('data-find-ring','')
        ring.dataset.testid='chat-find-ring'
        Object.assign(ring.style,{
          left:((line.left-bounds.left)/scale+area.scrollLeft)+'px',
          top:((line.top-bounds.top)/scale+area.scrollTop)+'px',
          width:(line.width/scale)+'px',height:(line.height/scale)+'px',
        })
        return ring
      }))
    }
    draw()
    const observer=typeof ResizeObserver==='undefined'?null:new ResizeObserver(draw)
    observer?.observe(area)
    return ()=>{observer?.disconnect();layer.remove();clear?.()}
  },[matches,index])
  const close=()=>{
    ref.current?.closest('[data-chat-find]')?.parentElement?.querySelector<HTMLElement>('[data-pi-transcript]')?.focus()
    onClose()
  }
  const label=t('agent:find.label')
  const btn=`${FOCUS_RING} grid place-items-center size-8 rounded-lg text-muted hover:bg-hover hover:text-primary disabled:opacity-[.45]`
  return <div data-chat-find onKeyDown={e=>{
    if (e.key==='Escape') {e.preventDefault();e.stopPropagation();close()}
  }} className="flex justify-center px-4 py-[10px] bg-surface-0 border-b border-subtle">
    <div className="flex flex-1 min-w-0 max-w-[560px] items-center gap-2 h-[38px] pl-3 pr-1.5 rounded-[10px] bg-surface-1 border border-strong focus-within:border-[var(--focus-blue)]">
      <MagnifyingGlass size={15} className="text-muted" aria-hidden />
      <input autoFocus ref={ref} value={query} onChange={e=>setQuery(e.target.value)} placeholder={label} aria-label={label}
        className="min-w-0 flex-1 bg-transparent outline-none text-[14px] text-primary placeholder:text-muted"
        onKeyDown={e=>{
          if (e.key!=='Enter') return
          e.preventDefault()
          e.stopPropagation()
          move(e.shiftKey?-1:1)
        }}/>
      <span role="status" className="whitespace-nowrap tabular-nums text-muted text-[12.5px]">{query.length<2?'':count?t('agent:find.count',{index:index+1,total:count}):t('agent:find.none')}</span>
      <button type="button" className={btn} aria-label={t('agent:find.previous')} disabled={!count} onClick={()=>move(-1)}><CaretUp size={14}/></button>
      <button type="button" className={btn} aria-label={t('agent:find.next')} disabled={!count} onClick={()=>move(1)}><CaretDown size={14}/></button>
      <button type="button" className={btn} aria-label={t('agent:find.close')} onClick={close}><X size={14}/></button>
    </div>
  </div>
}
