import { useRef, useState } from 'react'
import { HeaderTextButton } from '../panelHeader/HeaderTextButton'
import { TitleControlPopup } from '../panelHeader/TitleControlPopup'
import { useT } from '../i18n'
import InlineDescription from './InlineDescription'

export function DescriptionControl({ description, editable, accent, onSave }: {
  description?: string
  editable: boolean
  accent: string
  onSave: (description: string) => void
}) {
  const t = useT()
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLSpanElement>(null)
  const close = () => setOpen(false)
  if (!description && !editable) return null
  const label = t('boards:shared.inlineDescription.label')
  const action = description ? t('boards:shared.inlineDescription.edit') : t('boards:shared.inlineDescription.add')
  return <span ref={trigger} className="relative">
    <HeaderTextButton aria-expanded={open} onClick={() => setOpen(true)}>{editable ? action : label}</HeaderTextButton>
    {open && <TitleControlPopup trigger={trigger} width={280} fitPanel>
      <div data-title-menu-ignore role="dialog" aria-label={label} className="description-row flex w-[var(--title-popup-width,280px)] flex-col gap-2 rounded-[8px] border border-strong bg-surface-2 p-3 shadow-lg"
        onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); close() } }}>
        {editable
          ? <InlineDescription description={description} editable editing accent={accent} onEdit={() => {}} onCancel={close} onSave={value => { close(); onSave(value) }} />
          : <p className="whitespace-normal break-words text-[11.5px] text-secondary">{description}</p>}
        {!editable && <HeaderTextButton onClick={close}>{t('boards:shared.inlineDescription.close')}</HeaderTextButton>}
      </div>
    </TitleControlPopup>}
  </span>
}
