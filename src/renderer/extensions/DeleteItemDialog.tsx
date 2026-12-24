// Delete… for an extension's item (Build Spec C-9, REQ-017): the shipped
// ConfirmDialog, each part of the text its own paragraph, Cancel focused.
import type { ItemDeleteInfo } from '../../shared/extensionData'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { deleteItemText } from './deleteItemText'

export function DeleteItemDialog({ info, onCancel, onConfirm }: { info: ItemDeleteInfo; onCancel: () => void; onConfirm: () => void }) {
  const text = deleteItemText(info)
  return <ConfirmDialog title={text.title} confirmLabel={text.confirmLabel} onCancel={onCancel} onConfirm={onConfirm}>
    <div data-extension-delete-text className="flex flex-col gap-3">
      <p>{text.counts}</p>
      {text.recovery && <p>{text.recovery}</p>}
      {text.pointing.length > 0 && <p data-extension-delete-pointing>{text.pointing.map(line => <span key={line} className="block">{line}</span>)}</p>}
      <p>{text.archiveHint}</p>
    </div>
  </ConfirmDialog>
}
