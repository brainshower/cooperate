// The installed list follows registry notifications. The header action belongs to
// this list so a joined server's read-only settings never offer local import.
import { DownloadSimple } from '@phosphor-icons/react'
import { createPortal } from 'react-dom'
import { accessSummary } from '../../shared/extensionDeclaration'
import { ConfirmDialog } from '../ui/ConfirmDialog'
import { useEffect, useRef, useState } from 'react'
import type { ExtensionImportReview, ExtensionTransferRequest, ExtensionView } from '../../shared/extensionData'
import { ensureExtensionsStarted, readyExtensions, useExtensionsStore } from '../stores/extensionsStore'
import { useT } from '../i18n'
import { EXTENSION_BUTTON, ExtensionEntry } from './ExtensionEntry'
import { RemoveExtensionDialog } from './RemoveExtensionDialog'
import { clearExtensionEntryRequest, extensionEntryId, requestExtensionEntry, useExtensionEntryFocus } from './extensionEntryFocus'
import { ServedExtensionsList, useServedLists } from './ServedLists'

export function ExtensionsSettings({ actions }: { actions?: HTMLElement | null }) {
  // While a joined workspace is in front: the server's list, read only (Always-On Server, Parked 30 B).
  const served = useServedLists()
  return served ? <ServedExtensionsList {...served} /> : <ExtensionsHere actions={actions} />
}

function ExtensionsHere({ actions }: { actions?: HTMLElement | null }) {
  const t = useT()
  const installed = useExtensionsStore(state => state.installed)
  const loaded = useExtensionsStore(state => state.installedLoaded)
  const wanted = useExtensionEntryFocus(state => state.extensionId)
  const [removing, setRemoving] = useState<ExtensionView | null>(null)
  const [review, setReview] = useState<ExtensionImportReview | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const active = useRef(false)
  const pending = useRef<string | null>(null)
  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (pending.current) void window.electronAPI.extensionTransfer({ action: 'finish', token: pending.current, approve: false }).catch(() => {})
    }
  }, [])

  async function run(request: ExtensionTransferRequest, button?: HTMLButtonElement) {
    if (active.current) return
    active.current = true
    if (button) trigger.current = button
    pending.current = null
    setBusy(true)
    setNotice(null)
    setReview(null)
    try {
      const result = await window.electronAPI.extensionTransfer(request)
      if (!mounted.current) {
        if (result.kind === 'review') await window.electronAPI.extensionTransfer({ action: 'finish', token: result.token, approve: false })
        return
      }
      switch (result.kind) {
        case 'review':
          pending.current = result.token
          setReview(result)
          break
        case 'installed':
          await useExtensionsStore.getState().refresh()
          requestExtensionEntry(result.id)
          setNotice({ text: t('settings:extensions.transfer.installed') })
          break
        case 'unchanged': setNotice({ text: t('settings:extensions.transfer.unchanged') }); break
        case 'exported': setNotice({ text: t('settings:extensions.transfer.exported') }); break
        case 'error': setNotice({ text: result.message, error: true }); break
      }
    } catch {
      setNotice({ text: t('settings:extensions.transfer.failed'), error: true })
    } finally {
      active.current = false
      setBusy(false)
    }
  }
  useEffect(() => {
    if (!busy && !review && trigger.current) {
      trigger.current.focus({ preventScroll: true })
      trigger.current = null
    }
  }, [busy, review, notice])
  const list = useRef<HTMLDivElement>(null)
  const extensions = readyExtensions(installed)
  useEffect(() => { ensureExtensionsStarted() }, [])

  // A card's Manage button asks for one entry: bring it into view once it is drawn.
  const wantedDrawn = !!wanted && extensions.some(extension => extension.id === wanted)
  useEffect(() => {
    if (!wanted) return
    if (!wantedDrawn) { if (loaded) clearExtensionEntryRequest(); return }
    const entry = list.current?.querySelector<HTMLElement>(`[id=${JSON.stringify(extensionEntryId(wanted))}]`)
    clearExtensionEntryRequest()
    if (!entry) return
    entry.scrollIntoView?.({ block: 'nearest' })
    entry.setAttribute('data-settings-highlight', '')
    const view = entry.ownerDocument.defaultView ?? window
    view.setTimeout(() => entry.removeAttribute('data-settings-highlight'), 2300)
  }, [wanted, wantedDrawn, loaded])

  const remove = (extension: ExtensionView) => {
    setRemoving(null)
    void window.electronAPI.extensionRemove(extension.id)
      .catch(() => undefined)
      .then(() => useExtensionsStore.getState().refresh())
  }

  const open = <button type="button" data-testid="extension-import" disabled={busy}
    className={`${EXTENSION_BUTTON} gap-1.5 self-start text-primary`} onClick={event => void run({ action: 'pick' }, event.currentTarget)}>
    <DownloadSimple size={14} />{t('settings:extensions.transfer.open')}
  </button>
  return <div data-anchor="extensions" ref={list} className="flex flex-col gap-[18px]">
    {actions ? createPortal(open, actions) : open}
    {notice && <p role={notice.error ? 'alert' : 'status'} data-testid={notice.error ? 'extension-transfer-error' : 'extension-transfer-status'}
      className={notice.error ? 'text-status-failed' : 'text-secondary'}>{notice.text}</p>}
    {extensions.map(extension => <ExtensionEntry key={extension.id} extension={extension} busy={busy}
      onExport={button => void run({ action: 'export', id: extension.id }, button)} onRemove={() => setRemoving(extension)} />)}
    {review && <ConfirmDialog variant="primary"
      title={review.installedVersion ? t('settings:extensions.transfer.replaceTitle') : t('settings:extensions.transfer.title')}
      confirmLabel={review.installedVersion ? t('settings:extensions.transfer.replace') : t('settings:extensions.transfer.confirm')}
      onCancel={() => void run({ action: 'finish', token: review.token, approve: false })}
      onConfirm={() => void run({ action: 'finish', token: review.token, approve: true })}>
      <div className="flex max-h-[50vh] flex-col gap-2.5 overflow-auto break-words">
        <p><strong className="text-primary">{review.name}</strong> {t('settings:extensions.transfer.version', { version: review.version })}</p>
        {review.sourceVersion !== review.version && <p>{t('settings:extensions.transfer.source', { version: review.sourceVersion })}</p>}
        {review.installedVersion && <p>{t('settings:extensions.transfer.previous', { version: review.installedVersion })}</p>}
        {!!review.access.length && <p>{accessSummary(review.access)}</p>}
        {!!review.added.length && <p><strong>{t('settings:extensions.transfer.extra')}</strong> {accessSummary(review.added)}</p>}
        <p>{t('settings:extensions.transfer.trust')}</p>
      </div>
    </ConfirmDialog>}
    {loaded && extensions.length === 0 && <p data-extensions-empty className="m-0 text-[12.5px] text-[var(--text-muted)]">{t('settings:extensions.empty')}</p>}
    {removing && <RemoveExtensionDialog extension={removing} onCancel={() => setRemoving(null)} onRemove={() => remove(removing)} />}
  </div>
}
