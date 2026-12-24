// The New <kind>… and Open… dialogs of an extension, for the window they were
// asked in. Every create menu (toolbar, right-click, New tab ▸, palette) puts
// its request, with where the menu was used, in the UI store; this shows the
// dialog and opens what the user makes or picks in that place, with focus.
import { useCallback, useEffect } from 'react'
import { isRefusal, type ExtensionItemView } from '../../shared/extensionData'
import { t } from '../../shared/i18n'
import { useUIStore } from '../stores/uiStore'
import { ensureExtensionsStarted, useExtensionView } from '../stores/extensionsStore'
import { showTransientNotice } from '../ui/transientNoticeStore'
import { noticeText } from '../ui/noticeText'
import { NewItemDialog } from './NewItemDialog'
import { OpenItemDialog } from './OpenItemDialog'
import { openExtensionItemAt, type ItemPlace } from './openExtensionItem'

/** Makes the item as the user, then opens it where the menu was used. A refusal
 *  or a failure shows one notice and opens nothing. */
export async function createExtensionItem(request: { workspaceId: string; extensionId: string; kind: string; kindLabel: string; name: string; place: ItemPlace }): Promise<string | null> {
  const { workspaceId, extensionId, kind, name } = request
  let made: unknown = null
  try { made = await window.electronAPI.extensionItemAction({ action: 'new', workspaceId, extensionId, kind, name }) } catch { made = null }
  if (!made || typeof made !== 'object' || isRefusal(made) || typeof (made as ExtensionItemView).id !== 'string') {
    const lead = t('extensions:menu.failed.newLead', { kind: request.kindLabel })
    const what = t('extensions:menu.failed.nothingChanged')
    showTransientNotice({ state: 'error', lead, what, text: noticeText(lead, what) })
    return null
  }
  return openExtensionItemAt(workspaceId, made as ExtensionItemView, request.place)
}

export function ExtensionItemDialogs() {
  const dialog = useUIStore(state => state.extensionItemDialog)
  const setDialog = useUIStore(state => state.setExtensionItemDialog)
  // A joined workspace's extension is its server's (REQ-030 AC12): its kinds, not this computer's.
  const extension = useExtensionView(dialog?.extensionId, dialog?.workspaceId ?? null)
  useEffect(() => { if (dialog) ensureExtensionsStarted() }, [dialog])
  const close = useCallback(() => setDialog(null), [setDialog])
  // The extension was removed (or is not ready) while its dialog was up: nothing to make or list.
  const usable = !!dialog && !!extension && !extension.removed && extension.state === 'ready'
  useEffect(() => { if (dialog && extension && !usable) close() }, [dialog, extension, usable, close])
  const choose = useCallback((item: ExtensionItemView) => {
    if (!dialog) return
    close()
    void openExtensionItemAt(dialog.workspaceId, item, dialog.place)
  }, [dialog, close])
  if (!dialog || !extension || !usable) return null
  if (dialog.type === 'open') return <OpenItemDialog workspaceId={dialog.workspaceId} extension={extension} onClose={close} onChoose={choose} />
  const kindLabel = extension.itemKinds.find(kind => kind.kind === dialog.kind)?.label ?? dialog.kind
  return <NewItemDialog kindLabel={kindLabel} icon={extension.icon} onCancel={close}
    onCreate={name => { close(); void createExtensionItem({ workspaceId: dialog.workspaceId, extensionId: dialog.extensionId, kind: dialog.kind, kindLabel, name, place: dialog.place }) }} />
}
