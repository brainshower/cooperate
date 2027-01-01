// The viewer's states besides the artifact itself (Build Spec C-4, C-5, C-6;
// REQ-006). Writing shows a pulsing outline and no text; broken offers Ask the
// agent to fix, Reload and Show error; not found says what happened.
import type { HTMLAttributes } from 'react'
import { FailedStatus } from '../shared/WindowStatus'
import { useT } from '../i18n'

export function WritingState() {
  const t = useT()
  const block = 'rounded-[8px] bg-surface-2'
  return <div data-artifact-state="writing" className="h-full overflow-hidden bg-surface-0">
    <div role="img" aria-label={t('panels:artifact.writing')} data-artifact-outline
      className="flex flex-col gap-4 p-7 motion-safe:animate-[artifact-pulse_1.6s_ease-in-out_infinite] motion-reduce:opacity-70">
      <div className="grid grid-cols-3 gap-[10px]">{[0, 1, 2].map(i => <div key={i} className={`${block} h-[84px]`} />)}</div>
      {['70%', '85%', '60%'].map(width => <div key={width} className={`${block} h-[14px]`} style={{ width }} />)}
      <div className={`${block} mt-2 h-[120px]`} />
    </div>
  </div>
}

export interface BrokenError { message: string; line?: number }

/** `lost`: it couldn't be fetched, with that title; the agent has nothing to fix then. */
export function BrokenState({ error, lost, fixDisabled, onFix, onReload }: { error: BrokenError; lost?: string; fixDisabled?: boolean; onFix?: () => void; onReload: () => void }) {
  const t = useT()
  return <FailedStatus data-testid="artifact-broken" data-artifact-state="broken" title={lost ?? t('panels:artifact.broken.title')} short={lost ? t('extensions:states.loading.lostShort') : t('extensions:states.broken.short')}
    error={`${error.message}${error.line !== undefined ? `\n${t('panels:artifact.broken.line', { line: error.line })}` : ''}`} errorProps={{ 'data-artifact-error': true } as HTMLAttributes<HTMLPreElement>}
    fixLabel={t('panels:artifact.broken.fix')} fixDisabled={fixDisabled} onFix={onFix} reloading={false} onReload={onReload} />
}

export function NotFoundState() {
  const t = useT()
  return <div data-artifact-state="not-found" className="flex h-full flex-col items-center justify-center gap-[10px] bg-surface-0 p-8 text-center">
    <p className="text-[14px] font-semibold text-primary">{t('panels:artifact.notFound.title')}</p>
    <p className="text-[12.5px] text-[var(--text-muted)]">{t('panels:artifact.notFound.line')}</p>
  </div>
}
