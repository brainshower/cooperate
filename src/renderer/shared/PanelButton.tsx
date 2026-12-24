import type { ButtonHTMLAttributes } from 'react'

export interface PanelButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'outline'
  accent: string
}

export default function PanelButton({ variant = 'primary', accent, className = '', style, type = 'button', ...props }: PanelButtonProps) {
  const primary = variant === 'primary'
  return <button type={type} {...props} className={`whitespace-nowrap rounded-[5px] py-[3px] text-[10.5px] leading-[1.35] disabled:opacity-50 ${primary ? 'px-[11px]' : 'border border-subtle px-[10px] text-muted'} ${className}`} style={{ background: primary ? accent : 'transparent', color: primary ? 'var(--text-on-accent)' : undefined, ...style }} />
}
