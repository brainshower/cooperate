// The read-only band above an extension's content (Build Spec C-7, REQ-018.4 –
// .9). The extension still draws below it. One band at a time: saved by a
// newer version, then the upgrade that failed, then archived. Source bands come
// first: a missing source, then a change stopped part way through that left
// files as they are (until dismissed), then servers that can't be reached, then the source issues (C-12): a file still downloading
// from its cloud service first, since it can't be checked until it arrives.
import { useState } from 'react'
import { UnreachableServer } from './sources/ServerUnavailable'
import { connectSource, type SourceTarget } from './sources/sourceActions'
import type { InterruptedChangeNotice, ItemSourceRow, ReadOnlyReason } from '../../shared/extensionData'
import { interruptedChangeParts } from '../../shared/interruptedChangeText'
import PanelButton from '../shared/PanelButton'
import { useT } from '../i18n'

export const BAND_PRIORITY: readonly ReadOnlyReason[] = ['newer-version', 'upgrade-failed', 'archived']

/** The reason whose band shows, of those that apply; null when none does. */
export function bandReason(reasons: Iterable<ReadOnlyReason | null | undefined>): ReadOnlyReason | null {
  const applying = new Set(reasons)
  return BAND_PRIORITY.find(reason => applying.has(reason)) ?? null
}

export function ExtensionBand({ reasons, kindLabel, extensionName, onRestore, missing = [], sources = [], sourceTarget, onFix, interrupted = [], onDismissInterrupted, unreachable = [], onChooseServer }: {
  /** Every reason the item is read-only for. */
  reasons: Array<ReadOnlyReason | null | undefined>
  kindLabel: string
  extensionName: string
  missing?: ItemSourceRow[]
  sources?: ItemSourceRow[]
  sourceTarget?: SourceTarget
  onFix?: (row: ItemSourceRow) => Promise<boolean>
  onRestore?: () => void
  /** Changes stopped part way through that left files as the user changed them since. */
  interrupted?: InterruptedChangeNotice[]
  /** Dismiss: the band about them doesn't come back. */
  onDismissInterrupted?: () => Promise<boolean>
  /** Sources on servers that can't be reached, when others of the item's can. */
  unreachable?: ItemSourceRow[]
  onChooseServer?: () => void
}) {
  const t = useT()
  const [error, setError] = useState<string>(), [busy, setBusy] = useState(false), [dismissed, setDismissed] = useState<string>()
  const actions = [...new Set(missing.flatMap(row => row.unavailableActions))]
  if (missing.length && sourceTarget) {
    const target = sourceTarget
    async function locate() {
      setBusy(true); setError(undefined)
      try {
        for (const row of missing) {
          const path = await window.electronAPI.chooseSourceFile(row.kind === 'folder' ? 'folder' : 'open', row.formats)
          if (!path) break
          const reason = await connectSource(target, row, row.access, { path })
          if (reason) { setError(reason); break }
        }
      } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) } finally { setBusy(false) }
    }
    return <div data-extension-band="source-missing" role="status" className="flex shrink-0 items-center gap-[10px] border-b border-subtle bg-surface-2 px-[14px] py-[10px] text-[12px] leading-[18px] text-secondary">
      <div className="min-w-0 flex-1">{missing.map(row => <p key={row.id}><strong className="font-semibold text-primary">{row.title}</strong>{t('extensions:sources.missingEnd')} {t('extensions:sources.wasAt', { path: '' })}<span className="source-band-path" title={row.path ?? ''}><bdi>{row.path}</bdi></span>{t('extensions:sources.wasAtEnd')}</p>)}
        {actions.length > 0 && <p>{t('extensions:sources.unavailable', { count: actions.length, actions: new Intl.ListFormat().format(actions) })}</p>}{error && <p role="alert">{error}</p>}
      </div>
      <PanelButton variant="secondary" accent="var(--panel-extension)" disabled={busy} onClick={() => void locate()}>{t('extensions:sources.locate')}</PanelButton>
    </div>
  }
  const changes = interrupted.map(notice => notice.change).join(' ')
  const settled = dismissed === changes ? [] : interruptedChangeParts(t, interrupted)
  if (settled.length) return <div data-extension-band="interrupted-change" role="status" className="flex shrink-0 items-center gap-3 border-b border-subtle bg-surface-2 px-[14px] py-[10px] text-[12px] leading-[18px] text-secondary">
    <p className="min-w-0 flex-1">{settled.map(part => typeof part === 'string' ? part : <strong key={part.file} className="font-semibold text-primary">{part.file}</strong>)}</p>
    {onDismissInterrupted && <PanelButton variant="secondary" accent="var(--panel-extension)" onClick={() => {
      // Gone at once; back only if the dismissal couldn't be kept.
      setDismissed(changes)
      const undismiss = () => setDismissed(current => current === changes ? undefined : current)
      onDismissInterrupted().then(kept => { if (!kept) undismiss() }, undismiss)
    }}>{t('extensions:bands.dismiss')}</PanelButton>}
  </div>
  if (unreachable.length && sourceTarget && onChooseServer) return <div data-extension-band="unreachable" role="status" className="flex shrink-0 flex-col gap-[10px] border-b border-subtle bg-surface-2 px-[14px] py-[10px] text-[12px] leading-[18px] text-secondary">
    {unreachable.map(row => <UnreachableServer key={row.id} row={row} target={sourceTarget} choose={onChooseServer} />)}
  </div>
  const issue = (['downloading', 'download-failed', 'contract', 'open-elsewhere', 'read-only-file'] as const).map(code => sources.find(source => source.issue?.code === code)).find(Boolean)
  if (issue?.issue) return <div data-extension-band={issue.issue.code} role="status" className="flex shrink-0 items-center gap-3 border-b border-subtle bg-surface-2 px-[14px] py-[10px] text-[12px] leading-[18px] text-secondary">
    <p className="min-w-0 flex-1">{issue.issue.code === 'contract' ? t('extensions:sources.shapeChanged', { title: issue.title, reason: issue.issue.message }) : issue.issue.message}</p>
    {issue.issue.code === 'contract' && onFix && <PanelButton variant="secondary" accent="var(--panel-extension)" disabled={busy}
      onClick={async () => {
        setBusy(true)
        try { if (!await onFix(issue)) setError(t('extensions:sources.fixFailed')) }
        finally { setBusy(false) }
      }}>{t('extensions:states.broken.fix')}</PanelButton>}
    {error && <p role="alert">{error}</p>}
  </div>
  const reason = bandReason(reasons)
  if (!reason) return null
  const text = reason === 'newer-version' ? t('extensions:bands.newerVersion', { kind: kindLabel, name: extensionName })
    : reason === 'upgrade-failed' ? t('extensions:bands.upgradeFailed', { kind: kindLabel, name: extensionName })
      : t('extensions:bands.archived', { kind: kindLabel })
  return <div data-extension-band={reason} role="status" className="flex shrink-0 items-center gap-3 border-b border-subtle bg-surface-2 px-[14px] py-[10px] text-[12px] leading-[18px] text-secondary">
    <p className="min-w-0 flex-1">{text}</p>
    {reason === 'archived' && onRestore && <PanelButton variant="secondary" accent="var(--panel-extension)" onClick={onRestore}>{t('extensions:bands.restore')}</PanelButton>}
  </div>
}
