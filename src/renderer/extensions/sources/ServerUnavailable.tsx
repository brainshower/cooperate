import { useState } from 'react'
import { Plugs } from '@phosphor-icons/react'
import { useT } from '../../i18n'
import { stateBody, stateTitle, stateLine } from '../ExtensionStates'
import { btn } from '../../ui/Modal'
import PanelButton from '../../shared/PanelButton'
import type { ItemSourceRow } from '../../../shared/extensionData'
import type { SourceTarget } from './sourceActions'

/** What an unreachable server's row says, and what its one button does. */
function useServerProblem(row: ItemSourceRow, target: SourceTarget, choose: () => void) {
  const t = useT()
  const [error, setError] = useState(''), [busy, setBusy] = useState(false)
  const issue = row.serverProblem
  async function retry() {
    if (!row.server) return
    setBusy(true)
    try {
      if (issue?.signIn) await window.electronAPI.externalTools.signIn(row.server.serverId)
      const reply = await window.electronAPI.extensionItemAction({ action: 'refreshSources', ...target }) as { ok: boolean; message?: string }
      if (!reply.ok) setError(reply.message ?? t('extensions:sourceChange.failed'))
    } catch (err) { setError(String(err)) } finally { setBusy(false) }
  }
  const act = issue?.reselect ? choose : () => void retry()
  const label = t(issue?.reselect ? 'extensions:sources.changeServer' : issue?.signIn ? 'extensions:sources.signIn' : 'extensions:sourceChange.refresh')
  return { line: error || issue?.message, busy, act, label }
}

/** The item's only source: its state in place of the extension. */
export function ServerUnavailable({ row, target, choose }: { row: ItemSourceRow; target: SourceTarget; choose(): void }) {
  const t = useT()
  const { line, busy, act, label } = useServerProblem(row, target, choose)
  return <div role="status" data-server-unreachable={row.id} className={stateBody + ' gap-[14px]'}>
    <Plugs size={28} aria-hidden className="shrink-0 text-secondary"/>
    <p className={stateTitle}>{t('extensions:sources.unreachable', { title: row.title })}</p><p className={stateLine}>{line}</p>
    <button type="button" className={btn.primary} disabled={busy} onClick={act}>{label}</button>
  </div>
}

/** One of several sources, inside the one band above the extension (C-7, C-16). */
export function UnreachableServer({ row, target, choose }: { row: ItemSourceRow; target: SourceTarget; choose(): void }) {
  const t = useT()
  const { line, busy, act, label } = useServerProblem(row, target, choose)
  return <div data-server-unreachable={row.id} className="flex items-center gap-3">
    <div className="min-w-0 flex-1"><p><strong className="font-semibold text-primary">{row.title}</strong>{t('extensions:sources.unreachableEnd')}</p><p>{line}</p></div>
    <PanelButton variant="secondary" accent="var(--panel-extension)" disabled={busy} onClick={act}>{label}</PanelButton>
  </div>
}
