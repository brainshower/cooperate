import { useEffect, useRef } from 'react'
import { PencilSimple } from '@phosphor-icons/react'
import { cleanDescription, DESCRIPTION_MAX } from '../../shared/descriptions'
import { Tooltip } from '../ui/Tooltip'
import { useT } from '../i18n'

/** Phase 12.2 R5 / DGAP-001: a board or map description, inline on the panel
 *  header line after the name as a muted `· description`. It returns inline
 *  flex children only; the header owns the row and the `description-row`
 *  class that reveals the pencil on hover or focus-within.
 *
 *  Nothing renders at rest when there is no description, except the hover-only
 *  pencil for an editor. Clicking the text or the pencil opens an input in the
 *  same place: Enter or blur saves, Escape cancels, an empty value clears.
 *
 *  `gapped` is for a parent whose flex gap already sits before the separator
 *  (the map breadcrumb's 6px), so the separator pads only its right side. */
export default function InlineDescription({ description, editable, editing, accent, gapped = false, onEdit, onCancel, onSave }: {
  description?: string; editable: boolean; editing: boolean; accent: string; gapped?: boolean
  onEdit: () => void; onCancel: () => void; onSave: (description: string) => void
}) {
  const t = useT()
  const input = useRef<HTMLInputElement>(null)
  const done = useRef(false)
  useEffect(() => { if (editing) { done.current = false; input.current?.focus(); input.current?.select() } }, [editing])
  const separator = <span data-description-separator aria-hidden="true" className={`shrink-0 text-[11.5px] text-muted opacity-70 ${gapped ? 'pr-[6px]' : 'px-[6px]'}`}>·</span>
  if (editing && editable) {
    const finish = (save: boolean) => {
      if (done.current) return
      done.current = true
      const next = cleanDescription(input.current?.value) ?? ''
      if (save && next !== (description ?? '')) onSave(next)
      else onCancel()
    }
    return <span data-description-editor className="flex min-w-[160px] flex-1 items-center">
      {separator}
      <input ref={input} aria-label={t('boards:shared.inlineDescription.label')} defaultValue={description ?? ''} maxLength={DESCRIPTION_MAX} placeholder={t('boards:shared.inlineDescription.placeholder')}
        className="min-w-0 flex-1 rounded-[4px] border border-subtle bg-surface-1 px-[5px] py-[2px] text-[11.5px] leading-[1.4] text-primary outline-none placeholder:text-muted" style={{ caretColor: accent }}
        onKeyDown={event => {
          event.stopPropagation()
          if (event.key === 'Enter') { event.preventDefault(); finish(true) }
          else if (event.key === 'Escape') { event.preventDefault(); finish(false) }
        }}
        onBlur={() => finish(true)} />
    </span>
  }
  const label = description ? t('boards:shared.inlineDescription.edit') : t('boards:shared.inlineDescription.add')
  return <>
    {description && <span data-description className="flex min-w-0 shrink items-center overflow-hidden group-data-[narrow=true]/panel-header:flex-[1_1_0%] whitespace-nowrap text-[11.5px] text-muted">
      {separator}
      <Tooltip label={description} wrap>
        {editable
          ? <span data-description-text role="button" tabIndex={0} className="min-w-0 cursor-text truncate" onClick={event => { event.stopPropagation(); onEdit() }}
            onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); onEdit() } }}>{description}</span>
          : <span data-description-text className="min-w-0 truncate">{description}</span>}
      </Tooltip>
    </span>}
    {editable && <Tooltip label={label}>
      <button type="button" aria-label={label} className="description-pencil flex shrink-0 items-center text-muted" onClick={event => { event.stopPropagation(); onEdit() }}>
        <PencilSimple size={12} />
      </button>
    </Tooltip>}
  </>
}
