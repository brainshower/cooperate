import { SourceFileMark } from '../../ui/SourceFileMark'
import { Folder, FolderOpen, Plus } from '@phosphor-icons/react'
import { useState } from 'react'
import type { ItemSourceRow } from '../../../shared/extensionData'
import { fileManagerLabel } from '../../lib/fileManagerLabel'
import { useT } from '../../i18n'
import { connectSource, fileName, type SourceAccess, type SourceTarget } from './sourceActions'
import './sources.css'

const accessOptions: SourceAccess[] = ['read-write', 'read']
export function SourceRow({ row, target, itemName, extensionName, onDisconnect }: {
  row: ItemSourceRow; target: SourceTarget; itemName: string; extensionName: string; onDisconnect(row: ItemSourceRow): void
}) {
  const t = useT()
  const [desired, setDesired] = useState(row.access)
  const [error, setError] = useState<string>(), [busy, setBusy] = useState(false)
  const own = row.kind === 'own', path = row.path, waiting = row.state === 'unconnected'
  const access = row.canWrite ? (waiting ? desired : row.access) : 'read'
  async function change(next: SourceAccess, options: Parameters<typeof connectSource>[3]) {
    setBusy(true)
    try { setError(await connectSource(target, row, next, { ...options, extensionName })) } finally { setBusy(false) }
  }
  return <section className="extension-source-row" data-source-row={row.id} aria-label={row.title}>
    <div><h4>{row.title}</h4><p className="source-meaning">{row.meaning}</p></div>
    {path && <div className="source-location">
      {own ? <Folder size={16} aria-hidden className="source-owned-mark" /> : <SourceFileMark path={path} className="source-file-mark" />}
      <div className="source-identity"><div className="source-name">{own ? t('extensions:sources.own', { item: itemName, extension: extensionName }) : fileName(path)}</div>
        <div className="source-path">{path}</div></div>
      <button type="button" className="source-reveal" onClick={() => void window.electronAPI.shellShowInFolder(path, target.workspaceId)}>{fileManagerLabel(t)}</button>
    </div>}
    {waiting && !own && <div className="source-picker-buttons">
      <button disabled={busy} onClick={() => void change(access, { mode: 'open' })}><FolderOpen size={13} />{t('context:sourceFile.open')}</button>
      <button disabled={busy || !row.formats.some(format => !['ods', 'numbers'].includes(format))} onClick={() => void change('read-write', { mode: 'create' })}><Plus size={13} />{t('context:sourceFile.create')}</button>
    </div>}
    {!own && <div className="source-radios" role="radiogroup" aria-label={row.title}>
      {accessOptions.map(value => <button key={value} type="button" role="radio" aria-checked={access === value}
        disabled={busy || (value === 'read-write' && !row.canWrite)}
        onClick={() => waiting ? setDesired(value) : path && access !== value && void change(value, { path })}>
        <span aria-hidden />{t(value === 'read' ? 'extensions:sources.read' : 'extensions:sources.write')}
      </button>)}
    </div>}
    {!waiting && !own && <div className="source-actions">
      <button disabled={busy} className="source-change" onClick={() => void change(access, { mode: 'open' })}>{t(row.standIn ? 'extensions:sources.locate' : 'extensions:sources.change')}</button>
      <button disabled={busy} className="source-disconnect" onClick={() => onDisconnect(row)}>{t('extensions:sources.disconnect')}</button>
    </div>}
    {error && <p role="alert">{error}</p>}
  </section>
}
