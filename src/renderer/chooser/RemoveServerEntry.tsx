// =============================================================================
// Remove a server's workspace from its list: the confirm step (Build Spec C-36;
// REQ-024 AC4, AC5). It leaves the list on every computer; nothing on the server
// is deleted. Can't reach the server: it says so and nothing is removed.
// =============================================================================

import { useEffect, useRef, useState } from 'react'
import { CaretLeft, WarningCircle } from '@phosphor-icons/react'
import { useT } from '../i18n'
import { btn } from '../ui/Modal'

export function RemoveServerEntry({ workspace, server, onRemove, onBack }: {
  workspace: string
  server: string
  /** Resolves to whether the server took it off its list. */
  onRemove: () => Promise<boolean>
  onBack: () => void
}) {
  const t = useT()
  const cancelRef = useRef<HTMLButtonElement>(null)
  const [state, setState] = useState<'confirm' | 'removing' | 'unreachable'>('confirm')
  const unreachable = state === 'unreachable'
  // Cancel is focused at first, and again when the server can't be reached (as Forget's F3).
  useEffect(() => { cancelRef.current?.focus() }, [unreachable])
  const remove = async () => {
    setState('removing')
    const removed = await onRemove().catch(() => false)
    if (!removed) setState('unreachable')
  }
  return (
    <div data-chooser-step="remove-server-entry" onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onBack() } }}>
      <div className="flex items-center gap-[10px] px-6 pb-2 pt-5">
        <button type="button" data-chooser-back aria-label={t('workspace:chooser.back')} className={`${btn.secondary} w-8 px-0`} onClick={onBack}>
          <CaretLeft size={16} />
        </button>
        <h1 className="min-w-0 text-[18px] font-semibold leading-[26px] tracking-[-0.1px] text-primary">
          {t('workspace:chooser.removeServerEntry.title', { workspace, server })}
        </h1>
      </div>
      <div className="flex flex-col gap-4 px-6 pt-3">
        <p className="text-[14px] leading-[21px] text-secondary">{t('workspace:chooser.removeServerEntry.body', { server })}</p>
        {state === 'unreachable' && (
          <div role="alert" className="flex items-start gap-2 rounded-lg border bg-danger-tint border-danger px-3 py-2.5 text-[13px] leading-[19px] text-secondary">
            <WarningCircle size={15} className="mt-0.5 flex-none text-status-failed" />
            {t('workspace:chooser.removeServerEntry.unreachable', { server })}
          </div>
        )}
      </div>
      <div className="flex items-center justify-end gap-2 p-6">
        <button ref={cancelRef} type="button" className={btn.secondary} onClick={onBack}>{t('common:actions.cancel')}</button>
        <button type="button" className={btn.dangerOutline} disabled={state === 'removing'} onClick={() => { void remove() }}>
          {t('workspace:chooser.removeServerEntry.confirm')}
        </button>
      </div>
    </div>
  )
}
