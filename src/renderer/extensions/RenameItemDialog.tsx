// Rename an extension's item (Build Spec C-8, REQ-016.1): the dialog the panel's
// ⋯ menu opens. The field starts with the name, selected; Enter renames, Escape
// cancels, and Rename stays disabled while the field is empty or only spaces.
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { useHostWindow } from '../lib/hostWindow'
import { Modal, btn, inputCls } from '../ui/Modal'
import { useT } from '../i18n'

/** The ConfirmDialog frame: one strong edge, no outer ring. */
const SURFACE = 'rounded-xl bg-surface-1 border border-strong shadow-[0_24px_64px_-12px_var(--shadow-node)]'

export function RenameItemDialog({ name, onCancel, onRename }: { name: string; onCancel: () => void; onRename: (name: string) => void }) {
  const t = useT()
  const titleId = useId()
  const { doc } = useHostWindow()
  const [value, setValue] = useState(name)
  const field = useRef<HTMLInputElement>(null)
  const blank = !value.trim()
  useLayoutEffect(() => { field.current?.focus(); field.current?.select() }, [])
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); onCancel() } }
    doc.addEventListener('keydown', key, true)
    return () => doc.removeEventListener('keydown', key, true)
  }, [doc, onCancel])
  return <Modal ariaLabelledBy={titleId} onClose={onCancel} width={460} zClassName="z-[100010]" bodyClassName="p-6" surfaceClassName={SURFACE} closeOnEscape={false}>
    <form data-extension-rename-dialog onSubmit={event => { event.preventDefault(); if (!blank) onRename(value.trim()) }}>
      <h3 id={titleId} className="mb-2.5 text-base font-semibold text-primary">{t('extensions:dialogs.rename.title')}</h3>
      <input ref={field} data-extension-rename-field aria-label={t('extensions:dialogs.rename.field')} value={value} maxLength={200}
        onChange={event => setValue(event.currentTarget.value)} className={inputCls} />
      <div className="mt-5 flex justify-end gap-2.5">
        <button type="button" className={btn.secondary} onClick={onCancel}>{t('common:actions.cancel')}</button>
        <button type="submit" className={btn.primary} disabled={blank}>{t('extensions:dialogs.rename.confirm')}</button>
      </div>
    </form>
  </Modal>
}
