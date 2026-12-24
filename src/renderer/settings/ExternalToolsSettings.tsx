import { Trans } from 'react-i18next'
import { Fragment, useEffect, useState } from 'react'
import { CaretLeft, CaretRight, DownloadSimple, Plus } from '@phosphor-icons/react'
import { actionPolicy } from '../../shared/externalTools/actionGroups'
import { importSourceLabel, type ImportedTool, type ImportScan } from '../../shared/externalTools/imports'
import type { ToolProposalState, ToolRecord } from '../../shared/externalTools/types'
import { AddTool } from './AddTool'
import { ImportTools } from './ImportTools'
import { AddToolForm } from './AddToolForm'
import { BuiltInTools } from './BuiltInTools'
import { SettingsAttentionDot, SettingsAttentionNote, useSettingsAttention } from './SettingsAttention'
import { ToolDetail } from './ToolDetail'
import { ExternalToolMark } from '../ui/ExternalToolMark'
import { ToolFix, ToolStatus } from './ToolStatus'
import { Toggle } from './SettingsComponents'
import { useSettingsSearch } from './SettingsSearchContext'
import { parseExternalToolsAnchor } from './externalToolSettingsAnchor'
import { useExternalTools } from './useExternalTools'
import { useT } from '../i18n'
import { ensureWorkspaceFolder } from '../lib/runAction'
import { placementForActivePanel } from '../lib/workspace/canvasAccess'
import { useAppStore } from '../stores/appStore'
import { useUIStore } from '../stores/uiStore'
import { sendDirectAgentMessage } from '../../agent/renderer/agentSend'
import { ServedExternalToolsList, useServedLists } from './ServedLists'
import './externalTools.css'

function toolSummary(tool: ToolRecord) {
  const counts = { on: 0, ask: 0, off: 0 }
  for (const action of tool.knownActions ?? []) counts[actionPolicy(tool, action).setting]++
  return { reads: counts.on, asks: counts.ask, off: counts.off }
}

export function ExternalToolsSettings() {
  // While a joined workspace is in front: the server's tools, read only (Always-On Server, Parked 30 B).
  const served = useServedLists()
  // The built-in tools' keys are the server's too, and may be set or cleared from here (Q-3).
  return served ? <><ServedExternalToolsList {...served} /><BuiltInTools /></> : <ExternalToolsHere />
}

function ExternalToolsHere() {
  const t = useT()
  const [page, setPage] = useState<'home' | 'add' | 'detail' | 'edit' | 'import' | 'proposal'>('home')
  const [scan, setScan] = useState<ImportScan>()
  const [imported, setImported] = useState<ImportedTool[]>()
  const [proposal, setProposal] = useState<ToolProposalState>()
  const [registration, setRegistration] = useState(false)
  const [focusAction, setFocusAction] = useState<string>()
  const [selected, select] = useState<string>()
  const attention = useSettingsAttention()
  const { tools, health, failed } = useExternalTools()
  const [failure, setFailure] = useState(false)
  const [pending, setPending] = useState<string[]>([])
  const target = useUIStore(state => state.settingsTarget)
  const { query } = useSettingsSearch()
  const api = window.electronAPI.externalTools

  useEffect(() => {
    if (!api?.scanImports || query) return
    let active = true
    void api.scanImports().then(data => { if (active) setScan(data) }, () => { if (active) setFailure(true) })
    return () => { active = false }
  }, [api, query])

  useEffect(() => {
    if (target?.section !== 'external-tools') return
    const route = parseExternalToolsAnchor(target.anchor)
    if (route?.type === 'proposal' && api?.proposals) {
      let active = true
      void api.proposals().then(items => {
        if (!active) return
        const item = items.find(candidate => candidate.id === route.id && candidate.status === 'pending')
        if (!item || item.draft.kind !== 'tool' || item.draft.builtIn) return
        setProposal(item)
        setPage('proposal')
      }, () => { if (active) setFailure(true) })
      return () => { active = false }
    }
    if (route?.type !== 'tool') {
      setPage('home')
      return
    }
    const { id, params } = route
    select(id)
    const registered = params.has('registered')
    setFocusAction(params.get('action') ?? undefined)
    setRegistration(registered)
    setPage(registered || params.has('edit') ? 'edit' : 'detail')
  }, [api, target])

  async function guide() {
    const selectedWorkspace = useAppStore.getState().selectedWorkspaceId
    if (!selectedWorkspace) return
    const placement = placementForActivePanel()
    useUIStore.getState().closeSettings()
    const id = await ensureWorkspaceFolder(selectedWorkspace)
    if (!id) return
    const store = useAppStore.getState()
    const root = store.getWorkspace(id)?.rootPath
    if (!root) return
    const panel = store.createCateAgent(id, undefined, placement)
    const chatId = sendDirectAgentMessage(id, root, t('externalTools:google.walkthroughPrompt'), undefined, undefined, undefined, panel)
    useAppStore.getState().setPanelInitialChat(id, panel, chatId)
  }

  async function perform(id: string, action: () => Promise<unknown>) {
    setPending(current => [...current, id])
    setFailure(false)
    try {
      await action()
    } catch {
      setFailure(true)
    } finally {
      setPending(current => current.filter(entry => entry !== id))
    }
  }
  function openTool(id: string, editing = false) {
    select(id)
    setRegistration(false)
    setFocusAction(undefined)
    setPage(editing ? 'edit' : 'detail')
  }

  function showBuiltIn(id: string) {
    setPage('home')
    useUIStore.getState().openSettings({ screen: 'global', section: 'external-tools', anchor: id })
  }

  const goHome = () => {
    setPage('home')
    if (page === 'import' && imported) {
      setScan(undefined)
      void api.scanImports().then(setScan, () => setFailure(true))
    }
  }
  if (page === 'import' && scan) return <ImportTools key={scan.id} scan={scan} result={imported} onBack={goHome} onOpen={openTool}
    onImport={async selection => setImported(await api.importTools(scan.id, selection))} />
  if (page === 'proposal' && proposal?.draft.kind === 'tool') return (
    <div className="external-tools-add" data-external-tools-page>
      <button className="external-tools-back" type="button" onClick={goHome}><CaretLeft size={13} />{t('externalTools:gallery.back')}</button>
      <h2 className="external-tools-title">{t('externalTools:gallery.title')}</h2>
      <AddToolForm key={proposal.id} tools={tools} prefill={proposal.draft.record} onCancel={goHome}
        onDone={record => {
          void api.respondProposal(proposal.id, { decision: 'form-added', toolId: record.id }).catch(() => setFailure(true))
          openTool(record.id)
        }} />
    </div>
  )
  const tool = tools.find(record => record.id === selected)
  if (page === 'detail' && tool) return <ToolDetail key={tool.id} tool={tool} focusAction={focusAction} onBack={() => setPage('home')} onEdit={() => { setRegistration(false); setPage('edit') }}
    onRegistration={() => { setRegistration(true); setPage('edit') }} />
  if (page === 'edit' && tool) return (
    <div className="external-tools-add" data-external-tools-page>
      <button className="external-tools-back" type="button" onClick={() => setPage('detail')}><CaretLeft size={13} />{tool.name}</button>
      <h2 className="external-tools-title">{t('externalTools:detail.edit')}</h2>
      <AddToolForm key={tool.id} tools={tools} existing={tool} registered={registration ? {} : undefined} onDone={() => setPage('detail')} onCancel={() => setPage('detail')} />
    </div>
  )
  if (page === 'add') return <AddTool tools={tools} onBack={() => setPage('home')} onOpen={id => openTool(id)}
    onGuide={() => void guide()} onBuiltIn={showBuiltIn} />
  const addButton = <button className="external-tools-button" data-primary type="button" onClick={() => setPage('add')}>
    <Plus size={13} aria-hidden="true" />{t('externalTools:gallery.entryPoint')}
  </button>
  const matching = query ? tools.filter(record => record.name.toLocaleLowerCase().includes(query)) : tools
  const shown = matching.length ? matching : tools
  const groups = (scan?.groups ?? []).map(group => ({
    ...group, tools: group.tools.filter(tool => tool.status !== 'duplicate'),
  })).filter(group => group.tools.length)
  const unreadable = scan?.groups.filter(group => group.errorFile) ?? []
  const count = groups.reduce((sum, group) => sum + group.tools.length, 0)
  const sources = new Intl.ListFormat(undefined, { style: 'long', type: 'conjunction' })
    .format((count ? groups : unreadable).map(group => t(importSourceLabel[group.source])))

  return (
    <div className="external-tools-home" data-anchor="external-tools">
      {(count > 0 || unreadable.length > 0) && <div className="external-tools-import-banner">
        <DownloadSimple size={18} aria-hidden="true" />
        <p>{count ? <Trans ns="externalTools" i18nKey="import.banner" count={count} values={{ sources }}
          components={{ bold: <strong /> }} /> : t('externalTools:import.bannerError', { sources })}</p>
        <button className="external-tools-button" type="button" onClick={() => void perform('import', async () => {
          if (imported) setScan(await api.scanImports())
          setImported(undefined)
          setPage('import')
        })} disabled={pending.includes('import')}>
          {t('externalTools:import.open')}
        </button>
      </div>}
      <section>
        <div className="external-tools-section-heading">
          <h3 className="external-tools-section-label">{t('externalTools:section.yourTools')}</h3>
          {shown.length > 0 && addButton}
        </div>
        <p className="external-tools-section-hint">{t('externalTools:section.hint')}</p>
        {shown.map(record => {
          const status = health[record.id]
          const notices = attention.filter(item => item.item === record.id)
          return <Fragment key={record.id}>
            <div className="external-tools-list-row" data-off={!record.enabled || undefined}>
              <ExternalToolMark toolId={record.id} galleryId={record.galleryId} service={record.name} icon={record.icon} />
              <button className="external-tools-row-text external-tools-row-open" type="button" onClick={() => openTool(record.id)}>
                <strong>{record.name}{notices.length > 0 && <SettingsAttentionDot spot="item" />}</strong>
                {record.addedBy === 'google-workspace' && <span className="external-tools-google-label">{t('externalTools:section.googleLabel')}</span>}
                <p>{record.enabled
                  ? record.knownActions?.length ? t('externalTools:section.summary', toolSummary(record))
                    : t('externalTools:detail.unknown', { tool: record.name })
                  : t('externalTools:section.off')}</p>
              </button>
              {status && <>
                <ToolStatus health={status} />
                <ToolFix health={status}
                  onSignIn={() => void perform(record.id, () => api.signIn(record.id))}
                  onCancel={() => void api.cancelSignIn(record.id).catch(() => setFailure(true))}
                  onRetry={() => void perform(record.id, () => api.test(record, undefined, true))}
                  onKey={() => openTool(record.id, true)} />
              </>}
              <Toggle checked={record.enabled} disabled={pending.includes(record.id)}
                label={t('externalTools:section.toolSwitch', { tool: record.name })}
                onChange={enabled => void perform(record.id, () => api.setEnabled(record.id, enabled))} />
              <CaretRight size={13} aria-hidden="true" />
            </div>
            {notices.map(item => <SettingsAttentionNote key={item.id} item={item} />)}
          </Fragment>
        })}
        {!shown.length && <div className="external-tools-empty">
          <h4>{t('externalTools:section.empty')}</h4>
          <p>{t('externalTools:section.emptyHint')}</p>
          {addButton}
        </div>}
      </section>
      <BuiltInTools />
      {(failed || failure) && <p role="alert" className="external-tools-field-error">
        {t(failed ? 'externalTools:errors.loadFailed' : 'externalTools:errors.saveFailed')}
      </p>}
    </div>
  )
}
