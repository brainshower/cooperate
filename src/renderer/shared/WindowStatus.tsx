// What an extension's or an artifact's window shows in place of its page: that it is loading, or that
// it failed. Both keep their size on screen while the canvas is zoomed out, and leave out what then
// no longer fits: `data-at` names the sizes a part shows at (globals.css `.window-status`).
import { ArrowClockwise, CaretDown, CaretRight, Warning } from '@phosphor-icons/react'
import { useState, type HTMLAttributes, type ReactNode } from 'react'
import { useOptionalCanvasStoreContext } from '../stores/CanvasStoreContext'
import { btn } from '../ui/Modal'
import { useT } from '../i18n'

const title = 'text-[14px] font-semibold leading-[20px] text-primary [text-wrap:balance]'

/** Laid out in the window's size on screen, then drawn back to fill the window. */
function StatusBox({ children, ...rest }: { children: ReactNode } & HTMLAttributes<HTMLDivElement>) {
  const zoom = Math.min(useOptionalCanvasStoreContext(state => state.zoomLevel, 1), 1)
  return <div {...rest} className="relative h-full w-full overflow-hidden bg-surface-0">
    <div data-testid="window-status-box" className="window-status" style={{ width: `${zoom * 100}%`, height: `${zoom * 100}%`, transform: `scale(${1 / zoom})` }}>
      <div className="window-status-body text-[12.5px] leading-[18px] text-secondary">{children}</div>
    </div>
  </div>
}

function ReloadButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  const t = useT()
  const label = t('extensions:states.broken.reload')
  return <button type="button" aria-label={label} className={`${btn.secondary} window-status-reload`} disabled={disabled} onClick={onClick}>
    <span data-at="large medium">{label}</span><ArrowClockwise data-at="small" size={13} aria-hidden />
  </button>
}

export function LoadingStatus({ 'data-testid': testId, title: text, name, count, line, details, onReload, reloading }: {
  'data-testid': string
  title: string
  name: string
  /** The files known; none while that isn't known. `share` (0 to 1) is how far the bar is. */
  count?: { done: number; total: number; share: number }
  /** What it has to say about the wait. */
  line?: string
  details?: { open: boolean; onToggle: () => void; content: ReactNode }
  /** Given once waiting is long. */
  onReload?: () => void
  reloading: boolean
}) {
  const t = useT()
  return <StatusBox data-testid={testId}>
    <p role="status" data-at="large" className={title}>{text}</p>
    <p data-at="medium" className="max-w-full truncate text-[13px] font-semibold text-primary">{name}</p>
    <div role="progressbar" aria-label={text} {...(count ? { 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(count.share * 100) } : {})}
      className="h-[6px] w-[min(280px,100%)] shrink-0 overflow-hidden rounded-full bg-surface-3">
      <div className={`h-full rounded-full bg-[var(--focus-blue)] ${count ? 'motion-safe:transition-[width] motion-safe:duration-300' : 'window-status-sweep'}`} style={count ? { width: `${count.share * 100}%` } : undefined} />
    </div>
    {line && <p data-at="large">{line}</p>}
    {(count || details || onReload) && <div className="window-status-row">
      {count && <span data-at="large medium" className="whitespace-nowrap tabular-nums">{t('extensions:states.loading.count', { done: count.done, total: count.total })}</span>}
      {count && <span data-at="small" className="whitespace-nowrap tabular-nums">{t('extensions:states.loading.countShort', { done: count.done, total: count.total })}</span>}
      {details && <button type="button" data-at="large" aria-expanded={details.open} onClick={details.onToggle}
        className="inline-flex items-center gap-1 rounded-[5px] px-1.5 py-1 hover:text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--border-focus)]">
        {details.open ? t('extensions:states.loading.hideDetails') : t('extensions:states.loading.showDetails')}
        {details.open ? <CaretDown size={11} aria-hidden /> : <CaretRight size={11} aria-hidden />}
      </button>}
      {onReload && <ReloadButton disabled={reloading} onClick={onReload} />}
    </div>}
    {details?.open && <div data-at="large" className="w-[min(380px,100%)] shrink-0 rounded-[8px] border border-subtle bg-surface-1 px-3 py-2 text-left">{details.content}</div>}
  </StatusBox>
}

/** Without `onFix`, what went wrong isn't the agent's to fix. `short` is the title where the whole one doesn't fit. */
export function FailedStatus({ title: text, short, error, errorProps, fixLabel, fixDisabled = false, onFix, reloading, onReload, ...rest }: {
  title: string; short: string; error: string; errorProps?: HTMLAttributes<HTMLPreElement>
  fixLabel?: string; fixDisabled?: boolean; onFix?: () => void; reloading: boolean; onReload: () => void; 'data-testid': string
} & Omit<HTMLAttributes<HTMLDivElement>, 'title'>) {
  const t = useT()
  const [shown, setShown] = useState(false)
  const warning = (size: number) => <Warning size={size} aria-hidden className="shrink-0 text-[var(--status-failed)]" />
  return <StatusBox role="alert" {...rest}>
    <span data-at="large">{warning(28)}</span>
    <p data-at="large" className={title}>{text}</p>
    <p data-at="medium" className="text-[13px] font-semibold text-primary"><span className="inline-flex items-center gap-1.5">{warning(18)}{short}</span></p>
    <div className="window-status-row">
      <span data-at="small">{warning(20)}</span>
      {onFix && <button type="button" data-at="large" className={btn.primary} disabled={fixDisabled} onClick={onFix}>{fixLabel}</button>}
      <ReloadButton disabled={reloading} onClick={onReload} />
    </div>
    <button type="button" data-at="large" className={btn.ghost} aria-expanded={shown} onClick={() => setShown(value => !value)}>
      {shown ? t('extensions:states.broken.hideError') : t('extensions:states.broken.showError')}
    </button>
    {shown && <pre data-at="large" {...errorProps} className="w-[min(560px,100%)] shrink-0 select-text overflow-auto whitespace-pre-wrap rounded-[8px] border border-subtle bg-surface-2 px-3 py-[10px] text-left font-mono text-[11.5px] leading-[1.5] text-secondary">
      {error}
    </pre>}
  </StatusBox>
}
