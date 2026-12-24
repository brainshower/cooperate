// The viewer's states besides the artifact itself (Build Spec C-4, C-5, C-6;
// REQ-006). Writing shows a pulsing outline and no text; broken offers Ask the
// agent to fix, Reload and Show error; not found says what happened.
import { Warning } from '@phosphor-icons/react'
import { useState } from 'react'
import { btn } from '../ui/Modal'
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

export function BrokenState({ error, fixDisabled, onFix, onReload }: { error: BrokenError; fixDisabled: boolean; onFix: () => void; onReload: () => void }) {
  const t = useT()
  const [shown, setShown] = useState(false)
  return <div data-artifact-state="broken" className="flex h-full flex-col items-center justify-center gap-4 overflow-auto bg-surface-0 p-8 text-center">
    <Warning size={28} aria-hidden className="shrink-0 text-[var(--status-failed)]" />
    <p className="text-[14px] font-semibold text-primary">{t('panels:artifact.broken.title')}</p>
    <div className="flex flex-wrap items-center justify-center gap-2">
      <button type="button" className={btn.primary} disabled={fixDisabled} onClick={onFix}>{t('panels:artifact.broken.fix')}</button>
      <button type="button" className={btn.secondary} onClick={onReload}>{t('panels:artifact.broken.reload')}</button>
    </div>
    <button type="button" className={btn.ghost} aria-expanded={shown} onClick={() => setShown(value => !value)}>
      {shown ? t('panels:artifact.broken.hideError') : t('panels:artifact.broken.showError')}
    </button>
    {shown && <pre data-artifact-error className="max-h-[40%] w-[min(560px,calc(100%-64px))] shrink-0 select-text overflow-auto whitespace-pre-wrap rounded-[8px] border border-subtle bg-surface-1 px-3 py-[10px] text-left font-mono text-[11.5px] leading-[1.5] text-secondary">
      {error.message}{error.line !== undefined ? `\n${t('panels:artifact.broken.line', { line: error.line })}` : ''}
    </pre>}
  </div>
}

export function NotFoundState() {
  const t = useT()
  return <div data-artifact-state="not-found" className="flex h-full flex-col items-center justify-center gap-[10px] bg-surface-0 p-8 text-center">
    <p className="text-[14px] font-semibold text-primary">{t('panels:artifact.notFound.title')}</p>
    <p className="text-[12.5px] text-[var(--text-muted)]">{t('panels:artifact.notFound.line')}</p>
  </div>
}
