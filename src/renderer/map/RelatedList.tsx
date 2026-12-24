import { useRef, useState, type HTMLAttributes } from 'react'
import PanelButton from '../shared/PanelButton'
import CloseMark from '../shared/CloseMark'
import { useMapMemoryState, type MapPaneMemory } from './panelMemory'
import type { MapNodeView } from '../../shared/maps'
import SearchField from '../shared/SearchField'
import { foldedAncestorPath, linkRefusal } from './presentation'
import type { MapAction } from './MapView'
import { Trans } from 'react-i18next'
import { useT } from '../i18n'
export default function RelatedList({ node, nodes, writable, archived, onShowArchived, onAction, onReveal, memory, contentMark }: { contentMark?: HTMLAttributes<HTMLDivElement>; memory?: MapPaneMemory; node: MapNodeView; nodes: MapNodeView[]; writable: boolean; archived: boolean; onShowArchived: () => void; onAction: MapAction; onReveal: (id: string) => void }) {
  const t = useT()
  const focusNote = useRef(false)
  function editNote(id: string) { focusNote.current = true; setEditingNote(id) }
  const [picker, updatePicker] = useMapMemoryState(memory?.picker, false)
  const [query, setQuery] = useMapMemoryState(memory?.query, '')
  function setPicker(open: boolean) { updatePicker(open); if (!open) setQuery('') }
  const [notes, setNotes] = useMapMemoryState(memory?.notes, {})
  const [editingNote, setEditingNote] = useState<string | null>(() => node.related.find(link => notes[link.id]?.base === (link.note ?? '') && notes[link.id].value !== (link.note ?? ''))?.id ?? null)
  const [creating, setCreating] = useMapMemoryState<string | null>(memory?.creating, null)
  const [note, setNote] = useMapMemoryState(memory?.note, '')
  const visible = node.related.filter(link => archived || !nodes.find(target => target.id === link.id)?.hidden)
  const archivedCount = node.related.length - visible.length
  return <section aria-label={t('boards:map.related.label')}><div className="flex justify-between"><h3 className="text-[9px] tracking-[0.07em] text-muted">{t('boards:map.related.heading', { count: visible.length })}</h3>{writable && <button aria-label={t('boards:map.related.add')} className="flex items-center gap-[6px] pt-[3px] text-[10.5px]" style={{ color: picker ? 'var(--panel-map)' : 'var(--text-muted)' }} onClick={() => setPicker(!picker)}><span aria-hidden="true" className="text-[11px] leading-none">+</span><span>{t('boards:map.related.add')}</span></button>}</div>
    <div {...contentMark} className="mt-2 flex flex-col gap-[11px]">{visible.map(link => {
      // eslint-disable-next-line i18next/no-literal-string -- operation IDs
      function save(value: string) { if (writable && value !== (link.note ?? '')) onAction({ operation: 'apply', args: { ops: [{ op: 'unlink', a: node.id, b: link.id }, { op: 'link', a: node.id, b: link.id, note: value }] } }); setNotes({ ...notes, [link.id]: { base: value, value } }); setEditingNote(null) }
      return <div key={link.id} data-related-row className={`flex items-start gap-[8px] ${nodes.find(target => target.id === link.id)?.hidden ? 'opacity-40' : ''}`}>
        <svg width="15" height="11" viewBox="0 0 20 12" fill="none" strokeWidth="1.4" stroke="var(--panel-map)" className="mt-[2px] shrink-0" aria-hidden="true"><circle cx="3" cy="6" r="2.1"/><circle cx="17" cy="6" r="2.1"/><path d="M5.5 6h9" strokeDasharray="2 1.9"/></svg>
        <div className="min-w-0 flex-1"><button className="min-w-0 text-left" onClick={() => onReveal(link.id)}><span className="block text-[11px] leading-[1.35]" style={{ color: 'var(--panel-map)' }}>{link.title || t('boards:map.untitledNode')}</span></button>
        {editingNote === link.id ? <input ref={element => { if (element && focusNote.current) { focusNote.current = false; element.focus() } }} aria-label={t('boards:map.related.noteFor', { title: link.title })} placeholder={t('boards:map.related.notePlaceholder')} defaultValue={notes[link.id]?.base === (link.note ?? '') ? notes[link.id].value : link.note ?? ''} onChange={event => setNotes({ ...notes, [link.id]: { base: link.note ?? '', value: event.target.value } })} className="mt-[7px] w-full rounded-[5px] border border-[var(--focus-blue)] bg-surface-2 px-[7px] py-[4px] text-[10px] italic" style={{ caretColor: 'var(--panel-map)' }} onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); event.currentTarget.value = link.note ?? ''; setNotes({ ...notes, [link.id]: { base: link.note ?? '', value: link.note ?? '' } }); setEditingNote(null); event.currentTarget.closest('aside')?.focus() } else if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); save(event.currentTarget.value) } }} onBlur={event => save(event.currentTarget.value)} /> : link.note ? <button type="button" disabled={!writable} aria-label={t('boards:map.related.noteFor', { title: link.title })} className="mt-[7px] block text-left text-[10px] italic leading-[1.5] text-secondary opacity-[0.92]" onClick={() => editNote(link.id)}>{link.note}</button> : writable ? <button type="button" aria-label={t('boards:map.related.noteFor', { title: link.title })} className="mt-[7px] block text-[9.5px] text-muted opacity-70" onClick={() => editNote(link.id)}>{t('boards:map.related.addNote')}</button> : null}
        </div>{writable && <button aria-label={t('boards:map.related.unlink', { title: link.title })} onClick={() => onAction({ operation: 'unlink', args: { a: node.id, b: link.id } })}><CloseMark row size={12} style={{ flex: 'none', marginLeft: 6 }}/></button>}
      </div>
    })}</div>
    {archivedCount > 0 && <p className="text-muted"><Trans ns="boards" i18nKey="map.related.archived" count={archivedCount} components={{ show: <button onClick={onShowArchived} /> }} /></p>}
    {picker && <div onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setPicker(false); event.currentTarget.closest('aside')?.focus() } }}><SearchField accent="var(--panel-map)" resultVariant="related" queryValue={query} onQueryChange={setQuery} records={nodes.map(candidate => ({ id: candidate.id, title: candidate.title, context: foldedAncestorPath(candidate.path), archived: candidate.hidden, refusal: linkRefusal(nodes, node.id, candidate.id) }))} open onOpen={() => {}} onClose={() => setPicker(false)} onReveal={id => { setCreating(id); setNote('') }} /></div>}
    {creating && <form onSubmit={event => { event.preventDefault(); onAction({ operation: 'link', args: { a: node.id, b: creating, note } }); setCreating(null) }}><p className="mb-2 text-[10.5px] text-muted"><Trans ns="boards" i18nKey="map.related.linking" components={{ target: <span style={{ color: 'var(--panel-map)' }}>{nodes.find(target => target.id === creating)?.title}</span> }} /></p><label className="sr-only" htmlFor={`related-note-${node.id}`}>{t('boards:map.related.newNote.label')}</label><input id={`related-note-${node.id}`} placeholder={t('boards:map.related.newNote.placeholder')} autoFocus={!editingNote} aria-label={t('boards:map.related.newNote.label')} value={note} onChange={event => setNote(event.target.value)} onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setCreating(null); setNote(''); event.currentTarget.closest('aside')?.focus() } }} className="w-full rounded-[5px] border border-[var(--focus-blue)] bg-surface-2 px-[7px] py-[4px] text-[10px] italic text-primary outline-none" style={{ caretColor: 'var(--panel-map)' }} /><div className="mt-2 flex justify-end gap-2"><PanelButton variant="secondary" accent="var(--panel-map)" onClick={() => setCreating(null)}>{t('boards:map.related.cancel')}</PanelButton><PanelButton type="submit" accent="var(--panel-map)">{t('boards:map.related.create')}</PanelButton></div></form>}
  </section>
}
