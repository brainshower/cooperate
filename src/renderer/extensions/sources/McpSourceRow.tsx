import { useEffect, useState } from 'react'
import { Globe } from '@phosphor-icons/react'
import { isRefusal, type ItemSourceRow, type McpServerChoice } from '../../../shared/extensionData'
import { useT } from '../../i18n'
import type { SourceTarget } from './sourceActions'
import { shownText } from '../../../shared/i18n/messageError'
import { ServerNotes, writesBlocked } from './serverNotes'
import './sources.css'

const accessOptions = ['read-write', 'read'] as const

export function McpSourceRow({ row, target, extensionName, onDisconnect }: {
  row: ItemSourceRow; target: SourceTarget; extensionName: string; onDisconnect(row: ItemSourceRow): void
}) {
  const t = useT()
  const [editing, setEditing] = useState(!row.server)
  const [choices, setChoices] = useState<McpServerChoice[]>()
  const [serverId, setServer] = useState(row.server?.serverId)
  const [dataset, setDataset] = useState<string | null | undefined>(row.server?.dataset)
  const [access, setAccess] = useState(row.access)
  const [error, setError] = useState(''), [saving, setSaving] = useState(false)
  const { workspaceId, itemId } = target
  useEffect(() => {
    let current = true
    window.electronAPI.extensionItemAction({ action: 'mcpChoices', workspaceId, itemId, sourceId: row.id }).then(reply => {
      if (!current) return
      if (Array.isArray(reply)) setChoices(reply)
      else if (isRefusal(reply)) setError(shownText(reply.message))
    }).catch(reason => { if (current) setError(String(reason)) })
    return () => { current = false }
  }, [itemId, workspaceId, row.id, editing])
  const server = choices?.find(s => s.id === serverId)
  const selected = server?.datasets.find(d => d.id === dataset)
  const blocked = !row.canWrite || writesBlocked(server)
  const accessValue = blocked ? 'read' : access
  async function save(nextAccess = accessValue) {
    if (!server || dataset === undefined) return
    setSaving(true)
    try {
      const result = await window.electronAPI.extensionItemAction({ ...target, action: 'connectMcpSource', sourceId: row.id,
        selection: { serverId: server.id, dataset, access: nextAccess } })
      if (isRefusal(result)) setError(shownText(result.message))
      else { setError(''); setEditing(false) }
    } catch (reason) { setError(String(reason)) } finally { setSaving(false) }
  }
  return <section className="extension-source-row" data-source-row={row.id} aria-label={row.title}>
    <div><h4>{row.title}</h4><p className="source-meaning">{row.meaning}</p></div>
    {editing ? <>
      <fieldset><legend>{t('extensions:sources.server')}</legend>
        {choices?.map(choice => <label key={choice.id}><input type="radio" name={row.id + '-server'} checked={serverId === choice.id}
          onChange={() => { setServer(choice.id); setDataset(undefined) }}/> {choice.name}</label>)}
        {choices?.length === 0 && <p className="source-statement">{t('extensions:sources.noServer')}</p>}
      </fieldset>
      {server && <fieldset><legend>{t('extensions:sources.serverData')}</legend>
        {server.datasets.length ? server.datasets.map(data => <label key={data.id}><input type="radio" name={row.id + '-data'} checked={dataset === data.id}
          onChange={() => setDataset(data.id)}/> {data.name}</label>) : <label><input type="radio" checked={dataset === null} onChange={() => setDataset(null)}/> {t('extensions:sources.wholeServer')}</label>}
      </fieldset>}
      {dataset !== undefined && server && <>
        <fieldset><legend>{t('extensions:sources.access')}</legend>
          {accessOptions.map(value => <label key={value}><input type="radio" checked={accessValue === value}
            disabled={value === 'read-write' && blocked} onChange={() => setAccess(value)}/> {t(value === 'read' ? 'extensions:sources.read' : 'extensions:sources.write')}</label>)}
        </fieldset>
        <p className="source-statement">{t(accessValue === 'read' ? 'extensions:sources.confirmedRead' : 'extensions:sources.serverWrite', { extension: extensionName, file: selected?.name ?? server.name })}</p>
        <ServerNotes server={server} data={selected?.name ?? server.name} dataset={dataset} access={accessValue} extensionName={extensionName}/>
        <button type="button" className="source-change" disabled={saving} onClick={() => void save()}>{t('extensions:sources.connectServer')}</button>
      </>}
    </> : row.server && <>
      <div className="source-location"><Globe size={16} aria-hidden className="source-file-mark"/><div className="source-identity">
        <div className="source-name">{t('extensions:sources.serverLocation', { data: row.server.dataName, server: row.server.serverName })}</div>
        <p className="source-path">{t('extensions:sources.serverDetail')}</p></div></div>
      <div className="source-radios" role="radiogroup" aria-label={row.title}>
        {accessOptions.map(value => <button type="button" role="radio" key={value} aria-checked={row.access === value}
          disabled={saving || !server || (value === 'read-write' && blocked)} onClick={() => {
            if (row.access === value) return
            setAccess(value)
            if (dataset === null && value === 'read-write') setEditing(true)
            else void save(value)
          }}><span aria-hidden/>{t(value === 'read' ? 'extensions:sources.read' : 'extensions:sources.write')}</button>)}
      </div>
      <div className="source-actions"><button className="source-change" onClick={() => setEditing(true)}>{t('extensions:sources.changeServer')}</button>
        <button className="source-disconnect" onClick={() => onDisconnect(row)}>{t('extensions:sources.disconnect')}</button></div>
    </>}
    {error && <p role="alert">{error}</p>}
  </section>
}
