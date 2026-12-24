import { shortcutLabel } from '../../shared/i18n/labels'
import type { ShortcutAction } from '../../shared/shortcutPlatform'
import { Tooltip } from '../ui/Tooltip'
import { useNarrowHeader } from './PanelHeader'
export function HeaderSegmented<T extends string | number>({ label, caption, value, options, onChange }: { label: string; caption?: string; value: T; options: Array<{ value: T; label: string; short?: string; action?: ShortcutAction; actionLabel?: string }>; onChange: (value: T) => void }) {
  const narrow = useNarrowHeader()
  return <div aria-label={label} data-title-choices className="inline-flex h-[22px] shrink-0 items-center gap-[2px] rounded-[6px] border border-subtle bg-surface-2 p-[2px] text-[10px] leading-[12px]">
    {caption && <span className="px-1 text-[9px] tracking-[.04em] text-muted">{caption}</span>}
    {options.map(option => {
      const button = <button key={option.value} data-title-action={option.action} data-title-action-label={option.actionLabel} type="button" aria-label={option.label} aria-pressed={option.value === value} onClick={() => onChange(option.value)} className={`rounded-[4px] px-[6px] ${option.value === value ? 'bg-surface-4 text-primary' : 'text-muted'}`}>{option.short ? <span data-title-choice-label className="relative inline-block">
        <span data-title-choice-full className="[[data-title-controls][data-short=true]_&]:invisible [[data-title-controls][data-short=true]_&]:absolute [[data-title-controls][data-short=true]_&]:left-0">{narrow ? option.short : option.label}</span>
        {!narrow && <span aria-hidden data-title-choice-short className="invisible absolute left-0 [[data-title-controls][data-short=true]_&]:visible [[data-title-controls][data-short=true]_&]:static">{option.short}</span>}
      </span> : option.label}</button>
      return option.action
        ? <Tooltip key={option.value} action={option.action} label={option.actionLabel ?? shortcutLabel(option.action)}>{button}</Tooltip>
        : button
    })}
  </div>
}
