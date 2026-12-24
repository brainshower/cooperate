// Editing one installed extension in Settings → Extensions (Extensions REQ-050,
// Build Spec C-19): the entry turns into a form for its icon, its name and when
// agents should use it. Nothing reaches agents or menus until Save; Cancel
// discards. Only what the user changed here is saved, so a field left alone
// keeps following the extension's own versions.
import { useEffect, useId, useRef, useState } from 'react'
import type { ExtensionEdit, ExtensionView } from '../../shared/extensionData'
import { useExtensionsStore } from '../stores/extensionsStore'
import { useT } from '../i18n'
import { IconPickerButton } from './IconPicker'
import { extensionEntryId } from './extensionEntryFocus'

const HELP = 'm-0 text-[11.5px] leading-[16.675px] text-[var(--text-muted)]'
const FIELD = 'box-border w-full rounded-[7px] border border-strong bg-surface-0 text-[12.5px] text-primary outline-none focus:border-focus-blue'
const BUTTON = 'inline-flex h-[31px] items-center rounded-[7px] px-[14px] text-[12.5px] focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]'

export function ExtensionEditForm({ extension, onClose }: { extension: ExtensionView; onClose: () => void }) {
  const t = useT()
  // What the form opened with. The fields are the user's from here on: a replace
  // while editing changes `extension`, never what has been typed.
  const opened = useRef({ name: extension.name, icon: extension.icon, whenToUse: extension.whenToUse })
  const [name, setName] = useState(extension.name)
  const [icon, setIcon] = useState(extension.icon)
  const [whenToUse, setWhenToUse] = useState(extension.whenToUse)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const nameField = useRef<HTMLInputElement>(null)
  const nameId = useId()
  const whenId = useId()
  useEffect(() => { nameField.current?.focus() }, [])

  const blank = !name.trim()
  const save = async () => {
    if (blank || saving) return
    const edit: ExtensionEdit = {}
    if (name.trim() !== opened.current.name) edit.name = name.trim()
    if (icon !== opened.current.icon) edit.icon = icon
    if (whenToUse !== opened.current.whenToUse) edit.whenToUse = whenToUse
    if (Object.keys(edit).length === 0) { onClose(); return }
    setSaving(true)
    setFailed(false)
    const saved = await useExtensionsStore.getState().saveEdit(extension.id, edit).then(result => result.ok, () => false)
    if (saved) { onClose(); return }
    setSaving(false)
    setFailed(true)
  }

  return <form id={extensionEntryId(extension.id)} data-extension-entry={extension.id} data-extension-edit-form noValidate
    onSubmit={event => { event.preventDefault(); void save() }}
    className="flex flex-col gap-[14px] rounded-[10px] border border-strong bg-surface-1 p-[16px]">
    <div className="flex items-center gap-[12px]">
      <IconPickerButton value={icon} onChange={setIcon} />
      <div className="min-w-0 flex-1">
        <label htmlFor={nameId} className="sr-only">{t('settings:extensions.edit.name')}</label>
        <input ref={nameField} id={nameId} type="text" data-extension-edit-name value={name} onChange={event => setName(event.target.value)}
          spellCheck={false} autoComplete="off" className={`${FIELD} h-[34px] px-[10px]`} />
      </div>
    </div>
    <p data-extension-edit-help="name" className={HELP}>{t('settings:extensions.edit.nameHelp')}</p>
    <div>
      <div className="flex items-baseline justify-between gap-[12px]">
        <label htmlFor={whenId} className="mb-[5px] block text-[12px] font-semibold text-primary">{t('settings:extensions.whenToUse')}</label>
        <button type="button" data-extension-edit-own-wording onClick={() => setWhenToUse(extension.declared.whenToUse)}
          className="cursor-pointer border-0 bg-transparent p-0 text-[11.5px] text-[var(--link)] hover:text-primary focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]">
          {t('settings:extensions.edit.ownWording')}
        </button>
      </div>
      {/* Emptied, the field shows the extension's own wording: that is what agents get when a blank one is saved. */}
      <textarea id={whenId} data-extension-edit-when value={whenToUse} onChange={event => setWhenToUse(event.target.value)} placeholder={extension.declared.whenToUse}
        className={`${FIELD} block min-h-[84px] resize-none px-[10px] py-[8px] leading-[18.75px] placeholder:text-[var(--text-muted)]`} style={{ fieldSizing: 'content' } as React.CSSProperties} />
      <p data-extension-edit-help="whenToUse" className={`${HELP} !mt-[5px]`}>{t('settings:extensions.edit.whenToUseHelp', { name: name.trim() || extension.name })}</p>
    </div>
    {failed && <p role="alert" data-extension-edit-failed className="m-0 text-[12px] leading-[18px] text-[var(--status-failed)]">{t('settings:extensions.edit.saveFailed')}</p>}
    <div className="flex justify-end gap-[8px]">
      <button type="button" data-extension-edit-cancel onClick={onClose} className={`${BUTTON} border border-strong bg-transparent text-primary hover:bg-surface-2`}>
        {t('common:actions.cancel')}
      </button>
      <button type="submit" data-extension-edit-save disabled={blank || saving}
        className={`${BUTTON} border-0 bg-primary-fill font-semibold text-inverse hover:bg-primary-fill-hover hover:opacity-90 disabled:cursor-default disabled:opacity-40`}>
        {t('settings:extensions.edit.save')}
      </button>
    </div>
  </form>
}
