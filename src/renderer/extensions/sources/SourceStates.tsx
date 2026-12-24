import { useState } from 'react'
import { FolderDashed } from '@phosphor-icons/react'
import type { ItemSourceRow } from '../../../shared/extensionData'
import { useT } from '../../i18n'
import { btn } from '../../ui/Modal'
import { SourceFileMark } from '../../ui/SourceFileMark'
import { McpSourceRow } from './McpSourceRow'
import { SourceRow } from './SourceRow'
import { connectSource, fileName, type SourceTarget } from './sourceActions'
import './sources.css'

export function NeedsFilesState({ rows, itemName, extensionName, target }: {
  rows: ItemSourceRow[]; itemName: string; extensionName: string; target: SourceTarget
}) {
  const t = useT()
  return <div className="source-panel-state" data-needs-files>
    <h3>{rows.some(r => r.kind === 'mcp' || r.kind === 'folder') ? t('extensions:sources.chooseData', { item: itemName }) : t('extensions:sources.choose', { count: rows.length, item: itemName })}</h3>
    {rows.map(row => row.kind === 'mcp' ? <McpSourceRow key={row.id} row={row} target={target} extensionName={extensionName} onDisconnect={() => {}}/> : <SourceRow key={row.id} row={row} itemName={itemName} extensionName={extensionName} target={target} onDisconnect={() => {}} />)}
  </div>
}

export function MissingSourceState({ row, target, onLookAgain }: {
  row: ItemSourceRow; target: SourceTarget
  /** A suggested file was refused: whether it's still the one clear match has to be looked at again. */
  onLookAgain?(): void
}) {
  const t = useT()
  const [error, setError] = useState<string>(), [busy, setBusy] = useState(false)
  async function pick(suggestion = false) {
    setBusy(true)
    try {
      const refused = await connectSource(target, row, row.access, suggestion ? { path: row.suggestion?.path, suggestion: true } : { mode: 'open' })
      setError(refused)
      if (refused && suggestion) onLookAgain?.()
    } finally { setBusy(false) }
  }
  return <div className="source-panel-state" data-missing-source={row.id}>
    <FolderDashed size={28} aria-hidden className="shrink-0 text-secondary" />
    <h3>{t('extensions:sources.missing', { title: row.title })}</h3>
    <p className="source-last-path">{t('extensions:sources.wasAt', { path: row.path })}</p>
    {error && <p role="alert" className="source-last-path">{error}</p>}
    {row.suggestion && <div className="source-suggestion"><SourceFileMark path={row.suggestion.path} className="source-file-mark" /><div className="source-identity">
      <div className="source-name">{t('extensions:sources.suggest', { name: fileName(row.suggestion.path) })}</div>
      <p className="source-path">{row.suggestion.path} · {row.suggestion.reason}</p>
    </div></div>}
    <div className="flex flex-wrap justify-center gap-2">
      {row.suggestion && <button className={btn.primary} disabled={busy} onClick={() => void pick(true)}>{t('extensions:sources.use')}</button>}
      <button className={btn.secondary} disabled={busy} onClick={() => void pick()}>{t('extensions:sources.locate')}</button>
      <button className={btn.secondary} disabled={busy} onClick={() => void pick()}>{t('extensions:sources.another')}</button>
    </div>
  </div>
}
