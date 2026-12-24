import { forwardRef, type ButtonHTMLAttributes } from 'react'
import { shortcutLabel } from '../../shared/i18n/labels'
import type { ShortcutAction } from '../../shared/shortcutPlatform'
import { Tooltip } from '../ui/Tooltip'
export const HeaderIconButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { label: string; action?: ShortcutAction }>(function HeaderIconButton({ label, action, className = '', children, ...props }, ref) {
  return <Tooltip action={action} label={action ? shortcutLabel(action) : label}><button data-title-action={action} ref={ref} type="button" aria-label={label} {...props} className={`inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-[6px] enabled:hover:bg-hover enabled:hover:text-primary focus-visible:outline-offset-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--border-focus)] disabled:opacity-40 ${props['aria-pressed'] ? 'bg-surface-4 text-primary' : 'text-secondary'} ${className}`}>{children}</button></Tooltip>
})
