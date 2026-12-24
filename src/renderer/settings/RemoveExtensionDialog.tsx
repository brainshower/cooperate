// The Remove… confirmation of Settings → Extensions (Extensions REQ-048.4,
// Build Spec C-17): says what stops and what stays before anything is removed.
import { joinWords } from '../../shared/extensionDeclaration'
import type { ExtensionView } from '../../shared/extensionData'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { useT } from '../i18n'

export function RemoveExtensionDialog({ extension, onCancel, onRemove }: { extension: ExtensionView; onCancel: () => void; onRemove: () => void }) {
  const t = useT()
  const name = extension.name
  const items = joinWords(extension.itemKinds.map(kind => kind.plural).filter(Boolean))
  const records = joinWords(extension.recordKinds.map(kind => kind.plural).filter(Boolean))
  // Only an extension that declares no kinds at all saved nothing of its own. One with item kinds and no record kinds
  // (a dashboard) or the reverse is told about what it does save.
  const body = items && records ? t('settings:extensions.removeDialog.body', { items, records })
    : items || records ? t('settings:extensions.removeDialog.bodyOneGroup', { saved: items || records })
      : t('settings:extensions.removeDialog.bodyNoKinds')
  return <ConfirmDialog title={t('settings:extensions.removeDialog.title', { name })} confirmLabel={t('settings:extensions.removeDialog.confirm')} onCancel={onCancel} onConfirm={onRemove}>
    <p data-remove-extension-body>{body}</p>
    {(items || records) && <p className="mt-2.5">{t('settings:extensions.removeDialog.again', { name })}</p>}
  </ConfirmDialog>
}
