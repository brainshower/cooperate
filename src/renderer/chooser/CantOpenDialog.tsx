// =============================================================================
// "Can't open" (Build Spec C-45; REQ-032): a workspace chosen to open that
// can't be, said once, naming it, with why: its folder here is gone, its folder
// on the server is gone (both with Remove from list and Close), or its server
// can't be reached (the connection's own message, Close only: the entry is
// fine). The entry stays unless removed. On the shipped confirm dialog's frame.
// =============================================================================

import { useEffect, useId, useLayoutEffect, useRef } from 'react'
import { create } from 'zustand'
import { useT } from '../i18n'
import { messageText, t as translate, type MessageRef } from '../../shared/i18n'
import { Modal, btn } from '../ui/Modal'
import { CONFIRM_SURFACE } from '../ui/ConfirmDialog'
import type { OpenFailure } from '../../shared/workspaceChooser'

interface CantOpenQueue {
  failures: OpenFailure[]
  /** Said one after another, each once (AC4). */
  add: (failures: OpenFailure[]) => void
  next: () => void
}

export const useCantOpenStore = create<CantOpenQueue>(set => ({
  failures: [],
  add: failures => set(state => ({ failures: [...state.failures, ...failures] })),
  next: () => set(state => ({ failures: state.failures.slice(1) })),
}))

/** Why it can't be opened, in the person's words. */
export function cantOpenReason(failure: OpenFailure): string {
  switch (failure.reason) {
    case 'folder-missing': return translate('workspace:chooser.cantOpen.localGone', { path: failure.path ?? failure.rootPath })
    case 'server-folder-missing': return translate('workspace:chooser.cantOpen.serverFolderGone', { path: failure.path ?? failure.rootPath, server: failure.server ?? '' })
    case 'server-unreachable':
      return failure.messageRef ? messageText(failure.messageRef as MessageRef) : translate('workspace:chooser.failure.cantReach', { server: failure.server ?? '' })
    case 'server-unknown': return translate('workspace:chooser.failure.cantReach', { server: failure.server ?? failure.name })
    // Shown as Sign in again (S2) or A3, not here; said as the server's own words if one comes without its record.
    case 'sign-in-refused': return translate('workspace:chooser.signInAgain.body', { server: failure.server ?? failure.name })
    case 'identity-changed': return translate('workspace:chooser.identityChanged.note', { server: failure.server ?? failure.name })
  }
}

export function CantOpenDialog({ onRemove }: {
  /** Remove from list, as the list's own does; resolves when done. */
  onRemove: (remove: NonNullable<OpenFailure['remove']>) => Promise<unknown>
}) {
  const t = useT()
  const failure = useCantOpenStore(state => state.failures[0])
  const next = useCantOpenStore(state => state.next)
  const titleId = useId()
  const closeRef = useRef<HTMLButtonElement>(null)

  useLayoutEffect(() => { closeRef.current?.focus() }, [failure])
  useEffect(() => {
    if (!failure) return
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); next() } }
    document.addEventListener('keydown', key, true)
    return () => document.removeEventListener('keydown', key, true)
  }, [failure, next])

  if (!failure) return null
  const remove = failure.remove
  return (
    <Modal key={`${failure.rootPath}:${failure.reason}`} ariaLabelledBy={titleId} onClose={next} width={460} zClassName="z-[100010]" bodyClassName="p-6" surfaceClassName={CONFIRM_SURFACE} closeOnEscape={false}>
      <div data-cant-open role="alertdialog" aria-labelledby={titleId}>
        <h3 id={titleId} className="mb-2.5 text-base font-semibold text-primary">{t('workspace:chooser.cantOpen.title', { workspace: failure.name })}</h3>
        <div data-cant-open-reason className="text-[13.5px] leading-[20.25px] text-secondary [overflow-wrap:anywhere]">{cantOpenReason(failure)}</div>
        <div className="mt-5 flex justify-end gap-2.5">
          {remove && (
            <button type="button" data-cant-open-remove className={btn.secondary} onClick={() => { void onRemove(remove).finally(next) }}>
              {t('workspace:chooser.removeFromList')}
            </button>
          )}
          <button ref={closeRef} type="button" data-cant-open-close className={btn.primary} onClick={next}>{t('workspace:chooser.cantOpen.close')}</button>
        </div>
      </div>
    </Modal>
  )
}
