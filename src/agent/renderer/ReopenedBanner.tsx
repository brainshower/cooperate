// Build Spec C-20 — a reopened closed agent (REQ-036): the read-only banner
// under the header, and "Read-only" + Continue this agent in the composer slot.

import { useState } from 'react'
import { Play } from '@phosphor-icons/react'
import { FOCUS_RING } from './header/focusRing'
import { useT } from '../../renderer/i18n'

export function ReopenedBanner() {
  const t = useT()
  return (
    <div data-reopened-banner className="flex flex-shrink-0 items-center" style={{ gap: 8, padding: '7px 12px', borderBottom: '1px solid var(--border-subtle)', background: 'var(--surface-2)', fontSize: 11.5, color: 'var(--text-secondary)' }} data-testid="reopened-banner">
      {t('chat:thread.readOnly.banner')}
    </div>
  )
}

/** Replaces the composer input. A failed continue keeps the panel read-only and
 *  shows the existing error beside a still-enabled button (REQ-036 AC4). */
export function ReadOnlyComposer({ onContinue }: { onContinue?: () => Promise<boolean> }) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const run = async () => {
    if (!onContinue) return
    setBusy(true)
    setFailed(false)
    let ok = false
    try { ok = await onContinue() } catch { ok = false }
    setBusy(false)
    if (!ok) setFailed(true)
  }
  return (
    <div data-read-only-composer className="flex flex-shrink-0 flex-wrap items-center justify-center"
      style={{ margin: '0 10px 10px', borderRadius: 16, border: '1px solid var(--border-strong)', background: 'var(--surface-1)', gap: 12, padding: '10px 12px' }} data-testid="read-only-composer">
      <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>{t('chat:thread.readOnly.label')}</span>
      {onContinue && <button type="button" onClick={() => { void run() }} disabled={busy} className={`inline-flex items-center contrast-fill [--contrast-fill:color-mix(in_srgb,rgb(var(--agent-rgb))_90%,var(--surface-1))] ${FOCUS_RING}`}
        style={{ height: 26, padding: '0 11px', gap: 6, borderRadius: 8, fontSize: 12, fontWeight: 600, border: 'none' }}>
        <Play size={12} weight="fill" />{t('chat:thread.readOnly.continue')}
      </button>}
      {failed && <span data-continue-error role="alert" style={{ fontSize: 11.5, color: 'var(--status-failed)' }}>{t('chat:thread.readOnly.continueFailed')}</span>}
    </div>
  )
}
