import { useState } from 'react'
import { CaretLeft, Check } from '@phosphor-icons/react'
import { importSourceLabel, type ImportedTool, type ImportScan } from '../../shared/externalTools/imports'
import { useT } from '../i18n'
import { ExternalToolMark } from '../ui/ExternalToolMark'
import { ToolFix, ToolStatus } from './ToolStatus'
import { useExternalTools } from './useExternalTools'
import './externalTools.css'

export function ImportTools({ scan, onImport, onBack, onOpen, result, inChat, waiting }: {
  scan: ImportScan
  onImport: (selection: string[]) => Promise<void>
  onBack: () => void
  onOpen: (id: string, edit?: boolean) => void
  result?: ImportedTool[]
  inChat?: boolean
  waiting?: boolean
}) {
  const t = useT()
  const { tools, health } = useExternalTools()
  const groups = scan.groups.filter(group => group.tools.length || group.errorFile)
  const sources = new Intl.ListFormat(undefined, { type: 'conjunction' })
    .format(groups.filter(group => group.tools.length).map(group => t(importSourceLabel[group.source])))
  const [selection, setSelection] = useState(() => groups.flatMap(group =>
    group.tools.filter(tool => tool.status !== 'duplicate').map(tool => tool.id)))
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const api = window.electronAPI.externalTools
  async function run(action: () => Promise<unknown>) {
    setBusy(true)
    setFailed(false)
    try { await action() } catch { setFailed(true) } finally { setBusy(false) }
  }
  const back = <button className="external-tools-back" type="button" onClick={onBack}>
    <CaretLeft size={13} aria-hidden="true" />{t('externalTools:import.back')}
  </button>

  return <div className="external-tools-add external-tools-import" data-external-tools-page={!inChat || undefined}>
    {!inChat && back}
    <div>
      {inChat ? <h3>{t('externalTools:import.title')}</h3> : <h2 className="external-tools-title">{t('externalTools:import.title')}</h2>}
      {!result && sources && <p className="external-tools-intro">{t('externalTools:import.intro', { sources })}</p>}
    </div>
    {result ? <div className="external-tools-import-result" role="status">
      <strong><Check size={16} aria-hidden="true" />{t('externalTools:import.imported', { count: result.length })}</strong>
      {result.map(tool => {
        const currentHealth = health[tool.id] ?? tool.health
        const record = tools.find(item => item.id === tool.id)
        return <div className="external-tools-list-row" key={tool.id}>
          <button className="external-tools-row-text external-tools-row-open" type="button" onClick={() => onOpen(tool.id)}>{tool.name}</button>
          <ToolStatus health={currentHealth} />
          <ToolFix health={currentHealth} onKey={() => onOpen(tool.id, true)}
            onRetry={record && !busy ? () => void run(() => api.test(record, undefined, true)) : undefined}
            onSignIn={() => void run(() => api.signIn(tool.id))} onCancel={() => void run(() => api.cancelSignIn(tool.id))} />
          {currentHealth.status === 'not-working' && record &&
            <button className="external-tools-button" type="button" disabled={busy}
              onClick={() => void run(() => api.test(record, undefined, true))}>{t('externalTools:health.retry')}</button>}
        </div>
      })}
      <p className="external-tools-intro">{t('externalTools:import.resultHint')}</p>
      {!inChat && back}
    </div> : <>
      <div>
        {groups.length === 0 && <p className="external-tools-intro">{t('externalTools:import.empty')}</p>}
        {groups.map(group => <section key={group.source}>
          <h4 className="external-tools-import-source">{t(importSourceLabel[group.source])}</h4>
          {group.errorFile && <p className="external-tools-intro">{t('externalTools:import.unreadable', { file: group.errorFile })}</p>}
          {group.tools.map(tool => <label className="external-tools-list-row external-tools-import-choice" key={tool.id}>
            <input type="checkbox" checked={selection.includes(tool.id)} disabled={busy || waiting || tool.status === 'duplicate'}
              aria-label={tool.name} onChange={event => {
                const checked = event.target.checked
                setSelection(current => checked ? [...current, tool.id] : current.filter(id => id !== tool.id))
              }} />
            <ExternalToolMark toolId={tool.id} service={tool.name} />
            <span className="external-tools-row-text"><strong>{tool.name}</strong>
              <span className="external-tools-import-connection">{t(tool.kind === 'program' ? 'externalTools:import.program' : 'externalTools:import.web', { connection: tool.connection })}</span>
            </span>
            <span className="external-tools-import-chip">{t(`externalTools:import.${tool.status}`)}</span>
          </label>)}
        </section>)}
      </div>
      <p className="external-tools-intro">{t('externalTools:import.note')}</p>
      <div className="external-tools-button-row">
        <button className="external-tools-button" data-primary type="button" disabled={!selection.length || busy || waiting}
          onClick={() => void run(() => onImport(selection))}>{busy || waiting
            ? t('externalTools:import.importing') : t('externalTools:import.submit', { count: selection.length })}</button>
        <button className="external-tools-button" type="button" onClick={onBack} disabled={busy || waiting}>
          {t(inChat ? 'externalTools:setup.decline' : 'externalTools:gallery.cancel')}
        </button>
      </div>
    </>}
    {failed && <p role="alert" className="external-tools-field-error">{t('externalTools:import.failed')}</p>}
  </div>
}
