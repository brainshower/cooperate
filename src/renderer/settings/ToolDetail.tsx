import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, CaretLeft } from '@phosphor-icons/react'
import { actionPolicy } from '../../shared/externalTools/actionGroups'
import { GALLERY, GOOGLE_SETUP_DOCS } from '../../shared/externalTools/gallery'
import type { ToolHealth, ToolRecord } from '../../shared/externalTools/types'
import { useT } from '../i18n'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { ExternalToolMark } from '../ui/ExternalToolMark'
import { SettingsAttentionNote, useSettingsAttention } from './SettingsAttention'
import { ToolFix, ToolStatus } from './ToolStatus'
import { ACTION_GROUPS, ToolActionRow } from './ToolActionRow'

const hints = { reads: 'externalTools:actions.readsHint', changes: 'externalTools:actions.changesHint', sends: 'externalTools:actions.sendsHint' } as const

export function ToolDetail({ tool, onBack, onEdit, onRegistration, focusAction }: {
  tool: ToolRecord
  onBack: () => void
  onEdit?: () => void
  onRegistration?: () => void
  focusAction?: string
}) {
  const t = useT()
  const attention = useSettingsAttention()
  const section = useRef<HTMLElement>(null)
  const [health, setHealth] = useState<ToolHealth>()
  const [failure, setFailure] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [workspaceCount, setWorkspaceCount] = useState(0)
  const entry = GALLERY.find(entry => entry.id === tool.galleryId)
  const docs = entry?.docsUrl ?? (tool.addedBy === 'google-workspace' ? GOOGLE_SETUP_DOCS : undefined)

  useEffect(() => {
    let version = 0
    const api = window.electronAPI.externalTools
    const update = () => {
      const current = ++version
      void api.health(tool.id).then(next => {
        if (version === current) setHealth(next)
      }, () => { if (version === current) setFailure(true) })
      void api.workspaceOffCount?.(tool.id).then(next => {
        if (version === current) setWorkspaceCount(next)
      }, () => {})
    }
    update()
    const stop = api.onChanged(update)
    const stopWorkspace = window.electronAPI.onWorkspaceConfigChanged?.(update)
    return () => { version++; stop(); stopWorkspace?.() }
  }, [tool.id])

  useEffect(() => {
    if (!focusAction || !section.current) return
    const row = Array.from(section.current.querySelectorAll<HTMLElement>('[data-external-action]'))
      .find(row => row.dataset.externalAction === focusAction)
    row?.scrollIntoView({ block: 'center' })
    row?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus({ preventScroll: true })
  }, [focusAction, tool.knownActions])

  async function performAction(action: () => Promise<unknown>) {
    setFailure(false)
    try {
      await action()
      return true
    } catch {
      setFailure(true)
      return false
    }
  }

  const api = window.electronAPI.externalTools
  const test = () => void performAction(() => api.test(tool, undefined, true))
  return (
    <div className="external-tools-add" data-external-tools-page>
      <button type="button" className="external-tools-back" onClick={onBack}><CaretLeft size={13} />{t('externalTools:gallery.back')}</button>
      <header className="external-tools-detail-header">
        <ExternalToolMark toolId={tool.id} service={tool.name} galleryId={tool.galleryId} icon={tool.icon} />
        <div className="external-tools-row-text">
          <h2 className="external-tools-title">{tool.name}</h2>
          {health && <ToolStatus health={health} details />}
        </div>
        <div className="external-tools-button-row">
          {health && <ToolFix health={health}
            onCancel={() => void performAction(() => api.cancelSignIn(tool.id))}
            onSignIn={() => void performAction(() => api.signIn(tool.id))}
            onKey={onEdit} onRetry={health.status === 'not-tried' ? undefined : test} onRegistration={onRegistration} />}
          <button className="external-tools-button" type="button" disabled={health?.status === 'connecting'} onClick={test}>
            {t('externalTools:detail.test')}
          </button>
          <button className="external-tools-button" type="button" onClick={onEdit}>{t('externalTools:detail.edit')}</button>
        </div>
      </header>
      {attention.filter(item => item.item === tool.id).map(item => <SettingsAttentionNote key={item.id} item={item} />)}
      {failure && <p className="external-tools-field-error" role="alert">{t('externalTools:errors.saveFailed')}</p>}
      <div className="external-tools-detail-columns">
        <section ref={section}>
          <h3 className="external-tools-section-label">{t('externalTools:detail.actions', { tool: tool.name })}</h3>
          {tool.knownActions === undefined ? <div className="external-tools-button-row">
            <p className="external-tools-section-hint">{t('externalTools:detail.unknown', { tool: tool.name })}</p>
            <button className="external-tools-button" type="button" disabled={health?.status === 'connecting'} onClick={test}>{t('externalTools:detail.test')}</button>
          </div> : <>
            <p className="external-tools-section-hint">{t('externalTools:detail.actionsHelp')}</p>
            {ACTION_GROUPS.map(group => {
              const actions = tool.knownActions?.filter(action => actionPolicy(tool, action).group === group) ?? []
              if (!actions.length) return null
              return <section key={group} className="external-tools-action-group">
                <h4>{t(`externalTools:actions.${group}`)}</h4>
                <p>{t(hints[group])}</p>
                {actions.map(action => <ToolActionRow key={action.name} tool={tool} action={action}
                  onSetting={setting => void performAction(() => api.setAction(tool.id, action.name, setting))}
                  onMove={target => void performAction(() => api.moveAction(tool.id, action.name, target))} />)}
              </section>
            })}
          </>}
        </section>
        <aside className="external-tools-detail-sidebar">
          <section className="external-tools-detail-card">
            <h3>{t('externalTools:detail.limits')}</h3>
            <ul>
              <li>{t('externalTools:detail.limitAction')}</li>
              <li>{t('externalTools:detail.limitCatchAll')}</li>
              <li>{t('externalTools:detail.limitKnown')}</li>
            </ul>
          </section>
          <section className="external-tools-detail-card">
            <h3>{t('externalTools:detail.connection')}</h3>
            <dl>
              <dt>{t('externalTools:detail.runs')}</dt>
              <dd>{tool.kind === 'program' ? t('externalTools:kind.program') : tool.url}</dd>
              {tool.addedBy && <>
                <dt>{t('externalTools:detail.addedBy')}</dt>
                <dd>{t(`externalTools:detail.source.${tool.addedBy}`)}</dd>
              </>}
              <dt>{t('externalTools:detail.signIn')}</dt>
              <dd>{t(`externalTools:form.${tool.signIn}`)}</dd>
              <dt>{t('externalTools:detail.workspaces')}</dt>
              <dd>{t(workspaceCount ? 'externalTools:detail.allOff' : 'externalTools:detail.all', { count: workspaceCount })}</dd>
            </dl>
            {docs && <a href={docs} onClick={event => { event.preventDefault(); window.electronAPI.openExternalUrl(docs) }}>
              {t('externalTools:detail.docs')} <ArrowUpRight size={12} />
            </a>}
            <div className="external-tools-button-row">
              {tool.signIn === 'browser' && health?.status === 'connected' &&
                <button className="external-tools-button" type="button" onClick={() => void performAction(() => api.signOut(tool.id))}>
                  {t('externalTools:gallery.signOut')}
                </button>}
              <button className="external-tools-button external-tools-danger" type="button" onClick={() => setConfirm(true)}>
                {t('externalTools:detail.remove', { tool: tool.name })}
              </button>
            </div>
          </section>
        </aside>
      </div>
      {confirm && <ConfirmDialog title={t('externalTools:detail.removeQuestion', { tool: tool.name })}
        confirmLabel={t('externalTools:detail.removeAction')} onCancel={() => setConfirm(false)}
        onConfirm={() => void performAction(() => api.remove(tool.id)).then(removed => {
          setConfirm(false)
          if (removed) onBack()
        })}>
        {t('externalTools:detail.removeConfirm')}
      </ConfirmDialog>}
    </div>
  )
}
