// =============================================================================
// ContextChip / ContextPill — the two renderings of a context reference in the
// Pi chat (Build Spec C-10, C-11, C-12).
//
//   ContextChip  — in the composer's attachment strip beside image chips: the
//                  capture's panel icon, focus kind, display label, a remove
//                  control; or the dashed "not attached · sends as text" form
//   ContextPill  — inline in a sent user message: kind + display label; the
//                  dashed "text only" form for a token with no block; hover
//                  shows the C-12 tooltip (capture time and breadcrumb). Never
//                  clickable.
// =============================================================================

import React, { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Trans } from 'react-i18next'
import { useT } from '../../renderer/i18n'
import { FileAudio, FileVideo, LinkBreak, X } from '@phosphor-icons/react'
import { PANEL_ICONS } from '../../renderer/panels/panelIcons'
import { contextKindText, displayLabelFor, focusOf, type ContextEnvelope } from '../../shared/contextCapture'
import type { PanelType } from '../../shared/types'
import type { ComposerContextChip } from './contextAttachments'
import './contextChip.css'

/** A video or audio moment shows its media's icon, as its tab does (Video Support C-12, C-13). */
function momentMedia(envelope: ContextEnvelope | undefined): 'video' | 'audio' | null {
  if (!envelope) return null
  const focus = focusOf(envelope)
  const media = focus.kind === 'moment' ? (focus.detail as { media?: unknown } | undefined)?.media : undefined
  return media === 'video' || media === 'audio' ? media : null
}

export function PanelGlyph({ panelType, size, envelope }: { panelType: PanelType | null; size: number; envelope?: ContextEnvelope }): React.JSX.Element | null {
  if (!panelType) return null
  const media = momentMedia(envelope)
  const Icon = media === 'video' ? FileVideo : media === 'audio' ? FileAudio : PANEL_ICONS[panelType]
  const token = panelType === 'contextReadout' ? 'context' : panelType
  return (
    <span className="ctx-icon" data-panel={panelType} style={{ ['--ctx-panel-color' as string]: `var(--panel-${token}, var(--text-secondary))` }} aria-hidden="true">
      <Icon size={size} />
    </span>
  )
}

export function ContextChip({ chip, onRemove }: { chip: ComposerContextChip; onRemove?: (key: string) => void }): React.JSX.Element {
  const t = useT()
  if (!chip.attached) {
    return (
      <div className="ctx-chip" data-testid="context-chip" data-attached="false" data-kind={chip.kind} title={t('agent:contextChip.detached.tooltip', { token: chip.token })}>
        <span className="ctx-icon" data-broken="" aria-hidden="true"><LinkBreak size={13} /></span>
        <span className="ctx-kind" data-broken="">{t('agent:contextChip.detached.kind')}</span>
        <span className="ctx-label">{t('agent:contextChip.detached.label', { label: chip.label })}</span>
      </div>
    )
  }
  return (
    <div className="ctx-chip" data-testid="context-chip" data-attached="true" data-kind={chip.kind} data-key={chip.key}>
      <PanelGlyph panelType={chip.panelType} size={13} envelope={chip.envelope} />
      <span className="ctx-kind">{chip.kind}</span>
      <span className="ctx-label" title={chip.label}>{chip.label}</span>
      <button type="button" className="ctx-remove" aria-label={t('agent:contextChip.remove')} onClick={() => onRemove?.(chip.key)}>
        <X size={9} />
      </button>
    </div>
  )
}

/** `HH:MM:SS` local. */
function clockWithSeconds(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function PillTooltip({ envelope, anchor }: { envelope: ContextEnvelope; anchor: DOMRect }): React.JSX.Element {
  const labels = envelope.path.map((level) => level.label)
  return createPortal(
    <div className="ctx-tooltip" role="tooltip" data-testid="context-pill-tooltip" style={{ top: anchor.bottom + 6, left: anchor.left + anchor.width / 2 }}>
      <div className="ctx-tooltip-head"><Trans ns="agent" i18nKey="contextChip.tooltipHead" values={{ time: clockWithSeconds(envelope.capturedAt) }} components={{ b: <b /> }} /></div>
      <div className="ctx-tooltip-crumbs" data-testid="context-pill-breadcrumb">
        {labels.map((label, index) => (
          <React.Fragment key={index}>
            {index > 0 && <span className="ctx-tooltip-sep" aria-hidden="true">›</span>}
            {index === labels.length - 1 ? <span className="ctx-tooltip-focus">{label}</span> : <span>{label}</span>}
          </React.Fragment>
        ))}
      </div>
    </div>,
    document.body,
  )
}

export function ContextPill({ envelope, kind, label }: { envelope: ContextEnvelope | null; kind: string; label: string }): React.JSX.Element {
  const t = useT()
  const [anchor, setAnchor] = useState<DOMRect | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const show = (event: React.MouseEvent): void => {
    if (!envelope) return
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
    timer.current = setTimeout(() => setAnchor(rect), 250)
  }
  const hide = (): void => {
    if (timer.current) clearTimeout(timer.current)
    timer.current = null
    setAnchor(null)
  }
  if (!envelope) {
    return (
      <span className="ctx-pill" data-testid="context-pill" data-attached="false" data-kind={kind}>
        <span className="ctx-icon" data-broken="" aria-hidden="true"><LinkBreak size={11} /></span>
        <span className="ctx-kind" data-broken="">{t('agent:contextChip.textOnly')}</span>
        <span className="ctx-label">{label}</span>
      </span>
    )
  }
  const focus = focusOf(envelope)
  return (
    <span
      className="ctx-pill"
      data-testid="context-pill"
      data-attached="true"
      data-kind={focus.kind}
      data-ref={`${focus.kind}:${focus.id ?? 'null'}`}
      onMouseEnter={show}
      onMouseLeave={hide}
    >
      <PanelGlyph panelType={envelope.rendering.panel?.type ?? null} size={11} envelope={envelope} />
      <span className="ctx-kind">{contextKindText(focus.kind, envelope)}</span>
      <span className="ctx-label">{displayLabelFor(envelope)}</span>
      {anchor && <PillTooltip envelope={envelope} anchor={anchor} />}
    </span>
  )
}
