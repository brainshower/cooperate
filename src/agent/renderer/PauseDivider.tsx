import { useT } from '../../renderer/i18n'
import { pauseLabel } from './pauseLabel'

export function PauseDivider({ elapsed }: { elapsed: number }) {
  const label = pauseLabel(elapsed, useT())
  if (!label) return null
  const line = <span className="flex-1 h-px bg-[var(--border-subtle)]" />
  return <div role="separator" aria-label={label} className="flex items-center gap-3 !mt-0 !mb-[18px] whitespace-nowrap text-muted text-[12.5px]">
    {line}{label}{line}
  </div>
}
