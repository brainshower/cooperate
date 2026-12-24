import { useState, type MouseEventHandler } from 'react'
import { HandPalm, X } from '@phosphor-icons/react'
import { Tooltip } from '../ui/Tooltip'
import { dismissNeedsYou } from '../interrupts/interruptStore'
import { useT } from '../i18n'

export function NeedsYouPill({ onClick, onDismiss, panelId, label, header = false, narrow = false, placement = 'overlay' }: { onClick?: MouseEventHandler<HTMLButtonElement>; onDismiss?: () => void; panelId?: string; label?: string; header?: boolean; narrow?: boolean; placement?: 'overlay' | 'status-line' }) {
  const t = useT()
  const requestLabel = label ?? t('panels:needsYou.label')
  const [hover, setHover] = useState(false)
  if (!onClick) return <span data-needs-you-pill className="needs-you-pill needs-you-pill-inline" aria-label={requestLabel} data-testid="needs-you-pill">
    <HandPalm size={12} weight="bold" aria-hidden="true" />
    {!narrow && <span>{requestLabel}</span>}
  </span>
  const height = header ? 22 : 24
  // Status lines start at the content edge; reserve hover space on the right.
  const growsRight = !header && placement === 'status-line'
  return <span data-needs-you-pill className="relative inline-flex shrink-0" style={{ paddingLeft: header ? 20 : undefined, paddingRight: growsRight && hover ? 22 : undefined }} onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)} onFocus={() => setHover(true)} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setHover(false) }}>
    <span className="inline-flex items-center" style={{ position: 'relative', transform: hover && !growsRight ? 'translateX(-20px)' : undefined }}>
      <button type="button" data-panel-needs-input aria-label={requestLabel}
        className={`${header ? 'bg-transparent' : 'needs-you-pill'} inline-flex shrink-0 items-center whitespace-nowrap focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2`}
        style={{ height, padding: header ? '0 8px' : '0 9px', gap: 5, borderRadius: hover ? '9px 0 0 9px' : header ? 9 : 10, border: '1px solid var(--status-needs-input)', fontSize: header ? 11 : 12, fontWeight: 650, lineHeight: '18px', color: 'var(--text-primary)', outlineColor: 'var(--status-needs-input)' }} onClick={onClick}
        data-testid={header ? 'panel-needs-input' : 'panel-needs-input-pill'}>
        <HandPalm size={14} weight="bold" style={{ color: 'var(--status-needs-input)', flexShrink: 0 }} />
        {!narrow && <span>{requestLabel}</span>}
      </button>
      <Tooltip label={t('panels:needsYou.dismiss')} placement="top" align="end"><button type="button" aria-label={t('panels:needsYou.dismiss')} data-needs-you-dismiss style={{ position: 'absolute', left: header || growsRight ? '100%' : 'calc(100% - 2px)', width: header ? 20 : 22, height: header ? 20 : 22, top: 1, display: hover ? 'inline-flex' : 'none', alignItems: 'center', justifyContent: 'center', border: '1px solid var(--status-needs-input)', borderLeft: '1px solid color-mix(in srgb, var(--status-needs-input) 50%, transparent)', borderRadius: header ? '0 8px 8px 0' : '0 9px 9px 0', color: 'var(--text-primary)', background: 'color-mix(in srgb, var(--status-needs-input) 14%, transparent)' }} onClick={event => { event.stopPropagation(); if (onDismiss) onDismiss(); else if (panelId) void dismissNeedsYou(panelId) }}><X size={12} /></button></Tooltip>
    </span>
  </span>
}
