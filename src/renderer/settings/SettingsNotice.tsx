import type { ReactNode } from 'react'
import { Info, Warning, WarningCircle } from '@phosphor-icons/react'
export function SettingsNotice({
  children,
  tone = 'neutral',
  banner,
  icon,
  action,
  className = '',
}: {
  children: ReactNode
  icon?: ReactNode
  action?: ReactNode
  className?: string
  banner?: boolean
  tone?: 'neutral' | 'info' | 'warning' | 'error'
}) {
  return (
    <div
      className={`settings-notice settings-notice-${tone} ${banner ? 'settings-banner' : ''} ${action ? 'settings-notice-action' : ''} ${className}`}
      role={tone === 'error' ? 'alert' : undefined}
    >
      {icon ??
        (tone === 'warning' ? (
          <Warning size={16} aria-hidden />
        ) : tone === 'error' ? (
          <WarningCircle size={16} aria-hidden />
        ) : (
          <Info size={16} aria-hidden />
        ))}
      <div className="flex-1 min-w-0">{children}</div>
      {action}
    </div>
  )
}
