// One installed extension in Settings → Extensions (Build Spec C-16): its icon,
// name and version, what it can reach in one sentence, Edit, Export…, Remove…, and when
// agents should use it. Edit turns the entry into its form in place (C-19).
import { UploadSimple } from '@phosphor-icons/react'
import { useEffect, useRef, useState } from 'react'
import { accessSummary } from '../../shared/extensionDeclaration'
import type { ExtensionView } from '../../shared/extensionData'
import { ExtensionIcon } from '../extensions/extensionIcon'
import { useT } from '../i18n'
import { ExtensionEditForm } from './ExtensionEditForm'
import { extensionEntryId } from './extensionEntryFocus'

export const EXTENSION_BUTTON = 'inline-flex h-[29px] shrink-0 items-center rounded-[7px] border border-strong bg-transparent px-[12px] py-[6px] text-[12px] hover:bg-surface-2 focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]'

export function ExtensionEntry({ extension, onRemove, onExport, busy }: { extension: ExtensionView; onRemove: () => void; onExport?: (button: HTMLButtonElement) => void; busy?: boolean }) {
  const t = useT()
  const [editing, setEditing] = useState(false)
  const edit = useRef<HTMLButtonElement>(null)
  // Save or Cancel hands the focus back to Edit.
  const wasEditing = useRef(false)
  useEffect(() => {
    if (wasEditing.current && !editing) edit.current?.focus()
    wasEditing.current = editing
  }, [editing])
  if (editing) return <ExtensionEditForm extension={extension} onClose={() => setEditing(false)} />
  const access = accessSummary(extension.access)
  return <article id={extensionEntryId(extension.id)} data-extension-entry={extension.id} data-testid="extension-card"
    className="flex flex-col gap-[12px] rounded-[10px] border border-strong bg-surface-1 p-[16px]">
    <div className="flex items-center gap-[12px]">
      <span data-extension-entry-tile className="grid h-[32px] w-[32px] shrink-0 place-items-center rounded-[8px] bg-surface-3">
        <ExtensionIcon name={extension.icon} size={18} />
      </span>
      <div className="min-w-0 flex-1">
        <span data-extension-entry-name className="text-[13.5px] font-semibold text-primary">{extension.name}</span>{' '}
        <span data-extension-entry-version className="text-[11.5px] text-[var(--text-muted)]">{t('settings:extensions.version', { version: extension.version })}</span>
        {access && <p data-extension-entry-access className="m-0 text-[12px] leading-[18px] text-secondary">{access}</p>}
      </div>
    </div>
    {extension.whenToUse && <div data-extension-entry-when>
      <span className="mb-[5px] block text-[12px] font-semibold text-primary">{t('settings:extensions.whenToUse')}</span>
      <p className="m-0 text-[12.5px] leading-[18.75px] text-primary">{extension.whenToUse}</p>
    </div>}
    <div className="flex flex-wrap items-center gap-[12px]">
      <button ref={edit} type="button" data-extension-entry-edit onClick={() => setEditing(true)} className={`${EXTENSION_BUTTON} text-primary`}>
        {t('settings:extensions.edit.open')}
      </button>
      {onExport && extension.origin === 'agent' && <button type="button" disabled={busy} data-testid="extension-export"
        onClick={event => onExport(event.currentTarget)} className={`${EXTENSION_BUTTON} gap-1.5 text-primary`}>
        <UploadSimple size={14} />{t('settings:extensions.transfer.export')}
      </button>}
      <button type="button" data-extension-entry-remove onClick={onRemove} className={`${EXTENSION_BUTTON} ml-auto text-[var(--status-failed)]`}>
        {t('settings:extensions.remove')}
      </button>
    </div>
  </article>
}
