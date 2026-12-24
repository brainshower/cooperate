import { FOCUS_RING } from '../header/focusRing'
import {useState} from 'react'
import {CaretDown, Check, Hand} from '@phosphor-icons/react'
import {useT} from '../../../renderer/i18n'

export interface Entry {
  readOnly?:boolean
  alone?:boolean
  id:string
  title:string
  status:'working'|'asking'|'done'
}
export function paneEdge(status?:Entry['status']) {
  if(status==='asking') return 'inset 3px 0 0 var(--status-needs-input)'
  if(status==='working') return 'inset 3px 0 0 var(--status-working)'
}
function Mark({status}:{status:Entry['status']}) {
  if(status==='asking') return <Hand size={15} style={{color:'var(--status-needs-input)',filter:'drop-shadow(0 0 5px color-mix(in srgb,var(--status-needs-input) 80%,transparent))'}}/>
  if(status==='working') return <span className="size-2 rounded-full" style={{background:'var(--status-working)',boxShadow:'0 0 0 4px rgb(var(--agent-rgb) / .18)'}}/>
  return <Check size={14} className="text-muted"/>
}
export function QuickChatPicker({entries,selected,onPick}:{entries:Entry[];selected:string;onPick:(id:string)=>void}) {
  const t = useT()
  const [open,setOpen] = useState(false)
  const index = Math.max(0,entries.findIndex(e=>e.id===selected))
  const current = entries[index]
  return <div className="min-w-0 flex-1" onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget)) setOpen(false)}} onKeyDown={e=>{
      const trigger=e.currentTarget.querySelector('button')!
      if(e.key==='Escape') {setOpen(false);trigger.focus()}
      if(e.key!=='ArrowDown' && e.key!=='ArrowUp') return
      e.preventDefault()
      if(!open) {setOpen(true);return}
      const options=Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role=option]'))
      const from=options.findIndex(el=>el===document.activeElement)
      options[((from<0?index:from)+(e.key==='ArrowDown'?1:-1)+options.length)%options.length].focus()
    }}>
    <button data-testid="quick-chat-picker" type="button" aria-haspopup="listbox" aria-expanded={open} onClick={()=>setOpen(!open)}
      className={`${FOCUS_RING} flex h-[34px] w-full items-center gap-2 rounded-lg border border-strong px-2.5 text-primary aria-expanded:bg-surface-3`}>
      <Mark status={current.status}/>
      <span className="flex-1 truncate text-left text-[13.5px] font-medium">{current.title}</span>
      <span className="whitespace-nowrap text-xs text-muted">{t('canvas:attachedChat.position',{index:index+1,total:entries.length})}</span>
      <CaretDown size={12} className="text-muted"/>
    </button>
    {open && <div role="listbox" className="absolute inset-x-3 top-[42px] z-20 max-h-[80%] overflow-auto rounded-[10px] border border-strong bg-surface-2 p-1.5 shadow-[0_16px_40px_var(--shadow-node)]">
      {entries.map(entry=><button key={entry.id} type="button" role="option" aria-selected={entry.id===selected}
        onClick={e=>{onPick(entry.id);setOpen(false);e.currentTarget.closest('[role=listbox]')?.parentElement?.querySelector('button')?.focus()}} className={`${FOCUS_RING} flex w-full items-center gap-2.5 text-primary rounded-[7px] px-2.5 py-2 hover:bg-hover aria-selected:bg-surface-3`}>
        <Mark status={entry.status}/>
        <span className="flex-1 truncate text-left text-[13.5px]">{entry.title}</span>
        <span className="text-xs text-muted" style={entry.status==='asking'?{color:'var(--status-needs-input)'}:undefined}>{t(`canvas:attachedChat.${entry.status}` as const)}</span>
      </button>)}
    </div>}
  </div>
}
