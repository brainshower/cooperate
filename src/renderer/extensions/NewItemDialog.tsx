// New <kind>… (Build Spec C-23, REQ-051.5): the dialog every create menu opens
// for an extension's item. The Rename dialog's frame, with the extension's icon
// beside the title and a "Name" field, focused. Enter creates, Escape cancels,
// and Create stays disabled while the name is blank.
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { useHostWindow } from '../lib/hostWindow'
import { Modal, btn, inputCls } from '../ui/Modal'
import { useT } from '../i18n'
import { ExtensionIcon } from './extensionIcon'

/** The ConfirmDialog frame: one strong edge, no outer ring. */
const SURFACE = 'rounded-xl bg-surface-1 border border-strong shadow-[0_24px_64px_-12px_var(--shadow-node)]'

export function NewItemDialog({ kindLabel, icon, onCancel, onCreate }: {
  /** The kind in the extension's words ("board"). */
  kindLabel: string
  icon: string | null
  onCancel: () => void
  onCreate: (name: string) => void
}) {
  const t = useT()
  const titleId = useId()
  const fieldId = useId()
  const { doc } = useHostWindow()
  const [value, setValue] = useState('')
  const field = useRef<HTMLInputElement>(null)
  const blank = !value.trim()
  useLayoutEffect(() => { field.current?.focus() }, [])
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); onCancel() } }
    doc.addEventListener('keydown', key, true)
    return () => doc.removeEventListener('keydown', key, true)
  }, [doc, onCancel])
  return <Modal ariaLabelledBy={titleId} onClose={onCancel} width={460} zClassName="z-[100010]" bodyClassName="p-6" surfaceClassName={SURFACE} closeOnEscape={false}>
    <form data-extension-new-dialog onSubmit={event => { event.preventDefault(); if (!blank) onCreate(value.trim()) }}>
      <h3 id={titleId} className="mb-3.5 flex items-center gap-2.5 text-base font-semibold text-primary">
        <ExtensionIcon name={icon} size={16} />
        <span className="min-w-0 truncate">{t('extensions:dialogs.new.title', { kind: kindLabel })}</span>
      </h3>
      <label htmlFor={fieldId} className="mb-1.5 block text-[12px] font-semibold text-primary">{t('extensions:dialogs.new.field')}</label>
      <input ref={field} id={fieldId} data-extension-new-field value={value} maxLength={200}
        onChange={event => setValue(event.currentTarget.value)} className={inputCls} />
      <div className="mt-5 flex justify-end gap-2.5">
        <button type="button" className={btn.secondary} onClick={onCancel}>{t('common:actions.cancel')}</button>
        <button type="submit" className={btn.primary} disabled={blank}>{t('extensions:dialogs.new.confirm')}</button>
      </div>
    </form>
  </Modal>
}
