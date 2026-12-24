import type { ButtonHTMLAttributes } from 'react'
export function HeaderTextButton({ className = '', ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" {...props} className={`h-[20px] shrink-0 rounded-[5px] border px-[7px] text-[10px] ${props['aria-pressed'] ? 'border-transparent bg-surface-4 text-primary' : 'border-subtle text-muted'} ${className}`} />
}
