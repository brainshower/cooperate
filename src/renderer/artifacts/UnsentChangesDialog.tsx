// Unsent changes (Build Spec C-20, REQ-030): "Send your changes to the agent?"
// on the ConfirmDialog frame, with Cancel (focused), Discard and Send. Escape is
// Cancel. While it sends, the buttons wait; a failed send keeps the dialog and
// says why. At quit one dialog lists every affected artifact by label.
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { useHostWindow } from '../lib/hostWindow'
import { Modal, btn } from '../ui/Modal'
import { useT } from '../i18n'
import { confirmUnsentChangesAtQuit, reportUnsentChanges, setUnsentViewer, settleAllUnsentChanges, useUnsentChanges } from './unsentChanges'
import { dropReplacedHeldChanges } from './viewerChanges'

/** The ConfirmDialog frame: one strong edge, no outer ring. */
const SURFACE = 'rounded-xl bg-surface-1 border border-strong shadow-[0_24px_64px_-12px_var(--shadow-node)]'
/** How many artifacts the quit form names before "and N more". */
export const UNSENT_LABEL_LIMIT = 5

export interface UnsentChangesDialogProps {
  /** The artifacts with unsent changes: one when closing or reloading, all of them at quit. */
  labels: string[]
  onCancel: () => void
  onDiscard: () => void
  /** Sends; resolves the reason it failed, or null once everything was sent. */
  onSend: () => Promise<string | null>
}

export function UnsentChangesDialog({ labels, onCancel, onDiscard, onSend }: UnsentChangesDialogProps) {
  const t = useT()
  const titleId = useId()
  const { doc } = useHostWindow()
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => { cancel.current?.focus() }, [])
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); onCancel() } }
    doc.addEventListener('keydown', key, true)
    return () => doc.removeEventListener('keydown', key, true)
  }, [doc, onCancel])
  const live = useRef(true)
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])
  const send = async () => {
    if (sending) return
    setSending(true); setError(null)
    const failed = await onSend().catch(reason => reason instanceof Error ? reason.message : String(reason))
    if (!live.current) return
    setSending(false)
    if (failed) setError(failed)
  }
  const shown = labels.slice(0, UNSENT_LABEL_LIMIT)
  const more = labels.length - shown.length
  return <Modal ariaLabelledBy={titleId} onClose={onCancel} width={460} zClassName="z-[100010]" bodyClassName="p-6" surfaceClassName={SURFACE} closeOnEscape={false} dismissable={false}>
    <div data-artifact-unsent-dialog>
      <h3 id={titleId} className="mb-2.5 text-base font-semibold text-primary">{t('panels:artifact.unsent.title')}</h3>
      <div data-artifact-unsent-text className="text-[13.5px] leading-[20.25px] text-secondary">
        {labels.length === 1 ? <p>{t('panels:artifact.unsent.one', { label: labels[0] })}</p> : <ul>
          {shown.map((label, index) => <li key={index} data-artifact-unsent-label className="truncate">{label}</li>)}
          {more > 0 && <li data-artifact-unsent-more>{t('panels:artifact.unsent.more', { count: more })}</li>}
        </ul>}
      </div>
      {error && <p data-artifact-unsent-error role="alert" className="mt-3 text-[12px] text-status-failed">{error}</p>}
      <div className="mt-5 flex justify-end gap-2.5">
        <button ref={cancel} type="button" data-focus-default className={`${btn.secondary} focus:outline focus:outline-2 focus:outline-offset-2 focus:outline-[var(--border-focus)]`} onClick={onCancel}>{t('common:actions.cancel')}</button>
        <button type="button" className={btn.dangerOutline} disabled={sending} onClick={onDiscard}>{t('panels:artifact.unsent.discard')}</button>
        <button type="button" className={btn.primary} disabled={sending} onClick={() => { void send() }}>{t('panels:artifact.unsent.send')}</button>
      </div>
    </div>
  </Modal>
}

/** Shows the question for this window, and answers a quit that asks it. One per window. */
export function UnsentChangesHost() {
  const prompt = useUnsentChanges(state => state.prompt)
  const viewers = useUnsentChanges(state => state.viewers)
  useEffect(() => {
    // A reloaded window starts with nothing unsent; main may still hold its old list.
    reportUnsentChanges()
    const offQuit = window.electronAPI?.onArtifactUnsentQuit?.(request => {
      void confirmUnsentChangesAtQuit(request?.others ?? []).catch(() => true).then(proceed => window.electronAPI.artifactUnsentQuitDone(proceed))
    })
    // Another window's quit dialog was answered for this window's changes too.
    const offSettle = window.electronAPI?.onArtifactUnsentSettle?.(action => settleAllUnsentChanges(action))
    // A new version of an artifact whose viewer is away replaces its held changes (REQ-030.3).
    const offChanged = window.electronAPI?.onArtifactChanged?.(payload => { void dropReplacedHeldChanges(payload) })
    return () => { offQuit?.(); offSettle?.(); offChanged?.() }
  }, [])
  if (!prompt) return null
  // Those already sent (a send that stopped part-way) are no longer asked about.
  const pending = prompt.viewers.filter(viewer => viewers[viewer.panelId])
  const { elsewhere } = prompt
  const own = (pending.length || elsewhere ? pending : prompt.viewers).map(viewer => viewer.label)
  return <UnsentChangesDialog
    labels={[...own, ...(elsewhere?.labels ?? [])]}
    onCancel={() => prompt.resolve(false)}
    onDiscard={() => {
      for (const viewer of pending) { viewer.discard(); setUnsentViewer(viewer.panelId, null) }
      void (elsewhere?.discard() ?? Promise.resolve()).catch(() => undefined).then(() => prompt.resolve(true))
    }}
    onSend={async () => {
      for (const viewer of pending) {
        const failed = await viewer.send()
        if (failed) return failed
        setUnsentViewer(viewer.panelId, null)
      }
      // The other windows' changes go with the same Send; one that fails keeps the dialog and says why.
      const failed = elsewhere ? await elsewhere.send().catch(error => error instanceof Error ? error.message : String(error)) : null
      if (failed) return failed
      prompt.resolve(true)
      return null
    }} />
}
