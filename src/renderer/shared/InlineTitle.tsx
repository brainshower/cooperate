import { Tooltip } from '../ui/Tooltip'
import { PencilSimple } from '@phosphor-icons/react'
import { useEffect, useRef, type MouseEvent } from 'react'
import { useT } from '../i18n'

// Opening a full-width detail pane on the first click would swallow the second.
export function useFaceClick(onOpen: () => void) {
  const pending = useRef<() => void>()
  useEffect(() => () => pending.current?.(), [])
  return (event: MouseEvent) => {
    pending.current?.()
    if (event.detail === 0) return onOpen()
    if (event.detail !== 1) return
    const cancel = () => {
      clearTimeout(timer)
      pending.current = undefined
      document.removeEventListener('pointerdown', cancel, true)
      document.removeEventListener('keydown', cancel, true)
    }
    document.addEventListener('pointerdown', cancel, true)
    document.addEventListener('keydown', cancel, true)
    pending.current = cancel
    const timer = setTimeout(() => { cancel(); onOpen() }, 350)
  }
}

export function EditButton({ label, onEdit, hover = false }: {
  label: string; onEdit: () => void; hover?: boolean
}) {
  return <Tooltip label={label}><button type="button" aria-label={label}
    className={`flex size-[18px] shrink-0 items-center justify-center rounded text-muted hover:bg-surface-3 hover:text-primary ${hover ? 'ml-auto opacity-0 group-hover:opacity-100 focus:opacity-100' : ''}`}
    onDoubleClick={event => event.stopPropagation()}
    onClick={event => { event.stopPropagation(); onEdit() }}>
    <PencilSimple size={12} />
  </button></Tooltip>
}

export default function InlineTitle({ title, node = false, className, editing, setEditing, onCommit }: {
  title: string; node?: boolean; className: string; editing: boolean
  setEditing: (editing: boolean) => void; onCommit?: (value: string) => void
}) {
  const t = useT()
  const label = t('boards:shared.editTitle')
  const cancelled = useRef(false)
  if (editing && onCommit) return <input autoFocus aria-label={label} defaultValue={title}
    className="min-w-0 flex-1 rounded border border-[var(--focus-blue)] bg-surface-1 px-1 text-[12px] text-primary outline-none"
    onFocus={event => { cancelled.current = false; event.currentTarget.select() }}
    onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
    onContextMenu={event => event.stopPropagation()}
    onKeyDown={event => {
      event.stopPropagation()
      if (event.nativeEvent.isComposing) return
      if (event.key === 'Escape' || event.key === 'Enter') {
        event.preventDefault()
        cancelled.current = event.key === 'Escape'
        event.currentTarget.blur()
      }
    }}
    onBlur={event => {
      const value = node ? event.currentTarget.value : event.currentTarget.value.trim()
      setEditing(false)
      if (!cancelled.current && (node || value) && value !== title) onCommit(value)
    }} />
  return <div className="flex min-w-0 flex-1 items-start gap-1">
    <span data-node-title={node || undefined} data-card-title={!node || undefined} className={className}
      onDoubleClick={event => {
        if (!onCommit) return
        event.stopPropagation()
        setEditing(true)
      }} data-testid={node ? "node-title" : undefined}>{node ? title || t('boards:map.untitledNode') : title}</span>
    {onCommit && <EditButton hover label={label} onEdit={() => setEditing(true)} />}
  </div>
}
