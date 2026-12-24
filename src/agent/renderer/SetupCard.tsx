import { useEffect, useState } from 'react'
import { Check, CircleNotch, LockSimple } from '@phosphor-icons/react'
import { BUILT_IN_TOOLS } from '../../shared/externalTools/builtIns'
import { actionPolicy } from '../../shared/externalTools/actionGroups'
import { messageText } from '../../shared/i18n'
import type { ToolProposalResponse, ToolProposalState, ToolRecord } from '../../shared/externalTools/types'
import { useT } from '../../renderer/i18n'
import { ExternalToolMark } from '../../renderer/ui/ExternalToolMark'
import { ImportTools } from '../../renderer/settings/ImportTools'
import { useUIStore } from '../../renderer/stores/uiStore'

function openSettings(anchor?: string) {
  useUIStore.getState().openSettings({ screen: 'global', section: 'external-tools', anchor })
}

function openTool(id: string, editing = false) {
  openSettings(`tool:${id}${editing ? '?edit=1' : ''}`)
}

function settledProposal(result: string | undefined) {
  if (!result) return undefined
  try {
    const reply: { outcome?: unknown; toolId?: unknown; toolIds?: unknown } | null = JSON.parse(result)
    if (reply?.outcome === 'added' && typeof reply.toolId === 'string') return { toolId: reply.toolId }
    if (reply?.outcome === 'imported' && Array.isArray(reply.toolIds) && reply.toolIds.every(id => typeof id === 'string')) {
      return { importedCount: reply.toolIds.length }
    }
  } catch { return undefined }
}

export function SetupCardRow({ callId, result, service, awaitingResult }: {
  callId?: string; result?: string; service?: string; awaitingResult?: boolean
}) {
  const t = useT()
  const { toolId, importedCount } = settledProposal(result) ?? {}
  const [saved, setSaved] = useState<ToolRecord>()
  const [loaded, setLoaded] = useState(false)
  const [item, setItem] = useState<ToolProposalState>()
  useEffect(() => {
    const api = window.electronAPI.externalTools
    if (!callId || !api?.proposals || !api.onProposalsChanged) return
    let changed = false
    let active = true
    const receive = (items: ToolProposalState[]) => {
      setItem(items.find(candidate => candidate.callRef === callId))
      setLoaded(true)
    }
    const stop = api.onProposalsChanged(items => { changed = true; receive(items) })
    void api.proposals().then(items => { if (active && !changed) receive(items) }, () => { if (active && !changed) setLoaded(true) })
    return () => { active = false; stop() }
  }, [callId])
  useEffect(() => {
    if (!toolId || item?.added) return
    let active = true
    void window.electronAPI.externalTools?.get?.(toolId).then(tool => { if (active) setSaved(tool) }, () => {})
    return () => { active = false }
  }, [item?.added, toolId])
  if (item) return <SetupCard key={item.id} item={item} />
  if (importedCount !== undefined) return <div className="external-tools-setup-state" data-added role="status">
    <Check size={16} aria-hidden="true" />
    <span>{t('externalTools:import.imported', { count: importedCount })}</span>
    <button type="button" className="external-tools-back" onClick={() => openSettings()}>{t('externalTools:setup.open')}</button>
  </div>
  const builtIn = BUILT_IN_TOOLS.find(tool => tool.id === toolId)
  if (builtIn) return <div className="external-tools-setup-state" role="status">
    {t('externalTools:setup.redirected', { service: service ?? t(builtIn.name) })}
  </div>
  if (toolId) {
    const tool = saved?.id === toolId ? saved : undefined
    const actions = tool?.knownActions ?? []
    return <SetupAdded id={toolId} name={tool?.name ?? service ?? toolId}
      actions={tool ? actions.length : undefined}
      asks={tool ? actions.filter(action => actionPolicy(tool, action).setting === 'ask').length : undefined} />
  }
  return result || (loaded && !awaitingResult) ? <SetupDeclined /> : null
}

function SetupDeclined() {
  const t = useT()
  return <div className="external-tools-setup-state" role="status">{t('externalTools:setup.declined')}</div>
}

function SetupAdded({ id, name, actions, asks }: { id: string; name: string; actions?: number; asks?: number }) {
  const t = useT()
  return <div className="external-tools-setup-state" data-added role="status">
    <Check size={16} aria-hidden="true" />
    <span>{actions === undefined || asks === undefined ? t('externalTools:setup.addedShort', { service: name })
      : t('externalTools:setup.added', { service: name, actions: t('externalTools:detail.actionCount', { count: actions }),
        asks: t('externalTools:setup.asks', { count: asks }) })}</span>
    <button type="button" className="external-tools-back" onClick={() => openTool(id)}>{t('externalTools:setup.open')}</button>
  </div>
}

export function SetupCard({ item }: { item: ToolProposalState }) {
  const t = useT()
  const [keys, setKeys] = useState<Record<string, string>>({})
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const { draft, status } = item
  const waiting = status === 'adding' || busy
  async function respond(response: ToolProposalResponse) {
    setBusy(true)
    setFailed(false)
    try {
      await window.electronAPI.externalTools.respondProposal(item.id, response)
      if (response.decision !== 'add') setKeys({})
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  const decline = () => void respond({ decision: 'not-now' })
  useEffect(() => {
    if (status === 'added' || status === 'not-now') setKeys({})
  }, [status])

  const error = item.failure?.reason ? messageText(item.failure.reason)
    : failed || item.failure ? t('externalTools:setup.failed') : undefined
  const errorLine = error && <p role="alert" className="external-tools-field-error">{error}</p>
  if (status === 'not-now') return <SetupDeclined />
  if (item.added) return <SetupAdded {...item.added} />
  if (draft.kind === 'import') return <div className="external-tools-setup external-tools-setup-import">
    <ImportTools inChat scan={draft.scan} waiting={waiting} result={item.imported} onBack={decline} onOpen={openTool}
      onImport={selection => respond({ decision: 'import', selection })} />
    {errorLine}
  </div>

  const { record, source, builtIn } = draft
  const online = record.kind === 'web'
  const fields = online ? Object.keys(record.headers ?? {}).map(label => [`header:${label}`, label])
    : Object.keys(record.env ?? {}).map(label => [`env:${label}`, label])
  if (record.signIn === 'key' && !fields.length) fields.push(['key', ''])
  const needs = record.command?.split(/[/\\]/).at(-1) ?? ''
  const program = /^(npx|npm|node)(\.\w+)?$/i.test(needs) ? 'Node' : needs
  if (builtIn && status === 'added') return <div className="external-tools-setup-state" role="status">
    {t('externalTools:setup.redirected', { service: record.name })}
  </div>

  return <section className="external-tools-setup">
    <header>
      <ExternalToolMark toolId={record.id} service={record.name} galleryId={record.galleryId} />
      <div>
        <h3>{t('externalTools:setup.title', { service: record.name })}</h3>
        <p>{source ? t('externalTools:setup.fromSource', { source }) : t('externalTools:setup.byAgent')}</p>
      </div>
    </header>
    <div className="external-tools-setup-body">
      {builtIn ? <p>{t('externalTools:paste.builtIn', { tool: record.name })}</p> : <dl>
        <dt>{t('externalTools:setup.runs')}</dt>
        <dd>{online ? <>
          <code>{t('externalTools:setup.online', { address: record.url })}</code>
          <small>{t('externalTools:setup.onlineHint')}</small>
        </> : <>
          {t('externalTools:setup.program')}
          <code>{[record.command, ...record.args ?? []].join(' ')}</code>
          <small data-program>{t('externalTools:setup.programHint')}</small>
        </>}</dd>
        {!online && <>
          <dt>{t('externalTools:setup.needs')}</dt>
          <dd>{t(draft.programFound ? 'externalTools:setup.found' : 'externalTools:setup.notFound', { program })}
            {draft.programFound && <Check className="external-tools-setup-check" aria-hidden="true" size={13} />}</dd>
        </>}
        <dt>{t(fields.length ? 'externalTools:setup.key' : 'externalTools:setup.signIn')}</dt>
        <dd>{fields.length ? <>
          {fields.map(([name, label]) => <label className="external-tools-setup-key" key={name}>
            <LockSimple size={14} aria-hidden="true" />
            <input type="password" autoComplete="off" spellCheck={false} disabled={waiting}
              aria-label={label || t('externalTools:setup.key')} value={keys[name] ?? ''}
              placeholder={label || t('externalTools:setup.token', { service: record.name })}
              onChange={event => setKeys(current => ({ ...current, [name]: event.target.value }))} />
          </label>)}
          <small>{t('externalTools:setup.keyHint')}</small>
        </> : t(record.signIn === 'browser' ? 'externalTools:setup.browser' : 'externalTools:setup.noSignIn', { service: record.name })}</dd>
        <dt>{t('externalTools:setup.workspaces')}</dt><dd>{t('externalTools:setup.allWorkspaces')}</dd>
        <dt>{t('externalTools:setup.actions')}</dt><dd>{t('externalTools:setup.actionsHint')}</dd>
      </dl>}
      {errorLine}
      {waiting && <div className="external-tools-setup-state" role="status">
        <CircleNotch size={16} className="animate-spin" aria-hidden="true" />
        {t(record.signIn === 'browser' ? 'externalTools:setup.waiting' : 'externalTools:setup.adding')}
      </div>}
      <div className="external-tools-button-row">
        {builtIn ? <button className="external-tools-button" data-primary type="button" disabled={waiting} onClick={() => {
          openSettings(builtIn)
          void respond({ decision: 'built-in' })
        }}>{t('externalTools:setup.builtIn')}</button> : <>
          <button className="external-tools-button" data-primary type="button"
            disabled={waiting || fields.some(([name]) => !keys[name]?.trim())}
            onClick={() => void respond({ decision: 'add', keys })}>
            {t(record.signIn === 'browser' ? 'externalTools:setup.signInAdd' : 'externalTools:setup.testAdd')}
          </button>
          <button className="external-tools-button" type="button" disabled={waiting}
            onClick={() => openSettings(`proposal:${item.id}`)}>{t('externalTools:setup.edit')}</button>
        </>}
        <button className="external-tools-setup-decline" type="button" disabled={waiting} onClick={decline}>{t('externalTools:setup.decline')}</button>
      </div>
    </div>
  </section>
}
