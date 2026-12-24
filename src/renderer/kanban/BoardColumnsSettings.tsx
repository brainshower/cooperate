import { useEffect, useRef, useState } from 'react'
import type { BoardOperationRequest, BoardSnapshot } from '../../shared/boards'
import { sheetInput } from '../panelHeader/SettingsSheet'
import { useT } from '../i18n'
export function BoardColumnsSettings({ snapshot, writable, onAction }: { snapshot: BoardSnapshot; writable: boolean; onAction: (request: Omit<BoardOperationRequest, 'workspaceId'>) => Promise<unknown> }) {
  const t = useT()
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  const board = snapshot.board
  const original = [...board.columns].sort((a, b) => a.order - b.order).map(column => column.id)
  const [draft, setDraft] = useState<string[] | null>(null)
  const [dragged, setDragged] = useState<string | null>(null)
  const [landing, setLanding] = useState<string | number | null>(null)
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const ghost = useRef<HTMLElement | null>(null)
  useEffect(() => () => { ghost.current?.remove() }, [])
  const order = draft ?? original
  const dirty = order.join('\0') !== original.join('\0')
  function move(id: string, to: number) {
    const next = order.filter(value => value !== id)
    next.splice(Math.max(0, Math.min(next.length, to)), 0, id)
    setDraft(next)
  }
  async function save() {
    if (savingRef.current) return
    savingRef.current = true
    setSaving(true); setError('')
    try {
      if (order.length !== original.length || order.some(id => !original.includes(id))) throw new Error(t('boards:board.columnsSettings.changedWhileReordering'))
      await onAction({ operation: 'columnReorder', args: { board: board.id, columns: order } })
      setDraft(null)
    } catch (reason) { setError(String(reason)) } finally { savingRef.current = false; setSaving(false) }
  }
  async function action(request: Omit<BoardOperationRequest, 'workspaceId'>) {
    try { setError(''); await onAction(request) } catch (reason) { setError(String(reason)) }
  }
  return <div>
    {order.map(id => board.columns.find(column => column.id === id)).filter((column): column is typeof board.columns[number] => !!column).map(column => {
      const count = (snapshot.columns.find(entry => entry.column.id === column.id)?.cards.length ?? 0) + snapshot.archived.filter(card => card.status === column.id).length
      return <div key={column.id} data-column-row={column.id} tabIndex={writable ? 0 : undefined}
        onKeyDown={event => { if (writable && event.altKey && ['ArrowUp', 'ArrowDown'].includes(event.key)) { event.preventDefault(); event.stopPropagation(); move(column.id, order.indexOf(column.id) + (event.key === 'ArrowUp' ? -1 : 1)) } }}
        onDragOver={event => { if (dragged) { event.preventDefault(); setLanding(column.id) } }}
        onDrop={event => { if (dragged) { event.preventDefault(); event.stopPropagation(); move(dragged, order.indexOf(column.id) - (order.indexOf(dragged) < order.indexOf(column.id) ? 1 : 0)); setDragged(null); setLanding(null) } }}
        style={{ opacity: dragged === column.id ? .35 : undefined, background: dirty && original.indexOf(column.id) !== order.indexOf(column.id) ? 'color-mix(in srgb, var(--panel-kanban) 10%, transparent)' : undefined }} className="group relative flex h-[28px] items-center gap-2 rounded-[6px] px-[6px] text-[11.5px] hover:bg-surface-3 focus-visible:!bg-surface-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--border-focus)] focus-visible:outline-offset-1">
        {landing === column.id && <div data-column-drop-indicator className="pointer-events-none absolute inset-x-[6px] top-0 h-[2px] rounded-[1px] bg-[var(--panel-kanban)]" />}
        {writable && <button draggable aria-label={t('boards:board.columnsSettings.reorder', { column: column.name })} className="w-[10px] cursor-grab text-[10px] tracking-[-1px] text-muted" onDragStart={event => {
          event.stopPropagation(); setDragged(column.id)
          event.dataTransfer.setData('text/plain', column.id); event.dataTransfer.effectAllowed = 'move'
          const row = event.currentTarget.parentElement!
          const preview = document.createElement('div')
          preview.dataset.columnDragPreview = ''
          Object.assign(preview.style, { position: 'fixed', top: '-1000px', padding: '24px' })
          const lifted = row.cloneNode(true) as HTMLElement
          // Chromium drops a drag-image root's transform. A padded wrapper
          // captures the tilted child and its shadow without clipping them.
          Object.assign(lifted.style, { width: `${row.clientWidth}px`, color: 'var(--text-primary)', background: 'var(--surface-4)', border: '1px solid var(--border-strong)', boxShadow: '0 8px 20px var(--shadow-node)', transform: 'rotate(-1.5deg)', opacity: '.95' })
          preview.append(lifted)
          document.body.append(preview); ghost.current = preview; event.dataTransfer.setDragImage(preview, 34, 38)
          // eslint-disable-next-line i18next/no-literal-string -- drag handle glyph
        }} onDragEnd={() => { setDragged(null); setLanding(null); ghost.current?.remove(); ghost.current = null }}>⋮⋮</button>}
        {editing === column.id ? <input autoFocus aria-label={t('boards:board.columnsSettings.name', { column: column.name })} className={sheetInput} defaultValue={column.name} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }} onBlur={event => { const next = event.target.value.trim(); setEditing(null); if (next && next !== column.name) void action({ operation: 'columnRename', args: { board: board.id, column: column.id, name: next } }) }} /> : writable ? <button aria-label={t('boards:board.columnsSettings.name', { column: column.name })} onClick={() => setEditing(column.id)}>{column.name}</button> : <span>{column.name}</span>}
        <span className="ml-auto text-[10.5px] text-muted">{count}</span>
        {writable && !count && board.columns.length > 1 && <button aria-label={t('boards:board.columnsSettings.remove', { column: column.name })} className="opacity-0 group-hover:opacity-100 focus:opacity-100" onClick={() => { void action({ operation: 'columnRemove', args: { board: board.id, column: column.id } }) }}>×</button>}
      </div>
    })}
    {writable && dragged && <div data-column-drop-end className="relative h-[8px]" onDragOver={event => { event.preventDefault(); setLanding(-1) }} onDrop={event => { event.preventDefault(); event.stopPropagation(); move(dragged, order.length - 1); setDragged(null); setLanding(null) }}>
      {landing === -1 && <div data-column-drop-indicator className="pointer-events-none absolute inset-x-[6px] top-0 h-[2px] rounded-[1px] bg-[var(--panel-kanban)]" />}
    </div>}
    {writable && (adding ? <form onSubmit={event => { event.preventDefault(); if (name.trim()) { void action({ operation: 'columnAdd', args: { board: board.id, name: name.trim() } }); setAdding(false); setName('') } }}><input autoFocus aria-label={t('boards:board.columnsSettings.newName')} className={sheetInput} value={name} onChange={event => setName(event.target.value)} /><button disabled={!name.trim()}>{t('boards:board.columnsSettings.add')}</button></form> : <button className="h-[28px] text-[11.5px] text-muted" onClick={() => setAdding(true)}>{t('boards:board.columnsSettings.addButton')}</button>)}
    {writable && dirty && <div className="mt-2 flex justify-end gap-2 text-[11px]"><button className="h-[24px] rounded border border-subtle px-2 text-secondary" onClick={() => { setDraft(null); setError('') }}>{t('boards:board.columnsSettings.cancel')}</button><button disabled={saving} className="h-[24px] rounded bg-[var(--panel-kanban)] px-2 font-semibold text-[var(--text-on-accent)]" onClick={() => { void save() }}>{t('boards:board.columnsSettings.saveOrder')}</button></div>}
    {error && <p role="alert" className="text-[10.5px] text-[var(--status-failed)]">{error}</p>}
  </div>
}
