import { useState } from 'react'
import type { ItemSourceRow } from '../../../shared/extensionData'
import { useT } from '../../i18n'
import { btn } from '../../ui/Modal'

export function ChangeNotice({ rows, workspaceId, itemId }: { rows: ItemSourceRow[]; workspaceId: string; itemId: string }) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const changed = rows.filter(row => row.outsideChange && row.state === 'connected')
  const names = changed.map(row => row.title)
  if (!names.length) return null
  const refresh = async () => {
    setBusy(true)
    setError('')
    try {
      const reply = await window.electronAPI.extensionItemAction({ action: 'refreshSources', workspaceId, itemId }) as { ok: boolean; message?: string }
      if (!reply.ok) setError(reply.message || t('extensions:sourceChange.failed'))
    } catch { setError(t('extensions:sourceChange.failed')) }
    finally { setBusy(false) }
  }
  return <div role="status" data-source-change-notice
    className="absolute bottom-3 left-1/2 z-10 flex w-max max-w-[min(345px,calc(100%-24px))] -translate-x-1/2 items-center gap-3 rounded-[10px] border border-strong bg-surface-1 p-[14px] text-[12.5px] text-primary shadow-[0_16px_40px_var(--shadow-node)]" data-testid="source-change-notice">
    <span>{error || (changed.length === 1 && changed[0].kind !== 'own' ? t('extensions:sourceChange.one', { name: names[0] }) :
      t('extensions:sourceChange.many', { names: new Intl.ListFormat(undefined, { type: 'conjunction' }).format(names) }))}</span>
    <button className={btn.primary} disabled={busy} onClick={() => void refresh()}>{t('extensions:sourceChange.refresh')}</button>
  </div>
}
