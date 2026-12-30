// What an extension panel shows in place of the extension (Build Spec C-5, C-6,
// C-7; REQ-018, REQ-013.2): broken, with Ask the agent to fix, Reload and Show error;
// removed; works only in local workspaces; and the item no longer being there.
import { Warning } from '@phosphor-icons/react'
import { useState } from 'react'
import { btn } from '../ui/Modal'
import { useT } from '../i18n'

export const stateBody = 'flex h-full flex-col items-center justify-center overflow-auto bg-surface-0 p-8 text-center'
export const stateTitle = 'text-[14px] font-semibold text-primary'
export const stateLine = 'max-w-[420px] text-[12.5px] text-[var(--text-muted)]'
/** The removed state's line says where the user's records are: it reads as text, not as a caption (Board 02). */
const REMOVED_LINE = 'max-w-[420px] text-[12.5px] leading-[18.75px] text-secondary'

/** Without `onFix`, what went wrong isn't the extension's to fix. */
export function BrokenState({ title, error, fixDisabled = false, onFix, reloading, onReload }: {
  title?: string; error: string; fixDisabled?: boolean; onFix?: () => void; reloading: boolean; onReload: () => void
}) {
  const t = useT()
  const [shown, setShown] = useState(false)
  return <div data-extension-state="broken" className={`${stateBody} gap-[14px]`}>
    <Warning size={28} aria-hidden className="shrink-0 text-[var(--status-failed)]" />
    <p className={stateTitle}>{title ?? t('extensions:states.broken.title')}</p>
    <div className="flex flex-wrap items-center justify-center gap-2">
      {onFix && <button type="button" className={btn.primary} disabled={fixDisabled} onClick={onFix}>{t('extensions:states.broken.fix')}</button>}
      <button type="button" className={btn.secondary} disabled={reloading} onClick={onReload}>{t('extensions:states.broken.reload')}</button>
    </div>
    <button type="button" className={btn.ghost} aria-expanded={shown} onClick={() => setShown(value => !value)}>
      {shown ? t('extensions:states.broken.hideError') : t('extensions:states.broken.showError')}
    </button>
    {shown && <pre data-extension-error className="max-h-[40%] w-[min(560px,calc(100%-64px))] shrink-0 select-text overflow-auto whitespace-pre-wrap rounded-[8px] border border-subtle bg-surface-2 px-3 py-[10px] text-left font-mono text-[11.5px] leading-[1.5] text-secondary">
      {error}
    </pre>}
  </div>
}

/** `records` and `name` are what the line names; without both there is only the title. */
export function RemovedState({ records, name }: { records?: string; name?: string }) {
  const t = useT()
  return <div data-extension-state="removed" className={`${stateBody} gap-[14px]`}>
    <p className={stateTitle}>{t('extensions:states.removed.title')}</p>
    {records && name && <p className={REMOVED_LINE}>{t('extensions:states.removed.line', { records, name })}</p>}
  </div>
}

export function LocalOnlyState({ name }: { name: string }) {
  const t = useT()
  return <div data-extension-state="local-only" className={`${stateBody} gap-[14px]`}>
    <p className={stateTitle}>{t('extensions:states.localOnly.title', { name })}</p>
  </div>
}

/** A joined workspace's server hasn't the extension (Build Spec C-19 row 3; REQ-030 AC7): the
 *  local-only box with one line under it. Nothing starts anywhere. */
export function NotOnServerState({ name, server }: { name: string; server: string }) {
  const t = useT()
  return <div data-extension-state="not-on-server" className={`${stateBody} gap-[10px]`}>
    <p className={stateTitle}>{t('extensions:states.notOnServer.title', { name, server })}</p>
    <p className={stateLine}>{t('extensions:states.notOnServer.line', { server })}</p>
  </div>
}

/** This computer has never had the extension (no tombstone): a panel of it that came with a shared
 *  layout, on the server's own window (Build Spec C-19 "Not changed", DGAP-030). The not-on-server
 *  box with this computer's wording; nothing starts. */
export function NotInstalledState({ name }: { name: string }) {
  const t = useT()
  return <div data-extension-state="not-installed" className={`${stateBody} gap-[10px]`}>
    <p className={stateTitle}>{t('extensions:states.notInstalled.title', { name })}</p>
  </div>
}

/** The item was deleted, or (`missing`) its folder is no longer where it was saved. */
export function ItemNotFoundState({ missing = false }: { missing?: boolean }) {
  const t = useT()
  return <div data-extension-state="not-found" className={`${stateBody} gap-[10px]`}>
    <p className={stateTitle}>{missing ? t('extensions:states.notFound.missingTitle') : t('extensions:states.notFound.title')}</p>
    <p className={stateLine}>{missing ? t('extensions:states.notFound.missingLine') : t('extensions:states.notFound.line')}</p>
  </div>
}
