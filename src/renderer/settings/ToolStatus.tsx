import { useRef } from 'react'
import { useT } from '../i18n'
import { toolHealthFix, toolHealthLink, toolStatusLabels } from '../../shared/externalTools/health'
import type { ToolHealth } from '../../shared/externalTools/types'
import { messageText } from '../../shared/i18n'
import { NodePopover, useNodePopover } from '../../agent/renderer/AgentPanelChrome'

export function ToolStatus({ health, details = false }: { health: ToolHealth; details?: boolean }) {
  const t = useT()
  const label = details && health.account && health.status === 'connected'
    ? t('externalTools:detail.account', { account: health.account })
    : t(toolStatusLabels[health.status])
  return <span className="external-tools-status" data-status={health.status}>
    <span aria-hidden="true" />
    {details && health.status === 'connected' && health.actionCount !== undefined
      ? t('externalTools:detail.statusSummary', { status: label, actions: t('externalTools:detail.actionCount', { count: health.actionCount }) })
      : label}
  </span>
}

export function ToolFix({ health, onSignIn, onKey, onRetry, onCancel, onRegistration }: {
  health: ToolHealth
  onSignIn?: () => void
  onKey?: () => void
  onRetry?: () => void
  onCancel?: () => void
  onRegistration?: () => void
}) {
  const t = useT()
  const anchor = useRef<HTMLButtonElement>(null)
  const { open, setOpen, popoverRef, pos, portalTarget } = useNodePopover(anchor, rect => ({ left: rect.left, gap: 6, height: 96 }))
  const docs = toolHealthLink(health)
  const action = health.status === 'needs-sign-in' ? onSignIn : health.status === 'needs-key' ? onKey
    : health.status === 'not-tried' ? onRetry : undefined
  const fix = toolHealthFix(health)
  if (health.status === 'connecting' && onCancel) {
    return <button type="button" className="external-tools-button" onClick={onCancel}>{t('externalTools:gallery.cancel')}</button>
  }
  if (action && fix) return <button type="button" className="external-tools-button" onClick={action}>{t(fix)}</button>
  if (health.status !== 'not-working' || !health.reason) return null
  return (
    <div className="external-tools-button-row">
      {onRetry && health.reason.key === 'externalTools:health.figmaClosed' &&
        <button type="button" className="external-tools-button" onClick={onRetry}>{t('externalTools:health.retry')}</button>}
      <button type="button" className="external-tools-button" ref={anchor} aria-expanded={open} onClick={() => setOpen(!open)}>
        {t('externalTools:health.howToFix')}
      </button>
      {open && <NodePopover popoverRef={popoverRef} pos={pos} portalTarget={portalTarget} width={260} bodyClassName="external-tools-fix">
        <div>{messageText(health.reason)}</div>
        {health.reason.key === 'externalTools:health.oauthUnconfigured' && onRegistration &&
          <button className="external-tools-back" type="button" onClick={() => { setOpen(false); onRegistration() }}>
            {t('externalTools:form.registeredClient')}
          </button>}
        {docs && <a href={docs} onClick={event => { event.preventDefault(); window.electronAPI.openExternalUrl(docs) }}>
          {t('externalTools:health.fixDocs')}
        </a>}
      </NodePopover>}
    </div>
  )
}
