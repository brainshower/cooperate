// What an extension panel shows in place of the extension (Build Spec C-5, C-6,
// C-7; REQ-018, REQ-013.2): broken, with Ask the agent to fix, Reload and Show error;
// removed; works only in local workspaces; and the item no longer being there.
import type { HTMLAttributes } from 'react'
import { FailedStatus } from '../shared/WindowStatus'
import { useT } from '../i18n'

export const stateBody = 'flex h-full flex-col items-center justify-center overflow-auto bg-surface-0 p-8 text-center'
export const stateTitle = 'text-[14px] font-semibold text-primary'
export const stateLine = 'max-w-[420px] text-[12.5px] text-[var(--text-muted)]'
/** The removed state's line says where the user's records are: it reads as text, not as a caption (Board 02). */
const REMOVED_LINE = 'max-w-[420px] text-[12.5px] leading-[18.75px] text-secondary'

/** Without `onFix`, what went wrong isn't the extension's to fix. `lost`: the link's failure, with its title. */
export function BrokenState({ lost, error, fixDisabled, onFix, reloading, onReload }: {
  lost?: string; error: string; fixDisabled?: boolean; onFix?: () => void; reloading: boolean; onReload: () => void
}) {
  const t = useT()
  return <FailedStatus data-testid="extension-broken" data-extension-state="broken" title={lost ?? t('extensions:states.broken.title')} short={lost ? t('extensions:states.loading.lostShort') : t('extensions:states.broken.short')}
    error={error} errorProps={{ 'data-extension-error': true } as HTMLAttributes<HTMLPreElement>} fixLabel={t('extensions:states.broken.fix')} fixDisabled={fixDisabled} onFix={onFix} reloading={reloading} onReload={onReload} />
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
