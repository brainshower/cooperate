import { HeaderIconButton } from '../panelHeader/HeaderIconButton'
import { MagnifyingGlass } from '@phosphor-icons/react'
import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { TitleControlPopup } from '../panelHeader/TitleControlPopup'
import { titleControlAnchor } from '../panelHeader/titleControlAnchor'
import { Trans } from 'react-i18next'
import { useT } from '../i18n'
export interface SearchRecord { id: string; title: string; context: string; archived?: boolean; refusal?: string }
export function searchTitles(records: SearchRecord[], query: string) { return query.trim() ? records.filter(record => record.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())) : [] }
function Magnifier() { return <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="var(--text-muted)" strokeWidth="1.5" className="shrink-0"><circle cx="7" cy="7" r="4.6" /><path d="M10.5 10.5L14 14" /></svg> }
export default function SearchField({ records, onReveal, open, onOpen, onClose, inputRef, queryValue, onQueryChange, accent = 'var(--panel-kanban)', resultVariant = 'search', onShowArchived, header = false, titleStrip = false }: { records: SearchRecord[]; onReveal: (id: string) => void; open: boolean; onOpen: () => void; onClose: () => void; inputRef?: RefObject<HTMLInputElement>; queryValue?: string; onQueryChange?: (query: string) => void; accent?: string; resultVariant?: 'search' | 'related'; onShowArchived?: () => void; header?: boolean; titleStrip?: boolean }) {
  const t = useT()
  const trigger = useRef<HTMLButtonElement>(null)
  const fallbackInput = useRef<HTMLInputElement>(null)
  const field = inputRef ?? fallbackInput
  const [localQuery, setLocalQuery] = useState('')
  const query = queryValue ?? localQuery
  const setQuery = onQueryChange ?? setLocalQuery
  const [highlight, setHighlight] = useState(0)
  const [showArchived, setShowArchived] = useState(false)
  const matches = searchTitles(records, query), live = matches.filter(record => showArchived || !record.archived)
  useEffect(() => { if (open) field.current?.focus() }, [open, field])
  function titleMatch(title: string) { const needle = query.trim().toLocaleLowerCase(); if (!needle) return title; const parts = []; let start = 0; let index = title.toLocaleLowerCase().indexOf(needle); while (index >= 0) { parts.push(title.slice(start, index), <mark key={index} className="rounded-[2px] text-primary" style={{ background: `color-mix(in srgb, ${accent} 16%, transparent)` }}>{title.slice(index, index + needle.length)}</mark>); start = index + needle.length; index = title.toLocaleLowerCase().indexOf(needle, start) } parts.push(title.slice(start)); return parts }
  const controls = <div data-title-menu-ignore>
    <label style={{ '--search-accent': accent } as CSSProperties} className={open ? `${header ? `absolute right-0 ${titleStrip ? 'top-0' : 'top-[26px]'} z-40 w-[var(--title-popup-field,220px)]` : ''} flex h-[26px] items-center gap-[7px] rounded-[6px] border border-transparent bg-surface-0 px-[9px] focus-within:border-[var(--search-accent)]` : 'hidden'}><Magnifier /><input ref={field} aria-label={t('boards:shared.searchField.label')} placeholder={t('boards:shared.searchField.placeholder')} value={query} className="min-w-0 w-full bg-transparent text-[11.5px] text-primary outline-none" style={{ caretColor: accent }} onFocus={onOpen} onBlur={event => { if (!query.trim() && !event.currentTarget.parentElement?.parentElement?.contains(event.relatedTarget as Node)) onClose() }} onChange={event => { setQuery(event.target.value); setHighlight(0); setShowArchived(false); onOpen() }} onKeyDown={event => {
      if (titleStrip && event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
        if (trigger.current) titleControlAnchor(trigger.current).focus()
        return
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); event.stopPropagation(); setHighlight(value => Math.max(0, Math.min(live.length - 1, value + (event.key === 'ArrowDown' ? 1 : -1)))) }
      if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); if (live[highlight] && !live[highlight].refusal) { onReveal(live[highlight].id); onClose() } }
    }} /></label>
    {open && query && <div role="listbox" aria-label={t('boards:shared.searchField.results')} style={header ? { top: titleStrip ? 26 : 52, width: 'var(--title-popup-width, 280px)', left: 'auto' } : undefined} className="absolute left-0 right-0 top-full z-30 flex flex-col gap-[2px] border-b border-subtle bg-surface-1 p-[7px]">{live.map((record, index) => <button key={record.id} role="option" disabled={!!record.refusal} aria-selected={index === highlight} className={`block w-full border text-left hover:bg-surface-3 ${resultVariant === 'related' ? 'rounded-[5px] px-[8px] py-[6px]' : 'rounded-[6px] px-[9px] py-[7px]'} ${record.refusal ? 'opacity-[0.55]' : ''} ${index === highlight ? 'bg-surface-3 border-[var(--focus-blue)]' : 'border-transparent'}`} onMouseEnter={() => setHighlight(index)} onClick={() => { onReveal(record.id); onClose() }}><span className="block text-[11.5px] leading-[1.35] text-secondary">{titleMatch(record.title)}</span><span className="text-[9.5px] text-muted">{record.context}</span>{record.refusal && <span className="block text-[9.5px] text-muted">{record.refusal}</span>}</button>)}{!live.length && <p className="px-[9px] py-[7px] text-[11px] text-muted">{t('boards:shared.searchField.noMatches')}</p>}{matches.some(record => record.archived) && !showArchived && <p className="px-[9px] pb-[3px] pt-[7px] text-[9.5px] text-muted"><Trans ns="boards" i18nKey="shared.searchField.archivedMatch" count={matches.filter(record => record.archived).length} components={{ show: <button style={{ color: accent }} onClick={() => { setShowArchived(true); onShowArchived?.() }} /> }} /></p>}</div>}
  </div>
  return <div className={`relative min-w-0 ${open && !header ? 'flex-1' : 'shrink-0'}`}>
    {header ? <HeaderIconButton ref={trigger} data-title-command label={t('boards:shared.searchField.label')} aria-pressed={open} onClick={open ? onClose : onOpen}><MagnifyingGlass size={13} /></HeaderIconButton> : !open && <button aria-label={t('boards:shared.searchField.label')} className="flex items-center" onClick={onOpen}><Magnifier /></button>}
    {titleStrip && open ? <TitleControlPopup trigger={trigger} width={280} fitPanel>{controls}</TitleControlPopup> : controls}
  </div>
}
