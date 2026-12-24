import { useId, useState } from 'react'
import type { ExtensionItemView, ItemSourceRow } from '../../../shared/extensionData'
import { useT } from '../../i18n'
import { ConfirmDialog } from '../../ui/ConfirmDialog'
import { Modal, btn } from '../../ui/Modal'
import { ExtensionIcon } from '../extensionIcon'
import { McpSourceRow } from './McpSourceRow'
import { SourceRow } from './SourceRow'
import { disconnectText } from './disconnectText'
import { disconnectSource } from './sourceActions'

export function DataSourcesDialog({ workspaceId, item, extensionName, icon, onClose }: {
  workspaceId: string; item: ExtensionItemView; extensionName: string; icon?: string | null; onClose(): void
}) {
  const t = useT(), titleId = useId()
  const [confirm, setConfirm] = useState<ItemSourceRow>(), [error, setError] = useState<string>()
  const words = confirm && disconnectText(item.name, confirm)
  const target = { workspaceId, itemId: item.id }
  const disconnect = async (row: ItemSourceRow) => {
    setConfirm(undefined)
    setError(await disconnectSource(target, row.id))
  }
  return <>
    <Modal onClose={onClose} ariaLabelledBy={titleId} width={560} closeOnEscape={!confirm} bodyClassName="p-6 overflow-y-auto" surfaceClassName="rounded-xl bg-surface-1 border border-strong shadow-[0_24px_64px_-12px_var(--shadow-node)]">
      <div data-source-dialog>
        <h3 id={titleId} className="mb-4 flex items-center gap-[10px] text-base font-semibold text-primary"><ExtensionIcon name={icon} size={18}/>{t('extensions:sources.title', { item: item.name })}</h3>
        <div className="flex flex-col gap-4">{item.sourceRows?.map(row => row.kind === 'mcp' ? <McpSourceRow key={row.id} row={row} target={target} extensionName={extensionName} onDisconnect={setConfirm}/> : <SourceRow key={row.id} row={row} target={target}
          itemName={item.name} extensionName={extensionName} onDisconnect={setConfirm} />)}</div>
        {error && <p role="alert">{error}</p>}
        <div className="mt-5 flex justify-end"><button className={btn.primary} onClick={onClose}>{t('extensions:sources.done')}</button></div>
      </div>
    </Modal>
    {confirm && words && <ConfirmDialog title={words.title} confirmLabel={t('extensions:sources.confirm')}
      onCancel={() => setConfirm(undefined)} onConfirm={() => void disconnect(confirm)}>
      {words.body}
    </ConfirmDialog>}
  </>
}
