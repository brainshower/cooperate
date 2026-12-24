// =============================================================================
// ModelPickerDropdown — provider-grouped dropdown for selecting an agent model.
// Searchable, collapsible per provider. Shared by the CateAgentPanel header (with a
// "Manage providers…" footer) and the Settings default-model picker (with a
// "First available" none row). Each call site overrides size via className.
// =============================================================================

import type { ModelOption } from '../../shared/modelOption'
import { useHostWindow } from '../../renderer/lib/hostWindow'
import { modelPaymentLabel } from '../../shared/modelPaymentLabel'
import { useUIStore } from '../../renderer/stores/uiStore'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { MagnifyingGlass, CaretRight, CaretDown, CheckCircle } from '@phosphor-icons/react'
import type { CateAgentModelRef } from '../../shared/types'
import { useT } from '../../renderer/i18n'


const PAYMENT_SEPARATOR=' · '

/** The " · <how it's paid>" end of a label: the computed one when it matches, else the text after the last separator. */
function paymentSuffix(label:string,model?:ModelOption){
  const payment=model?modelPaymentLabel(model):undefined
  if(payment&&label.endsWith(PAYMENT_SEPARATOR+payment)) return PAYMENT_SEPARATOR+payment
  const at=label.lastIndexOf(PAYMENT_SEPARATOR)
  return at>0?label.slice(at):''
}

/** Keep the payment suffix visible when a model name needs to truncate. */
export function ModelLabel({model,fallback,active=false,hidePayment=false}:{model?:ModelOption;fallback:string;active?:boolean;hidePayment?:boolean}){
  const label=model?.label??fallback
  const suffix=paymentSuffix(label,model)
  if(!suffix || hidePayment) return <span className="truncate min-w-0">{suffix ? label.slice(0,-suffix.length) : label}</span>
  return <span className="inline-flex min-w-0 max-w-full items-baseline">
    <span className="truncate min-w-0">{label.slice(0,-suffix.length)}</span>
    <span className={`shrink-0 whitespace-pre text-[12.5px] font-normal ${
      active?'text-secondary':'text-muted group-hover:text-secondary'}`}>{suffix}</span>
  </span>
}

type ModelPickerDropdownProps = {
  models: ModelOption[]
  noneDescription?: string
  selected: CateAgentModelRef | null
  onClose: () => void
  /** Override the container placement + sizing (e.g. `top-full mt-1 left-0
   *  w-[280px] max-h-[360px]`). Carries the vertical anchor too, so a call site
   *  at the bottom of its panel can open upward with `bottom-full mb-1`. */
  className?: string
  style?: CSSProperties
  /** Footer action (renders a "Manage providers…" button when provided). */
  onManage?: () => void
  /** The button that toggles this dropdown. A mousedown on it is not treated as
   *  an outside click, so the trigger's own onClick can toggle the dropdown
   *  closed instead of the outside-handler closing it and the click reopening it. */
  triggerRef?: RefObject<HTMLElement | null>
} & (
  | {
      /** When true, render a top "none" row that calls onPick(null). */
      allowNone: true
      noneLabel: string
      onPick: (m: ModelOption | null) => void
    }
  | {
      allowNone?: false
      noneLabel?: undefined
      onPick: (m: ModelOption) => void
    }
)

export function ModelPickerDropdown({
  models,
  selected,
  onPick,
  onClose,
  className = 'top-full mt-1 left-0 w-[280px] max-h-[360px]',
  style,
  allowNone = false,
  noneLabel,
  noneDescription,
  onManage,
  triggerRef,
}: ModelPickerDropdownProps) {
  const t = useT()
  const {win,doc}=useHostWindow()
  const wrapRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (!wrapRef.current) return
      const target = e.target as Node
      if (wrapRef.current.contains(target)) return
      if (triggerRef?.current?.contains(target)) return
      onClose()
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault();e.stopImmediatePropagation();onClose() }
    }
    // Dismiss after the target's own click handler has run. Closing on
    // mousedown races toggle buttons: mousedown closes, then click reopens.
    doc.addEventListener('click', handler)
    win.addEventListener('keydown', handleKeyDown,true)
    return () => {
      doc.removeEventListener('click', handler)
      win.removeEventListener('keydown', handleKeyDown,true)
    }
  }, [onClose, triggerRef,win,doc])

  const [search, setSearch] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  useEffect(() => { searchRef.current?.focus() }, [])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return models
    return models.filter((m) =>
      m.provider.toLowerCase().includes(q) ||
      m.model.toLowerCase().includes(q) ||
      (m.label?.toLowerCase().includes(q) ?? false),
    )
  }, [models, search])

  const grouped = useMemo(() => {
    const out = new Map<string, ModelOption[]>()
    for (const m of filtered) {
      const arr = out.get(m.provider) ?? []
      arr.push(m)
      out.set(m.provider, arr)
    }
    return Array.from(out.entries())
  }, [filtered])

  // Collapse all providers by default except the one owning the current
  // selection. Searching auto-expands everything so matches are visible.
  const [collapsed, setCollapsed] = useState<Set<string>>(() => {
    const all = new Set<string>()
    for (const m of models) all.add(m.provider)
    if (selected) all.delete(selected.provider)
    return all
  })
  const toggleProvider = (provider: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(provider)) next.delete(provider)
      else next.add(provider)
      return next
    })
  }
  const searching = search.trim().length > 0

  return (
    <div
      ref={wrapRef}
      data-model-picker
      data-browser-occluder
      style={style}
      className={`absolute ${className} flex flex-col rounded-lg border border-strong bg-surface-4/98 backdrop-blur-xl shadow-[0_12px_32px_var(--shadow-node)] z-20`}
    >
      <div className="px-2 py-2 border-b border-strong shrink-0">
        <div className="flex items-center gap-1.5 px-2 py-1 rounded-md bg-surface-0 border border-subtle">
          <MagnifyingGlass size={11} className="text-muted shrink-0" />
          <input
            ref={searchRef}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('agent:modelPicker.search')}
            aria-label={t('agent:modelPicker.search')}
            className="flex-1 bg-transparent text-[11px] text-primary placeholder:text-muted outline-none min-w-0"
          />
        </div>
      </div>
      <div className="flex-1 overflow-y-auto min-h-0">
      {allowNone && models.length > 0 && (
        <button
          onClick={() => (onPick as (m: ModelOption | null) => void)(null)}
          className={`group w-full text-left px-3 py-1.5 text-[12px] flex items-center gap-2 ${
            !selected ? 'bg-hover-strong text-primary' : 'text-muted hover:bg-hover'
          }`}
        >
          <span className="flex-1 min-w-0">
            <span className={noneDescription?"block truncate text-[13.5px]":"block truncate"}>{noneLabel}</span>
            {noneDescription && (
              <span className="block text-[12.5px] text-muted mt-0.5">{noneDescription}</span>
            )}
          </span>
          {!selected && <CheckCircle size={10} weight="fill" className="text-agent-light" />}
        </button>
      )}
      {grouped.length === 0 ? (models.length > 0 &&
        <div className="px-3 py-4 text-[12px] text-muted text-center">
          {t('agent:modelPicker.noMatches')}
        </div>
      ) : (
        grouped.map(([provider, items]) => {
          const isCollapsed = !searching && collapsed.has(provider)
          return (
            <div key={provider}>
              <button
                type="button"
                onClick={() => toggleProvider(provider)}
                className="w-full flex items-center gap-1 px-3 py-1 text-[10px] uppercase tracking-wider text-muted/70 font-semibold sticky top-0 bg-surface-4/98 hover:text-primary"
              >
                {isCollapsed
                  ? <CaretRight size={9} className="shrink-0" />
                  : <CaretDown size={9} className="shrink-0" />}
                <span className="flex-1 text-left">{provider}</span>
                <span className="text-muted/50 normal-case tracking-normal">{items.length}</span>
              </button>
              {!isCollapsed && items.map((m) => {
                const isSelected =
                  selected?.provider === m.provider && selected?.model === m.model
                return (
                  <button
                    key={`${m.provider}:${m.model}`}
                    onClick={() => onPick(m)}
                    className={`group w-full text-left px-3 py-1.5 text-[12px] flex items-center gap-2 ${
                      isSelected ? 'bg-hover-strong text-primary' : 'text-primary hover:bg-hover'
                    }`}
                  >
                    <span className="flex flex-1 min-w-0"><ModelLabel model={m} fallback={m.model} active={isSelected}/></span>
                    {isSelected && <CheckCircle size={10} weight="fill" className="text-agent-light" />}
                  </button>
                )
              })}
            </div>
          )
        })
      )}
      </div>
      {(onManage || models.length === 0) && (
        <div className="border-t border-strong shrink-0">
          <button
            onClick={() => { if (models.length) onManage?.(); else { onClose(); useUIStore.getState().openSettings({screen:'global',section:'connections',anchor:'ai-models'}) } }}
            className="w-full text-left px-3 py-1.5 text-[12px] text-agent-light hover:bg-hover"
          >
            {t(models.length ? 'agent:modelPicker.manage' : 'agent:modelPicker.connect')}
          </button>
        </div>
      )}
    </div>
  )
}


/** Keep Settings and dialog pickers outside their scrolling/clipping ancestors. */
export function AnchoredModelPicker({width,maxHeight=320,...props}:ModelPickerDropdownProps & {triggerRef:RefObject<HTMLElement|null>;width?:number;maxHeight?:number}){
 const {win,doc}=useHostWindow()
 const [position,setPosition]=useState<{left:number;top:number;width:number;maxHeight:number;above:boolean}>()
 useLayoutEffect(()=>{
  const update=()=>{
   const rect=props.triggerRef.current?.getBoundingClientRect();if(!rect)return
   const widthPx=Math.min(width??rect.width,win.innerWidth-16)
   const aboveSpace=rect.top-12,belowSpace=win.innerHeight-rect.bottom-12
   const above=belowSpace<maxHeight&&aboveSpace>belowSpace
   const next={
    left:Math.max(8,Math.min(rect.left,win.innerWidth-widthPx-8)),
    top:above?rect.top-4:rect.bottom+4,
    width:widthPx,
    maxHeight:Math.max(32,Math.min(maxHeight,above?aboveSpace:belowSpace)),
    above,
   }
   setPosition(current=>current&&Object.keys(next).every(key=>current[key as keyof typeof next]===next[key as keyof typeof next])?current:next)
  }
  update();win.addEventListener('resize',update);win.addEventListener('scroll',update,true)
  return()=>{win.removeEventListener('resize',update);win.removeEventListener('scroll',update,true)}
 },[props.triggerRef,width,maxHeight,win])
 return position?createPortal(
  <div data-model-picker-portal className="fixed" style={{
   left:position.left,top:position.top,width:position.width,
   transform:position.above?'translateY(-100%)':undefined,zIndex:100020,
  }}>
   <ModelPickerDropdown {...props} className={props.className??'w-full'}
    style={{...props.style,position:'relative',maxHeight:position.maxHeight}}/>
  </div>,
  doc.body,
 ):null
}
